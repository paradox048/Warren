import type { Alert, AlertType } from "@warren/core";
import { and, desc, eq, isNotNull, isNull, like, ne, sql } from "drizzle-orm";
import type { Executor } from "../client";
import { alerts } from "../schema";
import { toAlert } from "./rows";

export interface NewAlert {
  readonly type: AlertType;
  readonly seriesId?: string | null;
  readonly connectionId?: string | null;
  readonly dedupeKey: string;
  readonly message: string;
}

/**
 * Stores alerts. While an alert with the same key is open, a second one is ignored, so an
 * event alerts once. When the earlier one was resolved, the condition has come back (a
 * shortfall that cleared and returned, a connection that recovered and failed again): the
 * row is opened again as a new, unread, unemailed alert. Returns how many were raised or
 * reopened.
 */
export async function insertAlerts(
  db: Executor,
  userId: string,
  items: readonly NewAlert[],
): Promise<number> {
  if (items.length === 0) return 0;
  // One statement may not touch a row twice, so a key repeated in the batch is sent once.
  const byKey = new Map<string, NewAlert>();
  for (const item of items) if (!byKey.has(item.dedupeKey)) byKey.set(item.dedupeKey, item);
  const rows = await db
    .insert(alerts)
    .values(
      [...byKey.values()].map((a) => ({
        userId,
        type: a.type,
        seriesId: a.seriesId ?? null,
        connectionId: a.connectionId ?? null,
        dedupeKey: a.dedupeKey,
        message: a.message,
      })),
    )
    .onConflictDoUpdate({
      target: [alerts.userId, alerts.dedupeKey],
      set: {
        type: sql`excluded.type`,
        seriesId: sql`excluded.series_id`,
        connectionId: sql`excluded.connection_id`,
        message: sql`excluded.message`,
        createdAt: sql`now()`,
        readAt: null,
        resolvedAt: null,
        // A new event, so it is emailed again.
        emailedAt: null,
      },
      setWhere: isNotNull(alerts.resolvedAt),
    })
    .returning({ id: alerts.id });
  return rows.length;
}

/** Open alerts, newest first. Resolved ones are history and are left out by default. */
export async function listAlerts(
  db: Executor,
  userId: string,
  options: { includeResolved?: boolean } = {},
): Promise<Alert[]> {
  const rows = await db
    .select()
    .from(alerts)
    .where(
      options.includeResolved
        ? eq(alerts.userId, userId)
        : and(eq(alerts.userId, userId), isNull(alerts.resolvedAt)),
    )
    .orderBy(desc(alerts.createdAt), desc(alerts.id));
  return rows.map(toAlert);
}

export async function markAlertRead(
  db: Executor,
  userId: string,
  id: string,
): Promise<Alert | null> {
  const [row] = await db
    .update(alerts)
    .set({ readAt: new Date() })
    .where(and(eq(alerts.userId, userId), eq(alerts.id, id)))
    .returning();
  return row ? toAlert(row) : null;
}

/**
 * Marks open alerts whose key starts with `prefix` as resolved, optionally keeping one.
 * Used when the condition behind an alert has gone away, such as a shortfall.
 */
export async function resolveAlerts(
  db: Executor,
  userId: string,
  prefix: string,
  exceptKey?: string,
): Promise<number> {
  const conditions = [
    eq(alerts.userId, userId),
    isNull(alerts.resolvedAt),
    like(alerts.dedupeKey, `${prefix.replace(/[%_\\]/g, "\\$&")}%`),
  ];
  if (exceptKey) conditions.push(ne(alerts.dedupeKey, exceptKey));
  const rows = await db
    .update(alerts)
    .set({ resolvedAt: new Date() })
    .where(and(...conditions))
    .returning({ id: alerts.id });
  return rows.length;
}
