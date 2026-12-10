import type { IsoDate } from "@warren/core";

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
 * Where the price of a fixed charge changed, oldest first. Sizes are compared, not signs,
 * and a difference of a few cents (currency conversion, rounding) is not a change.
 */
export function priceSteps(charges: readonly Charge[], tolerance = 5): PriceStep[] {
  const ordered = [...charges].sort((a, b) => a.date.localeCompare(b.date));
  const steps: PriceStep[] = [];
  let current: number | null = null;
  for (const charge of ordered) {
    const size = Math.abs(charge.amount);
    if (current !== null && Math.abs(size - current) > tolerance) {
      steps.push({ date: charge.date, from: current, to: size });
    }
    current = size;
  }
  return steps;
}
