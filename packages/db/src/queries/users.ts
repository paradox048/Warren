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
