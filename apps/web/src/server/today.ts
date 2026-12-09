import type { IsoDate } from "@warren/core";

/** The zone Warren's "today" is in. Paydays and due dates are Canadian calendar days. */
export const APP_TIME_ZONE = "America/Toronto";

/** The calendar date in Toronto at the given moment. */
export function todayIn(now: Date = new Date(), timeZone: string = APP_TIME_ZONE): IsoDate {
  // en-CA formats as YYYY-MM-DD.
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}
