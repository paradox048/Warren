import {
  createAccount,
  createConnection,
  getConnectionForSync,
  listAlerts,
  listRates,
  listSnapshots,
  saveRates,
} from "@warren/db";
import { FakeProvider, parseStatement, ProviderError } from "@warren/providers";
import { createTestUser, TEST_DATABASE_URL, withRollback } from "@warren/db/testing";
import { PgBoss } from "pg-boss";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { importStatement } from "../sync/import-statement";
import { todayIn } from "../today";
import {
  analyseEveryone,
  connectionsDue,
  enqueueSync,
  handleSync,
  refreshRates,
  setUpQueues,
  SYNC_CONNECTION,
} from "./queues";

describe("connectionsDue", () => {
  const now = new Date("2026-12-09T15:00:00Z");
  test("never synced, or not within a day", () => {
    const list = [
      { id: "never", lastSyncedAt: null },
      { id: "old", lastSyncedAt: new Date("2026-12-08T14:59:00Z") },
      { id: "exactly", lastSyncedAt: new Date("2026-12-08T15:00:00Z") },
      { id: "recent", lastSyncedAt: new Date("2026-12-09T03:00:00Z") },
    ];
    expect(connectionsDue(list, now).map((c) => c.id)).toEqual(["never", "old", "exactly"]);
  });
});

describe("todayIn", () => {
  test("is the Toronto calendar day, not the UTC one", () => {
    expect(todayIn(new Date("2026-12-10T03:30:00Z"))).toBe("2026-12-09");
    expect(todayIn(new Date("2026-12-10T06:00:00Z"))).toBe("2026-12-10");
    expect(todayIn(new Date("2026-07-01T03:30:00Z"))).toBe("2026-06-30");
  });
});

describe("with a real queue", () => {
  const boss = new PgBoss({ connectionString: TEST_DATABASE_URL, schema: "pgboss_test", max: 2 });
  beforeAll(async () => {
    await boss.start();
    await setUpQueues(boss);
    await boss.deleteAllJobs(SYNC_CONNECTION);
  }, 30_000);
  afterAll(async () => {
    await boss.stop({ graceful: false, timeout: 2_000 });
  });

  test("a second request for the same connection is not queued; another connection is", async () => {
    const a = { userId: "u1", connectionId: `conn-a-${Date.now()}` };
    const b = { userId: "u1", connectionId: `conn-b-${Date.now()}` };
    expect(await enqueueSync(boss, a)).toBe(true);
    expect(await enqueueSync(boss, a)).toBe(false);
    expect(await enqueueSync(boss, b)).toBe(true);
  });
});

describe("handleSync and refreshRates", () => {
  test("a connection whose adapter is not built yet is skipped, not failed", () =>
    withRollback(async (tx) => {
      const userId = await createTestUser(tx);
      const connection = await createConnection(tx, userId, {
        provider: "plaid",
        institution: "Fake Bank",
      });
      const key = Buffer.alloc(32, 1);
      expect(
        await handleSync(tx, { userId, connectionId: connection.id }, key, "2026-12-09"),
      ).toEqual({ status: "no_adapter" });
      expect(
        await handleSync(
          tx,
          { userId, connectionId: "00000000-0000-0000-0000-000000000000" },
          key,
          "2026-12-09",
        ),
      ).toEqual({ status: "not_found" });
    }));

  test("a job that fails on every attempt is retried, and counts as one failure", () =>
    withRollback(async (tx) => {
      const userId = await createTestUser(tx);
      const connection = await createConnection(tx, userId, {
        provider: "plaid",
        institution: "Fake Bank",
        accessTokenEnc: null,
      });
      const fake = new FakeProvider();
      fake.failAlways = new ProviderError("temporary", "INSTITUTION_DOWN", "Not answering.");
      const job = { userId, connectionId: connection.id };
      const key = Buffer.alloc(32, 1);
      const attempt = (retryCount: number) =>
        handleSync(tx, job, key, "2026-12-09", { retryCount, retryLimit: 3 }, () => fake);

      // Every attempt is thrown back to the queue, the last one included.
      for (const retryCount of [0, 1, 2]) {
        await expect(attempt(retryCount)).rejects.toThrow("Sync failed: INSTITUTION_DOWN");
        expect((await getConnectionForSync(tx, userId, connection.id))?.consecutiveFailures).toBe(
          0,
        );
      }
      await expect(attempt(3)).rejects.toThrow("Sync failed: INSTITUTION_DOWN");
      expect(await getConnectionForSync(tx, userId, connection.id)).toMatchObject({
        status: "degraded",
        consecutiveFailures: 1,
      });
    }));

  test("rates are fetched from the day after the newest stored one", () =>
    withRollback(async (tx) => {
      const asked: string[] = [];
      const fetcher = ((url: string) => {
        asked.push(url.split("start_date=")[1] ?? "");
        const day =
          asked.length === 1
            ? { d: "2026-12-07", FXUSDCAD: { v: "1.39" } }
            : { d: "2026-12-08", FXUSDCAD: { v: "1.40" } };
        return Promise.resolve(new Response(JSON.stringify({ observations: [day] })));
      }) as unknown as typeof fetch;

      expect(await refreshRates(tx, "2026-12-09", fetcher)).toBe(1);
      expect(await refreshRates(tx, "2026-12-09", fetcher)).toBe(1);
      expect(asked).toEqual(["2025-11-04", "2026-12-08"]);
      expect((await listRates(tx)).map((r) => [r.date, r.rate])).toEqual([
        ["2026-12-07", 1.39],
        ["2026-12-08", 1.4],
      ]);
      // Nothing newer than today to ask for.
      await saveRates(tx, [{ date: "2026-12-09", from: "USD", to: "CAD", rate: 1.41 }]);
      expect(await refreshRates(tx, "2026-12-09", fetcher)).toBe(0);
      expect(asked).toHaveLength(2);
    }));
});

describe("analyseEveryone", () => {
  test("warns someone who only imports statements when a bill comes due between imports", () =>
    withRollback(async (tx) => {
      const userId = await createTestUser(tx);
      const account = await createAccount(tx, userId, {
        name: "Chequing",
        type: "chequing",
        currency: "CAD",
      });
      // Rent of $1,950 on the 1st, and a statement that ends on 2026-11-20 with $1,000.00.
      const statement = parseStatement(
        new TextEncoder().encode(
          [
            "2026-09-01,E-TRANSFER M PATEL,1950.00,",
            "2026-10-01,E-TRANSFER M PATEL,1950.00,",
            "2026-11-01,E-TRANSFER M PATEL,1950.00,",
            "2026-11-20,COFFEE,4.25,",
          ].join("\n"),
        ),
      );
      await importStatement(tx, userId, account.id, statement, {
        today: "2026-11-20",
        balance: 100000,
        balanceAsOf: "2026-11-20",
      });
      const shortfalls = async () =>
        (await listAlerts(tx, userId)).filter((a) => a.type === "shortfall");
      // On the day of the import, December's rent is after the horizon, December 1.
      expect(await shortfalls()).toEqual([]);

      // December 2: no import since, and the rent is due. $1,000.00 - $1,950.00 is short.
      await analyseEveryone(tx, "2026-12-02");
      expect((await shortfalls()).map((a) => a.dedupeKey)).toEqual(["shortfall|2027-01-01"]);
    }));

  test("a user with no spending account is not analysed", () =>
    withRollback(async (tx) => {
      const userId = await createTestUser(tx);
      await createAccount(tx, userId, { name: "Savings", type: "savings", currency: "CAD" });
      await analyseEveryone(tx, "2026-12-02");
      // An analysis would have saved the day's balance of every account.
      expect(await listSnapshots(tx, userId)).toEqual([]);
    }));
});
