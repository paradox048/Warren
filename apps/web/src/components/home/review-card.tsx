"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { SeriesView } from "@warren/core";
import { api, errorMessage, keys } from "@/lib/api";
import { INTERVAL_LABEL, moneyIn, plural } from "@/lib/format";
import { Button, Card, H2 } from "../ui";

/** Charges Warren is not sure repeat. A yes counts them from now on; a no drops them. */
export function ReviewCard({ waiting }: { waiting: readonly SeriesView[] }) {
  const queryClient = useQueryClient();
  const answer = useMutation({
    mutationFn: ({ id, action }: { id: string; action: "confirm" | "dismiss" }) =>
      api.recurring.update(id, { action }),
    onSuccess: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: keys.recurring }),
        queryClient.invalidateQueries({ queryKey: keys.cashFlow }),
      ]),
  });
  if (waiting.length === 0) return null;

  return (
    <Card label="Needs a yes or no" id="review" className="scroll-mt-6 pb-2.5">
      <H2 className="mb-1.5">Needs a yes or no</H2>
      <p className="m-0 text-muted">
        These might repeat. Warren leaves them out of every figure until you say. That is the only
        thing it asks of you.
      </p>
      <ul className="m-0 list-none p-0">
        {waiting.map((series) => {
          const pending = answer.isPending && answer.variables?.id === series.id;
          return (
            <li
              key={series.id}
              className="n flex flex-wrap items-center gap-x-5 gap-y-2 border-b border-line py-3.5 last:border-b-0"
            >
              <span className="flex min-w-0 flex-[1_1_240px] flex-col">
                <span className="font-semibold">{series.label}</span>
                <span className="text-[13px] text-muted">
                  {series.amountKind === "variable" ? "About " : ""}
                  {moneyIn(series.amount, series.currency)},{" "}
                  {INTERVAL_LABEL[series.interval].toLowerCase()}. Seen{" "}
                  {plural(series.occurrences, "time")}.
                </span>
              </span>
              <span className="flex gap-2.5">
                <Button
                  variant="primary"
                  disabled={pending}
                  aria-label={`Yes, ${series.label} repeats`}
                  onClick={() => answer.mutate({ id: series.id, action: "confirm" })}
                >
                  Yes, it repeats
                </Button>
                <Button
                  disabled={pending}
                  aria-label={`No, ${series.label} does not repeat`}
                  onClick={() => answer.mutate({ id: series.id, action: "dismiss" })}
                >
                  No
                </Button>
              </span>
            </li>
          );
        })}
      </ul>
      {answer.isError ? (
        <p role="alert" className="m-0 pb-3 font-semibold text-shortfall">
          {errorMessage(answer.error)}
        </p>
      ) : null}
    </Card>
  );
}
