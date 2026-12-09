import { migrate } from "drizzle-orm/postgres-js/migrator";
import { fileURLToPath } from "node:url";
import type { Db } from "./client";

const MIGRATIONS_FOLDER = fileURLToPath(new URL("../drizzle", import.meta.url));

/**
 * Applies any migrations that have not been applied yet. Safe to run on every start.
 *
 * Kept out of the package's main entry on purpose: it reads the migration files from
 * disk, which the worker and the scripts can do and the bundled web server cannot.
 */
export async function runMigrations(db: Db): Promise<void> {
  await migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });
}
