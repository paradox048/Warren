import type { Alert, AlertType } from "@warren/core";
import { and, desc, eq, isNull, like, ne } from "drizzle-orm";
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

/** Stores alerts. An alert whose key was already used is ignored, so events alert once. */
export async function insertAlerts(
  db: Executor,
  userId: string,
  items: readonly NewAlert[],
): Promise<number> {
  if (items.length === 0) return 0;
  const rows = await db
    .insert(alerts)
    .values(
      items.map((a) => ({
        userId,
        type: a.type,
        seriesId: a.seriesId ?? null,
        connectionId: a.connectionId ?? null,
        dedupeKey: a.dedupeKey,
        message: a.message,
      })),
    )
    .onConflictDoNothing({ target: [alerts.userId, alerts.dedupeKey] })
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
