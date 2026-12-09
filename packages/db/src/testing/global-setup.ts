import postgres from "postgres";
import { createDb } from "../client";
import { runMigrations } from "../migrate";
import { TEST_DATABASE_URL } from "./harness";

/** Creates the test database if it is missing and brings its schema up to date. */
export default async function setup(): Promise<void> {
  const url = new URL(TEST_DATABASE_URL);
  const name = url.pathname.slice(1);
  if (!/^[a-z_][a-z0-9_]*$/.test(name)) throw new Error(`Unexpected test database name: ${name}`);

  const admin = new URL(TEST_DATABASE_URL);
  admin.pathname = "/postgres";
  const sql = postgres(admin.toString(), { max: 1, onnotice: () => undefined });
  try {
    const existing = await sql`select 1 from pg_database where datname = ${name}`;
    if (existing.length === 0) await sql.unsafe(`create database ${name}`);
  } catch (error) {
    throw new Error(
      `Could not reach PostgreSQL for tests at ${url.host}. Start it with "pnpm db:up". (${String(error)})`,
      { cause: error },
    );
  } finally {
    await sql.end({ timeout: 5 });
  }

  const { db, close } = createDb(TEST_DATABASE_URL, { max: 1 });
  try {
    await runMigrations(db);
  } finally {
    await close();
  }
}
