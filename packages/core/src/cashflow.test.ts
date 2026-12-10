import { describe, expect, test } from "vitest";
import { headlineFor, projectCashFlow, shortfallAlert, upcomingOccurrences } from "./cashflow";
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

function project(
  list: RecurringSeries[],
  accounts: Account[] = [chequing, card],
  today = TODAY,
  rates: FxRate[] = [],
) {
  return projectCashFlow({ accounts, series: list, rates, today });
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
      const result = project([pay(), sideJob, rentToday], [held]);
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
      const result = project([pay(), sideJob, rentTomorrow], [held]);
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
  /** Monthly pay, next due 2026-12-20, so the horizon is eleven days away. */
  const monthlyPay = () =>
    pay({ interval: "monthly", lastDate: "2026-11-20", nextDate: "2026-12-20" });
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

  test("the larger deposit is the main pay, whichever comes first", () => {
    // The $2,400 pay is due after the $3,000 one, so here it is the second income.
    const larger = pay({ merchant: "BIG CO", amount: 300000, interval: "monthly" });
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
