/**
 * Runs the whole pipeline over Plaid's sandbox data, end to end, without a browser:
 *
 *   pnpm --filter @warren/web try:plaid-sync
 *
 * It creates a throwaway user, makes a pretend bank connection, stores it the way the
 * app does, runs the same sync the worker runs, and prints what ended up in the database
 * and what the analysis made of it. Whatever happens, it then removes the connection at
 * Plaid and deletes the user with everything under it.
 *
 * It refuses to run unless PLAID_ENV is sandbox, and it never prints a key or a token.
 * Sandbox data is made up by Plaid.
 */
import { randomBytes } from "node:crypto";
import {
  addDays,
  headlineFor,
  LIABILITY_TYPES,
  MissingRateError,
  projectCashFlow,
  type IsoDate,
} from "@warren/core";
import {
  createConnection,
  decryptToken,
  deleteUserByEmail,
  encryptToken,
  findUserIdByEmail,
  listAccounts,
  listAlerts,
  listAllTransactions,
  listConnections,
  listHistoryRanges,
  listHistoryStarts,
  listOpenSetAsides,
  listRates,
  listSeries,
  loadTokenKey,
  type Db,
} from "@warren/db";
import { ProviderError } from "@warren/providers";
import { handleSync } from "../src/server/jobs/queues";
import { plaidProvider } from "../src/server/providers";
import { todayIn } from "../src/server/today";
import { fail, openForScript } from "./shared";

const { PLAID_CLIENT_ID: clientId, PLAID_SECRET: secret, PLAID_ENV: environment } = process.env;
if (!clientId || !secret) fail("PLAID_CLIENT_ID and PLAID_SECRET must be set in .env.");
if (environment !== "sandbox") fail("This only runs with PLAID_ENV=sandbox.");

/** How often, and how long apart, the sync is tried again while Plaid prepares history. */
const TRIES = 15;
const WAIT_MS = 4000;
/** Transactions older than this show that Plaid's older history has arrived. */
const HISTORY_DAYS = 60;
/** The history the adapter asks for when a real connection is started. */
const DAYS_REQUESTED = 730;

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const dollars = (cents: number) => (cents / 100).toFixed(2);

/** Sandbox-only calls the adapter has no use for. Only Plaid's error code is ever shown. */
async function sandbox<T>(path: string, body: Record<string, unknown>): Promise<T> {
  const response = await fetch(`https://sandbox.plaid.com${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ client_id: clientId, secret, ...body }),
  });
  const parsed = (await response.json()) as T & { error_code?: string };
  if (!response.ok) throw new Error(`${path}: ${parsed.error_code ?? response.status}`);
  return parsed;
}

const why = (error: unknown) =>
  error instanceof ProviderError
    ? `${error.kind} ${error.code}: ${error.reason}`
    : error instanceof Error
      ? error.message
      : "unknown";

type Outcome = Awaited<ReturnType<typeof handleSync>>;

function describe(outcome: Outcome): string {
  if (outcome.status === "ok") {
    const a = outcome.analysis;
    return (
      `ok: inserted ${outcome.added}, updated ${outcome.updated}, skipped ${outcome.skipped}, ` +
      `removed ${outcome.removed}; analysis paired ${a.transfersPaired} transfers, ` +
      `created ${a.seriesCreated} series, updated ${a.seriesUpdated}, raised ${a.alertsRaised} alerts`
    );
  }
  if (outcome.status === "failed") {
    return `failed (${outcome.kind} ${outcome.code}): ${outcome.reason}`;
  }
  return outcome.status;
}

/** How many rows each user-owned table holds for the user. */
async function rowsFor(db: Db, userId: string): Promise<Record<string, number>> {
  const q = db.query;
  const mine = {
    where: (t: { userId: unknown }, { eq }: { eq: (a: unknown, b: unknown) => unknown }) =>
      eq(t.userId, userId),
    columns: { userId: true },
  } as never;
  return {
    users: (await q.users.findMany({ where: (t, { eq }) => eq(t.id, userId) })).length,
    sessions: (await q.sessions.findMany(mine)).length,
    auth_accounts: (await q.authAccounts.findMany(mine)).length,
    connections: (await q.connections.findMany(mine)).length,
    provider_users: (await q.providerUsers.findMany(mine)).length,
    accounts: (await q.accounts.findMany(mine)).length,
    history_ranges: (await q.historyRanges.findMany(mine)).length,
    recurring_series: (await q.recurringSeries.findMany(mine)).length,
    transactions: (await q.transactions.findMany(mine)).length,
    holdings: (await q.holdings.findMany(mine)).length,
    balance_snapshots: (await q.balanceSnapshots.findMany(mine)).length,
    recurring_price_changes: (await q.recurringPriceChanges.findMany(mine)).length,
    alerts: (await q.alerts.findMany(mine)).length,
    set_asides: (await q.setAsides.findMany(mine)).length,
    user_state: (await q.userState.findMany(mine)).length,
  };
}

async function summarise(db: Db, userId: string, today: IsoDate): Promise<void> {
  const accounts = await listAccounts(db, userId);
  const transactions = await listAllTransactions(db, userId);
  const series = await listSeries(db, userId);

  console.log(`\nAccounts: ${accounts.length}`);
  const byType = new Map<string, number>();
  for (const a of accounts) byType.set(a.type, (byType.get(a.type) ?? 0) + 1);
  console.log(`  by type: ${[...byType].map(([type, n]) => `${type} ${n}`).join(", ")}`);
  for (const a of accounts) {
    const owed = LIABILITY_TYPES.includes(a.type);
    const sign = owed ? (a.balance <= 0 ? "debt is negative: yes" : "DEBT IS POSITIVE") : "";
    const ranges = await listHistoryRanges(db, userId, a.id);
    const history =
      ranges.length === 0
        ? "NO HISTORY RANGE"
        : `history ${ranges.map((r) => `${r.from}..${r.through}`).join(", ")}`;
    console.log(
      `  ${a.type.padEnd(10)} ${a.registeredType.padEnd(5)} ${a.currency} ` +
        `${dollars(a.balance).padStart(12)}  ${a.isSpending ? "day to day" : "          "}  ` +
        `${a.name}  [${history}]${sign ? `  [${sign}]` : ""}`,
    );
  }
  const registered = (kind: string) => accounts.filter((a) => a.registeredType === kind);
  for (const kind of ["tfsa", "rrsp"]) {
    const found = registered(kind);
    console.log(
      `  ${kind.toUpperCase()} recognised: ${
        found.length > 0 ? `yes (${found.map((a) => a.name).join(", ")})` : "no"
      }`,
    );
  }
  const named = accounts.filter(
    (a) => /tfsa|rrsp|fhsa|resp/i.test(a.name) && a.registeredType === "none",
  );
  if (named.length > 0) {
    console.log(`  NAMED AS REGISTERED BUT NOT RECOGNISED: ${named.map((a) => a.name).join(", ")}`);
  }

  const dates = transactions.map((t) => t.date).sort();
  console.log(`\nTransactions: ${transactions.length}`);
  if (transactions.length > 0) {
    console.log(`  from ${dates[0]} to ${dates.at(-1)}`);
    console.log(
      `  money in ${transactions.filter((t) => t.amount > 0).length}, ` +
        `money out ${transactions.filter((t) => t.amount < 0).length}, ` +
        `zero ${transactions.filter((t) => t.amount === 0).length}, ` +
        `dated after today ${transactions.filter((t) => t.date > today).length}`,
    );
    for (const a of accounts) {
      const own = transactions.filter((t) => t.accountId === a.id).map((t) => t.date);
      if (own.length === 0) continue;
      const first = own.reduce((x, y) => (y < x ? y : x));
      // The recorded history should begin no later than the oldest transaction held.
      const late = a.historyFrom != null && a.historyFrom > first;
      console.log(
        `  ${String(own.length).padStart(4)} in ${a.name}, oldest ${first}` +
          (late ? `  [HISTORY IS RECORDED ONLY FROM ${a.historyFrom}]` : ""),
      );
    }
    const currencies = new Set(transactions.map((t) => t.currency));
    console.log(`  currencies: ${[...currencies].join(", ")}`);
    const mismatched = transactions.filter(
      (t) => accounts.find((a) => a.id === t.accountId)?.currency !== t.currency,
    );
    console.log(`  in a currency other than their account's: ${mismatched.length}`);
  }
  const pairs = new Set(transactions.map((t) => t.transferPairId).filter((id) => id !== null));
  console.log(
    `  transfer pairs: ${pairs.size} (${transactions.filter((t) => t.transferPairId).length} transactions paired)`,
  );

  console.log(`\nRecurring series: ${series.length}`);
  for (const s of series) {
    const account = accounts.find((a) => a.id === s.accountId)?.name ?? "?";
    console.log(
      `  ${(s.displayName ?? s.merchant).padEnd(28)} ${s.kind.padEnd(12)} ${s.interval.padEnd(9)} ` +
        `${dollars(s.amount).padStart(10)} ${s.currency} ${s.amountKind.padEnd(8)} ` +
        `${s.status}, ${s.confidence} confidence, ${s.occurrences} seen, ` +
        `last ${s.lastDate}, next ${s.nextDate}  (${account})`,
    );
  }

  console.log("\nCash-flow projection:");
  try {
    const setAside = (await listOpenSetAsides(db, userId)).reduce((sum, s) => sum + s.amount, 0);
    const projection = projectCashFlow({
      accounts,
      series,
      rates: await listRates(db),
      today,
      setAside,
      transactions,
      historyFrom: await listHistoryStarts(db, userId),
    });
    const headline = headlineFor(projection);
    console.log(
      `  computes: yes, over ${projection.spendingAccountCount} day-to-day accounts ` +
        `(${accounts
          .filter((a) => a.isSpending)
          .map((a) => a.name)
          .join(", ")})`,
    );
    console.log(
      `  headline ${headline.state} until ${headline.until} (${projection.horizonReason})` +
        (headline.shortBy ? `, short by ${dollars(headline.shortBy)}` : ""),
    );
    console.log(
      `  spendable now ${dollars(projection.spendableNow)}, committed ${dollars(projection.committedTotal)} ` +
        `over ${projection.committed.length} items, spare ${dollars(projection.spare)} ${projection.currency}`,
    );
    console.log(
      `  charges counted ${projection.chargesCounted}, awaiting review ${projection.awaitingReview}, ` +
        `look-ahead items ${projection.lookAhead.length}`,
    );
  } catch (error) {
    if (!(error instanceof MissingRateError)) throw error;
    console.log(`  computes: NO, an exchange rate is missing (${error.message})`);
  }

  const alerts = await listAlerts(db, userId, { includeResolved: true });
  console.log(`\nAlerts: ${alerts.length}`);
  for (const a of alerts) {
    console.log(`  ${a.type}${a.resolvedAt ? " (resolved)" : ""}: ${a.message}`);
  }

  console.log("\nConnections:");
  for (const c of await listConnections(db, userId)) {
    console.log(
      `  ${c.provider} ${c.institution}: ${c.status}, last synced ${c.lastSyncedAt ?? "never"}, ` +
        `last error ${c.lastErrorCode ?? "none"}`,
    );
  }
}

async function main(): Promise<void> {
  const plaid = plaidProvider();
  if (!plaid) fail("The Plaid adapter is not configured.");
  const tokenKey = loadTokenKey(process.env.TOKEN_ENCRYPTION_KEY);
  const today = todayIn();
  const email = `plaid-sync-${Date.now()}-${randomBytes(4).toString("hex")}@warren.test`;

  const { db, auth, close } = await openForScript();
  let accessToken: string | null = null;
  let userId: string | null = null;
  try {
    await auth.api.signUpEmail({
      body: { email, password: randomBytes(18).toString("base64url"), name: "Plaid sandbox" },
    });
    userId = await findUserIdByEmail(db, email);
    if (userId === null) throw new Error("The throwaway user could not be created.");
    const user = userId;
    console.log(`Throwaway user ${email}`);

    const listed = await sandbox<{
      institutions: { institution_id: string; name: string; products: string[] }[];
    }>("/institutions/get", { count: 20, offset: 0, country_codes: ["CA"] });
    const institution =
      listed.institutions.find((i) => i.products.includes("transactions")) ??
      listed.institutions[0];
    if (!institution) throw new Error("Plaid's sandbox listed no Canadian institution.");
    console.log(`Institution: ${institution.name} (${institution.institution_id})`);

    const made = await sandbox<{ public_token: string }>("/sandbox/public_token/create", {
      institution_id: institution.institution_id,
      initial_products: ["transactions"],
      options: { transactions: { days_requested: DAYS_REQUESTED } },
    });

    // From here on, as the /connections/complete route does it.
    const result = await plaid.completeConnect(user, {
      publicToken: made.public_token,
      institution: institution.name,
    });
    accessToken = result.accessToken;
    if (result.accessToken === null || result.providerItemId === null) {
      throw new Error("The sign-in did not finish.");
    }
    const connection = await createConnection(db, user, {
      provider: "plaid",
      institution: result.institution,
      providerItemId: result.providerItemId,
      accessTokenEnc: encryptToken(result.accessToken, tokenKey),
    });
    console.log("Connection stored with a sealed token.");

    // The worker's own job handler, with the real adapter.
    const job = { userId: user, connectionId: connection.id };
    const sync = async (): Promise<Outcome> => {
      try {
        return await handleSync(db, job, tokenKey, today);
      } catch (error) {
        // A temporary failure is thrown for the queue to retry; here it is just reported.
        console.log(`  sync threw: ${why(error)}`);
        return {
          status: "failed",
          kind: "temporary",
          code: "THROWN",
          reason: why(error),
        } as Outcome;
      }
    };

    let outcome = await sync();
    console.log(`Sync 1: ${describe(outcome)}`);
    let runs = 1;
    // Plaid prepares the last month first and the older history a little later, and a
    // new connection may have neither yet. Sync until the older history has come.
    const oldest = async () =>
      (await listAllTransactions(db, user)).reduce<IsoDate | null>(
        (first, t) => (first === null || t.date < first ? t.date : first),
        null,
      );
    const historyStart = addDays(today, -HISTORY_DAYS);
    for (let tries = 1; tries < TRIES; tries++) {
      const first = await oldest();
      if (first !== null && first <= historyStart) break;
      await pause(WAIT_MS);
      outcome = await sync();
      runs++;
      console.log(`Sync ${runs} (after waiting): ${describe(outcome)}`);
    }
    if (((await oldest()) ?? today) > historyStart) {
      console.log(`Plaid sent nothing older than ${HISTORY_DAYS} days in ${runs} syncs.`);
    }

    await summarise(db, user, today);

    const before = await listAllTransactions(db, user);
    const seriesBefore = (await listSeries(db, user)).length;
    const alertsBefore = (await listAlerts(db, user, { includeResolved: true })).length;
    const again = await sync();
    const after = await listAllTransactions(db, user);
    const keys = new Set(after.map((t) => `${t.accountId}|${t.providerId}`));
    console.log(`\nSync again: ${describe(again)}`);
    console.log(
      `  transactions before ${before.length}, after ${after.length}; ` +
        `inserted ${again.status === "ok" ? again.added : "n/a"}; ` +
        `distinct provider ids ${keys.size}; ` +
        `series ${seriesBefore} -> ${(await listSeries(db, user)).length}; ` +
        `alerts ${alertsBefore} -> ${(await listAlerts(db, user, { includeResolved: true })).length}`,
    );
    const clean =
      again.status === "ok" &&
      again.added === 0 &&
      after.length === before.length &&
      keys.size === after.length;
    console.log(
      `  nothing duplicated: ${clean ? "yes" : again.status === "ok" && keys.size === after.length && after.length === before.length + again.added - again.removed ? "no duplicates, but Plaid sent new transactions in between" : "NO"}`,
    );
    if (!clean) process.exitCode = 1;
  } catch (error) {
    console.log(`\nFAILED: ${why(error)}`);
    process.exitCode = 1;
  } finally {
    try {
      // The token as stored, when it got that far, to prove the sealed copy opens.
      const stored =
        userId === null
          ? []
          : await db.query.connections.findMany({
              where: (t, { eq }) => eq(t.userId, userId as string),
            });
      const sealed = stored[0]?.accessTokenEnc ?? null;
      const token = sealed !== null ? decryptToken(sealed, tokenKey) : accessToken;
      if (token !== null) {
        await plaid.remove({ connectionId: "sandbox", providerItemId: null, accessToken: token });
        console.log("\nCleanup: connection removed at Plaid.");
      } else {
        console.log("\nCleanup: no connection was made at Plaid.");
      }
    } catch (error) {
      console.log(`\nCleanup: COULD NOT REMOVE THE CONNECTION AT PLAID: ${why(error)}`);
      process.exitCode = 1;
    }
    try {
      const deleted = await deleteUserByEmail(db, email);
      console.log(`Cleanup: throwaway user ${deleted ? "deleted" : "was not there"}.`);
      if (userId !== null) {
        const left = await rowsFor(db, userId);
        const total = Object.values(left).reduce((sum, n) => sum + n, 0);
        console.log(
          `Cleanup: rows left for the user: ${total}` +
            (total === 0
              ? ` (checked ${Object.keys(left).length} tables)`
              : ` ${JSON.stringify(left)}`),
        );
        if (total !== 0) process.exitCode = 1;
      }
    } catch (error) {
      console.log(`Cleanup: COULD NOT DELETE THE USER: ${why(error)}`);
      process.exitCode = 1;
    }
    await close();
  }
}

void main();
