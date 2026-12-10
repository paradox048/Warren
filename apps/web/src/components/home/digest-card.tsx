"use client";

import { useQuery } from "@tanstack/react-query";
import type { AlertType, IsoDate, SeriesView } from "@warren/core";
import Link from "next/link";
import { useEffect, useRef } from "react";
import { api, keys } from "@/lib/api";
import { connectionHref } from "@/lib/connection-health";
import { list, onDay, plural } from "@/lib/format";
import { Card, H2 } from "../ui";

const ALERT_TITLE: Readonly<Record<AlertType, string>> = {
  price_increase: "A price went up",
  charged_after_cancel: "Charged after you cancelled",
  possible_duplicate: "Possible duplicate",
  new_series: "New regular charge found",
  shortfall: "You may run short",
  connection_failing: "A connection keeps failing",
  needs_reconnect: "A connection needs you to sign in",
};

/** The calendar day in Toronto of a moment, to say "on Monday". */
const dayOf = (iso: string): IsoDate =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Toronto",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(iso));

/** "Since you last looked" (spec 14.8): what changed, what needs an answer, and that nothing else does. */
export function DigestCard({ today, waiting }: { today: IsoDate; waiting: readonly SeriesView[] }) {
  // Read once per visit: marking it seen must not empty the card the user is reading.
  const digest = useQuery({
    queryKey: keys.digest,
    queryFn: api.digest.get,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
  });
  const marked = useRef(false);
  useEffect(() => {
    if (digest.data && !marked.current) {
      marked.current = true;
      void api.digest.seen().catch(() => undefined);
    }
  }, [digest.data]);

  if (!digest.data) return null;
  const { since, alerts, postedCount } = digest.data;
  const quiet = alerts.length === 0 && waiting.length === 0;

  return (
    <Card label="Since you last looked" className="flex-[1_1_340px]">
      <H2>
        {since ? `Since you last looked, ${onDay(dayOf(since), today)}` : "Welcome to Warren"}
      </H2>
      <div className="flex flex-col">
        {alerts.map((alert) => (
          <div key={alert.id} className="flex flex-col gap-0.5 border-b border-line py-3.5">
            <span className="font-semibold">{ALERT_TITLE[alert.type]}</span>
            <span className="n text-muted">{alert.message}</span>
            {alert.type === "needs_reconnect" || alert.type === "connection_failing" ? (
              <Link
                href={connectionHref(alert.connectionId ?? null)}
                className="inline-flex min-h-11 items-center font-semibold"
              >
                Fix this on Accounts
              </Link>
            ) : null}
          </div>
        ))}
        {waiting.length > 0 ? (
          <div className="flex flex-col gap-0.5 border-b border-line py-3.5">
            <span className="font-semibold">
              {waiting.length === 1
                ? "1 charge might repeat"
                : `${waiting.length} charges might repeat`}
            </span>
            <span className="text-muted">
              {list(waiting.slice(0, 4).map((s) => s.label))}
              {waiting.length > 4 ? " and others" : ""}.{" "}
              {waiting.length === 1 ? "It is" : "They are"} left out until you say.
            </span>
            <a href="#review" className="pt-2 font-semibold">
              Answer {plural(waiting.length, "question")}
            </a>
          </div>
        ) : null}
        <div className="flex flex-col gap-0.5 pt-3.5">
          <span className="font-semibold">
            {quiet ? "Nothing needs you" : "Everything else went as expected"}
          </span>
          <span className="text-muted">
            {postedCount > 0
              ? `${plural(postedCount, "regular charge")} came out as expected.`
              : "No regular charges have come out since then."}
            {quiet ? "" : " Nothing else needs you."}
          </span>
        </div>
      </div>
    </Card>
  );
}
