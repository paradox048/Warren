/**
 * Forgets every sign-in rate-limit count, for the browser tests only. In development every
 * browser shares one address, so the specs together sign in more often than a minute allows.
 *
 *   tsx scripts/e2e-clear-limits.ts
 */
import { clearRateLimits } from "@warren/db";
import { fail, openForScript } from "./shared";

async function main(): Promise<void> {
  const { db, close } = await openForScript();
  try {
    await clearRateLimits(db);
  } finally {
    await close();
  }
}

main().catch((error: unknown) =>
  fail(`Could not clear the rate limits: ${error instanceof Error ? error.message : "error"}`),
);
