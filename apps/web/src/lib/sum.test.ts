import type { CashFlowResponse } from "@warren/core";
import { describe, expect, test } from "vitest";
import { MAX_INCOME_TERMS, sumTerms } from "./sum";

const TODAY = "2026-12-09";
type SpendingAccount = CashFlowResponse["accounts"][number];

const account = (
  name: string,
  type: SpendingAccount["type"],
  balance: number,
  balanceAsOf: string | null = TODAY,
): SpendingAccount => ({ id: name, name, type, balance, balanceAsOf });

type Deposit = readonly [label: string, date: string, amount: number];

function cashFlow(
  accounts: SpendingAccount[],
  {
    committedTotal = 0,
    setAside = 0,
    horizon = "2026-12-11",
    expected = [] as readonly Deposit[],
  } = {},
): CashFlowResponse {
  const spendableNow = accounts.reduce((sum, a) => sum + a.balance, 0);
  const expectedIncomeTotal = expected.reduce((sum, [, , amount]) => sum + amount, 0);
  const spare = spendableNow - committedTotal + expectedIncomeTotal - setAside;
  return {
    accounts,
    pace: null,
    projection: {
      currency: "CAD",
      today: TODAY,
      spendableNow,
      horizon,
      horizonReason: "payday",
      committed:
        committedTotal === 0
          ? []
          : [
              {
                seriesId: null,
                label: "Rent",
                kind: "bill",
                date: "2026-12-10",
                amount: -committedTotal,
                overdue: false,
                balanceAfter: spendableNow - committedTotal,
              },
            ],
      committedTotal,
      expectedIncome: expected.map(([label, date, amount]) => ({
        seriesId: label,
        label,
        kind: "income" as const,
        date,
        amount,
        overdue: false,
        balanceAfter: 0,
      })),
      expectedIncomeTotal,
      setAside,
      spare,
      lookAhead: [],
      lowestBalance: spare,
      lowestBalanceDate: TODAY,
      outlook: {
        state: spare < 0 ? "short" : "above_zero",
        amount: Math.abs(spare),
        date: TODAY,
        unpostedTotal: 0,
        unpostedCount: 0,
        unpostedLabel: null,
      },
      shortfall: spare < 0,
      chargesCounted: 0,
      awaitingReview: 0,
      headline: { state: "covered_until_payday", until: horizon, shortBy: 0 },
    },
  };
}

/** The sum as a reader sees it: sign, amount and note of each term. */
const written = (data: CashFlowResponse) =>
  sumTerms(data).map((t) => `${t.sign ?? ""}${t.amount} ${t.note}`);

/** Works the sum out from what is printed, the way a reader checking it would. */
function readBack(data: CashFlowResponse): { total: number; result: number } {
  const cents = (text: string) => {
    const size = Math.round(Number(text.replace(/[^0-9.]/g, "")) * 100);
    return text.includes("−") ? -size : size;
  };
  let total = 0;
  let result = Number.NaN;
  for (const term of sumTerms(data)) {
    if (term.sign === "=") result = cents(term.amount);
    else total += term.sign === "−" ? -cents(term.amount) : cents(term.amount);
  }
  return { total, result };
}

describe("the sum under the headline", () => {
  test("while Warren needs more history it is the balances alone, with no spare", () => {
    const headline: CashFlowResponse["projection"]["headline"] = {
      state: "needs_history",
      until: "2027-01-01",
      shortBy: 0,
    };
    const data = cashFlow([
      account("Chequing", "chequing", 124000),
      account("Visa", "credit", -37353),
    ]);
    expect(written({ ...data, projection: { ...data.projection, headline } })).toEqual([
      "$1,240.00 in Chequing",
      "−$373.53 owed on Visa",
    ]);
  });

  test("money you have, less what is spoken for and set aside, is spare", () => {
    const data = cashFlow(
      [account("Chequing", "chequing", 250000), account("Visa", "credit", -37353)],
      { committedTotal: 8500, setAside: 30000 },
    );
    expect(written(data)).toEqual([
      "$2,500.00 in Chequing",
      "−$373.53 owed on Visa",
      "−$85.00 spoken for: Rent, tomorrow",
      "−$300.00 set aside by you",
      "=$1,741.47 spare until Friday",
    ]);
  });

  test("a first term that is owed is taken away, not added", () => {
    const data = cashFlow([account("Visa", "credit", -50000)]);
    expect(written(data)).toEqual([
      "−$500.00 owed on Visa",
      "−$0.00 spoken for: nothing is due",
      "=−$500.00 spare until Friday",
    ]);
  });

  test("an overdrawn account is taken away and a card in credit is added", () => {
    expect(
      written(
        cashFlow([account("Chequing", "chequing", -20000), account("Visa", "credit", -50000)]),
      ).slice(0, 2),
    ).toEqual(["−$200.00 overdrawn in Chequing", "−$500.00 owed on Visa"]);
    expect(
      written(
        cashFlow([account("Chequing", "chequing", 100000), account("Visa", "credit", 5000)]),
      ).slice(0, 2),
    ).toEqual(["$1,000.00 in Chequing", "+$50.00 in credit on Visa"]);
    expect(written(cashFlow([account("Visa", "credit", 0)]))[0]).toBe("$0.00 owed on Visa");
  });

  test("what is printed always adds up to the spare figure", () => {
    const deposits: Deposit[] = [
      ["Side Gig", "2026-12-10", 60000],
      ["Tutoring", "2026-12-10", 4550],
      ["Side Gig", "2026-12-17", 60000],
      ["Tutoring", "2026-12-17", 4550],
    ];
    expect(deposits.length).toBeGreaterThan(MAX_INCOME_TERMS);
    const balances = [-50000, -1, 0, 5000, 100000];
    const types = ["chequing", "credit"] as const;
    for (const a of balances) {
      for (const b of balances) {
        for (const first of types) {
          for (const second of types) {
            for (const extra of [
              [],
              [account("C", "savings", -700), account("D", "credit", 900)],
            ]) {
              const data = cashFlow([account("A", first, a), account("B", second, b), ...extra], {
                committedTotal: 12345,
                setAside: 100,
                // No deposit, one, and more than fit as terms of their own.
                expected: deposits.slice(0, (Math.abs(a + b) / 50) % (deposits.length + 1)),
              });
              const { total, result } = readBack(data);
              expect(total).toBe(data.projection.spare);
              expect(result).toBe(data.projection.spare);
              const terms = sumTerms(data);
              expect(terms.slice(0, -1).reduce((sum, t) => sum + t.value, 0)).toBe(
                terms.at(-1)!.value,
              );
              // A total that opens shows accounts that add up to it.
              for (const term of terms) {
                if (!term.accounts) continue;
                expect(term.accounts.reduce((sum, line) => sum + line.value, 0)).toBe(term.value);
              }
            }
          }
        }
      }
    }
  });

  test("a balance more than a day old says so", () => {
    const data = cashFlow([
      account("Chequing", "chequing", 100000, "2026-12-08"),
      account("Visa", "credit", -5000, "2026-11-18"),
    ]);
    expect(written(data).slice(0, 2)).toEqual([
      "$1,000.00 in Chequing",
      "−$50.00 owed on Visa, as of November 18",
    ]);
  });

  test("more than three accounts collapse to a total that still says when a balance is old", () => {
    const four = (asOf: string | null) => [
      account("A", "chequing", 300000),
      account("B", "chequing", 50000, "2026-12-07"),
      account("C", "credit", -20000, asOf),
      account("D", "credit", -17955, null),
    ];
    expect(written(cashFlow(four("2026-11-18")))[0]).toBe(
      "$3,120.45 across 4 accounts, oldest balance as of November 18",
    );
    expect(written(cashFlow(four(TODAY)))[0]).toBe(
      "$3,120.45 across 4 accounts, oldest balance as of Monday",
    );
    const fresh = four(TODAY).map((a) => ({ ...a, balanceAsOf: TODAY }));
    expect(written(cashFlow(fresh))[0]).toBe("$3,120.45 across 4 accounts");
    const owing = fresh.map((a) => ({ ...a, balance: -Math.abs(a.balance) }));
    expect(written(cashFlow(owing))[0]).toBe("−$3,879.55 across 4 accounts");
  });
  test("a collapsed total opens to each account: name, balance and balance date", () => {
    const data = cashFlow([
      account("Chequing", "chequing", 300000),
      account("Joint", "chequing", -2500, "2026-12-08"),
      account("Visa", "credit", -20000, "2026-11-18"),
      account("Store card", "credit", 1500, null),
    ]);
    const [total, ...rest] = sumTerms(data);
    expect(total?.accounts?.map((a) => [a.name, a.amount, a.note, a.asOf])).toEqual([
      ["Chequing", "$3,000.00", null, "as of today"],
      ["Store card", "$15.00", "in credit", "no balance date"],
      ["Joint", "−$25.00", "overdrawn", "as of yesterday"],
      ["Visa", "$200.00", "owed", "as of November 18"],
    ]);
    expect(total?.accounts?.reduce((sum, a) => sum + a.value, 0)).toBe(279000);
    // Only the total opens.
    expect(rest.every((term) => term.accounts === undefined)).toBe(true);
  });

  test("three accounts or fewer are terms of their own, with nothing to open", () => {
    const data = cashFlow([account("Chequing", "chequing", 1000), account("Visa", "credit", -5)]);
    expect(sumTerms(data).every((term) => term.accounts === undefined)).toBe(true);
  });
});

describe("a second income before the horizon", () => {
  const accounts = [account("Chequing", "chequing", 20000)];

  test("is a term of its own, with whose it is and the day, and is part of spare", () => {
    const data = cashFlow(accounts, {
      committedTotal: 50000,
      setAside: 1000,
      horizon: "2026-12-18",
      expected: [["Side Gig", "2026-12-15", 60000]],
    });
    expect(written(data)).toEqual([
      "$200.00 in Chequing",
      "−$500.00 spoken for: Rent, tomorrow",
      "+$600.00 expected from Side Gig, Tuesday",
      "−$10.00 set aside by you",
      "=$290.00 spare until December 18",
    ]);
    expect(readBack(data)).toEqual({ total: 29000, result: 29000 });
  });

  test("the same money without the deposit is short, and says so", () => {
    const data = cashFlow(accounts, { committedTotal: 50000 });
    expect(written(data).at(-1)).toBe("=−$300.00 spare until Friday");
    expect(sumTerms(data).at(-1)?.tone).toBe("shortfall");
    expect(written(data).some((line) => line.includes("expected"))).toBe(false);
  });

  test("each deposit is a term, named by tomorrow, a weekday or a date", () => {
    const data = cashFlow(accounts, {
      horizon: "2026-12-31",
      expected: [
        ["Side Gig", "2026-12-10", 60000],
        ["Tutoring", "2026-12-12", 4550],
        ["Side Gig", "2026-12-24", 60000],
      ],
    });
    expect(written(data).slice(2, 5)).toEqual([
      "+$600.00 expected from Side Gig, tomorrow",
      "+$45.50 expected from Tutoring, Saturday",
      "+$600.00 expected from Side Gig, December 24",
    ]);
    expect(readBack(data).total).toBe(data.projection.spare);
  });

  test("more than three deposits collapse to one total", () => {
    const data = cashFlow(accounts, {
      horizon: "2026-12-31",
      expected: [
        ["Side Gig", "2026-12-10", 60000],
        ["Side Gig", "2026-12-17", 60000],
        ["Tutoring", "2026-12-19", 4550],
        ["Side Gig", "2026-12-24", 60000],
      ],
    });
    expect(written(data).filter((line) => line.includes("expected"))).toEqual([
      "+$1,845.50 expected from 4 deposits",
    ]);
    expect(readBack(data)).toEqual({ total: 204550, result: 204550 });
  });
});
