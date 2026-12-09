import { beforeEach, describe, expect, test } from "vitest";
import type { Account, RecurringSeries, Transaction } from "../model";
import { account, repeat, resetIds, tx } from "../testing/builders";
import { detectRecurring } from "./detect";
import { monthlyAmount, reconcile, yearlyAmount, type ReconcileResult } from "./reconcile";

beforeEach(resetIds);

const card = (): Account => account("credit", { id: "card" });

/** Applies a reconcile result the way the database layer does, for multi-run tests. */
function apply(existing: RecurringSeries[], result: ReconcileResult): RecurringSeries[] {
  const updated = existing.map((e) => {
    const update = result.updates.find((u) => u.id === e.id);
    return update ? { ...e, ...update.patch } : e;
  });
  const created = result.creates.map((c, i) => ({
    ...c.series,
    id: `s${existing.length + i + 1}`,
  }));
  return [...updated, ...created];
}

function run(transactions: Transaction[], existing: RecurringSeries[], today: string) {
  const detected = detectRecurring({ transactions, accounts: [card()], today });
  const result = reconcile({ detected, existing, today });
  return { result, stored: apply(existing, result) };
}

const netflix = (count: number, amount: number | ((i: number) => number) = -16.49) =>
  repeat({
    accountId: "card",
    description: "NETFLIX.COM",
    amount,
    from: "2026-05-05",
    count,
    interval: "monthly",
  });

describe("first run", () => {
  test("creates every detected series and raises no 'new series' alerts", () => {
    const { result } = run([...netflix(6)], [], "2026-10-10");
    expect(result.creates).toHaveLength(1);
    expect(result.creates[0]?.series).toMatchObject({
      merchant: "NETFLIX",
      status: "active",
      confirmed: false,
      displayName: null,
      amount: 1649,
    });
    expect(result.creates[0]?.transactionIds).toHaveLength(6);
    expect(result.alerts).toEqual([]);
  });

  test("a series that had already ended is not created", () => {
    const { result } = run([...netflix(4)], [], "2026-12-09");
    expect(result.creates).toEqual([]);
  });
});

describe("later runs", () => {
  test("a new charge updates the stored series and keeps its id", () => {
    const first = run([...netflix(5)], [], "2026-09-10");
    const second = run([...netflix(6)], first.stored, "2026-10-10");
    expect(second.result.creates).toEqual([]);
    expect(second.result.updates).toEqual([
      expect.objectContaining({
        id: "s1",
        patch: expect.objectContaining({
          lastDate: "2026-10-05",
          occurrences: 6,
          status: "active",
        }),
      }),
    ]);
  });

  test("a series that appears later raises one 'new series' alert", () => {
    const first = run([...netflix(5)], [], "2026-09-10");
    resetIds();
    const spotify = repeat({
      accountId: "card",
      description: "SPOTIFY",
      amount: -11.99,
      from: "2026-07-20",
      count: 3,
      interval: "monthly",
    });
    const second = run([...netflix(5), ...spotify], first.stored, "2026-09-25");
    expect(second.result.alerts.map((a) => a.type)).toEqual(["new_series"]);
    expect(second.result.alerts[0]?.seriesRef).toBe(second.result.creates[0]?.tempKey);
  });

  test("a price rise raises one alert, and running again raises the same key", () => {
    const first = run([...netflix(5)], [], "2026-09-10");
    resetIds();
    const raised = netflix(6, (i) => (i < 5 ? -16.49 : -18.99));
    const second = run(raised, first.stored, "2026-10-10");
    expect(second.result.alerts).toEqual([
      expect.objectContaining({
        type: "price_increase",
        seriesRef: "s1",
        dedupeKey: "price_increase|card|NETFLIX|outflow|2026-10-05",
        message: "Netflix went up from $16.49 to $18.99.",
      }),
    ]);
    // After the update is stored, the change is no longer newer than the series.
    const third = run(raised, second.stored, "2026-10-11");
    expect(third.result.alerts).toEqual([]);
  });

  test("a price drop raises no alert", () => {
    const first = run([...netflix(5)], [], "2026-09-10");
    resetIds();
    const second = run(
      netflix(6, (i) => (i < 5 ? -16.49 : -9.99)),
      first.stored,
      "2026-10-10",
    );
    expect(second.result.alerts).toEqual([]);
  });
});

describe("user decisions survive a re-run", () => {
  function decided(patch: Partial<RecurringSeries>) {
    const first = run([...netflix(5)], [], "2026-09-10");
    const stored = first.stored.map((s) => ({ ...s, ...patch }));
    resetIds();
    return run([...netflix(6)], stored, "2026-10-10");
  }

  test("confirmed stays confirmed", () => {
    expect(decided({ confirmed: true }).stored[0]).toMatchObject({ confirmed: true });
  });

  test("a rename is kept", () => {
    expect(decided({ displayName: "Family Netflix" }).stored[0]?.displayName).toBe(
      "Family Netflix",
    );
  });

  test("a change of kind is kept", () => {
    expect(decided({ kind: "bill" }).stored[0]?.kind).toBe("bill");
  });

  test("dismissed stays dismissed, without alerts", () => {
    const { stored, result } = decided({ status: "dismissed" });
    expect(stored[0]?.status).toBe("dismissed");
    expect(result.alerts).toEqual([]);
  });

  test("cancelled stays cancelled, and a new charge raises an alert", () => {
    const { stored, result } = decided({ status: "cancelled" });
    expect(stored[0]?.status).toBe("cancelled");
    expect(result.alerts).toEqual([
      expect.objectContaining({
        type: "charged_after_cancel",
        seriesRef: "s1",
        dedupeKey: "charged_after_cancel|s1|2026-10-05",
      }),
    ]);
  });

  test("a cancelled series with no new charge raises nothing", () => {
    const first = run([...netflix(5)], [], "2026-09-10");
    const stored = first.stored.map((s) => ({ ...s, status: "cancelled" as const }));
    resetIds();
    expect(run([...netflix(5)], stored, "2026-09-20").result.alerts).toEqual([]);
  });
});

describe("ending and restarting", () => {
  test("an active series ends after two missed charges", () => {
    const first = run([...netflix(5)], [], "2026-09-10");
    resetIds();
    const later = run([...netflix(5)], first.stored, "2026-12-09");
    expect(later.stored[0]?.status).toBe("ended");
  });

  test("an ended series becomes active again when charges resume", () => {
    const first = run([...netflix(5)], [], "2026-09-10");
    const ended = first.stored.map((s) => ({ ...s, status: "ended" as const }));
    resetIds();
    expect(run([...netflix(6)], ended, "2026-10-10").stored[0]?.status).toBe("active");
  });

  test("a stored series that is no longer detected ends on the usual rule", () => {
    const first = run([...netflix(5)], [], "2026-09-10");
    const soon = reconcile({ detected: [], existing: first.stored, today: "2026-09-20" });
    expect(soon.updates).toEqual([]);
    const late = reconcile({ detected: [], existing: first.stored, today: "2026-12-09" });
    expect(late.updates).toEqual([
      { id: "s1", patch: { status: "ended" }, transactionIds: null, priceChanges: [] },
    ]);
  });
});

describe("identity", () => {
  test("two series at one merchant keep their own ids when both change", () => {
    const a = repeat({
      accountId: "card",
      description: "APPLE.COM/BILL",
      amount: -3.99,
      from: "2026-05-04",
      count: 5,
      interval: "monthly",
    });
    const b = repeat({
      accountId: "card",
      description: "APPLE.COM/BILL",
      amount: -10.99,
      from: "2026-05-19",
      count: 5,
      interval: "monthly",
    });
    const first = run([...a, ...b], [], "2026-09-25");
    const ids = Object.fromEntries(first.stored.map((s) => [s.amount, s.id]));
    resetIds();
    const a2 = repeat({
      accountId: "card",
      description: "APPLE.COM/BILL",
      amount: -3.99,
      from: "2026-05-04",
      count: 6,
      interval: "monthly",
    });
    const b2 = repeat({
      accountId: "card",
      description: "APPLE.COM/BILL",
      amount: -10.99,
      from: "2026-05-19",
      count: 6,
      interval: "monthly",
    });
    const second = run([...a2, ...b2], first.stored, "2026-10-25");
    expect(second.result.creates).toEqual([]);
    expect(Object.fromEntries(second.stored.map((s) => [s.amount, s.id]))).toEqual(ids);
  });

  test("a single-charge proposal keeps its id once the real interval is known", () => {
    const one = [
      tx({
        accountId: "card",
        date: "2026-09-14",
        amount: -65,
        description: "COSTCO MEMBERSHIP RENEWAL",
      }),
    ];
    const first = run(one, [], "2026-09-20");
    expect(first.stored[0]).toMatchObject({ interval: "yearly", confidence: "low" });
    const confirmed = first.stored.map((s) => ({ ...s, confirmed: true }));
    const two = [
      ...one,
      tx({
        accountId: "card",
        date: "2027-09-15",
        amount: -65,
        description: "COSTCO MEMBERSHIP RENEWAL",
      }),
    ];
    const second = run(two, confirmed, "2027-09-20");
    expect(second.result.creates).toEqual([]);
    expect(second.stored[0]).toMatchObject({
      id: "s1",
      confirmed: true,
      confidence: "high",
      occurrences: 2,
    });
  });
});

describe("duplicates", () => {
  test("two active subscriptions with one merchant raise a single alert", () => {
    const a = repeat({
      accountId: "card",
      description: "APPLE.COM/BILL",
      amount: -3.99,
      from: "2026-05-04",
      count: 5,
      interval: "monthly",
    });
    const b = repeat({
      accountId: "card",
      description: "APPLE.COM/BILL",
      amount: -10.99,
      from: "2026-05-19",
      count: 5,
      interval: "monthly",
    });
    const { result } = run([...a, ...b], [], "2026-09-25");
    expect(result.alerts).toEqual([
      expect.objectContaining({
        type: "possible_duplicate",
        dedupeKey: "possible_duplicate|APPLE|card:1099,card:399",
      }),
    ]);
  });

  test("a dismissed series is not counted as a duplicate", () => {
    const a = repeat({
      accountId: "card",
      description: "APPLE.COM/BILL",
      amount: -3.99,
      from: "2026-05-04",
      count: 5,
      interval: "monthly",
    });
    const b = repeat({
      accountId: "card",
      description: "APPLE.COM/BILL",
      amount: -10.99,
      from: "2026-05-19",
      count: 5,
      interval: "monthly",
    });
    const first = run([...a, ...b], [], "2026-09-25");
    const stored = first.stored.map((s) =>
      s.amount === 399 ? { ...s, status: "dismissed" as const } : s,
    );
    const again = reconcile({
      detected: detectRecurring({
        transactions: [...a, ...b],
        accounts: [card()],
        today: "2026-09-26",
      }),
      existing: stored,
      today: "2026-09-26",
    });
    expect(again.alerts).toEqual([]);
  });
});

test("yearly and monthly amounts", () => {
  expect(yearlyAmount({ amount: 1649, interval: "monthly" })).toBe(19788);
  expect(yearlyAmount({ amount: 5000, interval: "biweekly" })).toBe(130000);
  expect(monthlyAmount({ amount: 6500, interval: "yearly" })).toBe(542);
  expect(monthlyAmount({ amount: 1000, interval: "weekly" })).toBe(4333);
});
