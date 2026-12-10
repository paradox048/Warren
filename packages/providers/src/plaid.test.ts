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

  const account = (type: string, subtype: string, balances: Record<string, number | null>) => ({
    account_id: "acc-x",
    name: "Account",
    type,
    subtype,
    balances,
  });

  test("a deposit account with no current balance uses what is available", () => {
    expect(
      mapPlaidAccount(account("depository", "checking", { current: null, available: 250.5 }), TODAY)
        ?.balance,
    ).toBe(25050);
  });

  test("credit left on a card is never reported as what is owed", () => {
    // A 5,000 limit with 4,800 left means 200 is owed, not 4,800.
    expect(
      mapPlaidAccount(
        account("credit", "credit card", { current: null, available: 4800, limit: 5000 }),
        TODAY,
      )?.balance,
    ).toBe(-20000);
    // With no limit to work it out from, there is no balance to report.
    expect(() =>
      mapPlaidAccount(account("credit", "credit card", { current: null, available: 4800 }), TODAY),
    ).toThrowError(expect.objectContaining({ kind: "temporary", code: "BALANCE_UNAVAILABLE" }));
    expect(() =>
      mapPlaidAccount(account("loan", "mortgage", { current: null, available: 900 }), TODAY),
    ).toThrowError(expect.objectContaining({ code: "BALANCE_UNAVAILABLE" }));
    expect(() =>
      mapPlaidAccount(account("investment", "tfsa", { current: null, available: 900 }), TODAY),
    ).toThrowError(expect.objectContaining({ code: "BALANCE_UNAVAILABLE" }));
  });

  test("a missing balance is never stored as zero", () => {
    expect(() =>
      mapPlaidAccount(account("depository", "savings", { current: null, available: null }), TODAY),
    ).toThrowError(expect.objectContaining({ code: "BALANCE_UNAVAILABLE" }));
    // A real zero is still a balance.
    expect(
      mapPlaidAccount(account("credit", "credit card", { current: 0, available: 5000 }), TODAY)
        ?.balance,
    ).toBe(-0);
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

  const gone = (code: string) => ({ status: 400, body: { error_code: code } });

  test.each(["ITEM_NOT_FOUND", "INVALID_ACCESS_TOKEN"])(
    "a connection Plaid has forgotten (%s) is connected anew, not signed in to again",
    async (code) => {
      const { provider, calls } = fakePlaid({
        "/link/token/create": [gone(code), { link_token: "link-sandbox-3" }],
      });
      expect(await provider.beginConnect("user-1", conn)).toEqual({
        kind: "link_token",
        value: "link-sandbox-3",
      });
      expect(calls).toHaveLength(2);
      expect(calls[0]?.body.access_token).toBe("access-sandbox-test");
      expect(calls[1]?.body).not.toHaveProperty("access_token");
      expect(calls[1]?.body).toMatchObject({
        products: ["transactions"],
        transactions: { days_requested: 730 },
        webhook: "https://warren.example/api/v1/webhooks/plaid",
      });
    },
  );

  test("any other failure to sign in again is reported, not turned into a new connection", async () => {
    const { provider, calls } = fakePlaid({
      "/link/token/create": [gone("ITEM_LOGIN_REQUIRED"), { link_token: "unused" }],
    });
    await expect(provider.beginConnect("user-1", conn)).rejects.toMatchObject({
      code: "ITEM_LOGIN_REQUIRED",
    });
    expect(calls).toHaveLength(1);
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

  test("all pages are gathered; pending is skipped; nothing added is also removed", async () => {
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
    // Removals are applied after additions, so an id in both lists would be deleted.
    expect(page.removed.map((r) => r.providerId).sort()).toEqual(["gone", "p1"]);
    const addedIds = new Set(page.added.map((t) => t.providerId));
    expect(page.removed.filter((r) => addedIds.has(r.providerId))).toEqual([]);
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

  test("a transaction removed and then posted again is kept, not removed", async () => {
    const { provider } = fakePlaid({
      "/transactions/sync": [
        {
          added: [txn("p1", 4, { pending: true })],
          modified: [],
          removed: [{ transaction_id: "t1", account_id: "acc-chq" }],
          next_cursor: "c1",
          has_more: true,
        },
        {
          added: [txn("t1", 12)],
          modified: [txn("p1", 4)],
          removed: [],
          next_cursor: "c2",
          has_more: false,
        },
      ],
    });
    const page = await provider.fetchActivity(conn, "c0");
    expect(page.added.map((t) => [t.providerId, t.amount]).sort()).toEqual([
      ["p1", -400],
      ["t1", -1200],
    ]);
    expect(page.removed).toEqual([]);
  });

  test("a posted transaction that Plaid then removes is removed, not added", async () => {
    const { provider } = fakePlaid({
      "/transactions/sync": [
        {
          added: [txn("t1", 10)],
          modified: [],
          removed: [],
          next_cursor: "c1",
          has_more: true,
        },
        {
          added: [],
          modified: [],
          removed: [{ transaction_id: "t1", account_id: "acc-chq" }],
          next_cursor: "c2",
          has_more: false,
        },
      ],
    });
    const page = await provider.fetchActivity(conn, null);
    expect(page.added).toEqual([]);
    expect(page.removed).toEqual([{ providerAccountId: "acc-chq", providerId: "t1" }]);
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
  const KID = "0b1e2c3d-4f5a-4b6c-8d7e-9f0a1b2c3d4e";
  const kidNumber = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const jwk = {
    ...publicKey.export({ format: "jwk" }),
    alg: "ES256",
    kid: KID,
    use: "sig",
    expired_at: null,
  };
  const body = JSON.stringify({
    webhook_type: "TRANSACTIONS",
    webhook_code: "SYNC_UPDATES_AVAILABLE",
    item_id: "item-1",
  });
  const NOW = new Date("2026-12-10T15:00:00Z");
  const later = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000);
  const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");

  function token(
    options: {
      alg?: string;
      kid?: unknown;
      at?: Date;
      iat?: unknown;
      hash?: string;
      key?: typeof privateKey;
      signature?: string;
    } = {},
  ) {
    const head = b64({ alg: options.alg ?? "ES256", kid: options.kid ?? KID, typ: "JWT" });
    const payload = b64({
      iat: options.iat ?? (options.at ?? NOW).getTime() / 1000 - 10,
      request_body_sha256: options.hash ?? createHash("sha256").update(body).digest("hex"),
    });
    const signature = sign("sha256", Buffer.from(`${head}.${payload}`), {
      key: options.key ?? privateKey,
      dsaEncoding: "ieee-p1363",
    });
    return `${head}.${payload}.${options.signature ?? signature.toString("base64url")}`;
  }
  const found = { key: jwk };
  const unknown = { status: 400, body: { error_code: "INVALID_FIELD" } };
  const verifier = (answers: unknown[] = [found]) =>
    fakePlaid({ "/webhook_verification_key/get": [...answers] });

  test("a genuine webhook is accepted, and the key is fetched once", async () => {
    const { provider, calls } = verifier();
    expect(await provider.verifyWebhook(token(), body, NOW)).toBe(true);
    expect(await provider.verifyWebhook(token(), body, NOW)).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.body.key_id).toBe(KID);
  });

  test("webhooks arriving together share one key lookup", async () => {
    const { provider, calls } = verifier();
    expect(
      await Promise.all([
        provider.verifyWebhook(token(), body, NOW),
        provider.verifyWebhook(token(), body, NOW),
      ]),
    ).toEqual([true, true]);
    expect(calls).toHaveLength(1);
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
    const { provider } = verifier([{ key: { ...jwk, expired_at: 1 } }]);
    expect(await provider.verifyWebhook(token(), body, NOW)).toBe(false);
  });

  test("a key is asked about again after a while, and refused once Plaid retires it", async () => {
    const { provider, calls } = verifier([found, found, { key: { ...jwk, expired_at: 1 } }]);
    expect(await provider.verifyWebhook(token(), body, NOW)).toBe(true);
    // Still fresh: no second request.
    expect(await provider.verifyWebhook(token({ at: later(14) }), body, later(14))).toBe(true);
    expect(calls).toHaveLength(1);
    // Past its lifetime: fetched again, still good.
    expect(await provider.verifyWebhook(token({ at: later(16) }), body, later(16))).toBe(true);
    expect(calls).toHaveLength(2);
    // Plaid has since retired it: the genuine old signature no longer passes.
    expect(await provider.verifyWebhook(token({ at: later(40) }), body, later(40))).toBe(false);
    expect(calls).toHaveLength(3);
    expect(await provider.verifyWebhook(token({ at: later(41) }), body, later(41))).toBe(false);
    expect(calls).toHaveLength(3);
  });

  test("a key that cannot be refreshed is not trusted until it can be", async () => {
    const outage = { status: 503, body: {} };
    const { provider, calls } = verifier([found, outage, found]);
    expect(await provider.verifyWebhook(token(), body, NOW)).toBe(true);
    expect(await provider.verifyWebhook(token({ at: later(20) }), body, later(20))).toBe(false);
    // Not asked again straight away.
    expect(await provider.verifyWebhook(token({ at: later(20) }), body, later(20))).toBe(false);
    expect(calls).toHaveLength(2);
    expect(await provider.verifyWebhook(token({ at: later(22) }), body, later(22))).toBe(true);
    expect(calls).toHaveLength(3);
  });

  test("a request that could never pass does not cost a call to Plaid", async () => {
    const { provider, calls } = verifier([]);
    const refused = [
      // Key ids that are not plain ids.
      token({ kid: "x" }),
      token({ kid: "../../item/remove" }),
      token({ kid: "a".repeat(65) }),
      token({ kid: 7 }),
      // Wrong algorithm, stale, from the future, no time, wrong body, malformed signature.
      token({ alg: "none" }),
      token({ iat: NOW.getTime() / 1000 - 301 }),
      token({ iat: NOW.getTime() / 1000 + 120 }),
      token({ iat: "soon" }),
      token({ hash: "0".repeat(64) }),
      token({ signature: "AAAA" }),
      `${token()}.extra`,
      `${b64({ alg: "ES256", kid: KID })}.e30.AAAA`,
      "x".repeat(5000),
    ];
    for (const header of refused)
      expect(await provider.verifyWebhook(header, body, NOW)).toBe(false);
    expect(await provider.verifyWebhook(token(), `${body} `, NOW)).toBe(false);
    expect(calls).toHaveLength(0);
  });

  test("an unknown key id is remembered, so asking again costs nothing for a while", async () => {
    const { provider, calls } = verifier([unknown, found]);
    expect(await provider.verifyWebhook(token(), body, NOW)).toBe(false);
    expect(await provider.verifyWebhook(token(), body, NOW)).toBe(false);
    expect(await provider.verifyWebhook(token({ at: later(4) }), body, later(4))).toBe(false);
    expect(calls).toHaveLength(1);
    // After the short wait it is looked up again, and a key that now exists is accepted.
    expect(await provider.verifyWebhook(token({ at: later(6) }), body, later(6))).toBe(true);
    expect(calls).toHaveLength(2);
  });

  test("made-up key ids are rationed, without shutting out a key already trusted", async () => {
    // The real key, then exactly as many refusals as the ration lets through, then the
    // real key again when it is refreshed.
    const rationed = 4 + 30 * 5;
    const { provider, calls } = verifier([
      found,
      ...Array.from({ length: rationed }, () => unknown),
      found,
    ]);
    expect(await provider.verifyWebhook(token(), body, NOW)).toBe(true);
    for (let n = 0; n < 100; n++) {
      expect(await provider.verifyWebhook(token({ kid: kidNumber(n) }), body, NOW)).toBe(false);
    }
    // One for the real key, then only a handful for the flood.
    expect(calls).toHaveLength(5);
    expect(await provider.verifyWebhook(token(), body, NOW)).toBe(true);

    // The flood goes on for half an hour: the work stays bounded and the real key survives.
    for (let minute = 1; minute <= 30; minute++) {
      for (let n = 0; n < 10; n++) {
        const kid = kidNumber(minute * 100 + n);
        const at = later(minute);
        expect(await provider.verifyWebhook(token({ kid, at }), body, at)).toBe(false);
      }
    }
    expect(calls).toHaveLength(1 + rationed);
    // Refreshing the trusted key is outside the ration, and is the only extra request.
    expect(await provider.verifyWebhook(token({ at: later(30) }), body, later(30))).toBe(true);
    expect(calls).toHaveLength(2 + rationed);
    expect(calls.at(-1)?.body.key_id).toBe(KID);
  });

  test("the body says which connection it is about", () => {
    expect(plaidWebhookItemId(body)).toBe("item-1");
    expect(plaidWebhookItemId("{}")).toBeNull();
    expect(plaidWebhookItemId("not json")).toBeNull();
  });
});
