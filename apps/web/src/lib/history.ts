import { findPriceChanges, type IsoDate } from "@warren/core";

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
 * Where the price of a fixed charge changed, oldest first. Sizes are compared, not signs.
 *
 * The rule is the server's own (findPriceChanges in @warren/core), the one that records a
 * price change and raises its alert, so the page and the alerts agree: only a steady
 * charge has a price, and exchange-rate drift on a foreign subscription is not a change.
 */
export function priceSteps(charges: readonly Charge[]): PriceStep[] {
  const oldestFirst = [...charges].sort((a, b) => a.date.localeCompare(b.date));
  return findPriceChanges(oldestFirst).map((change) => ({
    date: change.date,
    from: change.oldAmount,
    to: change.newAmount,
  }));
}
