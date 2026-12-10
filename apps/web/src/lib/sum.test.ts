import type { CashFlowResponse } from "@warren/core";
import { describe, expect, test } from "vitest";
import { sumTerms } from "./sum";

const TODAY = "2026-12-09";
type SpendingAccount = CashFlowResponse["accounts"][number];

const account = (
  name: string,
  type: SpendingAccount["type"],
  balance: number,
  balanceAsOf: string | null = TODAY,
): SpendingAccount => ({ id: name, name, type, balance, balanceAsOf });

function cashFlow(
  accounts: SpendingAccount[],
  { committedTotal = 0, setAside = 0 } = {},
): CashFlowResponse {
  const spendableNow = accounts.reduce((sum, a) => sum + a.balance, 0);
  const spare = spendableNow - committedTotal - setAside;
  return {
    accounts,
    pace: null,
    projection: {
      currency: "CAD",
      today: TODAY,
      spendableNow,
      horizon: "2026-12-11",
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
      setAside,
      spare,
      lookAhead: [],
      lowestBalance: spare,
      lowestBalanceDate: TODAY,
      shortfall: spare < 0,
      chargesCounted: 0,
      awaitingReview: 0,
      headline: { state: "covered_until_payday", until: "2026-12-11", shortBy: 0 },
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
              });
              const { total, result } = readBack(data);
              expect(total).toBe(data.projection.spare);
              expect(result).toBe(data.projection.spare);
              const terms = sumTerms(data);
              expect(terms.slice(0, -1).reduce((sum, t) => sum + t.value, 0)).toBe(
                terms.at(-1)!.value,
              );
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
});
