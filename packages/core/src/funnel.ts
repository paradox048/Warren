import { MIN_HISTORY_DAYS, type HeadlineState } from "./cashflow";

/**
 * How far a newcomer has got, in the order they get there. Each step is recorded once,
 * the first time it is reached, in Warren's own database. `trial_started` and `paid` are
 * to follow `first_answer` once there is a price.
 */
export const FUNNEL_STEPS = [
  /** Made an account on the sign-up page. A user made by a script has not. */
  "signed_up",
  /** Opened the link in the confirmation email. */
  "email_confirmed",
  /** Has an account in Warren: typed in by hand, or brought in by a connection. */
  "first_account",
  /** Home's projection held at least MIN_HISTORY_DAYS of history on the spending accounts. */
  "enough_history",
  /** Home said covered or short, rather than "add an account" or "not enough history yet". */
  "first_answer",
] as const;
export type FunnelStep = (typeof FUNNEL_STEPS)[number];

/** Whether a headline answers the question Warren is for. */
function answers(state: HeadlineState): boolean {
  switch (state) {
    case "no_accounts":
    case "needs_history":
      return false;
    case "short":
    case "short_unless_set_aside":
    case "covered_pay_due":
    case "covered_until_payday":
    case "covered_until_month_end":
      return true;
  }
}

/** The steps a person has reached when Home shows them this headline over this much history. */
export function stepsReachedOnHome(headline: HeadlineState, historyDays: number): FunnelStep[] {
  const reached: FunnelStep[] = [];
  if (historyDays >= MIN_HISTORY_DAYS) reached.push("enough_history");
  if (answers(headline)) reached.push("first_answer");
  return reached;
}
