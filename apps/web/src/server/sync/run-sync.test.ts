import {
  createConnection,
  getConnectionForSync,
  listAccounts,
  listAlerts,
  listAllTransactions,
  listHoldings,
  listSeries,
  listSnapshots,
  type Executor,
} from "@warren/db";
import { createTestUser, withRollback } from "@warren/db/testing";
import {
  FakeProvider,
  parseStatement,
  ProviderError,
  type RawTransaction,
} from "@warren/providers";
import { describe, expect, test } from "vitest";
import { importStatement } from "./import-statement";
import { runSync, type SyncDeps } from "./run-sync";

const TODAY = "2026-12-09";

const chequing = {
  providerAccountId: "p-chq",
  name: "Chequing",
  type: "chequing" as const,
  currency: "CAD",
  balance: 250000,
  balanceAsOf: TODAY,
};

const row = (
  providerId: string,
  date: string,
  amount: number,
  description: string,
): RawTransaction => ({
  providerAccountId: "p-chq",
  providerId,
  date,
  amount,
  currency: "CAD",
  description,
});

/** Four monthly charges and three fortnightly deposits: enough for detection to find both. */
const history = [
  row("n1", "2026-08-10", -1899, "NETFLIX.COM"),
  row("n2", "2026-09-10", -1899, "NETFLIX.COM"),
  row("n3", "2026-10-10", -1899, "NETFLIX.COM"),
  row("n4", "2026-11-10", -1899, "NETFLIX.COM"),
  row("p1", "2026-10-30", 240000, "PAYROLL DEPOSIT NORTHWIND"),
  row("p2", "2026-11-13", 240000, "PAYROLL DEPOSIT NORTHWIND"),
  row("p3", "2026-11-27", 240000, "PAYROLL DEPOSIT NORTHWIND"),
];

async function setUp(tx: Executor, fake = new FakeProvider()) {
  const userId = await createTestUser(tx);
  const connection = await createConnection(tx, userId, {
    provider: "plaid",
    institution: "Fake Bank",
    providerItemId: "item-1",
    accessTokenEnc: "sealed",
  });
  fake.accounts = [chequing];
  const deps: SyncDeps = { provider: fake, decrypt: (sealed) => `opened:${sealed}`, today: TODAY };
  return { userId, connectionId: connection.id, fake, deps };
}

describe("runSync", () => {
  test("a first sync stores accounts and activity, then finds what repeats", () =>
    withRollback(async (tx) => {
      const { userId, connectionId, fake, deps } = await setUp(tx);
      fake.page(null, { added: history, removed: [], cursor: "c1", hasMore: false });

      const outcome = await runSync(tx, deps, userId, connectionId);
      expect(outcome).toMatchObject({ status: "ok", added: 7, updated: 0, skipped: 0, removed: 0 });

      const accounts = await listAccounts(tx, userId);
      expect(accounts).toMatchObject([
        { name: "Chequing", balance: 250000, balanceAsOf: TODAY, connectionId },
      ]);
      expect(await listAllTransactions(tx, userId)).toHaveLength(7);
      expect(
        (await listSeries(tx, userId)).map((s) => [s.merchant, s.kind, s.interval]).sort(),
      ).toEqual([
        ["NETFLIX", "subscription", "monthly"],
        ["NORTHWIND", "income", "biweekly"],
      ]);
      expect(await listSnapshots(tx, userId)).toMatchObject([{ date: TODAY, balance: 250000 }]);

      const stored = await getConnectionForSync(tx, userId, connectionId);
      expect(stored).toMatchObject({
        status: "healthy",
        cursor: "c1",
        consecutiveFailures: 0,
        lastErrorCode: null,
      });
      expect(stored?.lastSyncedAt).toBeInstanceOf(Date);
    }));

  test("the next sync asks from the stored cursor and follows pages to the end", () =>
    withRollback(async (tx) => {
      const { userId, connectionId, fake, deps } = await setUp(tx);
      fake
        .page(null, { added: history.slice(0, 3), removed: [], cursor: "c1", hasMore: true })
        .page("c1", { added: history.slice(3), removed: [], cursor: "c2", hasMore: false })
        .page("c2", {
          added: [row("n5", "2026-12-08", -1899, "NETFLIX.COM")],
          removed: [],
          cursor: "c3",
          hasMore: false,
        });

      expect(await runSync(tx, deps, userId, connectionId)).toMatchObject({
        status: "ok",
        added: 7,
      });
      expect(await runSync(tx, deps, userId, connectionId)).toMatchObject({
        status: "ok",
        added: 1,
      });
      expect(fake.cursorsSeen).toEqual([null, "c1", "c2"]);
      expect((await getConnectionForSync(tx, userId, connectionId))?.cursor).toBe("c3");
    }));

  test("the same page delivered twice adds nothing the second time", () =>
    withRollback(async (tx) => {
      const { userId, connectionId, fake, deps } = await setUp(tx);
      fake
        .page(null, { added: history, removed: [], cursor: "c1", hasMore: false })
        .page("c1", { added: history, removed: [], cursor: "c1", hasMore: false });

      await runSync(tx, deps, userId, connectionId);
      const again = await runSync(tx, deps, userId, connectionId);
      expect(again).toMatchObject({ status: "ok", added: 0, updated: 7 });
      expect(await listAllTransactions(tx, userId)).toHaveLength(7);
      expect(await listSeries(tx, userId)).toHaveLength(2);
    }));

  test("a transaction the provider withdraws is removed", () =>
    withRollback(async (tx) => {
      const { userId, connectionId, fake, deps } = await setUp(tx);
      fake
        .page(null, { added: history, removed: [], cursor: "c1", hasMore: false })
        .page("c1", {
          added: [],
          removed: [{ providerAccountId: "p-chq", providerId: "n4" }],
          cursor: "c2",
          hasMore: false,
        });
      await runSync(tx, deps, userId, connectionId);
      expect(await runSync(tx, deps, userId, connectionId)).toMatchObject({
        status: "ok",
        removed: 1,
      });
      expect(await listAllTransactions(tx, userId)).toHaveLength(6);
    }));

  test("a provider error leaves the data untouched and records a plain reason", () =>
    withRollback(async (tx) => {
      const { userId, connectionId, fake, deps } = await setUp(tx);
      fake.page(null, { added: history, removed: [], cursor: "c1", hasMore: false });
      await runSync(tx, deps, userId, connectionId);

      fake.accounts = [{ ...chequing, balance: 1 }];
      fake.failNext = new ProviderError(
        "temporary",
        "INSTITUTION_DOWN",
        "The bank is not answering right now.",
      );
      const outcome = await runSync(tx, deps, userId, connectionId);
      expect(outcome).toEqual({
        status: "failed",
        kind: "temporary",
        code: "INSTITUTION_DOWN",
        reason: "The bank is not answering right now.",
        consecutiveFailures: 1,
      });
      expect(await listAccounts(tx, userId)).toMatchObject([{ balance: 250000 }]);
      expect(await listAllTransactions(tx, userId)).toHaveLength(7);
      expect(await getConnectionForSync(tx, userId, connectionId)).toMatchObject({
        status: "degraded",
        cursor: "c1",
        lastErrorCode: "INSTITUTION_DOWN",
        lastErrorReason: "The bank is not answering right now.",
      });
      expect(await listAlerts(tx, userId)).not.toContainEqual(
        expect.objectContaining({ type: "connection_failing" }),
      );
    }));

  test("a failure part-way through the pages writes none of them", () =>
    withRollback(async (tx) => {
      const { userId, connectionId, fake, deps } = await setUp(tx);
      fake.page(null, { added: history, removed: [], cursor: "c1", hasMore: true });
      const original = fake.fetchActivity.bind(fake);
      fake.fetchActivity = (conn, cursor) => {
        if (cursor === "c1")
          throw new ProviderError("temporary", "TIMEOUT", "The bank took too long to answer.");
        return original(conn, cursor);
      };
      expect(await runSync(tx, deps, userId, connectionId)).toMatchObject({
        status: "failed",
        code: "TIMEOUT",
      });
      expect(await listAccounts(tx, userId)).toEqual([]);
      expect(await listAllTransactions(tx, userId)).toEqual([]);
      expect((await getConnectionForSync(tx, userId, connectionId))?.cursor).toBeNull();
    }));

  test("three failures in a row raise one alert; a success clears it", () =>
    withRollback(async (tx) => {
      const { userId, connectionId, fake, deps } = await setUp(tx);
      fake.failAlways = new ProviderError(
        "temporary",
        "INSTITUTION_DOWN",
        "The bank is not answering right now.",
      );
      for (let i = 0; i < 4; i++) await runSync(tx, deps, userId, connectionId);

      const failing = (await listAlerts(tx, userId)).filter((a) => a.type === "connection_failing");
      expect(failing).toHaveLength(1);
      expect(failing[0]).toMatchObject({ connectionId });
      expect(await getConnectionForSync(tx, userId, connectionId)).toMatchObject({
        status: "degraded",
        consecutiveFailures: 4,
      });

      fake.failAlways = null;
      expect(await runSync(tx, deps, userId, connectionId)).toMatchObject({ status: "ok" });
      expect((await listAlerts(tx, userId)).filter((a) => a.type === "connection_failing")).toEqual(
        [],
      );
      expect(await getConnectionForSync(tx, userId, connectionId)).toMatchObject({
        status: "healthy",
        consecutiveFailures: 0,
      });
    }));

  test("a login failure asks the user to reconnect straight away", () =>
    withRollback(async (tx) => {
      const { userId, connectionId, fake, deps } = await setUp(tx);
      fake.failNext = new ProviderError(
        "auth",
        "LOGIN_REQUIRED",
        "Your bank needs you to sign in again.",
      );
      expect(await runSync(tx, deps, userId, connectionId)).toMatchObject({
        status: "failed",
        kind: "auth",
      });
      expect((await getConnectionForSync(tx, userId, connectionId))?.status).toBe(
        "needs_reconnect",
      );
      expect((await listAlerts(tx, userId)).map((a) => a.type)).toEqual(["needs_reconnect"]);
    }));

  test("an unexpected error is recorded with a fixed sentence, never its own message", () =>
    withRollback(async (tx) => {
      const { userId, connectionId, fake, deps } = await setUp(tx);
      fake.failNext = new Error("token=abc123 rejected by upstream");
      const outcome = await runSync(tx, deps, userId, connectionId);
      expect(outcome).toMatchObject({ status: "failed", kind: "temporary", code: "UNEXPECTED" });
      expect(JSON.stringify(outcome)).not.toContain("abc123");
      expect((await getConnectionForSync(tx, userId, connectionId))?.lastErrorReason).not.toContain(
        "abc123",
      );
    }));

  test("the provider receives the decrypted token, and a brokerage's holdings are stored", () =>
    withRollback(async (tx) => {
      const fake = new FakeProvider("snaptrade");
      const { userId, connectionId, deps } = await setUp(tx, fake);
      fake.accounts = [
        {
          ...chequing,
          providerAccountId: "p-tfsa",
          name: "TFSA",
          type: "investment",
          registeredType: "tfsa",
        },
      ];
      fake.holdings = [
        {
          providerAccountId: "p-tfsa",
          symbol: "XEQT",
          name: "Equity ETF",
          quantity: 10,
          value: 36000,
          currency: "CAD",
          asOf: TODAY,
        },
      ];
      let seen: string | null = null;
      const original = fake.fetchAccounts.bind(fake);
      fake.fetchAccounts = (conn?: { accessToken: string | null }) => {
        seen = conn?.accessToken ?? null;
        return original();
      };
      await runSync(tx, deps, userId, connectionId);
      expect(seen).toBe("opened:sealed");
      expect(await listHoldings(tx, userId)).toMatchObject([{ symbol: "XEQT", value: 36000 }]);
      expect(await listAccounts(tx, userId)).toMatchObject([
        { registeredType: "tfsa", isSpending: false },
      ]);
    }));

  test("another user's connection is not found", () =>
    withRollback(async (tx) => {
      const { connectionId, deps } = await setUp(tx);
      const mallory = await createTestUser(tx, "mallory");
      expect(await runSync(tx, deps, mallory, connectionId)).toEqual({ status: "not_found" });
    }));
});

const STATEMENT = [
  "2026-08-10,NETFLIX.COM 866-579-7172 ON,18.99,",
  "2026-09-10,NETFLIX.COM 866-579-7172 ON,18.99,",
  "2026-10-11,NETFLIX.COM 866-579-7172 ON,18.99,",
  "2026-11-10,NETFLIX.COM 866-579-7172 ON,18.99,",
  "2026-10-30,PAYROLL DEPOSIT NORTHWIND,,2400.00",
  "2026-11-13,PAYROLL DEPOSIT NORTHWIND,,2400.00",
  "2026-11-27,PAYROLL DEPOSIT NORTHWIND,,2400.00",
].join("\n");
const statement = () => parseStatement(new TextEncoder().encode(STATEMENT));

describe("sync and import of the same period", () => {
  test("sync, then importing the statement for the same period, adds nothing", () =>
    withRollback(async (tx) => {
      const { userId, connectionId, fake, deps } = await setUp(tx);
      fake.page(null, { added: history, removed: [], cursor: "c1", hasMore: false });
      await runSync(tx, deps, userId, connectionId);
      const [account] = await listAccounts(tx, userId);

      const result = await importStatement(tx, userId, account?.id as string, statement(), {
        today: TODAY,
      });
      expect(result).toEqual({ format: "cibc-csv", added: 0, skipped: 7 });
      expect(await listAllTransactions(tx, userId)).toHaveLength(7);
      // The provider keeps this account's balance, so the import did not touch it.
      expect((await listAccounts(tx, userId))[0]).toMatchObject({ balance: 250000 });
    }));

  test("import, then a sync of the same period, adds nothing and records the provider ids", () =>
    withRollback(async (tx) => {
      const { userId, connectionId, fake, deps } = await setUp(tx);
      // The account exists first, as after an earlier sync that returned no activity.
      await runSync(tx, deps, userId, connectionId);
      const [account] = await listAccounts(tx, userId);
      await importStatement(tx, userId, account?.id as string, statement(), { today: TODAY });

      fake.page(null, { added: history, removed: [], cursor: "c1", hasMore: false });
      expect(await runSync(tx, deps, userId, connectionId)).toMatchObject({
        status: "ok",
        added: 0,
        skipped: 7,
      });
      const stored = await listAllTransactions(tx, userId);
      expect(stored).toHaveLength(7);
      expect(stored.every((t) => t.providerId !== null)).toBe(true);
    }));
});
