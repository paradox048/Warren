import { FUNNEL_STEPS, type FunnelStep, type IsoDate } from "@warren/core";
import { and, asc, count, eq, gte, lt, notIlike, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { Executor } from "../client";
import { funnelSteps, users } from "../schema";

/**
 * Records that the user has reached the step, or each of the steps, unless they reached
 * it before: the first time is kept. Safe to call on every request. `at` defaults to the
 * database's clock.
 */
export async function recordFunnelStep(
  db: Executor,
  userId: string,
  step: FunnelStep | readonly FunnelStep[],
  at?: Date,
): Promise<void> {
  const steps = typeof step === "string" ? [step] : step;
  if (steps.length === 0) return;
  await db
    .insert(funnelSteps)
    .values(steps.map((s) => ({ userId, step: s, ...(at ? { reachedAt: at } : {}) })))
    .onConflictDoNothing();
}

/** The steps the user has reached, as stored, first reached first. */
export async function listFunnelSteps(
  db: Executor,
  userId: string,
): Promise<{ step: string; reachedAt: Date }[]> {
  return db
    .select({ step: funnelSteps.step, reachedAt: funnelSteps.reachedAt })
    .from(funnelSteps)
    .where(eq(funnelSteps.userId, userId))
    .orderBy(asc(funnelSteps.reachedAt), asc(funnelSteps.step));
}

/** Demo, browser-test and screenshot users all have addresses here. The report leaves them out. */
export const FUNNEL_EXCLUDED_DOMAIN = "@warren.test";

export interface FunnelCohort {
  /** The Monday the week began, in UTC. */
  readonly weekOf: IsoDate;
  /**
   * How many of the people who signed up that week have reached each step, in funnel
   * order. The first, `signed_up`, is everyone. `percent` is of everyone; null when
   * nobody signed up.
   */
  readonly steps: readonly {
    readonly step: FunnelStep;
    readonly people: number;
    readonly percent: number | null;
  }[];
  /** The median time from signing up to the first answer, among those who have had one. */
  readonly medianMsToFirstAnswer: number | null;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * People who signed up in each of the last `weeks` weeks, the one holding `now` last,
 * and how many of them have reached each later step since. Weeks start on Monday at
 * midnight UTC. Counts only: no address, id or name leaves the database.
 *
 * Everyone with a `signed_up` step counts, except addresses ending in
 * `FUNNEL_EXCLUDED_DOMAIN`. Users made by a script after migration 0006 have no
 * `signed_up` step, so are in no week.
 *
 * An operator-wide scan across every user, so it takes no user id. For `pnpm funnel`
 * only; no route calls it.
 */
export async function funnelReport(
  db: Executor,
  options: { readonly now: Date; readonly weeks: number },
): Promise<FunnelCohort[]> {
  const midnight = Date.UTC(
    options.now.getUTCFullYear(),
    options.now.getUTCMonth(),
    options.now.getUTCDate(),
  );
  const thisMonday = midnight - ((options.now.getUTCDay() + 6) % 7) * DAY_MS;
  const mondays = Array.from(
    { length: options.weeks },
    (_, i) => new Date(thisMonday - (options.weeks - 1 - i) * 7 * DAY_MS),
  );
  const from = mondays[0] ?? new Date(thisMonday);
  const until = new Date(thisMonday + 7 * DAY_MS);

  const signedUp = alias(funnelSteps, "signed_up");
  const weekOf = sql<string>`to_char(date_trunc('week', ${signedUp.reachedAt} at time zone 'UTC'), 'YYYY-MM-DD')`;
  const elapsedMs = sql`extract(epoch from ${funnelSteps.reachedAt} - ${signedUp.reachedAt}) * 1000`;
  const medianMs = sql<number | null>`percentile_cont(0.5) within group (order by ${elapsedMs})`;
  const rows = await db
    .select({
      weekOf,
      step: funnelSteps.step,
      people: count(),
      medianMs: medianMs.mapWith(Number),
    })
    .from(signedUp)
    .innerJoin(users, eq(users.id, signedUp.userId))
    .innerJoin(funnelSteps, eq(funnelSteps.userId, signedUp.userId))
    .where(
      and(
        eq(signedUp.step, "signed_up"),
        gte(signedUp.reachedAt, from),
        lt(signedUp.reachedAt, until),
        notIlike(users.email, `%${FUNNEL_EXCLUDED_DOMAIN}`),
      ),
    )
    .groupBy(weekOf, funnelSteps.step);

  return mondays.map((monday) => {
    const week = monday.toISOString().slice(0, 10);
    const inWeek = rows.filter((r) => r.weekOf === week);
    // A step this code does not know (written by a newer version) matches nothing.
    const reached = (step: FunnelStep) => inWeek.find((r) => r.step === step);
    const everyone = reached("signed_up")?.people ?? 0;
    return {
      weekOf: week,
      steps: FUNNEL_STEPS.map((step) => {
        const people = reached(step)?.people ?? 0;
        return { step, people, percent: everyone === 0 ? null : (100 * people) / everyone };
      }),
      medianMsToFirstAnswer: reached("first_answer")?.medianMs ?? null,
    };
  });
}
