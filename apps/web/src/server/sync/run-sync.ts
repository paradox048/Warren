import { normaliseMerchant, type IsoDate } from "@warren/core";
import {
  deleteByProviderIds,
  FAILURES_BEFORE_ALERT,
  getConnectionForSync,
  insertAlerts,
  insertNewTransactions,
  recordHistory,
  recordSyncFailure,
  recordSyncSuccess,
  replaceHoldings,
  resolveAlerts,
  upsertProviderAccount,
  type Executor,
  type IncomingTransaction,
} from "@warren/db";
import {
  ProviderError,
  type ActivityPage,
  type ConnectionRef,
  type Provider,
  type RawAccount,
  type RawHolding,
} from "@warren/providers";
import { analyse, type AnalysisResult } from "./analyse";

/** A provider that keeps saying "there is more" is cut off here rather than looping. */
const MAX_PAGES = 200;

export interface SyncDeps {
  readonly provider: Provider;
  /** Turns the stored token back into the provider's token. */
  readonly decrypt: (encrypted: string) => string;
  readonly today: IsoDate;
  /**
   * Set when the queue will run this same job again if it fails. A temporary failure is
   * then reported but not recorded, so the retries of one job count as one failure
   * towards "failed three times in a row": only the last attempt is recorded.
   */
  readonly willRetry?: boolean;
}

export type SyncOutcome =
  | {
      readonly status: "ok";
      readonly added: number;
      readonly updated: number;
      readonly skipped: number;
      readonly removed: number;
      readonly analysis: AnalysisResult;
    }
  | {
      readonly status: "failed";
      readonly kind: "auth" | "temporary";
      readonly code: string;
      readonly reason: string;
      readonly consecutiveFailures: number;
      /** False when the failure was left unrecorded because the job will be retried. */
      readonly recorded: boolean;
    }
  | { readonly status: "not_found" | "disconnected" };

const failingKey = (connectionId: string) => `connection_failing:${connectionId}:`;
/**
 * One per connection, with no day in it: a login that stays broken is one open alert
 * however many daily runs fail on it. A success resolves it, and a later failure opens
 * it again.
 */
const reconnectKey = (connectionId: string) => `needs_reconnect:${connectionId}:`;

/**
 * Syncs one connection (engineering design 7.2):
 *
 *   fetch everything → write it in one database transaction → analyse.
 *
 * Nothing is written until every fetch has succeeded, and the write is one transaction,
 * so a failed sync leaves the previous data exactly as it was. The outcome of every run
 * is recorded on the connection.
 */
export async function runSync(
  db: Executor,
  deps: SyncDeps,
  userId: string,
  connectionId: string,
): Promise<SyncOutcome> {
  const connection = await getConnectionForSync(db, userId, connectionId);
  if (!connection) return { status: "not_found" };
  if (connection.status === "disconnected") return { status: "disconnected" };

  let accessToken: string | null = null;
  if (connection.accessTokenEnc !== null) {
    try {
      accessToken = deps.decrypt(connection.accessTokenEnc);
    } catch {
      // Trying again with the same key cannot help (a lost or changed
      // TOKEN_ENCRYPTION_KEY, say). A new sign-in stores a token this key can read.
      const unreadable = new ProviderError(
        "auth",
        "TOKEN_UNREADABLE",
        "This server cannot read the sign-in it saved for this connection. Sign in to it again to keep it updating.",
      );
      return recordFailure(
        db,
        deps,
        userId,
        connectionId,
        unreadable,
        connection.consecutiveFailures,
      );
    }
  }

  let fetched: Fetched;
  try {
    const ref: ConnectionRef = {
      connectionId,
      providerItemId: connection.providerItemId,
      accessToken,
    };
    fetched = await fetchAll(deps.provider, ref, connection.cursor);
  } catch (error) {
    return recordFailure(db, deps, userId, connectionId, error, connection.consecutiveFailures);
  }

  const fromTheStart = connection.cursor === null;
  const counts = await db
    .transaction(async (tx) => writeFetched(tx, deps, userId, connectionId, fetched, fromTheStart))
    .catch((error: unknown) => {
      if (error instanceof DisconnectedMeanwhile) return null;
      throw error;
    });
  // The user disconnected while the provider was answering: nothing fetched is kept.
  if (counts === null) return { status: "disconnected" };

  const analysis = await analyse(db, userId, deps.today);
  return { status: "ok", ...counts, analysis };
}

/** Thrown inside the write transaction to roll it back. Never leaves this file. */
class DisconnectedMeanwhile extends Error {}

async function writeFetched(
  tx: Executor,
  deps: SyncDeps,
  userId: string,
  connectionId: string,
  fetched: Fetched,
  /** The provider was asked for everything it has, not for what changed since a cursor. */
  fromTheStart: boolean,
): Promise<{ added: number; updated: number; skipped: number; removed: number }> {
  {
    // The oldest transaction the provider sent for each account, today at the latest.
    const earliest = new Map<string, IsoDate>();
    for (const raw of fetched.added) {
      const known = earliest.get(raw.providerAccountId);
      if (raw.date <= deps.today && (known === undefined || raw.date < known)) {
        earliest.set(raw.providerAccountId, raw.date);
      }
    }
    // How far back this fetch reached for any account. An account the provider sent
    // nothing for was asked about over the same span, and has nothing in it.
    let reached: IsoDate | undefined;
    for (const date of earliest.values())
      if (reached === undefined || date < reached) reached = date;
    const accountIdByProviderId = new Map<string, string>();
    for (const raw of fetched.accounts) {
      const account = await upsertProviderAccount(tx, userId, connectionId, {
        providerAccountId: raw.providerAccountId,
        name: raw.name,
        type: raw.type,
        registeredType: raw.registeredType ?? "none",
        currency: raw.currency,
        balance: raw.balance,
        balanceAsOf: raw.balanceAsOf,
      });
      // The provider was asked for everything new today and every fetch succeeded, so
      // the account's history is complete through today. Rolled back with the rest if
      // the write fails.
      //
      // Where it is complete from: a sync that carries on from a cursor has everything
      // since the sync before, so it extends the stretch already held. A sync from the
      // start (the first, or the first after signing in again to a new connection) has
      // only what the provider still keeps, which begins at the oldest transaction it
      // sent; if that is later than where the held history stops, the days between were
      // never fetched and the two stay apart. When such a sync sends nothing for the
      // account, there is nothing to say a gap exists, and the stretch is extended.
      //
      // A provider may also send older history after the first sync, by the cursor (Plaid
      // prepares the last month first and the years before it a little later). Together
      // with what came before, that is everything the provider keeps, so the stretch
      // then begins at the oldest transaction it sent.
      const sent = earliest.get(raw.providerAccountId);
      const held = account.historyThrough ?? null;
      const backfilled = !fromTheStart && sent !== undefined && held !== null && sent < held;
      const heldFrom = (account as { historyFrom?: IsoDate | null }).historyFrom ?? null;
      // An empty account: complete, with nothing in it, as far back as the fetch reached.
      const empty =
        sent === undefined && reached !== undefined && (heldFrom === null || reached < heldFrom)
          ? reached
          : undefined;
      const from =
        empty ?? (fromTheStart || backfilled ? sent : undefined) ?? held ?? sent ?? deps.today;
      await recordHistory(tx, userId, account.id, {
        from: from > deps.today ? deps.today : from,
        through: deps.today,
      });
      accountIdByProviderId.set(raw.providerAccountId, account.id);
    }

    const incoming = new Map<string, IncomingTransaction[]>();
    for (const raw of fetched.added) {
      const accountId = accountIdByProviderId.get(raw.providerAccountId);
      // Activity for an account the provider did not list is ignored rather than guessed at.
      if (accountId === undefined) continue;
      const list = incoming.get(accountId) ?? [];
      list.push({
        date: raw.date,
        amount: raw.amount,
        currency: raw.currency,
        description: raw.description,
        merchant: normaliseMerchant(raw.description),
        category: raw.category ?? null,
        source: deps.provider.id,
        providerId: raw.providerId,
      });
      incoming.set(accountId, list);
    }

    let added = 0;
    let updated = 0;
    let skipped = 0;
    for (const [accountId, rows] of incoming) {
      const result = await insertNewTransactions(tx, userId, accountId, rows);
      added += result.inserted.length;
      updated += result.updated;
      skipped += result.skipped;
    }

    const removals = new Map<string, string[]>();
    for (const gone of fetched.removed) {
      const accountId = accountIdByProviderId.get(gone.providerAccountId);
      if (accountId === undefined) continue;
      removals.set(accountId, [...(removals.get(accountId) ?? []), gone.providerId]);
    }
    let removed = 0;
    for (const [accountId, ids] of removals) {
      removed += await deleteByProviderIds(tx, userId, accountId, ids);
    }

    if (fetched.holdings !== null) {
      const byAccount = new Map<string, RawHolding[]>();
      for (const accountId of accountIdByProviderId.values()) byAccount.set(accountId, []);
      for (const holding of fetched.holdings) {
        const accountId = accountIdByProviderId.get(holding.providerAccountId);
        if (accountId !== undefined) byAccount.get(accountId)?.push(holding);
      }
      for (const [accountId, items] of byAccount) {
        await replaceHoldings(
          tx,
          userId,
          accountId,
          items.map((h) => ({
            symbol: h.symbol,
            name: h.name,
            quantity: h.quantity,
            value: h.value,
            currency: h.currency,
            asOf: h.asOf,
          })),
        );
      }
    }

    if (!(await recordSyncSuccess(tx, userId, connectionId, fetched.cursor))) {
      throw new DisconnectedMeanwhile();
    }
    await resolveAlerts(tx, userId, failingKey(connectionId));
    await resolveAlerts(tx, userId, reconnectKey(connectionId));
    return { added, updated, skipped, removed };
  }
}

interface Fetched {
  readonly accounts: RawAccount[];
  readonly added: ActivityPage["added"];
  readonly removed: ActivityPage["removed"];
  readonly holdings: RawHolding[] | null;
  readonly cursor: string | null;
}

async function fetchAll(
  provider: Provider,
  ref: ConnectionRef,
  from: string | null,
): Promise<Fetched> {
  const accounts = await provider.fetchAccounts(ref);
  const added: ActivityPage["added"][number][] = [];
  const removed: ActivityPage["removed"][number][] = [];
  let cursor = from;
  for (let pages = 0; ; pages++) {
    if (pages >= MAX_PAGES) {
      throw new ProviderError(
        "temporary",
        "TOO_MANY_PAGES",
        "The institution sent more activity than expected. Warren will try again.",
      );
    }
    const page = await provider.fetchActivity(ref, cursor);
    added.push(...page.added);
    removed.push(...page.removed);
    cursor = page.cursor;
    if (!page.hasMore) break;
  }
  const holdings = provider.fetchHoldings ? await provider.fetchHoldings(ref) : null;
  return { accounts, added, removed, holdings, cursor };
}

/**
 * A failure that trying again cannot fix: the provider has retired the address Warren
 * calls, and only a new version of Warren will help. It is recorded at once.
 */
export function worthRetrying(failure: { kind: string; code: string }): boolean {
  return failure.kind === "temporary" && failure.code !== "ENDPOINT_RETIRED";
}

async function recordFailure(
  db: Executor,
  deps: SyncDeps,
  userId: string,
  connectionId: string,
  error: unknown,
  failuresSoFar: number,
): Promise<SyncOutcome> {
  // Anything that is not a ProviderError is unexpected. Its message may hold details
  // that should not be shown or stored, so only a fixed sentence is recorded.
  const failure =
    error instanceof ProviderError
      ? { kind: error.kind, code: error.code, reason: error.reason }
      : {
          kind: "temporary" as const,
          code: "UNEXPECTED",
          reason: "Something went wrong while fetching your data. Warren will try again.",
        };
  if (worthRetrying(failure) && deps.willRetry) {
    return { status: "failed", ...failure, consecutiveFailures: failuresSoFar, recorded: false };
  }
  const consecutiveFailures = await recordSyncFailure(db, userId, connectionId, failure);
  // Nothing was recorded: the user disconnected meanwhile, and has nothing to be told.
  if (consecutiveFailures === 0) return { status: "disconnected" };

  if (failure.kind === "auth") {
    await insertAlerts(db, userId, [
      {
        type: "needs_reconnect",
        connectionId,
        dedupeKey: reconnectKey(connectionId),
        message: "A connection needs you to sign in again. Until then you can import a statement.",
      },
    ]);
  } else if (consecutiveFailures === FAILURES_BEFORE_ALERT) {
    await insertAlerts(db, userId, [
      {
        type: "connection_failing",
        connectionId,
        dedupeKey: `${failingKey(connectionId)}${deps.today}`,
        message:
          "A connection has failed three times in a row. You can import a statement to stay up to date.",
      },
    ]);
  }
  return { status: "failed", ...failure, consecutiveFailures, recorded: true };
}
