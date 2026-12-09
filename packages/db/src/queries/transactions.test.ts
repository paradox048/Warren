import { eq } from "drizzle-orm";
import { describe, expect, test } from "vitest";
import type { Tx } from "../client";
import { transactions } from "../schema";
import { createTestUser, withRollback } from "../testing/harness";
import { createAccount } from "./accounts";
import {
  deleteByProviderIds,
  insertNewTransactions,
  linkSeriesTransactions,
  listAllTransactions,
  listTransactions,
  setTransferPairs,
  type IncomingTransaction,
} from "./transactions";

async function setUp(tx: Tx) {
  const userId = await createTestUser(tx);
  const account = await createAccount(tx, userId, {
    name: "Chequing",
    type: "chequing",
    currency: "CAD",
  });
  return { userId, accountId: account.id };
}

const imported = (
  date: string,
  amount: number,
  description = "NETFLIX.COM",
): IncomingTransaction => ({
  date,
  amount,
  currency: "CAD",
  description,
  merchant: "NETFLIX",
  source: "import",
});
const synced = (
  providerId: string,
  date: string,
  amount: number,
  description = "Netflix",
): IncomingTransaction => ({
  date,
  amount,
  currency: "CAD",
  description,
  merchant: "NETFLIX",
  source: "plaid",
  providerId,
});

describe("de-duplication (spec 13.3)", () => {
  test("the same provider id is refreshed in place, never duplicated", () =>
    withRollback(async (tx) => {
      const { userId, accountId } = await setUp(tx);
      const first = await insertNewTransactions(tx, userId, accountId, [
        synced("p1", "2026-11-05", -1649),
      ]);
      expect(first).toMatchObject({ updated: 0, skipped: 0 });
      expect(first.inserted).toHaveLength(1);

      // The provider re-sends it with a corrected amount.
      const second = await insertNewTransactions(tx, userId, accountId, [
        synced("p1", "2026-11-05", -1899),
      ]);
      expect(second).toMatchObject({ inserted: [], updated: 1, skipped: 0 });
      const all = await listAllTransactions(tx, userId);
      expect(all.map((t) => t.amount)).toEqual([-1899]);
    }));

  test("a provider id is found again even when its date has moved far away", () =>
    withRollback(async (tx) => {
      const { userId, accountId } = await setUp(tx);
      await insertNewTransactions(tx, userId, accountId, [synced("p1", "2026-01-05", -1649)]);
      const again = await insertNewTransactions(tx, userId, accountId, [
        synced("p1", "2026-11-05", -1649),
      ]);
      expect(again).toMatchObject({ inserted: [], updated: 1 });
    }));

  test("importing the same statement twice adds nothing the second time", () =>
    withRollback(async (tx) => {
      const { userId, accountId } = await setUp(tx);
      const file = [
        imported("2026-11-05", -1649),
        imported("2026-11-09", -1199, "SPOTIFY"),
        imported("2026-11-12", -8500, "ROGERS"),
      ];
      expect((await insertNewTransactions(tx, userId, accountId, file)).inserted).toHaveLength(3);
      expect(await insertNewTransactions(tx, userId, accountId, file)).toMatchObject({
        inserted: [],
        skipped: 3,
      });
    }));

  test("two identical charges on one day are both kept", () =>
    withRollback(async (tx) => {
      const { userId, accountId } = await setUp(tx);
      const coffees = [
        imported("2026-11-05", -525, "TIM HORTONS"),
        imported("2026-11-05", -525, "TIM HORTONS"),
      ];
      expect((await insertNewTransactions(tx, userId, accountId, coffees)).inserted).toHaveLength(
        2,
      );
      // Re-importing matches them one-to-one.
      expect(await insertNewTransactions(tx, userId, accountId, coffees)).toMatchObject({
        inserted: [],
        skipped: 2,
      });
    }));

  test("a file with two identical charges against one stored adds one", () =>
    withRollback(async (tx) => {
      const { userId, accountId } = await setUp(tx);
      await insertNewTransactions(tx, userId, accountId, [imported("2026-11-05", -525)]);
      const result = await insertNewTransactions(tx, userId, accountId, [
        imported("2026-11-05", -525),
        imported("2026-11-05", -525),
      ]);
      expect(result.inserted).toHaveLength(1);
      expect(result.skipped).toBe(1);
    }));

  test("sync then import: a statement worded and dated differently adds nothing", () =>
    withRollback(async (tx) => {
      const { userId, accountId } = await setUp(tx);
      await insertNewTransactions(tx, userId, accountId, [
        synced("p1", "2026-11-05", -1649, "Netflix"),
        synced("p2", "2026-11-12", -8500, "Rogers Communications"),
      ]);
      // The bank statement posts two days later and words everything differently.
      const result = await insertNewTransactions(tx, userId, accountId, [
        imported("2026-11-07", -1649, "NETFLIX.COM 866-579-7172 ON"),
        imported("2026-11-13", -8500, "ROGERS 888-764-3771 ON"),
      ]);
      expect(result).toMatchObject({ inserted: [], skipped: 2 });
      expect(await listAllTransactions(tx, userId)).toHaveLength(2);
    }));

  test("import then sync: nothing is added and the provider id is recorded", () =>
    withRollback(async (tx) => {
      const { userId, accountId } = await setUp(tx);
      await insertNewTransactions(tx, userId, accountId, [imported("2026-11-07", -1649)]);
      const result = await insertNewTransactions(tx, userId, accountId, [
        synced("p1", "2026-11-05", -1649),
      ]);
      expect(result).toMatchObject({ inserted: [], skipped: 1 });
      const [row] = await listAllTransactions(tx, userId);
      expect(row).toMatchObject({ providerId: "p1", source: "import", date: "2026-11-07" });

      // The same page of the sync delivered again now matches by id.
      const again = await insertNewTransactions(tx, userId, accountId, [
        synced("p1", "2026-11-05", -1649),
      ]);
      expect(again).toMatchObject({ inserted: [], updated: 1, skipped: 0 });
      expect(await listAllTransactions(tx, userId)).toHaveLength(1);
    }));

  test("across sources, matching is one-to-one and prefers the nearest date", () =>
    withRollback(async (tx) => {
      const { userId, accountId } = await setUp(tx);
      await insertNewTransactions(tx, userId, accountId, [
        synced("mon", "2026-11-02", -525),
        synced("tue", "2026-11-03", -525),
      ]);
      // The statement has Monday's, Tuesday's and a third on Wednesday.
      const result = await insertNewTransactions(tx, userId, accountId, [
        imported("2026-11-02", -525),
        imported("2026-11-03", -525),
        imported("2026-11-04", -525),
      ]);
      expect(result.skipped).toBe(2);
      expect(result.inserted.map((t) => t.date)).toEqual(["2026-11-04"]);
    }));

  test("more than three days apart is a different transaction", () =>
    withRollback(async (tx) => {
      const { userId, accountId } = await setUp(tx);
      await insertNewTransactions(tx, userId, accountId, [synced("p1", "2026-11-05", -1649)]);
      const result = await insertNewTransactions(tx, userId, accountId, [
        imported("2026-11-09", -1649),
      ]);
      expect(result.inserted).toHaveLength(1);
    }));

  test("a different amount is a different transaction", () =>
    withRollback(async (tx) => {
      const { userId, accountId } = await setUp(tx);
      await insertNewTransactions(tx, userId, accountId, [synced("p1", "2026-11-05", -1649)]);
      expect(
        (await insertNewTransactions(tx, userId, accountId, [imported("2026-11-05", -1650)]))
          .inserted,
      ).toHaveLength(1);
    }));

  test("two synced charges with different ids are never merged", () =>
    withRollback(async (tx) => {
      const { userId, accountId } = await setUp(tx);
      const result = await insertNewTransactions(tx, userId, accountId, [
        synced("p1", "2026-11-05", -525),
        synced("p2", "2026-11-05", -525),
      ]);
      expect(result.inserted).toHaveLength(2);
      const later = await insertNewTransactions(tx, userId, accountId, [
        synced("p3", "2026-11-06", -525),
      ]);
      expect(later.inserted).toHaveLength(1);
    }));

  test("an empty batch does nothing", () =>
    withRollback(async (tx) => {
      const { userId, accountId } = await setUp(tx);
      expect(await insertNewTransactions(tx, userId, accountId, [])).toEqual({
        inserted: [],
        updated: 0,
        skipped: 0,
      });
    }));

  test("removed provider ids are deleted", () =>
    withRollback(async (tx) => {
      const { userId, accountId } = await setUp(tx);
      await insertNewTransactions(tx, userId, accountId, [
        synced("p1", "2026-11-05", -1649),
        synced("p2", "2026-11-06", -500),
      ]);
      expect(await deleteByProviderIds(tx, userId, accountId, ["p1", "nope"])).toBe(1);
      expect((await listAllTransactions(tx, userId)).map((t) => t.providerId)).toEqual(["p2"]);
    }));
});

describe("listing", () => {
  test("pages newest first without repeating or skipping rows", () =>
    withRollback(async (tx) => {
      const { userId, accountId } = await setUp(tx);
      const rows = Array.from({ length: 7 }, (_, i) =>
        synced(`p${i}`, `2026-11-0${(i % 3) + 1}`, -100 - i),
      );
      await insertNewTransactions(tx, userId, accountId, rows);

      const seen: string[] = [];
      let cursor: string | undefined;
      for (let page = 0; page < 10; page++) {
        const result = await listTransactions(tx, userId, {
          limit: 3,
          ...(cursor ? { cursor } : {}),
        });
        seen.push(...result.items.map((t) => t.id));
        if (!result.nextCursor) break;
        cursor = result.nextCursor;
      }
      expect(seen).toHaveLength(7);
      expect(new Set(seen).size).toBe(7);
      const dates = (await listTransactions(tx, userId, { limit: 50 })).items.map((t) => t.date);
      expect(dates).toEqual([...dates].sort().reverse());
    }));

  test("filters by date range, account, text and series", () =>
    withRollback(async (tx) => {
      const { userId, accountId } = await setUp(tx);
      const other = await createAccount(tx, userId, {
        name: "Visa",
        type: "credit",
        currency: "CAD",
      });
      await insertNewTransactions(tx, userId, accountId, [
        imported("2026-10-05", -1649),
        imported("2026-11-05", -1649),
      ]);
      await insertNewTransactions(tx, userId, other.id, [
        { ...imported("2026-11-09", -1199, "SPOTIFY P1A2"), merchant: "SPOTIFY" },
      ]);

      expect(
        (await listTransactions(tx, userId, { from: "2026-11-01", to: "2026-11-30" })).items,
      ).toHaveLength(2);
      expect((await listTransactions(tx, userId, { accountId: other.id })).items).toHaveLength(1);
      expect((await listTransactions(tx, userId, { search: "spotify" })).items).toHaveLength(1);
      // A wildcard typed by the user is treated as plain text.
      expect((await listTransactions(tx, userId, { search: "%" })).items).toHaveLength(0);
    }));
});

describe("links", () => {
  test("a transfer pair gets one shared id on both halves", () =>
    withRollback(async (tx) => {
      const { userId, accountId } = await setUp(tx);
      const card = await createAccount(tx, userId, {
        name: "Visa",
        type: "credit",
        currency: "CAD",
      });
      const [out] = (
        await insertNewTransactions(tx, userId, accountId, [
          imported("2026-11-05", -90000, "PAYMENT"),
        ])
      ).inserted;
      const [inn] = (
        await insertNewTransactions(tx, userId, card.id, [
          imported("2026-11-06", 90000, "THANK YOU"),
        ])
      ).inserted;
      await setTransferPairs(tx, userId, [{ outflowId: out!.id, inflowId: inn!.id }]);
      const pairIds = (await listAllTransactions(tx, userId)).map((t) => t.transferPairId);
      expect(pairIds[0]).not.toBeNull();
      expect(pairIds[0]).toBe(pairIds[1]);
    }));

  test("re-linking a series replaces its previous links", () =>
    withRollback(async (tx) => {
      const { userId, accountId } = await setUp(tx);
      const { inserted } = await insertNewTransactions(tx, userId, accountId, [
        imported("2026-09-05", -1649),
        imported("2026-10-05", -1649),
        imported("2026-11-05", -1649),
      ]);
      // A series row is needed for the foreign key.
      const { recurringSeries } = await import("../schema");
      const [series] = await tx
        .insert(recurringSeries)
        .values({
          userId,
          accountId,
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
      await linkSeriesTransactions(
        tx,
        userId,
        series!.id,
        inserted.map((t) => t.id),
      );
      await linkSeriesTransactions(tx, userId, series!.id, [inserted[2]!.id]);
      const linked = await tx
        .select()
        .from(transactions)
        .where(eq(transactions.seriesId, series!.id));
      expect(linked.map((t) => t.date)).toEqual(["2026-11-05"]);
      expect((await listTransactions(tx, userId, { seriesId: series!.id })).items).toHaveLength(1);
    }));
});
