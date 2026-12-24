import { randomUUID } from "node:crypto";
import type { FunnelStep } from "@warren/core";
import { eq } from "drizzle-orm";
import { describe, expect, test } from "vitest";
import type { Executor } from "../client";
import { users } from "../schema";
import { createTestUser, withRollback } from "../testing/harness";
import { createAccount } from "./accounts";
import { funnelReport, listFunnelSteps, recordFunnelStep } from "./funnel";

const HOUR = 60 * 60 * 1000;
const at = (iso: string) => new Date(iso);

describe("recording a step", () => {
  test("keeps the first time it was reached; a second call changes nothing", () =>
    withRollback(async (tx) => {
      const alice = await createTestUser(tx, "alice");
      await recordFunnelStep(tx, alice, "signed_up", at("2026-12-01T10:00:00Z"));
      await recordFunnelStep(tx, alice, "signed_up", at("2026-12-05T10:00:00Z"));
      await recordFunnelStep(tx, alice, "signed_up");
      expect(await listFunnelSteps(tx, alice)).toEqual([
        { step: "signed_up", reachedAt: at("2026-12-01T10:00:00Z") },
      ]);
    }));

  test("records several steps at once, and nothing for none", () =>
    withRollback(async (tx) => {
      const alice = await createTestUser(tx, "alice");
      await recordFunnelStep(tx, alice, [], at("2026-12-01T10:00:00Z"));
      expect(await listFunnelSteps(tx, alice)).toEqual([]);
      await recordFunnelStep(
        tx,
        alice,
        ["enough_history", "first_answer"],
        at("2026-12-02T10:00:00Z"),
      );
      expect((await listFunnelSteps(tx, alice)).map((s) => s.step)).toEqual([
        "enough_history",
        "first_answer",
      ]);
    }));

  test("is per user: one person's steps are never another's", () =>
    withRollback(async (tx) => {
      const alice = await createTestUser(tx, "alice");
      const mallory = await createTestUser(tx, "mallory");
      await recordFunnelStep(tx, alice, "first_answer", at("2026-12-01T10:00:00Z"));
      await recordFunnelStep(tx, mallory, "first_answer", at("2026-12-09T10:00:00Z"));
      expect(await listFunnelSteps(tx, alice)).toEqual([
        { step: "first_answer", reachedAt: at("2026-12-01T10:00:00Z") },
      ]);
      expect(await listFunnelSteps(tx, mallory)).toEqual([
        { step: "first_answer", reachedAt: at("2026-12-09T10:00:00Z") },
      ]);
    }));

  test("the first account a user adds is recorded, and a second one changes nothing", () =>
    withRollback(async (tx) => {
      const alice = await createTestUser(tx, "alice");
      const mallory = await createTestUser(tx, "mallory");
      await createAccount(tx, alice, { name: "Chequing", type: "chequing", currency: "CAD" });
      const [first] = await listFunnelSteps(tx, alice);
      await createAccount(tx, alice, { name: "Visa", type: "credit", currency: "CAD" });
      expect(await listFunnelSteps(tx, alice)).toEqual([first]);
      expect(first?.step).toBe("first_account");
      expect(await listFunnelSteps(tx, mallory)).toEqual([]);
    }));

  test("deleting the user deletes their steps", () =>
    withRollback(async (tx) => {
      const alice = await createTestUser(tx, "alice");
      const mallory = await createTestUser(tx, "mallory");
      await recordFunnelStep(tx, alice, ["signed_up", "email_confirmed"]);
      await recordFunnelStep(tx, mallory, "signed_up");
      await tx.delete(users).where(eq(users.id, alice));
      expect(await listFunnelSteps(tx, alice)).toEqual([]);
      expect(await listFunnelSteps(tx, mallory)).toHaveLength(1);
    }));
});

describe("the cohort report", () => {
  /** Someone who signed up at `signedUp` and reached each later step so many hours after. */
  async function person(
    tx: Executor,
    signedUp: string,
    later: readonly (readonly [FunnelStep, number])[] = [],
    email = `someone-${randomUUID()}@example.test`,
  ) {
    const id = randomUUID();
    await tx.insert(users).values({ id, name: "Someone", email, emailVerified: true });
    const start = at(signedUp);
    await recordFunnelStep(tx, id, "signed_up", start);
    for (const [step, hours] of later) {
      await recordFunnelStep(tx, id, step, new Date(start.getTime() + hours * HOUR));
    }
  }

  // Weeks starting Monday 1, 8 and 15 January 2001: far from any other test's data.
  const NOW = at("2001-01-17T12:00:00Z");

  test("counts each week's sign-ups and how far they got, with the median time to an answer", () =>
    withRollback(async (tx) => {
      const every: readonly (readonly [FunnelStep, number])[] = [
        ["email_confirmed", 1],
        ["first_account", 1],
        ["enough_history", 1],
        ["first_answer", 1],
      ];
      await person(tx, "2001-01-01T09:00:00Z", [
        ["email_confirmed", 1],
        ["first_account", 1],
        ["enough_history", 2],
        ["first_answer", 2],
      ]);
      await person(tx, "2001-01-02T09:00:00Z", [
        ["email_confirmed", 1],
        ["first_account", 2],
        ["first_answer", 6],
      ]);
      await person(tx, "2001-01-03T09:00:00Z", [["email_confirmed", 1]]);
      // The last half hour of the first week, and the first moment of the second.
      await person(tx, "2001-01-07T23:30:00Z");
      await person(tx, "2001-01-08T00:00:00Z", [
        ["email_confirmed", 1],
        ["first_answer", 24],
      ]);
      // Before the window, and demo or test addresses: none of them counts.
      await person(tx, "2000-12-31T23:59:00Z", every);
      await person(tx, "2001-01-01T10:00:00Z", every, "demo@warren.test");
      await person(tx, "2001-01-01T11:00:00Z", every, "E2E-1@Warren.Test");
      // Made by a script: an account, but no sign-up.
      const scripted = await createTestUser(tx, "scripted");
      await recordFunnelStep(tx, scripted, "first_account", at("2001-01-02T00:00:00Z"));

      const report = await funnelReport(tx, { now: NOW, weeks: 3 });
      const people = report.map((week) => [week.weekOf, ...week.steps.map((s) => s.people)]);
      expect(people).toEqual([
        ["2001-01-01", 4, 3, 2, 1, 2],
        ["2001-01-08", 1, 1, 0, 0, 1],
        ["2001-01-15", 0, 0, 0, 0, 0],
      ]);
      expect(report[0]?.steps.map((s) => s.percent)).toEqual([100, 75, 50, 25, 50]);
      expect(report[1]?.steps.map((s) => s.percent)).toEqual([100, 100, 0, 0, 100]);
      expect(report[2]?.steps.map((s) => s.percent)).toEqual([null, null, null, null, null]);
      expect(report[0]?.steps.map((s) => s.step)).toEqual([
        "signed_up",
        "email_confirmed",
        "first_account",
        "enough_history",
        "first_answer",
      ]);
      // Two and six hours: the median is halfway between.
      expect(report.map((week) => week.medianMsToFirstAnswer)).toEqual([4 * HOUR, 24 * HOUR, null]);
    }));

  test("the last week is the one holding now, whatever the day", () =>
    withRollback(async (tx) => {
      await person(tx, "2001-01-15T00:00:00Z");
      const sunday = await funnelReport(tx, { now: at("2001-01-21T23:59:59Z"), weeks: 1 });
      const monday = await funnelReport(tx, { now: at("2001-01-15T00:00:00Z"), weeks: 1 });
      expect(sunday.map((w) => [w.weekOf, w.steps[0]?.people])).toEqual([["2001-01-15", 1]]);
      expect(monday).toEqual(sunday);
    }));
});
