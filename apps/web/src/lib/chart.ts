/**
 * Geometry for the 30-day chart (spec 14.9), kept apart from the markup so it can be
 * tested: a stepped balance line that fills the plot, one marker at the lowest point,
 * and a bar per day for money in and money out.
 */
import { addDays, daysBetween, LOOK_AHEAD_DAYS, type IsoDate } from "@warren/core";
import { money, moneyRound, relativeDay, shortDate } from "./format";

export const VIEW_WIDTH = 1000;
export const VIEW_HEIGHT = 190;
/** The y of $0, and of the top of the scale, in view units. */
const BASELINE = 180;
const SCALE_HEIGHT = 170;
/** Half the strip of in/out bars, in pixels: bars grow up or down from its middle. */
export const FLOW_HALF = 28;

export interface ChartItem {
  readonly label: string;
  readonly kind: string;
  readonly date: IsoDate;
  readonly amount: number;
  readonly balanceAfter: number;
}

export interface ChartInput {
  readonly today: IsoDate;
  /** The balance the line starts from: spendable now minus anything set aside. */
  readonly start: number;
  readonly lookAhead: readonly ChartItem[];
  readonly lowestBalance: number;
  readonly lowestBalanceDate: IsoDate;
}

export interface ChartModel {
  readonly line: string;
  readonly area: string;
  /** Horizontal rules with their labels; `top` is a percentage of the plot's height. */
  readonly gridlines: readonly { value: number; y: number; top: string; label: string }[];
  readonly zeroTop: string;
  /** x of each expected pay, in view units. */
  readonly payLines: readonly number[];
  readonly labels: readonly { left: string; text: string; tone: "in" | "out" }[];
  readonly flows: readonly {
    left: string;
    top: string;
    height: string;
    tone: "in" | "out" | "mine";
    label: string;
  }[];
  readonly low: {
    left: string;
    top: string;
    balance: number;
    date: IsoDate;
    day: number;
    short: boolean;
  };
  readonly ticks: readonly { left: string; text: string; today: boolean }[];
  readonly hasPurchase: boolean;
}

/** 1, 2, 2.5 or 5 times a power of ten, at or above `value`. */
function niceStep(value: number): number {
  const power = 10 ** Math.floor(Math.log10(Math.max(value, 1)));
  for (const multiple of [1, 2, 2.5, 5, 10]) {
    if (multiple * power >= value) return multiple * power;
  }
  return 10 * power;
}

const percent = (fraction: number) => `${(fraction * 100).toFixed(2)}%`;

export function buildChart(input: ChartInput): ChartModel {
  const days = LOOK_AHEAD_DAYS;
  const items = input.lookAhead.filter(
    (i) => i.date >= input.today && i.date < addDays(input.today, days),
  );
  const dayOf = (date: IsoDate) => daysBetween(input.today, date);
  const x = (day: number) => +((day / days) * VIEW_WIDTH).toFixed(1);

  // The scale runs from $0 to a round figure just above the highest balance, with three
  // or four gridlines, so the line uses the height of the plot.
  const highest = Math.max(input.start, ...items.map((i) => i.balanceAfter), 100);
  const step = niceStep(highest / 3.4);
  const top = Math.max(step, Math.ceil(highest / step) * step);
  const y = (balance: number) => {
    const clamped = Math.max(-0.06 * top, Math.min(1.04 * top, balance));
    return +(BASELINE - (clamped / top) * SCALE_HEIGHT).toFixed(1);
  };

  let line = `M0,${y(input.start)}`;
  let lastX = 0;
  for (const item of items) {
    const at = x(dayOf(item.date));
    // A short ramp into each change softens the step without hiding when it happens.
    line += ` H${Math.max(lastX, at - 5).toFixed(1)} L${at},${y(item.balanceAfter)}`;
    lastX = at;
  }
  line += ` H${VIEW_WIDTH}`;

  const gridlines = [];
  for (let value = step; value <= top; value += step) {
    gridlines.push({
      value,
      y: y(value),
      top: percent(y(value) / VIEW_HEIGHT),
      label: moneyRound(value),
    });
  }

  // One bar per day and direction; a what-if purchase gets its own, beside the others.
  const byDay = new Map<
    string,
    { day: number; tone: "in" | "out" | "mine"; total: number; names: string[] }
  >();
  for (const item of items) {
    const tone = item.kind === "hypothetical" ? "mine" : item.amount > 0 ? "in" : "out";
    const key = `${item.date}|${tone}`;
    const bar = byDay.get(key) ?? { day: dayOf(item.date), tone, total: 0, names: [] };
    bar.total += item.amount;
    bar.names.push(item.label);
    byDay.set(key, bar);
  }
  const bars = [...byDay.values()];
  const largest = Math.max(1, ...bars.map((b) => Math.abs(b.total)));
  const flows = bars.map((bar) => {
    const height = Math.max(
      3,
      Math.min(FLOW_HALF - 2, (Math.abs(bar.total) / largest) * (FLOW_HALF - 4)),
    );
    const beside = bar.tone === "mine" && bars.some((b) => b.day === bar.day && b.tone === "out");
    return {
      left: `calc(${percent(bar.day / days)} + ${beside ? 8 : 0}px)`,
      top: `${(bar.total > 0 ? FLOW_HALF - height : FLOW_HALF + 1).toFixed(1)}px`,
      height: `${height.toFixed(1)}px`,
      tone: bar.tone,
      label: `${bar.names.join(", ")}, ${relativeDay(addDays(input.today, bar.day), input.today)}, ${money(bar.total, { plus: true })}`,
    };
  });

  // Labels above the plot: every pay, and the largest charge when there is room for it.
  const pays = items.filter((i) => i.kind === "income");
  // A label too near the right edge would run over the value axis; its dashed line stays.
  const labels: { left: string; text: string; tone: "in" | "out"; at: number }[] = pays
    .map((p) => ({
      at: dayOf(p.date) / days,
      left: percent(dayOf(p.date) / days),
      text: `Pay ${moneyRound(p.amount, { plus: true })}`,
      tone: "in" as const,
    }))
    .filter((label) => label.at < 0.9);
  const biggest = items
    .filter((i) => i.amount < 0 && i.kind !== "hypothetical")
    .sort((a, b) => a.amount - b.amount)[0];
  if (biggest) {
    const at = dayOf(biggest.date) / days;
    if (at < 0.86 && labels.every((l) => Math.abs(l.at - at) > 0.17)) {
      labels.push({
        at,
        left: percent(at),
        text: `${biggest.label} ${moneyRound(biggest.amount)}`,
        tone: "out",
      });
    }
  }

  const lowDay = Math.max(0, Math.min(days - 1, dayOf(input.lowestBalanceDate)));
  const ticks = [];
  for (let day = 0; day < days; day += 7) {
    ticks.push({
      left: percent(day / days),
      text: day === 0 ? "Today" : shortDate(addDays(input.today, day)),
      today: day === 0,
    });
  }

  return {
    line,
    area: `${line} V${BASELINE} H0 Z`,
    gridlines,
    zeroTop: percent(BASELINE / VIEW_HEIGHT),
    payLines: pays.map((p) => x(dayOf(p.date))),
    labels: labels.map(({ left, text, tone }) => ({ left, text, tone })),
    flows,
    low: {
      left: percent(lowDay / days),
      top: percent(y(input.lowestBalance) / VIEW_HEIGHT),
      balance: input.lowestBalance,
      date: input.lowestBalanceDate,
      day: lowDay,
      short: input.lowestBalance < 0,
    },
    ticks,
    hasPurchase: items.some((i) => i.kind === "hypothetical"),
  };
}

/**
 * Which points of a series get a date under the axis: the first and the last always, and
 * three evenly spaced between them once there are enough points for five different ones.
 * Never the same point twice.
 */
export function axisTicks(points: number): number[] {
  if (points < 2) return [];
  const last = points - 1;
  if (points < 5) return [0, last];
  return [...new Set([0, 0.25, 0.5, 0.75, 1].map((f) => Math.round(f * last)))];
}
