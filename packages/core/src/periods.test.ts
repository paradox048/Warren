import { describe, expect, test } from "vitest";
import { MissingRateError, type FxRate } from "./fx";
import type { Account, Transaction } from "./model";
import { keptByPeriod, usualPace } from "./periods";

const base: Account = {
  id: "chq",
  connectionId: null,
  name: "Chequing",
  type: "chequing",
  registeredType: "none",
  currency: "CAD",
  balance: 0,
  balanceAsOf: null,
  isSpending: true,
};
const chequing = base;
const card: Account = { ...base, id: "card", name: "Visa", type: "credit" };
const savings: Account = {
  ...base,
  id: "sav",
  name: "Savings",
  type: "savings",
  isSpending: false,
};
const accounts = [chequing, card, savings];

let n = 0;
function t(
  accountId: string,
  date: string,
  amount: number,
  extra: Partial<Transaction> = {},
): Transaction {
  n += 1;
  return {
    id: `t${n}`,
    accountId,
    date,
    amount,
    currency: "CAD",
    description: "X",
    merchant: "X",
    category: null,
    source: "import",
    providerId: null,
    transferPairId: null,
    seriesId: null,
    ...extra,
  };
}
const pay = (date: string) => t("chq", date, 240000, { seriesId: "pay" });
const TODAY = "2026-12-09";
/** Every account's history is complete through today, unless a test says otherwise. */
const upToDate = (list: Account[]) => list.map((a) => ({ ...a, historyThrough: TODAY }));
const input = (
  transactions: Transaction[],
  rates: FxRate[] = [],
  list: Account[] = upToDate(accounts),
) => ({
  transactions,
  accounts: list,
  rates,
  incomeSeriesId: "pay",
  today: TODAY,
});

describe("keptByPeriod", () => {
  test("a period is one pay up to, but not including, the next", () => {
    const result = keptByPeriod(
      input([
        t("chq", "2026-10-01", -100),
        t("card", "2026-10-01", -100), // history begins before the first period
        pay("2026-10-30"),
        t("chq", "2026-11-02", -50000),
        t("card", "2026-11-05", -30000),
        t("chq", "2026-11-12", -20000),
        pay("2026-11-13"), // belongs to the next period
        t("chq", "2026-11-20", -10000),
        pay("2026-11-27"),
      ]),
    );
    expect(result).toEqual([
      { start: "2026-10-30", end: "2026-11-13", moneyIn: 240000, moneyOut: 100000, kept: 140000 },
      { start: "2026-11-13", end: "2026-11-27", moneyIn: 240000, moneyOut: 10000, kept: 230000 },
    ]);
  });

  test("a card payment between two spending accounts is neither in nor out", () => {
    const result = keptByPeriod(
      input([
        t("chq", "2026-10-01", -100),
        t("card", "2026-10-01", -100),
        pay("2026-11-13"),
        t("card", "2026-11-15", -40000),
        t("chq", "2026-11-20", -40000, { transferPairId: "p1" }),
        t("card", "2026-11-21", 40000, { transferPairId: "p1" }),
        pay("2026-11-27"),
      ]),
    );
    expect(result).toEqual([
      { start: "2026-11-13", end: "2026-11-27", moneyIn: 240000, moneyOut: 40000, kept: 200000 },
    ]);
  });

  test("a regular saving leaves the spending accounts, so it counts as money out", () => {
    const result = keptByPeriod(
      input([
        t("chq", "2026-10-01", -100),
        t("card", "2026-10-01", -100),
        pay("2026-11-13"),
        t("chq", "2026-11-15", -60000, { transferPairId: "p2", seriesId: "tfsa" }),
        t("sav", "2026-11-15", 60000, { transferPairId: "p2" }),
        pay("2026-11-27"),
      ]),
    );
    expect(result[0]).toMatchObject({ moneyOut: 60000, kept: 180000 });
  });

  test("a period can keep nothing or go negative, and is still reported", () => {
    const result = keptByPeriod(
      input([
        t("chq", "2026-10-01", -100),
        t("card", "2026-10-01", -100),
        pay("2026-11-13"),
        t("chq", "2026-11-14", -300000),
        pay("2026-11-27"),
      ]),
    );
    expect(result[0]?.kept).toBe(-60000);
  });

  test("a period that starts before an account's history is not reported", () => {
    const result = keptByPeriod(
      input([
        pay("2026-10-30"),
        pay("2026-11-13"),
        t("card", "2026-11-10", -5000), // the card's history starts mid-period
        pay("2026-11-27"),
      ]),
    );
    expect(result.map((p) => p.start)).toEqual(["2026-11-13"]);
  });

  test("the current, unfinished period is not reported", () => {
    const result = keptByPeriod(
      input([
        t("chq", "2026-10-01", -100),
        t("card", "2026-10-01", -100),
        pay("2026-11-27"),
        t("chq", "2026-12-01", -500),
      ]),
    );
    expect(result).toEqual([]);
  });

  test("at most six periods, the most recent ones", () => {
    const pays = [
      "08-07",
      "08-21",
      "09-04",
      "09-18",
      "10-02",
      "10-16",
      "10-30",
      "11-13",
      "11-27",
    ].map((d) => pay(`2026-${d}`));
    const result = keptByPeriod(
      input([t("chq", "2026-08-01", -100), t("card", "2026-08-01", -100), ...pays]),
    );
    expect(result).toHaveLength(6);
    expect(result[0]?.start).toBe("2026-09-04");
    expect(result.at(-1)?.end).toBe("2026-11-27");
  });

  test("without regular income there are no pay periods", () => {
    const result = keptByPeriod({ ...input([t("chq", "2026-11-01", -100)]), incomeSeriesId: null });
    expect(result).toEqual([]);
  });

  test("accounts that are not spending accounts are ignored", () => {
    const result = keptByPeriod(
      input([
        t("chq", "2026-10-01", -100),
        t("card", "2026-10-01", -100),
        pay("2026-11-13"),
        t("sav", "2026-11-15", -99999),
        pay("2026-11-27"),
      ]),
    );
    expect(result[0]?.moneyOut).toBe(0);
  });

  test("a foreign-currency charge is converted at that day's rate", () => {
    const rates: FxRate[] = [{ date: "2026-11-01", from: "USD", to: "CAD", rate: 1.4 }];
    const result = keptByPeriod(
      input(
        [
          t("chq", "2026-10-01", -100),
          t("card", "2026-10-01", -100),
          pay("2026-11-13"),
          t("card", "2026-11-15", -10000, { currency: "USD" }),
          pay("2026-11-27"),
        ],
        rates,
      ),
    );
    expect(result[0]?.moneyOut).toBe(14000);
  });
});

describe("keptByPeriod and how far each account's history reaches", () => {
  const fortnights = [
    t("chq", "2026-09-01", -100),
    pay("2026-10-02"),
    pay("2026-10-16"),
    pay("2026-10-30"),
    pay("2026-11-13"),
    pay("2026-11-27"),
  ];
  const starts = (transactions: Transaction[], list: Account[]) =>
    keptByPeriod(input(transactions, [], list)).map((p) => p.start);
  const current: Account = { ...chequing, historyThrough: TODAY };
  /** The card with its history known complete through a day: by a sync or by a statement. */
  const through = (date: string | null): Account => ({ ...card, historyThrough: date });

  test("a spending account with no transactions means no period is shown", () => {
    expect(starts(fortnights, [current, through(TODAY)])).toEqual([]);
  });

  test("a period after an account's history ends is not shown", () => {
    // The card came from a statement that stops on 2026-10-20, mid-period.
    const transactions = [
      ...fortnights,
      t("card", "2026-09-01", -100),
      t("card", "2026-10-20", -5000),
    ];
    expect(starts(transactions, [current, card])).toEqual(["2026-10-02"]);
    expect(starts(transactions, [current, through(null)])).toEqual(["2026-10-02"]);
    expect(starts(transactions, [current, through("2026-10-20")])).toEqual(["2026-10-02"]);
  });

  test("a balance typed in by hand does not stretch an account's history", () => {
    // The card was added by hand today, and its statement stops on 2026-11-20. The
    // period from 2026-11-13 is missing a week of card spending, so it is not shown.
    const transactions = [
      ...fortnights,
      t("card", "2026-09-01", -100),
      t("card", "2026-11-20", -5000),
    ];
    const shown = ["2026-10-02", "2026-10-16", "2026-10-30"];
    expect(starts(transactions, [current, { ...card, balanceAsOf: TODAY }])).toEqual(shown);
    // A sync that looked at the card today does cover it: the provider had nothing newer.
    expect(starts(transactions, [current, through(TODAY)])).toEqual([...shown, "2026-11-13"]);
  });

  test("a balance typed in on a connected account does not stretch its history either", () => {
    // The card's connection last synced on 2026-11-20 and then broke. The user typed
    // today's balance in. Nothing after 2026-11-20 is known to be complete.
    const transactions = [
      ...fortnights,
      t("card", "2026-09-01", -100),
      t("card", "2026-11-18", -5000),
    ];
    const broken: Account = {
      ...card,
      connectionId: "bank",
      balanceAsOf: TODAY,
      historyThrough: "2026-11-20",
    };
    expect(starts(transactions, [current, broken])).toEqual([
      "2026-10-02",
      "2026-10-16",
      "2026-10-30",
    ]);
  });

  test("a statement-only account with a quiet week is covered to the end of its statement", () => {
    // No connection anywhere. The card's statement ran to 2026-11-30 and its last
    // purchase was on 2026-11-18: the quiet days after it are known, not missing.
    const transactions = [
      ...fortnights,
      t("card", "2026-09-01", -100),
      t("card", "2026-11-18", -5000),
    ];
    const imported: Account = { ...card, connectionId: null, historyThrough: "2026-11-30" };
    expect(starts(transactions, [current, imported])).toEqual([
      "2026-10-02",
      "2026-10-16",
      "2026-10-30",
      "2026-11-13",
    ]);
    // The same account before that statement: the newest period is held back.
    expect(starts(transactions, [current, card])).toEqual([
      "2026-10-02",
      "2026-10-16",
      "2026-10-30",
    ]);
  });

  test("history known through an earlier day never shortens what the transactions show", () => {
    const transactions = [
      ...fortnights,
      t("card", "2026-09-01", -100),
      t("card", "2026-11-26", -5000),
    ];
    expect(starts(transactions, [current, through("2026-10-01")])).toHaveLength(4);
  });

  test("an account known to be complete and empty does not hide any period", () => {
    const transactions = [
      pay("2026-10-02"),
      pay("2026-10-16"),
      pay("2026-10-30"),
      pay("2026-11-13"),
      pay("2026-11-27"),
      t("chq", "2026-11-20", -5000),
    ];
    const current = { ...chequing, historyFrom: "2026-10-01", historyThrough: TODAY };
    // A second card the bank reports with nothing on it, as far back as it was asked.
    const unused = { ...card, historyFrom: "2026-10-01", historyThrough: TODAY };
    expect(starts(transactions, [current, unused]).length).toBeGreaterThan(0);
    // With no stretch recorded, an account with no transactions proves nothing.
    expect(starts(transactions, [current, { ...card }])).toEqual([]);
  });

  test("a recorded stretch is the whole of an account's history: a hole before it is not covered", () => {
    // September's card statement was imported earlier. Then only 2026-12-01 to 2026-12-09
    // was imported: October and November were never held, whatever the first and last
    // transactions suggest.
    const transactions = [
      ...fortnights,
      pay("2026-12-04"),
      t("card", "2026-09-03", -100),
      t("card", "2026-09-28", -100),
      t("card", "2026-12-02", -5000),
    ];
    const gap: Account & { historyFrom: string } = {
      ...card,
      historyFrom: "2026-12-01",
      historyThrough: "2026-12-09",
    };
    expect(starts(transactions, [current, gap])).toEqual([]);
    // With the months between imported as well, the stretches join into one.
    const joined = { ...gap, historyFrom: "2026-09-01" };
    expect(starts(transactions, [current, joined])).toEqual([
      "2026-10-02",
      "2026-10-16",
      "2026-10-30",
      "2026-11-13",
      "2026-11-27",
    ]);
  });

  test("a recorded stretch that stops before the last transaction is not stretched by it", () => {
    // September was imported, then a file for December that does not join it. The
    // newest stretch on record is still September's.
    const transactions = [
      ...fortnights,
      t("card", "2026-09-03", -100),
      t("card", "2026-12-02", -5000),
    ];
    const september = { ...card, historyFrom: "2026-09-01", historyThrough: "2026-09-30" };
    expect(starts(transactions, [current, september])).toEqual([]);
  });

  test("a recorded stretch counts from its first day, before the account's first transaction", () => {
    // The statement says it covers 2026-10-01 onwards; the first card purchase is later.
    const transactions = [...fortnights, t("card", "2026-10-20", -5000)];
    const stated = { ...card, historyFrom: "2026-10-01", historyThrough: TODAY };
    expect(starts(transactions, [current, stated])).toEqual([
      "2026-10-02",
      "2026-10-16",
      "2026-10-30",
      "2026-11-13",
    ]);
    expect(starts(transactions, [current, through(TODAY)])).toEqual(["2026-10-30", "2026-11-13"]);
  });

  test("history said to be complete after today is read as complete through today", () => {
    const transactions = [...fortnights, t("card", "2026-09-01", -100)];
    const early = keptByPeriod({
      ...input(
        transactions,
        [],
        [{ ...chequing, historyThrough: "2026-12-31" }, through("2026-12-31")],
      ),
      today: "2026-11-20",
    });
    // On 2026-11-20 the period from 2026-11-13 is still running, and is not reported.
    expect(early.map((p) => p.start)).toEqual(["2026-10-02", "2026-10-16", "2026-10-30"]);
  });

  test("a period is shown when history reaches its last day, the day before the next pay", () => {
    const transactions = [...fortnights, t("card", "2026-09-01", -100)];
    const shownWith = (date: string) => starts(transactions, [current, through(date)]);
    expect(shownWith("2026-10-29")).toEqual(["2026-10-02", "2026-10-16"]);
    expect(shownWith("2026-10-28")).toEqual(["2026-10-02"]);
  });

  test("an account with no recent activity is covered up to the day its history is known through", () => {
    const transactions = [...fortnights, t("card", "2026-09-01", -100)];
    expect(starts(transactions, [current, through(TODAY)])).toEqual([
      "2026-10-02",
      "2026-10-16",
      "2026-10-30",
      "2026-11-13",
    ]);
  });

  test("the account the pay lands in is held to the same rule", () => {
    // Nothing says how far chequing's history runs, so it ends at the last pay, 2026-11-27.
    const transactions = [...fortnights, t("card", "2026-09-01", -100)];
    expect(starts(transactions, [chequing, through(TODAY)])).toHaveLength(4);
  });

  test("usual pace is worked out from covered periods only", () => {
    const transactions = [
      ...fortnights,
      t("card", "2026-09-01", -100),
      t("card", "2026-10-20", -5000),
    ];
    expect(usualPace(input(transactions, [], [current, card]))).toBeNull();
    expect(usualPace(input(transactions, [], [current, through(TODAY)]))).toMatchObject({
      periodsCompared: 4,
    });
  });

  test("usual pace says nothing when the period that just ended is not covered", () => {
    // Three early periods are covered, but the card stops on 2026-11-12: the period
    // from 2026-11-13 and the current one are both missing card spending.
    const transactions = [
      ...fortnights,
      t("card", "2026-09-01", -100),
      t("card", "2026-11-12", -5000),
    ];
    const list = [current, card];
    expect(starts(transactions, list)).toEqual(["2026-10-02", "2026-10-16", "2026-10-30"]);
    expect(usualPace(input(transactions, [], list))).toBeNull();
  });
});

describe("foreign-currency history older than the stored rates", () => {
  const rates: FxRate[] = [{ date: "2026-11-01", from: "USD", to: "CAD", rate: 1.4 }];
  const history = [
    t("chq", "2024-06-01", -100),
    t("card", "2024-06-01", -9900, { currency: "USD" }), // long before the first rate
    pay("2026-10-02"),
    t("card", "2026-10-05", -10000, { currency: "USD" }), // in a period, before the first rate
    pay("2026-10-16"),
    pay("2026-10-30"),
    pay("2026-11-13"),
    pay("2026-11-27"),
    t("card", "2026-12-01", -1000, { currency: "USD" }),
  ];

  test("kept uses the earliest rate instead of failing", () => {
    const result = keptByPeriod(input(history, rates));
    expect(result).toHaveLength(4);
    expect(result[0]).toMatchObject({ start: "2026-10-02", moneyOut: 14000 });
  });

  test("usual pace does not fail either", () => {
    expect(usualPace(input(history, rates))).toMatchObject({
      current: 1400,
      usual: 0,
      periodsCompared: 4,
    });
  });

  test("a currency with no rate at all is only a problem inside a reported period", () => {
    const old = t("card", "2024-06-02", -500, { currency: "EUR" });
    expect(keptByPeriod(input([...history, old], rates))).toHaveLength(4);
    expect(usualPace(input([...history, old], rates))).not.toBeNull();

    const recent = t("card", "2026-11-15", -500, { currency: "EUR" });
    expect(() => keptByPeriod(input([...history, recent], rates))).toThrow(MissingRateError);
  });
});

describe("usualPace", () => {
  // Four completed fortnights, then the current one starting 2026-11-27. Today is day 12.
  const history = (spends: number[]): Transaction[] => {
    const starts = ["2026-10-02", "2026-10-16", "2026-10-30", "2026-11-13"];
    return [
      t("chq", "2026-09-01", -100),
      t("card", "2026-09-01", -100),
      ...starts.flatMap((start, i) => [
        pay(start),
        t(
          "card",
          start.slice(0, 8) + String(Number(start.slice(8)) + 3).padStart(2, "0"),
          -(spends[i] as number),
        ),
      ]),
      pay("2026-11-27"),
    ];
  };

  test("compares this period with the median of recent ones at the same day", () => {
    const result = usualPace(
      input([...history([10000, 30000, 20000, 90000]), t("card", "2026-12-05", -15000)]),
    );
    expect(result).toEqual({
      periodStart: "2026-11-27",
      current: 15000,
      usual: 25000,
      periodsCompared: 4,
    });
  });

  test("spending later in a past period than today's day is not counted", () => {
    const transactions = [
      ...history([10000, 10000, 10000, 10000]),
      t("card", "2026-11-26", -50000),
    ]; // day 13 of its period
    expect(usualPace(input(transactions))?.usual).toBe(10000);
  });

  test("recurring charges and transfers are not day-to-day spending", () => {
    const transactions = [
      ...history([10000, 10000, 10000, 10000]),
      t("card", "2026-12-01", -1899, { seriesId: "netflix" }),
      t("chq", "2026-12-02", -60000, { transferPairId: "p9" }),
      t("card", "2026-12-03", -4200),
    ];
    expect(usualPace(input(transactions))?.current).toBe(4200);
  });

  test("needs three completed periods", () => {
    const transactions = [
      t("chq", "2026-09-01", -100),
      t("card", "2026-09-01", -100),
      pay("2026-10-30"),
      pay("2026-11-13"),
      pay("2026-11-27"),
    ];
    expect(usualPace(input(transactions))).toBeNull();
  });

  test("is null without regular income", () => {
    expect(usualPace({ ...input(history([1, 2, 3, 4])), incomeSeriesId: null })).toBeNull();
  });
});
