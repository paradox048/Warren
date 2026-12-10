import type { Connection, Source } from "@warren/core";
import { and, asc, eq, isNotNull, ne, sql } from "drizzle-orm";
import type { Executor } from "../client";
import { accounts, connections, transactions } from "../schema";
import { toConnection } from "./rows";
import { clearTransferPairs } from "./transactions";

/** After this many failures in a row the user is offered a statement import (spec 13.9). */
export const FAILURES_BEFORE_ALERT = 3;

export async function listConnections(db: Executor, userId: string): Promise<Connection[]> {
  const rows = await db
    .select()
    .from(connections)
    .where(eq(connections.userId, userId))
    .orderBy(asc(connections.createdAt), asc(connections.id));
  return rows.map(toConnection);
}

/** The full row, including the encrypted token and cursor. For the sync engine only. */
export async function getConnectionForSync(db: Executor, userId: string, id: string) {
  const [row] = await db
    .select()
    .from(connections)
    .where(and(eq(connections.userId, userId), eq(connections.id, id)));
  return row ?? null;
}

export type ConnectionRow = NonNullable<Awaited<ReturnType<typeof getConnectionForSync>>>;

export async function createConnection(
  db: Executor,
  userId: string,
  input: {
    provider: Source;
    institution: string;
    providerItemId?: string | null;
    accessTokenEnc?: string | null;
  },
): Promise<ConnectionRow> {
  const [row] = await db
    .insert(connections)
    .values({
      userId,
      provider: input.provider,
      institution: input.institution,
      providerItemId: input.providerItemId ?? null,
      accessTokenEnc: input.accessTokenEnc ?? null,
    })
    .returning();
  return row as ConnectionRow;
}

/** Replaces the stored token after the user signs in to the institution again. */
export async function reconnect(
  db: Executor,
  userId: string,
  id: string,
  accessTokenEnc: string,
  /**
   * Set when the institution handed back a new connection of its own (the old one was
   * forgotten on disconnect). The sync then starts from the beginning; rows Warren
   * already has are recognised and skipped.
   */
  providerItemId?: string | null,
): Promise<boolean> {
  const rows = await db
    .update(connections)
    .set({
      accessTokenEnc,
      ...(providerItemId ? { providerItemId, cursor: null } : {}),
      status: "healthy",
      consecutiveFailures: 0,
      lastErrorCode: null,
      lastErrorReason: null,
    })
    .where(and(eq(connections.userId, userId), eq(connections.id, id)))
    .returning({ id: connections.id });
  return rows.length > 0;
}

/**
 * A sync reads the connection, waits on the provider, then writes. The user may have
 * disconnected in between, and the result of that sync must not bring the connection back.
 */
const stillConnected = (userId: string, id: string) =>
  and(
    eq(connections.userId, userId),
    eq(connections.id, id),
    ne(connections.status, "disconnected"),
  );

/**
 * Records a finished sync. Returns false, changing nothing, when the connection is gone
 * or was disconnected while the sync ran; the caller should then discard what it fetched.
 */
export async function recordSyncSuccess(
  db: Executor,
  userId: string,
  id: string,
  cursor: string | null,
): Promise<boolean> {
  const rows = await db
    .update(connections)
    .set({
      cursor,
      status: "healthy",
      consecutiveFailures: 0,
      lastSyncedAt: new Date(),
      lastErrorCode: null,
      lastErrorReason: null,
    })
    .where(stillConnected(userId, id))
    .returning({ id: connections.id });
  return rows.length > 0;
}

/**
 * Records a failed sync. A login problem needs the user (`needs_reconnect`); anything
 * else is treated as temporary (`degraded`). Returns the number of failures in a row,
 * or 0, changing nothing, when the connection is gone or was disconnected meanwhile:
 * there is then nothing to tell the user about.
 */
export async function recordSyncFailure(
  db: Executor,
  userId: string,
  id: string,
  failure: { kind: "auth" | "temporary"; code: string; reason: string },
): Promise<number> {
  const [row] = await db
    .update(connections)
    .set({
      status: failure.kind === "auth" ? "needs_reconnect" : "degraded",
      consecutiveFailures: sql`${connections.consecutiveFailures} + 1`,
      lastErrorCode: failure.code,
      lastErrorReason: failure.reason,
    })
    .where(stillConnected(userId, id))
    .returning({ failures: connections.consecutiveFailures });
  return row?.failures ?? 0;
}

/** Forgets the token but keeps accounts and history, so statements can still be imported. */
export async function disconnectConnection(
  db: Executor,
  userId: string,
  id: string,
): Promise<boolean> {
  const rows = await db
    .update(connections)
    .set({ status: "disconnected", accessTokenEnc: null, cursor: null })
    .where(and(eq(connections.userId, userId), eq(connections.id, id)))
    .returning({ id: connections.id });
  return rows.length > 0;
}

/**
 * Deletes the connection with its accounts and everything under them. Transfers between
 * those accounts and the ones that remain lose a half, so the remaining halves are
 * un-paired.
 */
export async function purgeConnection(db: Executor, userId: string, id: string): Promise<boolean> {
  return db.transaction(async (tx) => {
    const paired = await tx
      .selectDistinct({ transferPairId: transactions.transferPairId })
      .from(transactions)
      .innerJoin(accounts, eq(accounts.id, transactions.accountId))
      .where(
        and(
          eq(transactions.userId, userId),
          eq(accounts.userId, userId),
          eq(accounts.connectionId, id),
          isNotNull(transactions.transferPairId),
        ),
      );
    const rows = await tx
      .delete(connections)
      .where(and(eq(connections.userId, userId), eq(connections.id, id)))
      .returning({ id: connections.id });
    if (rows.length === 0) return false;
    await clearTransferPairs(
      tx,
      userId,
      paired.map((p) => p.transferPairId),
    );
    return true;
  });
}

/**
 * Finds the connection a provider webhook refers to. This is the one query that does
 * not take a user id: a webhook carries no session, only the provider's own item id.
 * Callers must have verified the webhook's signature first.
 */
export async function findConnectionByProviderItem(
  db: Executor,
  provider: Source,
  providerItemId: string,
): Promise<{ id: string; userId: string } | null> {
  const [row] = await db
    .select({ id: connections.id, userId: connections.userId })
    .from(connections)
    .where(and(eq(connections.provider, provider), eq(connections.providerItemId, providerItemId)));
  return row ?? null;
}

/** Connections that still hold a token, across all users. For the background worker. */
export async function listSyncableConnections(
  db: Executor,
): Promise<{ id: string; userId: string; lastSyncedAt: Date | null }[]> {
  return db
    .select({
      id: connections.id,
      userId: connections.userId,
      lastSyncedAt: connections.lastSyncedAt,
    })
    .from(connections)
    .where(
      and(ne(connections.status, "disconnected"), sql`${connections.accessTokenEnc} is not null`),
    );
}
