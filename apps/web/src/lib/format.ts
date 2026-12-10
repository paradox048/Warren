/**
 * How Warren writes money and dates. Everything here is a pure function of its
 * arguments: "today" is always passed in, never read from the clock, so the same data
 * renders the same way on the server, in the browser and in tests.
 */
import { addDays, daysBetween, type Interval, type IsoDate } from "@warren/core";

const MINUS = "\u2212";

/** $2,041.47. A negative amount is written with a real minus sign. */
export function money(cents: number, options: { plus?: boolean; whole?: boolean } = {}): string {
  const abs = Math.abs(cents);
  const dollars = Math.floor(abs / 100).toLocaleString("en-CA");
  const text =
    options.whole && abs % 100 === 0
      ? `$${dollars}`
      : `$${dollars}.${String(abs % 100).padStart(2, "0")}`;
  if (cents < 0) return `${MINUS}${text}`;
  return options.plus && cents > 0 ? `+${text}` : text;
}

/** Rounded to the dollar, for labels where cents would be noise. */
export function moneyRound(cents: number, options: { plus?: boolean } = {}): string {
  return money(Math.round(cents / 100) * 100, { ...options, whole: true });
}

const utc = (date: IsoDate) => new Date(`${date}T00:00:00Z`);
const part = (date: IsoDate, options: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "UTC", ...options }).format(utc(date));

export const weekday = (date: IsoDate) => part(date, { weekday: "long" });
export const monthName = (date: IsoDate) => part(date, { month: "long" });
/** Dec 16 */
export const shortDate = (date: IsoDate) =>
  part(date, { month: "short", day: "numeric" }).replace(".", "");
/** December 16 */
export const longDate = (date: IsoDate) => part(date, { month: "long", day: "numeric" });
/** Wednesday, December 9 */
export const fullDate = (date: IsoDate) => `${weekday(date)}, ${longDate(date)}`;
/** Thu 10 */
export const dayCell = (date: IsoDate) =>
  `${part(date, { weekday: "short" }).replace(".", "")} ${utc(date).getUTCDate()}`;

/** today, tomorrow, yesterday, a weekday name within the week, otherwise the date. */
export function relativeDay(date: IsoDate, today: IsoDate): string {
  const days = daysBetween(today, date);
  if (days === 0) return "today";
  if (days === 1) return "tomorrow";
  if (days === -1) return "yesterday";
  if (days > 1 && days < 7) return weekday(date);
  if (days < -1 && days > -7) return `on ${weekday(date)}`;
  return longDate(date);
}

/** "on Friday", "today", "on December 20": reads correctly after "Next" or "due". */
export function onDay(date: IsoDate, today: IsoDate): string {
  const days = daysBetween(today, date);
  if (days === 0) return "today";
  if (days === 1) return "tomorrow";
  if (days === -1) return "yesterday";
  return `on ${days > 1 && days < 7 ? weekday(date) : longDate(date)}`;
}

export const INTERVAL_LABEL: Readonly<Record<Interval, string>> = {
  weekly: "Every week",
  biweekly: "Every two weeks",
  monthly: "Every month",
  quarterly: "Every three months",
  yearly: "Every year",
};

export interface HeadlineInput {
  readonly state:
    | "no_accounts"
    | "short"
    | "short_unless_set_aside"
    | "covered_pay_due"
    | "covered_until_payday"
    | "covered_until_month_end";
  readonly until: IsoDate;
  readonly shortBy: number;
}

/** The sentence at the top of Home (spec 14.3). */
export function headlineText(
  headline: HeadlineInput,
  horizonReason: "payday" | "payday_due" | "month_end",
): string {
  // The month-end horizon is the first day of the next month.
  const month = monthName(addDays(headline.until, -1));
  switch (headline.state) {
    case "no_accounts":
      return "Add an account to see where you stand.";
    case "covered_until_payday":
      return `Everything is covered until ${weekday(headline.until)}\u2019s pay.`;
    case "covered_pay_due":
      return "Everything is covered. Your pay is due.";
    case "covered_until_month_end":
      return `Everything is covered until the end of ${month}.`;
    case "short_unless_set_aside":
      return `You are ${money(headline.shortBy)} short unless you use money you set aside.`;
    case "short":
      return horizonReason === "month_end"
        ? `You are ${money(headline.shortBy)} short before the end of ${month}.`
        : horizonReason === "payday_due"
          ? `You are ${money(headline.shortBy)} short, and your pay is due.`
          : `You are ${money(headline.shortBy)} short before ${weekday(headline.until)}\u2019s pay.`;
  }
}

/** "spare until Friday", "spare until your pay arrives", "spare until the end of December". */
export function spareUntil(
  until: IsoDate,
  horizonReason: "payday" | "payday_due" | "month_end",
): string {
  if (horizonReason === "payday") return `spare until ${weekday(until)}`;
  if (horizonReason === "payday_due") return "spare until your pay arrives";
  return `spare until the end of ${monthName(addDays(until, -1))}`;
}

/** Joins names the way a sentence does: "A", "A and B", "A, B and C". */
export function list(items: readonly string[]): string {
  if (items.length <= 1) return items[0] ?? "";
  return `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}

export const plural = (count: number, one: string, many = `${one}s`) =>
  `${count} ${count === 1 ? one : many}`;

/** The currency every total is shown in. Amounts in any other are labelled with theirs. */
export const HOME_CURRENCY = "CAD";

/** $20.00 for Canadian dollars, "$20.00 USD" for anything else. */
export function moneyIn(
  cents: number,
  currency: string,
  options: { plus?: boolean; whole?: boolean } = {},
): string {
  const text = money(cents, options);
  return currency === HOME_CURRENCY ? text : `${text} ${currency}`;
}

/**
 * Adds amounts up one currency at a time, Canadian dollars first. Different currencies
 * are never added together here: only the server knows the exchange rate.
 */
export function sumByCurrency(
  items: readonly { readonly currency: string; readonly amount: number }[],
): { currency: string; amount: number }[] {
  const totals = new Map<string, number>();
  for (const item of items)
    totals.set(item.currency, (totals.get(item.currency) ?? 0) + item.amount);
  return [...totals]
    .map(([currency, amount]) => ({ currency, amount }))
    .sort(
      (a, b) =>
        Number(b.currency === HOME_CURRENCY) - Number(a.currency === HOME_CURRENCY) ||
        a.currency.localeCompare(b.currency),
    );
}

/**
 * What to say after an upcoming charge that falls before the horizon. Only a real payday
 * is called "your pay": with no regular income the horizon is the end of the month, and
 * when pay is already late there is no date to be "before".
 */
export function beforeHorizonNote(
  horizon: IsoDate,
  horizonReason: "payday" | "payday_due" | "month_end",
): string {
  if (horizonReason === "payday") return ", before your pay";
  if (horizonReason === "month_end")
    return `, before the end of ${monthName(addDays(horizon, -1))}`;
  return "";
}

/** How an account's balance is written: the figure, and a word when the sign needs one. */
export function balanceLabel(
  balance: number,
  currency: string,
  kind: "liability" | "cash" | "other",
): { amount: string; note: string | null } {
  if (kind === "liability") {
    // A debt is stored as a negative balance. Above zero, the lender owes you.
    return {
      amount: moneyIn(Math.abs(balance), currency),
      note: balance > 0 ? "in credit" : "owed",
    };
  }
  return {
    amount: moneyIn(balance, currency),
    note: kind === "cash" && balance < 0 ? "overdrawn" : null,
  };
}
