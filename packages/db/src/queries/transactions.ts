import {
  addDays,
  daysBetween,
  isIsoDate,
  type Source,
  type Transaction,
  type TransferPair,
} from "@warren/core";
import { and, asc, desc, eq, gte, ilike, inArray, lt, lte, or } from "drizzle-orm";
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
 * PostgreSQL accepts at most 65,535 bind parameters in one statement. A transaction row
 * binds 11, so 1,000 rows a statement stays far below the limit, as does a list of ids.
 */
const INSERT_CHUNK_ROWS = 1000;
const ID_CHUNK = 10_000;

function chunks<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/**
 * A provider may send one id twice in a batch (for example on two pages, when the amount
 * changed while paging). The last copy is the newest, so it wins.
 */
function collapseByProviderId(incoming: readonly IncomingTransaction[]): IncomingTransaction[] {
  const lastIndex = new Map<string, number>();
  incoming.forEach((t, i) => {
    if (t.providerId) lastIndex.set(t.providerId, i);
  });
  return incoming.filter((t, i) => !t.providerId || lastIndex.get(t.providerId) === i);
}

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
 * Rule 3 runs in two passes: every row first claims a stored row on its own date, and
 * only then do the rest take the nearest one left. Otherwise an early row could take the
 * stored row that belongs to a later row with the same amount.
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

    const ordered = collapseByProviderId(incoming).sort((a, b) => a.date.localeCompare(b.date));
    const first = (ordered[0] as IncomingTransaction).date;
    const last = (ordered.at(-1) as IncomingTransaction).date;
    const providerIds = ordered.flatMap((t) => (t.providerId ? [t.providerId] : []));

    const mine = and(eq(transactions.userId, userId), eq(transactions.accountId, accountId));
    const nearby = await tx
      .select()
      .from(transactions)
      .where(
        and(
          mine,
          gte(transactions.date, addDays(first, -CROSS_SOURCE_WINDOW_DAYS)),
          lte(transactions.date, addDays(last, CROSS_SOURCE_WINDOW_DAYS)),
        ),
      );
    // A provider id is found again however far its date has moved.
    const known = new Map(nearby.map((r) => [r.id, r]));
    for (const ids of chunks(providerIds, ID_CHUNK)) {
      const rows = await tx
        .select()
        .from(transactions)
        .where(and(mine, inArray(transactions.providerId, ids)));
      for (const row of rows) known.set(row.id, row);
    }
    const existing = [...known.values()];

    const byProviderId = new Map(
      existing.flatMap((r) => (r.providerId ? [[r.providerId, r]] : [])),
    );
    const matched = new Set<string>();
    let updated = 0;
    let skipped = 0;

    /** Unmatched stored rows seen through the other kind of source, nearest first. */
    const crossSource = (item: IncomingTransaction, window: number) =>
      existing
        .filter(
          (r) =>
            !matched.has(r.id) &&
            r.amount === item.amount &&
            r.currency === item.currency &&
            // Exactly one side has a provider id.
            (r.providerId === null) !== ((item.providerId ?? null) === null),
        )
        .map((r) => ({ row: r, distance: Math.abs(daysBetween(r.date, item.date)) }))
        .filter((c) => c.distance <= window)
        .sort((a, b) => a.distance - b.distance || a.row.date.localeCompare(b.row.date))[0]?.row;

    const sameTransaction = async (item: IncomingTransaction, row: { id: string }) => {
      matched.add(row.id);
      if (item.providerId) {
        await tx
          .update(transactions)
          .set({ providerId: item.providerId })
          .where(and(eq(transactions.userId, userId), eq(transactions.id, row.id)));
      }
      skipped += 1;
    };

    // First pass: provider ids, re-imports, and the other source on the very same date.
    const unsettled: IncomingTransaction[] = [];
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

      if (providerId === null) {
        const reimport = existing.find(
          (r) =>
            !matched.has(r.id) &&
            r.providerId === null &&
            r.date === item.date &&
            r.amount === item.amount &&
            r.currency === item.currency,
        );
        if (reimport) {
          matched.add(reimport.id);
          skipped += 1;
          continue;
        }
      }

      const sameDay = crossSource(item, 0);
      if (sameDay) {
        await sameTransaction(item, sameDay);
        continue;
      }

      unsettled.push(item);
    }

    // Second pass: the nearest row from the other source within the window, else new.
    const toInsert: IncomingTransaction[] = [];
    for (const item of unsettled) {
      const nearest = crossSource(item, CROSS_SOURCE_WINDOW_DAYS);
      if (nearest) await sameTransaction(item, nearest);
      else toInsert.push(item);
    }

    const insertedRows = [];
    for (const batch of chunks(toInsert, INSERT_CHUNK_ROWS)) {
      const rows = await tx
        .insert(transactions)
        .values(
          batch.map((t) => ({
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
      insertedRows.push(...rows);
    }

    return { inserted: insertedRows.map(toTransaction), updated, skipped };
  });
}

/**
 * Un-pairs the surviving halves of transfers whose other half has just been deleted, so
 * they can be paired again (with a re-posted transaction, say) and are not left labelled
 * as transfers. Call it after the delete, in the same transaction, with the pair ids the
 * deleted rows carried.
 */
export async function clearTransferPairs(
  db: Executor,
  userId: string,
  pairIds: readonly (string | null)[],
): Promise<void> {
  const ids = [...new Set(pairIds.filter((id): id is string => id !== null))];
  for (const batch of chunks(ids, ID_CHUNK)) {
    await db
      .update(transactions)
      .set({ transferPairId: null })
      .where(and(eq(transactions.userId, userId), inArray(transactions.transferPairId, batch)));
  }
}

/** Removes transactions the provider says no longer exist. */
export async function deleteByProviderIds(
  db: Executor,
  userId: string,
  accountId: string,
  providerIds: readonly string[],
): Promise<number> {
  if (providerIds.length === 0) return 0;
  return db.transaction(async (tx) => {
    const deleted: { transferPairId: string | null }[] = [];
    for (const batch of chunks(providerIds, ID_CHUNK)) {
      const rows = await tx
        .delete(transactions)
        .where(
          and(
            eq(transactions.userId, userId),
            eq(transactions.accountId, accountId),
            inArray(transactions.providerId, batch),
          ),
        )
        .returning({ transferPairId: transactions.transferPairId });
      deleted.push(...rows);
    }
    await clearTransferPairs(
      tx,
      userId,
      deleted.map((r) => r.transferPairId),
    );
    return deleted.length;
  });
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

/** The cursor given to `listTransactions` is not one that it issued. */
export class InvalidCursorError extends Error {
  constructor() {
    super("The transactions cursor is not valid");
    this.name = "InvalidCursorError";
  }
}

/** A cursor is the last row's date and id: `2026-11-05_<id>`. */
function parseTransactionCursor(cursor: string): { date: string; id: string } {
  const match = /^(\d{4}-\d{2}-\d{2})_(.+)$/s.exec(cursor);
  const [, date, id] = match ?? [];
  if (!date || !id || !isIsoDate(date)) throw new InvalidCursorError();
  return { date, id };
}

/**
 * Newest first, a page at a time. The cursor keeps pages stable as new rows arrive.
 * Throws `InvalidCursorError` for a cursor it did not issue.
 */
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
    const { date, id } = parseTransactionCursor(filter.cursor);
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
