import { createDb, DEFAULT_DATABASE_URL } from "@warren/db";
import { runMigrations } from "@warren/db/migrate";
import { createAuth } from "../src/server/auth/auth";

/**
 * Opens the database, brings its schema up to date and builds an auth that may create
 * users. Users it creates arrive with their address confirmed, so they can sign in at once.
 */
export async function openForScript() {
  const secret = process.env.AUTH_SECRET ?? "";
  if (secret.length < 32) {
    throw new Error(
      "AUTH_SECRET is not set. Copy .env.example to .env and fill it in with: openssl rand -base64 32",
    );
  }
  const { db, close } = createDb(process.env.DATABASE_URL ?? DEFAULT_DATABASE_URL, { max: 2 });
  await runMigrations(db);
  const auth = createAuth({
    db,
    secret,
    baseUrl: process.env.APP_URL ?? "http://localhost:3000",
    purpose: { kind: "script" },
  });
  return { db, auth, close };
}

export function fail(message: string): never {
  console.error(message);
  process.exit(1);
}
