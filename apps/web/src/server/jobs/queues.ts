import { addDays, sourceSchema, type IsoDate } from "@warren/core";
import {
  decryptToken,
  getConnectionForSync,
  listRates,
  listSyncableConnections,
  listUsersWithSpendingAccounts,
  saveRates,
  type Db,
  type Executor,
} from "@warren/db";
import { PgBoss } from "pg-boss";
import { fetchUsdCadRates } from "../fx/bank-of-canada";
import { providerFor } from "../providers";
import { analyse } from "../sync/analyse";
import { worthRetrying, runSync, type SyncOutcome } from "../sync/run-sync";

export const SYNC_CONNECTION = "sync-connection";
export const SYNC_ALL = "sync-all";
export const FETCH_RATES = "fetch-rates";
export const SEND_WARNINGS = "send-warnings";
export const ANALYSE_ALL = "analyse-all";

/** A connection is due when it has not synced in this long (spec 13.12). */
export const SYNC_EVERY_HOURS = 24;
/** On a first run, rates are fetched this far back so a year of history converts. */
const RATE_HISTORY_DAYS = 400;

export interface SyncJob {
  readonly userId: string;
  readonly connectionId: string;
}

/**
 * Creates the queues. `sync-connection` is "stately": for one connection there is at
 * most one job waiting and one running, so a refresh pressed twice, or a webhook that
 * arrives during the daily run, never syncs the same connection twice at once.
 * `send-warnings` is "exclusive": one run at a time, and a run that comes due while
 * another is going is dropped, so two runs never email the same warning. It is not
 * retried: the next run, five minutes on, is the retry.
 */
export async function setUpQueues(boss: PgBoss): Promise<void> {
  await boss.createQueue(SYNC_CONNECTION, {
    policy: "stately",
    retryLimit: 3,
    retryDelay: 60,
    retryBackoff: true,
    expireInSeconds: 600,
  });
  await boss.createQueue(SYNC_ALL, { policy: "short" });
  await boss.createQueue(FETCH_RATES, { policy: "short", retryLimit: 3, retryDelay: 300 });
  await boss.createQueue(SEND_WARNINGS, { policy: "exclusive", retryLimit: 0 });
  await boss.createQueue(ANALYSE_ALL, { policy: "short" });
}

/**
 * A bank prepares a new connection's transactions in stages: often nothing for the first
 * few seconds, then the last month, then the years before it. Where no webhook can reach
 * this server, these extra syncs are what bring that history in without the user asking.
 */
export const SETTLING_DELAYS_SECONDS = [20, 90, 600];

/**
 * Asks for one connection to be synced. Returns false when one is already waiting.
 * With `settle`, a few more syncs are queued for the minutes after, for a connection
 * that has just been made.
 */
export async function enqueueSync(boss: PgBoss, job: SyncJob, settle = false): Promise<boolean> {
  const id = await boss.send(SYNC_CONNECTION, job, { singletonKey: job.connectionId });
  if (settle) {
    for (const seconds of SETTLING_DELAYS_SECONDS) {
      await boss.send(SYNC_CONNECTION, job, {
        singletonKey: `${job.connectionId}:after-${seconds}`,
        startAfter: seconds,
      });
    }
  }
  return id !== null;
}

/** The connections that have not synced within the last day, or ever. */
export function connectionsDue<T extends { lastSyncedAt: Date | null }>(
  connections: readonly T[],
  now: Date,
): T[] {
  const cutoff = now.getTime() - SYNC_EVERY_HOURS * 3_600_000;
  return connections.filter((c) => c.lastSyncedAt === null || c.lastSyncedAt.getTime() <= cutoff);
}

/** Queues every connection that is due. Used by the daily schedule and on worker start. */
export async function enqueueDue(boss: PgBoss, db: Db, now: Date): Promise<number> {
  let queued = 0;
  for (const connection of connectionsDue(await listSyncableConnections(db), now)) {
    if (await enqueueSync(boss, { userId: connection.userId, connectionId: connection.id }))
      queued++;
  }
  return queued;
}

/** Which attempt of a job this is, as the queue reports it. */
export interface SyncAttempt {
  /** How many times the job has already been retried: 0 on the first attempt. */
  readonly retryCount: number;
  readonly retryLimit: number;
}

/**
 * Runs one sync job. A temporary failure is thrown so the queue retries it with backoff.
 * The retries of one job are one failed sync, not several (spec 13.9 counts syncs that
 * fail in a row), so the failure is recorded on the connection only by the last attempt.
 * Without `attempt` the job is taken to have no retries left.
 */
export async function handleSync(
  db: Executor,
  job: SyncJob,
  tokenKey: Buffer,
  today: IsoDate,
  attempt?: SyncAttempt,
  adapterFor: typeof providerFor = providerFor,
): Promise<SyncOutcome | { status: "no_adapter" }> {
  const connection = await getConnectionForSync(db, job.userId, job.connectionId);
  if (!connection) return { status: "not_found" };
  const source = sourceSchema.safeParse(connection.provider);
  const provider = source.success ? adapterFor(source.data) : null;
  if (!provider) return { status: "no_adapter" };
  const outcome = await runSync(
    db,
    {
      provider,
      decrypt: (sealed) => decryptToken(sealed, tokenKey),
      today,
      willRetry: attempt !== undefined && attempt.retryCount < attempt.retryLimit,
    },
    job.userId,
    job.connectionId,
  );
  if (outcome.status === "failed" && worthRetrying(outcome)) {
    // The code only: the reason is already on the connection, and job errors are logged.
    throw new Error(`Sync failed: ${outcome.code}`);
  }
  return outcome;
}

/** Fetches rates published since the newest one stored. Returns how many were saved. */
export async function refreshRates(
  db: Executor,
  today: IsoDate,
  fetcher: typeof fetch = fetch,
): Promise<number> {
  const stored = (await listRates(db)).filter((r) => r.from === "USD" && r.to === "CAD");
  const newest = stored.reduce<IsoDate | null>(
    (latest, r) => (latest === null || r.date > latest ? r.date : latest),
    null,
  );
  const earliest = addDays(today, -RATE_HISTORY_DAYS);
  const from = newest !== null && newest > earliest ? addDays(newest, 1) : earliest;
  if (from > today) return 0;
  const rates = await fetchUsdCadRates(from, fetcher);
  await saveRates(db, rates);
  return rates.length;
}

/**
 * Runs the analysis for every user with a spending account, as of `today`. A shortfall
 * comes due with the calendar, not only with new data, and without this nothing would
 * raise or clear one for someone who imports statements or types balances in, or whose
 * connection is broken. Everyone is analysed, those a sync analysed today included:
 * nothing records when the analysis last ran, and running it again changes nothing. One
 * user's failure is logged by name and the others still run.
 */
export async function analyseEveryone(
  db: Executor,
  today: IsoDate,
  log: (message: string) => void = () => undefined,
): Promise<{ analysed: number; failed: number }> {
  let analysed = 0;
  let failed = 0;
  for (const userId of await listUsersWithSpendingAccounts(db)) {
    try {
      await analyse(db, userId, today);
      analysed++;
    } catch (error) {
      failed++;
      // The name only: a database error can quote the user's own values.
      log(`analysis failed: ${error instanceof Error ? error.name : "unknown error"}`);
    }
  }
  return { analysed, failed };
}
