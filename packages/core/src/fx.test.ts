import { describe, expect, test } from "vitest";
import {
  convertHistorical,
  convertOn,
  historicalRateOn,
  MissingRateError,
  rateOn,
  type FxRate,
} from "./fx";
import { money } from "./money";

const rates: FxRate[] = [
  { date: "2026-12-03", from: "USD", to: "CAD", rate: 1.38 },
  { date: "2026-12-04", from: "USD", to: "CAD", rate: 1.4 }, // Friday
  { date: "2026-12-07", from: "USD", to: "CAD", rate: 1.41 }, // Monday
];

describe("rateOn", () => {
  test("uses the rate for the exact day", () => {
    expect(rateOn(rates, "2026-12-04", "USD", "CAD")).toBe(1.4);
  });

  test("falls back to the most recent earlier rate over a weekend", () => {
    expect(rateOn(rates, "2026-12-05", "USD", "CAD")).toBe(1.4);
    expect(rateOn(rates, "2026-12-06", "USD", "CAD")).toBe(1.4);
  });

  test("never uses a later rate", () => {
    expect(rateOn(rates, "2026-12-02", "USD", "CAD")).toBeNull();
  });

  test("answers the opposite direction from the same stored pair", () => {
    expect(rateOn(rates, "2026-12-04", "CAD", "USD")).toBeCloseTo(1 / 1.4, 10);
  });

  test("same currency is always 1, with no rates needed", () => {
    expect(rateOn([], "2026-12-04", "CAD", "CAD")).toBe(1);
  });

  test("unknown pair has no rate", () => {
    expect(rateOn(rates, "2026-12-04", "EUR", "CAD")).toBeNull();
  });
});

describe("historicalRateOn", () => {
  test("agrees with rateOn when a rate on or before the date exists", () => {
    expect(historicalRateOn(rates, "2026-12-06", "USD", "CAD")).toBe(1.4);
  });

  test("a date before the first stored rate gets that first rate", () => {
    expect(historicalRateOn(rates, "2024-06-01", "USD", "CAD")).toBe(1.38);
    expect(historicalRateOn(rates, "2024-06-01", "CAD", "USD")).toBeCloseTo(1 / 1.38, 10);
  });

  test("a pair with no stored rate at all still has none", () => {
    expect(historicalRateOn(rates, "2026-12-04", "EUR", "CAD")).toBeNull();
  });
});

describe("convertHistorical", () => {
  test("converts an amount older than every stored rate at the earliest one", () => {
    expect(convertHistorical(money(10000, "USD"), "CAD", "2024-06-01", rates)).toEqual(
      money(13800, "CAD"),
    );
  });

  test("throws a named error only when the pair is unknown", () => {
    expect(() => convertHistorical(money(1, "EUR"), "CAD", "2026-12-04", rates)).toThrow(
      MissingRateError,
    );
  });
});

describe("convertOn", () => {
  test("converts at the day's rate", () => {
    expect(convertOn(money(10000, "USD"), "CAD", "2026-12-06", rates)).toEqual(money(14000, "CAD"));
  });

  test("throws a named error when no rate exists", () => {
    expect(() => convertOn(money(1, "USD"), "CAD", "2026-01-01", rates)).toThrow(MissingRateError);
  });
});
