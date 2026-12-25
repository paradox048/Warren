import { eq } from "drizzle-orm";
import type { Executor } from "../client";
import { users } from "../schema";

/**
 * For the command-line scripts only (creating and resetting users). These are the
 * administrator's tools, so they do not take a signed-in user id; no route calls them.
 */
export async function findUserIdByEmail(db: Executor, email: string): Promise<string | null> {
  const [row] = await db.select({ id: users.id }).from(users).where(eq(users.email, email));
  return row?.id ?? null;
}

/** Deletes a user and, by cascade, everything stored under them. */
export async function deleteUserByEmail(db: Executor, email: string): Promise<boolean> {
  const rows = await db.delete(users).where(eq(users.email, email)).returning({ id: users.id });
  return rows.length > 0;
}

/**
 * Holds the user's row until the transaction ends, so that two analyses of one user run
 * one after the other. Two at once each find no stored series and both create them.
 * "No key update" leaves inserts that refer to the user free to go ahead.
 */
export async function lockUser(tx: Executor, userId: string): Promise<void> {
  await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for("no key update");
}
