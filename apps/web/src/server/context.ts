import type { IsoDate } from "@warren/core";
import { createDb, DEFAULT_DATABASE_URL, loadTokenKey, type Db, type Executor } from "@warren/db";
import { nextCookies } from "better-auth/next-js";
import { PgBoss } from "pg-boss";
import { createAuth, type Auth } from "./auth/auth";
import { enqueueSync, setUpQueues, type SyncJob } from "./jobs/queues";
import { todayIn } from "./today";

/**
 * Everything a route needs from outside itself. Routes never reach for the database,
 * the session or the clock directly, so tests can supply all three.
 */
export interface ServerContext {
  readonly db: Executor;
  /** Who is asking, or null when there is no valid session. */
  session(request: Request): Promise<{ userId: string } | null>;
  /** The calendar day in Toronto. */
  today(): IsoDate;
  now(): Date;
  /** Asks the worker to sync a connection. False when one is already waiting. */
  enqueueSync(job: SyncJob, settle?: boolean): Promise<boolean>;
  /** The key provider tokens are sealed with. Throws a clear message when it is not set. */
  tokenKey(): Buffer;
}

interface Singletons {
  db?: Db;
  auth?: Auth;
  boss?: Promise<PgBoss>;
}
// Kept on globalThis so a development reload does not open a second pool.
const globals = globalThis as typeof globalThis & { __warren?: Singletons };
const singletons = (globals.__warren ??= {});

const databaseUrl = () => process.env.DATABASE_URL ?? DEFAULT_DATABASE_URL;

export function getDb(): Db {
  singletons.db ??= createDb(databaseUrl()).db;
  return singletons.db;
}

export function getAuth(): Auth {
  singletons.auth ??= createAuth({
    db: getDb(),
    secret: process.env.AUTH_SECRET ?? "",
    baseUrl: process.env.APP_URL ?? "http://localhost:3000",
    plugins: [nextCookies()],
  });
  return singletons.auth;
}

function getBoss(): Promise<PgBoss> {
  singletons.boss ??= (async () => {
    const boss = new PgBoss({ connectionString: databaseUrl(), max: 2 });
    boss.on("error", (error) => console.error(`[queue] ${error.name}`));
    await boss.start();
    await setUpQueues(boss);
    return boss;
  })();
  return singletons.boss;
}

const real: ServerContext = {
  get db() {
    return getDb();
  },
  async session(request) {
    const session = await getAuth().api.getSession({ headers: request.headers });
    return session ? { userId: session.user.id } : null;
  },
  today: () => todayIn(),
  now: () => new Date(),
  enqueueSync: async (job, settle) => enqueueSync(await getBoss(), job, settle),
  tokenKey: () => loadTokenKey(process.env.TOKEN_ENCRYPTION_KEY),
};

let override: ServerContext | null = null;

export function getContext(): ServerContext {
  return override ?? real;
}

/** For tests only: replaces the context until called again with null. */
export function setContextForTests(context: ServerContext | null): void {
  override = context;
}
