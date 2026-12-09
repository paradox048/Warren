import { describe, expect, test } from "vitest";
import { addDays, addInterval, type Interval } from "../dates";
import { fitInterval, hasEnded } from "./interval";

function schedule(from: string, interval: Interval, count: number, drift: number[] = []): string[] {
  return Array.from({ length: count }, (_, i) =>
    addDays(addInterval(from, interval, i), drift[i] ?? 0),
  );
}

describe("fitInterval", () => {
  test.each([
    ["weekly", 5],
    ["biweekly", 4],
    ["monthly", 6],
    ["quarterly", 3],
    ["yearly", 2],
  ] as const)("recognises a %s schedule", (interval, count) => {
    const fit = fitInterval(schedule("2025-01-10", interval, count));
    expect(fit).toMatchObject({ interval, count, skipped: 0, deviation: 0 });
  });

  test("tolerates a billing day that drifts by a few days", () => {
    const fit = fitInterval(schedule("2026-01-05", "monthly", 6, [0, 2, -1, 3, 0, 1]));
    expect(fit).toMatchObject({ interval: "monthly", count: 6, skipped: 0 });
  });

  test("a charge on the 31st still fits after short months", () => {
    const fit = fitInterval(["2026-01-31", "2026-02-28", "2026-03-31", "2026-04-30"]);
    expect(fit).toMatchObject({ interval: "monthly", count: 4, skipped: 0 });
  });

  test("allows one missed month", () => {
    const dates = schedule("2026-01-05", "monthly", 6).filter((_, i) => i !== 3);
    expect(fitInterval(dates)).toMatchObject({ interval: "monthly", count: 5, skipped: 1 });
  });

  test("two missed months in a row break the series; only the recent run counts", () => {
    const dates = schedule("2026-01-05", "monthly", 9).filter((_, i) => i !== 3 && i !== 4);
    // Jan, Feb, Mar, then Jun..Sep: the recent four fit on their own.
    expect(fitInterval(dates)).toMatchObject({ interval: "monthly", count: 4, skipped: 0 });
  });

  test("random dates fit nothing", () => {
    expect(
      fitInterval(["2026-01-03", "2026-01-19", "2026-02-27", "2026-03-02", "2026-05-11"]),
    ).toBeNull();
  });

  test("two monthly charges are not enough on their own", () => {
    expect(fitInterval(["2026-01-05", "2026-02-05"])).toBeNull();
  });

  test("two yearly charges are enough", () => {
    expect(fitInterval(["2025-03-14", "2026-03-16"])).toMatchObject({
      interval: "yearly",
      count: 2,
    });
  });

  test("an irregular early history does not hide a schedule that has settled", () => {
    const dates = [
      "2025-06-02",
      "2025-06-20",
      "2025-08-11",
      ...schedule("2025-10-01", "monthly", 4),
    ];
    expect(fitInterval(dates)).toMatchObject({ interval: "monthly", count: 4, skipped: 0 });
  });

  test("fortnightly charges are not mistaken for weekly ones with gaps", () => {
    expect(fitInterval(schedule("2026-01-02", "biweekly", 6))?.interval).toBe("biweekly");
  });

  test("empty and single-date input fit nothing", () => {
    expect(fitInterval([])).toBeNull();
    expect(fitInterval(["2026-01-01"])).toBeNull();
  });
});

describe("hasEnded", () => {
  test("is false while the first missed charge is merely late", () => {
    expect(hasEnded("2026-01-05", "monthly", "2026-02-20")).toBe(false);
  });
  test("is false up to the tolerance after the second missed date", () => {
    expect(hasEnded("2026-01-05", "monthly", "2026-03-09")).toBe(false);
  });
  test("is true once the second missed date is past tolerance", () => {
    expect(hasEnded("2026-01-05", "monthly", "2026-03-10")).toBe(true);
  });
});
