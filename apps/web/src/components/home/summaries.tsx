"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { api, keys } from "@/lib/api";
import { money } from "@/lib/format";
import { Card } from "../ui";

/** Two figures that live on their own screens, with the way to each. */
export function Summaries() {
  const recurring = useQuery({ queryKey: keys.recurring, queryFn: api.recurring.list });
  const netWorth = useQuery({ queryKey: keys.netWorth, queryFn: api.netWorth.get });
  if (!recurring.data && !netWorth.data) return null;
  return (
    <div className="flex flex-wrap items-stretch gap-6">
      {recurring.data ? (
        <Card label="Regular charges" className="flex flex-[1_1_300px] flex-col gap-1">
          <span className="text-muted">Subscriptions and bills take</span>
          <span className="n font-display text-[28px] leading-tight font-semibold">
            {money(recurring.data.totals.monthly)} a month
          </span>
          <span className="n text-muted">{money(recurring.data.totals.yearly)} a year</span>
          <Link href="/recurring" className="pt-2 font-semibold">
            See what they are
          </Link>
        </Card>
      ) : null}
      {netWorth.data ? (
        <Card label="Net worth" className="flex flex-[1_1_300px] flex-col gap-1">
          <span className="text-muted">Everything you own, less everything you owe</span>
          <span className="n font-display text-[28px] leading-tight font-semibold">
            {money(netWorth.data.breakdown.netWorth)}
          </span>
          <span className="n text-muted">
            {money(netWorth.data.breakdown.assets)} owned,{" "}
            {money(netWorth.data.breakdown.liabilities)} owed
          </span>
          <Link href="/net-worth" className="pt-2 font-semibold">
            See how it has changed
          </Link>
        </Card>
      ) : null}
    </div>
  );
}
