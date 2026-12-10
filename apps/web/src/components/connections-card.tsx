"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { Account, Connection, IsoDate } from "@warren/core";
import { useState } from "react";
import { api, errorMessage, keys } from "@/lib/api";
import { connectBank, connectBrokerage } from "@/lib/connect";
import {
  connectionAnchor,
  isBroken,
  isFetching,
  lastGotData,
  statusLine,
  waysForward,
  whatHappened,
  type StatusLine,
} from "@/lib/connection-health";
import { Button, Card, cx, H2 } from "./ui";

const TONE: Readonly<Record<StatusLine["tone"], string>> = {
  good: "text-income",
  attention: "text-attention",
  bad: "text-shortfall",
  quiet: "text-muted",
};

const linkLike =
  "inline-flex min-h-11 items-center rounded-control border border-edge bg-surface px-4 font-semibold text-ink no-underline hover:border-ink hover:text-ink";

/**
 * Direct connections to a bank or brokerage: their health, a refresh, signing in again
 * and disconnecting. A connection that is not bringing in data says what happened and
 * when Warren last got data, and always offers a statement import beside any sign-in.
 * That includes a connection that still reads as healthy but that this server has no
 * keys to fetch from: it is never called up to date.
 * Shown only when this installation has provider keys or the user already has a connection.
 */
export function ConnectionsCard({
  today,
  accounts,
  onImport,
}: {
  today: IsoDate | undefined;
  accounts: readonly Account[];
  /** Opens the statement import of one account and takes the user to it. */
  onImport: (accountId: string) => void;
}) {
  const queryClient = useQueryClient();
  const connections = useQuery({ queryKey: keys.connections, queryFn: api.connections.list });
  const [notice, setNotice] = useState<{ text: string; bad: boolean }>({ text: "", bad: false });
  const refreshAll = () => queryClient.invalidateQueries();
  const say = (text: string, bad = false) => setNotice({ text, bad });
  const sentence = (error: unknown) =>
    error instanceof Error && !("status" in error) ? error.message : errorMessage(error);
  const failed = (error: unknown) => say(sentence(error), true);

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
    // A sign-in that will not start is never the end of the road.
    onError: (error, { connectionId }) =>
      say(
        `${sentence(error)} ${
          connectionId
            ? "You can import a statement instead."
            : "You can add the account by hand and import a statement instead."
        }`,
        true,
      ),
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
      say(
        "Disconnected. Your accounts and history are kept; nothing new will arrive. You can still import statements.",
      );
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
    const status = statusLine(connection, available, today);
    const ways = waysForward(connection, available);
    const fetching = isFetching(connection, available);
    const happened = whatHappened(connection, available);
    const kind = connection.provider === "plaid" ? "plaid" : "snaptrade";
    const under = accounts.filter((a) => a.connectionId === connection.id);
    const [first] = under;
    // A statement carries cash transactions. It cannot tell Warren what is held.
    const investments =
      connection.provider === "snaptrade" || under.some((a) => a.type === "investment");
    return (
      <li
        key={connection.id}
        id={connectionAnchor(connection.id)}
        tabIndex={-1}
        className="n flex scroll-mt-4 flex-col gap-3 border-b border-line py-4 last:border-b-0"
      >
        <div className="flex min-w-0 flex-col gap-1">
          <span className="font-semibold">{connection.institution}</span>
          <span className={cx("text-[13px] font-semibold", TONE[status.tone])}>{status.label}</span>
          {happened ? <span className="max-w-[62ch]">{happened}</span> : null}
          {today && (!fetching || connection.lastSyncedAt) ? (
            <span className="text-[13px] text-muted">
              {lastGotData(connection.lastSyncedAt, today)}
            </span>
          ) : null}
          {ways.importOnly && connection.status === "disconnected" ? (
            <span className="max-w-[62ch] text-[13px] text-muted">
              Signing in again from here is not set up on this server.
            </span>
          ) : null}
          {ways.importStatement && under.length > 0 ? (
            <span className="max-w-[62ch] text-[13px] text-muted">
              {investments
                ? "A statement adds cash transactions only. It does not update holdings: they stay as they were when Warren last got data. Type the account's value when you import to keep that figure current."
                : `Import a statement to bring ${
                    under.length === 1 ? "this account" : "these accounts"
                  } up to date.`}
            </span>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          {ways.signIn ? (
            <Button
              variant="primary"
              disabled={busy}
              aria-label={`Sign in to ${connection.institution} again`}
              onClick={() => connect.mutate({ kind, connectionId: connection.id })}
            >
              Sign in again
            </Button>
          ) : null}
          {ways.refresh ? (
            <Button
              disabled={busy}
              aria-label={`Refresh ${connection.institution} now`}
              onClick={() => sync.mutate(connection.id)}
            >
              Refresh now
            </Button>
          ) : null}
          {ways.importStatement && under.length === 1 && first ? (
            <Button
              variant={ways.signIn ? "quiet" : "primary"}
              aria-label={`Import a statement into ${first.name} instead`}
              onClick={() => onImport(first.id)}
            >
              Import a statement instead
            </Button>
          ) : null}
          {ways.importStatement && under.length > 1 ? (
            <span
              role="group"
              aria-label={`Import a statement instead, for ${connection.institution}`}
              className="flex flex-wrap items-center gap-2.5"
            >
              <span className="font-semibold">
                {ways.signIn || ways.refresh ? "or import" : "Import"} a statement instead, into
              </span>
              {under.map((account) => (
                <Button
                  key={account.id}
                  aria-label={`Import a statement into ${account.name}`}
                  onClick={() => onImport(account.id)}
                >
                  {account.name}
                </Button>
              ))}
            </span>
          ) : null}
          {ways.importStatement && under.length === 0 ? (
            <a href="#add-account" className={linkLike}>
              Add an account and import a statement instead
            </a>
          ) : null}
          {connection.status === "disconnected" ? null : (
            <Button
              disabled={busy}
              aria-label={`Disconnect ${connection.institution}`}
              onClick={() => disconnect.mutate(connection.id)}
            >
              Disconnect
            </Button>
          )}
        </div>
      </li>
    );
  };

  return (
    <Card id="connections" label="Connections" className="flex scroll-mt-4 flex-col gap-3">
      <H2>Connections</H2>
      <p className="m-0 max-w-[62ch] text-muted">
        A connection fetches balances and transactions for you. It is read-only: Warren cannot move
        money. You sign in through Plaid (banks) or SnapTrade (brokerages), so Warren never sees or
        stores your password. If a connection stops working, you can always import a statement
        instead.
      </p>
      {rows.length > 0 ? <ul className="m-0 list-none p-0">{rows.map(row)}</ul> : null}
      {canBank || canBrokerage ? (
        <div className="flex flex-wrap gap-2.5">
          {canBank ? (
            <Button
              variant={rows.some((c) => isBroken(c.status)) ? "quiet" : "primary"}
              disabled={busy}
              onClick={() => connect.mutate({ kind: "plaid" })}
            >
              Connect a bank
            </Button>
          ) : null}
          {canBrokerage ? (
            <Button
              variant={canBank || rows.some((c) => isBroken(c.status)) ? "quiet" : "primary"}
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
