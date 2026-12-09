import { eq } from "drizzle-orm";
import { describe, expect, test } from "vitest";
import { users } from "../schema";
import { deleteUserByEmail, findUserIdByEmail } from "./users";
import { createTestUser, withRollback } from "../testing/harness";
import {
  createSetAside,
  getLastHomeVisit,
  listOpenSetAsides,
  recordHomeVisit,
  releaseSetAside,
} from "./home";

describe("set-asides", () => {
  test("open ones are listed; releasing one removes it from the list", () =>
    withRollback(async (tx) => {
      const userId = await createTestUser(tx);
      const first = await createSetAside(tx, userId, { amount: 31240, currency: "CAD" });
      await createSetAside(tx, userId, { amount: 5000, currency: "CAD" });
      // Both were created in one transaction, so they share a timestamp: compare as a set.
      expect(
        (await listOpenSetAsides(tx, userId)).map((s) => s.amount).sort((a, b) => a - b),
      ).toEqual([5000, 31240]);

      expect(await releaseSetAside(tx, userId, first.id)).toBe(true);
      expect((await listOpenSetAsides(tx, userId)).map((s) => s.amount)).toEqual([5000]);
      // Releasing twice does nothing.
      expect(await releaseSetAside(tx, userId, first.id)).toBe(false);
    }));

  test("an amount that is not a positive whole number of cents is rejected", () =>
    withRollback(async (tx) => {
      const userId = await createTestUser(tx);
      await expect(createSetAside(tx, userId, { amount: 0, currency: "CAD" })).rejects.toThrow(
        RangeError,
      );
      await expect(createSetAside(tx, userId, { amount: -5, currency: "CAD" })).rejects.toThrow(
        RangeError,
      );
      await expect(createSetAside(tx, userId, { amount: 10.5, currency: "CAD" })).rejects.toThrow(
        RangeError,
      );
    }));

  test("another user cannot see or release them", () =>
    withRollback(async (tx) => {
      const alice = await createTestUser(tx, "alice");
      const mallory = await createTestUser(tx, "mallory");
      const hers = await createSetAside(tx, alice, { amount: 31240, currency: "CAD" });
      expect(await listOpenSetAsides(tx, mallory)).toEqual([]);
      expect(await releaseSetAside(tx, mallory, hers.id)).toBe(false);
      expect(await listOpenSetAsides(tx, alice)).toHaveLength(1);
    }));
});

describe("last Home visit", () => {
  test("is null until recorded, then keeps the latest time, per user", () =>
    withRollback(async (tx) => {
      const alice = await createTestUser(tx, "alice");
      const bob = await createTestUser(tx, "bob");
      expect(await getLastHomeVisit(tx, alice)).toBeNull();
      await recordHomeVisit(tx, alice, new Date("2026-12-07T15:00:00Z"));
      await recordHomeVisit(tx, alice, new Date("2026-12-09T15:00:00Z"));
      expect((await getLastHomeVisit(tx, alice))?.toISOString()).toBe("2026-12-09T15:00:00.000Z");
      expect(await getLastHomeVisit(tx, bob)).toBeNull();
    }));
});

describe("administrator lookups", () => {
  test("find a user by email, and delete one with everything under them", () =>
    withRollback(async (tx) => {
      const userId = await createTestUser(tx, "leaving");
      await createSetAside(tx, userId, { amount: 100, currency: "CAD" });
      const [row] = await tx.select().from(users).where(eq(users.id, userId));
      const email = row?.email as string;
      expect(await findUserIdByEmail(tx, email)).toBe(userId);
      expect(await deleteUserByEmail(tx, email)).toBe(true);
      expect(await findUserIdByEmail(tx, email)).toBeNull();
      expect(await listOpenSetAsides(tx, userId)).toEqual([]);
      expect(await deleteUserByEmail(tx, email)).toBe(false);
    }));
});
