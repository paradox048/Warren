import {
  addDays,
  addInterval,
  daysBetween,
  startOfNextMonth,
  type Interval,
  type IsoDate,
} from "./dates";
import { convertOn, type FxRate } from "./fx";
import { displayMerchant } from "./merchants/normalise";
import {
  isCounted,
  needsReview,
  type Account,
  type RecurringSeries,
  type SeriesKind,
  type Transaction,
} from "./model";
import { money } from "./money";
import { SAME_AMOUNT_TOLERANCE } from "./recurring/detect";
import { TOLERANCE_DAYS } from "./recurring/interval";
import { monthlyAmount, type AlertDraft } from "./recurring/reconcile";

/** How many days ahead the look-ahead shows. */
export const LOOK_AHEAD_DAYS = 30;

/**
 * Less history than this cannot have found a monthly bill: one is found from its second
 * charge, and only two months always hold two.
 */
export const MIN_HISTORY_DAYS = 60;

/**
 * How often a deposit must come to be the pay that sets the horizon (spec 13.8). A
 * deposit that comes every three months or once a year never is, however large.
 */
export const REGULAR_PAY_INTERVALS: readonly Interval[] = ["weekly", "biweekly", "monthly"];

export type HorizonReason =
  /** The horizon is the next expected payday. */
  | "payday"
  /** Pay was due today or earlier and has not posted yet, so the horizon is tomorrow. */
  | "payday_due"
  /** No regular income is known, so the horizon is the first day of next month. */
  | "month_end";

export interface ProjectedItem {
  /** Null for a what-if purchase, which belongs to no series. */
  readonly seriesId: string | null;
  readonly label: string;
  readonly kind: SeriesKind | "hypothetical";
  /** Date the item is expected, or today when it is overdue. */
  readonly date: IsoDate;
  /** In the display currency. Negative for a charge, positive for income. */
  readonly amount: number;
  /**
   * Expected before today and still not seen, but not missed: within its tolerance, or a
   * charge expected after the date of the balance it would come out of.
   */
  readonly overdue: boolean;
  /** Projected spendable balance once this item has happened. */
  readonly balanceAfter: number;
}

export interface CashFlowProjection {
  readonly currency: string;
  readonly today: IsoDate;
  /** Chequing balances minus credit card balances owed, across spending accounts. */
  readonly spendableNow: number;
  /** Commitments before this date count against "left to spend". The date itself does not. */
  readonly horizon: IsoDate;
  readonly horizonReason: HorizonReason;
  readonly incomeSeriesId: string | null;
  /**
   * The day the main pay was expected, when it was due today or earlier and has not
   * posted. The horizon moves to tomorrow every day the pay is late; this date does not,
   * so it names the pay period that is still running.
   */
  readonly payDueOn: IsoDate | null;
  /** Charges, bills and savings expected before the horizon. */
  readonly committed: readonly ProjectedItem[];
  readonly committedTotal: number;
  /**
   * Deposits from counted income other than the main pay, expected after today and
   * before the horizon (spec 14.3). The main pay is never here: it is the horizon. A
   * deposit due today or overdue is not here either, because it has not arrived.
   */
  readonly expectedIncome: readonly ProjectedItem[];
  readonly expectedIncomeTotal: number;
  /** Spendable now, minus committed, plus expected income. */
  readonly leftToSpend: number;
  /** Money the user has told Warren not to count (spec 14.5). */
  readonly setAside: number;
  /**
   * What the interface shows: left to spend minus what is set aside. It is the balance
   * the shortfall test ends on, so "covered" is never said above a negative spare.
   */
  readonly spare: number;
  /** Everything expected in the next thirty days, in order, with a running balance. */
  readonly lookAhead: readonly ProjectedItem[];
  /**
   * The lowest point of the look-ahead line and its date. The line draws every expected
   * deposit, including one that is due and has not arrived, so this is what the chart
   * marks and not what any sentence should claim. Sentences use `outlookFor`.
   */
  readonly lowestBalance: number;
  readonly lowestBalanceDate: IsoDate;
  /**
   * The lowest balance before the horizon, after set-asides. A deposit that is due today
   * or overdue has not posted, so it is not credited here until it does. One expected
   * on a later day is credited from that day.
   */
  readonly lowestBeforeHorizon: number;
  /** The day the balance in the shortfall test is at that lowest; today when it never dips. */
  readonly lowestBeforeHorizonDate: IsoDate;
  /**
   * The lowest point of the next thirty days by the shortfall test's rule: the look-ahead
   * line without the deposits in `unpostedIncome`. Before the horizon it is the same
   * balance as the shortfall test.
   */
  readonly lowestCounted: number;
  readonly lowestCountedDate: IsoDate;
  /**
   * Deposits that are due today or overdue and have not arrived. The look-ahead line
   * draws them at today; the shortfall test and spare do not count them.
   */
  readonly unpostedIncome: readonly ProjectedItem[];
  readonly unpostedIncomeTotal: number;
  /** That balance goes below zero before the horizon. */
  readonly shortfall: boolean;
  /** There is a shortfall, and there would be none if the set-aside money were used. */
  readonly shortfallOnlyFromSetAside: boolean;
  readonly spendingAccountCount: number;
  /**
   * Days from the first day of history Warren holds on any spending account to today.
   * Zero when it holds none.
   */
  readonly historyDays: number;
  /** Number of recurring charges the figure is based on. */
  readonly chargesCounted: number;
  /** Number of possible recurring charges left out because the user has not confirmed them. */
  readonly awaitingReview: number;
}

export interface CashFlowInput {
  readonly accounts: readonly Account[];
  readonly series: readonly RecurringSeries[];
  readonly rates: readonly FxRate[];
  readonly today: IsoDate;
  /** Display currency. Defaults to CAD. */
  readonly currency?: string;
  /** Total of open set-asides, in the display currency. */
  readonly setAside?: number;
  /** One extra outflow to try out (spec 14.6). Nothing about it is stored. */
  readonly hypothetical?: Hypothetical;
  /**
   * Posted transactions, used only to see that an expected deposit has already arrived
   * ahead of its date (spec 14.12). Without them every expected deposit is still expected.
   */
  readonly transactions?: readonly PostedTransaction[];
  /**
   * The first day of history Warren holds for each account, by account id. An account
   * that is not here has none, and so does every account when this is left out.
   */
  readonly historyFrom?: ReadonlyMap<string, IsoDate>;
}

export type PostedTransaction = Pick<
  Transaction,
  "accountId" | "date" | "amount" | "currency" | "merchant" | "seriesId" | "transferPairId"
>;

export interface Hypothetical {
  readonly date: IsoDate;
  /** A positive amount in the display currency. */
  readonly amount: number;
  readonly label?: string;
}

interface Occurrence {
  /** Where the occurrence is placed: its expected date, or today when it is overdue. */
  readonly date: IsoDate;
  readonly overdue: boolean;
  /** The date the schedule gives: the last one seen plus whole intervals. */
  readonly expected: IsoDate;
}

/**
 * Expected dates of a series from today up to, but not including, `end` (spec 13.8).
 *
 * Dates are the last charge plus whole intervals. One that passed more than the
 * tolerance before `missedBy` without a charge was missed and is skipped. Any other
 * that has passed is overdue: still expected, and placed at today.
 *
 * `missedBy` is today unless a charge would come out of a balance dated earlier: then
 * it is that date, so a charge expected after it is overdue however long ago that was.
 */
export function upcomingOccurrences(
  series: Pick<RecurringSeries, "lastDate" | "interval">,
  today: IsoDate,
  end: IsoDate,
  missedBy: IsoDate = today,
): Occurrence[] {
  const tolerance = TOLERANCE_DAYS[series.interval];
  const judgedOn = missedBy < today ? missedBy : today;
  const out: Occurrence[] = [];
  for (let k = 1; k < 1000; k++) {
    const expected = addInterval(series.lastDate, series.interval, k);
    if (daysBetween(expected, judgedOn) > tolerance) continue; // missed
    const overdue = expected < today;
    const date = overdue ? today : expected;
    if (date >= end) break;
    out.push({ date, overdue, expected });
  }
  return out;
}

/**
 * True when a deposit a series still expects on `expected` is already in the account
 * (spec 14.12). A deposit that posts earlier than the tolerance is not joined to its
 * series, so the series goes on expecting it while the money is already in the balance.
 *
 * It has arrived when the series' account holds an inflow from the same merchant, of
 * about the same amount, dated after the last deposit the series knows and nearer to
 * this expected date than to the one before it.
 */
export function hasArrived(
  series: Pick<
    RecurringSeries,
    "id" | "accountId" | "merchant" | "amount" | "currency" | "lastDate" | "interval"
  >,
  expected: IsoDate,
  today: IsoDate,
  transactions: readonly PostedTransaction[],
): boolean {
  const previous = addInterval(expected, series.interval, -1);
  const gap = daysBetween(previous, expected);
  return transactions.some(
    (t) =>
      t.accountId === series.accountId &&
      t.amount > 0 &&
      t.transferPairId === null &&
      (t.seriesId === null || t.seriesId === series.id) &&
      t.merchant === series.merchant &&
      t.currency === series.currency &&
      t.date > series.lastDate &&
      t.date <= today &&
      Math.abs(daysBetween(t.date, expected)) * 2 < gap &&
      Math.abs(t.amount - series.amount) <= series.amount * SAME_AMOUNT_TOLERANCE,
  );
}

/**
 * Works out what is left to spend before the next payday, and what the next thirty days
 * look like (spec 5.5 and 13.8).
 *
 * Pure arithmetic on the user's own data. It reads no clock and makes no recommendation.
 */
export function projectCashFlow(input: CashFlowInput): CashFlowProjection {
  const currency = input.currency ?? "CAD";
  const { today } = input;
  const toDisplay = (amount: number, from: string) =>
    convertOn(money(amount, from), currency, today, input.rates).amount;

  const spending = new Map(input.accounts.filter((a) => a.isSpending).map((a) => [a.id, a]));
  const spendableNow = [...spending.values()].reduce(
    (total, a) => total + toDisplay(a.balance, a.currency),
    0,
  );
  const firstHeld = [...spending.keys()]
    .flatMap((id) => input.historyFrom?.get(id) ?? [])
    .sort()[0];
  const historyDays = firstHeld === undefined ? 0 : Math.max(0, daysBetween(firstHeld, today));

  const onSpending = input.series.filter((s) => spending.has(s.accountId));
  const counted = onSpending.filter(isCounted);
  const income = counted.filter(
    (s) => s.kind === "income" && spending.get(s.accountId)?.type !== "credit",
  );
  const outgoing = counted.filter((s) => s.kind !== "income");

  // A stale balance never makes the answer rosier (spec 13.8). A charge expected after
  // the day its account's balance is from is not in that balance, so it is owed until
  // Warren sees it. A deposit Warren has not seen is never counted, so for income
  // "missed" is still judged against today: judged against the balance's date, every
  // pay since then would read as late and pull the horizon in to tomorrow.
  // A deposit that has already posted ahead of its date is not expected again.
  const posted = input.transactions ?? [];
  const stillExpected = (s: RecurringSeries, end: IsoDate) => {
    const balanceDate = spending.get(s.accountId)?.balanceAsOf ?? today;
    const all = upcomingOccurrences(s, today, end, s.kind === "income" ? today : balanceDate);
    if (s.kind !== "income" || posted.length === 0) return all;
    return all.filter((occurrence) => !hasArrived(s, occurrence.expected, today, posted));
  };

  // Horizon: the next payday of the regular pay. That is the income that brings in the
  // most over a month among those paid monthly or more often, so a larger deposit that
  // comes once a quarter or once a year never pushes the horizon months out. With no
  // such income the horizon is the end of the month, as it is with no income at all.
  const lookAheadEnd = addDays(today, LOOK_AHEAD_DAYS);
  let horizon = startOfNextMonth(today);
  let horizonReason: HorizonReason = "month_end";
  let incomeSeriesId: string | null = null;
  let payDueOn: IsoDate | null = null;
  const perMonth = (s: RecurringSeries) => toDisplay(monthlyAmount(s), s.currency);
  const mainIncome = income
    .filter((s) => REGULAR_PAY_INTERVALS.includes(s.interval))
    .sort((a, b) => perMonth(b) - perMonth(a) || a.id.localeCompare(b.id))[0];
  if (mainIncome) {
    const next = stillExpected(mainIncome, addDays(today, 100))[0];
    if (next) {
      incomeSeriesId = mainIncome.id;
      if (next.date > today) {
        horizon = next.date;
        horizonReason = "payday";
      } else {
        horizon = addDays(today, 1);
        horizonReason = "payday_due";
        payDueOn = next.expected;
      }
    }
  }

  // Everything expected up to whichever is later: the horizon or the look-ahead window.
  const end = horizon > lookAheadEnd ? horizon : lookAheadEnd;
  interface Pending extends Omit<ProjectedItem, "balanceAfter"> {
    readonly order: number;
  }
  const pending: Pending[] = [];
  const whatIf = input.hypothetical;
  if (whatIf) {
    if (whatIf.date < today) throw new RangeError("A what-if cannot be dated before today");
    if (!(whatIf.amount > 0)) throw new RangeError("A what-if amount must be positive");
    if (whatIf.date < end) {
      pending.push({
        seriesId: null,
        label: whatIf.label ?? "Your purchase",
        kind: "hypothetical",
        date: whatIf.date,
        amount: -Math.round(whatIf.amount),
        overdue: false,
        // After the day's pay and its regular charges.
        order: 2,
      });
    }
  }
  for (const s of [...income, ...outgoing]) {
    const isIncome = s.kind === "income";
    for (const occurrence of stillExpected(s, end)) {
      pending.push({
        seriesId: s.id,
        label: s.displayName ?? displayMerchant(s.merchant),
        kind: s.kind,
        date: occurrence.date,
        amount: (isIncome ? 1 : -1) * toDisplay(s.amount, s.currency),
        overdue: occurrence.overdue,
        // On the same day, pay arrives before charges are taken.
        order: isIncome ? 0 : 1,
      });
    }
  }
  pending.sort(
    (a, b) =>
      a.date.localeCompare(b.date) ||
      a.order - b.order ||
      a.amount - b.amount ||
      (a.seriesId ?? "").localeCompare(b.seriesId ?? ""),
  );

  const setAside = Math.max(0, Math.round(input.setAside ?? 0));
  let balance = spendableNow - setAside;
  let lowestBalance = balance;
  let lowestBalanceDate = today;
  let lowestBeforeHorizon = balance;
  let lowestBeforeHorizonDate = today;
  let lowestCounted = balance;
  let lowestCountedDate = today;
  // The shortfall test, unlike the look-ahead line, never counts a deposit placed at
  // today: it is due or overdue and has not posted, so charges are measured against the
  // money actually held until it shows up in the account. A deposit expected on a later
  // day counts from that day. Spare follows the same rule, so without a what-if purchase
  // the balance this test ends on is spare.
  let tested = balance;
  // The look-ahead line by the same rule: every item except a deposit that has not posted.
  let countedBalance = balance;
  const timeline: ProjectedItem[] = pending.map((entry) => {
    const { seriesId, label, kind, date, amount, overdue } = entry;
    const item = { seriesId, label, kind, date, amount, overdue };
    balance += item.amount;
    if (item.date < lookAheadEnd && balance < lowestBalance) {
      lowestBalance = balance;
      lowestBalanceDate = item.date;
    }
    const unposted = item.kind === "income" && item.date === today;
    if (item.date < horizon && !unposted) {
      tested += item.amount;
      if (tested < lowestBeforeHorizon) {
        lowestBeforeHorizon = tested;
        lowestBeforeHorizonDate = item.date;
      }
    }
    if (!unposted) {
      countedBalance += item.amount;
      if (item.date < lookAheadEnd && countedBalance < lowestCounted) {
        lowestCounted = countedBalance;
        lowestCountedDate = item.date;
      }
    }
    return { ...item, balanceAfter: balance };
  });

  const committed = timeline.filter(
    (item) => item.kind !== "income" && item.kind !== "hypothetical" && item.date < horizon,
  );
  const committedTotal = committed.reduce((total, item) => total - item.amount, 0);
  const expectedIncome = timeline.filter(
    (item) =>
      item.kind === "income" &&
      item.seriesId !== mainIncome?.id &&
      item.date > today &&
      item.date < horizon,
  );
  const expectedIncomeTotal = expectedIncome.reduce((total, item) => total + item.amount, 0);
  const leftToSpend = spendableNow - committedTotal + expectedIncomeTotal;
  const unpostedIncome = timeline.filter((item) => item.kind === "income" && item.date === today);

  return {
    currency,
    today,
    spendableNow,
    horizon,
    horizonReason,
    incomeSeriesId,
    payDueOn,
    committed,
    committedTotal,
    expectedIncome,
    expectedIncomeTotal,
    leftToSpend,
    setAside,
    spare: leftToSpend - setAside,
    lookAhead: timeline.filter((item) => item.date < lookAheadEnd),
    lowestBalance,
    lowestBalanceDate,
    lowestBeforeHorizon,
    lowestBeforeHorizonDate,
    lowestCounted,
    lowestCountedDate,
    unpostedIncome,
    unpostedIncomeTotal: unpostedIncome.reduce((total, item) => total + item.amount, 0),
    shortfall: lowestBeforeHorizon < 0,
    shortfallOnlyFromSetAside: lowestBeforeHorizon < 0 && lowestBeforeHorizon + setAside >= 0,
    spendingAccountCount: spending.size,
    historyDays,
    chargesCounted: outgoing.length,
    awaitingReview: onSpending.filter(needsReview).length,
  };
}

/** Every open shortfall alert has a key starting with this, so it can be resolved later. */
export const SHORTFALL_KEY_PREFIX = "shortfall|";

/**
 * The alert to raise for a projection, if any. One alert per pay period: the key is the
 * horizon, so the same shortfall is not announced again on every sync. While the pay is
 * late the horizon is tomorrow, a new date each day, so the key is the day the pay was
 * due instead: the same date the horizon held before payday. When this returns null, any
 * open shortfall alert should be marked resolved.
 */
export function shortfallAlert(projection: CashFlowProjection): AlertDraft | null {
  if (!projection.shortfall) return null;
  return {
    type: "shortfall",
    seriesRef: null,
    dedupeKey: `${SHORTFALL_KEY_PREFIX}${projection.payDueOn ?? projection.horizon}`,
    message:
      projection.horizonReason === "month_end"
        ? "Your known charges before the end of the month come to more than you have available."
        : "Your known charges before your next payday come to more than you have available.",
  };
}

export type HeadlineState =
  | "no_accounts"
  /** Too little history to have found a bill, and no recurring outflow counted. */
  | "needs_history"
  | "short"
  | "short_unless_set_aside"
  | "covered_pay_due"
  | "covered_until_payday"
  | "covered_until_month_end";

export interface Headline {
  readonly state: HeadlineState;
  /** The horizon the statement runs to. */
  readonly until: IsoDate;
  /** How far below zero the balance goes before the horizon; zero when covered. */
  readonly shortBy: number;
}

/**
 * Which headline Home shows (spec 14.3). Worked out here so that every client words
 * the same situation the same way.
 *
 * A shortfall is said even with no history: it is true whatever else is missing. Being
 * covered is not said while Warren holds too little history to have found a bill and
 * counts none, found or confirmed.
 */
export function headlineFor(projection: CashFlowProjection): Headline {
  const until = projection.horizon;
  if (projection.spendingAccountCount === 0) return { state: "no_accounts", until, shortBy: 0 };
  if (projection.shortfall) {
    return {
      state: projection.shortfallOnlyFromSetAside ? "short_unless_set_aside" : "short",
      until,
      shortBy: -projection.lowestBeforeHorizon,
    };
  }
  if (projection.chargesCounted === 0 && projection.historyDays < MIN_HISTORY_DAYS) {
    return { state: "needs_history", until, shortBy: 0 };
  }
  const state =
    projection.horizonReason === "payday"
      ? "covered_until_payday"
      : projection.horizonReason === "payday_due"
        ? "covered_pay_due"
        : "covered_until_month_end";
  return { state, until, shortBy: 0 };
}

export type OutlookState =
  /** Below zero before the horizon: the headline's shortfall, with the same amount. */
  | "short"
  /** Covered until the horizon, and below zero later in the thirty days. */
  | "short_later"
  /** Never below zero in the thirty days. */
  | "above_zero";

export interface Outlook {
  readonly state: OutlookState;
  /**
   * How far below zero the balance goes when `state` is "short" or "short_later";
   * otherwise the lowest balance of the thirty days. Never negative.
   */
  readonly amount: number;
  /** The day of that amount. */
  readonly date: IsoDate;
  /**
   * Deposits the 30-day line draws although they are due and have not arrived. The
   * amount above does not count them. Zero when there are none.
   */
  readonly unpostedTotal: number;
  readonly unpostedCount: number;
  /** The name of the deposit when there is exactly one, otherwise null. */
  readonly unpostedLabel: string | null;
}

/**
 * What the 30-day card says under the headline, with or without a what-if purchase
 * (spec 14.6, 14.9). It comes from the same test as the headline: before the horizon it
 * is the headline's own shortfall and amount, and nowhere does it count a deposit that
 * is due and has not arrived. Worked out here so that no client does the arithmetic.
 */
export function outlookFor(projection: CashFlowProjection): Outlook {
  const unposted = {
    unpostedTotal: projection.unpostedIncomeTotal,
    unpostedCount: projection.unpostedIncome.length,
    unpostedLabel:
      projection.unpostedIncome.length === 1 ? (projection.unpostedIncome[0]?.label ?? null) : null,
  };
  if (projection.shortfall) {
    return {
      state: "short",
      amount: -projection.lowestBeforeHorizon,
      date: projection.lowestBeforeHorizonDate,
      ...unposted,
    };
  }
  if (projection.lowestCounted < 0) {
    return {
      state: "short_later",
      amount: -projection.lowestCounted,
      date: projection.lowestCountedDate,
      ...unposted,
    };
  }
  return {
    state: "above_zero",
    amount: projection.lowestCounted,
    date: projection.lowestCountedDate,
    ...unposted,
  };
}
