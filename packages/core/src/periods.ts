/**
 * Pay periods: what was kept in each one, and how this one compares with the user's
 * usual pace (spec 14.4 and 14.7). Pure functions over data Warren already holds.
 */
import { addDays, daysBetween, type IsoDate } from "./dates";
import { convertOn, type FxRate } from "./fx";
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

interface Prepared {
  readonly currency: string;
  /** Dates of each pay deposit, oldest first, without repeats. */
  readonly payDates: IsoDate[];
  /** Transactions on spending accounts, less transfers between two spending accounts. */
  readonly flows: { date: IsoDate; amount: number; dayToDay: boolean }[];
  /** The first day from which every spending account with any history has transactions. */
  readonly coveredFrom: IsoDate | null;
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

  const firstSeen = new Map<string, IsoDate>();
  for (const t of own) {
    const known = firstSeen.get(t.accountId);
    if (known === undefined || t.date < known) firstSeen.set(t.accountId, t.date);
  }
  const starts = [...firstSeen.values()].sort();

  return {
    currency,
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
        amount: convertOn(money(t.amount, t.currency), currency, t.date, input.rates).amount,
        dayToDay: t.amount < 0 && t.transferPairId === null && t.seriesId === null,
      })),
    coveredFrom: starts.at(-1) ?? null,
  };
}

/** Completed pay periods, oldest first, that the transaction history fully covers. */
function completedPeriods(prepared: Prepared): { start: IsoDate; end: IsoDate }[] {
  const { payDates, coveredFrom } = prepared;
  const periods: { start: IsoDate; end: IsoDate }[] = [];
  for (let i = 0; i + 1 < payDates.length; i++) {
    const start = payDates[i] as IsoDate;
    if (coveredFrom === null || start < coveredFrom) continue;
    periods.push({ start, end: payDates[i + 1] as IsoDate });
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
      if (flow.amount > 0) moneyIn += flow.amount;
      else moneyOut -= flow.amount;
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
        flow.dayToDay && flow.date >= from && flow.date <= through ? total - flow.amount : total,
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
