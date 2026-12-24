import { and, asc, desc, eq, isNotNull } from "drizzle-orm";
import type { Executor } from "../client";
import { listFunnelSteps } from "./funnel";
import { getEmailWarnings } from "./warnings";
import {
  accounts,
  connections,
  holdings,
  providerUsers,
  rateLimits,
  recurringSeries,
  securityEvents,
  setAsides,
  transactions,
  users,
} from "../schema";

// --- Security events -----------------------------------------------------------------

export const SECURITY_EVENT_TYPES = [
  "sign_in",
  "sign_in_failed",
  "password_changed",
  "password_reset",
  "two_factor_enabled",
  "two_factor_disabled",
  "session_revoked",
  "other_sessions_revoked",
  "account_deleted",
] as const;
export type SecurityEventType = (typeof SECURITY_EVENT_TYPES)[number];

export const isSecurityEventType = (value: string): value is SecurityEventType =>
  SECURITY_EVENT_TYPES.some((type) => type === value);

export interface SecurityEventInput {
  readonly type: SecurityEventType;
  readonly ip: string | null;
  readonly userAgent: string | null;
  readonly at?: Date;
}

export interface SecurityEvent {
  readonly id: string;
  readonly type: SecurityEventType;
  readonly at: Date;
  readonly ip: string | null;
  readonly userAgent: string | null;
}

/**
 * Records one event. `userId` is null only for "account_deleted", which is written after
 * the user is gone and so cannot point at them.
 */
export async function recordSecurityEvent(
  db: Executor,
  userId: string | null,
  event: SecurityEventInput,
): Promise<void> {
  await db.insert(securityEvents).values({
    userId,
    type: event.type,
    ip: event.ip,
    userAgent: event.userAgent,
    ...(event.at ? { at: event.at } : {}),
  });
}

/**
 * The newest first. A row whose type this code does not know (written by a newer
 * version, say) is left out rather than shown under a wrong name.
 */
export async function listSecurityEvents(
  db: Executor,
  userId: string,
  limit = 20,
): Promise<SecurityEvent[]> {
  const rows = await db
    .select({
      id: securityEvents.id,
      type: securityEvents.type,
      at: securityEvents.at,
      ip: securityEvents.ip,
      userAgent: securityEvents.userAgent,
    })
    .from(securityEvents)
    .where(eq(securityEvents.userId, userId))
    .orderBy(desc(securityEvents.at), desc(securityEvents.id))
    .limit(limit);
  return rows.flatMap(({ type, ...row }) => (isSecurityEventType(type) ? [{ ...row, type }] : []));
}

// --- Export --------------------------------------------------------------------------

/**
 * Everything the user has told Warren or that Warren fetched for them, as stored, and
 * when they first reached each step of getting started. Leaves out what only Warren
 * needs: encrypted provider tokens, sync cursors and sign-in data.
 */
export async function exportUserData(db: Executor, userId: string) {
  const [user] = await db
    .select({ name: users.name, email: users.email, createdAt: users.createdAt })
    .from(users)
    .where(eq(users.id, userId));
  const accountRows = await db
    .select({
      id: accounts.id,
      name: accounts.name,
      type: accounts.type,
      registeredType: accounts.registeredType,
      currency: accounts.currency,
      balance: accounts.balance,
      balanceAsOf: accounts.balanceAsOf,
      historyFrom: accounts.historyFrom,
      historyThrough: accounts.historyThrough,
      isSpending: accounts.isSpending,
      connectionId: accounts.connectionId,
      createdAt: accounts.createdAt,
    })
    .from(accounts)
    .where(eq(accounts.userId, userId))
    .orderBy(asc(accounts.createdAt), asc(accounts.id));
  const transactionRows = await db
    .select({
      id: transactions.id,
      accountId: transactions.accountId,
      date: transactions.date,
      amount: transactions.amount,
      currency: transactions.currency,
      description: transactions.description,
      merchant: transactions.merchant,
      category: transactions.category,
      source: transactions.source,
      seriesId: transactions.seriesId,
      transferPairId: transactions.transferPairId,
    })
    .from(transactions)
    .where(eq(transactions.userId, userId))
    .orderBy(asc(transactions.date), asc(transactions.id));
  const seriesRows = await db
    .select({
      id: recurringSeries.id,
      accountId: recurringSeries.accountId,
      merchant: recurringSeries.merchant,
      displayName: recurringSeries.displayName,
      kind: recurringSeries.kind,
      direction: recurringSeries.direction,
      interval: recurringSeries.interval,
      amount: recurringSeries.amount,
      currency: recurringSeries.currency,
      amountKind: recurringSeries.amountKind,
      status: recurringSeries.status,
      confirmed: recurringSeries.confirmed,
      lastDate: recurringSeries.lastDate,
      nextDate: recurringSeries.nextDate,
      occurrences: recurringSeries.occurrences,
    })
    .from(recurringSeries)
    .where(eq(recurringSeries.userId, userId))
    .orderBy(asc(recurringSeries.merchant), asc(recurringSeries.id));
  const holdingRows = await db
    .select({
      id: holdings.id,
      accountId: holdings.accountId,
      symbol: holdings.symbol,
      name: holdings.name,
      quantity: holdings.quantity,
      value: holdings.value,
      currency: holdings.currency,
      asOf: holdings.asOf,
    })
    .from(holdings)
    .where(eq(holdings.userId, userId))
    .orderBy(asc(holdings.accountId), asc(holdings.symbol));
  const setAsideRows = await db
    .select({
      id: setAsides.id,
      amount: setAsides.amount,
      currency: setAsides.currency,
      createdAt: setAsides.createdAt,
      releasedAt: setAsides.releasedAt,
    })
    .from(setAsides)
    .where(eq(setAsides.userId, userId))
    .orderBy(asc(setAsides.createdAt), asc(setAsides.id));
  return {
    user: user ?? null,
    preferences: { emailWarnings: await getEmailWarnings(db, userId) },
    accounts: accountRows,
    transactions: transactionRows,
    recurringSeries: seriesRows,
    holdings: holdingRows,
    setAsides: setAsideRows,
    funnelSteps: await listFunnelSteps(db, userId),
  };
}

// --- Deleting an account -------------------------------------------------------------

/** Connections that may still have access at the institution: their token is still held. */
export async function listLiveConnections(db: Executor, userId: string) {
  return db
    .select()
    .from(connections)
    .where(and(eq(connections.userId, userId), isNotNull(connections.accessTokenEnc)))
    .orderBy(asc(connections.createdAt), asc(connections.id));
}

/** The provider identities registered for the user, such as their SnapTrade user. */
export async function listProviderUsers(db: Executor, userId: string) {
  return db
    .select({ provider: providerUsers.provider })
    .from(providerUsers)
    .where(eq(providerUsers.userId, userId));
}

/** Deletes the user and, by cascade, everything stored under them. */
export async function deleteUserById(db: Executor, userId: string): Promise<boolean> {
  const rows = await db.delete(users).where(eq(users.id, userId)).returning({ id: users.id });
  return rows.length > 0;
}

// --- Administration (scripts only) ---------------------------------------------------

/**
 * Forgets every rate-limit counter. For the browser-test setup only, so one run's
 * sign-ins do not count against the next run. Not tied to a user, so no user id.
 */
export async function clearRateLimits(db: Executor): Promise<void> {
  await db.delete(rateLimits);
}
