import { describe, expect, test } from "vitest";
import {
  addDays,
  addInterval,
  addMonths,
  daysBetween,
  endOfMonth,
  isIsoDate,
  startOfNextMonth,
} from "./dates";

describe("isIsoDate", () => {
  test.each(["2026-01-31", "2024-02-29", "2026-12-09"])("%s is valid", (d) => {
    expect(isIsoDate(d)).toBe(true);
  });
  test.each(["2026-02-30", "2025-02-29", "2026-13-01", "26-01-01", "2026-1-1", "today"])(
    "%s is invalid",
    (d) => {
      expect(isIsoDate(d)).toBe(false);
    },
  );
});

describe("day arithmetic", () => {
  test("crosses month and year ends", () => {
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
    expect(addDays("2024-03-01", -1)).toBe("2024-02-29");
  });

  test("is unaffected by daylight-saving changes", () => {
    // Clocks change in March and November in Canada; day counts must not.
    expect(daysBetween("2026-03-07", "2026-03-09")).toBe(2);
    expect(daysBetween("2026-10-31", "2026-11-02")).toBe(2);
    expect(daysBetween("2026-01-10", "2026-01-03")).toBe(-7);
  });

  test("rejects a date that does not exist", () => {
    expect(() => addDays("2026-02-30", 1)).toThrow(RangeError);
  });
});

describe("month arithmetic", () => {
  test("clamps to the end of a shorter month", () => {
    expect(addMonths("2026-01-31", 1)).toBe("2026-02-28");
    expect(addMonths("2024-01-31", 1)).toBe("2024-02-29");
    expect(addMonths("2026-03-31", -1)).toBe("2026-02-28");
  });

  test("crosses year boundaries in both directions", () => {
    expect(addMonths("2026-11-15", 3)).toBe("2027-02-15");
    expect(addMonths("2026-02-15", -3)).toBe("2025-11-15");
  });

  test("stepping from the anchor does not drift after February", () => {
    expect(addInterval("2026-01-31", "monthly", 2)).toBe("2026-03-31");
    // Stepping one month at a time would have given the 28th.
    expect(addInterval(addInterval("2026-01-31", "monthly"), "monthly")).toBe("2026-03-28");
  });
});

describe("addInterval", () => {
  test.each([
    ["weekly", "2026-01-08"],
    ["biweekly", "2026-01-15"],
    ["monthly", "2026-02-01"],
    ["quarterly", "2026-04-01"],
    ["yearly", "2027-01-01"],
  ] as const)("%s from 2026-01-01", (interval, expected) => {
    expect(addInterval("2026-01-01", interval)).toBe(expected);
  });

  test("leap day plus a year lands on the 28th", () => {
    expect(addInterval("2024-02-29", "yearly")).toBe("2025-02-28");
  });
});

test("month ends", () => {
  expect(endOfMonth("2026-02-10")).toBe("2026-02-28");
  expect(endOfMonth("2024-02-10")).toBe("2024-02-29");
  expect(endOfMonth("2026-12-31")).toBe("2026-12-31");
  expect(startOfNextMonth("2026-12-09")).toBe("2027-01-01");
});
