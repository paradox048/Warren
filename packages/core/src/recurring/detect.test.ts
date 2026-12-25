import { beforeEach, describe, expect, test } from "vitest";
import { addDays } from "../dates";
import type { Account, Transaction } from "../model";
import { account, repeat, resetIds, tx } from "../testing/builders";
import { detectTransfers } from "../transfers";
import { detectRecurring, findPriceChanges } from "./detect";
import { monthlyAmount } from "./reconcile";

beforeEach(resetIds);

const TODAY = "2026-12-09";
const chq = (): Account => account("chequing", { id: "chq" });
const card = (): Account => account("credit", { id: "card" });
const savings = (): Account => account("savings", { id: "sav", name: "Savings" });
const broker = (): Account => account("investment", { id: "broker", name: "Questrade TFSA" });
const loan = (): Account => account("loan", { id: "loan", name: "Car Loan" });

function detect(transactions: Transaction[], accounts: Account[], today = TODAY) {
  return detectRecurring({ transactions, accounts, today });
}

/** Marks transfers the way the sync engine does before detection runs. */
function withTransfers(transactions: Transaction[], accounts: Account[]): Transaction[] {
  const pairs = detectTransfers(transactions, accounts);
  const pairOf = new Map<string, string>();
  pairs.forEach((p, i) => {
    pairOf.set(p.outflowId, `pair${i}`);
    pairOf.set(p.inflowId, `pair${i}`);
  });
  return transactions.map((t) => ({ ...t, transferPairId: pairOf.get(t.id) ?? null }));
}

describe("subscriptions and bills", () => {
  test("a stable monthly subscription is found with high confidence", () => {
    const txs = repeat({
      accountId: "card",
      description: "NETFLIX.COM 866-579-7172 ON",
      amount: -16.49,
      from: "2026-07-05",
      count: 6,
      interval: "monthly",
    });
    const [series, ...rest] = detect(txs, [card()]);
    expect(rest).toEqual([]);
    expect(series).toMatchObject({
      accountId: "card",
      merchant: "NETFLIX",
      direction: "outflow",
      kind: "subscription",
      interval: "monthly",
      amount: 1649,
      currency: "CAD",
      amountKind: "fixed",
      confidence: "high",
      lastDate: "2026-12-05",
      nextDate: "2027-01-05",
      occurrences: 6,
      ended: false,
      priceChanges: [],
    });
    expect(series?.transactionIds).toEqual(txs.map((t) => t.id));
  });

  test("a billing date that drifts by three days is still one series", () => {
    const txs = repeat({
      accountId: "card",
      description: "SPOTIFY",
      amount: -11.99,
      from: "2026-07-01",
      count: 6,
      interval: "monthly",
      drift: (i) => [0, 3, 1, -1, 2, 0][i] ?? 0,
    });
    const found = detect(txs, [card()]);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ merchant: "SPOTIFY", occurrences: 6, confidence: "high" });
  });

  test("a price rise is one series with one recorded price change", () => {
    const txs = repeat({
      accountId: "card",
      description: "NETFLIX.COM",
      from: "2026-05-05",
      count: 8,
      interval: "monthly",
      amount: (i) => (i < 5 ? -16.49 : -18.99),
    });
    const found = detect(txs, [card()]);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ amount: 1899, amountKind: "fixed", confidence: "high" });
    expect(found[0]?.priceChanges).toEqual([
      { date: "2026-10-05", oldAmount: 1649, newAmount: 1899 },
    ]);
  });

  test("a large price rise is still one series, not two", () => {
    const txs = repeat({
      accountId: "card",
      description: "CRAVE",
      from: "2026-04-10",
      count: 9,
      interval: "monthly",
      amount: (i) => (i < 6 ? -9.99 : -14.99),
    });
    const found = detect(txs, [card()]);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ amount: 1499, occurrences: 9, confidence: "high" });
    expect(found[0]?.priceChanges).toHaveLength(1);
  });

  test("exchange-rate wobble on a foreign subscription is not a price change", () => {
    const amounts = [-27.41, -27.63, -27.12, -27.88, -27.5, -27.71];
    const txs = repeat({
      accountId: "card",
      description: "OPENAI *CHATGPT SUBSCR",
      from: "2026-07-03",
      count: 6,
      interval: "monthly",
      amount: (i) => amounts[i] ?? -27.5,
    });
    const found = detect(txs, [card()]);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ amountKind: "fixed", confidence: "high", priceChanges: [] });
  });

  test("two subscriptions at one merchant are two series", () => {
    const basic = repeat({
      accountId: "card",
      description: "APPLE.COM/BILL",
      amount: -3.99,
      from: "2026-06-04",
      count: 7,
      interval: "monthly",
    });
    const music = repeat({
      accountId: "card",
      description: "APPLE.COM/BILL",
      amount: -10.99,
      from: "2026-06-19",
      count: 6,
      interval: "monthly",
    });
    const found = detect([...basic, ...music], [card()]);
    expect(found.map((s) => [s.amount, s.interval, s.occurrences, s.confidence])).toEqual([
      [399, "monthly", 7, "high"],
      [1099, "monthly", 6, "high"],
    ]);
  });

  test("irregular purchases at one merchant are not a series", () => {
    const dates = ["2026-08-02", "2026-08-19", "2026-09-27", "2026-10-03", "2026-11-21"];
    const amounts = [-4.5, -12.8, -6.25, -9.1, -3.75];
    const txs = dates.map((date, i) =>
      tx({
        accountId: "card",
        date,
        amount: amounts[i] ?? -5,
        description: "TIM HORTONS #1234 TORONTO ON",
      }),
    );
    expect(detect(txs, [card()])).toEqual([]);
  });

  test("a variable utility bill is one low-confidence bill", () => {
    const amounts = [-82.1, -131.4, -64.9, -118.3, -97.2, -143.8];
    const txs = repeat({
      accountId: "chq",
      description: "PREAUTHORIZED DEBIT ENBRIDGE GAS",
      from: "2026-07-15",
      count: 6,
      interval: "monthly",
      amount: (i) => amounts[i] ?? -100,
    });
    const found = detect(txs, [chq()]);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({
      merchant: "ENBRIDGE",
      kind: "bill",
      amountKind: "variable",
      confidence: "low",
      amount: 14380,
      priceChanges: [],
    });
  });

  test("a series with one missed month is found, with low confidence", () => {
    const txs = repeat({
      accountId: "card",
      description: "DUOLINGO",
      amount: -9.99,
      from: "2026-06-08",
      count: 7,
      interval: "monthly",
      skip: [3],
    });
    expect(detect(txs, [card()])[0]).toMatchObject({ occurrences: 6, confidence: "low" });
  });

  test("unknown merchants are classified as bills by the way they are paid", () => {
    const rent = repeat({
      accountId: "chq",
      description: "INTERNET BANKING E-TRANSFER 105012345678 JORDAN LEE",
      amount: -1850,
      from: "2026-08-01",
      count: 5,
      interval: "monthly",
    });
    const magazine = repeat({
      accountId: "card",
      description: "THE WALRUS MAGAZINE",
      amount: -8,
      from: "2026-08-12",
      count: 4,
      interval: "monthly",
    });
    const kinds = Object.fromEntries(
      detect([...rent, ...magazine], [chq(), card()]).map((s) => [s.merchant, s.kind]),
    );
    expect(kinds).toEqual({
      "E-TRANSFER JORDAN LEE": "bill",
      "THE WALRUS MAGAZINE": "subscription",
    });
  });
});

describe("habits that look like subscriptions", () => {
  const monthly = (description: string, category: string | null) =>
    repeat({
      accountId: "card",
      description,
      amount: -12,
      from: "2026-05-05",
      count: 8,
      interval: "monthly",
    }).map((t) => ({ ...t, category }));

  test("the same meal on the same day each month is proposed, not counted", () => {
    expect(detect(monthly("CORNER BURGER BAR", "FOOD_AND_DRINK"), [card()])).toMatchObject([
      { kind: "subscription", confidence: "low" },
    ]);
  });

  test("the same charge with no such category is trusted as before", () => {
    expect(detect(monthly("CORNER BURGER BAR", null), [card()])).toMatchObject([
      { confidence: "high" },
    ]);
    expect(detect(monthly("CLOUD BACKUP CO", "GENERAL_SERVICES"), [card()])).toMatchObject([
      { confidence: "high" },
    ]);
  });
});

describe("the known-merchant list", () => {
  test("one yearly charge from a known merchant is proposed with low confidence", () => {
    const txs = [
      tx({
        accountId: "card",
        date: "2026-09-14",
        amount: -65,
        description: "COSTCO MEMBERSHIP RENEWAL",
      }),
    ];
    expect(detect(txs, [card()])).toEqual([
      expect.objectContaining({
        merchant: "COSTCO MEMBERSHIP",
        interval: "yearly",
        confidence: "low",
        occurrences: 1,
        nextDate: "2027-09-14",
        kind: "subscription",
      }),
    ]);
  });

  test("one charge from an unknown merchant is not proposed", () => {
    const txs = [
      tx({ accountId: "card", date: "2026-09-14", amount: -65, description: "ACME ANNUAL PLAN" }),
    ];
    expect(detect(txs, [card()])).toEqual([]);
  });

  test("two monthly charges from a known merchant are proposed, not trusted", () => {
    const txs = repeat({
      accountId: "card",
      description: "NETFLIX.COM",
      amount: -16.49,
      from: "2026-11-01",
      count: 2,
      interval: "monthly",
    });
    expect(detect(txs, [card()])[0]).toMatchObject({ merchant: "NETFLIX", confidence: "low" });
  });

  test("a known merchant whose next charge never came is dropped", () => {
    const txs = [
      tx({ accountId: "card", date: "2026-08-01", amount: -16.49, description: "NETFLIX.COM" }),
    ];
    expect(detect(txs, [card()])).toEqual([]);
  });
});

describe("every two months", () => {
  test("charges 61 days apart are a two-monthly bill, half a charge a month", () => {
    const txs = [0, 1, 2, 3, 4].map((i) =>
      tx({
        accountId: "chq",
        date: addDays("2026-04-07", 61 * i),
        amount: -180,
        description: "BC HYDRO",
      }),
    );
    const [series, ...rest] = detect(txs, [chq()]);
    expect(rest).toEqual([]);
    expect(series).toMatchObject({
      merchant: "BC HYDRO",
      kind: "bill",
      interval: "bimonthly",
      lastDate: "2026-12-07",
      nextDate: "2027-02-07",
      confidence: "high",
      ended: false,
    });
    expect(series && monthlyAmount(series)).toBe(9000);
  });

  test("six charges 14 days apart are still every two weeks", () => {
    const txs = repeat({
      accountId: "chq",
      description: "GOODLIFE FITNESS",
      amount: -32.99,
      from: "2026-09-02",
      count: 6,
      interval: "biweekly",
    });
    expect(detect(txs, [chq()]).map((s) => s.interval)).toEqual(["biweekly"]);
  });

  test("a monthly bill or pay that missed the month before its latest is still monthly", () => {
    const bill = repeat({
      accountId: "chq",
      description: "INTACT INSURANCE",
      amount: -142.33,
      from: "2026-06-25",
      count: 6,
      interval: "monthly",
      skip: [4],
    });
    const pay = repeat({
      accountId: "chq",
      description: "PAYROLL ACME WIDGETS",
      amount: 2400,
      from: "2026-06-26",
      count: 6,
      interval: "monthly",
      skip: [4],
    });
    expect(detect([...bill, ...pay], [chq()]).map((s) => [s.direction, s.interval])).toEqual([
      ["outflow", "monthly"],
      ["income", "monthly"],
    ]);
  });

  test("one BC Hydro bill seven weeks ago is proposed, due two months after it", () => {
    const txs = [
      tx({ accountId: "chq", date: "2026-10-21", amount: -212.4, description: "BC HYDRO" }),
    ];
    expect(detect(txs, [chq()])).toEqual([
      expect.objectContaining({
        merchant: "BC HYDRO",
        interval: "bimonthly",
        nextDate: "2026-12-21",
        confidence: "low",
      }),
    ]);
  });
});

describe("income", () => {
  test("fortnightly pay is an income series with the next payday", () => {
    const txs = repeat({
      accountId: "chq",
      description: "PAYROLL DEPOSIT ACME WIDGETS LTD",
      amount: 2150.37,
      from: "2026-09-18",
      count: 6,
      interval: "biweekly",
    });
    expect(detect(txs, [chq()])).toEqual([
      expect.objectContaining({
        merchant: "ACME WIDGETS LTD",
        direction: "income",
        kind: "income",
        interval: "biweekly",
        amount: 215037,
        confidence: "high",
        lastDate: "2026-11-27",
        nextDate: "2026-12-11",
      }),
    ]);
  });

  test("pay seen only twice is low confidence", () => {
    const txs = repeat({
      accountId: "chq",
      description: "PAYROLL DEPOSIT ACME WIDGETS LTD",
      amount: 2150.37,
      from: "2026-11-13",
      count: 2,
      interval: "biweekly",
    });
    expect(detect(txs, [chq()])[0]).toMatchObject({ direction: "income", confidence: "low" });
  });

  test("regular refunds on a credit card are not income", () => {
    const txs = repeat({
      accountId: "card",
      description: "AMAZON.CA REFUND",
      amount: 25,
      from: "2026-08-10",
      count: 4,
      interval: "monthly",
    });
    expect(detect(txs, [card()])).toEqual([]);
  });

  test("a refund that repeats into chequing is not income", () => {
    const refunds = repeat({
      accountId: "chq",
      description: "UNITED AIRLINES REFUND",
      amount: 500,
      from: "2026-06-10",
      count: 6,
      interval: "monthly",
    });
    expect(detect(refunds, [chq()])).toEqual([]);
    // Pay with an ordinary description is still found.
    const pay = repeat({
      accountId: "chq",
      description: "ACH ELECTRONIC CREDIT GUSTO PAY",
      amount: 2400,
      from: "2026-06-12",
      count: 6,
      interval: "monthly",
    });
    expect(detect([...refunds, ...pay], [chq()])).toMatchObject([{ kind: "income" }]);
  });

  test("deposits into a savings account are not income", () => {
    const txs = repeat({
      accountId: "sav",
      description: "INTEREST",
      amount: 4.12,
      from: "2026-08-31",
      count: 4,
      interval: "monthly",
    });
    expect(detect(txs, [savings()])).toEqual([]);
  });
});

describe("transfers", () => {
  test("a credit card payment between spending accounts is not a series", () => {
    const accounts = [chq(), card()];
    const txs = withTransfers(
      [
        ...repeat({
          accountId: "chq",
          description: "PAYMENT TO VISA",
          amount: -900,
          from: "2026-08-20",
          count: 4,
          interval: "monthly",
        }),
        ...repeat({
          accountId: "card",
          description: "PAYMENT THANK YOU",
          amount: 900,
          from: "2026-08-21",
          count: 4,
          interval: "monthly",
        }),
      ],
      accounts,
    );
    expect(detect(txs, accounts)).toEqual([]);
  });

  test("a monthly transfer to an investment account is a saving", () => {
    const accounts = [chq(), broker()];
    const txs = withTransfers(
      [
        ...repeat({
          accountId: "chq",
          description: "INTERNET TRANSFER 000000123456",
          amount: -500,
          from: "2026-08-15",
          count: 4,
          interval: "monthly",
        }),
        ...repeat({
          accountId: "broker",
          description: "DEPOSIT",
          amount: 500,
          from: "2026-08-16",
          count: 4,
          interval: "monthly",
        }),
      ],
      accounts,
    );
    expect(detect(txs, accounts)).toEqual([
      expect.objectContaining({
        accountId: "chq",
        merchant: "TRANSFER TO QUESTRADE TFSA",
        direction: "saving",
        kind: "saving",
        interval: "monthly",
        amount: 50000,
        confidence: "high",
      }),
    ]);
  });

  test("a regular payment into a loan account is a bill", () => {
    const accounts = [chq(), loan()];
    const txs = withTransfers(
      [
        ...repeat({
          accountId: "chq",
          description: "LOAN PAYMENT",
          amount: -412.5,
          from: "2026-08-01",
          count: 4,
          interval: "monthly",
        }),
        ...repeat({
          accountId: "loan",
          description: "PAYMENT RECEIVED",
          amount: 412.5,
          from: "2026-08-01",
          count: 4,
          interval: "monthly",
        }),
      ],
      accounts,
    );
    expect(detect(txs, accounts)[0]).toMatchObject({ kind: "bill", direction: "saving" });
  });

  test("money moved back from savings to chequing is neither income nor a saving", () => {
    const accounts = [chq(), savings()];
    const txs = withTransfers(
      [
        ...repeat({
          accountId: "sav",
          description: "TRANSFER OUT",
          amount: -300,
          from: "2026-08-05",
          count: 4,
          interval: "monthly",
        }),
        ...repeat({
          accountId: "chq",
          description: "TRANSFER IN",
          amount: 300,
          from: "2026-08-05",
          count: 4,
          interval: "monthly",
        }),
      ],
      accounts,
    );
    expect(detect(txs, accounts)).toEqual([]);
  });

  test("an unpaired regular payment to a known brokerage is a saving", () => {
    // The brokerage account is not connected, so there is no inflow to pair with.
    const txs = repeat({
      accountId: "chq",
      description: "INTERNET BANKING INTERNET BILL PAY 000000456789 QUESTRADE",
      amount: -250,
      from: "2026-08-10",
      count: 4,
      interval: "monthly",
    });
    expect(detect(txs, [chq()])[0]).toMatchObject({
      merchant: "QUESTRADE",
      direction: "outflow",
      kind: "saving",
      confidence: "high",
    });
  });
});

describe("ended series", () => {
  test("a subscription whose last two charges never came is marked ended", () => {
    const txs = repeat({
      accountId: "card",
      description: "CRAVE",
      amount: -9.99,
      from: "2026-03-10",
      count: 6,
      interval: "monthly",
    });
    // Last charge 2026-08-10; by December two expected charges are long past.
    expect(detect(txs, [card()])[0]).toMatchObject({ lastDate: "2026-08-10", ended: true });
  });

  test("one late charge does not end a series", () => {
    const txs = repeat({
      accountId: "card",
      description: "CRAVE",
      amount: -9.99,
      from: "2026-06-01",
      count: 6,
      interval: "monthly",
    });
    // Last charge 2026-11-01; the December charge is eight days late.
    expect(detect(txs, [card()])[0]).toMatchObject({ lastDate: "2026-11-01", ended: false });
  });

  test("days Warren holds no history for do not end a series", () => {
    // The same Crave charges, last on 2026-08-10, from statements that end on
    // 2026-08-31. The September and October charges are missing only from days no
    // statement covers, so nothing says they never came.
    const txs = repeat({
      accountId: "card",
      description: "CRAVE",
      amount: -9.99,
      from: "2026-03-10",
      count: 6,
      interval: "monthly",
    });
    const imported = account("credit", { id: "card", historyThrough: "2026-08-31" });
    expect(detect(txs, [imported])[0]).toMatchObject({ lastDate: "2026-08-10", ended: false });
    // Once a statement covers October 15, five days past the second missed date:
    const later = account("credit", { id: "card", historyThrough: "2026-10-15" });
    expect(detect(txs, [later])[0]).toMatchObject({ ended: true });
  });

  test("a known merchant's single charge is still proposed while no history covers its next date", () => {
    // One Rogers charge on 2026-08-10, from a statement that ends on 2026-08-31.
    const txs = [tx({ accountId: "card", date: "2026-08-10", amount: -85, description: "ROGERS" })];
    expect(detect(txs, [card()])).toEqual([]);
    const imported = account("credit", { id: "card", historyThrough: "2026-08-31" });
    expect(detect(txs, [imported]).map((s) => [s.merchant, s.ended])).toEqual([["ROGERS", false]]);
  });
});

describe("determinism", () => {
  test("the order of the input does not change the result", () => {
    const txs = [
      ...repeat({
        accountId: "card",
        description: "NETFLIX.COM",
        amount: -16.49,
        from: "2026-07-05",
        count: 6,
        interval: "monthly",
      }),
      ...repeat({
        accountId: "card",
        description: "SPOTIFY",
        amount: -11.99,
        from: "2026-07-09",
        count: 6,
        interval: "monthly",
      }),
      ...repeat({
        accountId: "chq",
        description: "PAYROLL DEPOSIT ACME WIDGETS LTD",
        amount: 2150.37,
        from: "2026-09-18",
        count: 6,
        interval: "biweekly",
      }),
    ];
    const accounts = [chq(), card()];
    const forwards = detect(txs, accounts);
    const backwards = detect([...txs].reverse(), accounts);
    expect(backwards).toEqual(forwards);
    expect(forwards).toHaveLength(3);
  });

  test("transactions in accounts the user does not have are ignored", () => {
    const txs = repeat({
      accountId: "ghost",
      description: "NETFLIX.COM",
      amount: -16.49,
      from: "2026-07-05",
      count: 6,
      interval: "monthly",
    });
    expect(detect(txs, [card()])).toEqual([]);
  });
});

describe("fixed or variable amounts", () => {
  const monthly = (amounts: number[]) =>
    detect(
      repeat({
        accountId: "card",
        description: "SOME SERVICE",
        from: "2026-01-06",
        count: amounts.length,
        interval: "monthly",
        amount: (i) => -(amounts[i] ?? 0),
      }),
      [card()],
      "2026-12-09",
    )[0];

  test("the very charge that raises the price by 15% or more keeps the series fixed", () => {
    // The newest charge is the first at the new price.
    const series = monthly([
      16.49, 16.49, 16.49, 16.49, 16.49, 16.49, 16.49, 16.49, 16.49, 16.49, 16.49, 19.99,
    ]);
    expect(series).toMatchObject({ amountKind: "fixed", confidence: "high", amount: 1999 });
    expect(series?.priceChanges).toEqual([
      { date: "2026-12-06", oldAmount: 1649, newAmount: 1999 },
    ]);
  });

  test("two price rises in a year are still fixed", () => {
    const series = monthly([10, 10, 10, 10, 12, 12, 12, 12, 15, 15, 15, 15]);
    expect(series).toMatchObject({ amountKind: "fixed", confidence: "high" });
    expect(series?.priceChanges).toHaveLength(2);
  });

  test("a bill that moves within 15% counts as fixed", () => {
    expect(monthly([95, 102, 110, 98, 105, 99, 101, 97, 104, 100, 96, 103])).toMatchObject({
      amountKind: "fixed",
      priceChanges: [],
    });
  });

  test("a bill that is different every time is variable", () => {
    expect(monthly([82, 131, 65, 118, 97, 144, 70, 125, 60, 139, 88, 150])).toMatchObject({
      amountKind: "variable",
      confidence: "low",
      priceChanges: [],
    });
  });
});

describe("telling a schedule from coincidence", () => {
  test("a subscription is found among one-off purchases at the same merchant", () => {
    const subscription = repeat({
      accountId: "card",
      description: "APPLE.COM/BILL",
      amount: -3.99,
      from: "2026-06-04",
      count: 7,
      interval: "monthly",
    });
    const oneOffs = [
      tx({ accountId: "card", date: "2026-07-21", amount: -1.39, description: "APPLE.COM/BILL" }),
      tx({ accountId: "card", date: "2026-09-02", amount: -24.99, description: "APPLE.COM/BILL" }),
      tx({ accountId: "card", date: "2026-11-14", amount: -6.99, description: "APPLE.COM/BILL" }),
    ];
    const found = detect([...subscription, ...oneOffs], [card()]);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ amount: 399, occurrences: 7, confidence: "high" });
    expect(found[0]?.transactionIds).toEqual(subscription.map((t) => t.id));
  });

  test("the same coffee order on scattered days is not a subscription", () => {
    // Identical amounts, and the last three visits happen to be a week apart.
    const dates = [
      "2026-09-01",
      "2026-09-03",
      "2026-09-04",
      "2026-09-10",
      "2026-09-12",
      "2026-09-19",
      "2026-09-22",
      "2026-09-30",
      "2026-10-02",
      "2026-10-09",
      "2026-10-13",
      "2026-10-15",
      "2026-10-21",
      "2026-10-27",
      "2026-11-03",
      "2026-11-05",
      "2026-11-11",
      "2026-11-13",
      "2026-11-18",
      "2026-11-25",
      "2026-12-02",
    ];
    const txs = dates.map((date) =>
      tx({ accountId: "card", date, amount: -5.25, description: "TIM HORTONS #1234 TORONTO ON" }),
    );
    expect(detect(txs, [card()])).toEqual([]);
  });

  test("a subscription that restarts after a long pause is found again", () => {
    const before = repeat({
      accountId: "card",
      description: "CRAVE",
      amount: -9.99,
      from: "2025-06-10",
      count: 6,
      interval: "monthly",
    });
    const after = repeat({
      accountId: "card",
      description: "CRAVE",
      amount: -9.99,
      from: "2026-09-10",
      count: 3,
      interval: "monthly",
    });
    const found = detect([...before, ...after], [card()]);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ occurrences: 3, lastDate: "2026-11-10", ended: false });
  });
});

describe("the first charge at a new price", () => {
  test("an unrelated purchase near the due date is not taken for a price change", () => {
    const subscription = repeat({
      accountId: "card",
      description: "APPLE.COM/BILL",
      amount: -3.99,
      from: "2026-06-04",
      count: 6,
      interval: "monthly",
    });
    // Last subscription charge 2026-11-04. A $24.99 purchase lands on 2026-12-05,
    // a day after the next charge is due, before that charge has posted.
    const purchase = tx({
      accountId: "card",
      date: "2026-12-05",
      amount: -24.99,
      description: "APPLE.COM/BILL",
    });
    const found = detect([...subscription, purchase], [card()]);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ amount: 399, lastDate: "2026-11-04", priceChanges: [] });
  });

  test("a rise within bounds on the due date is taken as the same subscription", () => {
    const txs = repeat({
      accountId: "card",
      description: "SPOTIFY",
      from: "2026-06-09",
      count: 7,
      interval: "monthly",
      amount: (i) => (i < 6 ? -11.99 : -14.99),
    });
    const found = detect(txs, [card()]);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ amount: 1499, occurrences: 7, lastDate: "2026-12-09" });
    expect(found[0]?.priceChanges).toEqual([
      { date: "2026-12-09", oldAmount: 1199, newAmount: 1499 },
    ]);
  });
});

describe("findPriceChanges, the rule shared with every client", () => {
  const monthly = (sizes: number[]) =>
    sizes.map((size, i) => ({ date: `2026-${String(i + 1).padStart(2, "0")}-05`, amount: -size }));

  test("a rise on a steady charge is one change, from the old price to the new", () => {
    expect(findPriceChanges(monthly([1699, 1699, 1699, 1899, 1899]))).toEqual([
      { date: "2026-04-05", oldAmount: 1699, newAmount: 1899 },
    ]);
  });

  test("drift within the tolerance, or a charge that moves every time, is no change", () => {
    expect(findPriceChanges(monthly([2741, 2763, 2718, 2755, 2749, 2760]))).toEqual([]);
    expect(findPriceChanges(monthly([8000, 8600, 7900, 8500, 7800, 8700]))).toEqual([]);
    expect(findPriceChanges([])).toEqual([]);
  });
});
