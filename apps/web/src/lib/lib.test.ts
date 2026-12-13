import { describe, expect, test } from "vitest";
import { axisTicks, buildChart } from "./chart";
import {
  balanceLabel,
  beforeHorizonNote,
  dayCell,
  fullDate,
  headlineText,
  outlookText,
  list,
  money,
  moneyIn,
  moneyRound,
  onDay,
  plural,
  relativeDay,
  shortDate,
  spareUntil,
  sumByCurrency,
} from "./format";

const TODAY = "2026-12-09";

describe("money", () => {
  test("cents, thousands and a real minus sign", () => {
    expect(money(204147)).toBe("$2,041.47");
    expect(money(-8500)).toBe("\u2212$85.00");
    expect(money(240000, { plus: true })).toBe("+$2,400.00");
    expect(money(0, { plus: true })).toBe("$0.00");
    expect(money(5)).toBe("$0.05");
    expect(money(123456789)).toBe("$1,234,567.89");
    expect(moneyRound(194999)).toBe("$1,950");
    expect(moneyRound(-195000)).toBe("\u2212$1,950");
    expect(moneyRound(240000, { plus: true })).toBe("+$2,400");
  });
});

describe("dates", () => {
  test("are read as calendar days, whatever the machine's time zone", () => {
    expect(fullDate(TODAY)).toBe("Wednesday, December 9");
    expect(shortDate("2026-12-16")).toBe("Dec 16");
    expect(dayCell("2026-12-10")).toBe("Thu 10");
  });
  test("near days are named", () => {
    expect(relativeDay(TODAY, TODAY)).toBe("today");
    expect(relativeDay("2026-12-10", TODAY)).toBe("tomorrow");
    expect(relativeDay("2026-12-11", TODAY)).toBe("Friday");
    expect(relativeDay("2026-12-20", TODAY)).toBe("December 20");
    expect(relativeDay("2026-12-07", TODAY)).toBe("on Monday");
    expect(onDay("2026-12-11", TODAY)).toBe("on Friday");
    expect(onDay("2026-12-10", TODAY)).toBe("tomorrow");
    expect(onDay("2027-01-05", TODAY)).toBe("on January 5");
  });
});

describe("the headline", () => {
  const h = (
    state: Parameters<typeof headlineText>[0]["state"],
    shortBy = 0,
    until = "2026-12-11",
  ) => ({ state, until, shortBy });
  test("says covered without a figure", () => {
    expect(headlineText(h("covered_until_payday"), "payday", TODAY)).toBe(
      "Everything is covered until Friday\u2019s pay.",
    );
    expect(headlineText(h("covered_pay_due"), "payday_due", TODAY)).toBe(
      "Everything is covered. Your pay is due.",
    );
    expect(headlineText(h("covered_until_month_end", 0, "2027-01-01"), "month_end", TODAY)).toBe(
      "Everything is covered until the end of December.",
    );
    expect(headlineText(h("covered_until_payday"), "payday", TODAY)).not.toMatch(/\$/);
  });
  test("says how short, and before what", () => {
    expect(headlineText(h("short", 4585), "payday", TODAY)).toBe(
      "You are $45.85 short before Friday\u2019s pay.",
    );
    expect(headlineText(h("short", 4585, "2027-01-01"), "month_end", TODAY)).toBe(
      "You are $45.85 short before the end of December.",
    );
    expect(headlineText(h("short_unless_set_aside", 899), "payday", TODAY)).toBe(
      "You are $8.99 short unless you use money you set aside.",
    );
    expect(headlineText(h("no_accounts"), "month_end", TODAY)).toBe(
      "Add an account to see where you stand.",
    );
  });
  test("says Warren knows only the balance while it has too little history", () => {
    expect(headlineText(h("needs_history", 0, "2027-01-01"), "month_end", TODAY)).toBe(
      "Warren knows your balance, not your bills yet.",
    );
  });
  test("the label under the spare figure", () => {
    expect(spareUntil("2026-12-11", "payday", TODAY)).toBe("spare until Friday");
    expect(spareUntil("2027-01-01", "month_end", TODAY)).toBe("spare until the end of December");
  });
  test("a payday more than six days off is named by its date, not a bare weekday", () => {
    // Six days off is still this coming Tuesday; seven is a week from today.
    expect(headlineText(h("covered_until_payday", 0, "2026-12-15"), "payday", TODAY)).toBe(
      "Everything is covered until Tuesday\u2019s pay.",
    );
    expect(headlineText(h("covered_until_payday", 0, "2026-12-16"), "payday", TODAY)).toBe(
      "Everything is covered until your pay on December 16.",
    );
    expect(headlineText(h("short", 4585, "2026-12-31"), "payday", TODAY)).toBe(
      "You are $45.85 short before your pay on December 31.",
    );
    expect(spareUntil("2026-12-15", "payday", TODAY)).toBe("spare until Tuesday");
    expect(spareUntil("2026-12-31", "payday", TODAY)).toBe("spare until December 31");
  });
});

describe("the 30-day sentence", () => {
  const outlook = (
    state: Parameters<typeof outlookText>[0]["state"],
    amount: number,
    date: string,
    unposted: { total: number; count: number; label: string | null } = {
      total: 0,
      count: 0,
      label: null,
    },
  ) => ({
    state,
    amount,
    date,
    unpostedTotal: unposted.total,
    unpostedCount: unposted.count,
    unpostedLabel: unposted.label,
  });
  const gig = { total: 50000, count: 1, label: "Side Gig" };

  test("above zero", () => {
    expect(outlookText(outlook("above_zero", 204147, "2026-12-10"), TODAY, false)).toEqual({
      verdict: "Lowest point: $2,041.47, tomorrow. You stay above zero the whole way.",
      note: null,
    });
    expect(outlookText(outlook("above_zero", 164147, TODAY), TODAY, true).verdict).toBe(
      "With that, your lowest point is $1,641.47, today. Still covered.",
    );
  });
  test("short before the horizon, in the headline\u2019s own amount", () => {
    expect(outlookText(outlook("short", 20000, "2026-12-12"), TODAY, false).verdict).toBe(
      "You go $200.00 below zero on Saturday.",
    );
    expect(outlookText(outlook("short", 15000, "2026-12-12"), TODAY, true).verdict).toBe(
      "With that, you would be $150.00 short on Saturday.",
    );
  });
  test("below zero only after the horizon", () => {
    expect(outlookText(outlook("short_later", 25000, "2026-12-20"), TODAY, false).verdict).toBe(
      "Later, you go $250.00 below zero on December 20.",
    );
    expect(outlookText(outlook("short_later", 25000, "2026-12-20"), TODAY, true).verdict).toBe(
      "With that, you would be $250.00 short on December 20.",
    );
  });
  test("says plainly when the line counts a deposit that has not arrived", () => {
    const short = outlookText(outlook("short", 20000, "2026-12-12", gig), TODAY, false);
    expect(short.verdict).toBe("You go $200.00 below zero on Saturday.");
    expect(short.note).toBe(
      "The line counts $500.00 from Side Gig, which is due and has not arrived. The figures here do not.",
    );
    // Never a bare claim of staying above zero without the note beside it.
    const above = outlookText(outlook("above_zero", 5000, "2026-12-12", gig), TODAY, false);
    expect(above.note).toMatch(/due and has not arrived/);
    expect(
      outlookText(
        outlook("above_zero", 5000, TODAY, { total: 290000, count: 2, label: null }),
        TODAY,
        true,
      ).note,
    ).toBe(
      "The line counts $2,900.00 from 2 deposits that are due and have not arrived. The figures here do not.",
    );
  });
});

test("lists and plurals", () => {
  expect(list([])).toBe("");
  expect(list(["A"])).toBe("A");
  expect(list(["A", "B"])).toBe("A and B");
  expect(list(["A", "B", "C"])).toBe("A, B and C");
  expect(plural(1, "charge")).toBe("1 charge");
  expect(plural(3, "charge")).toBe("3 charges");
});

describe("the 30-day chart", () => {
  const item = (
    date: string,
    amount: number,
    balanceAfter: number,
    label: string,
    kind = amount > 0 ? "income" : "bill",
  ) => ({ date, amount, balanceAfter, label, kind });
  const base = {
    today: TODAY,
    start: 212647,
    lookAhead: [
      item("2026-12-10", -8500, 204147, "Rogers"),
      item("2026-12-11", 240000, 444147, "Northwind"),
      item("2026-12-25", 240000, 684147, "Northwind"),
      item("2027-01-01", -195000, 489147, "Rent"),
    ],
    lowestBalance: 204147,
    lowestBalanceDate: "2026-12-10",
  };

  test("the scale is round, starts at zero and holds the highest balance", () => {
    const chart = buildChart(base);
    expect(chart.gridlines.map((g) => g.label)).toEqual(["$2,500", "$5,000", "$7,500"]);
    expect(chart.zeroTop).toBe("94.74%");
    // Higher balances sit higher on the page.
    expect(chart.gridlines[0]!.y).toBeGreaterThan(chart.gridlines[2]!.y);
    for (const y of [...chart.line.matchAll(/,(\d+(?:\.\d+)?)/g)].map((m) => Number(m[1]))) {
      expect(y).toBeGreaterThanOrEqual(0);
      expect(y).toBeLessThanOrEqual(190);
    }
  });

  test("the line steps on the day of each change and runs to the right edge", () => {
    const chart = buildChart(base);
    expect(chart.line.startsWith("M0,")).toBe(true);
    expect(chart.line).toContain(" L33.3,");
    expect(chart.line).toContain(" L66.7,");
    expect(chart.line.endsWith(" H1000")).toBe(true);
    expect(chart.area.endsWith(" V180 H0 Z")).toBe(true);
  });

  test("one marker, at the lowest point", () => {
    expect(buildChart(base).low).toMatchObject({
      day: 1,
      left: "3.33%",
      balance: 204147,
      short: false,
    });
    const short = buildChart({ ...base, lowestBalance: -4585, lowestBalanceDate: TODAY });
    expect(short.low).toMatchObject({ day: 0, short: true });
  });

  test("pay is a dashed line with a label; the largest charge is labelled when there is room", () => {
    const chart = buildChart(base);
    expect(chart.payLines).toEqual([66.7, 533.3]);
    expect(chart.labels).toEqual([
      { left: "6.67%", text: "Pay +$2,400", tone: "in" },
      { left: "53.33%", text: "Pay +$2,400", tone: "in" },
      { left: "76.67%", text: "Rent \u2212$1,950", tone: "out" },
    ]);
    const crowded = buildChart({
      ...base,
      lookAhead: [
        item("2026-12-11", 240000, 452647, "Northwind"),
        item("2026-12-12", -195000, 257647, "Rent"),
      ],
    });
    expect(crowded.labels.map((l) => l.text)).toEqual(["Pay +$2,400"]);
  });

  test("bars are sized by amount, in above the line and out below", () => {
    const { flows } = buildChart(base);
    expect(flows.map((f) => f.tone)).toEqual(["out", "in", "in", "out"]);
    const height = (i: number) => Number.parseFloat(flows[i]!.height);
    expect(height(0)).toBe(3); // $85 is a tick, not the same mark as the rent
    expect(height(1)).toBe(24);
    expect(height(3)).toBeGreaterThan(15);
    expect(Number.parseFloat(flows[1]!.top)).toBeLessThan(28);
    expect(Number.parseFloat(flows[0]!.top)).toBeGreaterThan(28);
    expect(flows[0]!.label).toBe("Rogers, tomorrow, \u2212$85.00");
  });

  test("a what-if purchase is its own bar, beside that day's charges", () => {
    const chart = buildChart({
      ...base,
      lookAhead: [
        item("2026-12-10", -8500, 204147, "Rogers"),
        item("2026-12-10", -40000, 164147, "Your purchase", "hypothetical"),
      ],
      lowestBalance: 164147,
    });
    expect(chart.hasPurchase).toBe(true);
    expect(chart.flows.map((f) => f.tone)).toEqual(["out", "mine"]);
    expect(chart.flows[1]!.left).toContain("+ 8px");
    // A purchase is never labelled as the largest charge.
    expect(chart.labels).toEqual([{ left: "3.33%", text: "Rogers \u2212$85", tone: "out" }]);
  });

  test("the date axis starts at today and marks each week", () => {
    expect(buildChart(base).ticks.map((t) => t.text)).toEqual([
      "Today",
      "Dec 16",
      "Dec 23",
      "Dec 30",
      "Jan 6",
    ]);
  });

  test("an empty look-ahead still draws a flat line", () => {
    const chart = buildChart({
      today: TODAY,
      start: 0,
      lookAhead: [],
      lowestBalance: 0,
      lowestBalanceDate: TODAY,
    });
    expect(chart.line).toMatch(/^M0,\d+(\.\d+)? H1000$/);
    expect(chart.flows).toEqual([]);
  });
});

describe("amounts in another currency", () => {
  test("are labelled, and Canadian dollars are not", () => {
    expect(moneyIn(2000, "CAD")).toBe("$20.00");
    expect(moneyIn(2000, "USD")).toBe("$20.00 USD");
    expect(moneyIn(-2000, "USD", { plus: true })).toBe("−$20.00 USD");
  });
  test("are added up one currency at a time, Canadian dollars first", () => {
    expect(
      sumByCurrency([
        { currency: "USD", amount: 2000 },
        { currency: "CAD", amount: 2099 },
        { currency: "EUR", amount: 500 },
        { currency: "USD", amount: 100 },
      ]),
    ).toEqual([
      { currency: "CAD", amount: 2099 },
      { currency: "EUR", amount: 500 },
      { currency: "USD", amount: 2100 },
    ]);
    expect(sumByCurrency([])).toEqual([]);
  });
});

describe("an account's balance", () => {
  test("keeps its minus when a chequing or savings account is overdrawn", () => {
    expect(balanceLabel(-20000, "CAD", "cash")).toEqual({
      amount: "−$200.00",
      note: "overdrawn",
    });
    expect(balanceLabel(20000, "CAD", "cash")).toEqual({ amount: "$200.00", note: null });
    expect(balanceLabel(-20000, "USD", "other")).toEqual({
      amount: "−$200.00 USD",
      note: null,
    });
  });
  test("a debt is owed, and a card in credit is not", () => {
    expect(balanceLabel(-50000, "CAD", "liability")).toEqual({ amount: "$500.00", note: "owed" });
    expect(balanceLabel(0, "CAD", "liability")).toEqual({ amount: "$0.00", note: "owed" });
    expect(balanceLabel(5000, "CAD", "liability")).toEqual({
      amount: "$50.00",
      note: "in credit",
    });
  });
});

test("a charge is 'before your pay' only when the horizon is a payday", () => {
  expect(beforeHorizonNote("2026-12-11", "payday")).toBe(", before your pay");
  expect(beforeHorizonNote("2027-01-01", "month_end")).toBe(", before the end of December");
  expect(beforeHorizonNote("2026-12-10", "payday_due")).toBe("");
});

describe("the net worth date axis", () => {
  test("never marks the same point twice", () => {
    for (let points = 0; points <= 40; points += 1) {
      const ticks = axisTicks(points);
      expect(new Set(ticks).size).toBe(ticks.length);
      expect(ticks).toEqual([...ticks].sort((a, b) => a - b));
    }
  });
  test("shows only the first day and today until there are five points", () => {
    expect(axisTicks(0)).toEqual([]);
    expect(axisTicks(1)).toEqual([]);
    expect(axisTicks(2)).toEqual([0, 1]);
    expect(axisTicks(4)).toEqual([0, 3]);
    expect(axisTicks(5)).toEqual([0, 1, 2, 3, 4]);
    expect(axisTicks(31)).toEqual([0, 8, 15, 23, 30]);
  });
});
