/**
 * One user must never read or change another user's data (spec 9). Every query takes a
 * user id; these tests call each one as the wrong user and expect nothing to happen.
 */
import { describe, expect, test } from "vitest";
import type { Tx } from "../client";
import { recurringSeries } from "../schema";
import { createTestUser, withRollback } from "../testing/harness";
import {
  createAccount,
  deleteAccount,
  getAccount,
  listAccounts,
  listHistoryRanges,
  listHistoryStarts,
  recordHistory,
  updateAccount,
  upsertProviderAccount,
} from "./accounts";
import { insertAlerts, listAlerts, markAlertRead, resolveAlerts } from "./alerts";
import {
  createConnection,
  disconnectConnection,
  getConnectionForSync,
  listConnections,
  purgeConnection,
  reconnect,
  recordSyncFailure,
  recordSyncSuccess,
} from "./connections";
import { listHoldings, listSnapshots, replaceHoldings, saveSnapshot } from "./misc";
import { getProviderUser, saveProviderUser } from "./provider-users";
import { getSeries, listPriceChanges, listSeries, updateSeriesDecision } from "./recurring";
import {
  deleteByProviderIds,
  insertNewTransactions,
  linkSeriesTransactions,
  listAllTransactions,
  listTransactions,
  setTransferPairs,
} from "./transactions";

/** Alice owns one of everything. Mallory owns nothing. */
async function world(tx: Tx) {
  const alice = await createTestUser(tx, "alice");
  const mallory = await createTestUser(tx, "mallory");
  const connection = await createConnection(tx, alice, {
    provider: "plaid",
    institution: "Example Bank",
    providerItemId: "item-1",
    accessTokenEnc: "v1.x.y.z",
  });
  const account = await upsertProviderAccount(tx, alice, connection.id, {
    providerAccountId: "acc-1",
    name: "Chequing",
    type: "chequing",
    currency: "CAD",
    balance: 100000,
  });
  const { inserted } = await insertNewTransactions(tx, alice, account.id, [
    {
      date: "2026-11-05",
      amount: -1649,
      currency: "CAD",
      description: "NETFLIX",
      merchant: "NETFLIX",
      source: "plaid",
      providerId: "p1",
    },
    {
      date: "2026-11-06",
      amount: -500,
      currency: "CAD",
      description: "COFFEE",
      merchant: "COFFEE",
      source: "plaid",
      providerId: "p2",
    },
  ]);
  const [series] = await tx
    .insert(recurringSeries)
    .values({
      userId: alice,
      accountId: account.id,
      merchant: "NETFLIX",
      kind: "subscription",
      direction: "outflow",
      interval: "monthly",
      amount: 1649,
      currency: "CAD",
      amountKind: "fixed",
      confidence: "high",
      lastDate: "2026-11-05",
      nextDate: "2026-12-05",
      occurrences: 3,
    })
    .returning();
  const seriesId = series!.id;
  await linkSeriesTransactions(tx, alice, seriesId, [inserted[0]!.id]);
  await tx.insert((await import("../schema")).recurringPriceChanges).values({
    userId: alice,
    seriesId,
    date: "2026-11-05",
    oldAmount: 1499,
    newAmount: 1649,
  });
  await insertAlerts(tx, alice, [
    { type: "price_increase", seriesId, dedupeKey: "price|1", message: "Netflix went up" },
  ]);
  const [alert] = await listAlerts(tx, alice);
  await saveSnapshot(tx, alice, {
    accountId: account.id,
    date: "2026-11-06",
    balance: 100000,
    currency: "CAD",
  });
  await replaceHoldings(tx, alice, account.id, [
    {
      symbol: "XEQT",
      name: "Example ETF",
      quantity: 10,
      value: 30000,
      currency: "CAD",
      asOf: "2026-11-06",
    },
  ]);
  await saveProviderUser(tx, alice, "snaptrade", "ext-alice", "v1.secret");
  return {
    alice,
    mallory,
    connection,
    account,
    transactions: inserted,
    seriesId,
    alertId: alert!.id,
  };
}

describe("reading as another user returns nothing", () => {
  test("lists are empty", () =>
    withRollback(async (tx) => {
      const { alice, mallory, account } = await world(tx);
      await recordHistory(tx, alice, account.id, { from: "2026-11-01", through: "2026-11-06" });
      expect(await listHistoryStarts(tx, alice)).toEqual(new Map([[account.id, "2026-11-01"]]));
      expect(await listHistoryStarts(tx, mallory)).toEqual(new Map());
      expect(await listAccounts(tx, mallory)).toEqual([]);
      expect(await listConnections(tx, mallory)).toEqual([]);
      expect(await listAllTransactions(tx, mallory)).toEqual([]);
      expect((await listTransactions(tx, mallory)).items).toEqual([]);
      expect(await listSeries(tx, mallory)).toEqual([]);
      expect(await listAlerts(tx, mallory, { includeResolved: true })).toEqual([]);
      expect(await listSnapshots(tx, mallory)).toEqual([]);
      expect(await listHoldings(tx, mallory)).toEqual([]);
    }));

  test("lookups by id return null, even with the right id", () =>
    withRollback(async (tx) => {
      const w = await world(tx);
      expect(await getAccount(tx, w.mallory, w.account.id)).toBeNull();
      expect(await getConnectionForSync(tx, w.mallory, w.connection.id)).toBeNull();
      expect(await getSeries(tx, w.mallory, w.seriesId)).toBeNull();
      expect(await listPriceChanges(tx, w.mallory, w.seriesId)).toEqual([]);
      expect(await getProviderUser(tx, w.mallory, "snaptrade")).toBeNull();
      expect((await listTransactions(tx, w.mallory, { accountId: w.account.id })).items).toEqual(
        [],
      );
      expect((await listTransactions(tx, w.mallory, { seriesId: w.seriesId })).items).toEqual([]);
    }));
});

describe("writing as another user changes nothing", () => {
  test("accounts", () =>
    withRollback(async (tx) => {
      const w = await world(tx);
      expect(
        await updateAccount(tx, w.mallory, w.account.id, { name: "Mine now", balance: 0 }),
      ).toBeNull();
      await recordHistory(tx, w.mallory, w.account.id, {
        from: "2026-12-01",
        through: "2026-12-09",
      });
      expect(await listHistoryRanges(tx, w.mallory, w.account.id)).toEqual([]);
      expect(await listHistoryRanges(tx, w.alice, w.account.id)).toEqual([]);
      expect(await deleteAccount(tx, w.mallory, w.account.id)).toBe(false);
      expect(await getAccount(tx, w.alice, w.account.id)).toMatchObject({
        name: "Chequing",
        balance: 100000,
        historyFrom: null,
        historyThrough: null,
      });
    }));

  test("transactions", () =>
    withRollback(async (tx) => {
      const w = await world(tx);
      await expect(
        insertNewTransactions(tx, w.mallory, w.account.id, [
          {
            date: "2026-11-07",
            amount: -1,
            currency: "CAD",
            description: "X",
            merchant: "X",
            source: "import",
          },
        ]),
      ).rejects.toThrow("Account not found");
      expect(await deleteByProviderIds(tx, w.mallory, w.account.id, ["p1", "p2"])).toBe(0);
      await setTransferPairs(tx, w.mallory, [
        { outflowId: w.transactions[0]!.id, inflowId: w.transactions[1]!.id },
      ]);
      await linkSeriesTransactions(tx, w.mallory, w.seriesId, [w.transactions[1]!.id]);

      const after = await listAllTransactions(tx, w.alice);
      expect(after).toHaveLength(2);
      expect(after.map((t) => t.transferPairId)).toEqual([null, null]);
      expect(after.map((t) => t.seriesId)).toEqual([w.seriesId, null]);
    }));

  test("connections", () =>
    withRollback(async (tx) => {
      const w = await world(tx);
      expect(await reconnect(tx, w.mallory, w.connection.id, "v1.stolen")).toBe(false);
      await recordSyncSuccess(tx, w.mallory, w.connection.id, "cursor-x");
      expect(
        await recordSyncFailure(tx, w.mallory, w.connection.id, {
          kind: "auth",
          code: "X",
          reason: "x",
        }),
      ).toBe(0);
      expect(await disconnectConnection(tx, w.mallory, w.connection.id)).toBe(false);
      expect(await purgeConnection(tx, w.mallory, w.connection.id)).toBe(false);
      expect(await getConnectionForSync(tx, w.alice, w.connection.id)).toMatchObject({
        accessTokenEnc: "v1.x.y.z",
        cursor: null,
        status: "healthy",
        consecutiveFailures: 0,
      });
    }));

  test("series and alerts", () =>
    withRollback(async (tx) => {
      const w = await world(tx);
      expect(
        await updateSeriesDecision(tx, w.mallory, w.seriesId, { status: "dismissed" }),
      ).toBeNull();
      expect(await markAlertRead(tx, w.mallory, w.alertId)).toBeNull();
      expect(await resolveAlerts(tx, w.mallory, "price|")).toBe(0);
      expect(await getSeries(tx, w.alice, w.seriesId)).toMatchObject({ status: "active" });
      expect(await listAlerts(tx, w.alice)).toMatchObject([{ readAt: null, resolvedAt: null }]);
    }));

  test("holdings: replacing as another user does not remove the owner's", () =>
    withRollback(async (tx) => {
      const w = await world(tx);
      // Mallory has an account of her own; she cannot empty Alice's.
      await tx.execute((await import("drizzle-orm")).sql`savepoint before_attempt`);
      await replaceHoldings(tx, w.mallory, w.account.id, []).catch(() => undefined);
      expect(await listHoldings(tx, w.alice)).toHaveLength(1);
    }));

  test("two users may use the same alert key and provider without clashing", () =>
    withRollback(async (tx) => {
      const w = await world(tx);
      const hers = await createAccount(tx, w.mallory, {
        name: "Hers",
        type: "chequing",
        currency: "CAD",
      });
      expect(
        await insertAlerts(tx, w.mallory, [
          { type: "shortfall", dedupeKey: "price|1", message: "m" },
        ]),
      ).toBe(1);
      await saveProviderUser(tx, w.mallory, "snaptrade", "ext-mallory", "v1.other");
      expect((await getProviderUser(tx, w.alice, "snaptrade"))?.externalUserId).toBe("ext-alice");
      expect(await listAccounts(tx, w.mallory)).toMatchObject([{ id: hers.id }]);
    }));
});

describe("deleting a user removes everything they own", () => {
  test("cascade", () =>
    withRollback(async (tx) => {
      const w = await world(tx);
      const {
        users,
        accounts,
        transactions,
        connections,
        alerts,
        holdings,
        historyRanges,
        balanceSnapshots,
        providerUsers,
        funnelSteps,
      } = await import("../schema");
      const { eq } = await import("drizzle-orm");
      await recordHistory(tx, w.alice, w.account.id, { from: "2026-11-01", through: "2026-11-30" });
      await tx.delete(users).where(eq(users.id, w.alice));
      for (const table of [
        accounts,
        transactions,
        connections,
        alerts,
        holdings,
        historyRanges,
        balanceSnapshots,
        providerUsers,
        recurringSeries,
        funnelSteps,
      ]) {
        expect(await tx.select().from(table).where(eq(table.userId, w.alice))).toEqual([]);
      }
    }));
});
