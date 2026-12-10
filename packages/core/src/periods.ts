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

/**
 * An account with the stretch of days its transactions are known to be held for in full.
 * `historyFrom` and `historyThrough` are the first and last day of that stretch. Like
 * `historyThrough`, `historyFrom` is kept on the server and is not part of API responses.
 */
export type AccountWithHistory = Account & {
  /** Null or absent when no sync or statement import has recorded a stretch. */
  readonly historyFrom?: IsoDate | null;
};

export interface PeriodInput {
  readonly transactions: readonly Transaction[];
  readonly accounts: readonly AccountWithHistory[];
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
 * The days every spending account's history covers (spec 14.4).
 *
 * Where a stretch has been recorded for the account (`historyFrom` is set), that stretch
 * is the account's history and nothing else is: it is the newest unbroken run of days
 * that syncs and imported statements have each covered in full. Transactions held from
 * before it do not stretch it, because the days between were never imported, and a
 * period that falls in such a hole would be reported with that account's spending
 * missing. Quiet days inside the stretch count: the bank's list covered them and there
 * was nothing on them.
 *
 * Where none has been recorded, the history runs from the first transaction to the
 * last, and on to `historyThrough` when that is later.
 *
 * Where the history came from makes no difference. The date of the balance plays no
 * part: a balance can be typed in by hand, on a connected account too, and says nothing
 * about which transactions Warren holds. A date after today is read as today. An
 * account with no transactions covers nothing.
 */
function coverage(
  accounts: readonly AccountWithHistory[],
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
    const known = account.historyThrough ?? null;
    const complete = known !== null && known > today ? today : known;
    const recorded = account.historyFrom ?? null;
    // A recorded stretch stands on its own: an account can be known complete and empty.
    // Without one, an account with no transactions proves nothing about any day.
    if (span === undefined && (recorded === null || complete === null)) return null;
    const first = recorded !== null && complete !== null ? recorded : (span?.first ?? today);
    const last =
      complete !== null && (recorded !== null || span === undefined || complete > span.last)
        ? complete
        : (span?.last ?? today);
    if (from === null || first > from) from = first;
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
 * most six. Empty when there is no regular income or not enough history. The newest one
 * returned is not always the period that has just ended: when an account's history stops
 * early, later periods are left out. Callers must name a period by its dates unless its
 * `end` is the date of the latest pay.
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
 * Null when there are fewer than three completed periods to compare with, or when the
 * most recent completed period is not one of them because an account's history stops
 * short of it.
 */
export function usualPace(input: PeriodInput): UsualPace | null {
  const prepared = prepare(input);
  const periodStart = prepared.payDates.at(-1);
  if (periodStart === undefined) return null;
  const periods = completedPeriods(prepared);
  if (periods.length < MIN_PERIODS_FOR_PACE) return null;
  // When the period that has just ended is not covered, this one is not either: some
  // account's spending is missing from it, and old periods are no fair comparison.
  if (periods.at(-1)?.end !== periodStart) return null;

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
