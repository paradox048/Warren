import { createDb, type Db } from "@warren/db";
import { TEST_DATABASE_URL } from "@warren/db/testing";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { GET } from "@/app/api/health/route";
import { setContextForTests } from "../context";
import { apiTest, TODAY } from "../testing/api";
import { healthRoute } from "./health";
import { RATE_LIMITS, RateLimiter, setRateLimiterForTests } from "./ratelimit";

const probe = () => new Request("http://warren.test/api/health");

/** Runs `fn` with the context's database pointed at `url`, a real one that may not answer. */
async function withDatabaseAt(url: string, fn: () => Promise<void>): Promise<void> {
  const { db, close } = createDb(url, { max: 1 });
  setContextForTests(contextOf(db));
  try {
    await fn();
  } finally {
    setContextForTests(null);
    await close();
  }
}

function contextOf(db: Db) {
  return {
    db,
    session: () => Promise.resolve(null),
    today: () => TODAY,
    now: () => new Date(),
    enqueueSync: () => Promise.resolve(false),
    tokenKey: () => Buffer.alloc(32),
  };
}

const elsewhere = (port: string, host = "127.0.0.1") => {
  const url = new URL(TEST_DATABASE_URL);
  url.hostname = host;
  url.port = port;
  return url.toString();
};

describe("health check", () => {
  beforeEach(() => setRateLimiterForTests(new RateLimiter()));
  afterEach(() => setRateLimiterForTests(null));

  test(
    "says ok and that the database answers, and nothing else",
    apiTest(async () => {
      const response = await GET(probe());
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(await response.json()).toEqual({ ok: true, database: "ok" });
    }),
  );

  test("answers 503 when the database refuses, without saying why", async () => {
    await withDatabaseAt(elsewhere("1"), async () => {
      const refused = await healthRoute()(probe());
      expect(refused.status).toBe(503);
      expect(await refused.json()).toEqual({ ok: false, database: "unreachable" });
    });
  });

  test("gives up on a database that does not answer at all", async () => {
    // An address no packet comes back from, so only the timeout can end the wait.
    await withDatabaseAt(elsewhere("5432", "10.255.255.1"), async () => {
      const started = Date.now();
      const hung = await healthRoute(50)(probe());
      expect(hung.status).toBe(503);
      expect(Date.now() - started).toBeLessThan(2_000);
    });
    // Closing the pool waits up to five seconds for the connection that never opened.
  }, 15_000);

  test(
    "is limited by address",
    apiTest(async () => {
      for (let i = 0; i < RATE_LIMITS.health.limit; i++) {
        expect((await GET(probe())).status).toBe(200);
      }
      const limited = await GET(probe());
      expect(limited.status).toBe(429);
      expect(Number(limited.headers.get("retry-after"))).toBe(60);
    }),
  );
});
