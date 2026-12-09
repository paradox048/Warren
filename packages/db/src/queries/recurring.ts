import type {
  PriceChange,
  ReconcileResult,
  RecurringSeries,
  SeriesKind,
  SeriesStatus,
} from "@warren/core";
import { and, asc, eq } from "drizzle-orm";
import type { Executor } from "../client";
import { recurringPriceChanges, recurringSeries } from "../schema";
import { insertAlerts } from "./alerts";
import { toPriceChange, toSeries } from "./rows";
import { linkSeriesTransactions } from "./transactions";

export async function listSeries(db: Executor, userId: string): Promise<RecurringSeries[]> {
  const rows = await db
    .select()
    .from(recurringSeries)
    .where(eq(recurringSeries.userId, userId))
    .orderBy(asc(recurringSeries.merchant), asc(recurringSeries.id));
  return rows.map(toSeries);
}

export async function getSeries(
  db: Executor,
  userId: string,
  id: string,
): Promise<RecurringSeries | null> {
  const [row] = await db
    .select()
    .from(recurringSeries)
    .where(and(eq(recurringSeries.userId, userId), eq(recurringSeries.id, id)));
  return row ? toSeries(row) : null;
}

export async function listPriceChanges(
  db: Executor,
  userId: string,
  seriesId: string,
): Promise<PriceChange[]> {
  const rows = await db
    .select()
    .from(recurringPriceChanges)
    .where(
      and(eq(recurringPriceChanges.userId, userId), eq(recurringPriceChanges.seriesId, seriesId)),
    )
    .orderBy(asc(recurringPriceChanges.date));
  return rows.map(toPriceChange);
}

/** The fields a user may change on a series. Detection never overwrites these. */
export interface SeriesDecision {
  readonly displayName?: string | null;
  readonly kind?: Exclude<SeriesKind, "income">;
  readonly status?: Extract<SeriesStatus, "active" | "cancelled" | "dismissed">;
  readonly confirmed?: boolean;
}

export async function updateSeriesDecision(
  db: Executor,
  userId: string,
  id: string,
  decision: SeriesDecision,
): Promise<RecurringSeries | null> {
  if (Object.keys(decision).length === 0) return getSeries(db, userId, id);
  const [row] = await db
    .update(recurringSeries)
    .set({ ...decision, updatedAt: new Date() })
    .where(and(eq(recurringSeries.userId, userId), eq(recurringSeries.id, id)))
    .returning();
  return row ? toSeries(row) : null;
}

/**
 * Stores the outcome of a detection run: new series, updates to stored ones, their
 * transaction links, price changes and alerts. Returns how many alerts were new.
 */
export async function applyReconcile(
  db: Executor,
  userId: string,
  result: ReconcileResult,
): Promise<{ created: number; updated: number; alerts: number }> {
  return db.transaction(async (tx) => {
    const idByRef = new Map<string, string>();

    for (const create of result.creates) {
      const [row] = await tx
        .insert(recurringSeries)
        .values({ userId, ...create.series })
        .returning({ id: recurringSeries.id });
      const id = (row as NonNullable<typeof row>).id;
      idByRef.set(create.tempKey, id);
      await linkSeriesTransactions(tx, userId, id, create.transactionIds);
      await savePriceChanges(tx, userId, id, create.priceChanges);
    }

    for (const update of result.updates) {
      await tx
        .update(recurringSeries)
        .set({ ...update.patch, updatedAt: new Date() })
        .where(and(eq(recurringSeries.userId, userId), eq(recurringSeries.id, update.id)));
      if (update.transactionIds !== null) {
        await linkSeriesTransactions(tx, userId, update.id, update.transactionIds);
      }
      await savePriceChanges(tx, userId, update.id, update.priceChanges);
    }

    const alerts = await insertAlerts(
      tx,
      userId,
      result.alerts.map((a) => ({
        type: a.type,
        seriesId: a.seriesRef === null ? null : (idByRef.get(a.seriesRef) ?? a.seriesRef),
        dedupeKey: a.dedupeKey,
        message: a.message,
      })),
    );
    return { created: result.creates.length, updated: result.updates.length, alerts };
  });
}

async function savePriceChanges(
  db: Executor,
  userId: string,
  seriesId: string,
  changes: readonly Omit<PriceChange, "seriesId">[],
): Promise<void> {
  if (changes.length === 0) return;
  await db
    .insert(recurringPriceChanges)
    .values(changes.map((c) => ({ userId, seriesId, ...c })))
    .onConflictDoNothing({
      target: [recurringPriceChanges.seriesId, recurringPriceChanges.date],
    });
}
