import {
  createConnection,
  disconnectConnection,
  getConnectionForSync,
  insertAlerts,
  listAccounts,
  listAlerts,
  listAllTransactions,
  listHoldings,
  listSeries,
  listSnapshots,
  reconnect,
  resolveAlerts,
  updateAccount,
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
import { analyse } from "./analyse";
import { importStatement } from "./import-statement";
import { runSync, type SyncDeps } from "./run-sync";
import { seedDemo } from "./seed-demo";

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
        {
          name: "Chequing",
          balance: 250000,
          balanceAsOf: TODAY,
          connectionId,
          historyThrough: TODAY,
        },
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
      fake.page(null, { added: history, removed: [], cursor: "c1", hasMore: false }).page("c1", {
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

  test("each successful sync moves the day history is known through to the sync day, never back", () =>
    withRollback(async (tx) => {
      const { userId, connectionId, fake, deps } = await setUp(tx);
      // The provider dates its balance days before the sync. That date is not the one used.
      fake.accounts = [{ ...chequing, balanceAsOf: "2026-12-01" }];
      fake.page(null, { added: history, removed: [], cursor: "c1", hasMore: false });
      await runSync(tx, deps, userId, connectionId);
      expect(await listAccounts(tx, userId)).toMatchObject([
        { balanceAsOf: "2026-12-01", historyThrough: TODAY },
      ]);

      // A quiet day: nothing new, and the account is still known complete through it.
      fake.page("c1", { added: [], removed: [], cursor: "c2", hasMore: false });
      await runSync(tx, { ...deps, today: "2026-12-10" }, userId, connectionId);
      expect(await listAccounts(tx, userId)).toMatchObject([{ historyThrough: "2026-12-10" }]);

      // A failed sync proves nothing about the day it ran.
      fake.failNext = new ProviderError("temporary", "INSTITUTION_DOWN", "Not answering.");
      await runSync(tx, { ...deps, today: "2026-12-11" }, userId, connectionId);
      expect(await listAccounts(tx, userId)).toMatchObject([{ historyThrough: "2026-12-10" }]);

      // A run handed an earlier day (a delayed job) does not wind it back.
      fake.page("c2", { added: [], removed: [], cursor: "c3", hasMore: false });
      await runSync(tx, { ...deps, today: "2026-12-09" }, userId, connectionId);
      expect(await listAccounts(tx, userId)).toMatchObject([{ historyThrough: "2026-12-10" }]);
    }));

  test("a sync that carries on from a cursor extends the history held, however long it has been", () =>
    withRollback(async (tx) => {
      const { userId, connectionId, fake, deps } = await setUp(tx);
      fake.page(null, { added: history, removed: [], cursor: "c1", hasMore: false });
      await runSync(tx, deps, userId, connectionId);
      // From the oldest transaction the provider sent, through the day of the sync.
      expect(await listAccounts(tx, userId)).toMatchObject([
        { historyFrom: "2026-08-10", historyThrough: TODAY },
      ]);

      // Three weeks without a sync. The cursor brings everything since, so nothing is missing.
      fake.page("c1", {
        added: [row("p4", "2026-12-24", 240000, "PAYROLL DEPOSIT NORTHWIND")],
        removed: [],
        cursor: "c2",
        hasMore: false,
      });
      await runSync(tx, { ...deps, today: "2026-12-30" }, userId, connectionId);
      expect(await listAccounts(tx, userId)).toMatchObject([
        { historyFrom: "2026-08-10", historyThrough: "2026-12-30" },
      ]);
    }));

  test("older history that arrives by the cursor moves the start of the history held back", () =>
    withRollback(async (tx) => {
      const { userId, connectionId, fake, deps } = await setUp(tx);
      // As Plaid does it: the last month first, the years before it on a later sync.
      const recent = history.filter((t) => t.date >= "2026-11-10");
      const older = history.filter((t) => t.date < "2026-11-10");
      fake.page(null, { added: recent, removed: [], cursor: "c1", hasMore: false });
      await runSync(tx, deps, userId, connectionId);
      expect(await listAccounts(tx, userId)).toMatchObject([
        { historyFrom: "2026-11-10", historyThrough: TODAY },
      ]);

      fake.page("c1", { added: older, removed: [], cursor: "c2", hasMore: false });
      await runSync(tx, deps, userId, connectionId);
      expect(await listAllTransactions(tx, userId)).toHaveLength(history.length);
      expect(await listAccounts(tx, userId)).toMatchObject([
        { historyFrom: "2026-08-10", historyThrough: TODAY },
      ]);
    }));

  test("an account the bank sends nothing for is complete as far back as the fetch reached", () =>
    withRollback(async (tx) => {
      const { userId, connectionId, fake, deps } = await setUp(tx);
      fake.accounts = [chequing, { ...chequing, providerAccountId: "acc-unused", name: "Unused" }];
      const recent = history.filter((t) => t.date >= "2026-11-10");
      const older = history.filter((t) => t.date < "2026-11-10");
      fake.page(null, { added: recent, removed: [], cursor: "c1", hasMore: false });
      await runSync(tx, deps, userId, connectionId);
      fake.page("c1", { added: older, removed: [], cursor: "c2", hasMore: false });
      await runSync(tx, deps, userId, connectionId);
      const unused = (await listAccounts(tx, userId)).find((a) => a.name === "Unused");
      expect(unused).toMatchObject({ historyFrom: "2026-08-10", historyThrough: TODAY });
    }));

  test("a sync from the start that begins after the held history stops does not join it", () =>
    withRollback(async (tx) => {
      const { userId, connectionId, fake, deps } = await setUp(tx);
      fake.page(null, { added: history, removed: [], cursor: "c1", hasMore: false });
      await runSync(tx, deps, userId, connectionId);

      // The user disconnects, and months later signs in again to a new connection at the
      // bank, which only keeps the last few weeks.
      await disconnectConnection(tx, userId, connectionId);
      await reconnect(tx, userId, connectionId, "sealed-new", "item-2");
      const later = { ...deps, today: "2027-04-20" };
      fake.page(null, {
        added: [row("x1", "2027-04-02", -1899, "NETFLIX.COM")],
        removed: [],
        cursor: "d1",
        hasMore: false,
      });
      await runSync(tx, later, userId, connectionId);
      // December to March was never fetched, so the history "kept" may use starts in April.
      expect(await listAccounts(tx, userId)).toMatchObject([
        { historyFrom: "2027-04-02", historyThrough: "2027-04-20" },
      ]);
    }));

  test("a sync from the start that reaches back into the held history joins it", () =>
    withRollback(async (tx) => {
      const { userId, connectionId, fake, deps } = await setUp(tx);
      fake.page(null, { added: history, removed: [], cursor: "c1", hasMore: false });
      await runSync(tx, deps, userId, connectionId);
      await disconnectConnection(tx, userId, connectionId);
      await reconnect(tx, userId, connectionId, "sealed-new", "item-2");
      fake.page(null, {
        added: [
          row("y1", "2026-11-27", 240000, "PAYROLL DEPOSIT NORTHWIND"),
          row("y2", "2026-12-11", 240000, "PAYROLL DEPOSIT NORTHWIND"),
        ],
        removed: [],
        cursor: "d1",
        hasMore: false,
      });
      await runSync(tx, { ...deps, today: "2026-12-20" }, userId, connectionId);
      expect(await listAccounts(tx, userId)).toMatchObject([
        { historyFrom: "2026-08-10", historyThrough: "2026-12-20" },
      ]);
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
        recorded: true,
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

  test("a login that stays broken is one open alert, however many days it fails", () =>
    withRollback(async (tx) => {
      const { userId, connectionId, fake, deps } = await setUp(tx);
      const login = new ProviderError("auth", "LOGIN_REQUIRED", "Sign in again.");
      const reconnect = async () =>
        (await listAlerts(tx, userId)).filter((a) => a.type === "needs_reconnect");

      fake.failAlways = login;
      for (const today of ["2026-12-09", "2026-12-10", "2026-12-11", "2026-12-12"]) {
        await runSync(tx, { ...deps, today }, userId, connectionId);
      }
      expect(await reconnect()).toHaveLength(1);

      // Signed in again: the alert goes. Broken again the same day: it comes back, once.
      fake.failAlways = null;
      await runSync(tx, { ...deps, today: "2026-12-12" }, userId, connectionId);
      expect(await reconnect()).toEqual([]);
      fake.failAlways = login;
      await runSync(tx, { ...deps, today: "2026-12-12" }, userId, connectionId);
      await runSync(tx, { ...deps, today: "2026-12-13" }, userId, connectionId);
      expect(await reconnect()).toHaveLength(1);
      expect(
        (await listAlerts(tx, userId, { includeResolved: true })).filter(
          (a) => a.type === "needs_reconnect",
        ),
      ).toHaveLength(1);
    }));

  test("the retries of one job count as one failure", () =>
    withRollback(async (tx) => {
      const { userId, connectionId, fake, deps } = await setUp(tx);
      fake.failAlways = new ProviderError(
        "temporary",
        "INSTITUTION_DOWN",
        "The bank is not answering right now.",
      );
      const failing = async () =>
        (await listAlerts(tx, userId)).filter((a) => a.type === "connection_failing");

      // One job: three attempts the queue will retry, then the last.
      const job = async () => {
        for (let attempt = 0; attempt < 3; attempt++) {
          expect(
            await runSync(tx, { ...deps, willRetry: true }, userId, connectionId),
          ).toMatchObject({ status: "failed", kind: "temporary", recorded: false });
        }
        return runSync(tx, { ...deps, willRetry: false }, userId, connectionId);
      };

      expect(await job()).toMatchObject({ recorded: true, consecutiveFailures: 1 });
      expect(await getConnectionForSync(tx, userId, connectionId)).toMatchObject({
        status: "degraded",
        consecutiveFailures: 1,
        lastErrorCode: "INSTITUTION_DOWN",
      });
      expect(await failing()).toEqual([]);

      expect(await job()).toMatchObject({ consecutiveFailures: 2 });
      expect(await failing()).toEqual([]);
      expect(await job()).toMatchObject({ consecutiveFailures: 3 });
      expect(await failing()).toHaveLength(1);

      // A login failure is never retried, so it is recorded on any attempt.
      fake.failAlways = new ProviderError("auth", "LOGIN_REQUIRED", "Sign in again.");
      expect(await runSync(tx, { ...deps, willRetry: true }, userId, connectionId)).toMatchObject({
        kind: "auth",
        recorded: true,
        consecutiveFailures: 4,
      });

      // Nor is an address the provider has retired: trying again cannot help.
      fake.failAlways = new ProviderError("temporary", "ENDPOINT_RETIRED", "Needs an update.");
      expect(await runSync(tx, { ...deps, willRetry: true }, userId, connectionId)).toMatchObject({
        code: "ENDPOINT_RETIRED",
        recorded: true,
        consecutiveFailures: 5,
      });
    }));

  test("a sync that finishes after the user disconnected changes nothing", () =>
    withRollback(async (tx) => {
      // The user disconnects while the provider is answering.
      let disconnect = () => Promise.resolve(false);
      class SlowProvider extends FakeProvider {
        override async fetchAccounts() {
          await disconnect();
          return super.fetchAccounts();
        }
      }
      const { userId, connectionId, fake, deps } = await setUp(tx, new SlowProvider());
      disconnect = () => disconnectConnection(tx, userId, connectionId);
      fake.page(null, { added: history, removed: [], cursor: "c1", hasMore: false });

      expect(await runSync(tx, deps, userId, connectionId)).toEqual({ status: "disconnected" });
      expect(await listAccounts(tx, userId)).toEqual([]);
      expect(await listAllTransactions(tx, userId)).toEqual([]);
      expect(await getConnectionForSync(tx, userId, connectionId)).toMatchObject({
        status: "disconnected",
        cursor: null,
      });

      // The same when the fetch fails: no failure is recorded and no alert is raised.
      await reconnect(tx, userId, connectionId, "sealed");
      fake.failNext = new ProviderError("auth", "LOGIN_REQUIRED", "Sign in again.");
      expect(await runSync(tx, deps, userId, connectionId)).toEqual({ status: "disconnected" });
      expect(await getConnectionForSync(tx, userId, connectionId)).toMatchObject({
        status: "disconnected",
        consecutiveFailures: 0,
      });
      expect(await listAlerts(tx, userId)).toEqual([]);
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

  test("a stored token this server cannot read asks for a new sign-in, and is not retried", () =>
    withRollback(async (tx) => {
      const { userId, connectionId, fake, deps } = await setUp(tx);
      const cannotRead: SyncDeps = {
        ...deps,
        willRetry: true,
        decrypt: () => {
          throw new Error("Unsupported state or unable to authenticate data");
        },
      };
      const outcome = await runSync(tx, cannotRead, userId, connectionId);
      expect(outcome).toMatchObject({
        status: "failed",
        kind: "auth",
        code: "TOKEN_UNREADABLE",
        recorded: true,
      });
      expect(fake.cursorsSeen).toEqual([]);
      const stored = await getConnectionForSync(tx, userId, connectionId);
      expect(stored?.status).toBe("needs_reconnect");
      expect(stored?.lastErrorReason).toContain("Sign in to it again");
      expect((await listAlerts(tx, userId)).map((a) => a.type)).toEqual(["needs_reconnect"]);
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

describe("alerts for a condition that comes back", () => {
  test("an alert that was resolved is raised again as new; an open one is not repeated", () =>
    withRollback(async (tx) => {
      const userId = await createTestUser(tx);
      const alert = {
        type: "shortfall" as const,
        dedupeKey: "shortfall|2026-12-18",
        message: "You may run short before your pay.",
      };
      expect(await insertAlerts(tx, userId, [alert, alert])).toBe(1);
      expect(await insertAlerts(tx, userId, [alert])).toBe(0);
      const [first] = await listAlerts(tx, userId);

      expect(await resolveAlerts(tx, userId, "shortfall|")).toBe(1);
      expect(await listAlerts(tx, userId)).toEqual([]);

      const back = { ...alert, message: "Short again." };
      expect(await insertAlerts(tx, userId, [back, back])).toBe(1);
      const open = await listAlerts(tx, userId);
      expect(open).toHaveLength(1);
      expect(open[0]).toMatchObject({
        dedupeKey: alert.dedupeKey,
        message: "Short again.",
        readAt: null,
        resolvedAt: null,
      });
      // The same row, opened again: history holds one alert for the event, not two.
      expect(open[0]?.id).toBe(first?.id);
      expect(await insertAlerts(tx, userId, [alert])).toBe(0);
      expect(await listAlerts(tx, userId, { includeResolved: true })).toHaveLength(1);
    }));

  test("a shortfall that clears and returns before the same pay alerts again", () =>
    withRollback(async (tx) => {
      const userId = await createTestUser(tx);
      await seedDemo(tx, userId, TODAY);
      const chequing = (await listAccounts(tx, userId)).find(
        (a) => a.type === "chequing" && a.isSpending,
      );
      const full = chequing?.balance as number;
      const setBalance = async (balance: number) => {
        await updateAccount(tx, userId, chequing?.id as string, { balance });
        return analyse(tx, userId, TODAY);
      };
      const shortfalls = async () =>
        (await listAlerts(tx, userId)).filter((a) => a.type === "shortfall");
      expect(await shortfalls()).toEqual([]);

      // Short before Friday's pay.
      expect((await setBalance(-500000)).alertsRaised).toBe(1);
      const [first] = await shortfalls();
      expect(first).toBeDefined();
      // Still short on the next look: the open alert is not repeated.
      expect((await setBalance(-500000)).alertsRaised).toBe(0);
      expect(await shortfalls()).toHaveLength(1);

      // A deposit clears it.
      await setBalance(full);
      expect(await shortfalls()).toEqual([]);

      // A large charge: short again before the same pay, so the user is told again.
      expect((await setBalance(-500000)).alertsRaised).toBe(1);
      const again = await shortfalls();
      expect(again).toHaveLength(1);
      expect(again[0]).toMatchObject({ dedupeKey: first?.dedupeKey, resolvedAt: null });
    }));
});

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
