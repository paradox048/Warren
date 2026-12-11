/**
 * The background worker (spec 13.12). Run it with `pnpm worker`, beside the web server.
 *
 * On start it brings the database schema up to date, fetches any missing exchange rates
 * and queues every connection that has not synced in the last day, because a development
 * machine is not always on. After that it syncs daily and whenever a job is queued.
 */
import { createDb, DEFAULT_DATABASE_URL, loadTokenKey } from "@warren/db";
import { runMigrations } from "@warren/db/migrate";
import { PgBoss, type JobWithMetadata } from "pg-boss";
import { assertEnv } from "../env";
import { todayIn } from "../today";
import {
  enqueueDue,
  FETCH_RATES,
  handleSync,
  refreshRates,
  setUpQueues,
  SYNC_ALL,
  SYNC_CONNECTION,
  type SyncJob,
} from "./queues";

const log = (message: string) => console.log(`[worker] ${new Date().toISOString()} ${message}`);

async function main(): Promise<void> {
  assertEnv(process.env, "worker");
  const url = process.env.DATABASE_URL ?? DEFAULT_DATABASE_URL;
  const tokenKey = loadTokenKey(process.env.TOKEN_ENCRYPTION_KEY);
  const { db, close } = createDb(url, { max: 5 });
  await runMigrations(db);

  const boss = new PgBoss({ connectionString: url, max: 3 });
  // Error text is not logged whole: a driver error can quote the connection string.
  boss.on("error", (error) => log(`queue error: ${error.name}`));
  await boss.start();
  await setUpQueues(boss);

  // The metadata says which attempt this is: only the last one records a failure.
  const syncOptions = { includeMetadata: true } as const;
  await boss.work(SYNC_CONNECTION, syncOptions, async (jobs: JobWithMetadata<SyncJob>[]) => {
    const job = jobs[0];
    if (!job) return;
    const outcome = await handleSync(db, job.data, tokenKey, todayIn(), {
      retryCount: job.retryCount,
      retryLimit: job.retryLimit,
    });
    log(`sync ${job.data.connectionId}: ${outcome.status}`);
  });
  await boss.work(SYNC_ALL, async () => {
    log(`daily run: queued ${await enqueueDue(boss, db, new Date())}`);
  });
  await boss.work(FETCH_RATES, async () => {
    log(`rates: saved ${await refreshRates(db, todayIn())}`);
  });

  // Times are UTC: late evening in Toronto for rates (published around 16:30 ET), early
  // morning for the daily sync.
  await boss.schedule(FETCH_RATES, "30 22 * * *");
  await boss.schedule(SYNC_ALL, "0 10 * * *");

  // Catch-up for a machine that was off.
  await boss.send(FETCH_RATES);
  log(`started: queued ${await enqueueDue(boss, db, new Date())} due connection(s)`);

  const shutdown = async (signal: string) => {
    log(`${signal}: stopping`);
    await boss.stop({ graceful: true, timeout: 30_000 });
    await close();
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
}

main().catch((error: unknown) => {
  console.error(
    `[worker] could not start: ${error instanceof Error ? error.name + ": " + error.message : "unknown error"}`,
  );
  process.exit(1);
});
