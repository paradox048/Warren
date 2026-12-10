import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { describe, expect, test } from "vitest";
import {
  createPlaidProvider,
  mapPlaidAccount,
  mapPlaidAccountType,
  mapPlaidTransaction,
  plaidError,
  plaidWebhookItemId,
} from "./plaid";
import { ProviderError } from "./types";

const TODAY = "2026-12-10";
const conn = { connectionId: "c1", providerItemId: "item-1", accessToken: "access-sandbox-test" };

type Call = { path: string; body: Record<string, unknown> };

/** A stand-in for Plaid: answers each path from a queue and records what was asked. */
function fakePlaid(answers: Record<string, (unknown | { status: number; body: unknown })[]>) {
  const calls: Call[] = [];
  const fetchFn = ((url: string, init: RequestInit) => {
    const path = new URL(url).pathname;
    calls.push({ path, body: JSON.parse(String(init.body)) as Record<string, unknown> });
    const next = answers[path]?.shift();
    if (next === undefined) throw new Error(`No answer queued for ${path}`);
    const failed = typeof next === "object" && next !== null && "status" in next && "body" in next;
    const { status, body } = failed
      ? (next as { status: number; body: unknown })
      : { status: 200, body: next };
    return Promise.resolve(new Response(JSON.stringify(body), { status }));
  }) as unknown as typeof fetch;
  const provider = createPlaidProvider({
    clientId: "client-test",
    secret: "secret-test",
    environment: "sandbox",
    webhookUrl: "https://warren.example/api/v1/webhooks/plaid",
    fetch: fetchFn,
    today: () => TODAY,
  });
  return { provider, calls };
}

const txn = (id: string, amount: number, extra: Record<string, unknown> = {}) => ({
  transaction_id: id,
  account_id: "acc-chq",
  amount,
  iso_currency_code: "CAD",
  date: "2026-12-01",
  name: "CORNER BAKERY",
  pending: false,
  ...extra,
});

describe("account mapping", () => {
  test("types and registered kinds", () => {
    expect(mapPlaidAccountType("depository", "checking")).toEqual({
      type: "chequing",
      registeredType: "none",
    });
    expect(mapPlaidAccountType("depository", "savings")).toEqual({
      type: "savings",
      registeredType: "none",
    });
    expect(mapPlaidAccountType("depository", "gic")).toEqual({
      type: "savings",
      registeredType: "none",
    });
    expect(mapPlaidAccountType("credit", "credit card")).toEqual({
      type: "credit",
      registeredType: "none",
    });
    expect(mapPlaidAccountType("loan", "mortgage")).toEqual({
      type: "loan",
      registeredType: "none",
    });
    expect(mapPlaidAccountType("investment", "tfsa")).toEqual({
      type: "investment",
      registeredType: "tfsa",
    });
    expect(mapPlaidAccountType("investment", "rrsp")).toEqual({
      type: "investment",
      registeredType: "rrsp",
    });
    expect(mapPlaidAccountType("investment", "fhsa")).toEqual({
      type: "investment",
      registeredType: "fhsa",
    });
    expect(mapPlaidAccountType("investment", "resp")).toEqual({
      type: "investment",
      registeredType: "resp",
    });
    expect(mapPlaidAccountType("investment", "lira")).toEqual({
      type: "investment",
      registeredType: "other",
    });
    expect(mapPlaidAccountType("depository", "tfsa")).toEqual({
      type: "savings",
      registeredType: "tfsa",
    });
    expect(mapPlaidAccountType("payroll", "payroll")).toBeNull();
    expect(mapPlaidAccountType("other", null)).toBeNull();
  });

  test("a debt is stored as a negative balance, in whole cents", () => {
    const card = mapPlaidAccount(
      {
        account_id: "acc-card",
        name: "Visa",
        type: "credit",
        subtype: "credit card",
        balances: { current: 1286.4, iso_currency_code: "CAD" },
      },
      TODAY,
    );
    expect(card).toMatchObject({
      providerAccountId: "acc-card",
      type: "credit",
      balance: -128640,
      currency: "CAD",
      balanceAsOf: TODAY,
    });
    const chequing = mapPlaidAccount(
      {
        account_id: "acc-chq",
        name: "Chq",
        official_name: "Everyday Chequing",
        type: "depository",
        subtype: "checking",
        balances: { current: 3412.87, available: 3300 },
      },
      TODAY,
    );
    expect(chequing).toMatchObject({
      name: "Everyday Chequing",
      type: "chequing",
      balance: 341287,
      currency: "CAD",
    });
  });
});

describe("transaction mapping", () => {
  test("Plaid's positive is money out; Warren's is negative", () => {
    expect(mapPlaidTransaction(txn("t1", 28.34))).toMatchObject({
      providerId: "t1",
      amount: -2834,
      date: "2026-12-01",
    });
    expect(mapPlaidTransaction(txn("t2", -2480.15, { name: "PAYROLL" }))).toMatchObject({
      amount: 248015,
    });
    // Amounts that do not survive binary floating point still land on the right cent.
    expect(mapPlaidTransaction(txn("t3", 0.07)).amount).toBe(-7);
    expect(mapPlaidTransaction(txn("t4", 1.005)).amount).toBe(-100);
  });
  test("the bank's own text is preferred for the description", () => {
    expect(
      mapPlaidTransaction(
        txn("t1", 5, { original_description: " NETFLIX.COM 866 ", merchant_name: "Netflix" }),
      ).description,
    ).toBe("NETFLIX.COM 866");
    expect(mapPlaidTransaction(txn("t1", 5, { name: null, merchant_name: null })).description).toBe(
      "Unknown",
    );
    expect(
      mapPlaidTransaction(
        txn("t1", 5, { personal_finance_category: { primary: "FOOD_AND_DRINK" } }),
      ).category,
    ).toBe("FOOD_AND_DRINK");
  });
});

describe("connecting", () => {
  test("a new link asks for Canada, transactions only and the most history", async () => {
    const { provider, calls } = fakePlaid({
      "/link/token/create": [{ link_token: "link-sandbox-1" }],
    });
    expect(await provider.beginConnect("user-1")).toEqual({
      kind: "link_token",
      value: "link-sandbox-1",
    });
    expect(calls[0]?.body).toMatchObject({
      client_id: "client-test",
      secret: "secret-test",
      country_codes: ["CA"],
      products: ["transactions"],
      transactions: { days_requested: 730 },
      user: { client_user_id: "user-1" },
      webhook: "https://warren.example/api/v1/webhooks/plaid",
    });
  });

  test("signing in again uses update mode: the saved token and no products", async () => {
    const { provider, calls } = fakePlaid({
      "/link/token/create": [{ link_token: "link-sandbox-2" }],
    });
    await provider.beginConnect("user-1", conn);
    expect(calls[0]?.body.access_token).toBe("access-sandbox-test");
    expect(calls[0]?.body).not.toHaveProperty("products");
    expect(calls[0]?.body).not.toHaveProperty("webhook");
  });

  test("the public token is exchanged for what gets stored", async () => {
    const { provider, calls } = fakePlaid({
      "/item/public_token/exchange": [{ access_token: "access-sandbox-new", item_id: "item-9" }],
    });
    expect(
      await provider.completeConnect("user-1", {
        publicToken: "public-sandbox-1",
        institution: "Maple Bank",
      }),
    ).toEqual({
      institution: "Maple Bank",
      providerItemId: "item-9",
      accessToken: "access-sandbox-new",
    });
    expect(calls[0]?.body.public_token).toBe("public-sandbox-1");
    // Update mode hands back nothing to exchange.
    expect(await provider.completeConnect("user-1", {})).toEqual({
      institution: "",
      providerItemId: null,
      accessToken: null,
    });
  });
});

describe("fetching", () => {
  test("accounts Warren does not track are left out", async () => {
    const { provider } = fakePlaid({
      "/accounts/get": [
        {
          accounts: [
            {
              account_id: "a1",
              name: "Chequing",
              type: "depository",
              subtype: "checking",
              balances: { current: 10 },
            },
            {
              account_id: "a2",
              name: "Payroll",
              type: "payroll",
              subtype: "payroll",
              balances: { current: 0 },
            },
          ],
        },
      ],
    });
    expect((await provider.fetchAccounts(conn)).map((a) => a.providerAccountId)).toEqual(["a1"]);
  });

  test("all pages are gathered; pending is skipped; a change replaces what was stored", async () => {
    const { provider, calls } = fakePlaid({
      "/transactions/sync": [
        {
          added: [txn("t1", 10), txn("p1", 4, { pending: true })],
          modified: [],
          removed: [],
          next_cursor: "c1",
          has_more: true,
        },
        {
          added: [txn("t2", 20)],
          modified: [txn("t0", 7)],
          removed: [{ transaction_id: "gone", account_id: "acc-chq" }],
          next_cursor: "c2",
          has_more: false,
        },
      ],
    });
    const page = await provider.fetchActivity(conn, "c0");
    expect(page.added.map((t) => [t.providerId, t.amount])).toEqual([
      ["t1", -1000],
      ["t2", -2000],
      ["t0", -700],
    ]);
    expect(page.removed.map((r) => r.providerId).sort()).toEqual(["gone", "p1", "t0", "t1", "t2"]);
    expect(page).toMatchObject({ cursor: "c2", hasMore: false });
    expect(calls.map((c) => c.body.cursor)).toEqual(["c0", "c1"]);
    expect(calls[0]?.body).toMatchObject({
      count: 500,
      options: { include_original_description: true },
    });
  });

  test("the first sync sends no cursor, and an empty answer keeps the old one", async () => {
    const { provider, calls } = fakePlaid({
      "/transactions/sync": [
        { added: [], modified: [], removed: [], next_cursor: "", has_more: false },
        { added: [], modified: [], removed: [], next_cursor: "", has_more: false },
      ],
    });
    expect((await provider.fetchActivity(conn, null)).cursor).toBeNull();
    expect(calls[0]?.body).not.toHaveProperty("cursor");
    expect((await provider.fetchActivity(conn, "kept")).cursor).toBe("kept");
  });

  test("data changing mid-sync restarts from the cursor it began with", async () => {
    const mutation = {
      status: 400,
      body: {
        error_type: "TRANSACTIONS_ERROR",
        error_code: "TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION",
      },
    };
    const { provider, calls } = fakePlaid({
      "/transactions/sync": [
        { added: [txn("stale", 1)], modified: [], removed: [], next_cursor: "c1", has_more: true },
        mutation,
        { added: [txn("fresh", 2)], modified: [], removed: [], next_cursor: "c9", has_more: false },
      ],
    });
    const page = await provider.fetchActivity(conn, "c0");
    expect(page.added.map((t) => t.providerId)).toEqual(["fresh"]);
    expect(page.cursor).toBe("c9");
    expect(calls.map((c) => c.body.cursor)).toEqual(["c0", "c1", "c0"]);
  });

  test("a posted transaction that goes back to pending is removed, not kept", async () => {
    const { provider } = fakePlaid({
      "/transactions/sync": [
        {
          added: [txn("t1", 10)],
          modified: [txn("t1", 10, { pending: true })],
          removed: [],
          next_cursor: "c1",
          has_more: false,
        },
      ],
    });
    const page = await provider.fetchActivity(conn, null);
    expect(page.added).toEqual([]);
    expect(page.removed.map((r) => r.providerId)).toEqual(["t1"]);
  });
});

describe("errors", () => {
  test("sign-in problems ask the user to reconnect; outages are retried", async () => {
    expect(plaidError({ error_code: "ITEM_LOGIN_REQUIRED" }, 400)).toMatchObject({
      kind: "auth",
      code: "ITEM_LOGIN_REQUIRED",
    });
    expect(plaidError({ error_code: "INSTITUTION_DOWN" }, 400)).toMatchObject({
      kind: "temporary",
    });
    expect(plaidError({ error_code: "RATE_LIMIT_EXCEEDED" }, 429)).toMatchObject({
      kind: "temporary",
    });
    expect(plaidError(null, 502)).toMatchObject({ kind: "temporary", code: "HTTP_502" });

    const { provider } = fakePlaid({
      "/accounts/get": [
        {
          status: 400,
          body: { error_code: "ITEM_LOGIN_REQUIRED", error_message: "internal detail secret-test" },
        },
      ],
    });
    const error = await provider.fetchAccounts(conn).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ProviderError);
    expect((error as ProviderError).reason).toBe("Your bank needs you to sign in again.");
    // Plaid's own message, which can hold request details, never reaches the user.
    expect((error as ProviderError).message).not.toContain("secret-test");
  });

  test("a connection with no token cannot be fetched", async () => {
    const { provider } = fakePlaid({});
    await expect(provider.fetchAccounts({ ...conn, accessToken: null })).rejects.toMatchObject({
      kind: "auth",
    });
  });

  test("removing a connection Plaid has already forgotten is not an error", async () => {
    const { provider } = fakePlaid({
      "/item/remove": [{ status: 400, body: { error_code: "ITEM_NOT_FOUND" } }],
    });
    await expect(provider.remove(conn)).resolves.toBeUndefined();
  });
});

describe("webhooks", () => {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const jwk = {
    ...publicKey.export({ format: "jwk" }),
    alg: "ES256",
    kid: "key-1",
    use: "sig",
    expired_at: null,
  };
  const body = JSON.stringify({
    webhook_type: "TRANSACTIONS",
    webhook_code: "SYNC_UPDATES_AVAILABLE",
    item_id: "item-1",
  });
  const NOW = new Date("2026-12-10T15:00:00Z");
  const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");

  function token(
    options: { alg?: string; iat?: number; hash?: string; key?: typeof privateKey } = {},
  ) {
    const head = b64({ alg: options.alg ?? "ES256", kid: "key-1", typ: "JWT" });
    const payload = b64({
      iat: options.iat ?? NOW.getTime() / 1000 - 10,
      request_body_sha256: options.hash ?? createHash("sha256").update(body).digest("hex"),
    });
    const signature = sign("sha256", Buffer.from(`${head}.${payload}`), {
      key: options.key ?? privateKey,
      dsaEncoding: "ieee-p1363",
    });
    return `${head}.${payload}.${signature.toString("base64url")}`;
  }
  const verifier = (keys = 3) =>
    fakePlaid({
      "/webhook_verification_key/get": Array.from({ length: keys }, () => ({ key: jwk })),
    });

  test("a genuine webhook is accepted, and the key is fetched once", async () => {
    const { provider, calls } = verifier();
    expect(await provider.verifyWebhook(token(), body, NOW)).toBe(true);
    expect(await provider.verifyWebhook(token(), body, NOW)).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.body.key_id).toBe("key-1");
  });

  test("anything else is refused", async () => {
    const other = generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey;
    const { provider } = verifier();
    expect(await provider.verifyWebhook(null, body, NOW)).toBe(false);
    expect(await provider.verifyWebhook("not.a.token", body, NOW)).toBe(false);
    expect(await provider.verifyWebhook(token({ key: other }), body, NOW)).toBe(false);
    expect(await provider.verifyWebhook(token(), `${body} `, NOW)).toBe(false);
    expect(
      await provider.verifyWebhook(token({ iat: NOW.getTime() / 1000 - 301 }), body, NOW),
    ).toBe(false);
    expect(await provider.verifyWebhook(token({ alg: "none" }), body, NOW)).toBe(false);
    expect(await provider.verifyWebhook(token({ alg: "HS256" }), body, NOW)).toBe(false);
  });

  test("a retired key is refused", async () => {
    const { provider } = fakePlaid({
      "/webhook_verification_key/get": [{ key: { ...jwk, expired_at: 1 } }],
    });
    expect(await provider.verifyWebhook(token(), body, NOW)).toBe(false);
  });

  test("the body says which connection it is about", () => {
    expect(plaidWebhookItemId(body)).toBe("item-1");
    expect(plaidWebhookItemId("{}")).toBeNull();
    expect(plaidWebhookItemId("not json")).toBeNull();
  });
});
