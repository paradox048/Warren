/**
 * How far people get: everyone who signed up in each of the last weeks, and how many of
 * them have reached each later step since. Counts only; no address, id or name is read.
 *
 *   pnpm funnel               the last 8 weeks
 *   pnpm funnel --weeks 12    the last 12
 *
 * Reads DATABASE_URL and changes nothing, not even the schema: the worker brings that up
 * to date when it starts.
 */
import type { FunnelStep } from "@warren/core";
import {
  createDb,
  DEFAULT_DATABASE_URL,
  FUNNEL_EXCLUDED_DOMAIN,
  funnelReport,
  type FunnelCohort,
} from "@warren/db";
import { fail } from "./shared";

const LABELS: Record<FunnelStep, string> = {
  signed_up: "Signed up",
  email_confirmed: "Confirmed",
  first_account: "First account",
  enough_history: "Enough history",
  first_answer: "First answer",
};

const DAY_MS = 24 * 60 * 60 * 1000;

/** "2026-W52" for the week that starts on Monday `monday`. */
function isoWeek(monday: string): string {
  // The ISO year and week are those of the week's Thursday.
  const thursday = new Date(Date.parse(`${monday}T00:00:00Z`) + 3 * DAY_MS);
  const year = thursday.getUTCFullYear();
  const week = Math.floor((thursday.getTime() - Date.UTC(year, 0, 1)) / (7 * DAY_MS)) + 1;
  return `${year}-W${String(week).padStart(2, "0")}`;
}

function duration(ms: number | null): string {
  if (ms === null) return "-";
  if (ms < 60 * 60 * 1000) return `${Math.round(ms / 60_000)} min`;
  if (ms < 2 * DAY_MS) return `${(ms / (60 * 60 * 1000)).toFixed(1)} h`;
  return `${(ms / DAY_MS).toFixed(1)} d`;
}

function row(cohort: FunnelCohort): string[] {
  const cells = cohort.steps.map(({ step, people, percent }) =>
    step === "signed_up" || percent === null
      ? String(people)
      : `${people} (${Math.round(percent)}%)`,
  );
  return [isoWeek(cohort.weekOf), cohort.weekOf, ...cells, duration(cohort.medianMsToFirstAnswer)];
}

function table(lines: string[][]): string {
  const widths = (lines[0] ?? []).map((_, i) => Math.max(...lines.map((l) => (l[i] ?? "").length)));
  return lines
    .map((l) =>
      l
        .map((cell, i) => (i < 2 ? cell.padEnd(widths[i] ?? 0) : cell.padStart(widths[i] ?? 0)))
        .join("  "),
    )
    .join("\n");
}

const flag = process.argv.indexOf("--weeks");
const weeks = flag === -1 ? 8 : Number(process.argv[flag + 1]);
if (!Number.isInteger(weeks) || weeks < 1 || weeks > 104) {
  fail("Usage: pnpm funnel [--weeks <1 to 104>]");
}

// Wrapped in a function because this package compiles scripts as CommonJS.
async function main(): Promise<void> {
  const { db, close } = createDb(process.env.DATABASE_URL ?? DEFAULT_DATABASE_URL, { max: 1 });
  try {
    const cohorts = await funnelReport(db, { now: new Date(), weeks });
    const steps = cohorts[0]?.steps.map((s) => LABELS[s.step]) ?? [];
    console.log(
      `People who signed up each week, and how many of them have reached each step since.`,
    );
    console.log(
      `Weeks begin on Monday, UTC. Left out: addresses ending in ${FUNNEL_EXCLUDED_DOMAIN} (the demo, browser tests and screenshots), and users made with a script since migration 0006.`,
    );
    console.log("");
    console.log(table([["Week", "From", ...steps, "Median to answer"], ...cohorts.map(row)]));
  } finally {
    await close();
  }
}

main().catch((error: unknown) =>
  fail(`Could not read the funnel: ${error instanceof Error ? error.message : "error"}`),
);
