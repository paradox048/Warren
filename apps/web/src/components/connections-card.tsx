"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { Connection, ConnectionStatus, IsoDate } from "@warren/core";
import { useState } from "react";
import { api, errorMessage, keys } from "@/lib/api";
import { connectBank, connectBrokerage } from "@/lib/connect";
import { onDay } from "@/lib/format";
import { Button, Card, cx, H2 } from "./ui";

const STATUS: Readonly<Record<ConnectionStatus, { label: string; tone: string }>> = {
  healthy: { label: "Up to date", tone: "text-income" },
  degraded: { label: "Having trouble", tone: "text-attention" },
  needs_reconnect: { label: "Needs you to sign in again", tone: "text-shortfall" },
  disconnected: { label: "Disconnected", tone: "text-muted" },
};

/** The calendar day in Toronto of a moment. */
const dayOf = (iso: string): IsoDate =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Toronto",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(iso));

/**
 * Direct connections to a bank or brokerage: their health, a refresh, signing in again
 * and disconnecting. Shown only when this installation has provider keys or the user
 * already has a connection.
 */
export function ConnectionsCard({ today }: { today: IsoDate | undefined }) {
  const queryClient = useQueryClient();
  const connections = useQuery({ queryKey: keys.connections, queryFn: api.connections.list });
  const [notice, setNotice] = useState<{ text: string; bad: boolean }>({ text: "", bad: false });
  const refreshAll = () => queryClient.invalidateQueries();
  const say = (text: string, bad = false) => setNotice({ text, bad });
  const failed = (error: unknown) =>
    say(error instanceof Error && !("status" in error) ? error.message : errorMessage(error), true);

  const connect = useMutation({
    mutationFn: async ({
      kind,
      connectionId,
    }: {
      kind: "plaid" | "snaptrade";
      connectionId?: string;
    }) => {
      if (kind === "snaptrade") {
        await connectBrokerage(connectionId);
        return "leaving" as const;
      }
      return connectBank(connectionId);
    },
    onSuccess: (outcome) => {
      if (outcome === "connected")
        say("Connected. Warren is fetching your accounts now; this can take a minute.");
      return refreshAll();
    },
    onError: failed,
  });
  const sync = useMutation({
    mutationFn: (id: string) => api.connections.sync(id),
    onSuccess: (result) => {
      say(
        result.queued
          ? "Refreshing. New transactions appear in a minute or two."
          : "A refresh is already under way.",
      );
      return refreshAll();
    },
    onError: failed,
  });
  const disconnect = useMutation({
    mutationFn: (id: string) => api.connections.remove(id),
    onSuccess: () => {
      say("Disconnected. Your accounts and history are kept; nothing new will arrive.");
      return refreshAll();
    },
    onError: failed,
  });

  if (!connections.data) return null;
  const { available } = connections.data;
  const rows = connections.data.connections.filter(
    (c) => c.provider === "plaid" || c.provider === "snaptrade",
  );
  const canBank = available.includes("plaid");
  const canBrokerage = available.includes("snaptrade");
  if (rows.length === 0 && !canBank && !canBrokerage) return null;
  const busy = connect.isPending || sync.isPending || disconnect.isPending;

  const row = (connection: Connection) => {
    const status = STATUS[connection.status];
    const usable = available.includes(connection.provider);
    const kind = connection.provider === "plaid" ? "plaid" : "snaptrade";
    return (
      <li
        key={connection.id}
        className="n flex flex-wrap items-center gap-x-5 gap-y-2 border-b border-line py-3.5 last:border-b-0"
      >
        <span className="flex min-w-0 flex-[1_1_220px] flex-col">
          <span className="font-semibold">{connection.institution}</span>
          <span className="text-[13px] text-muted">
            <span className={cx("font-semibold", status.tone)}>{status.label}</span>
            {connection.lastSyncedAt && today
              ? `. Last fetched ${onDay(dayOf(connection.lastSyncedAt), today)}`
              : ""}
          </span>
        </span>
        <span className="flex flex-wrap gap-2.5">
          {connection.status === "needs_reconnect" || connection.status === "disconnected" ? (
            <Button
              variant="primary"
              disabled={busy || !usable}
              aria-label={`Sign in to ${connection.institution} again`}
              onClick={() => connect.mutate({ kind, connectionId: connection.id })}
            >
              Sign in again
            </Button>
          ) : (
            <Button
              disabled={busy || !usable}
              aria-label={`Refresh ${connection.institution} now`}
              onClick={() => sync.mutate(connection.id)}
            >
              Refresh now
            </Button>
          )}
          {connection.status === "disconnected" ? null : (
            <Button
              disabled={busy}
              aria-label={`Disconnect ${connection.institution}`}
              onClick={() => disconnect.mutate(connection.id)}
            >
              Disconnect
            </Button>
          )}
        </span>
      </li>
    );
  };

  return (
    <Card label="Connections" className="flex flex-col gap-3">
      <H2>Connections</H2>
      <p className="m-0 max-w-[62ch] text-muted">
        A connection fetches balances and transactions for you. It is read-only: Warren cannot move
        money. You sign in through Plaid (banks) or SnapTrade (brokerages), so Warren never sees or
        stores your password.
      </p>
      {rows.length > 0 ? <ul className="m-0 list-none p-0">{rows.map(row)}</ul> : null}
      {canBank || canBrokerage ? (
        <div className="flex flex-wrap gap-2.5">
          {canBank ? (
            <Button
              variant="primary"
              disabled={busy}
              onClick={() => connect.mutate({ kind: "plaid" })}
            >
              Connect a bank
            </Button>
          ) : null}
          {canBrokerage ? (
            <Button
              variant={canBank ? "quiet" : "primary"}
              disabled={busy}
              onClick={() => connect.mutate({ kind: "snaptrade" })}
            >
              Connect a brokerage
            </Button>
          ) : null}
        </div>
      ) : null}
      <p
        aria-live="polite"
        className={cx("m-0", notice.bad ? "font-semibold text-shortfall" : "text-muted")}
      >
        {notice.text}
      </p>
    </Card>
  );
}
