import {
  addDays,
  DEFAULT_SPENDING_TYPES,
  type Account,
  type AccountType,
  type AccountWithHistory,
  type IsoDate,
  type RegisteredType,
} from "@warren/core";
import { and, asc, eq, isNotNull, isNull, min } from "drizzle-orm";
import type { Executor } from "../client";
import { accounts, historyRanges, transactions } from "../schema";
import { recordFunnelStep } from "./funnel";
import { toAccount } from "./rows";
import { clearTransferPairs } from "./transactions";

export async function listAccounts(db: Executor, userId: string): Promise<AccountWithHistory[]> {
  const rows = await db
    .select()
    .from(accounts)
    .where(eq(accounts.userId, userId))
    .orderBy(asc(accounts.createdAt), asc(accounts.id));
  return rows.map(toAccount);
}

export async function getAccount(
  db: Executor,
  userId: string,
  id: string,
): Promise<AccountWithHistory | null> {
  const [row] = await db
    .select()
    .from(accounts)
    .where(and(eq(accounts.userId, userId), eq(accounts.id, id)));
  return row ? toAccount(row) : null;
}

export interface NewAccount {
  readonly connectionId?: string | null;
  readonly providerAccountId?: string | null;
  readonly name: string;
  readonly type: AccountType;
  readonly registeredType?: RegisteredType;
  readonly currency: string;
  readonly balance?: number;
  readonly balanceAsOf?: string | null;
  /**
   * For tests that set the date directly. Real history is recorded with `recordHistory`,
   * which also says where the stretch begins.
   */
  readonly historyThrough?: string | null;
  readonly isSpending?: boolean;
}

/**
 * Every account is made here, typed in by hand or brought in by a connection, so this is
 * also where the user's first account is recorded in the funnel.
 */
export async function createAccount(
  db: Executor,
  userId: string,
  input: NewAccount,
): Promise<AccountWithHistory> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .insert(accounts)
      .values({
        userId,
        connectionId: input.connectionId ?? null,
        providerAccountId: input.providerAccountId ?? null,
        name: input.name,
        type: input.type,
        registeredType: input.registeredType ?? "none",
        currency: input.currency,
        balance: input.balance ?? 0,
        balanceAsOf: input.balanceAsOf ?? null,
        historyThrough: input.historyThrough ?? null,
        isSpending: input.isSpending ?? DEFAULT_SPENDING_TYPES.includes(input.type),
      })
      .returning();
    await recordFunnelStep(tx, userId, "first_account");
    return toAccount(row as NonNullable<typeof row>);
  });
}

/**
 * What an edit may change. `historyFrom` and `historyThrough` are deliberately not here:
 * editing a balance says nothing about transactions. They move only through `recordHistory`.
 */
export type AccountPatch = Partial<
  Pick<Account, "name" | "type" | "registeredType" | "balance" | "balanceAsOf" | "isSpending">
>;

export async function updateAccount(
  db: Executor,
  userId: string,
  id: string,
  patch: AccountPatch,
): Promise<AccountWithHistory | null> {
  if (Object.keys(patch).length === 0) return getAccount(db, userId, id);
  const [row] = await db
    .update(accounts)
    .set(patch)
    .where(and(eq(accounts.userId, userId), eq(accounts.id, id)))
    .returning();
  return row ? toAccount(row) : null;
}

/** A run of days, first and last included. */
export interface HistoryRange {
  readonly from: string;
  readonly through: string;
}

/**
 * Records that the account's transactions are held in full for every day of `range`: a
 * statement imported into it covered those days, or a sync fetched everything for them.
 *
 * A range proves only its own days. It is stored beside the ones already recorded, and
 * ranges that overlap or touch (one ends the day before the next begins) become one.
 * Ranges with unproven days between them stay apart, so a statement for December
 * imported after one for September does not make October and November look held. When
 * the months between are imported later, in any order, everything joins up.
 *
 * The account's `historyFrom` and `historyThrough` are then set to the newest of the
 * stretches: the one "kept" can use for the latest pay periods. `historyThrough` never
 * moves back. The caller keeps the range from passing today. A range written backwards,
 * or an account that is not this user's, changes nothing.
 */
export async function recordHistory(
  db: Executor,
  userId: string,
  id: string,
  range: HistoryRange,
): Promise<void> {
  if (range.from > range.through) return;
  await db.transaction(async (tx) => {
    const own = and(eq(accounts.userId, userId), eq(accounts.id, id));
    // Locked, so two imports into one account at once cannot each miss the other's range.
    const [account] = await tx.select({ id: accounts.id }).from(accounts).where(own).for("update");
    if (!account) return;
    const mine = and(eq(historyRanges.userId, userId), eq(historyRanges.accountId, id));
    const stored = await tx
      .select({ from: historyRanges.start, through: historyRanges.end })
      .from(historyRanges)
      .where(mine);

    const merged: { from: string; through: string }[] = [];
    for (const next of [...stored, range].sort((a, b) => a.from.localeCompare(b.from))) {
      const last = merged.at(-1);
      if (last !== undefined && next.from <= addDays(last.through, 1)) {
        if (next.through > last.through) last.through = next.through;
      } else merged.push({ from: next.from, through: next.through });
    }

    await tx.delete(historyRanges).where(mine);
    await tx
      .insert(historyRanges)
      .values(merged.map((r) => ({ userId, accountId: id, start: r.from, end: r.through })));
    // Sorted by first day and never overlapping, so the last one also ends last.
    const newest = merged.at(-1) as { from: string; through: string };
    await tx
      .update(accounts)
      .set({ historyFrom: newest.from, historyThrough: newest.through })
      .where(own);
  });
}

/** The stretches recorded for an account, oldest first. */
export async function listHistoryRanges(
  db: Executor,
  userId: string,
  accountId: string,
): Promise<HistoryRange[]> {
  return db
    .select({ from: historyRanges.start, through: historyRanges.end })
    .from(historyRanges)
    .where(and(eq(historyRanges.userId, userId), eq(historyRanges.accountId, accountId)))
    .orderBy(asc(historyRanges.start));
}

/**
 * The first day of the oldest stretch recorded for each of the user's accounts, by
 * account id. An account with no stretch recorded is not in it.
 */
export async function listHistoryStarts(
  db: Executor,
  userId: string,
): Promise<Map<string, IsoDate>> {
  const rows = await db
    .select({ accountId: historyRanges.accountId, from: min(historyRanges.start) })
    .from(historyRanges)
    .where(eq(historyRanges.userId, userId))
    .groupBy(historyRanges.accountId);
  const starts = new Map<string, IsoDate>();
  for (const row of rows) if (row.from !== null) starts.set(row.accountId, row.from);
  return starts;
}

/** Names compared without regard to case or spacing. */
const sameName = (a: string, b: string) => {
  const plain = (name: string) => name.trim().replace(/\s+/g, " ").toLowerCase();
  return plain(a) === plain(b);
};

/**
 * Creates or refreshes an account reported by a provider. The balance and name follow
 * the provider; whether it is a spending account stays as the user set it.
 *
 * An account is recognised by the provider's id for it. After a fresh sign-in the
 * provider may number the same accounts anew; `reconnect` then clears the old ids, and
 * an account here whose id was cleared is recognised by its name, type and currency
 * instead and given the new id. One stored account is claimed by one provider account,
 * oldest first. Anything that matches nothing is a new account.
 */
export async function upsertProviderAccount(
  db: Executor,
  userId: string,
  connectionId: string,
  input: Required<
    Pick<NewAccount, "providerAccountId" | "name" | "type" | "currency" | "balance">
  > &
    Pick<NewAccount, "registeredType" | "balanceAsOf">,
): Promise<AccountWithHistory> {
  const [existing] = await db
    .select()
    .from(accounts)
    .where(
      and(
        eq(accounts.userId, userId),
        eq(accounts.connectionId, connectionId),
        eq(accounts.providerAccountId, input.providerAccountId as string),
      ),
    );
  const unclaimedMatch = async () => {
    const unclaimed = await db
      .select()
      .from(accounts)
      .where(
        and(
          eq(accounts.userId, userId),
          eq(accounts.connectionId, connectionId),
          isNull(accounts.providerAccountId),
          eq(accounts.type, input.type),
          eq(accounts.currency, input.currency),
        ),
      )
      .orderBy(asc(accounts.createdAt), asc(accounts.id));
    return unclaimed.find((a) => sameName(a.name, input.name));
  };
  const known = existing ?? (await unclaimedMatch());
  if (!known) return createAccount(db, userId, { ...input, connectionId });
  const [row] = await db
    .update(accounts)
    .set({
      providerAccountId: input.providerAccountId,
      name: input.name,
      balance: input.balance,
      balanceAsOf: input.balanceAsOf ?? known.balanceAsOf,
    })
    .where(and(eq(accounts.userId, userId), eq(accounts.id, known.id)))
    .returning();
  return toAccount(row as NonNullable<typeof row>);
}

/**
 * Deletes the account and everything under it. Transfers into or out of it lose their
 * other half, so the halves left in other accounts are un-paired.
 */
export async function deleteAccount(db: Executor, userId: string, id: string): Promise<boolean> {
  return db.transaction(async (tx) => {
    const paired = await tx
      .selectDistinct({ transferPairId: transactions.transferPairId })
      .from(transactions)
      .where(
        and(
          eq(transactions.userId, userId),
          eq(transactions.accountId, id),
          isNotNull(transactions.transferPairId),
        ),
      );
    const rows = await tx
      .delete(accounts)
      .where(and(eq(accounts.userId, userId), eq(accounts.id, id)))
      .returning({ id: accounts.id });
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
 * Every user with at least one spending account, in a fixed order.
 *
 * Reads across all users, like `listSyncableConnections`: it is the background worker's
 * scan, never called for a request.
 */
export async function listUsersWithSpendingAccounts(db: Executor): Promise<string[]> {
  const rows = await db
    .selectDistinct({ userId: accounts.userId })
    .from(accounts)
    .where(eq(accounts.isSpending, true))
    .orderBy(asc(accounts.userId));
  return rows.map((r) => r.userId);
}
