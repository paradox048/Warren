import {
  addDays,
  daysBetween,
  type Source,
  type Transaction,
  type TransferPair,
} from "@warren/core";
import { and, asc, desc, eq, gte, ilike, inArray, lt, lte, or, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import type { Executor } from "../client";
import { accounts, transactions } from "../schema";
import { toTransaction } from "./rows";

/** A transaction as it arrives from a provider or a statement, before it has an id. */
export interface IncomingTransaction {
  readonly date: string;
  readonly amount: number;
  readonly currency: string;
  readonly description: string;
  readonly merchant: string;
  readonly category?: string | null;
  readonly source: Source;
  readonly providerId?: string | null;
}

export interface InsertResult {
  readonly inserted: Transaction[];
  /** Rows refreshed because the provider sent the same id again. */
  readonly updated: number;
  /** Rows recognised as already stored and left alone. */
  readonly skipped: number;
}

/** How far apart a synced date and a statement date may be for one real transaction. */
const CROSS_SOURCE_WINDOW_DAYS = 3;

/**
 * Stores incoming transactions without creating duplicates (spec 13.3).
 *
 * In date order, each incoming row is checked against what the account already holds:
 *  1. the same provider id is the same transaction and is refreshed in place;
 *  2. an imported row matching another imported row on date and amount is a re-import;
 *  3. a synced row and an imported row with the same amount within three days are the
 *     same transaction seen through two sources, and the provider id is recorded;
 *  4. anything else is new.
 *
 * Matching is one-to-one, so two real identical charges on one day are both kept.
 * Descriptions are never compared: a bank statement and Plaid word them differently.
 */
export async function insertNewTransactions(
  db: Executor,
  userId: string,
  accountId: string,
  incoming: readonly IncomingTransaction[],
): Promise<InsertResult> {
  if (incoming.length === 0) return { inserted: [], updated: 0, skipped: 0 };

  return db.transaction(async (tx) => {
    const [owned] = await tx
      .select({ id: accounts.id })
      .from(accounts)
      .where(and(eq(accounts.userId, userId), eq(accounts.id, accountId)));
    if (!owned) throw new Error("Account not found");

    const ordered = [...incoming].sort((a, b) => a.date.localeCompare(b.date));
    const first = (ordered[0] as IncomingTransaction).date;
    const last = (ordered.at(-1) as IncomingTransaction).date;
    const providerIds = ordered.flatMap((t) => (t.providerId ? [t.providerId] : []));

    const existing = await tx
      .select()
      .from(transactions)
      .where(
        and(
          eq(transactions.userId, userId),
          eq(transactions.accountId, accountId),
          or(
            and(
              gte(transactions.date, addDays(first, -CROSS_SOURCE_WINDOW_DAYS)),
              lte(transactions.date, addDays(last, CROSS_SOURCE_WINDOW_DAYS)),
            ),
            providerIds.length > 0 ? inArray(transactions.providerId, providerIds) : sql`false`,
          ),
        ),
      );

    const byProviderId = new Map(
      existing.flatMap((r) => (r.providerId ? [[r.providerId, r]] : [])),
    );
    const matched = new Set<string>();
    const toInsert: IncomingTransaction[] = [];
    let updated = 0;
    let skipped = 0;

    for (const item of ordered) {
      const providerId = item.providerId ?? null;

      if (providerId !== null) {
        const same = byProviderId.get(providerId);
        if (same) {
          matched.add(same.id);
          await tx
            .update(transactions)
            .set({
              date: item.date,
              amount: item.amount,
              description: item.description,
              merchant: item.merchant,
              category: item.category ?? null,
            })
            .where(and(eq(transactions.userId, userId), eq(transactions.id, same.id)));
          updated += 1;
          continue;
        }
      }

      const sameMoney = existing.filter(
        (r) => !matched.has(r.id) && r.amount === item.amount && r.currency === item.currency,
      );

      if (providerId === null) {
        const reimport = sameMoney.find((r) => r.providerId === null && r.date === item.date);
        if (reimport) {
          matched.add(reimport.id);
          skipped += 1;
          continue;
        }
      }

      // Seen through the other kind of source: exactly one side has a provider id.
      const crossSource = sameMoney
        .filter((r) => (r.providerId === null) !== (providerId === null))
        .map((r) => ({ row: r, distance: Math.abs(daysBetween(r.date, item.date)) }))
        .filter((c) => c.distance <= CROSS_SOURCE_WINDOW_DAYS)
        .sort((a, b) => a.distance - b.distance || a.row.date.localeCompare(b.row.date))[0];
      if (crossSource) {
        matched.add(crossSource.row.id);
        if (providerId !== null) {
          await tx
            .update(transactions)
            .set({ providerId })
            .where(and(eq(transactions.userId, userId), eq(transactions.id, crossSource.row.id)));
        }
        skipped += 1;
        continue;
      }

      toInsert.push(item);
    }

    const insertedRows =
      toInsert.length === 0
        ? []
        : await tx
            .insert(transactions)
            .values(
              toInsert.map((t) => ({
                userId,
                accountId,
                date: t.date,
                amount: t.amount,
                currency: t.currency,
                description: t.description,
                merchant: t.merchant,
                category: t.category ?? null,
                source: t.source,
                providerId: t.providerId ?? null,
              })),
            )
            .returning();

    return { inserted: insertedRows.map(toTransaction), updated, skipped };
  });
}

/** Removes transactions the provider says no longer exist. */
export async function deleteByProviderIds(
  db: Executor,
  userId: string,
  accountId: string,
  providerIds: readonly string[],
): Promise<number> {
  if (providerIds.length === 0) return 0;
  const rows = await db
    .delete(transactions)
    .where(
      and(
        eq(transactions.userId, userId),
        eq(transactions.accountId, accountId),
        inArray(transactions.providerId, [...providerIds]),
      ),
    )
    .returning({ id: transactions.id });
  return rows.length;
}

/** Every transaction the user has, oldest first. Input for detection. */
export async function listAllTransactions(db: Executor, userId: string): Promise<Transaction[]> {
  const rows = await db
    .select()
    .from(transactions)
    .where(eq(transactions.userId, userId))
    .orderBy(asc(transactions.date), asc(transactions.id));
  return rows.map(toTransaction);
}

export interface TransactionFilter {
  readonly accountId?: string;
  readonly seriesId?: string;
  readonly from?: string;
  readonly to?: string;
  readonly search?: string;
  readonly limit?: number;
  /** Opaque value from a previous page's `nextCursor`. */
  readonly cursor?: string;
}

export interface TransactionPage {
  readonly items: Transaction[];
  readonly nextCursor: string | null;
}

/** Newest first, a page at a time. The cursor keeps pages stable as new rows arrive. */
export async function listTransactions(
  db: Executor,
  userId: string,
  filter: TransactionFilter = {},
): Promise<TransactionPage> {
  const limit = Math.min(Math.max(filter.limit ?? 50, 1), 200);
  const conditions = [eq(transactions.userId, userId)];
  if (filter.accountId) conditions.push(eq(transactions.accountId, filter.accountId));
  if (filter.seriesId) conditions.push(eq(transactions.seriesId, filter.seriesId));
  if (filter.from) conditions.push(gte(transactions.date, filter.from));
  if (filter.to) conditions.push(lte(transactions.date, filter.to));
  if (filter.search?.trim()) {
    const pattern = `%${filter.search.trim().replace(/[%_\\]/g, "\\$&")}%`;
    const found = or(
      ilike(transactions.description, pattern),
      ilike(transactions.merchant, pattern),
    );
    if (found) conditions.push(found);
  }
  if (filter.cursor) {
    const separator = filter.cursor.indexOf("_");
    const date = filter.cursor.slice(0, separator);
    const id = filter.cursor.slice(separator + 1);
    const after = or(
      lt(transactions.date, date),
      and(eq(transactions.date, date), lt(transactions.id, id)),
    );
    if (after) conditions.push(after);
  }

  const rows = await db
    .select()
    .from(transactions)
    .where(and(...conditions))
    .orderBy(desc(transactions.date), desc(transactions.id))
    .limit(limit + 1);
  const page = rows.slice(0, limit);
  const lastRow = page.at(-1);
  return {
    items: page.map(toTransaction),
    nextCursor: rows.length > limit && lastRow ? `${lastRow.date}_${lastRow.id}` : null,
  };
}

/** Marks both halves of each transfer with a shared pair id. */
export async function setTransferPairs(
  db: Executor,
  userId: string,
  pairs: readonly TransferPair[],
): Promise<void> {
  for (const pair of pairs) {
    await db
      .update(transactions)
      .set({ transferPairId: randomUUID() })
      .where(
        and(
          eq(transactions.userId, userId),
          inArray(transactions.id, [pair.outflowId, pair.inflowId]),
        ),
      );
  }
}

/** Points exactly these transactions at the series, and no others. */
export async function linkSeriesTransactions(
  db: Executor,
  userId: string,
  seriesId: string,
  transactionIds: readonly string[],
): Promise<void> {
  await db
    .update(transactions)
    .set({ seriesId: null })
    .where(and(eq(transactions.userId, userId), eq(transactions.seriesId, seriesId)));
  if (transactionIds.length === 0) return;
  await db
    .update(transactions)
    .set({ seriesId })
    .where(and(eq(transactions.userId, userId), inArray(transactions.id, [...transactionIds])));
}
