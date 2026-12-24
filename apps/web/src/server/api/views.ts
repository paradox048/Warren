import {
  convertOn,
  displayMerchant,
  headlineFor,
  isCounted,
  keptByPeriod,
  MissingRateError,
  money,
  monthlyAmount,
  needsReview,
  outlookFor,
  projectCashFlow,
  stepsReachedOnHome,
  usualPace,
  yearlyAmount,
  type CashFlowProjection,
  type CashFlowResponse,
  type Hypothetical,
  type Account,
  type IsoDate,
  type KeptResponse,
  type ProjectionView,
  type RecurringSeries,
  type SeriesView,
  type Transaction,
} from "@warren/core";
import {
  listAccounts,
  listAllTransactions,
  listHistoryStarts,
  listOpenSetAsides,
  listRates,
  listSeries,
  type Executor,
} from "@warren/db";
import { countFunnelSteps } from "../funnel";

export const DISPLAY_CURRENCY = "CAD";

export function seriesView(series: RecurringSeries): SeriesView {
  return {
    ...series,
    label: series.displayName ?? displayMerchant(series.merchant),
    monthlyAmount: monthlyAmount(series),
    yearlyAmount: yearlyAmount(series),
    counted: isCounted(series),
    needsReview: needsReview(series),
  };
}

export function projectionView(projection: CashFlowProjection): ProjectionView {
  return {
    currency: projection.currency,
    today: projection.today,
    spendableNow: projection.spendableNow,
    horizon: projection.horizon,
    horizonReason: projection.horizonReason,
    committed: [...projection.committed],
    committedTotal: projection.committedTotal,
    expectedIncome: [...projection.expectedIncome],
    expectedIncomeTotal: projection.expectedIncomeTotal,
    setAside: projection.setAside,
    spare: projection.spare,
    lookAhead: [...projection.lookAhead],
    lowestBalance: projection.lowestBalance,
    lowestBalanceDate: projection.lowestBalanceDate,
    outlook: outlookFor(projection),
    shortfall: projection.shortfall,
    chargesCounted: projection.chargesCounted,
    awaitingReview: projection.awaitingReview,
    headline: headlineFor(projection),
  };
}

/**
 * Loads what a projection needs and runs it, optionally with a what-if purchase. The
 * transactions are part of it: they show when an expected deposit has already arrived.
 */
export async function loadProjection(
  db: Executor,
  userId: string,
  today: IsoDate,
  hypothetical?: Hypothetical,
) {
  const [accounts, series, rates, setAsides, transactions, historyFrom] = await Promise.all([
    listAccounts(db, userId),
    listSeries(db, userId),
    listRates(db),
    listOpenSetAsides(db, userId),
    listAllTransactions(db, userId),
    // How far back Warren has looked is its history ranges, not its oldest transaction.
    // Statement imports and syncs both record them, and an account the bank reports
    // empty for months has months of history and no transactions.
    listHistoryStarts(db, userId),
  ]);
  const projection = projectCashFlow({
    accounts,
    series,
    rates,
    today,
    currency: DISPLAY_CURRENCY,
    setAside: setAsides.reduce((sum, s) => sum + s.amount, 0),
    transactions,
    historyFrom,
    ...(hypothetical ? { hypothetical } : {}),
  });
  return { accounts, series, rates, transactions, projection };
}

/**
 * Kept and usual pace are extras beside the headline. A transaction in a currency Warren
 * holds no rate for leaves them out; it must not take the rest of the answer with it.
 */
function unlessRateMissing<T>(work: () => T, otherwise: T): T {
  try {
    return work();
  } catch (error) {
    if (error instanceof MissingRateError) return otherwise;
    throw error;
  }
}

/**
 * Home: the headline, the sum behind it, the spending accounts and the usual pace. Also
 * counts how far the user has got, from what Home is about to tell them.
 */
export async function cashFlowResponse(
  db: Executor,
  userId: string,
  today: IsoDate,
): Promise<CashFlowResponse> {
  const { accounts, rates, transactions, projection } = await loadProjection(db, userId, today);
  const view = projectionView(projection);
  // One insert that does nothing once the steps are held, and never fails the answer.
  await countFunnelSteps(
    db,
    userId,
    stepsReachedOnHome(view.headline.state, projection.historyDays),
  );
  const pace = unlessRateMissing(
    () =>
      usualPace({
        transactions,
        accounts,
        rates,
        incomeSeriesId: projection.incomeSeriesId,
        today,
        currency: DISPLAY_CURRENCY,
      }),
    null,
  );
  return {
    projection: view,
    accounts: accounts
      .filter((a) => a.isSpending)
      .map((a) => ({
        id: a.id,
        name: a.name,
        type: a.type,
        balance: convertOn(money(a.balance, a.currency), DISPLAY_CURRENCY, today, rates).amount,
        balanceAsOf: a.balanceAsOf,
      })),
    pace,
  };
}

/**
 * What counted subscriptions and bills take in a month and in a year, in the display
 * currency. It goes by what a charge is (`kind`), not by where it was found: regular
 * saving and income are never part of it, and a loan payment found as a transfer out is.
 */
export function regularTotals(
  series: readonly RecurringSeries[],
  inDisplay: (amount: number, currency: string) => number,
): { monthly: number; yearly: number } {
  const takes = series.filter(
    (s) => isCounted(s) && (s.kind === "subscription" || s.kind === "bill"),
  );
  return {
    monthly: takes.reduce((sum, s) => sum + inDisplay(monthlyAmount(s), s.currency), 0),
    yearly: takes.reduce((sum, s) => sum + inDisplay(yearlyAmount(s), s.currency), 0),
  };
}

/**
 * True when the newest period listed ended with the latest pay, so it is the pay period
 * that has just finished (spec 14.4). A period ends the day the next pay arrives. When an
 * account's history stops early, later periods are left out and the newest one listed
 * is an older one.
 */
export function newestIsLatest(
  periods: readonly { readonly end: IsoDate }[],
  input: {
    readonly transactions: readonly Pick<Transaction, "accountId" | "seriesId" | "date">[];
    readonly accounts: readonly Pick<Account, "id" | "isSpending">[];
    readonly incomeSeriesId: string | null;
    readonly today: IsoDate;
  },
): boolean {
  const newest = periods.at(-1);
  if (!newest || input.incomeSeriesId === null) return false;
  const spending = new Set(input.accounts.filter((a) => a.isSpending).map((a) => a.id));
  let latestPay: IsoDate | null = null;
  for (const t of input.transactions) {
    if (t.seriesId !== input.incomeSeriesId || !spending.has(t.accountId)) continue;
    if (t.date > input.today) continue;
    if (latestPay === null || t.date > latestPay) latestPay = t.date;
  }
  return newest.end === latestPay;
}

export async function keptResponse(
  db: Executor,
  userId: string,
  today: IsoDate,
): Promise<KeptResponse> {
  const { accounts, rates, transactions, projection } = await loadProjection(db, userId, today);
  const input = { transactions, accounts, incomeSeriesId: projection.incomeSeriesId, today };
  const periods = unlessRateMissing(
    () => keptByPeriod({ ...input, rates, currency: DISPLAY_CURRENCY }),
    [],
  );
  return { currency: DISPLAY_CURRENCY, periods, newestIsLatest: newestIsLatest(periods, input) };
}
