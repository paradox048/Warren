import { addInterval, daysBetween, INTERVALS, type Interval, type IsoDate } from "../dates";

/** How many days early or late a charge may be and still belong to its series (spec 13.7). */
export const TOLERANCE_DAYS: Readonly<Record<Interval, number>> = {
  weekly: 1,
  biweekly: 2,
  monthly: 4,
  bimonthly: 5,
  quarterly: 7,
  yearly: 10,
};

/**
 * Fewest charges that establish a series without help from the known-merchant list.
 * Two-monthly needs three: two charges two months apart are also a monthly series that
 * skipped a month, and a fit with no skip would win.
 */
export const MIN_CHARGES: Readonly<Record<Interval, number>> = {
  weekly: 3,
  biweekly: 3,
  monthly: 3,
  bimonthly: 3,
  quarterly: 2,
  yearly: 2,
};

/** A series may contain one missed occurrence and still hold together. */
export const MAX_SKIPS = 1;

export interface IntervalFit {
  readonly interval: Interval;
  /** Number of dates, counted back from the most recent, that fit the interval. */
  readonly count: number;
  /** Occurrences missing inside that run. */
  readonly skipped: number;
  /** Total days by which the run's dates miss their expected dates. */
  readonly deviation: number;
}

/**
 * Counts back from the most recent date for as long as each gap matches the interval.
 * Working from the end means an irregular early history does not hide a schedule that
 * has since settled, and a series that restarts after a long pause is found again.
 */
export function fitSuffix(dates: readonly IsoDate[], interval: Interval): IntervalFit {
  const tolerance = TOLERANCE_DAYS[interval];
  let count = dates.length === 0 ? 0 : 1;
  let skipped = 0;
  let deviation = 0;

  for (let i = dates.length - 1; i > 0; i--) {
    const previous = dates[i - 1] as IsoDate;
    const current = dates[i] as IsoDate;
    const offOne = Math.abs(daysBetween(addInterval(previous, interval, 1), current));
    if (offOne <= tolerance) {
      deviation += offOne;
      count += 1;
      continue;
    }
    const offTwo = Math.abs(daysBetween(addInterval(previous, interval, 2), current));
    if (offTwo <= tolerance && skipped < MAX_SKIPS) {
      deviation += offTwo;
      skipped += 1;
      count += 1;
      continue;
    }
    break;
  }
  return { interval, count, skipped, deviation };
}

/**
 * The interval that best explains the most recent dates, or null if none does.
 * `dates` must be in ascending order.
 */
export function fitInterval(
  dates: readonly IsoDate[],
  minCharges: Readonly<Record<Interval, number>> = MIN_CHARGES,
): IntervalFit | null {
  let best: IntervalFit | null = null;
  for (const interval of INTERVALS) {
    const fit = fitSuffix(dates, interval);
    if (fit.count < minCharges[interval]) continue;
    if (best === null || isBetter(fit, best)) best = fit;
  }
  return best;
}

function isBetter(a: IntervalFit, b: IntervalFit): boolean {
  if (a.skipped !== b.skipped) return a.skipped < b.skipped;
  if (a.count !== b.count) return a.count > b.count;
  return a.deviation / a.count < b.deviation / b.count;
}

/** True once two expected dates in a row have passed, beyond tolerance, with no charge. */
export function hasEnded(lastDate: IsoDate, interval: Interval, today: IsoDate): boolean {
  const secondMiss = addInterval(lastDate, interval, 2);
  return daysBetween(secondMiss, today) > TOLERANCE_DAYS[interval];
}
