import { normaliseMerchant } from "@warren/core";
import { createAccount, insertNewTransactions, listSeries, recordHistory } from "@warren/db";
import { createTestUser, deleteTestUser, testDb } from "@warren/db/testing";
import { describe, expect, test } from "vitest";
import { analyse } from "./analyse";

describe("analyse", () => {
  // Two transactions at once cannot run inside one that is rolled back, so this test
  // commits, and deletes its user at the end.
  test("run twice at once for one user, it stores each series once", async () => {
    const db = testDb();
    const userId = await createTestUser(db, "concurrent");
    try {
      const account = await createAccount(db, userId, {
        name: "Chequing",
        type: "chequing",
        currency: "CAD",
      });
      const charge = (date: string, amount: number, description: string) => ({
        date,
        amount,
        currency: "CAD",
        description,
        merchant: normaliseMerchant(description),
        source: "import" as const,
      });
      await insertNewTransactions(
        db,
        userId,
        account.id,
        ["2026-09-01", "2026-10-01", "2026-11-01", "2026-12-01"].flatMap((date) => [
          charge(date, -195000, "E-TRANSFER M PATEL"),
          charge(date, -1899, "NETFLIX.COM"),
        ]),
      );
      await recordHistory(db, userId, account.id, { from: "2026-09-01", through: "2026-12-09" });

      // As when the daily run reaches a user while a sync of theirs is being analysed.
      await Promise.all([analyse(db, userId, "2026-12-09"), analyse(db, userId, "2026-12-09")]);
      expect((await listSeries(db, userId)).map((s) => s.merchant).sort()).toEqual([
        "E-TRANSFER M PATEL",
        "NETFLIX",
      ]);
    } finally {
      await deleteTestUser(db, userId);
    }
  });
});
