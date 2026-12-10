import type { ProjectionView } from "@warren/core";
import Link from "next/link";
import { beforeHorizonNote, dayCell, money, plural } from "@/lib/format";
import { Card, cx, H2 } from "../ui";

const KIND: Readonly<Record<string, string>> = {
  subscription: "Subscription",
  bill: "Bill",
  saving: "Regular saving",
  income: "Regular deposit",
  hypothetical: "Your purchase",
};

const ROWS = 8;

/** What is coming, in date order, with a mark on what falls before the horizon. */
export function SpokenFor({ projection }: { projection: ProjectionView }) {
  const rows = projection.lookAhead.slice(0, ROWS);
  const beforeNote = beforeHorizonNote(projection.horizon, projection.horizonReason);
  return (
    <Card label="Spoken for" className="pb-2.5">
      <H2 className="mb-1.5">Spoken for</H2>
      {rows.length === 0 ? (
        <p className="m-0 pb-3.5 text-muted">Nothing regular is expected in the next 30 days.</p>
      ) : (
        <ul className="m-0 list-none p-0">
          {rows.map((row) => {
            const before = row.amount < 0 && row.date < projection.horizon;
            return (
              <li
                key={`${row.seriesId}-${row.date}`}
                className="n grid grid-cols-[62px_minmax(0,1fr)_auto] items-center gap-3 border-b border-line py-[13px]"
              >
                <span className="text-muted">{row.overdue ? "Due" : dayCell(row.date)}</span>
                <span className="flex flex-col">
                  <span className="font-semibold">{row.label}</span>
                  <span className="text-[13px] text-muted">
                    {KIND[row.kind] ?? "Regular charge"}
                    {row.overdue ? ", expected by now" : before ? beforeNote : ""}
                  </span>
                </span>
                <span className={cx("font-semibold", row.amount > 0 && "text-income")}>
                  {money(row.amount, { plus: true })}
                </span>
              </li>
            );
          })}
        </ul>
      )}
      <Link href="/recurring" className="inline-block pt-3.5 pb-3 font-semibold">
        See all {plural(projection.chargesCounted, "regular charge")}
      </Link>
    </Card>
  );
}
