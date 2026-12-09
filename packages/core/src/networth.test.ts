import { describe, expect, test } from "vitest";
import type { FxRate } from "./fx";
import type { Account, BalanceSnapshot } from "./model";
import { netWorthBreakdown, netWorthSeries } from "./networth";

const snap = (
  accountId: string,
  date: string,
  balance: number,
  currency = "CAD",
): BalanceSnapshot => ({
  accountId,
  date,
  balance,
  currency,
});
const rates: FxRate[] = [
  { date: "2026-12-01", from: "USD", to: "CAD", rate: 1.4 },
  { date: "2026-12-03", from: "USD", to: "CAD", rate: 1.5 },
];

describe("netWorthSeries", () => {
  test("is empty with no snapshots", () => {
    expect(netWorthSeries([], rates, "2026-12-05")).toEqual([]);
  });

  test("sums accounts, and debts subtract", () => {
    const points = netWorthSeries(
      [snap("chq", "2026-12-01", 300000), snap("card", "2026-12-01", -80000)],
      rates,
      "2026-12-01",
    );
    expect(points).toEqual([{ date: "2026-12-01", netWorth: 220000 }]);
  });

  test("a day with no snapshot carries the last balance forward", () => {
    const points = netWorthSeries(
      [snap("chq", "2026-12-01", 300000), snap("chq", "2026-12-04", 250000)],
      rates,
      "2026-12-05",
    );
    expect(points.map((p) => p.netWorth)).toEqual([300000, 300000, 300000, 250000, 250000]);
  });

  test("an account joins the total from its first snapshot", () => {
    const points = netWorthSeries(
      [snap("chq", "2026-12-01", 100000), snap("tfsa", "2026-12-03", 500000)],
      rates,
      "2026-12-03",
    );
    expect(points.map((p) => p.netWorth)).toEqual([100000, 100000, 600000]);
  });

  test("converts each day at that day's rate", () => {
    const points = netWorthSeries([snap("usd", "2026-12-01", 100000, "USD")], rates, "2026-12-04");
    // 1.4 on the 1st and 2nd, 1.5 from the 3rd.
    expect(points.map((p) => p.netWorth)).toEqual([140000, 140000, 150000, 150000]);
  });

  test("history older than the first stored rate uses the earliest rate", () => {
    const points = netWorthSeries([snap("usd", "2026-11-29", 100000, "USD")], rates, "2026-11-30");
    expect(points.map((p) => p.netWorth)).toEqual([140000, 140000]);
  });

  test("ignores snapshots after the end date", () => {
    const points = netWorthSeries(
      [snap("chq", "2026-12-01", 100000), snap("chq", "2026-12-09", 999999)],
      rates,
      "2026-12-02",
    );
    expect(points).toHaveLength(2);
  });

  test("a foreign account with no rate at all is an error, not a silent zero", () => {
    expect(() =>
      netWorthSeries([snap("eur", "2026-12-01", 100, "EUR")], rates, "2026-12-01"),
    ).toThrow();
  });
});

describe("netWorthBreakdown", () => {
  const base: Account = {
    id: "a",
    connectionId: null,
    name: "A",
    type: "chequing",
    registeredType: "none",
    currency: "CAD",
    balance: 0,
    balanceAsOf: null,
    isSpending: true,
  };
  const accounts: Account[] = [
    { ...base, id: "chq", type: "chequing", balance: 300000 },
    { ...base, id: "card", type: "credit", balance: -80000 },
    { ...base, id: "tfsa", type: "investment", balance: 2400000 },
    { ...base, id: "usd", type: "investment", balance: 100000, currency: "USD" },
    { ...base, id: "loan", type: "loan", balance: -1200000 },
    { ...base, id: "car", type: "asset", balance: 1500000 },
  ];

  test("splits assets from liabilities and groups by account type", () => {
    expect(netWorthBreakdown(accounts, rates, "2026-12-09")).toEqual({
      currency: "CAD",
      assets: 300000 + 2400000 + 150000 + 1500000,
      liabilities: 80000 + 1200000,
      netWorth: 4350000 - 1280000,
      byType: {
        chequing: 300000,
        savings: 0,
        credit: -80000,
        investment: 2550000,
        loan: -1200000,
        asset: 1500000,
      },
    });
  });

  test("an overdrawn chequing account counts as a liability", () => {
    const result = netWorthBreakdown([{ ...base, balance: -2500 }], rates, "2026-12-09");
    expect(result).toMatchObject({ assets: 0, liabilities: 2500, netWorth: -2500 });
  });
});
