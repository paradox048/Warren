/**
 * Database test support. Tests run against a real PostgreSQL (the Docker one), because a
 * mocked database hides real query errors. Each test runs inside a transaction that is
 * rolled back, so tests never see each other's data.
 */
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { createDb, type Executor, type Tx } from "../client";
import { users } from "../schema";

export const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? "postgres://warren:warren_dev@127.0.0.1:5433/warren_test";

let shared: ReturnType<typeof createDb> | undefined;

export function testDb() {
  shared ??= createDb(TEST_DATABASE_URL, { max: 4 });
  return shared.db;
}

export async function closeTestDb(): Promise<void> {
  await shared?.close();
  shared = undefined;
}

class Rollback extends Error {}

/** Runs `fn` in a transaction and always rolls it back. */
export async function withRollback(fn: (tx: Tx) => Promise<void>): Promise<void> {
  try {
    await testDb().transaction(async (tx) => {
      await fn(tx);
      throw new Rollback();
    });
  } catch (error) {
    if (!(error instanceof Rollback)) throw error;
  }
}

export async function createTestUser(
  db: Executor,
  label = "user",
  options: { emailVerified?: boolean } = {},
): Promise<string> {
  const id = randomUUID();
  await db.insert(users).values({
    id,
    name: label,
    email: `${label}-${id}@example.test`,
    emailVerified: options.emailVerified ?? false,
  });
  return id;
}

/**
 * Deletes a user and everything stored under them. Only for a test that has to commit,
 * such as one about two transactions at once, which no rollback can cover.
 */
export async function deleteTestUser(db: Executor, id: string): Promise<void> {
  await db.delete(users).where(eq(users.id, id));
}
