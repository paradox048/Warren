"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { SeriesView } from "@warren/core";
import Link from "next/link";
import { useState } from "react";
import { regularTotals } from "@/components/home/regular-total";
import { Button, Card, cx, Failed, H2, Loading, PageTitle } from "@/components/ui";
import { api, errorMessage, keys } from "@/lib/api";
import { INTERVAL_LABEL, list, moneyIn, onDay, plural, sumByCurrency } from "@/lib/format";

type Period = "month" | "year";

export default function RecurringPage() {
  const queryClient = useQueryClient();
  const [period, setPeriod] = useState<Period>("month");
  const [notice, setNotice] = useState("");
  const recurring = useQuery({ queryKey: keys.recurring, queryFn: api.recurring.list });
  const cashFlow = useQuery({ queryKey: keys.cashFlow, queryFn: api.cashFlow.get });
  const change = useMutation({
    mutationFn: ({ series, action }: { series: SeriesView; action: "cancel" | "restore" }) =>
      api.recurring.update(series.id, { action }),
    onSuccess: (_result, { series, action }) => {
      setNotice(
        action === "cancel"
          ? `${series.label} is out of your totals. That frees up ${moneyIn(series.yearlyAmount, series.currency)} a year.`
          : `${series.label} is counted again.`,
      );
      return Promise.all([
        queryClient.invalidateQueries({ queryKey: keys.recurring }),
        queryClient.invalidateQueries({ queryKey: keys.cashFlow }),
      ]);
    },
    onError: (error) => setNotice(errorMessage(error)),
  });

  if (recurring.isPending) return <Loading what="your regular charges" />;
  if (recurring.isError)
    return (
      <Failed message={errorMessage(recurring.error)} retry={() => void recurring.refetch()} />
    );

  const today = cashFlow.data?.projection.today;
  const { series, totals, currency: shownIn } = recurring.data;
  const per = period === "year" ? "a year" : "a month";
  /** A series' cost in its own currency, labelled when that is not Canadian dollars. */
  const show = (s: Pick<SeriesView, "monthlyAmount" | "yearlyAmount" | "currency">) =>
    `${moneyIn(period === "year" ? s.yearlyAmount : s.monthlyAmount, s.currency)} ${per}`;
  const next = (s: SeriesView) => (today ? `Next ${onDay(s.nextDate, today)}` : "");

  const live = series.filter((s) => s.counted || s.status === "cancelled");
  const subscriptions = live
    .filter((s) => s.kind === "subscription")
    .sort((a, b) => b.yearlyAmount - a.yearlyAmount);
  // Cancelled ones stay listed, after the rest, so the way to undo is never lost.
  const bills = live
    .filter((s) => s.kind === "bill" || s.kind === "saving")
    .sort(
      (a, b) =>
        Number(a.status === "cancelled") - Number(b.status === "cancelled") ||
        b.yearlyAmount - a.yearlyAmount,
    );
  const income = series.filter((s) => s.kind === "income" && s.counted);
  const waiting = series.filter((s) => s.needsReview);
  // Left out of every figure: the user said it does not repeat, or it stopped by itself.
  const hidden = series
    .filter((s) => s.status === "dismissed" || s.status === "ended")
    .sort((a, b) => a.label.localeCompare(b.label));
  // Home counts regular saving as spoken for; the totals here cover only what leaves for good.
  const counted = series.filter((s) => s.counted && s.kind !== "income");
  const saving = counted.some((s) => s.kind === "saving");
  // The sum of the counted subscriptions and bills listed below, and nothing else.
  const take = list(
    regularTotals(series, totals, shownIn, period).map(
      (t) => `${moneyIn(t.amount, t.currency)} ${per}`,
    ),
  );
  const activeSubs = subscriptions.filter((s) => s.status === "active");
  // A bar compares like with like: only charges in the currency the totals are shown in
  // get one, because the browser has no exchange rate to compare the others with.
  const comparable = (s: SeriesView) => s.currency === shownIn;
  const largest = Math.max(1, ...subscriptions.filter(comparable).map((s) => s.yearlyAmount));
  const allComparable = subscriptions.every(comparable);
  // One total for each currency; they are never added together here.
  const subsTotals = sumByCurrency(
    activeSubs.map((s) => ({
      currency: s.currency,
      amount: period === "year" ? s.yearlyAmount : s.monthlyAmount,
    })),
  );

  return (
    <>
      <header className="flex flex-col gap-[18px] pt-2 pb-1">
        <PageTitle>
          {counted.length === 0
            ? "Warren has not found any regular charges yet."
            : `You have ${plural(counted.length, "regular charge")}. ${saving ? "Not counting what you save, they" : "They"} take ${take}.`}
        </PageTitle>
        <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
          <div role="group" aria-label="Show amounts" className="flex rounded-xl bg-surface p-1">
            {(["month", "year"] as const).map((option) => (
              <button
                key={option}
                type="button"
                aria-pressed={period === option}
                onClick={() => setPeriod(option)}
                className={cx(
                  "min-h-11 rounded-[9px] border-0 px-4 font-semibold",
                  period === option ? "bg-ink text-white" : "bg-transparent text-ink",
                )}
              >
                Per {option}
              </button>
            ))}
          </div>
          <p aria-live="polite" className="m-0 max-w-[52ch] text-muted">
            {notice}
          </p>
        </div>
      </header>

      <Card label="Subscriptions" large className="pb-4">
        <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1.5">
          <H2>Subscriptions</H2>
          <p className="n m-0 text-muted">
            {plural(activeSubs.length, "subscription")}
            {subsTotals.length > 0
              ? `, ${list(subsTotals.map((t) => `${moneyIn(t.amount, t.currency)} ${per}`))}`
              : ""}
            . The bars compare what each costs over a year
            {allComparable ? "" : `, for charges in ${shownIn}`}.
          </p>
        </div>
        {subscriptions.length === 0 ? (
          <p className="m-0 py-4 text-muted">None found yet.</p>
        ) : (
          <ul className="m-0 list-none p-0">
            {subscriptions.map((s) => {
              const off = s.status === "cancelled";
              return (
                <li
                  key={s.id}
                  className={cx(
                    "n flex flex-wrap items-center gap-x-5 gap-y-2 border-b border-line py-3.5 last:border-b-0",
                    off && "opacity-55",
                  )}
                >
                  <span className="flex min-w-0 flex-[1_1_200px] flex-col">
                    <Link
                      href={`/recurring/${s.id}`}
                      className={cx("font-semibold text-ink", off && "line-through")}
                    >
                      {s.label}
                    </Link>
                    <span className="text-[13px] text-muted">
                      {off
                        ? "Marked cancelled. Warren will warn you if it charges again."
                        : `${INTERVAL_LABEL[s.interval]}. ${next(s)}`}
                    </span>
                  </span>
                  <span
                    aria-hidden="true"
                    className="h-2.5 flex-[2_1_160px] rounded-full bg-ground"
                  >
                    {comparable(s) ? (
                      <span
                        className="block h-2.5 rounded-full bg-accent"
                        style={{ width: `${((s.yearlyAmount / largest) * 100).toFixed(1)}%` }}
                      />
                    ) : null}
                  </span>
                  <span className="flex-[0_0_140px] text-right font-semibold">{show(s)}</span>
                  <Button
                    disabled={change.isPending}
                    aria-label={
                      off ? `Undo: ${s.label} is not cancelled` : `I cancelled ${s.label}`
                    }
                    onClick={() => change.mutate({ series: s, action: off ? "restore" : "cancel" })}
                  >
                    {off ? "Undo" : "I cancelled this"}
                  </Button>
                </li>
              );
            })}
          </ul>
        )}
      </Card>

      <div className="flex flex-wrap items-start gap-6">
        <Card label="Bills and saving" className="flex-[3_1_360px] pb-2.5">
          <H2 className="mb-1.5">Bills and saving</H2>
          {bills.length === 0 ? (
            <p className="m-0 pb-3.5 text-muted">None found yet.</p>
          ) : (
            <ul className="m-0 list-none p-0">
              {bills.map((s) => {
                const off = s.status === "cancelled";
                return (
                  <li
                    key={s.id}
                    className={cx(
                      "n flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-line py-[13px] last:border-b-0",
                      off && "opacity-55",
                    )}
                  >
                    <span className="flex min-w-0 flex-[1_1_200px] flex-col">
                      <Link
                        href={`/recurring/${s.id}`}
                        className={cx("font-semibold text-ink", off && "line-through")}
                      >
                        {s.label}
                      </Link>
                      <span className="text-[13px] text-muted">
                        {off ? (
                          "Marked cancelled. Warren will warn you if it charges again."
                        ) : (
                          <>
                            {s.kind === "saving" ? "Regular saving" : "Bill"},{" "}
                            {INTERVAL_LABEL[s.interval].toLowerCase()}
                            {s.amountKind === "variable" ? ", amount varies" : ""}. {next(s)}
                          </>
                        )}
                      </span>
                    </span>
                    <span className="font-semibold">{show(s)}</span>
                    {off ? (
                      <Button
                        disabled={change.isPending}
                        aria-label={`Undo: ${s.label} is not cancelled`}
                        onClick={() => change.mutate({ series: s, action: "restore" })}
                      >
                        Undo
                      </Button>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
        </Card>

        <div className="flex min-w-0 flex-[2_1_300px] flex-col gap-6">
          <Card label="Money coming in">
            <H2 className="mb-2.5">Money coming in</H2>
            {income.length === 0 ? (
              <p className="m-0 text-muted">
                No regular deposit found yet. Until one is, Home counts down to the end of the
                month.
              </p>
            ) : (
              <>
                {income.map((s) => (
                  <div key={s.id} className="n flex justify-between gap-3 py-1">
                    <span className="flex flex-col">
                      <Link href={`/recurring/${s.id}`} className="font-semibold text-ink">
                        {s.label}
                      </Link>
                      <span className="text-[13px] text-muted">
                        {INTERVAL_LABEL[s.interval]}. {next(s)}
                      </span>
                    </span>
                    <span className="font-semibold text-income">
                      {moneyIn(s.amount, s.currency, { plus: true })}
                    </span>
                  </div>
                ))}
                <p className="m-0 pt-3.5 text-muted">
                  Warren counts down to this pay on your home screen.
                </p>
              </>
            )}
          </Card>

          {waiting.length > 0 ? (
            <Card label="Not counted yet">
              <H2 className="mb-1.5">Not counted yet</H2>
              <p className="m-0 text-muted">
                {list(waiting.slice(0, 4).map((s) => s.label))}
                {waiting.length > 4 ? " and others" : ""} might repeat. Warren leaves{" "}
                {waiting.length === 1 ? "it" : "them"} out of your totals until you say.
              </p>
              <Link href="/#review" className="inline-block pt-3 font-semibold">
                Answer {plural(waiting.length, "question")} on Home
              </Link>
            </Card>
          ) : null}
        </div>
      </div>

      {hidden.length > 0 ? (
        <Card label="Stopped and hidden" className="py-2">
          <details>
            <summary className="min-h-11 cursor-pointer py-2.5 font-semibold">
              Stopped and hidden ({hidden.length})
            </summary>
            <p className="m-0 pt-1 pb-2 text-muted">
              These are left out of every figure. Open one to see its history or to undo.
            </p>
            <ul className="m-0 list-none p-0">
              {hidden.map((s) => (
                <li
                  key={s.id}
                  className="n flex flex-wrap items-center justify-between gap-x-3 border-b border-line last:border-b-0"
                >
                  <Link
                    href={`/recurring/${s.id}`}
                    className="flex min-h-11 min-w-0 flex-[1_1_200px] items-center font-semibold text-ink"
                  >
                    {s.label}
                  </Link>
                  <span className="text-[13px] text-muted">
                    {s.status === "ended" ? "Has stopped" : "You said it does not repeat"}
                  </span>
                </li>
              ))}
            </ul>
          </details>
        </Card>
      ) : null}
    </>
  );
}
