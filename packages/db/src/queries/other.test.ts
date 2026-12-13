import { describe, expect, test } from "vitest";
import type { ReconcileResult } from "@warren/core";
import type { Tx } from "../client";
import { createTestUser, withRollback } from "../testing/harness";
import {
  createAccount,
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
  findConnectionByProviderItem,
  getConnectionForSync,
  listConnections,
  listSyncableConnections,
  purgeConnection,
  reconnect,
  recordSyncFailure,
  recordSyncSuccess,
} from "./connections";
import {
  listHoldings,
  listRates,
  listSnapshots,
  replaceHoldings,
  saveRates,
  saveSnapshot,
} from "./misc";
import {
  applyReconcile,
  getSeries,
  listPriceChanges,
  listSeries,
  updateSeriesDecision,
} from "./recurring";
import { insertNewTransactions, listAllTransactions, setTransferPairs } from "./transactions";

async function userWithAccount(tx: Tx) {
  const userId = await createTestUser(tx);
  const account = await createAccount(tx, userId, {
    name: "Chequing",
    type: "chequing",
    currency: "CAD",
  });
  return { userId, account };
}

describe("accounts", () => {
  test("spending flag defaults from the account type and can be changed", () =>
    withRollback(async (tx) => {
      const userId = await createTestUser(tx);
      const chequing = await createAccount(tx, userId, {
        name: "Chequing",
        type: "chequing",
        currency: "CAD",
      });
      const card = await createAccount(tx, userId, {
        name: "Visa",
        type: "credit",
        currency: "CAD",
        balance: -5000,
      });
      const tfsa = await createAccount(tx, userId, {
        name: "TFSA",
        type: "investment",
        registeredType: "tfsa",
        currency: "CAD",
      });
      expect([chequing.isSpending, card.isSpending, tfsa.isSpending]).toEqual([true, true, false]);
      expect(await updateAccount(tx, userId, tfsa.id, { isSpending: true })).toMatchObject({
        isSpending: true,
      });
      expect(await listAccounts(tx, userId)).toHaveLength(3);
    }));

  test("a provider refresh updates the balance but keeps the user's spending choice", () =>
    withRollback(async (tx) => {
      const userId = await createTestUser(tx);
      const connection = await createConnection(tx, userId, {
        provider: "plaid",
        institution: "Example Bank",
      });
      const input = {
        providerAccountId: "a1",
        name: "Savings",
        type: "savings" as const,
        currency: "CAD",
        balance: 50000,
      };
      const first = await upsertProviderAccount(tx, userId, connection.id, input);
      await updateAccount(tx, userId, first.id, { isSpending: true });
      const second = await upsertProviderAccount(tx, userId, connection.id, {
        ...input,
        balance: 62000,
        balanceAsOf: "2026-12-09",
      });
      expect(second).toMatchObject({
        id: first.id,
        balance: 62000,
        balanceAsOf: "2026-12-09",
        isSpending: true,
      });
      expect(await listAccounts(tx, userId)).toHaveLength(1);
    }));

  test("the day history is known through only moves forward, and not by editing a balance", () =>
    withRollback(async (tx) => {
      const userId = await createTestUser(tx);
      const account = await createAccount(tx, userId, {
        name: "Visa",
        type: "credit",
        currency: "CAD",
        balance: -5000,
        balanceAsOf: "2026-12-09",
      });
      expect(account).toMatchObject({ historyFrom: null, historyThrough: null });

      await recordHistory(tx, userId, account.id, { from: "2026-11-01", through: "2026-11-30" });
      expect(await getAccount(tx, userId, account.id)).toMatchObject({
        historyFrom: "2026-11-01",
        historyThrough: "2026-11-30",
      });
      // An older statement that does not join: remembered, but the newest stretch stands.
      await recordHistory(tx, userId, account.id, { from: "2026-09-01", through: "2026-09-30" });
      expect(await getAccount(tx, userId, account.id)).toMatchObject({
        historyFrom: "2026-11-01",
        historyThrough: "2026-11-30",
      });
      // A range written backwards says nothing.
      await recordHistory(tx, userId, account.id, { from: "2026-12-09", through: "2026-12-01" });
      await recordHistory(tx, userId, account.id, { from: "2026-12-01", through: "2026-12-05" });

      // A balance typed in, on its own account or one a connection feeds, leaves it alone.
      const edited = await updateAccount(tx, userId, account.id, {
        balance: -7500,
        balanceAsOf: "2026-12-09",
      });
      expect(edited).toMatchObject({
        balanceAsOf: "2026-12-09",
        historyFrom: "2026-11-01",
        historyThrough: "2026-12-05",
      });
    }));

  test("stretches of history join only where they touch, in whatever order they arrive", () =>
    withRollback(async (tx) => {
      const userId = await createTestUser(tx);
      const account = await createAccount(tx, userId, {
        name: "Visa",
        type: "credit",
        currency: "CAD",
      });
      const record = (from: string, through: string) =>
        recordHistory(tx, userId, account.id, { from, through });
      const held = async () => {
        const stored = await getAccount(tx, userId, account.id);
        return [stored?.historyFrom, stored?.historyThrough];
      };

      await record("2026-09-01", "2026-09-30");
      // December does not touch September: October and November are not held.
      await record("2026-12-01", "2026-12-09");
      expect(await listHistoryRanges(tx, userId, account.id)).toEqual([
        { from: "2026-09-01", through: "2026-09-30" },
        { from: "2026-12-01", through: "2026-12-09" },
      ]);
      expect(await held()).toEqual(["2026-12-01", "2026-12-09"]);
      // Warren has still seen September: history starts there, at the oldest stretch.
      expect(await listHistoryStarts(tx, userId)).toEqual(new Map([[account.id, "2026-09-01"]]));

      // November ends the day before December begins, so the two join. October is still missing.
      await record("2026-11-01", "2026-11-30");
      expect(await held()).toEqual(["2026-11-01", "2026-12-09"]);
      // One day short of October's end leaves a day unproven.
      await record("2026-10-02", "2026-10-30");
      expect(await held()).toEqual(["2026-11-01", "2026-12-09"]);
      // The whole of October closes both gaps, and everything is one stretch.
      await record("2026-10-01", "2026-10-31");
      expect(await listHistoryRanges(tx, userId, account.id)).toEqual([
        { from: "2026-09-01", through: "2026-12-09" },
      ]);
      expect(await held()).toEqual(["2026-09-01", "2026-12-09"]);

      // A range inside what is held changes nothing.
      await record("2026-10-10", "2026-10-20");
      expect(await held()).toEqual(["2026-09-01", "2026-12-09"]);
    }));

  test("a provider refresh leaves the day history is known through to the sync that sets it", () =>
    withRollback(async (tx) => {
      const userId = await createTestUser(tx);
      const connection = await createConnection(tx, userId, {
        provider: "plaid",
        institution: "Example Bank",
      });
      const input = {
        providerAccountId: "a1",
        name: "Chequing",
        type: "chequing" as const,
        currency: "CAD",
        balance: 50000,
        balanceAsOf: "2026-12-09",
      };
      const first = await upsertProviderAccount(tx, userId, connection.id, input);
      expect(first.historyThrough).toBeNull();
      await recordHistory(tx, userId, first.id, { from: "2026-12-09", through: "2026-12-09" });
      const second = await upsertProviderAccount(tx, userId, connection.id, {
        ...input,
        balanceAsOf: "2026-12-01",
      });
      expect(second).toMatchObject({ balanceAsOf: "2026-12-01", historyThrough: "2026-12-09" });
    }));

  test("large balances survive the round trip exactly", () =>
    withRollback(async (tx) => {
      const userId = await createTestUser(tx);
      const account = await createAccount(tx, userId, {
        name: "House",
        type: "asset",
        currency: "CAD",
        balance: 125000000099,
      });
      expect((await getAccount(tx, userId, account.id))?.balance).toBe(125000000099);
    }));
});

describe("connections", () => {
  test("clients never see the token or cursor", () =>
    withRollback(async (tx) => {
      const userId = await createTestUser(tx);
      await createConnection(tx, userId, {
        provider: "plaid",
        institution: "Example Bank",
        accessTokenEnc: "v1.a.b.c",
      });
      const [seen] = await listConnections(tx, userId);
      expect(Object.keys(seen!).sort()).toEqual(
        [
          "id",
          "institution",
          "lastErrorCode",
          "lastErrorReason",
          "lastSyncedAt",
          "provider",
          "status",
        ].sort(),
      );
      expect(JSON.stringify(seen)).not.toContain("v1.a.b.c");
    }));

  test("failures are counted, classed, and cleared by a success", () =>
    withRollback(async (tx) => {
      const userId = await createTestUser(tx);
      const c = await createConnection(tx, userId, {
        provider: "plaid",
        institution: "Example Bank",
        accessTokenEnc: "t",
      });
      const temporary = {
        kind: "temporary" as const,
        code: "INSTITUTION_DOWN",
        reason: "The bank is not responding.",
      };
      expect(await recordSyncFailure(tx, userId, c.id, temporary)).toBe(1);
      expect(await recordSyncFailure(tx, userId, c.id, temporary)).toBe(2);
      expect(await recordSyncFailure(tx, userId, c.id, temporary)).toBe(3);
      // Three temporary failures stay degraded; the token is still good.
      expect(await getConnectionForSync(tx, userId, c.id)).toMatchObject({
        status: "degraded",
        lastErrorCode: "INSTITUTION_DOWN",
      });

      await recordSyncFailure(tx, userId, c.id, {
        kind: "auth",
        code: "ITEM_LOGIN_REQUIRED",
        reason: "Sign in again.",
      });
      expect((await listConnections(tx, userId))[0]).toMatchObject({ status: "needs_reconnect" });

      await recordSyncSuccess(tx, userId, c.id, "cursor-2");
      expect(await getConnectionForSync(tx, userId, c.id)).toMatchObject({
        status: "healthy",
        consecutiveFailures: 0,
        cursor: "cursor-2",
        lastErrorCode: null,
      });
      expect((await listConnections(tx, userId))[0]?.lastSyncedAt).not.toBeNull();
    }));

  test("reconnecting stores the new token and clears the error", () =>
    withRollback(async (tx) => {
      const userId = await createTestUser(tx);
      const c = await createConnection(tx, userId, {
        provider: "plaid",
        institution: "Example Bank",
        accessTokenEnc: "old",
      });
      await recordSyncFailure(tx, userId, c.id, { kind: "auth", code: "X", reason: "x" });
      expect(await reconnect(tx, userId, c.id, "new")).toBe(true);
      expect(await getConnectionForSync(tx, userId, c.id)).toMatchObject({
        accessTokenEnc: "new",
        status: "healthy",
        consecutiveFailures: 0,
      });
    }));

  test("disconnecting forgets the token but keeps accounts and history", () =>
    withRollback(async (tx) => {
      const userId = await createTestUser(tx);
      const c = await createConnection(tx, userId, {
        provider: "plaid",
        institution: "Example Bank",
        accessTokenEnc: "t",
      });
      const account = await upsertProviderAccount(tx, userId, c.id, {
        providerAccountId: "a1",
        name: "Chequing",
        type: "chequing",
        currency: "CAD",
        balance: 1,
      });
      await insertNewTransactions(tx, userId, account.id, [
        {
          date: "2026-11-05",
          amount: -100,
          currency: "CAD",
          description: "X",
          merchant: "X",
          source: "plaid",
          providerId: "p1",
        },
      ]);
      expect(await disconnectConnection(tx, userId, c.id)).toBe(true);
      expect(await getConnectionForSync(tx, userId, c.id)).toMatchObject({
        status: "disconnected",
        accessTokenEnc: null,
        cursor: null,
      });
      expect(await listAccounts(tx, userId)).toHaveLength(1);
      expect(await listAllTransactions(tx, userId)).toHaveLength(1);
      expect((await listSyncableConnections(tx)).some((s) => s.id === c.id)).toBe(false);
    }));

  test("purging deletes the connection with its accounts and transactions", () =>
    withRollback(async (tx) => {
      const userId = await createTestUser(tx);
      const c = await createConnection(tx, userId, {
        provider: "plaid",
        institution: "Example Bank",
        accessTokenEnc: "t",
      });
      const account = await upsertProviderAccount(tx, userId, c.id, {
        providerAccountId: "a1",
        name: "Chequing",
        type: "chequing",
        currency: "CAD",
        balance: 1,
      });
      const manual = await createAccount(tx, userId, {
        name: "Car",
        type: "asset",
        currency: "CAD",
      });
      await insertNewTransactions(tx, userId, account.id, [
        {
          date: "2026-11-05",
          amount: -100,
          currency: "CAD",
          description: "X",
          merchant: "X",
          source: "plaid",
          providerId: "p1",
        },
      ]);
      expect(await purgeConnection(tx, userId, c.id)).toBe(true);
      expect(await listConnections(tx, userId)).toEqual([]);
      expect((await listAccounts(tx, userId)).map((a) => a.id)).toEqual([manual.id]);
      expect(await listAllTransactions(tx, userId)).toEqual([]);
    }));

  test("a sync that finishes after a disconnect does not bring the connection back", () =>
    withRollback(async (tx) => {
      const userId = await createTestUser(tx);
      const c = await createConnection(tx, userId, {
        provider: "plaid",
        institution: "Example Bank",
        accessTokenEnc: "t",
      });
      expect(await recordSyncSuccess(tx, userId, c.id, "cursor-1")).toBe(true);
      await disconnectConnection(tx, userId, c.id);

      expect(await recordSyncSuccess(tx, userId, c.id, "cursor-2")).toBe(false);
      expect(
        await recordSyncFailure(tx, userId, c.id, { kind: "auth", code: "X", reason: "x" }),
      ).toBe(0);
      expect(await getConnectionForSync(tx, userId, c.id)).toMatchObject({
        status: "disconnected",
        cursor: null,
        accessTokenEnc: null,
        consecutiveFailures: 0,
        lastErrorCode: null,
      });
    }));

  test("purging un-pairs transfers whose other half is in an account that remains", () =>
    withRollback(async (tx) => {
      const userId = await createTestUser(tx);
      const c = await createConnection(tx, userId, {
        provider: "plaid",
        institution: "Example Bank",
        accessTokenEnc: "t",
      });
      const linked = await upsertProviderAccount(tx, userId, c.id, {
        providerAccountId: "a1",
        name: "Chequing",
        type: "chequing",
        currency: "CAD",
        balance: 1,
      });
      const manual = await createAccount(tx, userId, {
        name: "Savings",
        type: "savings",
        currency: "CAD",
      });
      const row = (amount: number, providerId: string | null) => ({
        date: "2026-11-05",
        amount,
        currency: "CAD",
        description: "TRANSFER",
        merchant: "TRANSFER",
        source: providerId ? ("plaid" as const) : ("import" as const),
        providerId,
      });
      const [out] = (await insertNewTransactions(tx, userId, linked.id, [row(-50000, "p1")]))
        .inserted;
      const [inn] = (await insertNewTransactions(tx, userId, manual.id, [row(50000, null)]))
        .inserted;
      await setTransferPairs(tx, userId, [{ outflowId: out!.id, inflowId: inn!.id }]);

      expect(await purgeConnection(tx, userId, c.id)).toBe(true);
      const left = await listAllTransactions(tx, userId);
      expect(left.map((t) => [t.id, t.transferPairId])).toEqual([[inn!.id, null]]);
    }));

  test("a webhook finds its connection by the provider's item id", () =>
    withRollback(async (tx) => {
      const userId = await createTestUser(tx);
      const c = await createConnection(tx, userId, {
        provider: "plaid",
        institution: "Example Bank",
        providerItemId: "item-9",
        accessTokenEnc: "t",
      });
      expect(await findConnectionByProviderItem(tx, "plaid", "item-9")).toEqual({
        id: c.id,
        userId,
      });
      expect(await findConnectionByProviderItem(tx, "snaptrade", "item-9")).toBeNull();
      expect(await findConnectionByProviderItem(tx, "plaid", "missing")).toBeNull();
      expect(
        (await listSyncableConnections(tx)).some((s) => s.id === c.id && s.userId === userId),
      ).toBe(true);
    }));
});

describe("alerts", () => {
  test("the same event alerts once", () =>
    withRollback(async (tx) => {
      const userId = await createTestUser(tx);
      const alert = {
        type: "shortfall" as const,
        dedupeKey: "shortfall|2026-12-11",
        message: "Short before payday.",
      };
      expect(await insertAlerts(tx, userId, [alert])).toBe(1);
      expect(
        await insertAlerts(tx, userId, [alert, { ...alert, dedupeKey: "shortfall|2026-12-25" }]),
      ).toBe(1);
      expect(await listAlerts(tx, userId)).toHaveLength(2);
    }));

  test("reading and resolving", () =>
    withRollback(async (tx) => {
      const userId = await createTestUser(tx);
      await insertAlerts(tx, userId, [
        { type: "shortfall", dedupeKey: "shortfall|2026-12-11", message: "a" },
        { type: "shortfall", dedupeKey: "shortfall|2026-12-25", message: "b" },
        { type: "price_increase", dedupeKey: "price|s1|2026-12-01", message: "c" },
      ]);
      const [first] = await listAlerts(tx, userId);
      expect((await markAlertRead(tx, userId, first!.id))?.readAt).not.toBeNull();

      // The current shortfall stays open; the older one is resolved; other types untouched.
      expect(await resolveAlerts(tx, userId, "shortfall|", "shortfall|2026-12-25")).toBe(1);
      expect((await listAlerts(tx, userId)).map((a) => a.dedupeKey).sort()).toEqual([
        "price|s1|2026-12-01",
        "shortfall|2026-12-25",
      ]);
      expect(await listAlerts(tx, userId, { includeResolved: true })).toHaveLength(3);
      // A resolved alert that happens again is reopened, so the user is told again.
      expect(
        await insertAlerts(tx, userId, [
          { type: "shortfall", dedupeKey: "shortfall|2026-12-11", message: "a" },
        ]),
      ).toBe(1);
    }));
});

describe("recurring series", () => {
  const baseSeries = (accountId: string) => ({
    accountId,
    merchant: "NETFLIX",
    displayName: null,
    kind: "subscription" as const,
    direction: "outflow" as const,
    interval: "monthly" as const,
    amount: 1649,
    currency: "CAD",
    amountKind: "fixed" as const,
    confidence: "high" as const,
    status: "active" as const,
    confirmed: false,
    lastDate: "2026-11-05",
    nextDate: "2026-12-05",
    occurrences: 3,
  });

  test("a detection run is stored with links, price changes and alerts pointing at the new series", () =>
    withRollback(async (tx) => {
      const { userId, account } = await userWithAccount(tx);
      const { inserted } = await insertNewTransactions(
        tx,
        userId,
        account.id,
        ["2026-09-05", "2026-10-05", "2026-11-05"].map((date) => ({
          date,
          amount: -1649,
          currency: "CAD",
          description: "NETFLIX",
          merchant: "NETFLIX",
          source: "import" as const,
        })),
      );
      const result: ReconcileResult = {
        creates: [
          {
            tempKey: "new-1",
            series: baseSeries(account.id),
            transactionIds: inserted.map((t) => t.id),
            priceChanges: [{ date: "2026-10-05", oldAmount: 1499, newAmount: 1649 }],
          },
        ],
        updates: [],
        alerts: [
          {
            type: "new_series",
            seriesRef: "new-1",
            dedupeKey: "new|NETFLIX",
            message: "New: Netflix",
          },
        ],
      };
      expect(await applyReconcile(tx, userId, result)).toEqual({
        created: 1,
        updated: 0,
        alerts: 1,
      });

      const [series] = await listSeries(tx, userId);
      expect(series).toMatchObject({ merchant: "NETFLIX", amount: 1649 });
      expect((await listAllTransactions(tx, userId)).every((t) => t.seriesId === series!.id)).toBe(
        true,
      );
      expect(await listPriceChanges(tx, userId, series!.id)).toEqual([
        { seriesId: series!.id, date: "2026-10-05", oldAmount: 1499, newAmount: 1649 },
      ]);
      expect(await listAlerts(tx, userId)).toMatchObject([
        { seriesId: series!.id, type: "new_series" },
      ]);

      // A later run updates the same series; repeated price changes and alerts are not duplicated.
      const later: ReconcileResult = {
        creates: [],
        updates: [
          {
            id: series!.id,
            patch: { amount: 1899, lastDate: "2026-12-05", nextDate: "2027-01-05", occurrences: 4 },
            transactionIds: null,
            priceChanges: [
              { date: "2026-10-05", oldAmount: 1499, newAmount: 1649 },
              { date: "2026-12-05", oldAmount: 1649, newAmount: 1899 },
            ],
          },
        ],
        alerts: [
          {
            type: "new_series",
            seriesRef: "new-1",
            dedupeKey: "new|NETFLIX",
            message: "New: Netflix",
          },
          {
            type: "price_increase",
            seriesRef: series!.id,
            dedupeKey: `price|${series!.id}|2026-12-05`,
            message: "Netflix went up",
          },
        ],
      };
      expect(await applyReconcile(tx, userId, later)).toEqual({
        created: 0,
        updated: 1,
        alerts: 1,
      });
      expect(await getSeries(tx, userId, series!.id)).toMatchObject({
        amount: 1899,
        occurrences: 4,
      });
      expect(await listPriceChanges(tx, userId, series!.id)).toHaveLength(2);
      // transactionIds null means the links were left alone.
      expect((await listAllTransactions(tx, userId)).every((t) => t.seriesId === series!.id)).toBe(
        true,
      );
    }));

  test("the user's decisions are stored", () =>
    withRollback(async (tx) => {
      const { userId, account } = await userWithAccount(tx);
      await applyReconcile(tx, userId, {
        creates: [
          { tempKey: "k", series: baseSeries(account.id), transactionIds: [], priceChanges: [] },
        ],
        updates: [],
        alerts: [],
      });
      const [series] = await listSeries(tx, userId);
      const updated = await updateSeriesDecision(tx, userId, series!.id, {
        displayName: "Family Netflix",
        kind: "bill",
        confirmed: true,
        status: "cancelled",
      });
      expect(updated).toMatchObject({
        displayName: "Family Netflix",
        kind: "bill",
        confirmed: true,
        status: "cancelled",
      });
      expect(await updateSeriesDecision(tx, userId, series!.id, {})).toMatchObject({
        displayName: "Family Netflix",
      });
    }));
});

describe("snapshots, holdings and rates", () => {
  test("one snapshot per account per day; the later write wins", () =>
    withRollback(async (tx) => {
      const { userId, account } = await userWithAccount(tx);
      await saveSnapshot(tx, userId, {
        accountId: account.id,
        date: "2026-12-08",
        balance: 100,
        currency: "CAD",
      });
      await saveSnapshot(tx, userId, {
        accountId: account.id,
        date: "2026-12-09",
        balance: 200,
        currency: "CAD",
      });
      await saveSnapshot(tx, userId, {
        accountId: account.id,
        date: "2026-12-09",
        balance: 250,
        currency: "CAD",
      });
      expect((await listSnapshots(tx, userId)).map((s) => [s.date, s.balance])).toEqual([
        ["2026-12-08", 100],
        ["2026-12-09", 250],
      ]);
      expect(await listSnapshots(tx, userId, "2026-12-09")).toHaveLength(1);
    }));

  test("holdings are replaced as a set", () =>
    withRollback(async (tx) => {
      const { userId, account } = await userWithAccount(tx);
      const holding = (symbol: string, quantity: number) => ({
        symbol,
        name: symbol,
        quantity,
        value: 1000,
        currency: "CAD",
        asOf: "2026-12-09",
      });
      await replaceHoldings(tx, userId, account.id, [holding("AAA", 1.5), holding("BBB", 2)]);
      await replaceHoldings(tx, userId, account.id, [holding("CCC", 0.25)]);
      expect((await listHoldings(tx, userId)).map((h) => [h.symbol, h.quantity])).toEqual([
        ["CCC", 0.25],
      ]);
    }));

  test("rates are stored once per day and pair", () =>
    withRollback(async (tx) => {
      await saveRates(tx, [{ date: "1999-01-04", from: "USD", to: "CAD", rate: 1.5 }]);
      await saveRates(tx, [{ date: "1999-01-04", from: "USD", to: "CAD", rate: 1.52 }]);
      const stored = (await listRates(tx)).filter((r) => r.date === "1999-01-04");
      expect(stored).toEqual([{ date: "1999-01-04", from: "USD", to: "CAD", rate: 1.52 }]);
    }));
});
