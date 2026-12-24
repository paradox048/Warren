import type { AlertType } from "@warren/core";
import { eq } from "drizzle-orm";
import { describe, expect, test } from "vitest";
import type { Executor } from "../client";
import { alerts } from "../schema";
import { createTestUser, withRollback } from "../testing/harness";
import { insertAlerts, listAlerts, resolveAlerts, type NewAlert } from "./alerts";
import { getLastHomeVisit, recordHomeVisit } from "./home";
import {
  getEmailWarnings,
  markWarningsEmailed,
  pendingWarnings,
  setEmailWarnings,
} from "./warnings";

const HOUR = 3_600_000;
const scan = {
  types: ["shortfall", "needs_reconnect"] satisfies AlertType[],
  maxAgeMs: 48 * HOUR,
};

const confirmedUser = (db: Executor, label: string) =>
  createTestUser(db, label, { emailVerified: true });

const shortfall = (key: string): NewAlert => ({
  type: "shortfall",
  dedupeKey: `shortfall|${key}`,
  message: `Short before ${key}.`,
});

async function alertId(db: Executor, userId: string, dedupeKey: string): Promise<string> {
  const found = (await listAlerts(db, userId, { includeResolved: true })).find(
    (a) => a.dedupeKey === dedupeKey,
  );
  if (!found) throw new Error(`No alert ${dedupeKey}`);
  return found.id;
}

/** The scan, narrowed to the users a test made: other tests' rows are not its business. */
async function pendingFor(db: Executor, userIds: readonly string[], now = new Date()) {
  const all = await pendingWarnings(db, { ...scan, now });
  return all.filter((entry) => userIds.includes(entry.userId));
}

describe("pendingWarnings", () => {
  test("picks open, unemailed, recent warnings of the asked types, per user", () =>
    withRollback(async (tx) => {
      const alice = await confirmedUser(tx, "alice");
      const bob = await confirmedUser(tx, "bob");
      const unconfirmed = await createTestUser(tx, "unconfirmed");
      const optedOut = await confirmedUser(tx, "opted-out");
      // Bob has a user_state row that says nothing about email: still on.
      await recordHomeVisit(tx, bob, new Date());
      await setEmailWarnings(tx, optedOut, false);

      await insertAlerts(tx, alice, [
        shortfall("2026-12-15"),
        {
          type: "needs_reconnect",
          connectionId: null,
          dedupeKey: "reconnect|c1",
          message: "Sign in again.",
        },
        shortfall("resolved"),
        shortfall("old"),
        shortfall("emailed"),
        { type: "price_increase", dedupeKey: "price|s1", message: "Up by $2." },
      ]);
      await resolveAlerts(tx, alice, "shortfall|resolved");
      await tx
        .update(alerts)
        .set({ createdAt: new Date(Date.now() - 49 * HOUR) })
        .where(eq(alerts.id, await alertId(tx, alice, "shortfall|old")));
      await markWarningsEmailed(
        tx,
        alice,
        [await alertId(tx, alice, "shortfall|emailed")],
        new Date(),
      );
      for (const user of [bob, unconfirmed, optedOut]) {
        await insertAlerts(tx, user, [shortfall("2026-12-15")]);
      }

      const pending = await pendingFor(tx, [alice, bob, unconfirmed, optedOut]);
      expect(pending.map((p) => p.userId).sort()).toEqual([alice, bob].sort());
      const forAlice = pending.find((p) => p.userId === alice);
      expect(forAlice?.email).toMatch(/^alice-/);
      expect(forAlice?.name).toBe("alice");
      expect(forAlice?.warnings.map((w) => w.message).sort()).toEqual([
        "Short before 2026-12-15.",
        "Sign in again.",
      ]);
      expect(pending.find((p) => p.userId === bob)?.warnings).toHaveLength(1);
    }));

  test("leaves out what was raised longer ago than the limit", () =>
    withRollback(async (tx) => {
      const alice = await confirmedUser(tx, "alice");
      await insertAlerts(tx, alice, [shortfall("2026-12-15")]);
      const raised = new Date("2026-12-11T12:00:00Z");
      await tx.update(alerts).set({ createdAt: raised }).where(eq(alerts.userId, alice));
      const after = (hours: number) => new Date(raised.getTime() + hours * HOUR);
      expect(await pendingFor(tx, [alice], after(47))).toHaveLength(1);
      expect(await pendingFor(tx, [alice], after(48))).toEqual([]);
    }));

  test("a resolved alert that is raised again is pending again", () =>
    withRollback(async (tx) => {
      const alice = await confirmedUser(tx, "alice");
      await insertAlerts(tx, alice, [shortfall("2026-12-15")]);
      const id = await alertId(tx, alice, "shortfall|2026-12-15");
      const first = new Date(Date.now() - HOUR);
      await tx.update(alerts).set({ createdAt: first }).where(eq(alerts.userId, alice));
      await markWarningsEmailed(tx, alice, [id], new Date());
      expect(await pendingFor(tx, [alice])).toEqual([]);

      // Raised while still open: the same event, not emailed twice.
      await insertAlerts(tx, alice, [shortfall("2026-12-15")]);
      expect(await pendingFor(tx, [alice])).toEqual([]);

      await resolveAlerts(tx, alice, "shortfall|");
      await insertAlerts(tx, alice, [shortfall("2026-12-15")]);
      const pending = await pendingFor(tx, [alice]);
      expect(pending[0]?.warnings.map((w) => w.id)).toEqual([id]);
      // A new raised time, which makes it a new email (warningsIdempotencyKey).
      expect(pending[0]?.warnings[0]?.createdAt.getTime()).toBeGreaterThan(first.getTime());
    }));

  test("asking for no types finds nothing", () =>
    withRollback(async (tx) => {
      const alice = await confirmedUser(tx, "alice");
      await insertAlerts(tx, alice, [shortfall("2026-12-15")]);
      expect(await pendingWarnings(tx, { now: new Date(), types: [], maxAgeMs: HOUR })).toEqual([]);
    }));
});

describe("markWarningsEmailed", () => {
  test("marks only the user's own alerts, and only once", () =>
    withRollback(async (tx) => {
      const alice = await confirmedUser(tx, "alice");
      const mallory = await confirmedUser(tx, "mallory");
      await insertAlerts(tx, alice, [shortfall("a"), shortfall("b")]);
      await insertAlerts(tx, mallory, [shortfall("m")]);
      const a = await alertId(tx, alice, "shortfall|a");
      const m = await alertId(tx, mallory, "shortfall|m");
      const first = new Date("2026-12-11T15:00:00Z");

      expect(await markWarningsEmailed(tx, alice, [a, m], first)).toBe(1);
      expect(await markWarningsEmailed(tx, alice, [a], new Date("2026-12-11T16:00:00Z"))).toBe(0);
      expect(await markWarningsEmailed(tx, alice, [], first)).toBe(0);

      const [row] = await tx.select().from(alerts).where(eq(alerts.id, a));
      expect(row?.emailedAt?.toISOString()).toBe(first.toISOString());
      const pending = await pendingFor(tx, [alice, mallory]);
      expect(pending.find((p) => p.userId === alice)?.warnings.map((w) => w.message)).toEqual([
        "Short before b.",
      ]);
      expect(pending.find((p) => p.userId === mallory)?.warnings).toHaveLength(1);
    }));
});

describe("the warning email setting", () => {
  test("is on for a user who never chose, and keeps what they choose", () =>
    withRollback(async (tx) => {
      const alice = await createTestUser(tx, "alice");
      const visit = new Date("2026-12-10T12:00:00Z");
      expect(await getEmailWarnings(tx, alice)).toBe(true);
      await recordHomeVisit(tx, alice, visit);
      expect(await getEmailWarnings(tx, alice)).toBe(true);

      expect(await setEmailWarnings(tx, alice, false)).toBe(false);
      expect(await getEmailWarnings(tx, alice)).toBe(false);
      expect(await setEmailWarnings(tx, alice, true)).toBe(true);
      expect(await getEmailWarnings(tx, alice)).toBe(true);
      // The rest of the row is left as it was.
      expect(await getLastHomeVisit(tx, alice)).toEqual(visit);
    }));
});
