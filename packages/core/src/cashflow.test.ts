import { describe, expect, test } from "vitest";
import {
  hasArrived,
  headlineFor,
  outlookFor,
  projectCashFlow,
  shortfallAlert,
  upcomingOccurrences,
  type PostedTransaction,
} from "./cashflow";
import { addDays } from "./dates";
import type { FxRate } from "./fx";
import type { Account, RecurringSeries } from "./model";

const TODAY = "2026-12-09"; // a Wednesday

const chequing: Account = {
  id: "chq",
  connectionId: null,
  name: "Chequing",
  type: "chequing",
  registeredType: "none",
  currency: "CAD",
  balance: 300000,
  balanceAsOf: TODAY,
  isSpending: true,
};
const card: Account = { ...chequing, id: "card", name: "Visa", type: "credit", balance: -80000 };
const savings: Account = {
  ...chequing,
  id: "sav",
  name: "Savings",
  type: "savings",
  balance: 900000,
  isSpending: false,
};

let seq = 0;
function series(overrides: Partial<RecurringSeries>): RecurringSeries {
  seq += 1;
  return {
    id: `s${seq}`,
    accountId: "card",
    merchant: "NETFLIX",
    displayName: null,
    kind: "subscription",
    direction: "outflow",
    interval: "monthly",
    amount: 1899,
    currency: "CAD",
    amountKind: "fixed",
    confidence: "high",
    status: "active",
    confirmed: false,
    lastDate: "2026-11-20",
    nextDate: "2026-12-20",
    occurrences: 6,
    ...overrides,
  };
}
/** Fortnightly pay of $2,400, last paid 2026-11-27, so next due Friday 2026-12-11. */
const pay = (overrides: Partial<RecurringSeries> = {}) =>
  series({
    accountId: "chq",
    merchant: "ACME WIDGETS LTD",
    kind: "income",
    direction: "income",
    interval: "biweekly",
    amount: 240000,
    lastDate: "2026-11-27",
    nextDate: "2026-12-11",
    ...overrides,
  });

/** History held on each account since early in the year: long enough to have found any bill. */
const heldAll = (accounts: Account[]) => new Map(accounts.map((a) => [a.id, "2026-01-01"]));

function project(
  list: RecurringSeries[],
  accounts: Account[] = [chequing, card],
  today = TODAY,
  rates: FxRate[] = [],
) {
  return projectCashFlow({ accounts, series: list, rates, today, historyFrom: heldAll(accounts) });
}

describe("spendable now", () => {
  test("is chequing minus what is owed on the card", () => {
    expect(project([]).spendableNow).toBe(220000);
  });

  test("ignores accounts not flagged as spending", () => {
    expect(project([], [chequing, card, savings]).spendableNow).toBe(220000);
  });

  test("converts a USD spending account at the latest rate", () => {
    const usd: Account = { ...chequing, id: "usd", currency: "USD", balance: 100000 };
    const rates: FxRate[] = [{ date: "2026-12-08", from: "USD", to: "CAD", rate: 1.4 }];
    expect(project([], [chequing, usd], TODAY, rates).spendableNow).toBe(440000);
  });
});

describe("a normal pay cycle", () => {
  const netflix = series({ lastDate: "2026-11-10", nextDate: "2026-12-10" }); // due tomorrow
  const rent = series({
    accountId: "chq",
    merchant: "E-TRANSFER M PATEL",
    kind: "bill",
    amount: 195000,
    lastDate: "2026-12-01",
  }); // next 2027-01-01
  const spotify = series({ merchant: "SPOTIFY", amount: 1199, lastDate: "2026-11-14" }); // due 12-14, after payday
  const result = project([pay(), netflix, rent, spotify]);

  test("the horizon is the next payday", () => {
    expect(result).toMatchObject({ horizon: "2026-12-11", horizonReason: "payday" });
    expect(result.incomeSeriesId).toBe(result.lookAhead.find((i) => i.kind === "income")?.seriesId);
  });

  test("only charges before payday are committed", () => {
    expect(result.committed.map((c) => [c.label, c.date, c.amount])).toEqual([
      ["Netflix", "2026-12-10", -1899],
    ]);
    expect(result.committedTotal).toBe(1899);
    expect(result.leftToSpend).toBe(220000 - 1899);
  });

  test("the look-ahead lists thirty days in order with a running balance", () => {
    expect(result.lookAhead.map((i) => [i.date, i.label, i.amount, i.balanceAfter])).toEqual([
      ["2026-12-10", "Netflix", -1899, 218101],
      ["2026-12-11", "Acme Widgets Ltd", 240000, 458101],
      ["2026-12-14", "Spotify", -1199, 456902],
      ["2026-12-25", "Acme Widgets Ltd", 240000, 696902],
      ["2027-01-01", "E-Transfer M Patel", -195000, 501902],
    ]);
  });

  test("the lowest point and its date are reported", () => {
    expect(result).toMatchObject({
      lowestBalance: 218101,
      lowestBalanceDate: "2026-12-10",
      shortfall: false,
    });
  });

  test("says how many charges the figure rests on", () => {
    expect(result).toMatchObject({ chargesCounted: 3, awaitingReview: 0 });
  });
});

describe("boundaries", () => {
  test("a charge due on payday itself is not committed, and is taken after the pay", () => {
    const onPayday = series({ lastDate: "2026-11-11", nextDate: "2026-12-11" });
    const result = project([pay(), onPayday]);
    expect(result.committed).toEqual([]);
    expect(result.leftToSpend).toBe(220000);
    expect(result.lookAhead.slice(0, 2).map((i) => [i.kind, i.balanceAfter])).toEqual([
      ["income", 460000],
      ["subscription", 458101],
    ]);
  });

  test("a charge due today is committed", () => {
    const dueToday = series({ lastDate: "2026-11-09", nextDate: "2026-12-09" });
    const result = project([pay(), dueToday]);
    expect(result.committed.map((c) => [c.date, c.overdue])).toEqual([["2026-12-09", false]]);
  });

  test("an overdue charge within tolerance is still committed, shown at today", () => {
    // Due 2026-12-06, three days ago; monthly tolerance is four days.
    const late = series({ lastDate: "2026-11-06", nextDate: "2026-12-06" });
    const result = project([pay(), late]);
    expect(result.committed.map((c) => [c.date, c.overdue])).toEqual([["2026-12-09", true]]);
    expect(result.leftToSpend).toBe(220000 - 1899);
  });

  test("a charge more than its tolerance late is treated as missed, not committed", () => {
    // Due 2026-12-04, five days ago.
    const missed = series({ lastDate: "2026-11-04", nextDate: "2026-12-04" });
    const result = project([pay(), missed]);
    expect(result.committed).toEqual([]);
    // Its following occurrence still appears in the look-ahead.
    expect(result.lookAhead.filter((i) => i.kind === "subscription").map((i) => i.date)).toEqual([
      "2027-01-04",
    ]);
  });

  test("a charge already posted today is not counted twice", () => {
    // The charge posted today, so lastDate is today and it is already in the balance.
    const postedToday = series({ lastDate: TODAY, nextDate: "2027-01-09" });
    expect(project([pay(), postedToday]).committed).toEqual([]);
  });
});

describe("a balance older than today (spec 13.8)", () => {
  // The chequing balance is from a statement that ended on payday, 2026-11-27, twelve
  // days ago. The card's balance is from today.
  const statement: Account = { ...chequing, balance: 200000, balanceAsOf: "2026-11-27" };
  // Rent of $1,950 from chequing, due 2026-12-01: after the statement, and not seen.
  const rent = () =>
    series({
      accountId: "chq",
      merchant: "E-TRANSFER M PATEL",
      kind: "bill",
      amount: 195000,
      lastDate: "2026-11-01",
      nextDate: "2026-12-01",
    });

  test("a bill due after the balance date and not seen is still owed, at today", () => {
    //   spendable now = chequing 2,000.00 as of November 27 - card owing 800.00 = 1,200.00
    //   rent, due December 1, is not in that balance: 1,200.00 - 1,950.00   =  -750.00
    const result = project([pay(), rent()], [statement, card]);
    expect(result.committed.map((c) => [c.label, c.date, c.amount, c.overdue])).toEqual([
      ["E-Transfer M Patel", TODAY, -195000, true],
    ]);
    expect(result.spare).toBe(-75000);
    expect(headlineFor(result)).toMatchObject({ state: "short", shortBy: 75000 });
    expect(shortfallAlert(result)).toMatchObject({ dedupeKey: "shortfall|2026-12-11" });
  });

  test("with a balance from today, the same rent eight days late was missed, as before", () => {
    const fresh = { ...statement, balanceAsOf: TODAY };
    const result = project([pay(), rent()], [fresh, card]);
    expect(result.committed).toEqual([]);
    expect(result.spare).toBe(120000);
    expect(headlineFor(result).state).toBe("covered_until_payday");
  });

  test("a balance with no date is judged against today", () => {
    const undated = { ...statement, balanceAsOf: null };
    expect(project([pay(), rent()], [undated, card]).committed).toEqual([]);
  });

  test("each charge since the balance date is owed, however long ago it was due", () => {
    // A $40 weekly charge last seen on the statement's last Monday, 2026-11-23: due
    // November 30 and December 7, both after the balance date. Neither is in it.
    const weekly = series({
      accountId: "chq",
      merchant: "GOODLIFE",
      interval: "weekly",
      amount: 4000,
      lastDate: "2026-11-23",
    });
    const result = project([pay(), weekly], [statement, card]);
    expect(result.committed.map((c) => [c.date, c.overdue])).toEqual([
      [TODAY, true],
      [TODAY, true],
    ]);
    expect(result.spare).toBe(120000 - 8000);
  });

  test("a charge due within its tolerance before the balance date may post after it", () => {
    // Due 2026-11-25, two days before the balance date; monthly tolerance is four days.
    const late = series({ accountId: "chq", lastDate: "2026-10-25", nextDate: "2026-11-25" });
    const result = project([pay(), late], [statement, card]);
    expect(result.committed.map((c) => [c.date, c.overdue])).toEqual([[TODAY, true]]);
  });

  test("a charge due more than its tolerance before the balance date was missed", () => {
    // Due 2026-11-20, seven days before the balance date: it would be in the statement.
    const missed = series({ accountId: "chq", lastDate: "2026-10-20", nextDate: "2026-11-20" });
    expect(project([pay(), missed], [statement, card]).committed).toEqual([]);
  });

  test("the card's own balance date decides for a charge on the card", () => {
    // Netflix on the card was due 2026-11-30, nine days ago. The card's balance is today's.
    const netflix = series({ lastDate: "2026-10-30", nextDate: "2026-11-30" });
    expect(project([pay(), netflix], [statement, card]).committed).toEqual([]);
    const oldCard = { ...card, balanceAsOf: "2026-11-27" };
    expect(project([pay(), netflix], [statement, oldCard]).committed).toHaveLength(1);
  });

  test("a deposit due after the balance date and not seen is never counted", () => {
    // $500 of freelance pay into chequing, last seen 2026-10-28, so due 2026-11-28: the
    // day after the balance date, and eleven days ago. It may have come; Warren cannot
    // see it, so it is not money spare. spare = 1,200.00, as with no deposit at all.
    const freelance = pay({
      merchant: "FREELANCE CLIENT",
      interval: "monthly",
      amount: 50000,
      lastDate: "2026-10-28",
      nextDate: "2026-11-28",
    });
    const result = project([pay(), freelance], [statement, card]);
    expect(result.expectedIncome).toEqual([]);
    expect(result.unpostedIncome).toEqual([]);
    expect(result.spare).toBe(120000);
    // The pay that sets the horizon is still the next one to come.
    expect(result).toMatchObject({ horizon: "2026-12-11", horizonReason: "payday" });
  });
});

describe("the horizon", () => {
  test("with no known income it is the first day of next month", () => {
    const rent = series({ accountId: "chq", kind: "bill", amount: 195000, lastDate: "2026-12-01" });
    const midMonth = series({ lastDate: "2026-11-20" });
    const result = project([rent, midMonth]);
    expect(result).toMatchObject({
      horizon: "2027-01-01",
      horizonReason: "month_end",
      incomeSeriesId: null,
    });
    // December 20 is before the horizon; the January 1 rent is not.
    expect(result.committed.map((c) => c.date)).toEqual(["2026-12-20"]);
  });

  test("when pay is due today but has not posted, the horizon is tomorrow", () => {
    const result = project([pay({ lastDate: "2026-11-25", nextDate: "2026-12-09" })]);
    expect(result).toMatchObject({ horizon: "2026-12-10", horizonReason: "payday_due" });
  });

  test("when pay is a day late, the horizon is still tomorrow", () => {
    const result = project([pay({ lastDate: "2026-11-24", nextDate: "2026-12-08" })]);
    expect(result).toMatchObject({ horizon: "2026-12-10", horizonReason: "payday_due" });
  });

  test("once pay is past its tolerance, the horizon moves to the following payday", () => {
    // Due 2026-12-04 (five days ago; fortnightly tolerance is two). Next is 2026-12-18.
    const result = project([pay({ lastDate: "2026-11-20", nextDate: "2026-12-04" })]);
    expect(result).toMatchObject({ horizon: "2026-12-18", horizonReason: "payday" });
  });

  test("uses the largest regular income when there are several", () => {
    const sideJob = pay({
      merchant: "SIDE GIG",
      amount: 30000,
      interval: "weekly",
      lastDate: "2026-12-07",
      nextDate: "2026-12-14",
    });
    const result = project([sideJob, pay()]);
    expect(result.horizon).toBe("2026-12-11");
    // The smaller income still appears in the look-ahead.
    expect(result.lookAhead.some((i) => i.label === "Side Gig" && i.date === "2026-12-14")).toBe(
      true,
    );
  });

  test("a larger single deposit paid less often does not displace the regular pay", () => {
    // $3,000 once a month is less over a month than $2,400 every two weeks.
    const monthly = pay({ merchant: "BIG CO", amount: 300000, interval: "monthly" });
    const regular = pay();
    expect(project([monthly, regular])).toMatchObject({
      horizon: "2026-12-11",
      incomeSeriesId: regular.id,
    });
  });

  test.each([
    ["quarterly", "2026-09-15", "2026-12-15"],
    ["yearly", "2025-12-15", "2026-12-15"],
  ] as const)(
    "a larger %s deposit never sets the horizon when there is regular pay",
    (interval, lastDate, nextDate) => {
      // Worth more than the pay even spread over a month, were a yearly figure that large.
      const rare = pay({ merchant: "ACME BONUS", amount: 9000000, interval, lastDate, nextDate });
      const regular = pay();
      const result = project([rare, regular]);
      expect(result).toMatchObject({
        horizon: "2026-12-11",
        horizonReason: "payday",
        incomeSeriesId: regular.id,
      });
      // It is not before the horizon, so it is no term of the sum either.
      expect(result.expectedIncome).toEqual([]);
    },
  );

  test("a missed yearly deposit does not push the horizon a year out", () => {
    // Review scenario: the bonus was due 2026-12-15 and never came. Today is 2026-12-26.
    const bonus = pay({
      merchant: "ACME BONUS",
      amount: 600000,
      interval: "yearly",
      lastDate: "2025-12-15",
      nextDate: "2026-12-15",
    });
    const regular = pay({ lastDate: "2026-12-11", nextDate: "2026-12-25" });
    const result = project([bonus, regular], [chequing, card], "2026-12-26");
    expect(result).toMatchObject({
      horizon: "2026-12-27",
      horizonReason: "payday_due",
      incomeSeriesId: regular.id,
      expectedIncomeTotal: 0,
    });
  });

  test("with only a quarterly or yearly deposit the horizon is the end of the month", () => {
    const rare = pay({
      merchant: "ACME DIVIDEND",
      amount: 300000,
      interval: "quarterly",
      lastDate: "2026-09-20",
      nextDate: "2026-12-20",
    });
    const result = project([rare]);
    expect(result).toMatchObject({
      horizon: "2027-01-01",
      horizonReason: "month_end",
      incomeSeriesId: null,
    });
    // It is still expected before the horizon, so it is a term of the sum.
    expect(result.expectedIncome.map((i) => [i.date, i.amount])).toEqual([["2026-12-20", 300000]]);
    expect(result.spare).toBe(220000 + 300000);
    const yearly = pay({ interval: "yearly", lastDate: "2026-02-10", nextDate: "2027-02-10" });
    expect(project([yearly])).toMatchObject({ horizonReason: "month_end", incomeSeriesId: null });
  });

  test("income seen only twice does not set the horizon until confirmed", () => {
    const unsure = pay({ confidence: "low" });
    expect(project([unsure]).horizonReason).toBe("month_end");
    expect(project([{ ...unsure, confirmed: true }]).horizonReason).toBe("payday");
  });

  test("regular credits on a credit card are never treated as pay", () => {
    const refund = pay({ accountId: "card" });
    expect(project([refund]).horizonReason).toBe("month_end");
  });
});

describe("which series count", () => {
  const dueTomorrow = { lastDate: "2026-11-10", nextDate: "2026-12-10" };

  test("review-queue series are left out and counted as awaiting review", () => {
    const result = project([pay(), series({ ...dueTomorrow, confidence: "low" })]);
    expect(result.committed).toEqual([]);
    expect(result).toMatchObject({ chargesCounted: 0, awaitingReview: 1 });
  });

  test("a confirmed low-confidence series counts", () => {
    const result = project([pay(), series({ ...dueTomorrow, confidence: "low", confirmed: true })]);
    expect(result.committedTotal).toBe(1899);
  });

  test.each(["dismissed", "cancelled", "ended"] as const)("%s series are left out", (status) => {
    expect(project([pay(), series({ ...dueTomorrow, status })]).committed).toEqual([]);
  });

  test("a series on an account that is not a spending account is ignored", () => {
    const result = project(
      [pay(), series({ ...dueTomorrow, accountId: "sav" })],
      [chequing, card, savings],
    );
    expect(result.committed).toEqual([]);
    expect(result.chargesCounted).toBe(0);
  });

  test("a regular saving counts as committed", () => {
    const tfsa = series({
      accountId: "chq",
      merchant: "TRANSFER TO QUESTRADE TFSA",
      kind: "saving",
      direction: "saving",
      amount: 60000,
      ...dueTomorrow,
    });
    expect(project([pay(), tfsa]).committedTotal).toBe(60000);
  });

  test("a user's name for a series is used as its label", () => {
    const renamed = series({ ...dueTomorrow, displayName: "Family Netflix" });
    expect(project([pay(), renamed]).committed[0]?.label).toBe("Family Netflix");
  });
});

describe("currency", () => {
  test("a series on a USD account is converted at the latest rate", () => {
    const usdCard: Account = { ...card, id: "usdcard", currency: "USD", balance: 0 };
    const rates: FxRate[] = [
      { date: "2026-12-01", from: "USD", to: "CAD", rate: 1.38 },
      { date: "2026-12-08", from: "USD", to: "CAD", rate: 1.4 },
    ];
    const sub = series({
      accountId: "usdcard",
      currency: "USD",
      amount: 2000,
      lastDate: "2026-11-10",
    });
    const result = project([pay(), sub], [chequing, usdCard], TODAY, rates);
    expect(result.committed[0]?.amount).toBe(-2800);
  });
});

describe("shortfall", () => {
  const tight: Account = { ...chequing, balance: 50000 };
  const rent = series({
    accountId: "chq",
    kind: "bill",
    amount: 195000,
    lastDate: "2026-11-10",
    nextDate: "2026-12-10",
  });

  test("a commitment larger than what is available gives a negative figure", () => {
    const result = project([pay(), rent], [tight]);
    expect(result).toMatchObject({
      leftToSpend: 50000 - 195000,
      shortfall: true,
      lowestBalance: -145000,
      lowestBalanceDate: "2026-12-10",
    });
  });

  test("raises one alert per pay period", () => {
    const alert = shortfallAlert(project([pay(), rent], [tight]));
    expect(alert).toMatchObject({ type: "shortfall", dedupeKey: "shortfall|2026-12-11" });
    expect(alert?.message).toContain("next payday");
  });

  test("no alert when the money is there", () => {
    expect(shortfallAlert(project([pay(), rent]))).toBeNull();
  });

  test("a dip below zero after payday is not a shortfall before payday", () => {
    // Rent of $5,000 falls after the horizon; nothing is short before it.
    const bigLater = series({
      accountId: "chq",
      kind: "bill",
      amount: 500000,
      lastDate: "2026-11-20",
    });
    const result = project([pay(), bigLater], [tight]);
    expect(result.shortfall).toBe(false);
    expect(result.lowestBalance).toBeLessThan(0);
  });

  test("being overdrawn already is a shortfall", () => {
    expect(project([pay()], [{ ...chequing, balance: -5000 }]).shortfall).toBe(true);
  });

  describe("when pay is due but has not posted", () => {
    const held: Account = { ...chequing, balance: 20000 };
    const rentToday = series({
      accountId: "chq",
      kind: "bill",
      amount: 150000,
      lastDate: "2026-11-09",
      nextDate: "2026-12-09",
    });

    test.each([
      ["due today", { lastDate: "2026-11-25", nextDate: "2026-12-09" }],
      ["a day late", { lastDate: "2026-11-24", nextDate: "2026-12-08" }],
    ])("pay %s does not cover today's charges", (_name, dates) => {
      const result = project([pay(dates), rentToday], [held]);
      expect(result).toMatchObject({
        horizonReason: "payday_due",
        spare: -130000,
        lowestBeforeHorizon: -130000,
        shortfall: true,
      });
      expect(headlineFor(result)).toMatchObject({ state: "short", shortBy: 130000 });
      expect(shortfallAlert(result)).not.toBeNull();
    });

    test("a shortfall keeps one alert from the day before payday through a late pay", () => {
      // Rent the day before a payday that is then two days late.
      const payday = { lastDate: "2026-11-25", nextDate: "2026-12-09" };
      const rentBefore = { ...rentToday, lastDate: "2026-11-08", nextDate: "2026-12-08" };
      const keys = ["2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11"].map((today) => {
        const result = project([pay(payday), rentBefore], [held], today);
        return shortfallAlert(result)?.dedupeKey;
      });
      expect(keys).toEqual(Array(4).fill("shortfall|2026-12-09"));
    });

    test("the look-ahead line still shows the expected deposit arriving first", () => {
      const result = project(
        [pay({ lastDate: "2026-11-25", nextDate: "2026-12-09" }), rentToday],
        [held],
      );
      expect(result.lookAhead.slice(0, 2).map((i) => [i.kind, i.balanceAfter])).toEqual([
        ["income", 260000],
        ["bill", 110000],
      ]);
      expect(result.lowestBalance).toBe(20000);
    });

    test("covered means the money held pays for today's charges, so spare is not negative", () => {
      const result = project(
        [pay({ lastDate: "2026-11-25", nextDate: "2026-12-09" }), rentToday],
        [{ ...chequing, balance: 150000 }],
      );
      expect(result).toMatchObject({ shortfall: false, spare: 0 });
      expect(headlineFor(result).state).toBe("covered_pay_due");
    });

    test("a smaller income due today is not credited against today's charges either", () => {
      const sideJob = pay({
        merchant: "SIDE GIG",
        amount: 140000,
        interval: "weekly",
        lastDate: "2026-12-02",
        nextDate: "2026-12-09",
      });
      // The fortnightly pay brings in more over a month, so it still sets the horizon.
      const result = project([pay({ amount: 300000 }), sideJob, rentToday], [held]);
      expect(result).toMatchObject({ horizonReason: "payday", shortfall: true });
      expect(result.lowestBeforeHorizon).toBe(-130000);
    });

    test("income expected on a later day before the horizon still counts from that day", () => {
      const sideJob = pay({
        merchant: "SIDE GIG",
        amount: 140000,
        interval: "weekly",
        lastDate: "2026-12-03",
        nextDate: "2026-12-10",
      });
      const rentTomorrow = { ...rentToday, lastDate: "2026-11-10", nextDate: "2026-12-10" };
      const result = project([pay({ amount: 300000 }), sideJob, rentTomorrow], [held]);
      expect(result).toMatchObject({ shortfall: false, lowestBeforeHorizon: 10000 });
    });
  });
});

describe("a second income before payday (spec 14.3)", () => {
  /** A weekly deposit of $600, expected tomorrow unless the dates say otherwise. */
  const sideJob = (overrides: Partial<RecurringSeries> = {}) =>
    pay({
      merchant: "SIDE GIG",
      amount: 60000,
      interval: "weekly",
      lastDate: "2026-12-03",
      nextDate: "2026-12-10",
      ...overrides,
    });
  /** Monthly pay of $7,000, next due 2026-12-20, so the horizon is eleven days away. */
  const monthlyPay = () =>
    pay({ interval: "monthly", amount: 700000, lastDate: "2026-11-20", nextDate: "2026-12-20" });
  const rentTomorrow = () =>
    series({
      accountId: "chq",
      merchant: "E-TRANSFER M PATEL",
      kind: "bill",
      amount: 150000,
      lastDate: "2026-11-10",
      nextDate: "2026-12-10",
    });
  const held: Account = { ...chequing, balance: 20000 };

  test("is its own term, and part of spare", () => {
    const result = project([pay(), sideJob()]);
    expect(result.expectedIncome.map((i) => [i.label, i.date, i.amount])).toEqual([
      ["Side Gig", "2026-12-10", 60000],
    ]);
    expect(result).toMatchObject({
      expectedIncomeTotal: 60000,
      leftToSpend: 280000,
      spare: 280000,
      lowestBeforeHorizon: 220000,
      shortfall: false,
    });
  });

  test("the main pay is never such a term, on time or late", () => {
    expect(project([pay()]).expectedIncome).toEqual([]);
    const late = project([pay({ lastDate: "2026-11-25", nextDate: "2026-12-09" })]);
    expect(late).toMatchObject({ horizonReason: "payday_due", expectedIncomeTotal: 0 });
    expect(late.expectedIncome).toEqual([]);
  });

  test("the pay that brings in more over a month is the main pay, whichever comes first", () => {
    // $6,000 a month is more than $2,400 a fortnight ($5,200 a month), so the fortnightly
    // pay, although it is due first, is the second income.
    const larger = pay({ merchant: "BIG CO", amount: 600000, interval: "monthly" });
    const result = project([larger, pay({ lastDate: "2026-11-26", nextDate: "2026-12-10" })]);
    expect(result).toMatchObject({ horizon: "2026-12-27", incomeSeriesId: larger.id });
    expect(result.expectedIncome.map((i) => [i.label, i.date])).toEqual([
      ["Acme Widgets Ltd", "2026-12-10"],
      ["Acme Widgets Ltd", "2026-12-24"],
    ]);
  });

  test("every deposit expected before the horizon is a term; one on the horizon is not", () => {
    // Weekly from Sunday 12-06: 12-13 counts, 12-20 is payday itself.
    const result = project([
      monthlyPay(),
      sideJob({ lastDate: "2026-12-06", nextDate: "2026-12-13" }),
    ]);
    expect(result.horizon).toBe("2026-12-20");
    expect(result.expectedIncome.map((i) => i.date)).toEqual(["2026-12-13"]);
    expect(result.spare).toBe(220000 + 60000);
  });

  test.each([
    ["due today", { lastDate: "2026-12-02", nextDate: "2026-12-09" }],
    ["a day late", { lastDate: "2026-12-01", nextDate: "2026-12-08" }],
  ])("one %s has not arrived, so it is in neither spare nor the test", (_name, dates) => {
    const result = project([pay(), sideJob(dates), rentTomorrow()], [held]);
    expect(result.expectedIncome).toEqual([]);
    expect(result).toMatchObject({
      spare: -130000,
      lowestBeforeHorizon: -130000,
      shortfall: true,
    });
    expect(headlineFor(result)).toMatchObject({ state: "short", shortBy: 130000 });
    // The 30-day line still draws the deposit.
    expect(result.lookAhead[0]).toMatchObject({
      kind: "income",
      date: TODAY,
      overdue: dates.nextDate < TODAY,
    });
  });

  test("a charge that falls before the deposit is still a shortfall, above a positive spare", () => {
    // Rent tomorrow, the deposit next Tuesday, pay on the 20th.
    const result = project(
      [
        monthlyPay(),
        sideJob({ amount: 140000, lastDate: "2026-12-08", nextDate: "2026-12-15" }),
        rentTomorrow(),
      ],
      [held],
    );
    expect(result).toMatchObject({
      committedTotal: 150000,
      expectedIncomeTotal: 140000,
      spare: 10000,
      lowestBeforeHorizon: -130000,
      shortfall: true,
    });
  });

  test("income Warren is not sure about is not a term", () => {
    const unsure = sideJob({ confidence: "low", confirmed: false });
    expect(project([pay(), unsure]).expectedIncome).toEqual([]);
  });

  test("a what-if purchase leaves the terms and spare alone", () => {
    const result = projectCashFlow({
      accounts: [chequing, card],
      series: [pay(), sideJob()],
      rates: [],
      today: TODAY,
      hypothetical: { date: TODAY, amount: 250000 },
    });
    expect(result).toMatchObject({ expectedIncomeTotal: 60000, spare: 280000, shortfall: true });
    // Short on the day of the purchase; the deposit tomorrow comes too late for it.
    expect(result.lowestBeforeHorizon).toBe(-30000);
  });

  test("covered is never said above a negative spare, and the terms always make spare", () => {
    const days = ["2026-12-01", "2026-12-02", "2026-12-03", "2026-12-05", "2026-12-08"];
    for (const balance of [-5000, 0, 20000, 100000, 300000]) {
      for (const sideLast of days) {
        for (const chargeLast of ["2026-11-08", "2026-11-09", "2026-11-10", "2026-11-14"]) {
          for (const main of [pay(), monthlyPay(), pay({ lastDate: "2026-11-25" })]) {
            for (const setAside of [0, 15000]) {
              const result = projectCashFlow({
                accounts: [{ ...chequing, balance }],
                series: [
                  main,
                  sideJob({ lastDate: sideLast }),
                  series({ accountId: "chq", kind: "bill", amount: 90000, lastDate: chargeLast }),
                ],
                rates: [],
                today: TODAY,
                setAside,
              });
              expect(result.spare).toBe(
                result.spendableNow -
                  result.committedTotal +
                  result.expectedIncomeTotal -
                  result.setAside,
              );
              expect(result.expectedIncomeTotal).toBe(
                result.expectedIncome.reduce((sum, i) => sum + i.amount, 0),
              );
              expect(result.lowestBeforeHorizon).toBeLessThanOrEqual(result.spare);
              if (!result.shortfall) expect(result.spare).toBeGreaterThanOrEqual(0);
              for (const item of result.expectedIncome) {
                expect(item.seriesId).not.toBe(result.incomeSeriesId);
                expect(item.date > TODAY && item.date < result.horizon).toBe(true);
              }
            }
          }
        }
      }
    }
  });
});

describe("a deposit that arrives ahead of its date (spec 14.12)", () => {
  const benefit = () =>
    pay({
      merchant: "CANADA BENEFIT",
      amount: 65000,
      interval: "monthly",
      lastDate: "2026-11-20",
      nextDate: "2026-12-20",
    });
  /** Monthly pay of $7,000 on the last day of the month: the horizon is 2026-12-31. */
  const monthEndPay = () =>
    pay({ interval: "monthly", amount: 700000, lastDate: "2026-11-30", nextDate: "2026-12-31" });
  const inflow = (overrides: Partial<PostedTransaction> = {}): PostedTransaction => ({
    accountId: "chq",
    date: "2026-12-11",
    amount: 65000,
    currency: "CAD",
    merchant: "CANADA BENEFIT",
    seriesId: null,
    transferPairId: null,
    ...overrides,
  });
  const TODAY_12 = "2026-12-12";
  const run = (list: RecurringSeries[], transactions: PostedTransaction[], today = TODAY_12) =>
    projectCashFlow({
      accounts: [{ ...chequing, balance: 90000 }],
      series: list,
      rates: [],
      today,
      transactions,
    });
  const bills = () =>
    series({ accountId: "chq", kind: "bill", amount: 140000, lastDate: "2026-11-22" });

  test("is not added again as expected: the money is already in the balance", () => {
    // Review scenario: $900.00 held, $1,400.00 spoken for, the $650.00 paid nine days early.
    const list = [monthEndPay(), benefit(), bills()];
    const result = run(list, [inflow()]);
    expect(result.expectedIncome).toEqual([]);
    expect(result).toMatchObject({ spare: -50000, shortfall: true });
    expect(headlineFor(result)).toMatchObject({ state: "short", shortBy: 50000 });
    // The line does not draw it a second time either.
    expect(result.lookAhead.some((i) => i.label === "Canada Benefit")).toBe(false);
  });

  test("without the early deposit on file it is still expected", () => {
    const result = run([monthEndPay(), benefit(), bills()], []);
    expect(result.expectedIncome.map((i) => [i.date, i.amount])).toEqual([["2026-12-20", 65000]]);
    expect(result).toMatchObject({ spare: 15000, shortfall: false });
  });

  test("a fortnightly deposit three days early is not expected again", () => {
    const gig = pay({
      merchant: "SIDE GIG",
      amount: 50000,
      lastDate: "2026-11-26",
      nextDate: "2026-12-10",
    });
    const early = inflow({ merchant: "SIDE GIG", amount: 50000, date: "2026-12-07" });
    const result = run([monthEndPay(), gig], [early], "2026-12-08");
    expect(result.expectedIncome.map((i) => i.date)).toEqual(["2026-12-24"]);
  });

  test.each([
    ["on another account", { accountId: "card" }],
    ["from another merchant", { merchant: "E-TRANSFER J SMITH" }],
    ["of a different size", { amount: 40000 }],
    ["in another currency", { currency: "USD" }],
    ["that is money going out", { amount: -65000 }],
    ["that is half of a transfer", { transferPairId: "pair1" }],
    ["that belongs to another series", { seriesId: "other" }],
    ["dated on or before the last one known", { date: "2026-11-20" }],
    ["just after the last one, nearer to it than to the next", { date: "2026-11-28" }],
    ["dated after today", { date: "2026-12-13" }],
  ])("an inflow %s does not stand in for it", (_name, overrides) => {
    const result = run([monthEndPay(), benefit()], [inflow(overrides)]);
    expect(result.expectedIncome.map((i) => i.date)).toEqual(["2026-12-20"]);
  });

  test("an amount a little different still counts as the deposit", () => {
    const result = run([monthEndPay(), benefit()], [inflow({ amount: 67500 })]);
    expect(result.expectedIncome).toEqual([]);
  });

  test("a deposit that came late, past its tolerance, is not taken for the next one", () => {
    // Expected 2026-11-20 after 10-20, posted 11-28: that is November's, not December's.
    const late = benefit();
    const stale = { ...late, lastDate: "2026-10-20", nextDate: "2026-11-20" };
    const result = run([monthEndPay(), stale], [inflow({ date: "2026-11-28" })]);
    expect(result.expectedIncome.map((i) => i.date)).toEqual(["2026-12-20"]);
  });

  test("main pay that posts early moves the horizon to the payday after it", () => {
    // Fortnightly pay expected Friday 12-11 posted Monday 12-07, outside its tolerance.
    const main = pay();
    const early = inflow({ merchant: "ACME WIDGETS LTD", amount: 240000, date: "2026-12-07" });
    const withIt = projectCashFlow({
      accounts: [chequing, card],
      series: [main],
      rates: [],
      today: TODAY,
      transactions: [early],
    });
    expect(withIt).toMatchObject({ horizon: "2026-12-25", horizonReason: "payday" });
    expect(withIt.lookAhead.filter((i) => i.kind === "income").map((i) => i.date)).toEqual([
      "2026-12-25",
    ]);
  });

  test("charges are never dropped this way", () => {
    const bill = bills();
    const paid = inflow({ merchant: bill.merchant, amount: 140000, date: "2026-12-10" });
    expect(run([monthEndPay(), bill], [paid]).committed.map((c) => c.date)).toEqual(["2026-12-22"]);
  });

  test("hasArrived looks only at the half interval nearest the expected date", () => {
    const s = benefit();
    expect(hasArrived(s, "2026-12-20", TODAY_12, [inflow({ date: "2026-12-06" })])).toBe(true);
    expect(hasArrived(s, "2026-12-20", TODAY_12, [inflow({ date: "2026-12-04" })])).toBe(false);
    expect(hasArrived(s, "2027-01-20", TODAY_12, [inflow()])).toBe(false);
  });
});

describe("the outlook: what the 30-day card says (spec 14.6, 14.9)", () => {
  // Thursday 2026-12-10. Main pay Friday 12-18. Side Gig was expected 12-09: a day late.
  const DAY = "2026-12-10";
  const mainPay = () => pay({ lastDate: "2026-12-04", nextDate: "2026-12-18" });
  const lateGig = () =>
    pay({ merchant: "SIDE GIG", amount: 50000, lastDate: "2026-11-25", nextDate: "2026-12-09" });
  const rent = () =>
    series({
      accountId: "chq",
      merchant: "E-TRANSFER M PATEL",
      kind: "bill",
      amount: 30000,
      lastDate: "2026-11-12",
      nextDate: "2026-12-12",
    });
  const at = (
    balance: number,
    list: RecurringSeries[],
    hypothetical?: { date: string; amount: number },
  ) =>
    projectCashFlow({
      accounts: [{ ...chequing, balance }],
      series: list,
      rates: [],
      today: DAY,
      historyFrom: heldAll([chequing]),
      ...(hypothetical ? { hypothetical } : {}),
    });

  test("short by the headline's own amount, although the line stays above zero", () => {
    // Review scenario 8: $100.00 held, rent of $300.00 on the 12th.
    const result = at(10000, [mainPay(), lateGig(), rent()]);
    expect(headlineFor(result)).toMatchObject({ state: "short", shortBy: 20000 });
    // The line counts the late deposit: 100 -> 600 -> 300.
    expect(result).toMatchObject({ lowestBalance: 10000, lowestBalanceDate: DAY });
    expect(outlookFor(result)).toEqual({
      state: "short",
      amount: 20000,
      date: "2026-12-12",
      unpostedTotal: 50000,
      unpostedCount: 1,
      unpostedLabel: "Side Gig",
    });
  });

  test("a what-if that causes a shortfall says so, with the headline's amount", () => {
    // Review scenario 9: $350.00 held, covered until $200.00 is tried on the 11th.
    const before = at(35000, [mainPay(), lateGig(), rent()]);
    expect(headlineFor(before).state).toBe("covered_until_payday");
    expect(outlookFor(before)).toMatchObject({ state: "above_zero", amount: 5000 });
    const tried = at(35000, [mainPay(), lateGig(), rent()], { date: "2026-12-11", amount: 20000 });
    expect(headlineFor(tried)).toMatchObject({ state: "short", shortBy: 15000 });
    expect(tried.lowestBalance).toBe(35000);
    expect(outlookFor(tried)).toMatchObject({
      state: "short",
      amount: 15000,
      date: "2026-12-12",
      unpostedTotal: 50000,
    });
  });

  test("with nothing due and unposted it is the line's own lowest point", () => {
    const result = at(35000, [mainPay(), rent()]);
    expect(outlookFor(result)).toEqual({
      state: "above_zero",
      amount: result.lowestBalance,
      date: result.lowestBalanceDate,
      unpostedTotal: 0,
      unpostedCount: 0,
      unpostedLabel: null,
    });
    expect(result.lowestBalance).toBe(5000);
  });

  test("covered until payday and below zero after it is said as later", () => {
    // A $3,000.00 charge on the 20th, after the pay of the 18th.
    const big = series({ accountId: "chq", kind: "bill", amount: 300000, lastDate: "2026-11-20" });
    const result = at(35000, [mainPay(), big]);
    expect(headlineFor(result).state).toBe("covered_until_payday");
    expect(outlookFor(result)).toMatchObject({
      state: "short_later",
      amount: 25000,
      date: "2026-12-20",
    });
  });

  test("a what-if after payday cannot make the headline short, only the later days", () => {
    const tried = at(35000, [mainPay()], { date: "2026-12-19", amount: 300000 });
    expect(headlineFor(tried).state).toBe("covered_until_payday");
    expect(outlookFor(tried)).toMatchObject({ state: "short_later", amount: 25000 });
  });

  test("main pay that is due and has not arrived is named as not counted", () => {
    const due = pay({ lastDate: "2026-11-26", nextDate: "2026-12-10" });
    const result = at(35000, [due, lateGig()]);
    expect(outlookFor(result)).toMatchObject({
      state: "above_zero",
      amount: 35000,
      unpostedTotal: 290000,
      unpostedCount: 2,
      unpostedLabel: null,
    });
  });

  test("it never disagrees with the headline, whatever the dates and amounts", () => {
    for (const balance of [-5000, 0, 10000, 35000, 300000]) {
      for (const gigLast of ["2026-11-24", "2026-11-25", "2026-11-26", "2026-11-28"]) {
        for (const payLast of ["2026-11-25", "2026-11-26", "2026-12-04"]) {
          for (const tryOn of [null, "2026-12-10", "2026-12-11", "2026-12-20"]) {
            const result = at(
              balance,
              [pay({ lastDate: payLast }), lateGig(), rent()].map((s) =>
                s.merchant === "SIDE GIG" ? { ...s, lastDate: gigLast } : s,
              ),
              tryOn ? { date: tryOn, amount: 20000 } : undefined,
            );
            const headline = headlineFor(result);
            const outlook = outlookFor(result);
            expect(outlook.state === "short").toBe(result.shortfall);
            if (result.shortfall) expect(outlook.amount).toBe(headline.shortBy);
            expect(outlook.amount).toBeGreaterThanOrEqual(0);
            // Never better than the line, which counts more money, not less.
            if (outlook.state === "above_zero") {
              expect(outlook.amount).toBeLessThanOrEqual(result.lowestBalance);
              expect(outlook.amount).toBeLessThanOrEqual(result.lowestBeforeHorizon);
            }
            expect(outlook.unpostedTotal).toBe(
              result.lookAhead
                .filter((i) => i.kind === "income" && i.date === DAY)
                .reduce((sum, i) => sum + i.amount, 0),
            );
          }
        }
      }
    }
  });
});

describe("upcomingOccurrences", () => {
  test("a charge on the 31st keeps its day after a short month", () => {
    const dates = upcomingOccurrences(
      { lastDate: "2027-01-31", interval: "monthly" },
      "2027-02-01",
      "2027-05-01",
    );
    expect(dates.map((d) => d.date)).toEqual(["2027-02-28", "2027-03-31", "2027-04-30"]);
  });

  test("the end date is excluded", () => {
    const dates = upcomingOccurrences(
      { lastDate: "2026-12-01", interval: "weekly" },
      "2026-12-02",
      "2026-12-15",
    );
    expect(dates.map((d) => d.date)).toEqual(["2026-12-08"]);
  });
});

describe("set aside (spec 14.5)", () => {
  const netflix = () => series({ lastDate: "2026-11-10", nextDate: "2026-12-10" });

  test("lowers spare and the running balance, but not spendable now or left to spend", () => {
    const result = projectCashFlow({
      accounts: [chequing, card],
      series: [pay(), netflix()],
      rates: [],
      today: TODAY,
      setAside: 30000,
    });
    expect(result).toMatchObject({
      spendableNow: 220000,
      leftToSpend: 218101,
      setAside: 30000,
      spare: 188101,
      shortfall: false,
    });
    expect(result.lookAhead[0]?.balanceAfter).toBe(188101);
    expect(result.lowestBalance).toBe(188101);
  });

  test("a shortfall caused only by set-aside money is reported as such", () => {
    const result = projectCashFlow({
      accounts: [chequing, card],
      series: [pay(), netflix()],
      rates: [],
      today: TODAY,
      setAside: 219000,
    });
    expect(result).toMatchObject({
      shortfall: true,
      shortfallOnlyFromSetAside: true,
      lowestBeforeHorizon: -899,
    });
    expect(headlineFor(result)).toEqual({
      state: "short_unless_set_aside",
      until: "2026-12-11",
      shortBy: 899,
    });
  });

  test("a real shortfall is not blamed on the set-aside", () => {
    const tight: Account = { ...chequing, balance: 80500 }; // 500 after the card
    const result = projectCashFlow({
      accounts: [tight, card],
      series: [pay(), netflix()],
      rates: [],
      today: TODAY,
      setAside: 100,
    });
    expect(result).toMatchObject({ shortfall: true, shortfallOnlyFromSetAside: false });
    expect(headlineFor(result).state).toBe("short");
  });
});

describe("what if (spec 14.6)", () => {
  const netflix = () => series({ lastDate: "2026-11-10", nextDate: "2026-12-10" });
  const run = (
    hypothetical: { date: string; amount: number },
    accounts: Account[] = [chequing, card],
  ) =>
    projectCashFlow({
      accounts,
      series: [pay(), netflix()],
      rates: [],
      today: TODAY,
      hypothetical,
    });

  test("a purchase after payday changes the look-ahead but not what is spoken for", () => {
    const result = run({ date: "2026-12-12", amount: 40000 });
    expect(result).toMatchObject({ committedTotal: 1899, leftToSpend: 218101, shortfall: false });
    const item = result.lookAhead.find((i) => i.kind === "hypothetical");
    expect(item).toMatchObject({
      seriesId: null,
      label: "Your purchase",
      date: "2026-12-12",
      amount: -40000,
      balanceAfter: 418101,
    });
  });

  test("a purchase before payday that is too large is a shortfall", () => {
    const result = run({ date: TODAY, amount: 219000 });
    expect(result).toMatchObject({
      shortfall: true,
      lowestBalance: -899,
      lowestBalanceDate: "2026-12-10",
    });
    // The purchase itself is not a commitment.
    expect(result.committedTotal).toBe(1899);
    expect(headlineFor(result)).toMatchObject({ state: "short", shortBy: 899 });
  });

  test("on a day with pay and a charge, the purchase comes last", () => {
    const onPayday = series({ lastDate: "2026-11-11", nextDate: "2026-12-11" });
    const result = projectCashFlow({
      accounts: [chequing, card],
      series: [pay(), onPayday],
      rates: [],
      today: TODAY,
      hypothetical: { date: "2026-12-11", amount: 1000 },
    });
    expect(result.lookAhead.slice(0, 3).map((i) => i.kind)).toEqual([
      "income",
      "subscription",
      "hypothetical",
    ]);
  });

  test("a large purchase after payday can overdraw later without being a shortfall before payday", () => {
    const result = run({ date: "2026-12-12", amount: 500000 });
    expect(result.shortfall).toBe(false);
    expect(result.lowestBalance).toBeLessThan(0);
    expect(result.lowestBalanceDate).toBe("2026-12-12");
  });

  test("a date before today or a non-positive amount is rejected", () => {
    expect(() => run({ date: "2026-12-08", amount: 100 })).toThrow(RangeError);
    expect(() => run({ date: TODAY, amount: 0 })).toThrow(RangeError);
  });

  test("a date beyond the look-ahead is ignored", () => {
    expect(
      run({ date: "2027-03-01", amount: 100 }).lookAhead.some((i) => i.kind === "hypothetical"),
    ).toBe(false);
  });
});

describe("headline (spec 14.3)", () => {
  test("covered until payday", () => {
    expect(headlineFor(project([pay()]))).toEqual({
      state: "covered_until_payday",
      until: "2026-12-11",
      shortBy: 0,
    });
  });
  test("covered, pay due", () => {
    expect(
      headlineFor(project([pay({ lastDate: "2026-11-25", nextDate: "2026-12-09" })])).state,
    ).toBe("covered_pay_due");
  });
  test("covered until the end of the month when no income is known", () => {
    expect(headlineFor(project([]))).toMatchObject({
      state: "covered_until_month_end",
      until: "2027-01-01",
    });
  });
  test("no spending accounts", () => {
    expect(headlineFor(project([], [savings])).state).toBe("no_accounts");
  });
});

describe("a newcomer's headline (spec 14.3)", () => {
  // One chequing account added by hand with $1,240.00 in it, and nothing imported.
  const added: Account = { ...chequing, balance: 124000 };
  const headline = (
    list: RecurringSeries[],
    historyFrom: ReadonlyMap<string, string>,
    accounts: Account[] = [added],
  ) =>
    headlineFor(projectCashFlow({ accounts, series: list, rates: [], today: TODAY, historyFrom }));
  const heldFor = (days: number) => new Map([["chq", addDays(TODAY, -days)]]);
  const rent = (lastDate: string, amount = 150000) =>
    series({
      accountId: "chq",
      merchant: "LANDLORD",
      kind: "bill",
      amount,
      confidence: "low",
      confirmed: true,
      lastDate,
    });

  test("with no history Warren knows the balance and not the bills", () => {
    expect(headline([], new Map())).toEqual({
      state: "needs_history",
      until: "2027-01-01",
      shortBy: 0,
    });
  });

  test("59 days of history is too few to have found a monthly bill, and 60 is enough", () => {
    expect(headline([], heldFor(59)).state).toBe("needs_history");
    expect(headline([], heldFor(60)).state).toBe("covered_until_month_end");
  });

  test("only history on a spending account counts", () => {
    const savingsSeen = new Map([["sav", "2026-01-01"]]);
    expect(headline([], savingsSeen, [added, savings]).state).toBe("needs_history");
  });

  test("pay found in a month of history is not a bill", () => {
    expect(headline([pay()], heldFor(30)).state).toBe("needs_history");
  });

  test("a bill the user confirmed is counted, so Warren says covered", () => {
    // Due on the 15th, before the end of the month.
    expect(headline([rent("2026-11-15", 50000)], new Map()).state).toBe("covered_until_month_end");
    // Not due until January 5, after it: the user has still told Warren of a bill.
    expect(headline([rent("2026-12-05", 50000)], new Map()).state).toBe("covered_until_month_end");
  });

  test("a shortfall is said even with no history", () => {
    expect(headline([], new Map(), [{ ...added, balance: -5000 }])).toMatchObject({
      state: "short",
      shortBy: 5000,
    });
    expect(headline([rent("2026-11-15")], new Map())).toMatchObject({
      state: "short",
      shortBy: 26000,
    });
  });
});
