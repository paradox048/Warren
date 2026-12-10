import { describe, expect, test } from "vitest";
import { priceSteps, type Charge } from "./history";

/** One charge a month from January 2026, sizes in cents. */
const monthly = (sizes: number[]): Charge[] =>
  sizes.map((size, i) => ({
    date: `2026-${String(i + 1).padStart(2, "0")}-05`,
    amount: -size,
  }));

describe("priceSteps", () => {
  test("a price rise is one step, from the old price to the new", () => {
    expect(priceSteps(monthly([1699, 1699, 1699, 1899, 1899, 1899]))).toEqual([
      { date: "2026-04-05", from: 1699, to: 1899 },
    ]);
  });

  test("exchange-rate drift on a foreign subscription is not a change", () => {
    expect(priceSteps(monthly([2741, 2763, 2718, 2755, 2749, 2760]))).toEqual([]);
  });

  test("a few cents either way is not a change", () => {
    expect(priceSteps(monthly([1000, 1006, 1000, 1007, 1000]))).toEqual([]);
  });

  test("a bill that moves every time has no price to change", () => {
    expect(priceSteps(monthly([8000, 8600, 7900, 8500, 7800, 8700]))).toEqual([]);
  });

  test("charges are read oldest first, whatever order they arrive in", () => {
    const newestFirst = monthly([1000, 1000, 1000, 1200, 1200]).reverse();
    expect(priceSteps(newestFirst)).toEqual([{ date: "2026-04-05", from: 1000, to: 1200 }]);
  });

  test("income is compared by size too", () => {
    const pay = monthly([200000, 200000, 200000, 210000]).map((c) => ({
      ...c,
      amount: -c.amount,
    }));
    expect(priceSteps(pay)).toEqual([{ date: "2026-04-05", from: 200000, to: 210000 }]);
  });

  test("nothing to compare", () => {
    expect(priceSteps([])).toEqual([]);
    expect(priceSteps(monthly([1000]))).toEqual([]);
  });
});
