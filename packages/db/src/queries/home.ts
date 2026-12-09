import { and, asc, eq, isNull } from "drizzle-orm";
import type { Executor } from "../client";
import { setAsides, userState } from "../schema";

export interface SetAside {
  readonly id: string;
  readonly amount: number;
  readonly currency: string;
  readonly createdAt: string;
}

const toSetAside = (r: typeof setAsides.$inferSelect): SetAside => ({
  id: r.id,
  amount: r.amount,
  currency: r.currency,
  createdAt: r.createdAt.toISOString(),
});

/** Set-asides that still count, oldest first. */
export async function listOpenSetAsides(db: Executor, userId: string): Promise<SetAside[]> {
  const rows = await db
    .select()
    .from(setAsides)
    .where(and(eq(setAsides.userId, userId), isNull(setAsides.releasedAt)))
    .orderBy(asc(setAsides.createdAt), asc(setAsides.id));
  return rows.map(toSetAside);
}

export async function createSetAside(
  db: Executor,
  userId: string,
  input: { amount: number; currency: string },
): Promise<SetAside> {
  if (!Number.isInteger(input.amount) || input.amount <= 0) {
    throw new RangeError("A set-aside must be a positive whole number of cents");
  }
  const [row] = await db
    .insert(setAsides)
    .values({ userId, amount: input.amount, currency: input.currency })
    .returning();
  return toSetAside(row as NonNullable<typeof row>);
}

/** Undo: the amount counts as spare again. Returns false if there was nothing to release. */
export async function releaseSetAside(db: Executor, userId: string, id: string): Promise<boolean> {
  const rows = await db
    .update(setAsides)
    .set({ releasedAt: new Date() })
    .where(and(eq(setAsides.userId, userId), eq(setAsides.id, id), isNull(setAsides.releasedAt)))
    .returning({ id: setAsides.id });
  return rows.length > 0;
}

/** When the user last opened Home, or null if they never have. */
export async function getLastHomeVisit(db: Executor, userId: string): Promise<Date | null> {
  const [row] = await db.select().from(userState).where(eq(userState.userId, userId));
  return row?.lastHomeVisitAt ?? null;
}

export async function recordHomeVisit(db: Executor, userId: string, at: Date): Promise<void> {
  await db
    .insert(userState)
    .values({ userId, lastHomeVisitAt: at })
    .onConflictDoUpdate({ target: userState.userId, set: { lastHomeVisitAt: at } });
}
