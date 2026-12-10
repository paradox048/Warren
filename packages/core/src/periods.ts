/**
 * Pay periods: what was kept in each one, and how this one compares with the user's
 * usual pace (spec 14.4 and 14.7). Pure functions over data Warren already holds.
 */
import { addDays, daysBetween, type IsoDate } from "./dates";
import { convertHistorical, type FxRate } from "./fx";
import type { Account, Transaction } from "./model";
import { money } from "./money";

/** How many completed pay periods are reported and compared. */
export const PERIODS_SHOWN = 6;
/** Usual pace needs at least this many completed periods to mean anything. */
export const MIN_PERIODS_FOR_PACE = 3;

export interface PeriodInput {
  readonly transactions: readonly Transaction[];
  readonly accounts: readonly Account[];
  readonly rates: readonly FxRate[];
  /** The income series that sets the horizon. Null when no regular income is known. */
  readonly incomeSeriesId: string | null;
  readonly today: IsoDate;
  readonly currency?: string;
}

export interface KeptPeriod {
  /** The day the pay arrived. */
  readonly start: IsoDate;
  /** The day the next pay arrived. Not part of this period. */
  readonly end: IsoDate;
  readonly moneyIn: number;
  readonly moneyOut: number;
  /** Money in minus money out. Negative when more went out than came in. */
  readonly kept: number;
}

interface Flow {
  readonly date: IsoDate;
  /** In the transaction's own currency. Converted only when a reported period needs it. */
  readonly amount: number;
  readonly currency: string;
  readonly dayToDay: boolean;
}

interface Prepared {
  /** Dates of each pay deposit, oldest first, without repeats. */
  readonly payDates: IsoDate[];
  /** Transactions on spending accounts, less transfers between two spending accounts. */
  readonly flows: Flow[];
  /**
   * The days, first and last included, for which every spending account has history.
   * Null when a spending account has no transactions at all, or when there is no
   * spending account.
   */
  readonly covered: { readonly from: IsoDate; readonly through: IsoDate } | null;
  /**
   * A flow's amount in the display currency. A flow older than the first stored rate is
   * converted at that first rate, so that old history cannot stop a period being
   * reported. Throws MissingRateError only for a currency with no stored rate at all.
   */
  readonly inDisplay: (flow: Flow) => number;
}

/**
 * The days every spending account's history covers (spec 14.4). An account's history
 * runs from its first transaction to its last transaction or to the date of its
 * balance, whichever is later: a balance dated after the last transaction says the
 * account was looked at then and had nothing new. An account with no transactions
 * covers nothing.
 */
function coverage(
  accounts: readonly Account[],
  own: readonly Transaction[],
  today: IsoDate,
): Prepared["covered"] {
  const spans = new Map<string, { first: IsoDate; last: IsoDate }>();
  for (const t of own) {
    if (t.date > today) continue;
    const span = spans.get(t.accountId);
    if (span === undefined) spans.set(t.accountId, { first: t.date, last: t.date });
    else {
      if (t.date < span.first) span.first = t.date;
      if (t.date > span.last) span.last = t.date;
    }
  }
  let from: IsoDate | null = null;
  let through: IsoDate | null = null;
  for (const account of accounts) {
    if (!account.isSpending) continue;
    const span = spans.get(account.id);
    if (span === undefined) return null;
    const last =
      account.balanceAsOf !== null && account.balanceAsOf > span.last
        ? account.balanceAsOf
        : span.last;
    if (from === null || span.first > from) from = span.first;
    if (through === null || last < through) through = last;
  }
  return from === null || through === null ? null : { from, through };
}

function prepare(input: PeriodInput): Prepared {
  const currency = input.currency ?? "CAD";
  const spending = new Set(input.accounts.filter((a) => a.isSpending).map((a) => a.id));
  const own = input.transactions.filter((t) => spending.has(t.accountId));

  // A transfer with both halves on spending accounts (a card payment) is neither money
  // in nor money out.
  const halves = new Map<string, number>();
  for (const t of own) {
    if (t.transferPairId) halves.set(t.transferPairId, (halves.get(t.transferPairId) ?? 0) + 1);
  }
  const internal = (t: Transaction) =>
    t.transferPairId !== null && halves.get(t.transferPairId) === 2;

  return {
    payDates:
      input.incomeSeriesId === null
        ? []
        : [
            ...new Set(
              own
                .filter((t) => t.seriesId === input.incomeSeriesId && t.date <= input.today)
                .map((t) => t.date),
            ),
          ].sort(),
    flows: own
      .filter((t) => !internal(t) && t.date <= input.today)
      .map((t) => ({
        date: t.date,
        amount: t.amount,
        currency: t.currency,
        dayToDay: t.amount < 0 && t.transferPairId === null && t.seriesId === null,
      })),
    covered: coverage(input.accounts, own, input.today),
    inDisplay: (flow) =>
      convertHistorical(money(flow.amount, flow.currency), currency, flow.date, input.rates).amount,
  };
}

/**
 * Completed pay periods, oldest first, that every spending account's history covers
 * from the first day to the last.
 */
function completedPeriods(prepared: Prepared): { start: IsoDate; end: IsoDate }[] {
  const { payDates, covered } = prepared;
  const periods: { start: IsoDate; end: IsoDate }[] = [];
  if (covered === null) return periods;
  for (let i = 0; i + 1 < payDates.length; i++) {
    const start = payDates[i] as IsoDate;
    const end = payDates[i + 1] as IsoDate;
    if (start < covered.from || addDays(end, -1) > covered.through) continue;
    periods.push({ start, end });
  }
  return periods.slice(-PERIODS_SHOWN);
}

/**
 * What each completed pay period ended up with: everything that came into the spending
 * accounts minus everything that went out, regular savings included. Oldest first, at
 * most six. Empty when there is no regular income or not enough history.
 */
export function keptByPeriod(input: PeriodInput): KeptPeriod[] {
  const prepared = prepare(input);
  return completedPeriods(prepared).map(({ start, end }) => {
    let moneyIn = 0;
    let moneyOut = 0;
    for (const flow of prepared.flows) {
      if (flow.date < start || flow.date >= end) continue;
      const amount = prepared.inDisplay(flow);
      if (amount > 0) moneyIn += amount;
      else moneyOut -= amount;
    }
    return { start, end, moneyIn, moneyOut, kept: moneyIn - moneyOut };
  });
}

export interface UsualPace {
  /** The day the current pay period began. */
  readonly periodStart: IsoDate;
  /** Day-to-day spending so far this period. */
  readonly current: number;
  /** Median day-to-day spending by the same day of recent completed periods. */
  readonly usual: number;
  readonly periodsCompared: number;
}

/**
 * How this pay period's day-to-day spending compares with the same point in recent ones.
 * Day-to-day spending is money out that is neither a transfer nor a recurring charge.
 * Null when there are fewer than three completed periods to compare with.
 */
export function usualPace(input: PeriodInput): UsualPace | null {
  const prepared = prepare(input);
  const periodStart = prepared.payDates.at(-1);
  if (periodStart === undefined) return null;
  const periods = completedPeriods(prepared);
  if (periods.length < MIN_PERIODS_FOR_PACE) return null;

  const offset = daysBetween(periodStart, input.today);
  const spentBetween = (from: IsoDate, through: IsoDate) =>
    prepared.flows.reduce(
      (total, flow) =>
        flow.dayToDay && flow.date >= from && flow.date <= through
          ? total - prepared.inDisplay(flow)
          : total,
      0,
    );

  const past = periods
    .map(({ start, end }) => {
      const sameDay = addDays(start, offset);
      const lastDay = addDays(end, -1);
      return spentBetween(start, sameDay < lastDay ? sameDay : lastDay);
    })
    .sort((a, b) => a - b);
  const middle = Math.floor(past.length / 2);
  const usual =
    past.length % 2 === 1
      ? (past[middle] as number)
      : Math.round(((past[middle - 1] as number) + (past[middle] as number)) / 2);

  return {
    periodStart,
    current: spentBetween(periodStart, input.today),
    usual,
    periodsCompared: past.length,
  };
}
