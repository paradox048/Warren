import type { FunnelStep } from "@warren/core";
import { recordFunnelStep, type Executor } from "@warren/db";

/**
 * Records funnel steps for the user, the first time only. A failure is logged by name and
 * never fails the sign-up, confirmation or page it was counted from: the count is
 * Warren's own business, not the user's.
 */
export async function countFunnelSteps(
  db: Executor,
  userId: string,
  steps: FunnelStep | readonly FunnelStep[],
  at?: Date,
): Promise<void> {
  try {
    await recordFunnelStep(db, userId, steps, at);
  } catch (error) {
    console.error(
      `[funnel] a step was not recorded: ${error instanceof Error ? error.name : "error"}`,
    );
  }
}
