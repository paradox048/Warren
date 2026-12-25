import { apiErrorSchema } from "@warren/core";
import {
  createConnection,
  createDb,
  getConnectionForSync,
  insertNewTransactions,
  listAccounts,
  listAllTransactions,
  listFunnelSteps,
  listSeries,
  recordSyncFailure,
  saveRates,
} from "@warren/db";
import { TEST_DATABASE_URL } from "@warren/db/testing";
import { MAX_STATEMENT_BYTES } from "@warren/providers";
import { readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import * as accountRoute from "@/app/api/v1/accounts/[id]/route";
import * as importRoute from "@/app/api/v1/accounts/[id]/import/route";
import * as accountsRoute from "@/app/api/v1/accounts/route";
import * as alertRoute from "@/app/api/v1/alerts/[id]/route";
import * as alertsRoute from "@/app/api/v1/alerts/route";
import * as cashFlowRoute from "@/app/api/v1/cash-flow/route";
import * as whatIfRoute from "@/app/api/v1/cash-flow/what-if/route";
import * as connectionRoute from "@/app/api/v1/connections/[id]/route";
import * as syncRoute from "@/app/api/v1/connections/[id]/sync/route";
import * as beginRoute from "@/app/api/v1/connections/begin/route";
import * as completeRoute from "@/app/api/v1/connections/complete/route";
import * as connectionsRoute from "@/app/api/v1/connections/route";
import * as digestRoute from "@/app/api/v1/digest/route";
import * as seenRoute from "@/app/api/v1/digest/seen/route";
import * as holdingsRoute from "@/app/api/v1/holdings/route";
import * as keptRoute from "@/app/api/v1/kept/route";
import * as netWorthRoute from "@/app/api/v1/net-worth/route";
import * as seriesRoute from "@/app/api/v1/recurring/[id]/route";
import * as recurringRoute from "@/app/api/v1/recurring/route";
import * as setAsideRoute from "@/app/api/v1/set-asides/[id]/route";
import * as setAsidesRoute from "@/app/api/v1/set-asides/route";
import * as transactionsRoute from "@/app/api/v1/transactions/route";
import * as plaidWebhook from "@/app/api/v1/webhooks/plaid/route";
import * as snaptradeWebhook from "@/app/api/v1/webhooks/snaptrade/route";
import { setContextForTests } from "../context";
import { apiTest, TODAY } from "../testing/api";
import { RateLimiter, setRateLimiterForTests, type RateLimitStore } from "./ratelimit";

// Each test starts with fresh counts, so the many calls in this file never trip a limit.
beforeEach(() => setRateLimiterForTests(new RateLimiter()));
afterEach(() => setRateLimiterForTests(null));

const demo = { demo: true };

describe("every route", () => {
  const root = join(import.meta.dirname, "../../app/api/v1");
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (name === "route.ts") files.push(path);
    }
  };
  walk(root);
  const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;
  /** Routes that have no session by design. Each must prove the caller another way. */
  const NO_SESSION = new Set(["webhooks/plaid", "webhooks/snaptrade"]);

  test("the walk finds the routes", () => {
    expect(files.length).toBeGreaterThanOrEqual(24);
  });

  test(
    "refuses a caller with no session, before reading anything",
    apiTest(async (t) => {
      t.signInAs(null);
      let checked = 0;
      for (const file of files) {
        const name = relative(root, file).split(sep).slice(0, -1).join("/");
        const routeModule = (await import(
          /* @vite-ignore */ `@/app/api/v1/${name}/route`
        )) as Record<string, unknown>;
        for (const method of METHODS) {
          const handler = routeModule[method];
          if (typeof handler !== "function") continue;
          const request = new Request(`http://warren.test/api/v1/${name}`, {
            method,
            headers: { host: "warren.test" },
            // Deliberately not valid JSON: a route that parsed first would answer 400.
            ...(method === "GET" ? {} : { body: "{not json" }),
          });
          const response = (await (handler as (r: Request, c: unknown) => Promise<Response>)(
            request,
            {
              params: Promise.resolve({ id: "x" }),
            },
          )) as Response;
          const body = apiErrorSchema.parse(await response.json());
          expect([name, method, response.status, body.error.code]).toEqual([
            name,
            method,
            401,
            "unauthenticated",
          ]);
          if (!NO_SESSION.has(name)) {
            expect(
              (handler as { requiresSession?: boolean }).requiresSession,
              `${method} ${name}`,
            ).toBe(true);
          }
          checked++;
        }
      }
      expect(checked).toBeGreaterThanOrEqual(26);
    }),
  );

  test(
    "limits every route: a caller over the limit gets 429 before anything is read",
    apiTest(async (t) => {
      // A store that says every caller is already far over every limit.
      const exhausted: RateLimitStore = {
        increment: (_key, windowMs, now) =>
          Promise.resolve({ count: Number.MAX_SAFE_INTEGER, resetAt: now + windowMs }),
      };
      setRateLimiterForTests(new RateLimiter(exhausted));
      let checked = 0;
      for (const signedIn of [true, false]) {
        t.signInAs(signedIn ? t.alice : null);
        for (const file of files) {
          const name = relative(root, file).split(sep).slice(0, -1).join("/");
          const routeModule = (await import(
            /* @vite-ignore */ `@/app/api/v1/${name}/route`
          )) as Record<string, unknown>;
          for (const method of METHODS) {
            const handler = routeModule[method];
            if (typeof handler !== "function") continue;
            const request = new Request(`http://warren.test/api/v1/${name}`, {
              method,
              headers: { host: "warren.test" },
              ...(method === "GET" ? {} : { body: "{not json" }),
            });
            const response = await (handler as (r: Request, c: unknown) => Promise<Response>)(
              request,
              { params: Promise.resolve({ id: "x" }) },
            );
            const body = apiErrorSchema.parse(await response.json());
            expect([name, method, signedIn, response.status, body.error.code]).toEqual([
              name,
              method,
              signedIn,
              429,
              "rate_limited",
            ]);
            expect(Number(response.headers.get("retry-after")), `${method} ${name}`).toBe(60);
            checked++;
          }
        }
      }
      expect(checked).toBeGreaterThanOrEqual(52);
    }),
  );

  test(
    "refuses a change sent from another site",
    apiTest(async (t) => {
      const response = await t.call(setAsidesRoute.POST, "POST", "/set-asides", {
        json: { amount: 100 },
        headers: { origin: "https://evil.example" },
      });
      expect(response).toMatchObject({ status: 403, body: { error: { code: "forbidden" } } });
      const same = await t.call(setAsidesRoute.POST, "POST", "/set-asides", {
        json: { amount: 100 },
        headers: { origin: "http://warren.test" },
      });
      expect(same.status).toBe(201);

      // No Origin, but the browser says the request came from another site.
      const unmarked = await t.call(setAsidesRoute.POST, "POST", "/set-asides", {
        json: { amount: 100 },
        headers: { "sec-fetch-site": "cross-site" },
      });
      expect(unmarked).toMatchObject({ status: 403, body: { error: { code: "forbidden" } } });
      const own = await t.call(setAsidesRoute.POST, "POST", "/set-asides", {
        json: { amount: 100 },
        headers: { "sec-fetch-site": "same-origin" },
      });
      expect(own.status).toBe(201);

      // Reading is never refused for its origin: a GET changes nothing.
      const read = await t.call(setAsidesRoute.GET, "GET", "/set-asides", {
        headers: { "sec-fetch-site": "cross-site" },
      });
      expect(read.status).toBe(200);
    }),
  );

  test("never sends an error's own text, and marks every answer no-store with a request id", async () => {
    // A real database error that quotes a value: the name of a database that is not there.
    const url = new URL(TEST_DATABASE_URL);
    url.pathname = "/secret_clinic";
    const { db, close } = createDb(url.toString(), { max: 1 });
    setContextForTests({
      db,
      session: () => Promise.resolve({ userId: "user-under-test" }),
      today: () => TODAY,
      now: () => new Date(),
      enqueueSync: () => Promise.resolve(true),
      tokenKey: () => Buffer.alloc(32, 7),
    });
    const logged: string[] = [];
    const spy = vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      logged.push(args.map(String).join(" "));
    });
    try {
      const response = await setAsidesRoute.GET(
        new Request("http://warren.test/api/v1/set-asides", { headers: { host: "warren.test" } }),
        { params: Promise.resolve({}) },
      );
      expect(response.status).toBe(500);
      expect(response.headers.get("cache-control")).toBe("no-store");
      const requestId = response.headers.get("x-request-id") ?? "";
      expect(requestId).toMatch(/^[0-9a-f-]{36}$/);
      const text = await response.text();
      expect(text).not.toContain("secret_clinic");
      expect(apiErrorSchema.parse(JSON.parse(text)).error.code).toBe("internal");
      // The log line names the request, not the user, the query or the error's text.
      expect(logged.join("\n")).toContain(requestId);
      expect(logged.join("\n")).not.toContain("secret_clinic");
      expect(logged.join("\n")).not.toContain("user-under-test");
    } finally {
      spy.mockRestore();
      setContextForTests(null);
      await close();
    }
  });
});

describe("request bodies are limited before they are held in memory", () => {
  /** A body that counts how much of it was asked for, and never ends on its own. */
  const endless = (chunkBytes: number) => {
    const seen = { chunks: 0 };
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        seen.chunks++;
        controller.enqueue(new Uint8Array(chunkBytes).fill(97));
      },
    });
    return { seen, stream };
  };
  const send = (path: string, headers: Record<string, string>, body: ReadableStream<Uint8Array>) =>
    new Request(`http://warren.test/api/v1${path}`, {
      method: "POST",
      headers: { host: "warren.test", ...headers },
      body,
      duplex: "half",
    } as RequestInit);
  const context = { params: Promise.resolve({ id: "00000000-0000-0000-0000-000000000000" }) };
  const multipart = { "content-type": "multipart/form-data; boundary=x" };

  test(
    "an upload that declares itself too large is refused without being read",
    apiTest(async () => {
      const { seen, stream } = endless(1024);
      const response = await importRoute.POST(
        send(
          "/accounts/x/import",
          { ...multipart, "content-length": String(MAX_STATEMENT_BYTES + 1024 * 1024) },
          stream,
        ),
        context,
      );
      expect(response.status).toBe(413);
      expect(await response.json()).toEqual({
        error: { code: "unreadable_file", message: "The file is larger than 5 MB." },
      });
      // At most the one chunk a stream prepares ahead of any reader.
      expect(seen.chunks).toBeLessThanOrEqual(1);
    }),
  );

  test(
    "an upload with no declared length stops being read at the limit",
    apiTest(async () => {
      const megabyte = 1024 * 1024;
      const { seen, stream } = endless(megabyte);
      const response = await importRoute.POST(
        send("/accounts/x/import", multipart, stream),
        context,
      );
      expect(response.status).toBe(413);
      expect(seen.chunks * megabyte).toBeLessThanOrEqual(MAX_STATEMENT_BYTES + 3 * megabyte);
    }),
  );

  test(
    "a JSON body far larger than any real one is refused",
    apiTest(async (t) => {
      const response = await t.call(accountsRoute.POST, "POST", "/accounts", {
        json: { name: "x".repeat(200_000), type: "asset", currency: "CAD", balance: 0 },
      });
      expect(response).toMatchObject({ status: 413, body: { error: { code: "invalid_request" } } });
      expect(await listAccounts(t.db, t.alice)).toEqual([]);

      const { seen, stream } = endless(64 * 1024);
      const unbounded = await accountsRoute.POST(
        send("/accounts", { "content-type": "application/json" }, stream),
        context,
      );
      expect(unbounded.status).toBe(413);
      expect(seen.chunks).toBeLessThanOrEqual(4);
    }),
  );

  test("a webhook, which anyone can call, reads only a small body", async () => {
    for (const route of [plaidWebhook, snaptradeWebhook]) {
      const declared = endless(1024);
      const first = await route.POST(
        send("/webhooks/x", { "content-length": String(50 * 1024 * 1024) }, declared.stream),
      );
      expect(first.status).toBe(413);
      expect(apiErrorSchema.parse(await first.json()).error.code).toBe("invalid_request");
      expect(declared.seen.chunks).toBeLessThanOrEqual(1);

      const megabyte = 1024 * 1024;
      const undeclared = endless(megabyte);
      const second = await route.POST(send("/webhooks/x", {}, undeclared.stream));
      expect(second.status).toBe(413);
      expect(undeclared.seen.chunks).toBeLessThanOrEqual(3);

      // A small one is read and, with no verifier yet, refused as unverified.
      const small = await route.POST(
        new Request("http://warren.test/api/v1/webhooks/x", { method: "POST", body: "{}" }),
      );
      expect(small.status).toBe(401);
    }
  });
});

describe("accounts", () => {
  test(
    "an account in a currency Warren has no rate for is refused",
    apiTest(async (t) => {
      const create = (currency: string) =>
        t.call(accountsRoute.POST, "POST", "/accounts", {
          json: { name: "Travel", type: "chequing", currency, balance: 10000 },
        });
      for (const currency of ["EUR", "USD"]) {
        const refused = await create(currency);
        expect(refused).toMatchObject({
          status: 400,
          body: { error: { code: "invalid_request" } },
        });
        expect(refused.body.error.message).toContain(`cannot convert ${currency}`);
        expect(refused.body.error.fields).toHaveProperty("currency");
      }
      expect(await listAccounts(t.db, t.alice)).toEqual([]);

      // Home works: nothing was stored that it cannot convert.
      expect((await t.call(cashFlowRoute.GET, "GET", "/cash-flow")).status).toBe(200);

      expect((await create("CAD")).status).toBe(201);
      await saveRates(t.db, [{ date: "2026-12-08", from: "USD", to: "CAD", rate: 1.4 }]);
      expect((await create("USD")).status).toBe(201);
      expect((await create("EUR")).status).toBe(400);
      expect((await t.call(netWorthRoute.GET, "GET", "/net-worth")).status).toBe(200);
    }),
  );

  test(
    "create, list and update a manual account",
    apiTest(async (t) => {
      const created = await t.call(accountsRoute.POST, "POST", "/accounts", {
        json: { name: "  Car  ", type: "asset", currency: "CAD", balance: 1450000 },
      });
      expect(created.status).toBe(201);
      expect(created.body.account).toMatchObject({
        name: "Car",
        type: "asset",
        balance: 1450000,
        balanceAsOf: TODAY,
        isSpending: false,
      });

      const id = created.body.account.id as string;
      const updated = await t.call(accountRoute.PATCH, "PATCH", `/accounts/${id}`, {
        params: { id },
        json: { balance: 1400000, name: "Hatchback" },
      });
      expect(updated.body.account).toMatchObject({ name: "Hatchback", balance: 1400000 });

      const list = await t.call(accountsRoute.GET, "GET", "/accounts");
      expect(list.body.accounts).toHaveLength(1);
    }),
  );

  test(
    "validation",
    apiTest(async (t) => {
      const bad = await t.call(accountsRoute.POST, "POST", "/accounts", {
        json: { name: "", type: "yacht", currency: "cad", balance: 1.5 },
      });
      expect(bad.status).toBe(400);
      expect(Object.keys(bad.body.error.fields).sort()).toEqual([
        "balance",
        "currency",
        "name",
        "type",
      ]);
      const notJson = await accountsRoute.POST(
        new Request("http://warren.test/api/v1/accounts", {
          method: "POST",
          body: "{",
          headers: { host: "warren.test" },
        }),
        { params: Promise.resolve({}) },
      );
      expect(notJson.status).toBe(400);
      const empty = await t.call(accountRoute.PATCH, "PATCH", "/accounts/x", {
        params: { id: "x" },
        json: {},
      });
      expect(empty.status).toBe(400);
    }),
  );

  test(
    "only a chequing, savings or credit card account can be day-to-day",
    apiTest(async (t) => {
      const create = (type: string, extra: object = {}) =>
        t.call(accountsRoute.POST, "POST", "/accounts", {
          json: { name: "New", type, currency: "CAD", balance: 500000, ...extra },
        });
      const tfsa = await create("investment", { registeredType: "tfsa", isSpending: true });
      expect(tfsa).toMatchObject({ status: 400, body: { error: { code: "invalid_request" } } });
      expect(tfsa.body.error.fields).toHaveProperty("isSpending");
      expect(await listAccounts(t.db, t.alice)).toEqual([]);
      expect((await create("savings", { isSpending: true })).body.account.isSpending).toBe(true);

      const loan = await create("loan", { balance: -1200000 });
      const id = loan.body.account.id as string;
      const refused = await t.call(accountRoute.PATCH, "PATCH", `/accounts/${id}`, {
        params: { id },
        json: { isSpending: true },
      });
      expect(refused).toMatchObject({ status: 409, body: { error: { code: "conflict" } } });
      expect((await listAccounts(t.db, t.alice)).find((a) => a.id === id)?.isSpending).toBe(false);
      // Home counts only the savings account's $5,000.00, not the loan.
      const home = await t.call(cashFlowRoute.GET, "GET", "/cash-flow");
      expect(home.body.projection.spendableNow).toBe(500000);
    }),
  );

  test(
    "another user cannot see or change an account",
    apiTest(async (t) => {
      const created = await t.call(accountsRoute.POST, "POST", "/accounts", {
        json: { name: "Car", type: "asset", currency: "CAD", balance: 1 },
      });
      const id = created.body.account.id as string;
      t.signInAs(t.mallory);
      expect((await t.call(accountsRoute.GET, "GET", "/accounts")).body.accounts).toEqual([]);
      expect(
        (
          await t.call(accountRoute.PATCH, "PATCH", `/accounts/${id}`, {
            params: { id },
            json: { name: "Mine" },
          })
        ).status,
      ).toBe(404);
      expect((await listAccounts(t.db, t.alice))[0]?.name).toBe("Car");
    }),
  );

  test(
    "a balance kept by a healthy connection cannot be edited by hand",
    apiTest(async (t) => {
      const connection = await createConnection(t.db, t.alice, {
        provider: "plaid",
        institution: "Fake Bank",
      });
      const { createAccount } = await import("@warren/db");
      const account = await createAccount(t.db, t.alice, {
        connectionId: connection.id,
        name: "Chequing",
        type: "chequing",
        currency: "CAD",
        balance: 5,
      });
      const id = account.id;
      expect(
        (
          await t.call(accountRoute.PATCH, "PATCH", `/accounts/${id}`, {
            params: { id },
            json: { balance: 9 },
          })
        ).status,
      ).toBe(409);
      expect(
        (
          await t.call(accountRoute.PATCH, "PATCH", `/accounts/${id}`, {
            params: { id },
            json: { isSpending: false },
          })
        ).status,
      ).toBe(200);
      await recordSyncFailure(t.db, t.alice, connection.id, {
        kind: "auth",
        code: "LOGIN",
        reason: "Sign in again.",
      });
      expect(
        (
          await t.call(accountRoute.PATCH, "PATCH", `/accounts/${id}`, {
            params: { id },
            json: { balance: 9 },
          })
        ).status,
      ).toBe(200);
    }),
  );
});

describe("statement import", () => {
  const upload = (text: string, extra: Record<string, string> = {}) => {
    const form = new FormData();
    form.set("file", new Blob([text]), "statement.csv");
    for (const [key, value] of Object.entries(extra)) form.set(key, value);
    return form;
  };

  test(
    "a file is imported, and importing it again adds nothing",
    apiTest(async (t) => {
      const created = await t.call(accountsRoute.POST, "POST", "/accounts", {
        json: { name: "Chequing", type: "chequing", currency: "CAD", balance: 0 },
      });
      const id = created.body.account.id as string;
      const text = "2026-11-01,COFFEE,4.25,\n2026-11-02,BOOKS,30.00,\n";
      const first = await t.call(importRoute.POST, "POST", `/accounts/${id}/import`, {
        params: { id },
        form: upload(text, { balance: "250000", balanceAsOf: TODAY }),
      });
      expect(first).toEqual({ status: 200, body: { format: "cibc-csv", added: 2, skipped: 0 } });
      const again = await t.call(importRoute.POST, "POST", `/accounts/${id}/import`, {
        params: { id },
        form: upload(text),
      });
      expect(again.body).toEqual({ format: "cibc-csv", added: 0, skipped: 2 });
      expect((await listAccounts(t.db, t.alice))[0]).toMatchObject({ balance: 250000 });
    }),
  );

  test(
    "an unreadable file writes nothing and says which line failed",
    apiTest(async (t) => {
      const created = await t.call(accountsRoute.POST, "POST", "/accounts", {
        json: { name: "Chequing", type: "chequing", currency: "CAD", balance: 0 },
      });
      const id = created.body.account.id as string;
      const bad = await t.call(importRoute.POST, "POST", `/accounts/${id}/import`, {
        params: { id },
        form: upload("2026-11-01,COFFEE,4.25,\nnonsense\n"),
      });
      expect(bad.status).toBe(400);
      expect(bad.body.error).toMatchObject({ code: "unreadable_file" });
      expect(bad.body.error.message).toMatch(/^Line 2: /);
      expect(await listAllTransactions(t.db, t.alice)).toEqual([]);

      const noFile = await t.call(importRoute.POST, "POST", `/accounts/${id}/import`, {
        params: { id },
        form: new FormData(),
      });
      expect(noFile.status).toBe(400);
      const half = await t.call(importRoute.POST, "POST", `/accounts/${id}/import`, {
        params: { id },
        form: upload("2026-11-01,COFFEE,4.25,\n", { balance: "100" }),
      });
      expect(half).toMatchObject({ status: 400, body: { error: { code: "invalid_request" } } });
    }),
  );

  test(
    "a blank balance field means no balance was given, never zero",
    apiTest(async (t) => {
      const created = await t.call(accountsRoute.POST, "POST", "/accounts", {
        json: { name: "Chequing", type: "chequing", currency: "CAD", balance: 250000 },
      });
      const id = created.body.account.id as string;
      const send = (text: string, extra: Record<string, string>) =>
        t.call(importRoute.POST, "POST", `/accounts/${id}/import`, {
          params: { id },
          form: upload(text, extra),
        });

      // A client that always sends both fields, with the balance left empty.
      for (const [index, balance] of ["", "   "].entries()) {
        const blank = await send(`2026-11-0${index + 1},COFFEE,4.25,\n`, {
          balance,
          balanceAsOf: TODAY,
        });
        expect(blank).toMatchObject({ status: 200, body: { added: 1 } });
        expect((await listAccounts(t.db, t.alice))[0]).toMatchObject({
          balance: 250000,
          balanceAsOf: TODAY,
        });
      }

      // The balance is whole cents: anything else is refused, not rounded or read as zero.
      for (const balance of ["12.50", "1e3", "abc", "0x10"]) {
        const bad = await send("2026-11-05,BOOKS,30.00,\n", { balance, balanceAsOf: TODAY });
        expect(bad).toMatchObject({ status: 400, body: { error: { code: "invalid_request" } } });
      }
      const future = await send("2026-11-05,BOOKS,30.00,\n", {
        balance: "100",
        balanceAsOf: "2026-12-10",
      });
      expect(future).toMatchObject({ status: 400, body: { error: { code: "invalid_request" } } });
      expect(await listAllTransactions(t.db, t.alice)).toHaveLength(2);

      // A real zero is still a balance.
      const zero = await send("2026-11-05,BOOKS,30.00,\n", { balance: "0", balanceAsOf: TODAY });
      expect(zero.status).toBe(200);
      expect((await listAccounts(t.db, t.alice))[0]).toMatchObject({ balance: 0 });
    }),
  );

  test(
    "another user cannot import into an account",
    apiTest(async (t) => {
      const created = await t.call(accountsRoute.POST, "POST", "/accounts", {
        json: { name: "Chequing", type: "chequing", currency: "CAD", balance: 0 },
      });
      const id = created.body.account.id as string;
      t.signInAs(t.mallory);
      const response = await t.call(importRoute.POST, "POST", `/accounts/${id}/import`, {
        params: { id },
        form: upload("2026-11-01,COFFEE,4.25,\n"),
      });
      expect(response.status).toBe(404);
      expect(await listAllTransactions(t.db, t.alice)).toEqual([]);
    }),
  );
});

describe("connections", () => {
  test(
    "list, refresh, disconnect and purge",
    apiTest(async (t) => {
      const connection = await createConnection(t.db, t.alice, {
        provider: "plaid",
        institution: "Fake Bank",
        accessTokenEnc: "sealed",
      });
      const id = connection.id;
      const list = await t.call(connectionsRoute.GET, "GET", "/connections");
      expect(list.body.connections).toMatchObject([
        { id, institution: "Fake Bank", status: "healthy" },
      ]);
      // The sealed token never leaves the server.
      expect(JSON.stringify(list.body)).not.toContain("sealed");

      expect(
        await t.call(syncRoute.POST, "POST", `/connections/${id}/sync`, { params: { id } }),
      ).toEqual({ status: 202, body: { queued: true } });
      expect(t.queued).toEqual([{ userId: t.alice, connectionId: id }]);

      expect(
        (await t.call(connectionRoute.DELETE, "DELETE", `/connections/${id}`, { params: { id } }))
          .status,
      ).toBe(200);
      expect(await getConnectionForSync(t.db, t.alice, id)).toMatchObject({
        status: "disconnected",
        accessTokenEnc: null,
      });
      expect(
        (await t.call(syncRoute.POST, "POST", `/connections/${id}/sync`, { params: { id } }))
          .status,
      ).toBe(409);

      expect(
        (
          await t.call(connectionRoute.DELETE, "DELETE", `/connections/${id}?purge=true`, {
            params: { id },
          })
        ).status,
      ).toBe(200);
      expect(await getConnectionForSync(t.db, t.alice, id)).toBeNull();
    }),
  );

  test(
    "another user cannot refresh or delete a connection",
    apiTest(async (t) => {
      const { id } = await createConnection(t.db, t.alice, {
        provider: "plaid",
        institution: "Fake Bank",
      });
      t.signInAs(t.mallory);
      expect((await t.call(connectionsRoute.GET, "GET", "/connections")).body.connections).toEqual(
        [],
      );
      expect(
        (await t.call(syncRoute.POST, "POST", `/connections/${id}/sync`, { params: { id } }))
          .status,
      ).toBe(404);
      expect(
        (
          await t.call(connectionRoute.DELETE, "DELETE", `/connections/${id}?purge=true`, {
            params: { id },
          })
        ).status,
      ).toBe(404);
      expect(t.queued).toEqual([]);
      expect(await getConnectionForSync(t.db, t.alice, id)).not.toBeNull();
    }),
  );

  test(
    "connecting is refused clearly until an institution adapter exists",
    apiTest(async (t) => {
      for (const provider of ["plaid", "snaptrade", "import", "manual"]) {
        const begin = await t.call(beginRoute.POST, "POST", "/connections/begin", {
          json: { provider },
        });
        expect([provider, begin.status, begin.body.error.code]).toEqual([
          provider,
          400,
          "provider_unavailable",
        ]);
      }
      const complete = await t.call(completeRoute.POST, "POST", "/connections/complete", {
        json: { provider: "plaid", payload: {} },
      });
      expect(complete).toMatchObject({
        status: 400,
        body: { error: { code: "provider_unavailable" } },
      });
      expect(
        (
          await t.call(beginRoute.POST, "POST", "/connections/begin", {
            json: { provider: "paypal" },
          })
        ).body.error.code,
      ).toBe("invalid_request");
    }),
  );
});

describe("transactions and holdings", () => {
  test(
    "filters and pages",
    apiTest(async (t) => {
      const first = await t.call(transactionsRoute.GET, "GET", "/transactions?limit=5&q=netflix");
      expect(first.status).toBe(200);
      expect(first.body.items).toHaveLength(5);
      expect(
        first.body.items.every((i: { description: string }) => /netflix/i.test(i.description)),
      ).toBe(true);
      const next = await t.call(
        transactionsRoute.GET,
        "GET",
        `/transactions?limit=5&q=netflix&cursor=${encodeURIComponent(first.body.nextCursor)}`,
      );
      expect(next.body.items[0].date < first.body.items[4].date).toBe(true);

      const ranged = await t.call(
        transactionsRoute.GET,
        "GET",
        "/transactions?from=2026-12-01&to=2026-12-09&limit=200",
      );
      expect(
        ranged.body.items.every(
          (i: { date: string }) => i.date >= "2026-12-01" && i.date <= "2026-12-09",
        ),
      ).toBe(true);

      expect(
        (await t.call(holdingsRoute.GET, "GET", "/holdings")).body.holdings.length,
      ).toBeGreaterThan(0);
    }, demo),
  );

  test(
    "validation and isolation",
    apiTest(async (t) => {
      expect(
        (await t.call(transactionsRoute.GET, "GET", "/transactions?from=yesterday")).status,
      ).toBe(400);
      expect((await t.call(transactionsRoute.GET, "GET", "/transactions?limit=5000")).status).toBe(
        400,
      );
      t.signInAs(t.mallory);
      expect((await t.call(transactionsRoute.GET, "GET", "/transactions")).body).toEqual({
        items: [],
        nextCursor: null,
      });
      expect((await t.call(holdingsRoute.GET, "GET", "/holdings")).body.holdings).toEqual([]);
    }, demo),
  );
});

describe("recurring", () => {
  test(
    "lists series with totals, and a yes changes what is counted",
    apiTest(async (t) => {
      const list = await t.call(recurringRoute.GET, "GET", "/recurring");
      expect(list.status).toBe(200);
      const waiting = list.body.series.filter((s: { needsReview: boolean }) => s.needsReview);
      expect(waiting).toHaveLength(3);
      expect(list.body.totals.yearly).toBeGreaterThan(list.body.totals.monthly);

      const disney = waiting.find((s: { label: string }) => /disney/i.test(s.label));
      const id = disney.id as string;
      const confirmed = await t.call(seriesRoute.PATCH, "PATCH", `/recurring/${id}`, {
        params: { id },
        json: { action: "confirm", displayName: "Disney+ (shared)" },
      });
      expect(confirmed.body.series).toMatchObject({
        confirmed: true,
        counted: true,
        needsReview: false,
        label: "Disney+ (shared)",
      });

      const after = await t.call(recurringRoute.GET, "GET", "/recurring");
      expect(after.body.totals.monthly).toBe(list.body.totals.monthly + disney.monthlyAmount);

      const cancelled = await t.call(seriesRoute.PATCH, "PATCH", `/recurring/${id}`, {
        params: { id },
        json: { action: "cancel" },
      });
      expect(cancelled.body.series).toMatchObject({ status: "cancelled", counted: false });
      expect(
        (
          await t.call(seriesRoute.PATCH, "PATCH", `/recurring/${id}`, {
            params: { id },
            json: { action: "restore", kind: "bill" },
          })
        ).body.series,
      ).toMatchObject({ status: "active", kind: "bill" });
    }, demo),
  );

  test(
    "the total is counted subscriptions and bills, never saving or income",
    apiTest(async (t) => {
      type Row = { id: string; kind: string; counted: boolean; monthlyAmount: number };
      const takes = (rows: Row[]) =>
        rows
          .filter((s) => s.counted && (s.kind === "subscription" || s.kind === "bill"))
          .reduce((sum, s) => sum + s.monthlyAmount, 0);
      const before = (await t.call(recurringRoute.GET, "GET", "/recurring")).body;
      const rows = before.series as Row[];
      // The demo household's charges are all in Canadian dollars, so the rows add up.
      expect(before.totals.monthly).toBe(takes(rows));
      expect(rows.some((s) => s.counted && s.kind === "income")).toBe(true);

      // A charge the user calls saving leaves the total, though it is still an outflow.
      const charge = rows.find((s) => s.counted && s.kind === "subscription") as Row;
      await t.call(seriesRoute.PATCH, "PATCH", `/recurring/${charge.id}`, {
        params: { id: charge.id },
        json: { kind: "saving" },
      });
      const after = (await t.call(recurringRoute.GET, "GET", "/recurring")).body;
      expect(after.totals.monthly).toBe(before.totals.monthly - charge.monthlyAmount);
      expect(after.totals.monthly).toBe(takes(after.series));
    }, demo),
  );

  test(
    "validation and isolation",
    apiTest(async (t) => {
      const series = await listSeries(t.db, t.alice);
      const income = series.find((s) => s.kind === "income");
      const charge = series.find((s) => s.kind === "subscription");
      const incomeId = income?.id as string;
      const id = charge?.id as string;
      expect(
        (
          await t.call(seriesRoute.PATCH, "PATCH", `/recurring/${incomeId}`, {
            params: { id: incomeId },
            json: { kind: "bill" },
          })
        ).status,
      ).toBe(400);
      expect(
        (
          await t.call(seriesRoute.PATCH, "PATCH", `/recurring/${id}`, {
            params: { id },
            json: { action: "delete" },
          })
        ).status,
      ).toBe(400);
      expect(
        (await t.call(seriesRoute.PATCH, "PATCH", `/recurring/${id}`, { params: { id }, json: {} }))
          .status,
      ).toBe(400);

      t.signInAs(t.mallory);
      expect(
        (
          await t.call(seriesRoute.PATCH, "PATCH", `/recurring/${id}`, {
            params: { id },
            json: { action: "dismiss" },
          })
        ).status,
      ).toBe(404);
      expect((await t.call(recurringRoute.GET, "GET", "/recurring")).body.series).toEqual([]);
      expect((await listSeries(t.db, t.alice)).find((s) => s.id === id)?.status).toBe("active");
    }, demo),
  );
});

describe("cash flow, set aside, what-if and kept", () => {
  test(
    "the demo household is covered, with the sum that proves it",
    apiTest(async (t) => {
      const { status, body } = await t.call(cashFlowRoute.GET, "GET", "/cash-flow");
      expect(status).toBe(200);
      expect(body.projection).toMatchObject({
        spendableNow: 212647,
        committedTotal: 8500,
        setAside: 0,
        spare: 204147,
        horizon: "2026-12-11",
        chargesCounted: 10,
        awaitingReview: 3,
        headline: { state: "covered_until_payday", until: "2026-12-11", shortBy: 0 },
      });
      // The parts add up to the whole.
      const balances = body.accounts.reduce(
        (sum: number, a: { balance: number }) => sum + a.balance,
        0,
      );
      expect(balances).toBe(body.projection.spendableNow);
      // One regular income here, so nothing else is expected before payday.
      expect(body.projection).toMatchObject({ expectedIncome: [], expectedIncomeTotal: 0 });
      expect(
        balances -
          body.projection.committedTotal +
          body.projection.expectedIncomeTotal -
          body.projection.setAside,
      ).toBe(body.projection.spare);
      expect(body.accounts.map((a: { type: string }) => a.type).sort()).toEqual([
        "chequing",
        "credit",
      ]);
      expect(body.pace).toMatchObject({ periodStart: "2026-11-27", periodsCompared: 6 });
    }, demo),
  );

  test(
    "a newcomer with one account added by hand is told Warren knows the balance, not the bills",
    apiTest(async (t) => {
      const created = await t.call(accountsRoute.POST, "POST", "/accounts", {
        json: { name: "Chequing", type: "chequing", currency: "CAD", balance: 124000 },
      });
      const id: string = created.body.account.id;
      const home = async () =>
        (await t.call(cashFlowRoute.GET, "GET", "/cash-flow")).body.projection;
      expect(await home()).toMatchObject({
        spendableNow: 124000,
        chargesCounted: 0,
        headline: { state: "needs_history", until: "2027-01-01", shortBy: 0 },
      });

      // A statement covering 60 days is history enough, though nothing in it repeats.
      const form = new FormData();
      form.set(
        "file",
        new Blob(["2026-10-10,COFFEE,4.25,\n2026-12-08,BOOKS,30.00,\n"]),
        "statement.csv",
      );
      const imported = await t.call(importRoute.POST, "POST", `/accounts/${id}/import`, {
        params: { id },
        form,
      });
      expect(imported.status).toBe(200);
      expect(await home()).toMatchObject({
        chargesCounted: 0,
        headline: { state: "covered_until_month_end" },
      });
    }),
  );

  test(
    "Home counts how far a newcomer has got: an account first, then history and an answer",
    apiTest(async (t) => {
      const steps = async (userId = t.alice) =>
        (await listFunnelSteps(t.db, userId)).map((s) => s.step).sort();
      const home = async () =>
        (await t.call(cashFlowRoute.GET, "GET", "/cash-flow")).body.projection.headline.state;
      expect(await home()).toBe("no_accounts");
      expect(await steps()).toEqual([]);

      const created = await t.call(accountsRoute.POST, "POST", "/accounts", {
        json: { name: "Chequing", type: "chequing", currency: "CAD", balance: 124000 },
      });
      const id: string = created.body.account.id;
      expect(await home()).toBe("needs_history");
      expect(await steps()).toEqual(["first_account"]);

      // Sixty days of statement, as in the test above.
      const form = new FormData();
      form.set(
        "file",
        new Blob(["2026-10-10,COFFEE,4.25,\n2026-12-08,BOOKS,30.00,\n"]),
        "statement.csv",
      );
      expect(
        (await t.call(importRoute.POST, "POST", `/accounts/${id}/import`, { params: { id }, form }))
          .status,
      ).toBe(200);
      expect(await steps()).toEqual(["first_account"]);
      expect(await home()).toBe("covered_until_month_end");
      expect(await steps()).toEqual(["enough_history", "first_account", "first_answer"]);
      const counted = await listFunnelSteps(t.db, t.alice);
      expect(await home()).toBe("covered_until_month_end");
      expect(await listFunnelSteps(t.db, t.alice)).toEqual(counted);
      expect(await steps(t.mallory)).toEqual([]);
    }),
  );

  test(
    "setting money aside lowers spare by exactly that; undo restores it",
    apiTest(async (t) => {
      const created = await t.call(setAsidesRoute.POST, "POST", "/set-asides", {
        json: { amount: 31240 },
      });
      expect(created.status).toBe(201);
      expect((await t.call(cashFlowRoute.GET, "GET", "/cash-flow")).body.projection).toMatchObject({
        setAside: 31240,
        spare: 204147 - 31240,
        spendableNow: 212647,
      });
      expect((await t.call(setAsidesRoute.GET, "GET", "/set-asides")).body).toMatchObject({
        total: 31240,
      });

      const id = created.body.setAside.id as string;
      t.signInAs(t.mallory);
      expect(
        (await t.call(setAsideRoute.DELETE, "DELETE", `/set-asides/${id}`, { params: { id } }))
          .status,
      ).toBe(404);
      expect((await t.call(setAsidesRoute.GET, "GET", "/set-asides")).body).toEqual({
        setAsides: [],
        total: 0,
      });
      t.signInAs(t.alice);
      expect(
        (await t.call(setAsideRoute.DELETE, "DELETE", `/set-asides/${id}`, { params: { id } }))
          .status,
      ).toBe(200);
      expect((await t.call(cashFlowRoute.GET, "GET", "/cash-flow")).body.projection.spare).toBe(
        204147,
      );

      for (const amount of [0, -5, 10.5, "lots"]) {
        expect(
          (await t.call(setAsidesRoute.POST, "POST", "/set-asides", { json: { amount } })).status,
        ).toBe(400);
      }
    }, demo),
  );

  test(
    "a what-if larger than what is spare says how short, and stores nothing",
    apiTest(async (t) => {
      const fine = await t.call(whatIfRoute.POST, "POST", "/cash-flow/what-if", {
        json: { amount: 40000, date: "2026-12-10" },
      });
      expect(fine.body.projection).toMatchObject({
        shortfall: false,
        headline: { state: "covered_until_payday" },
        outlook: { state: "above_zero", unpostedCount: 0 },
      });
      expect(
        fine.body.projection.lookAhead.some(
          (i: { kind: string; amount: number }) => i.kind === "hypothetical" && i.amount === -40000,
        ),
      ).toBe(true);

      const short = await t.call(whatIfRoute.POST, "POST", "/cash-flow/what-if", {
        json: { amount: 250000, date: TODAY },
      });
      // The card's sentence is worded from the same figure as the headline.
      expect(short.body.projection).toMatchObject({
        shortfall: true,
        headline: { state: "short", shortBy: 250000 - 204147 },
        outlook: { state: "short", amount: 250000 - 204147, unpostedTotal: 0 },
      });
      // Asking changed nothing.
      expect((await t.call(cashFlowRoute.GET, "GET", "/cash-flow")).body.projection).toMatchObject({
        spare: 204147,
        shortfall: false,
      });

      for (const json of [
        { amount: 100, date: "2026-12-08" },
        { amount: 100, date: "2027-02-01" },
        { amount: 0, date: TODAY },
        { amount: 100 },
      ]) {
        expect(
          (await t.call(whatIfRoute.POST, "POST", "/cash-flow/what-if", { json })).status,
        ).toBe(400);
      }
    }, demo),
  );

  test(
    "pay that has already posted ahead of its date is not expected again, here or in a what-if",
    apiTest(async (t) => {
      const pay = (await listSeries(t.db, t.alice))
        .filter((s) => s.kind === "income")
        .sort((x, y) => y.amount - x.amount)[0];
      if (!pay) throw new Error("The demo household has no pay");
      // Due Friday 2026-12-11; it posts on the Sunday before, outside its tolerance.
      await insertNewTransactions(t.db, t.alice, pay.accountId, [
        {
          date: "2026-12-06",
          amount: pay.amount,
          currency: pay.currency,
          description: pay.merchant,
          merchant: pay.merchant,
          source: "import",
        },
      ]);
      const { body } = await t.call(cashFlowRoute.GET, "GET", "/cash-flow");
      expect(body.projection).toMatchObject({ horizon: "2026-12-25", horizonReason: "payday" });
      expect(
        body.projection.lookAhead.some(
          (i: { kind: string; date: string }) => i.kind === "income" && i.date === "2026-12-11",
        ),
      ).toBe(false);
      const tried = await t.call(whatIfRoute.POST, "POST", "/cash-flow/what-if", {
        json: { amount: 1000, date: "2026-12-10" },
      });
      expect(tried.body.projection.horizon).toBe("2026-12-25");
    }, demo),
  );

  test(
    "kept reports six completed pay periods, and nothing for a user without income",
    apiTest(async (t) => {
      const { body } = await t.call(keptRoute.GET, "GET", "/kept");
      expect(body.periods).toHaveLength(6);
      for (const period of body.periods) expect(period.kept).toBe(period.moneyIn - period.moneyOut);
      expect(body.periods.at(-1)).toMatchObject({ start: "2026-11-13", end: "2026-11-27" });
      // The newest period ends on the latest pay, so it is the one that has just ended.
      expect(body.newestIsLatest).toBe(true);
      t.signInAs(t.mallory);
      expect((await t.call(keptRoute.GET, "GET", "/kept")).body).toMatchObject({
        periods: [],
        newestIsLatest: false,
      });
      expect(
        (await t.call(cashFlowRoute.GET, "GET", "/cash-flow")).body.projection.headline.state,
      ).toBe("no_accounts");
    }, demo),
  );
});

describe("digest, alerts and net worth", () => {
  test(
    "the digest covers what changed since the last visit, and seeing it resets that",
    apiTest(async (t) => {
      const first = await t.call(digestRoute.GET, "GET", "/digest");
      expect(first.status).toBe(200);
      expect(first.body.since).toBe("2026-12-07T12:00:00.000Z");
      expect(first.body.reviewCount).toBe(3);
      expect(first.body.postedCount).toBeGreaterThan(0);

      expect((await t.call(seenRoute.POST, "POST", "/digest/seen")).status).toBe(200);
      const after = await t.call(digestRoute.GET, "GET", "/digest");
      expect(after.body).toMatchObject({ since: "2026-12-09T17:00:00.000Z", reviewCount: 3 });

      t.signInAs(t.mallory);
      expect((await t.call(digestRoute.GET, "GET", "/digest")).body).toEqual({
        since: null,
        alerts: [],
        reviewCount: 0,
        postedCount: 0,
      });
    }, demo),
  );

  test(
    "alerts can be listed and marked read, by their owner only",
    apiTest(async (t) => {
      const { insertAlerts } = await import("@warren/db");
      await insertAlerts(t.db, t.alice, [
        { type: "price_increase", dedupeKey: "test-1", message: "Something went up." },
      ]);
      const list = await t.call(alertsRoute.GET, "GET", "/alerts");
      const alert = list.body.alerts.find((a: { dedupeKey: string }) => a.dedupeKey === "test-1");
      const id = alert.id as string;
      expect(alert.readAt).toBeNull();

      t.signInAs(t.mallory);
      expect(
        (
          await t.call(alertRoute.PATCH, "PATCH", `/alerts/${id}`, {
            params: { id },
            json: { read: true },
          })
        ).status,
      ).toBe(404);
      expect((await t.call(alertsRoute.GET, "GET", "/alerts")).body.alerts).toEqual([]);
      t.signInAs(t.alice);
      expect(
        (
          await t.call(alertRoute.PATCH, "PATCH", `/alerts/${id}`, {
            params: { id },
            json: { read: false },
          })
        ).status,
      ).toBe(400);
      const read = await t.call(alertRoute.PATCH, "PATCH", `/alerts/${id}`, {
        params: { id },
        json: { read: true },
      });
      expect(read.body.alert.readAt).not.toBeNull();
    }, demo),
  );

  test(
    "net worth matches the hand calculation and has a year of history",
    apiTest(async (t) => {
      const { body } = await t.call(netWorthRoute.GET, "GET", "/net-worth");
      expect(body.breakdown).toMatchObject({
        assets: 5789142,
        liabilities: 128640,
        netWorth: 5660502,
      });
      expect(body.series.at(-1)).toEqual({ date: TODAY, netWorth: 5660502 });
      expect(body.series.length).toBeGreaterThanOrEqual(364);
      t.signInAs(t.mallory);
      expect((await t.call(netWorthRoute.GET, "GET", "/net-worth")).body).toMatchObject({
        series: [],
        breakdown: { netWorth: 0 },
      });
    }, demo),
  );
});
