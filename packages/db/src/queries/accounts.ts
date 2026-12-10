import {
  DEFAULT_SPENDING_TYPES,
  type Account,
  type AccountType,
  type RegisteredType,
} from "@warren/core";
import { and, asc, eq, isNotNull, isNull, sql } from "drizzle-orm";
import type { Executor } from "../client";
import { accounts, transactions } from "../schema";
import { toAccount } from "./rows";
import { clearTransferPairs } from "./transactions";

export async function listAccounts(db: Executor, userId: string): Promise<Account[]> {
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
): Promise<Account | null> {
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
  /** Only where the account is created from history known to be complete through that day. */
  readonly historyThrough?: string | null;
  readonly isSpending?: boolean;
}

export async function createAccount(
  db: Executor,
  userId: string,
  input: NewAccount,
): Promise<Account> {
  const [row] = await db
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
  return toAccount(row as NonNullable<typeof row>);
}

/**
 * What an edit may change. `historyThrough` is deliberately not here: editing a balance
 * says nothing about transactions. It moves only through `advanceHistoryThrough`.
 */
export type AccountPatch = Partial<
  Pick<Account, "name" | "type" | "registeredType" | "balance" | "balanceAsOf" | "isSpending">
>;

export async function updateAccount(
  db: Executor,
  userId: string,
  id: string,
  patch: AccountPatch,
): Promise<Account | null> {
  if (Object.keys(patch).length === 0) return getAccount(db, userId, id);
  const [row] = await db
    .update(accounts)
    .set(patch)
    .where(and(eq(accounts.userId, userId), eq(accounts.id, id)))
    .returning();
  return row ? toAccount(row) : null;
}

/**
 * Records that the account's transactions are held in full through `date`: a sync looked
 * at it that day, or a statement imported into it ran to that day. The date only ever
 * moves forward; an earlier one changes nothing. The caller keeps it from passing today.
 */
export async function advanceHistoryThrough(
  db: Executor,
  userId: string,
  id: string,
  date: string,
): Promise<void> {
  await db
    .update(accounts)
    .set({ historyThrough: sql`greatest(${accounts.historyThrough}, ${date}::date)` })
    .where(and(eq(accounts.userId, userId), eq(accounts.id, id)));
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
): Promise<Account> {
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
