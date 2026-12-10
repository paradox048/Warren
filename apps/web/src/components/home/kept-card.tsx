"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { addDays, ApiError } from "@warren/core";
import { api, errorMessage, keys } from "@/lib/api";
import { longDate, money, moneyRound, shortDate } from "@/lib/format";
import { Button, Card, cx, H2 } from "../ui";

const isGone = (error: unknown) => error instanceof ApiError && error.status === 404;

/**
 * What the newest pay period Warren can vouch for ended up with, the five before it, and
 * "set aside" (spec 14.4, 14.5). That period is only called the last one when it is: an
 * account whose history stops early leaves later periods out, and then it is named by
 * its dates and its amount is not offered for setting aside.
 */
export function KeptCard() {
  const queryClient = useQueryClient();
  const kept = useQuery({ queryKey: keys.kept, queryFn: api.kept.get });
  const setAsides = useQuery({ queryKey: keys.setAsides, queryFn: api.setAsides.list });
  const recurring = useQuery({ queryKey: keys.recurring, queryFn: api.recurring.list });
  // Run whether the change worked or not: a request can take effect on the server and
  // still fail here, and the figures must show what the server now holds.
  const refresh = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: keys.setAsides }),
      queryClient.invalidateQueries({ queryKey: keys.cashFlow }),
    ]);
  const setAside = useMutation({
    mutationFn: (amount: number) => api.setAsides.create({ amount }),
    onSettled: refresh,
  });
  const undo = useMutation({
    mutationFn: async (ids: string[]) => {
      // Every one is tried, so one failure does not strand the rest.
      const results = await Promise.allSettled(ids.map((id) => api.setAsides.release(id)));
      for (const result of results) {
        // "Not found" means it was already released, which is what was asked for.
        if (result.status === "rejected" && !isGone(result.reason)) throw result.reason;
      }
    },
    onSettled: refresh,
  });

  const periods = kept.data?.periods ?? [];
  const last = periods.at(-1);
  // With no regular income there are no pay periods, and nothing to show.
  if (!last) return null;
  // Whether this is the last period is not known until the regular deposits are.
  if (recurring.isPending) return null;
  // A period ends the day the next pay arrives, so the period that has just ended is the
  // one ending on the most recent pay. Anything else is an older period.
  const latest = (recurring.data?.series ?? []).some(
    (s) => s.kind === "income" && s.counted && s.lastDate === last.end,
  );
  const when = latest
    ? "last pay period"
    : `from ${longDate(last.start)} to ${longDate(addDays(last.end, -1))}`;

  const open = setAsides.data?.setAsides ?? [];
  const asideTotal = setAsides.data?.total ?? 0;
  const total = periods.reduce((sum, p) => sum + p.kept, 0);
  const tallest = Math.max(1, ...periods.map((p) => Math.abs(p.kept)));
  const nothing = periods.filter((p) => p.kept <= 0).length;
  const busy = setAside.isPending || undo.isPending;
  const failure = setAside.error ?? undo.error;
  // Only what the period that has just ended kept is offered: an older amount says
  // nothing about what is spare today.
  const offer = latest && last.kept > 0;

  return (
    <Card label="Kept" className="flex flex-[1_1_340px] flex-col gap-3">
      <H2 className="n">
        {last.kept > 0
          ? `You kept ${money(last.kept)} ${when}`
          : last.kept === 0
            ? `You kept nothing ${when}`
            : `You spent ${money(-last.kept)} more than came in ${when}`}
      </H2>
      <p className="n m-0 text-muted">
        {money(last.moneyIn)} came in and {money(last.moneyOut)} went out, regular saving included.
      </p>
      {latest ? null : (
        <p className="m-0 text-muted">
          Later pay periods are not shown. At least one day-to-day account has no transactions that
          recent.
        </p>
      )}

      <ol
        className="m-0 flex h-[132px] list-none items-end gap-2.5 p-0 pt-1.5"
        aria-label={
          latest ? "Kept in each of your last pay periods" : "Kept in each pay period shown"
        }
      >
        {periods.map((period, index) => (
          <li
            key={period.start}
            className="n flex h-full min-w-0 flex-[1_1_0] flex-col items-center justify-end gap-1 text-[13px]"
          >
            <span className={period.kept < 0 ? "text-shortfall" : "text-ink"}>
              {moneyRound(period.kept)}
            </span>
            <span
              aria-hidden="true"
              className={cx(
                "min-h-[3px] w-full rounded-t-md",
                period.kept < 0
                  ? "bg-shortfall/40"
                  : index === periods.length - 1
                    ? "bg-accent"
                    : "bg-track",
              )}
              style={{ height: `${((Math.abs(period.kept) / tallest) * 60).toFixed(1)}%` }}
            />
            <span className="whitespace-nowrap text-muted">
              <span className="sr-only">pay period from </span>
              {shortDate(period.start)}
            </span>
          </li>
        ))}
      </ol>

      <p className="n m-0 text-muted">
        Kept over {latest ? "your last" : periods.length === 1 ? "this" : "these"}{" "}
        {periods.length === 1 ? "pay period" : `${periods.length} pay periods`}: {money(total)}.
        {nothing > 0
          ? ` ${nothing === 1 ? "One of them" : `${nothing} of them`} kept nothing, and that is shown too.`
          : ""}
      </p>

      <div className="flex flex-wrap items-center gap-x-3.5 gap-y-2.5">
        {open.length > 0 ? (
          <Button
            aria-pressed="true"
            disabled={busy}
            onClick={() => undo.mutate(open.map((s) => s.id))}
          >
            Undo
          </Button>
        ) : offer ? (
          <Button
            variant="primary"
            aria-pressed="false"
            disabled={busy}
            onClick={() => setAside.mutate(last.kept)}
          >
            Set the {money(last.kept)} aside
          </Button>
        ) : null}
        <span aria-live="polite" className="flex-[1_1_200px] text-[13px] text-muted">
          {failure
            ? errorMessage(failure)
            : open.length > 0
              ? `${money(asideTotal)} set aside. Warren no longer counts it as spare. No money was moved.`
              : offer
                ? "Warren does not move money. It stops counting this as spare."
                : ""}
        </span>
      </div>
    </Card>
  );
}
