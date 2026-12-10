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
  projectCashFlow,
  usualPace,
  yearlyAmount,
  type CashFlowProjection,
  type CashFlowResponse,
  type Hypothetical,
  type IsoDate,
  type ProjectionView,
  type RecurringSeries,
  type SeriesView,
} from "@warren/core";
import {
  listAccounts,
  listAllTransactions,
  listOpenSetAsides,
  listRates,
  listSeries,
  type Executor,
} from "@warren/db";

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
    setAside: projection.setAside,
    spare: projection.spare,
    lookAhead: [...projection.lookAhead],
    lowestBalance: projection.lowestBalance,
    lowestBalanceDate: projection.lowestBalanceDate,
    shortfall: projection.shortfall,
    chargesCounted: projection.chargesCounted,
    awaitingReview: projection.awaitingReview,
    headline: headlineFor(projection),
  };
}

/** Loads what a projection needs and runs it, optionally with a what-if purchase. */
export async function loadProjection(
  db: Executor,
  userId: string,
  today: IsoDate,
  hypothetical?: Hypothetical,
) {
  const [accounts, series, rates, setAsides] = await Promise.all([
    listAccounts(db, userId),
    listSeries(db, userId),
    listRates(db),
    listOpenSetAsides(db, userId),
  ]);
  const projection = projectCashFlow({
    accounts,
    series,
    rates,
    today,
    currency: DISPLAY_CURRENCY,
    setAside: setAsides.reduce((sum, s) => sum + s.amount, 0),
    ...(hypothetical ? { hypothetical } : {}),
  });
  return { accounts, series, rates, projection };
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

export async function cashFlowResponse(
  db: Executor,
  userId: string,
  today: IsoDate,
): Promise<CashFlowResponse> {
  const { accounts, rates, projection } = await loadProjection(db, userId, today);
  const transactions = await listAllTransactions(db, userId);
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
    projection: projectionView(projection),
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

export async function keptResponse(db: Executor, userId: string, today: IsoDate) {
  const { accounts, rates, projection } = await loadProjection(db, userId, today);
  const transactions = await listAllTransactions(db, userId);
  return {
    currency: DISPLAY_CURRENCY,
    periods: unlessRateMissing(
      () =>
        keptByPeriod({
          transactions,
          accounts,
          rates,
          incomeSeriesId: projection.incomeSeriesId,
          today,
          currency: DISPLAY_CURRENCY,
        }),
      [],
    ),
  };
}
