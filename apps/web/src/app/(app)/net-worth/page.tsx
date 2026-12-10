"use client";

import { useQuery } from "@tanstack/react-query";
import type { AccountType } from "@warren/core";
import { Card, cx, Failed, H2, Loading, PageTitle } from "@/components/ui";
import { api, errorMessage, keys } from "@/lib/api";
import { axisTicks } from "@/lib/chart";
import { longDate, money, moneyRound, shortDate } from "@/lib/format";

const TYPE_LABEL: Readonly<Record<AccountType, string>> = {
  chequing: "Chequing",
  savings: "Savings",
  investment: "Investments",
  asset: "Things you own",
  credit: "Credit cards",
  loan: "Loans",
};
const ORDER: readonly AccountType[] = [
  "chequing",
  "savings",
  "investment",
  "asset",
  "credit",
  "loan",
];

const W = 1000;
const H = 220;

export default function NetWorthPage() {
  const netWorth = useQuery({ queryKey: keys.netWorth, queryFn: api.netWorth.get });
  if (netWorth.isPending) return <Loading what="your net worth" />;
  if (netWorth.isError)
    return <Failed message={errorMessage(netWorth.error)} retry={() => void netWorth.refetch()} />;

  const { series, breakdown } = netWorth.data;
  const first = series[0];
  const last = series.at(-1);
  const change = first && last ? last.netWorth - first.netWorth : 0;

  // The scale hugs the data: net worth rarely nears zero, and a line pinned to the top
  // of a zero-based chart would hide every change.
  const values = series.map((p) => p.netWorth);
  const low = Math.min(...values);
  const high = Math.max(...values);
  const pad = Math.max((high - low) * 0.12, 100);
  const y = (value: number) =>
    +(H - 10 - ((value - (low - pad)) / (high - low + 2 * pad)) * (H - 20)).toFixed(1);
  const x = (index: number) => +((index / Math.max(1, series.length - 1)) * W).toFixed(1);
  const line = series.map((p, i) => `${i === 0 ? "M" : "L"}${x(i)},${y(p.netWorth)}`).join(" ");
  const ticks = axisTicks(series.length);
  // A flat line has one value, and one label.
  const levels = [high, (low + high) / 2, low].filter(
    (v, i, all) => all.findIndex((other) => moneyRound(other) === moneyRound(v)) === i,
  );

  return (
    <>
      <header className="flex flex-col gap-3 pt-2 pb-1">
        <p className="m-0 text-muted">Everything you own, less everything you owe</p>
        <PageTitle>{money(breakdown.netWorth)}</PageTitle>
        {first && last && series.length > 1 ? (
          <p className="n m-0 text-muted">
            {change === 0
              ? "Unchanged"
              : `${change > 0 ? "Up" : "Down"} ${money(Math.abs(change))}`}{" "}
            since {longDate(first.date)}.
          </p>
        ) : null}
      </header>

      {series.length > 1 && first && last ? (
        <Card label="Net worth over time" large className="flex flex-col gap-3">
          <H2>Over time</H2>
          <div className="grid grid-cols-[minmax(0,1fr)_64px] gap-x-2.5 gap-y-2">
            <div className="relative h-[240px]">
              <svg
                viewBox={`0 0 ${W} ${H}`}
                preserveAspectRatio="none"
                role="img"
                aria-label={`Net worth from ${longDate(first.date)} to ${longDate(last.date)}: ${money(first.netWorth)} to ${money(last.netWorth)}`}
                className="absolute inset-0 h-full w-full overflow-visible"
              >
                <path
                  d={levels.map((v) => `M0,${y(v)} H${W}`).join(" ")}
                  className="fill-none stroke-line"
                  strokeWidth={1}
                  vectorEffect="non-scaling-stroke"
                />
                <path d={`${line} V${H} H0 Z`} className="fill-accent opacity-[0.1]" />
                <path
                  d={line}
                  className="fill-none stroke-accent"
                  strokeWidth={2.5}
                  strokeLinejoin="round"
                  vectorEffect="non-scaling-stroke"
                />
              </svg>
            </div>
            <div aria-hidden="true" className="n relative h-[240px] text-xs text-muted">
              {levels.map((v) => (
                <span
                  key={v}
                  className="absolute left-0 -translate-y-1/2"
                  style={{ top: `${((y(v) / H) * 100).toFixed(1)}%` }}
                >
                  {moneyRound(v)}
                </span>
              ))}
            </div>
            <div className="n relative h-5 text-[13px] whitespace-nowrap text-muted">
              {ticks.map((index, i) => (
                <span
                  key={index}
                  className={cx(
                    "absolute",
                    i === ticks.length - 1 && "-translate-x-full",
                    i > 0 && i < ticks.length - 1 && "-translate-x-1/2",
                  )}
                  style={{ left: `${(index / (series.length - 1)) * 100}%` }}
                >
                  {i === ticks.length - 1 ? "Today" : shortDate(series[index]?.date ?? first.date)}
                </span>
              ))}
            </div>
            <span />
          </div>
          <p className="m-0 text-[13px] text-muted">
            The scale starts near the lowest value, not at zero, so that changes are visible.
          </p>
        </Card>
      ) : null}

      <Card label="What it is made of" className="pb-2.5">
        <H2 className="mb-1.5">What it is made of</H2>
        <ul className="m-0 list-none p-0">
          {ORDER.filter((type) => breakdown.byType[type]).map((type) => (
            <li
              key={type}
              className="n grid grid-cols-[minmax(0,1fr)_auto] gap-3 border-b border-line py-[13px]"
            >
              <span className="font-semibold">{TYPE_LABEL[type]}</span>
              <span className="font-semibold">{money(breakdown.byType[type] ?? 0)}</span>
            </li>
          ))}
          <li className="n grid grid-cols-[minmax(0,1fr)_auto] gap-3 py-[13px] text-muted">
            <span>
              {money(breakdown.assets)} owned, {money(breakdown.liabilities)} owed
            </span>
            <span className="font-semibold text-ink">{money(breakdown.netWorth)}</span>
          </li>
        </ul>
      </Card>
    </>
  );
}
