import type { BalanceSnapshot, FxRate, Holding } from "@warren/core";
import { and, asc, eq, gte } from "drizzle-orm";
import type { Executor } from "../client";
import { balanceSnapshots, fxRates, holdings } from "../schema";
import { toHolding, toSnapshot } from "./rows";

// --- Balance snapshots ---------------------------------------------------------------

/** One snapshot per account per day; a second write on the same day replaces the first. */
export async function saveSnapshot(
  db: Executor,
  userId: string,
  snapshot: BalanceSnapshot,
): Promise<void> {
  await db
    .insert(balanceSnapshots)
    .values({ userId, ...snapshot })
    .onConflictDoUpdate({
      target: [balanceSnapshots.accountId, balanceSnapshots.date],
      set: { balance: snapshot.balance, currency: snapshot.currency },
    });
}

export async function listSnapshots(
  db: Executor,
  userId: string,
  from?: string,
): Promise<BalanceSnapshot[]> {
  const rows = await db
    .select()
    .from(balanceSnapshots)
    .where(
      from
        ? and(eq(balanceSnapshots.userId, userId), gte(balanceSnapshots.date, from))
        : eq(balanceSnapshots.userId, userId),
    )
    .orderBy(asc(balanceSnapshots.date));
  return rows.map(toSnapshot);
}

// --- Holdings ------------------------------------------------------------------------

/** Replaces an account's holdings with the latest list from the brokerage. */
export async function replaceHoldings(
  db: Executor,
  userId: string,
  accountId: string,
  items: readonly Omit<Holding, "id" | "accountId">[],
): Promise<void> {
  await db.transaction(async (tx) => {
    await tx
      .delete(holdings)
      .where(and(eq(holdings.userId, userId), eq(holdings.accountId, accountId)));
    if (items.length > 0) {
      await tx.insert(holdings).values(items.map((h) => ({ userId, accountId, ...h })));
    }
  });
}

export async function listHoldings(db: Executor, userId: string): Promise<Holding[]> {
  const rows = await db
    .select()
    .from(holdings)
    .where(eq(holdings.userId, userId))
    .orderBy(asc(holdings.accountId), asc(holdings.symbol));
  return rows.map(toHolding);
}

// --- Exchange rates (shared by all users, so no user id) -----------------------------

export async function saveRates(db: Executor, rates: readonly FxRate[]): Promise<void> {
  if (rates.length === 0) return;
  for (const rate of rates) {
    await db
      .insert(fxRates)
      .values(rate)
      .onConflictDoUpdate({
        target: [fxRates.date, fxRates.from, fxRates.to],
        set: { rate: rate.rate },
      });
  }
}

export async function listRates(db: Executor): Promise<FxRate[]> {
  return db.select().from(fxRates).orderBy(asc(fxRates.date));
}
