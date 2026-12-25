import { describe, expect, test } from "vitest";
import { projectCashFlow } from "../cashflow";
import { addDays } from "../dates";
import { keptByPeriod, usualPace } from "../periods";
import { netWorthBreakdown } from "../networth";
import { detectRecurring } from "../recurring/detect";
import { reconcile } from "../recurring/reconcile";
import { detectTransfers } from "../transfers";
import { buildDemoData } from "./demo";

const TODAY = "2026-12-09";

function analyse(today: string) {
  const data = buildDemoData(today);
  const pairs = detectTransfers(data.transactions, data.accounts);
  const pairOf = new Map<string, string>();
  pairs.forEach((p, i) => {
    pairOf.set(p.outflowId, `pair${i}`);
    pairOf.set(p.inflowId, `pair${i}`);
  });
  const transactions = data.transactions.map((t) => ({
    ...t,
    transferPairId: pairOf.get(t.id) ?? null,
  }));
  const series = detectRecurring({ transactions, accounts: data.accounts, today });
  return { data, pairs, series };
}

describe("the demo household, end to end", () => {
  const { data, pairs, series } = analyse(TODAY);

  test("is twelve months of data ending today", () => {
    const dates = data.transactions.map((t) => t.date);
    expect(dates.every((d) => d >= "2025-12-09" && d <= TODAY)).toBe(true);
    expect(data.transactions.length).toBeGreaterThan(400);
  });

  test("every card payment and TFSA contribution is paired as a transfer", () => {
    // 12 or 13 of each, depending on where the month boundaries fall.
    expect(pairs.length).toBeGreaterThanOrEqual(24);
    const paired = new Set(pairs.flatMap((p) => [p.outflowId, p.inflowId]));
    const unpairedPayments = data.transactions.filter(
      (t) =>
        /PAYMENT TO CIBC VISA|PAYMENT THANK YOU|INTERNET TRANSFER|CONTRIBUTION/.test(
          t.description,
        ) && !paired.has(t.id),
    );
    expect(unpairedPayments).toEqual([]);
  });

  test("detects exactly the recurring series a person would list", () => {
    const summary = series
      .filter((s) => !s.ended)
      .map((s) => `${s.merchant} | ${s.kind} | ${s.interval} | ${s.amount} | ${s.confidence}`)
      .sort();
    expect(summary).toEqual([
      "APPLE | subscription | monthly | 1099 | high",
      "APPLE | subscription | monthly | 399 | high",
      "COSTCO MEMBERSHIP | subscription | yearly | 6500 | low",
      "DISNEY PLUS | subscription | monthly | 1499 | low",
      "E-TRANSFER M PATEL | bill | monthly | 195000 | high",
      "GOODLIFE FITNESS | subscription | biweekly | 3299 | high",
      "INTACT INSURANCE | bill | monthly | 14233 | high",
      "NETFLIX | subscription | monthly | 1899 | high",
      "NORTHWIND ANALYTICS INC | income | biweekly | 288015 | high",
      "OPENAI | subscription | monthly | 2730 | high",
      "ROGERS | bill | monthly | 8500 | high",
      "SPOTIFY | subscription | monthly | 1199 | high",
      "TORONTO HYDRO | bill | monthly | 12170 | low",
      "TRANSFER TO QUESTRADE TFSA | saving | monthly | 60000 | high",
    ]);
  });

  test("the cancelled subscription is recognised as ended", () => {
    expect(series.filter((s) => s.ended).map((s) => s.merchant)).toEqual(["CRAVE"]);
  });

  test("the Netflix price rise is recorded once", () => {
    const netflix = series.find((s) => s.merchant === "NETFLIX");
    expect(netflix?.priceChanges).toEqual([
      { date: "2026-09-05", oldAmount: 1649, newAmount: 1899 },
    ]);
  });

  test("the next payday is two days away", () => {
    const pay = series.find((s) => s.kind === "income");
    expect(pay).toMatchObject({ lastDate: "2026-11-27", nextDate: "2026-12-11" });
  });

  test("the same day always produces the same data", () => {
    expect(buildDemoData(TODAY)).toEqual(data);
  });

  test("everyday shopping never becomes a series, whatever day the demo is run", () => {
    const shops =
      /LOBLAWS|NO FRILLS|TIM HORTONS|PETRO-CANADA|SHOPPERS|UBER|AMAZON|LCBO|CORNER BAKERY|PRESTO/;
    for (const today of ["2026-12-09", "2027-01-15", "2027-03-31", "2027-06-02", "2027-08-20"]) {
      const found = analyse(today).series.filter((s) => shops.test(s.merchant));
      expect(found.map((s) => `${today} ${s.merchant} ${s.interval}`)).toEqual([]);
    }
  });
});

describe("the demo household's left-to-spend figure", () => {
  // Reproduced by hand from the demo data for 2026-12-09:
  //   spendable now  = chequing 3,412.87 - card owing 1,286.40          = 2,126.47
  //   next payday    = Friday 2026-12-11 (last paid 2026-11-27, fortnightly)
  //   before payday  = Rogers, 85.00, due 2026-12-10 (the only counted charge due)
  //   left to spend  = 2,126.47 - 85.00                                 = 2,041.47
  const { data, pairs } = analyse(TODAY);
  const pairOf = new Map<string, string>();
  pairs.forEach((p, i) => {
    pairOf.set(p.outflowId, `pair${i}`);
    pairOf.set(p.inflowId, `pair${i}`);
  });
  const transactions = data.transactions.map((t) => ({
    ...t,
    transferPairId: pairOf.get(t.id) ?? null,
  }));
  const detected = detectRecurring({ transactions, accounts: data.accounts, today: TODAY });
  const stored = reconcile({ detected, existing: [], today: TODAY }).creates.map((c, i) => ({
    ...c.series,
    id: `s${i + 1}`,
  }));
  const rates = [{ date: "2026-12-08", from: "USD", to: "CAD", rate: 1.4 }];
  const projection = projectCashFlow({
    accounts: data.accounts,
    series: stored,
    rates,
    today: TODAY,
  });

  test("matches the hand calculation", () => {
    expect(projection).toMatchObject({
      spendableNow: 212647,
      horizon: "2026-12-11",
      horizonReason: "payday",
      committedTotal: 8500,
      leftToSpend: 204147,
      shortfall: false,
    });
    expect(projection.committed.map((c) => [c.label, c.date])).toEqual([["Rogers", "2026-12-10"]]);
  });

  test("leaves out the three unconfirmed series and says so", () => {
    // Costco (one charge), Disney+ (two charges) and Toronto Hydro (variable).
    expect(projection.awaitingReview).toBe(3);
    expect(projection.chargesCounted).toBe(10);
  });

  test("net worth adds every account, converting the USD one", () => {
    const breakdown = netWorthBreakdown(data.accounts, rates, TODAY);
    // 3,412.87 + 8,500.00 + 24,310.55 + 14,500.00 + (5,120.00 USD x 1.4 = 7,168.00) - 1,286.40
    expect(breakdown).toMatchObject({ assets: 5789142, liabilities: 128640, netWorth: 5660502 });
  });
});

/**
 * What the Kept card is computed from on `today`: the demo with transfers paired and
 * series found and stored, as the server holds it after an import.
 */
function payPeriodsOn(today: string) {
  const { data, pairs } = analyse(today);
  const pairOf = new Map<string, string>();
  pairs.forEach((p, i) => {
    pairOf.set(p.outflowId, `pair${i}`);
    pairOf.set(p.inflowId, `pair${i}`);
  });
  const paired = data.transactions.map((t) => ({ ...t, transferPairId: pairOf.get(t.id) ?? null }));
  const detected = detectRecurring({ transactions: paired, accounts: data.accounts, today });
  const created = reconcile({ detected, existing: [], today }).creates;
  const seriesOf = new Map<string, string>();
  created.forEach((c, i) => c.transactionIds.forEach((id) => seriesOf.set(id, `s${i + 1}`)));
  const transactions = paired.map((t) => ({ ...t, seriesId: seriesOf.get(t.id) ?? null }));
  const series = created.map((c, i) => ({ ...c.series, id: `s${i + 1}` }));
  const rates = [{ date: "2025-01-01", from: "USD", to: "CAD", rate: 1.4 }];
  const projection = projectCashFlow({ accounts: data.accounts, series, rates, today });
  return {
    data,
    transactions,
    periodInput: {
      transactions,
      accounts: data.accounts,
      rates,
      incomeSeriesId: projection.incomeSeriesId,
      today,
    },
  };
}

describe("the demo household's pay periods", () => {
  const { data, transactions, periodInput } = payPeriodsOn(TODAY);

  test("six completed pay periods are reported, ending at the last pay", () => {
    const kept = keptByPeriod(periodInput);
    expect(kept).toHaveLength(6);
    expect(kept.at(-1)).toMatchObject({ start: "2026-11-13", end: "2026-11-27" });
  });

  test("kept equals the plain change in the spending accounts over the period", () => {
    // Checked a second way: add up every transaction on chequing and the card in the
    // window, card payments included, since their two halves cancel.
    const spending = new Set(data.accounts.filter((a) => a.isSpending).map((a) => a.id));
    for (const period of keptByPeriod(periodInput)) {
      const plain = transactions
        .filter((t) => spending.has(t.accountId) && t.date >= period.start && t.date < period.end)
        .reduce((total, t) => total + t.amount, 0);
      const straddling = transactions.filter(
        (t) =>
          spending.has(t.accountId) &&
          t.transferPairId !== null &&
          t.date >= period.start &&
          t.date < period.end &&
          transactions.some(
            (o) =>
              o.transferPairId === t.transferPairId &&
              o.id !== t.id &&
              spending.has(o.accountId) &&
              (o.date < period.start || o.date >= period.end),
          ),
      );
      const adjustment = straddling.reduce((total, t) => total + t.amount, 0);
      expect(period.kept).toBe(plain - adjustment);
    }
  });

  test("usual pace compares like with like", () => {
    const pace = usualPace(periodInput);
    expect(pace).toMatchObject({ periodStart: "2026-11-27", periodsCompared: 6 });
    expect(pace?.usual).toBeGreaterThan(0);
  });
});

describe("the demo household keeps money", () => {
  test("in the pay period that has just ended, on every day of two years", () => {
    // 2027 and 2028. In February 2027 a pay period can hold the 16th and March 1; from
    // February 29, 2028 the demo's twelve months are a day longer, which moves the
    // everyday spending against the bills fixed to dates of the month.
    const short: string[] = [];
    for (let day = 0; day < 731; day++) {
      const today = addDays("2027-01-01", day);
      const { periodInput } = payPeriodsOn(today);
      const newest = keptByPeriod(periodInput).at(-1);
      const latestPay = periodInput.transactions
        .filter((t) => t.seriesId === periodInput.incomeSeriesId)
        .map((t) => t.date)
        .sort()
        .at(-1);
      // The Kept card offers to set aside only what the period ending at the latest pay kept.
      if (newest === undefined || newest.end !== latestPay || newest.kept <= 0) {
        short.push(
          `${today}: ${newest ? `${newest.start} to ${newest.end} kept ${newest.kept}` : "none"}`,
        );
      }
    }
    expect(short).toEqual([]);
  }, 120_000);
});
