"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { SeriesView, updateSeriesRequestSchema } from "@warren/core";
import type { z } from "zod";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useState, type FormEvent } from "react";
import { api, errorMessage, keys } from "@/lib/api";
import {
  INTERVAL_LABEL,
  list,
  longDate,
  moneyIn,
  onDay,
  plural,
  sumByCurrency,
} from "@/lib/format";
import { priceSteps } from "@/lib/history";
import { Button, Card, Failed, H2, Loading, PageTitle } from "./ui";

type UpdateSeriesRequest = z.input<typeof updateSeriesRequestSchema>;

const field = "min-h-11 rounded-control border border-edge bg-surface px-3 text-ink";
const KIND_LABEL = {
  subscription: "Subscription",
  bill: "Bill",
  saving: "Regular saving",
  income: "Regular deposit",
} as const;
const STATUS_NOTE: Readonly<Record<string, string>> = {
  cancelled: "You marked this cancelled. Warren will warn you if it charges again.",
  dismissed: "You said this does not repeat. It is left out of every figure.",
  ended:
    "This has stopped, so it is left out of every figure. Warren will count it again if it comes back.",
};
/** The most history one request returns. Older charges are not fetched. */
const HISTORY_LIMIT = 200;

/** One regular charge: what it costs, every time it was charged, and the user's say on it. */
export function SeriesDetail() {
  const { id } = useParams<{ id: string }>();
  const queryClient = useQueryClient();
  const recurring = useQuery({ queryKey: keys.recurring, queryFn: api.recurring.list });
  const cashFlow = useQuery({ queryKey: keys.cashFlow, queryFn: api.cashFlow.get });
  const history = useQuery({
    queryKey: keys.transactions({ seriesId: id }),
    queryFn: () => api.transactions.list({ seriesId: id, limit: HISTORY_LIMIT }),
  });
  const [saved, setSaved] = useState("");
  const change = useMutation({
    mutationFn: (patch: UpdateSeriesRequest) => api.recurring.update(id, patch),
    onSuccess: () => {
      setSaved("Saved.");
      return Promise.all([
        queryClient.invalidateQueries({ queryKey: keys.recurring }),
        queryClient.invalidateQueries({ queryKey: keys.cashFlow }),
      ]);
    },
    onError: () => setSaved(""),
  });

  if (recurring.isPending) return <Loading what="this charge" />;
  if (recurring.isError)
    return (
      <Failed message={errorMessage(recurring.error)} retry={() => void recurring.refetch()} />
    );
  const series = recurring.data.series.find((s) => s.id === id);
  if (!series) {
    return (
      <>
        <PageTitle>That regular charge is not here.</PageTitle>
        <Link href="/recurring" className="font-semibold">
          Back to all regular charges
        </Link>
      </>
    );
  }

  const today = cashFlow.data?.projection.today;
  const charges = history.data?.items ?? [];
  // More exist than were fetched: the list, its count and its total are not the whole story.
  const capped = history.data ? history.data.nextCursor !== null : false;
  const steps = series.amountKind === "fixed" ? priceSteps(charges) : [];
  const income = series.kind === "income";
  const historyTitle = capped
    ? income
      ? "The latest times it arrived"
      : "The latest times it was charged"
    : income
      ? "Every time it arrived"
      : "Every time it was charged";
  // One total for each currency; they are never added together here.
  const totals = sumByCurrency(
    charges.map((c) => ({ currency: c.currency, amount: Math.abs(c.amount) })),
  );

  return (
    <>
      <header className="flex flex-col gap-3 pt-2 pb-1">
        <Link href="/recurring" className="font-semibold">
          All regular charges
        </Link>
        <PageTitle>{series.label}</PageTitle>
        <p className="n m-0 text-muted">
          {KIND_LABEL[series.kind]}. {series.amountKind === "variable" ? "About " : ""}
          {moneyIn(series.amount, series.currency)}, {INTERVAL_LABEL[series.interval].toLowerCase()}
          {income ? "" : `, which is ${moneyIn(series.yearlyAmount, series.currency)} a year`}.
          {series.status === "active" && today ? ` Next ${onDay(series.nextDate, today)}.` : ""}
        </p>
        {STATUS_NOTE[series.status] ? (
          <p className="m-0 font-semibold">{STATUS_NOTE[series.status]}</p>
        ) : null}
        {series.needsReview ? (
          <p className="m-0 font-semibold text-attention">
            Warren is not sure this repeats, so it is left out of every figure until you say.
          </p>
        ) : null}
      </header>

      <Card label="Your say" className="flex flex-col gap-4">
        <H2>Your say</H2>
        <Settings
          key={`${series.displayName}|${series.kind}`}
          series={series}
          busy={change.isPending}
          save={change.mutate}
        />
        <div className="flex flex-wrap gap-2.5">
          {series.needsReview ? (
            <>
              <Button
                variant="primary"
                disabled={change.isPending}
                onClick={() => change.mutate({ action: "confirm" })}
              >
                Yes, it repeats
              </Button>
              <Button
                disabled={change.isPending}
                onClick={() => change.mutate({ action: "dismiss" })}
              >
                No, it does not
              </Button>
            </>
          ) : series.status === "active" ? (
            <>
              {income ? null : (
                <Button
                  disabled={change.isPending}
                  onClick={() => change.mutate({ action: "cancel" })}
                >
                  I cancelled this
                </Button>
              )}
              <Button
                disabled={change.isPending}
                onClick={() => change.mutate({ action: "dismiss" })}
              >
                This does not repeat
              </Button>
            </>
          ) : series.status === "cancelled" ? (
            <Button
              disabled={change.isPending}
              onClick={() => change.mutate({ action: "restore" })}
            >
              Undo: it is not cancelled
            </Button>
          ) : series.status === "dismissed" ? (
            // Undo puts it back as it was. If Warren was not sure it repeats, that means
            // back to the question, so the button does not promise that it repeats.
            <Button
              disabled={change.isPending}
              aria-label={`Undo: ${series.label} is no longer hidden`}
              onClick={() => change.mutate({ action: "restore" })}
            >
              Undo
            </Button>
          ) : null}
        </div>
        <p
          aria-live="polite"
          className={`m-0 ${change.isError ? "font-semibold text-shortfall" : "text-muted"}`}
        >
          {change.isError ? errorMessage(change.error) : saved}
        </p>
      </Card>

      {steps.length > 0 ? (
        <Card label="Price changes" className="pb-2.5">
          <H2 className="mb-1.5">Price changes</H2>
          <ul className="m-0 list-none p-0">
            {[...steps].reverse().map((step) => (
              <li
                key={step.date}
                className="n grid grid-cols-[minmax(0,1fr)_auto] gap-3 border-b border-line py-[13px] last:border-b-0"
              >
                <span>
                  <span className="font-semibold">
                    {step.to > step.from ? "Went up" : "Went down"}
                  </span>{" "}
                  on {longDate(step.date)}
                </span>
                <span className="font-semibold">
                  {moneyIn(step.from, series.currency)} to {moneyIn(step.to, series.currency)}
                </span>
              </li>
            ))}
          </ul>
        </Card>
      ) : null}

      <Card label={historyTitle} className="pb-2.5">
        <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1.5">
          <H2>{historyTitle}</H2>
          {capped ? (
            <p className="n m-0 text-muted">
              Showing the latest {charges.length}. Older ones are not listed.
            </p>
          ) : charges.length > 0 ? (
            <p className="n m-0 text-muted">
              {plural(charges.length, "time")},{" "}
              {list(totals.map((t) => moneyIn(t.amount, t.currency)))} in all
            </p>
          ) : null}
        </div>
        {history.isPending ? (
          <Loading what="its history" />
        ) : history.isError ? (
          <p role="alert" className="m-0 py-3 font-semibold text-shortfall">
            {errorMessage(history.error)}
          </p>
        ) : charges.length === 0 ? (
          <p className="m-0 py-3 text-muted">Nothing is linked to this yet.</p>
        ) : (
          <ul className="m-0 list-none p-0">
            {charges.map((charge) => (
              <li
                key={charge.id}
                className="n grid grid-cols-[minmax(0,1fr)_auto] gap-3 border-b border-line py-[11px] last:border-b-0"
              >
                <span className="flex min-w-0 flex-col">
                  <span className="font-semibold">
                    {longDate(charge.date)}, {charge.date.slice(0, 4)}
                  </span>
                  <span className="truncate text-[13px] text-muted">{charge.description}</span>
                </span>
                <span className={`font-semibold ${charge.amount > 0 ? "text-income" : ""}`}>
                  {moneyIn(charge.amount, charge.currency, { plus: true })}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </>
  );
}

function Settings({
  series,
  busy,
  save,
}: {
  series: SeriesView;
  busy: boolean;
  save: (patch: UpdateSeriesRequest) => void;
}) {
  const [name, setName] = useState(series.displayName ?? "");
  const [kind, setKind] = useState(series.kind);
  const income = series.kind === "income";

  function submit(event: FormEvent) {
    event.preventDefault();
    const patch: { displayName?: string | null; kind?: "subscription" | "bill" | "saving" } = {};
    const trimmed = name.trim();
    if (trimmed !== (series.displayName ?? "")) patch.displayName = trimmed === "" ? null : trimmed;
    if (!income && kind !== series.kind && kind !== "income") patch.kind = kind;
    if (Object.keys(patch).length > 0) save(patch);
  }

  return (
    <form method="post" onSubmit={submit} className="flex flex-wrap items-end gap-3">
      <label className="flex flex-[2_1_240px] flex-col gap-1.5 font-semibold">
        Your name for it
        <input
          className={field}
          value={name}
          maxLength={80}
          placeholder={series.label}
          onChange={(e) => setName(e.target.value)}
        />
      </label>
      {income ? null : (
        <label className="flex flex-[1_1_180px] flex-col gap-1.5 font-semibold">
          What it is
          <select
            className={field}
            value={kind}
            onChange={(e) => setKind(e.target.value as typeof kind)}
          >
            <option value="subscription">Subscription</option>
            <option value="bill">Bill</option>
            <option value="saving">Regular saving</option>
          </select>
        </label>
      )}
      <Button type="submit" disabled={busy}>
        Save
      </Button>
    </form>
  );
}
