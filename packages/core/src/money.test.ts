import { describe, expect, test } from "vitest";
import { add, convert, format, money, negate, parseDecimalToMinor, subtract, sum } from "./money";

describe("money", () => {
  test("rejects fractional minor units and bad currency codes", () => {
    expect(() => money(10.5, "CAD")).toThrow(RangeError);
    expect(() => money(10, "cad")).toThrow(RangeError);
  });

  test("sums are exact to the cent where floats are not", () => {
    // 0.1 + 0.2 !== 0.3 in floating point; 10 + 20 === 30 in cents.
    expect(add(money(10, "CAD"), money(20, "CAD"))).toEqual(money(30, "CAD"));
    const many = Array.from({ length: 1000 }, () => money(1, "CAD"));
    expect(sum(many, "CAD")).toEqual(money(1000, "CAD"));
  });

  test("empty sum is zero in the requested currency", () => {
    expect(sum([], "USD")).toEqual(money(0, "USD"));
  });

  test("refuses to combine different currencies", () => {
    expect(() => add(money(1, "CAD"), money(1, "USD"))).toThrow(TypeError);
    expect(() => subtract(money(1, "CAD"), money(1, "USD"))).toThrow(TypeError);
    expect(() => sum([money(1, "USD")], "CAD")).toThrow(TypeError);
  });

  test("subtract and negate", () => {
    expect(subtract(money(500, "CAD"), money(725, "CAD"))).toEqual(money(-225, "CAD"));
    expect(negate(money(-225, "CAD"))).toEqual(money(225, "CAD"));
    expect(Object.is(negate(money(0, "CAD")).amount, 0)).toBe(true);
  });
});

describe("convert", () => {
  test("converts at the given rate", () => {
    expect(convert(money(10000, "USD"), 1.3742, "CAD")).toEqual(money(13742, "CAD"));
  });

  test("rounds half to even", () => {
    // 1 cent at 0.5 is exactly half: rounds to 0 (even). 3 cents at 0.5 is 1.5: rounds to 2.
    expect(convert(money(1, "USD"), 0.5, "CAD").amount).toBe(0);
    expect(convert(money(3, "USD"), 0.5, "CAD").amount).toBe(2);
    expect(convert(money(5, "USD"), 0.5, "CAD").amount).toBe(2);
    expect(convert(money(-3, "USD"), 0.5, "CAD").amount).toBe(-2);
  });

  test("same currency is returned unchanged", () => {
    const m = money(999, "CAD");
    expect(convert(m, 1.4, "CAD")).toBe(m);
  });

  test("rejects a zero or negative rate", () => {
    expect(() => convert(money(1, "USD"), 0, "CAD")).toThrow(RangeError);
    expect(() => convert(money(1, "USD"), -1, "CAD")).toThrow(RangeError);
  });
});

describe("parseDecimalToMinor", () => {
  test.each([
    ["12.34", 1234],
    ["-12.5", -1250],
    ["1,234.56", 123456],
    ["$16.49", 1649],
    ["(12.50)", -1250],
    ["7", 700],
    [".5", 50],
    ["0.00", 0],
    ["19.990", 1999],
  ])("%s -> %i", (text, expected) => {
    expect(parseDecimalToMinor(text)).toBe(expected);
  });

  test.each(["", "abc", "1.2.3", "12.345", "-"])("%s is not a number", (text) => {
    expect(parseDecimalToMinor(text)).toBeNull();
  });
});

test("format", () => {
  expect(format(money(123456, "CAD"))).toBe("$1,234.56");
  expect(format(money(-500, "CAD"))).toBe("-$5.00");
});
