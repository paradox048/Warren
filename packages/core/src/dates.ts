/**
 * Calendar dates are "YYYY-MM-DD" strings. Nothing here reads the clock or the local
 * time zone, so results are the same on every machine.
 */
export type IsoDate = string;

export type Interval = "weekly" | "biweekly" | "monthly" | "bimonthly" | "quarterly" | "yearly";

export const INTERVALS: readonly Interval[] = [
  "weekly",
  "biweekly",
  "monthly",
  "bimonthly",
  "quarterly",
  "yearly",
];

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const MS_PER_DAY = 86_400_000;

export function isIsoDate(text: string): text is IsoDate {
  const match = ISO_DATE.exec(text);
  if (!match) return false;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const utc = new Date(Date.UTC(year, month - 1, day));
  return (
    utc.getUTCFullYear() === year && utc.getUTCMonth() === month - 1 && utc.getUTCDate() === day
  );
}

function toUtc(date: IsoDate): number {
  if (!isIsoDate(date)) throw new RangeError(`Not a calendar date: ${date}`);
  return Date.parse(`${date}T00:00:00Z`);
}

function fromUtc(ms: number): IsoDate {
  return new Date(ms).toISOString().slice(0, 10);
}

export function addDays(date: IsoDate, days: number): IsoDate {
  return fromUtc(toUtc(date) + days * MS_PER_DAY);
}

/** Whole days from `from` to `to`; negative when `to` is earlier. */
export function daysBetween(from: IsoDate, to: IsoDate): number {
  return Math.round((toUtc(to) - toUtc(from)) / MS_PER_DAY);
}

function daysInMonth(year: number, monthIndex: number): number {
  return new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate();
}

/** Adds calendar months, clamping to the last day of a shorter month (Jan 31 + 1 = Feb 28/29). */
export function addMonths(date: IsoDate, months: number): IsoDate {
  const start = new Date(toUtc(date));
  const total = start.getUTCFullYear() * 12 + start.getUTCMonth() + months;
  const year = Math.floor(total / 12);
  const monthIndex = total - year * 12;
  const day = Math.min(start.getUTCDate(), daysInMonth(year, monthIndex));
  return fromUtc(Date.UTC(year, monthIndex, day));
}

/**
 * Adds `count` whole intervals in one step. Always step from the original anchor date
 * rather than repeatedly from the previous result, so a charge on the 31st does not
 * drift to the 28th after passing through February.
 */
export function addInterval(date: IsoDate, interval: Interval, count = 1): IsoDate {
  switch (interval) {
    case "weekly":
      return addDays(date, 7 * count);
    case "biweekly":
      return addDays(date, 14 * count);
    case "monthly":
      return addMonths(date, count);
    case "bimonthly":
      return addMonths(date, 2 * count);
    case "quarterly":
      return addMonths(date, 3 * count);
    case "yearly":
      return addMonths(date, 12 * count);
  }
}

/** Typical length of an interval in days, used to judge how well a gap fits. */
export const INTERVAL_DAYS: Readonly<Record<Interval, number>> = {
  weekly: 7,
  biweekly: 14,
  monthly: 30.44,
  bimonthly: 60.88,
  quarterly: 91.31,
  yearly: 365.25,
};

/** Occurrences of each interval in a year, for annualising a cost. */
export const INTERVALS_PER_YEAR: Readonly<Record<Interval, number>> = {
  weekly: 52,
  biweekly: 26,
  monthly: 12,
  bimonthly: 6,
  quarterly: 4,
  yearly: 1,
};

export function endOfMonth(date: IsoDate): IsoDate {
  const d = new Date(toUtc(date));
  return fromUtc(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0));
}

export function startOfNextMonth(date: IsoDate): IsoDate {
  return addDays(endOfMonth(date), 1);
}

export function maxDate(a: IsoDate, b: IsoDate): IsoDate {
  return a >= b ? a : b;
}
