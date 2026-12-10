import { eq } from "drizzle-orm";
import { describe, expect, test } from "vitest";
import type { Tx } from "../client";
import { transactions } from "../schema";
import { createTestUser, withRollback } from "../testing/harness";
import { createAccount, deleteAccount } from "./accounts";
import {
  deleteByProviderIds,
  insertNewTransactions,
  InvalidCursorError,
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

describe("review fixes", () => {
  test(
    "a statement larger than one INSERT can bind is stored whole",
    () =>
      withRollback(async (tx) => {
        const { userId, accountId } = await setUp(tx);
        // 7,000 rows bind 77,000 parameters, over PostgreSQL's 65,535 a statement.
        const rows = Array.from({ length: 7000 }, (_, i) =>
          imported(`2026-${String((i % 12) + 1).padStart(2, "0")}-15`, -1000 - i, `ROW ${i}`),
        );
        const result = await insertNewTransactions(tx, userId, accountId, rows);
        expect(result.inserted).toHaveLength(7000);
        expect(new Set(result.inserted.map((t) => t.id)).size).toBe(7000);
        expect(await listAllTransactions(tx, userId)).toHaveLength(7000);
        // And the whole file is recognised when imported again.
        expect(await insertNewTransactions(tx, userId, accountId, rows)).toMatchObject({
          inserted: [],
          skipped: 7000,
        });
      }),
    60_000,
  );

  test("a provider id sent twice in one batch is stored once, the last copy winning", () =>
    withRollback(async (tx) => {
      const { userId, accountId } = await setUp(tx);
      const result = await insertNewTransactions(tx, userId, accountId, [
        synced("p1", "2026-11-05", -1649),
        synced("p2", "2026-11-06", -500),
        synced("p1", "2026-11-05", -1899),
      ]);
      expect(result).toMatchObject({ updated: 0, skipped: 0 });
      expect(result.inserted.map((t) => [t.providerId, t.amount])).toEqual([
        ["p1", -1899],
        ["p2", -500],
      ]);
    }));

  test("a repeated provider id that matches an imported row does not abort the batch", () =>
    withRollback(async (tx) => {
      const { userId, accountId } = await setUp(tx);
      await insertNewTransactions(tx, userId, accountId, [imported("2026-11-05", -1649)]);
      const result = await insertNewTransactions(tx, userId, accountId, [
        synced("p1", "2026-11-05", -1649),
        synced("p1", "2026-11-05", -1649),
      ]);
      expect(result).toMatchObject({ inserted: [], skipped: 1 });
      expect((await listAllTransactions(tx, userId)).map((t) => t.providerId)).toEqual(["p1"]);
    }));

  test("a row on the same date is matched before an earlier row can take it", () =>
    withRollback(async (tx) => {
      const { userId, accountId } = await setUp(tx);
      // One synced transit fare on Thursday, then a statement with a fare every weekday.
      await insertNewTransactions(tx, userId, accountId, [synced("p1", "2026-11-05", -335)]);
      const week = ["2026-11-02", "2026-11-03", "2026-11-04", "2026-11-05", "2026-11-06"];
      const result = await insertNewTransactions(
        tx,
        userId,
        accountId,
        week.map((date) => imported(date, -335, "PRESTO")),
      );
      expect(result).toMatchObject({ skipped: 1 });
      expect(result.inserted.map((t) => t.date)).toEqual([
        "2026-11-02",
        "2026-11-03",
        "2026-11-04",
        "2026-11-06",
      ]);
      expect((await listAllTransactions(tx, userId)).map((t) => t.date)).toEqual(week);
    }));

  test("a synced row still finds a statement row a few days away", () =>
    withRollback(async (tx) => {
      const { userId, accountId } = await setUp(tx);
      await insertNewTransactions(tx, userId, accountId, [
        imported("2026-11-03", -335),
        imported("2026-11-05", -335),
      ]);
      // The first has no row on its date and takes the nearest one left after the second.
      const result = await insertNewTransactions(tx, userId, accountId, [
        synced("p1", "2026-11-04", -335),
        synced("p2", "2026-11-05", -335),
      ]);
      expect(result).toMatchObject({ inserted: [], skipped: 2 });
      expect((await listAllTransactions(tx, userId)).map((t) => [t.date, t.providerId])).toEqual([
        ["2026-11-03", "p1"],
        ["2026-11-05", "p2"],
      ]);
    }));

  test("a cursor that was not issued by a page is refused, not sent to the database", () =>
    withRollback(async (tx) => {
      const { userId, accountId } = await setUp(tx);
      await insertNewTransactions(tx, userId, accountId, [imported("2026-11-05", -1649)]);
      for (const cursor of ["abc", "2026-11-05", "2026-11-05_", "2026-13-45_x", "_x", "x_y"]) {
        await expect(listTransactions(tx, userId, { cursor })).rejects.toBeInstanceOf(
          InvalidCursorError,
        );
      }
      // The transaction is still usable: nothing reached PostgreSQL.
      expect((await listTransactions(tx, userId, { cursor: "2026-12-01_x" })).items).toHaveLength(
        1,
      );
    }));

  async function pairedTransfer(tx: Tx) {
    const { userId, accountId } = await setUp(tx);
    const savings = await createAccount(tx, userId, {
      name: "Savings",
      type: "savings",
      currency: "CAD",
    });
    const [out] = (
      await insertNewTransactions(tx, userId, accountId, [
        synced("pending-1", "2026-11-05", -50000, "TRANSFER TO SAVINGS"),
      ])
    ).inserted;
    const [inn] = (
      await insertNewTransactions(tx, userId, savings.id, [
        synced("s1", "2026-11-05", 50000, "TRANSFER FROM CHEQUING"),
      ])
    ).inserted;
    // An unrelated pair that must be left alone.
    const others = (
      await insertNewTransactions(tx, userId, accountId, [
        synced("o1", "2026-10-01", -100),
        synced("o2", "2026-10-01", 100),
      ])
    ).inserted;
    await setTransferPairs(tx, userId, [
      { outflowId: out!.id, inflowId: inn!.id },
      { outflowId: others[0]!.id, inflowId: others[1]!.id },
    ]);
    return { userId, accountId, savingsId: savings.id, inflowId: inn!.id };
  }

  test("deleting one half of a transfer un-pairs the other half", () =>
    withRollback(async (tx) => {
      const w = await pairedTransfer(tx);
      // A second user holds a row with the same pair id: it is not theirs to clear.
      const strangerId = await createTestUser(tx, "stranger");
      const strangerAccount = await createAccount(tx, strangerId, {
        name: "Chequing",
        type: "chequing",
        currency: "CAD",
      });
      const [theirs] = (
        await insertNewTransactions(tx, strangerId, strangerAccount.id, [
          imported("2026-11-05", -1),
        ])
      ).inserted;
      const [half] = await tx.select().from(transactions).where(eq(transactions.id, w.inflowId));
      await tx
        .update(transactions)
        .set({ transferPairId: half!.transferPairId })
        .where(eq(transactions.id, theirs!.id));

      expect(await deleteByProviderIds(tx, w.userId, w.accountId, ["pending-1"])).toBe(1);

      const left = await listAllTransactions(tx, w.userId);
      expect(left.find((t) => t.id === w.inflowId)?.transferPairId).toBeNull();
      const untouched = left.filter((t) => t.providerId?.startsWith("o"));
      expect(untouched.map((t) => t.transferPairId)).toEqual([
        expect.any(String),
        expect.any(String),
      ]);
      expect((await listAllTransactions(tx, strangerId))[0]?.transferPairId).toBe(
        half!.transferPairId,
      );
    }));

  test("deleting an account un-pairs the halves left in other accounts", () =>
    withRollback(async (tx) => {
      const w = await pairedTransfer(tx);
      expect(await deleteAccount(tx, w.userId, w.savingsId)).toBe(true);
      const left = await listAllTransactions(tx, w.userId);
      expect(left.find((t) => t.providerId === "pending-1")?.transferPairId).toBeNull();
      expect(left.filter((t) => t.transferPairId !== null)).toHaveLength(2);
    }));
});
