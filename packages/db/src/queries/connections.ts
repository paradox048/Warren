import type { Connection, Source } from "@warren/core";
import { and, asc, eq, inArray, isNotNull, isNull, ne, sql } from "drizzle-orm";
import type { Executor } from "../client";
import { accounts, alerts, connections, transactions } from "../schema";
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

/**
 * Thrown when the provider's own id for a connection is already stored on another
 * connection. Each (provider, provider item id) belongs to exactly one connection.
 */
export class ProviderItemTakenError extends Error {
  constructor() {
    super("That provider connection is already stored");
    this.name = "ProviderItemTakenError";
  }
}

/** PostgreSQL's unique_violation, wherever the driver or query builder nested it. */
function isUniqueViolation(error: unknown): boolean {
  for (let e = error, depth = 0; e instanceof Error && depth < 5; e = e.cause, depth += 1) {
    if ((e as { code?: unknown }).code === "23505") return true;
  }
  return false;
}

/** The user's own connection holding this provider item id, if they have one. */
export async function getConnectionByProviderItem(
  db: Executor,
  userId: string,
  provider: Source,
  providerItemId: string,
): Promise<ConnectionRow | null> {
  const [row] = await db
    .select()
    .from(connections)
    .where(
      and(
        eq(connections.userId, userId),
        eq(connections.provider, provider),
        eq(connections.providerItemId, providerItemId),
      ),
    );
  return row ?? null;
}

/**
 * Stores a new connection. Throws `ProviderItemTakenError`, storing nothing, when the
 * provider item id is already on a connection (this user's or anyone else's).
 */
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
    // Only the provider item index can conflict. Nothing is thrown by the database, so
    // a surrounding transaction stays usable.
    .onConflictDoNothing()
    .returning();
  if (!row) throw new ProviderItemTakenError();
  return row;
}

/**
 * Replaces the stored token after the user signs in to the institution again.
 *
 * `providerItemId` is set when the institution handed back a connection of its own. If
 * it differs from the stored one (the old one was forgotten on disconnect), the ids the
 * old one gave to accounts and transactions mean nothing any more: the new one numbers
 * everything afresh. They are cleared here, so the next sync, which starts from the
 * beginning, matches accounts by name, type and currency (`upsertProviderAccount`) and
 * transactions by amount and date (`insertNewTransactions`) instead of adding everything
 * a second time.
 *
 * Returns false when the connection is not this user's. Throws `ProviderItemTakenError`,
 * changing nothing, when the new provider item id is already on another connection.
 */
export async function reconnect(
  db: Executor,
  userId: string,
  id: string,
  accessTokenEnc: string,
  providerItemId?: string | null,
): Promise<boolean> {
  const own = and(eq(connections.userId, userId), eq(connections.id, id));
  try {
    // Its own transaction (a savepoint inside another), so a refused update is undone
    // together with the clearing and leaves the caller's transaction usable.
    return await db.transaction(async (tx) => {
      const [current] = await tx
        .select({ providerItemId: connections.providerItemId })
        .from(connections)
        .where(own)
        .for("update");
      if (!current) return false;
      const replaced = Boolean(providerItemId) && providerItemId !== current.providerItemId;
      await tx
        .update(connections)
        .set({
          accessTokenEnc,
          ...(replaced ? { providerItemId, cursor: null } : {}),
          status: "healthy",
          consecutiveFailures: 0,
          lastErrorCode: null,
          lastErrorReason: null,
        })
        .where(own);
      if (replaced) {
        const mine = tx
          .select({ id: accounts.id })
          .from(accounts)
          .where(and(eq(accounts.userId, userId), eq(accounts.connectionId, id)));
        await tx
          .update(transactions)
          .set({ providerId: null })
          .where(
            and(
              eq(transactions.userId, userId),
              inArray(transactions.accountId, mine),
              isNotNull(transactions.providerId),
            ),
          );
        await tx
          .update(accounts)
          .set({ providerAccountId: null })
          .where(and(eq(accounts.userId, userId), eq(accounts.connectionId, id)));
      }
      return true;
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw new ProviderItemTakenError();
    throw error;
  }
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

/** The alerts that ask the user to do something about a connection. */
const CONNECTION_TROUBLE = ["needs_reconnect", "connection_failing"];

/**
 * Forgets the token but keeps accounts and history, so statements can still be imported.
 *
 * Open alerts asking the user to sign in again, or saying the connection keeps failing,
 * are resolved in the same step: the user has dealt with it by disconnecting, no sync
 * will ever run to clear them, and Home must not go on asking for a fix.
 */
export async function disconnectConnection(
  db: Executor,
  userId: string,
  id: string,
): Promise<boolean> {
  return db.transaction(async (tx) => {
    const rows = await tx
      .update(connections)
      .set({ status: "disconnected", accessTokenEnc: null, cursor: null })
      .where(and(eq(connections.userId, userId), eq(connections.id, id)))
      .returning({ id: connections.id });
    if (rows.length === 0) return false;
    await tx
      .update(alerts)
      .set({ resolvedAt: new Date() })
      .where(
        and(
          eq(alerts.userId, userId),
          eq(alerts.connectionId, id),
          inArray(alerts.type, CONNECTION_TROUBLE),
          isNull(alerts.resolvedAt),
        ),
      );
    return true;
  });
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
