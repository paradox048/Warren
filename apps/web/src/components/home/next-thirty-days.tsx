"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { addDays, type ProjectionView } from "@warren/core";
import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { fullDate, money, onDay, relativeDay } from "@/lib/format";
import { Card, cx, H2 } from "../ui";
import { BalanceChart } from "./balance-chart";

/** Reads what the user typed as dollars and returns cents, or 0 when it is not an amount. */
function toCents(text: string): number {
  const value = Number(text);
  if (!Number.isFinite(value) || value <= 0) return 0;
  return Math.min(Math.round(value * 100), 100_000_000);
}

export function NextThirtyDays({ projection }: { projection: ProjectionView }) {
  const [amount, setAmount] = useState("");
  const [day, setDay] = useState(3);
  // Wait for a pause in typing or sliding before asking the server.
  const [asked, setAsked] = useState({ cents: 0, day: 3 });
  useEffect(() => {
    const timer = setTimeout(() => setAsked({ cents: toCents(amount), day }), 250);
    return () => clearTimeout(timer);
  }, [amount, day]);

  const date = addDays(projection.today, asked.day);
  const whatIf = useQuery({
    queryKey: ["what-if", asked.cents, date, projection.spare],
    queryFn: () => api.cashFlow.whatIf({ amount: asked.cents, date }),
    enabled: asked.cents > 0,
    placeholderData: keepPreviousData,
  });

  const trying = asked.cents > 0 && whatIf.data !== undefined;
  const shown = trying ? whatIf.data.projection : projection;
  const low = shown.lowestBalance;
  const short = low < 0;
  const verdict = !trying
    ? short
      ? `You go ${money(-low)} below zero ${onDay(shown.lowestBalanceDate, shown.today)}.`
      : `Lowest point: ${money(low)}, ${relativeDay(shown.lowestBalanceDate, shown.today)}. You stay above zero the whole way.`
    : short
      ? `With that, you would be ${money(-low)} short ${onDay(shown.lowestBalanceDate, shown.today)}.`
      : `With that, your lowest point is ${money(low)}, ${relativeDay(shown.lowestBalanceDate, shown.today)}. Still covered.`;

  const picked = addDays(projection.today, day);
  const dayLabel = day <= 1 ? relativeDay(picked, projection.today) : fullDate(picked);

  return (
    <Card label="The next 30 days" large className="flex flex-col gap-3.5 pb-[22px]">
      <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1.5">
        <H2>The next 30 days</H2>
        <p
          aria-live="polite"
          className={cx("n m-0", short ? "font-semibold text-shortfall" : "text-muted")}
        >
          {verdict}
        </p>
      </div>

      <BalanceChart
        input={{
          today: shown.today,
          start: shown.spendableNow - shown.setAside,
          lookAhead: shown.lookAhead,
          lowestBalance: shown.lowestBalance,
          lowestBalanceDate: shown.lowestBalanceDate,
        }}
      />

      <div className="flex flex-col gap-1.5 border-t border-line pt-4">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <label htmlFor="whatif-amount" className="font-semibold">
            What if I spend
          </label>
          <span className="flex min-h-11 items-center gap-1.5 rounded-control border border-edge px-3 focus-within:outline-[3px] focus-within:outline-offset-2 focus-within:outline-accent focus-within:outline-solid">
            <span aria-hidden="true">$</span>
            <input
              id="whatif-amount"
              className="n w-24 border-0 bg-transparent text-ink focus-visible:outline-none"
              type="number"
              min={0}
              step={10}
              inputMode="decimal"
              placeholder="400"
              value={amount}
              onChange={(event) => setAmount(event.target.value)}
            />
          </span>
          <label htmlFor="whatif-day" className="font-semibold">
            on {dayLabel}
          </label>
        </div>
        <input
          id="whatif-day"
          type="range"
          min={0}
          max={29}
          step={1}
          value={day}
          aria-valuetext={dayLabel}
          onChange={(event) => setDay(Number(event.target.value))}
          className="m-0 h-11 w-[calc(100%-56px)] accent-accent"
        />
        <p className="m-0 text-[13px] text-muted">
          Slide to pick the day. The line above redraws. Warren only does the arithmetic; the
          decision is yours.
        </p>
        {whatIf.isError ? (
          <p role="alert" className="m-0 text-[13px] font-semibold text-shortfall">
            Warren could not work that out just now.
          </p>
        ) : null}
      </div>
    </Card>
  );
}
