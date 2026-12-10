import { PRICE_CHANGE_THRESHOLD, type IsoDate } from "@warren/core";

export interface Charge {
  readonly date: IsoDate;
  /** Signed as stored: money out is negative. */
  readonly amount: number;
}

export interface PriceStep {
  readonly date: IsoDate;
  readonly from: number;
  readonly to: number;
}

/**
 * How close two charges in a row must be to count as unchanged. The server's figure
 * (TIGHT_AMOUNT_TOLERANCE in detect.ts) is not exported; keep the two the same.
 */
const STEADY_TOLERANCE = 0.03;

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? (sorted[middle] as number)
    : ((sorted[middle - 1] as number) + (sorted[middle] as number)) / 2;
}

/**
 * True when the charge is normally the same from one time to the next, as a subscription
 * is. A bill that wanders by a few percent every time has no price to change.
 */
function isSteady(sizes: readonly number[]): boolean {
  if (sizes.length <= 2) return true;
  let unchanged = 0;
  for (let i = 1; i < sizes.length; i++) {
    const previous = sizes[i - 1] as number;
    if (
      previous !== 0 &&
      Math.abs((sizes[i] as number) - previous) / previous <= STEADY_TOLERANCE
    ) {
      unchanged += 1;
    }
  }
  return unchanged * 2 >= sizes.length - 1;
}

/**
 * Where the price of a fixed charge changed, oldest first. Sizes are compared, not signs.
 *
 * This is the rule the server uses to record a price change and raise its alert
 * (findPriceChanges in packages/core/src/recurring/detect.ts), so the page and the alerts
 * agree: only a steady charge has a price, and a change counts when it is more than 3%
 * away from the middle of the three charges before it and more than twice their spread.
 * Exchange-rate drift on a foreign subscription is therefore not a change.
 */
export function priceSteps(charges: readonly Charge[]): PriceStep[] {
  const sizes = [...charges]
    .sort((a, b) => a.date.localeCompare(b.date))
    .map((charge) => ({ date: charge.date, size: Math.abs(charge.amount) }));
  const steps: PriceStep[] = [];
  if (!isSteady(sizes.map((s) => s.size))) return steps;
  for (let i = 1; i < sizes.length; i++) {
    const previous = sizes.slice(Math.max(0, i - 3), i).map((s) => s.size);
    const baseline = median(previous);
    if (baseline === 0) continue;
    const spread = (Math.max(...previous) - Math.min(...previous)) / baseline;
    const current = sizes[i] as { date: IsoDate; size: number };
    const change = Math.abs(current.size - baseline) / baseline;
    if (change > PRICE_CHANGE_THRESHOLD && change > 2 * spread) {
      steps.push({ date: current.date, from: Math.round(baseline), to: current.size });
    }
  }
  return steps;
}
