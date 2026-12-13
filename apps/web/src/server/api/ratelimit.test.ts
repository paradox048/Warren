import { apiErrorSchema } from "@warren/core";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import * as importRoute from "@/app/api/v1/accounts/[id]/import/route";
import * as accountsRoute from "@/app/api/v1/accounts/route";
import * as setAsidesRoute from "@/app/api/v1/set-asides/route";
import * as todayRoute from "@/app/api/v1/today/route";
import { webhookRoute } from "./webhook";
import {
  MemoryRateLimitStore,
  RATE_LIMITS,
  RateLimiter,
  setRateLimiterForTests,
  tierForRequest,
} from "./ratelimit";
import { apiTest } from "../testing/api";

const MINUTE = 60_000;

/** A limiter on a clock the test moves by hand. */
function fakeClock(start = 1_000_000) {
  const clock = { now: start };
  const limiter = new RateLimiter(new MemoryRateLimitStore(), () => clock.now);
  return { clock, limiter };
}

describe("the limiter", () => {
  const rule = { name: "test", limit: 3, windowMs: MINUTE };

  test("allows up to the limit in a window, then refuses", async () => {
    const { limiter } = fakeClock();
    const seen = [];
    for (let i = 0; i < 5; i++) seen.push((await limiter.check(rule, "u1")).kind);
    expect(seen).toEqual(["allowed", "allowed", "allowed", "limited", "limited"]);
  });

  test("counts again from zero once the window has ended", async () => {
    const { clock, limiter } = fakeClock();
    for (let i = 0; i < 4; i++) await limiter.check(rule, "u1");
    expect((await limiter.check(rule, "u1")).kind).toBe("limited");
    clock.now += MINUTE - 1;
    expect((await limiter.check(rule, "u1")).kind).toBe("limited");
    clock.now += 1;
    // A whole new allowance: three more, then refused again.
    const fresh = [];
    for (let i = 0; i < 4; i++) fresh.push((await limiter.check(rule, "u1")).kind);
    expect(fresh).toEqual(["allowed", "allowed", "allowed", "limited"]);
  });

  test("keeps a separate count for each caller and each rule", async () => {
    const { limiter } = fakeClock();
    for (let i = 0; i < 3; i++) await limiter.check(rule, "u1");
    expect((await limiter.check(rule, "u1")).kind).toBe("limited");
    expect((await limiter.check(rule, "u2")).kind).toBe("allowed");
    expect((await limiter.check({ ...rule, name: "other" }, "u1")).kind).toBe("allowed");
  });

  test("says how many whole seconds are left, never zero", async () => {
    const { clock, limiter } = fakeClock();
    for (let i = 0; i < 3; i++) await limiter.check(rule, "u1");
    // 20.5 s into a 60 s window: 39.5 s left, rounded up.
    clock.now += 20_500;
    expect(await limiter.check(rule, "u1")).toEqual({ kind: "limited", retryAfterSeconds: 40 });
    // 0.1 s left still says 1, never 0.
    clock.now += 39_400;
    expect(await limiter.check(rule, "u1")).toEqual({ kind: "limited", retryAfterSeconds: 1 });
  });

  test("holds a bounded number of callers, dropping the oldest", async () => {
    const store = new MemoryRateLimitStore(3);
    for (const key of ["a", "b", "c", "d"]) await store.increment(key, MINUTE, 0);
    expect(store.size).toBe(3);
    // "a" was dropped, so it starts again at one.
    expect((await store.increment("a", MINUTE, 1)).count).toBe(1);
    expect((await store.increment("d", MINUTE, 1)).count).toBe(2);
  });

  test("puts uploads and connection starts in the tight tier", () => {
    expect(tierForRequest("GET", "/api/v1/accounts")).toBe("read");
    expect(tierForRequest("HEAD", "/api/v1/accounts")).toBe("read");
    expect(tierForRequest("POST", "/api/v1/accounts")).toBe("write");
    expect(tierForRequest("DELETE", "/api/v1/accounts/x")).toBe("write");
    expect(tierForRequest("POST", "/api/v1/accounts/x/import")).toBe("sensitive");
    expect(tierForRequest("POST", "/api/v1/connections/begin")).toBe("sensitive");
    expect(tierForRequest("POST", "/api/v1/connections/complete")).toBe("sensitive");
    expect(tierForRequest("GET", "/api/v1/me/preferences")).toBe("read");
    expect(tierForRequest("PUT", "/api/v1/me/preferences")).toBe("write");
  });

  test("puts the data export in the tight tier whatever the method", () => {
    for (const method of ["GET", "HEAD", "POST"]) {
      expect(tierForRequest(method, "/api/v1/me/export")).toBe("sensitive");
      expect(tierForRequest(method, "/api/v1/me/export/")).toBe("sensitive");
    }
    expect(tierForRequest("GET", "/api/v1/me")).toBe("read");
  });
});

describe("routes are limited", () => {
  let clock: { now: number };
  beforeEach(() => {
    const fake = fakeClock();
    clock = fake.clock;
    setRateLimiterForTests(fake.limiter);
  });
  afterEach(() => {
    setRateLimiterForTests(null);
    vi.unstubAllEnvs();
  });

  const get = (path: string, headers: Record<string, string> = {}) =>
    new Request(`http://warren.test/api/v1${path}`, {
      headers: { host: "warren.test", ...headers },
    });
  const noParams = { params: Promise.resolve({}) };

  test(
    "a signed-in user past the read limit gets 429, the usual error body and Retry-After",
    apiTest(async (t) => {
      const { limit } = RATE_LIMITS.read;
      for (let i = 0; i < limit; i++) {
        const ok = await todayRoute.GET(get("/today"), noParams);
        expect(ok.status).toBe(200);
      }
      clock.now += 15_000;
      const refused = await todayRoute.GET(get("/today"), noParams);
      expect(refused.status).toBe(429);
      expect(refused.headers.get("retry-after")).toBe("45");
      expect(refused.headers.get("cache-control")).toBe("no-store");
      expect(refused.headers.get("x-request-id")).toMatch(/^[0-9a-f-]{36}$/);
      expect(apiErrorSchema.parse(await refused.json()).error.code).toBe("rate_limited");

      // Another user has their own allowance.
      t.signInAs(t.mallory);
      expect((await todayRoute.GET(get("/today"), noParams)).status).toBe(200);

      // And the first user's comes back when the window ends.
      t.signInAs(t.alice);
      clock.now += 45_000;
      expect((await todayRoute.GET(get("/today"), noParams)).status).toBe(200);
    }),
  );

  test(
    "reads and writes are counted separately, and uploads more tightly",
    apiTest(async (t) => {
      for (let i = 0; i < RATE_LIMITS.write.limit; i++) {
        await t.call(setAsidesRoute.POST, "POST", "/set-asides", { json: {} });
      }
      const refused = await t.call(setAsidesRoute.POST, "POST", "/set-asides", { json: {} });
      expect(refused).toMatchObject({ status: 429, body: { error: { code: "rate_limited" } } });
      expect((await t.call(accountsRoute.GET, "GET", "/accounts")).status).toBe(200);

      for (let i = 0; i < RATE_LIMITS.sensitive.limit; i++) {
        await t.call(importRoute.POST, "POST", "/accounts/x/import", {
          form: new FormData(),
          params: { id: "x" },
        });
      }
      const upload = await t.call(importRoute.POST, "POST", "/accounts/x/import", {
        form: new FormData(),
        params: { id: "x" },
      });
      expect(upload.status).toBe(429);
    }),
  );

  test(
    "a request from another site is refused without using up the user's allowance",
    apiTest(async (t) => {
      for (let i = 0; i < RATE_LIMITS.write.limit + 5; i++) {
        const response = await t.call(setAsidesRoute.POST, "POST", "/set-asides", {
          json: { amount: 100 },
          headers: { origin: "https://evil.example" },
        });
        expect(response.status).toBe(403);
      }
      const own = await t.call(setAsidesRoute.POST, "POST", "/set-asides", {
        json: { amount: 100 },
      });
      expect(own.status).toBe(201);
    }),
  );

  test(
    "callers with no session are counted by address, and X-Forwarded-For only counts with TRUST_PROXY=true",
    apiTest(async (t) => {
      t.signInAs(null);
      const { limit } = RATE_LIMITS.anonymous;
      const from = (address: string) => get("/today", { "x-forwarded-for": address });

      // Without TRUST_PROXY the header is ignored: changing it does not buy a new allowance.
      for (let i = 0; i < limit; i++) {
        expect((await todayRoute.GET(from(`10.0.0.${i % 250}`), noParams)).status).toBe(401);
      }
      const shared = await todayRoute.GET(from("10.9.9.9"), noParams);
      expect(shared.status).toBe(429);
      expect(apiErrorSchema.parse(await shared.json()).error.code).toBe("rate_limited");

      // Behind a trusted proxy each address has its own allowance, taken from the last
      // entry (the one the proxy wrote), not the first (which the client can invent).
      vi.stubEnv("TRUST_PROXY", "true");
      for (let i = 0; i < limit; i++) {
        const response = await todayRoute.GET(from(`1.2.3.${i % 250}, 203.0.113.7`), noParams);
        expect(response.status).toBe(401);
      }
      expect((await todayRoute.GET(from("9.9.9.9, 203.0.113.7"), noParams)).status).toBe(429);
      expect((await todayRoute.GET(from("203.0.113.8"), noParams)).status).toBe(401);
    }),
  );

  test("webhooks are counted by address before their signature is checked", async () => {
    const route = webhookRoute(null);
    const send = () =>
      route(new Request("http://warren.test/api/v1/webhooks/x", { method: "POST", body: "{}" }));
    for (let i = 0; i < RATE_LIMITS.webhook.limit; i++) expect((await send()).status).toBe(401);
    const refused = await send();
    expect(refused.status).toBe(429);
    expect(Number(refused.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(apiErrorSchema.parse(await refused.json()).error.code).toBe("rate_limited");
  });
});
