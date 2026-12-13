import { describe, expect, test } from "vitest";
import {
  accountSchema,
  EMAILED_ALERT_TYPES,
  isCounted,
  needsReview,
  transactionSchema,
} from "./model";

const account = {
  id: "a1",
  connectionId: null,
  name: "Chequing",
  type: "chequing",
  registeredType: "none",
  currency: "CAD",
  balance: 123456,
  balanceAsOf: "2026-12-09",
  isSpending: true,
};

describe("schemas", () => {
  test("accept a valid account", () => {
    expect(accountSchema.parse(account)).toEqual(account);
  });

  test("reject fractional cents, bad currencies and impossible dates", () => {
    expect(accountSchema.safeParse({ ...account, balance: 12.5 }).success).toBe(false);
    expect(accountSchema.safeParse({ ...account, currency: "cad" }).success).toBe(false);
    expect(accountSchema.safeParse({ ...account, balanceAsOf: "2026-02-30" }).success).toBe(false);
    expect(accountSchema.safeParse({ ...account, type: "wallet" }).success).toBe(false);
  });

  test("a transaction may be negative (money out)", () => {
    const parsed = transactionSchema.safeParse({
      id: "t1",
      accountId: "a1",
      date: "2026-12-01",
      amount: -1649,
      currency: "CAD",
      description: "NETFLIX.COM",
      merchant: "NETFLIX",
      category: null,
      source: "import",
      providerId: null,
      transferPairId: null,
      seriesId: null,
    });
    expect(parsed.success).toBe(true);
  });
});

describe("which series count", () => {
  const base = { status: "active", confidence: "high", confirmed: false } as const;

  test("active high-confidence series count without confirmation", () => {
    expect(isCounted(base)).toBe(true);
    expect(needsReview(base)).toBe(false);
  });

  test("low-confidence series wait for review and do not count", () => {
    const low = { ...base, confidence: "low" } as const;
    expect(isCounted(low)).toBe(false);
    expect(needsReview(low)).toBe(true);
  });

  test("confirming a low-confidence series makes it count", () => {
    const confirmed = { ...base, confidence: "low", confirmed: true } as const;
    expect(isCounted(confirmed)).toBe(true);
    expect(needsReview(confirmed)).toBe(false);
  });

  test.each(["cancelled", "dismissed", "ended"] as const)("%s series never count", (status) => {
    expect(isCounted({ ...base, status })).toBe(false);
    expect(needsReview({ ...base, status, confidence: "low" })).toBe(false);
  });
});

describe("which alerts are emailed at once", () => {
  test("the ones that can still save money, and none that wait for a summary", () => {
    expect([...EMAILED_ALERT_TYPES].sort()).toEqual([
      "charged_after_cancel",
      "needs_reconnect",
      "possible_duplicate",
      "shortfall",
    ]);
  });
});
