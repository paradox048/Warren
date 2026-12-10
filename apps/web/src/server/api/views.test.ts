import type { RecurringSeries } from "@warren/core";
import { describe, expect, test } from "vitest";
import { newestIsLatest, regularTotals } from "./views";

const TODAY = "2026-12-09";

describe("newestIsLatest", () => {
  const accounts = [
    { id: "chq", isSpending: true },
    { id: "sav", isSpending: false },
  ];
  const deposit = (date: string, accountId = "chq", seriesId: string | null = "pay") => ({
    accountId,
    seriesId,
    date,
  });
  const transactions = [deposit("2026-10-30"), deposit("2026-11-13"), deposit("2026-11-27")];
  const input = { transactions, accounts, incomeSeriesId: "pay", today: TODAY };

  test("true when the newest period ends on the latest pay", () => {
    expect(newestIsLatest([{ end: "2026-11-13" }, { end: "2026-11-27" }], input)).toBe(true);
  });

  test("false when later periods were left out", () => {
    expect(newestIsLatest([{ end: "2026-11-13" }], input)).toBe(false);
  });

  test("false with no periods or no regular income", () => {
    expect(newestIsLatest([], input)).toBe(false);
    expect(newestIsLatest([{ end: "2026-11-27" }], { ...input, incomeSeriesId: null })).toBe(false);
  });

  test("only the main pay's deposits on day-to-day accounts, up to today, are pay", () => {
    const others = [
      ...transactions,
      deposit("2026-12-04", "chq", "side"),
      deposit("2026-12-05", "chq", null),
      deposit("2026-12-06", "sav"),
      deposit("2026-12-11"),
    ];
    expect(newestIsLatest([{ end: "2026-11-27" }], { ...input, transactions: others })).toBe(true);
  });
});

describe("regularTotals", () => {
  const series = (overrides: Partial<RecurringSeries>): RecurringSeries => ({
    id: "s",
    accountId: "chq",
    merchant: "STREAMCO",
    displayName: null,
    kind: "subscription",
    direction: "outflow",
    interval: "monthly",
    amount: 1000,
    currency: "CAD",
    amountKind: "fixed",
    confidence: "high",
    status: "active",
    confirmed: false,
    lastDate: "2026-11-20",
    nextDate: "2026-12-20",
    occurrences: 6,
    ...overrides,
  });
  const same = (amount: number) => amount;

  test("adds counted subscriptions and bills, by what they are", () => {
    const totals = regularTotals(
      [
        series({ amount: 1000 }),
        series({ kind: "bill", amount: 50000 }),
        // A loan payment found as money moved out to another account is still a bill.
        series({ kind: "bill", direction: "saving", amount: 20000 }),
        // Saving and income are never part of it, however they were found.
        series({ kind: "saving", direction: "outflow", amount: 30000 }),
        series({ kind: "saving", direction: "saving", amount: 40000 }),
        series({ kind: "income", direction: "income", amount: 240000 }),
        // Not counted: waiting for a yes or no, or cancelled.
        series({ confidence: "low", amount: 700 }),
        series({ status: "cancelled", amount: 900 }),
      ],
      same,
    );
    expect(totals).toEqual({ monthly: 71000, yearly: 852000 });
  });

  test("a charge in another currency is converted before it is added", () => {
    const totals = regularTotals(
      [series({ amount: 1000 }), series({ amount: 2000, currency: "USD" })],
      (amount, currency) => (currency === "USD" ? Math.round(amount * 1.4) : amount),
    );
    expect(totals.monthly).toBe(1000 + 2800);
  });

  test("nothing counted is zero", () => {
    expect(regularTotals([], same)).toEqual({ monthly: 0, yearly: 0 });
  });
});
