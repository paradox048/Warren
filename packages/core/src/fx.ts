import type { IsoDate } from "./dates";
import { convert, type Money } from "./money";

export interface FxRate {
  readonly date: IsoDate;
  readonly from: string;
  readonly to: string;
  /** Units of `to` per one unit of `from`. */
  readonly rate: number;
}

/**
 * The rate to use on `date`: the stored rate for that day or, when a day has none
 * (weekends, holidays), the most recent earlier one. A stored pair also answers the
 * opposite direction. Returns null when no rate on or before the date exists.
 */
export function rateOn(
  rates: readonly FxRate[],
  date: IsoDate,
  from: string,
  to: string,
): number | null {
  if (from === to) return 1;
  let best: { date: IsoDate; rate: number } | null = null;
  for (const r of rates) {
    if (r.date > date) continue;
    let rate: number;
    if (r.from === from && r.to === to) rate = r.rate;
    else if (r.from === to && r.to === from) rate = 1 / r.rate;
    else continue;
    if (best === null || r.date > best.date) best = { date: r.date, rate };
  }
  return best === null ? null : best.rate;
}

export class MissingRateError extends Error {
  constructor(from: string, to: string, date: IsoDate) {
    super(`No exchange rate from ${from} to ${to} on or before ${date}`);
    this.name = "MissingRateError";
  }
}

/** Converts using the rate in force on `date`. Throws MissingRateError if there is none. */
export function convertOn(
  value: Money,
  to: string,
  date: IsoDate,
  rates: readonly FxRate[],
): Money {
  if (value.currency === to) return value;
  const rate = rateOn(rates, date, value.currency, to);
  if (rate === null) throw new MissingRateError(value.currency, to, date);
  return convert(value, rate, to);
}
