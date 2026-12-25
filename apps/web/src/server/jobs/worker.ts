/**
 * The background worker (spec 13.12). Run it with `pnpm worker`, beside the web server.
 *
 * On start it brings the database schema up to date, fetches any missing exchange rates
 * and queues every connection that has not synced in the last day, because a development
 * machine is not always on. After that it syncs daily and whenever a job is queued,
 * analyses every user daily and on start, and every five minutes emails the warnings
 * raised since the last run.
 */
import { createDb, DEFAULT_DATABASE_URL, loadTokenKey } from "@warren/db";
import { runMigrations } from "@warren/db/migrate";
import { PgBoss, type JobWithMetadata } from "pg-boss";
import { assertEnv } from "../env";
import { mailerFromEnv } from "../mail/mailer";
import { sendWarnings } from "../mail/warnings";
import { todayIn } from "../today";
import {
  ANALYSE_ALL,
  analyseEveryone,
  enqueueDue,
  FETCH_RATES,
  handleSync,
  refreshRates,
  SEND_WARNINGS,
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

  // Sign-up mail is the web server's concern. Here, production without mail keys only
  // means no warning emails, so sign-up is read as off and never stops the worker.
  const mailer = mailerFromEnv({ ...process.env, ALLOW_SIGN_UP: "false" });
  if (mailer.transport === "off") {
    log("warning emails are off: RESEND_API_KEY and MAIL_FROM are not set");
  }
  const appUrl = process.env.APP_URL ?? "http://localhost:3000";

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
  await boss.work(ANALYSE_ALL, async () => {
    const run = await analyseEveryone(db, todayIn(), log);
    log(`daily analysis: ${run.analysed} user(s), failed ${run.failed}`);
  });
  await boss.work(SEND_WARNINGS, async () => {
    const run = await sendWarnings({ db, mailer, now: new Date(), appUrl, log });
    if (run.users > 0) log(`warnings: emailed ${run.emails}, failed ${run.failed}`);
  });

  // Times are UTC: late evening in Toronto for rates (published around 16:30 ET), early
  // morning for the daily sync, and half an hour after it for the daily analysis.
  await boss.schedule(FETCH_RATES, "30 22 * * *");
  await boss.schedule(SYNC_ALL, "0 10 * * *");
  await boss.schedule(ANALYSE_ALL, "30 10 * * *");
  await boss.schedule(SEND_WARNINGS, "*/5 * * * *");

  // Catch-up for a machine that was off.
  await boss.send(FETCH_RATES);
  await boss.send(SEND_WARNINGS);
  await boss.send(ANALYSE_ALL);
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
