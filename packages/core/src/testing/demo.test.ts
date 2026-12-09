import { describe, expect, test } from "vitest";
import { detectRecurring } from "../recurring/detect";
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
      "NORTHWIND ANALYTICS INC | income | biweekly | 248015 | high",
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
