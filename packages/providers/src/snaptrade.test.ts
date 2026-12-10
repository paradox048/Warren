import { createHmac } from "node:crypto";
import { describe, expect, test } from "vitest";
import {
  canonicalJson,
  createSnapTradeProvider,
  mapSnapTradeAccount,
  mapSnapTradePosition,
  registeredTypeFrom,
  signSnapTradeRequest,
  snapTradeWebhookConnectionId,
  type SnapTradeUser,
} from "./snaptrade";

const TODAY = "2026-12-10";
const NOW = new Date("2026-12-10T15:00:00Z");
const KEY = "consumer-key-test";
const token = JSON.stringify({ u: "warren-user-1", s: "user-secret-test" });
const conn = { connectionId: "c1", providerItemId: "auth-1", accessToken: token };

type Call = {
  method: string;
  path: string;
  query: URLSearchParams;
  signature: string | null;
  body: unknown;
};

function fakeSnapTrade(
  answers: Record<string, (unknown | { status: number; body: unknown })[]>,
  stored: SnapTradeUser | null = null,
) {
  const calls: Call[] = [];
  const saved: SnapTradeUser[] = [];
  let user = stored;
  const fetchFn = ((url: string, init: RequestInit) => {
    const parsed = new URL(url);
    const key = `${init.method} ${parsed.pathname}`;
    calls.push({
      method: String(init.method),
      path: parsed.pathname,
      query: parsed.searchParams,
      signature: new Headers(init.headers).get("Signature"),
      body: init.body ? JSON.parse(String(init.body)) : undefined,
    });
    const next = answers[key]?.shift();
    if (next === undefined) throw new Error(`No answer queued for ${key}`);
    const failed = typeof next === "object" && next !== null && "status" in next && "body" in next;
    const { status, body } = failed
      ? (next as { status: number; body: unknown })
      : { status: 200, body: next };
    return Promise.resolve(new Response(JSON.stringify(body), { status }));
  }) as unknown as typeof fetch;
  const provider = createSnapTradeProvider({
    clientId: "client-test",
    consumerKey: KEY,
    redirectUrl: "http://localhost:3000/accounts/connected",
    fetch: fetchFn,
    today: () => TODAY,
    now: () => NOW,
    users: {
      get: () => Promise.resolve(user),
      save: (_id, value) => {
        user = value;
        saved.push(value);
        return Promise.resolve();
      },
    },
  });
  return { provider, calls, saved };
}

describe("request signing", () => {
  test("keys are sorted at every level, with no spaces", () => {
    expect(canonicalJson({ b: 1, a: { d: [2, { z: 1, y: null }], c: "x" } })).toBe(
      '{"a":{"c":"x","d":[2,{"y":null,"z":1}]},"b":1}',
    );
  });

  test("matches the example in SnapTrade's documentation", () => {
    const query = "clientId=YOUR_CLIENT_ID&timestamp=1715123456";
    const signed =
      '{"content":{"substring":"AAPL"},"path":"/symbols","query":"clientId=YOUR_CLIENT_ID&timestamp=1715123456"}';
    expect(canonicalJson({ content: { substring: "AAPL" }, path: "/symbols", query })).toBe(signed);
    expect(signSnapTradeRequest(KEY, "/symbols", query, { substring: "AAPL" })).toBe(
      createHmac("sha256", KEY).update(signed).digest("base64"),
    );
    // No body is signed as null.
    expect(signSnapTradeRequest(KEY, "/accounts", query, undefined)).toBe(
      createHmac("sha256", KEY)
        .update(`{"content":null,"path":"/accounts","query":"${query}"}`)
        .digest("base64"),
    );
  });

  test("every request carries the signature for exactly what was sent", async () => {
    const { provider, calls } = fakeSnapTrade({
      "GET /authorizations/auth-1": [{ id: "auth-1", disabled: false }],
      "GET /accounts": [[]],
    });
    await provider.fetchAccounts(conn);
    for (const call of calls) {
      expect(call.query.get("clientId")).toBe("client-test");
      expect(call.query.get("timestamp")).toBe(String(NOW.getTime() / 1000));
      expect(call.query.get("userId")).toBe("warren-user-1");
      expect(call.signature).toBe(
        signSnapTradeRequest(KEY, call.path, call.query.toString(), call.body),
      );
    }
  });
});

describe("mapping", () => {
  test("registered kinds are read from the brokerage's labels", () => {
    expect(registeredTypeFrom("TFSA")).toBe("tfsa");
    expect(registeredTypeFrom("Individual TFSA", null)).toBe("tfsa");
    expect(registeredTypeFrom("Self-directed RRSP")).toBe("rrsp");
    expect(registeredTypeFrom("Spousal RRSP")).toBe("rrsp");
    expect(registeredTypeFrom("FHSA")).toBe("fhsa");
    expect(registeredTypeFrom("Family RESP")).toBe("resp");
    expect(registeredTypeFrom("LIRA")).toBe("other");
    expect(registeredTypeFrom("Margin")).toBe("none");
    expect(registeredTypeFrom("Cash", "Questrade Margin (USD)")).toBe("none");
  });

  test("accounts in both of SnapTrade's shapes", () => {
    expect(
      mapSnapTradeAccount(
        {
          id: "a1",
          name: "Questrade TFSA",
          raw_type: "TFSA",
          balance: { total: { amount: 24310.55, currency: "CAD" } },
        },
        TODAY,
      ),
    ).toEqual({
      providerAccountId: "a1",
      name: "Questrade TFSA",
      type: "investment",
      registeredType: "tfsa",
      currency: "CAD",
      balance: 2431055,
      balanceAsOf: TODAY,
    });
    expect(
      mapSnapTradeAccount(
        { id: "a2", display_name: "Margin", net_value: { amount: "5120.00", currency: "usd" } },
        TODAY,
      ),
    ).toMatchObject({
      name: "Margin",
      registeredType: "none",
      currency: "USD",
      balance: 512000,
    });
    expect(mapSnapTradeAccount({ name: "no id" }, TODAY)).toBeNull();
  });

  test("positions in both of SnapTrade's shapes", () => {
    const older = {
      symbol: {
        symbol: {
          symbol: "XEQT",
          description: "iShares Core Equity ETF Portfolio",
          currency: { code: "CAD" },
        },
      },
      units: 520,
      price: 36,
    };
    expect(mapSnapTradePosition(older, "a1", TODAY)).toEqual({
      providerAccountId: "a1",
      symbol: "XEQT",
      name: "iShares Core Equity ETF Portfolio",
      quantity: 520,
      value: 1872000,
      currency: "CAD",
      asOf: TODAY,
    });
    const newer = {
      instrument: {
        kind: "etf",
        symbol: "VTI",
        description: "Vanguard Total Stock Market ETF",
        currency: "USD",
      },
      units: "14.5",
      price: "294.48",
    };
    expect(mapSnapTradePosition(newer, "a2", TODAY)).toMatchObject({
      symbol: "VTI",
      quantity: 14.5,
      value: 426996,
      currency: "USD",
    });
    expect(mapSnapTradePosition({ units: 1, price: 1 }, "a1", TODAY)).toBeNull();
  });
});

describe("connecting", () => {
  test("the first connection registers a SnapTrade user and keeps its secret", async () => {
    const { provider, calls, saved } = fakeSnapTrade({
      "POST /snapTrade/registerUser": [{ userId: "warren-user-1", userSecret: "user-secret-test" }],
      "POST /snapTrade/login": [
        { redirectURI: "https://app.snaptrade.com/snapTrade/redeemToken?token=t" },
      ],
    });
    expect(await provider.beginConnect("user-1")).toEqual({
      kind: "redirect",
      value: "https://app.snaptrade.com/snapTrade/redeemToken?token=t",
    });
    expect(saved).toEqual([{ externalUserId: "warren-user-1", secret: "user-secret-test" }]);
    expect(calls[0]?.body).toEqual({ userId: "warren-user-1" });
    expect(calls[0]?.query.has("userSecret")).toBe(false);
    // Read-only, always.
    expect(calls[1]?.body).toMatchObject({
      connectionType: "read",
      customRedirect: "http://localhost:3000/accounts/connected",
    });
    expect(calls[1]?.body).not.toHaveProperty("reconnect");
  });

  test("a known user is not registered twice, and reconnecting names the connection", async () => {
    const { provider, calls } = fakeSnapTrade(
      { "POST /snapTrade/login": [{ redirectURI: "https://app.snaptrade.com/x" }] },
      { externalUserId: "warren-user-1", secret: "user-secret-test" },
    );
    await provider.beginConnect("user-1", conn);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.body).toMatchObject({ reconnect: "auth-1", connectionType: "read" });
  });

  test("finishing stores the connection id and the brokerage's name", async () => {
    const { provider } = fakeSnapTrade(
      {
        "GET /authorizations/auth-7": [
          { id: "auth-7", disabled: false, brokerage: { name: "Questrade", slug: "QUESTRADE" } },
        ],
      },
      { externalUserId: "warren-user-1", secret: "user-secret-test" },
    );
    expect(await provider.completeConnect("user-1", { authorizationId: "auth-7" })).toEqual({
      institution: "Questrade",
      providerItemId: "auth-7",
      accessToken: token,
    });
    await expect(provider.completeConnect("user-1", {})).rejects.toMatchObject({
      code: "NO_CONNECTION",
    });
  });

  test("a connection that is not this user's cannot be claimed", async () => {
    const { provider } = fakeSnapTrade(
      {
        "GET /authorizations/someone-elses": [
          { status: 404, body: { detail: "Not found", code: "1011" } },
        ],
      },
      { externalUserId: "warren-user-1", secret: "user-secret-test" },
    );
    await expect(
      provider.completeConnect("user-1", { authorizationId: "someone-elses" }),
    ).rejects.toThrow();
  });
});

describe("fetching", () => {
  const accounts = [
    {
      id: "a1",
      brokerage_authorization: "auth-1",
      name: "Questrade TFSA",
      raw_type: "TFSA",
      balance: { total: { amount: 100, currency: "CAD" } },
    },
    {
      id: "a2",
      brokerage_authorization: { id: "auth-1" },
      name: "Margin",
      balance: { total: { amount: 50, currency: "USD" } },
    },
    {
      id: "b1",
      brokerage_authorization: "auth-other",
      name: "Elsewhere",
      balance: { total: { amount: 9, currency: "CAD" } },
    },
  ];

  test("only this connection's accounts are returned", async () => {
    const { provider } = fakeSnapTrade({
      "GET /authorizations/auth-1": [{ id: "auth-1", disabled: false }],
      "GET /accounts": [accounts],
    });
    expect(
      (await provider.fetchAccounts(conn)).map((a) => [
        a.providerAccountId,
        a.registeredType,
        a.balance,
      ]),
    ).toEqual([
      ["a1", "tfsa", 10000],
      ["a2", "none", 5000],
    ]);
  });

  test("a disabled connection asks the user to sign in again", async () => {
    const { provider } = fakeSnapTrade({
      "GET /authorizations/auth-1": [{ id: "auth-1", disabled: true }],
    });
    await expect(provider.fetchAccounts(conn)).rejects.toMatchObject({
      kind: "auth",
      reason: "Your brokerage needs you to sign in again.",
    });
  });

  test("holdings per account; empty positions are dropped", async () => {
    const { provider } = fakeSnapTrade({
      "GET /accounts": [accounts],
      "GET /accounts/a1/positions": [
        [
          {
            symbol: { symbol: { symbol: "XEQT", description: "ETF", currency: { code: "CAD" } } },
            units: 10,
            price: 30,
          },
          { symbol: { symbol: { symbol: "SOLD" } }, units: 0, price: 5 },
        ],
      ],
      "GET /accounts/a2/positions": [
        {
          results: [
            {
              instrument: { symbol: "VTI", description: "ETF", currency: "USD" },
              units: "2",
              price: "100",
            },
          ],
        },
      ],
    });
    expect(
      (await provider.fetchHoldings?.(conn))?.map((h) => [
        h.providerAccountId,
        h.symbol,
        h.value,
        h.currency,
      ]),
    ).toEqual([
      ["a1", "XEQT", 30000, "CAD"],
      ["a2", "VTI", 20000, "USD"],
    ]);
  });

  test("a brokerage contributes no transactions", async () => {
    const { provider, calls } = fakeSnapTrade({});
    expect(await provider.fetchActivity(conn, "kept")).toEqual({
      added: [],
      removed: [],
      cursor: "kept",
      hasMore: false,
    });
    expect(calls).toHaveLength(0);
  });

  test("errors: disabled and refused mean sign in again; throttling and outages are retried", async () => {
    const failing = (status: number, body: unknown) =>
      fakeSnapTrade({ "GET /authorizations/auth-1": [{ status, body }] })
        .provider.fetchAccounts(conn)
        .catch((e: unknown) => e);
    expect(await failing(402, { code: "3003" })).toMatchObject({ kind: "auth" });
    expect(await failing(401, { detail: "bad signature user-secret-test" })).toMatchObject({
      kind: "auth",
    });
    expect(await failing(429, { detail: "throttled", code: "0000" })).toMatchObject({
      kind: "temporary",
    });
    expect(await failing(503, {})).toMatchObject({ kind: "temporary" });
    expect(
      String(((await failing(401, { detail: "user-secret-test" })) as Error).message),
    ).not.toContain("user-secret-test");
    await expect(
      fakeSnapTrade({}).provider.fetchAccounts({ ...conn, accessToken: "not json" }),
    ).rejects.toMatchObject({ kind: "auth", code: "NO_TOKEN" });
  });
});

describe("webhooks", () => {
  const payload = {
    eventType: "ACCOUNT_HOLDINGS_UPDATED",
    userId: "warren-user-1",
    brokerageAuthorizationId: "auth-1",
    eventTimestamp: "2026-12-10T14:59:30+00:00",
    webhookId: "w1",
  };
  const raw = JSON.stringify(payload, null, 1);
  const signatureOf = (textToSign: string, key = KEY) =>
    createHmac("sha256", key).update(textToSign).digest("base64");
  const { provider } = fakeSnapTrade({});

  test("accepts the documented signature over the sorted payload, or over the bytes sent", () => {
    expect(provider.verifyWebhook(signatureOf(canonicalJson(payload)), raw, NOW)).toBe(true);
    expect(provider.verifyWebhook(signatureOf(raw), raw, NOW)).toBe(true);
  });

  test("refuses a wrong key, a changed body, a stale event and a missing signature", () => {
    expect(
      provider.verifyWebhook(signatureOf(canonicalJson(payload), "another-key"), raw, NOW),
    ).toBe(false);
    expect(
      provider.verifyWebhook(
        signatureOf(canonicalJson(payload)),
        raw.replace("auth-1", "auth-2"),
        NOW,
      ),
    ).toBe(false);
    expect(
      provider.verifyWebhook(
        signatureOf(canonicalJson(payload)),
        raw,
        new Date("2026-12-10T15:06:00Z"),
      ),
    ).toBe(false);
    expect(provider.verifyWebhook(null, raw, NOW)).toBe(false);
    expect(provider.verifyWebhook("x", "not json", NOW)).toBe(false);
  });

  test("the body says which connection it is about", () => {
    expect(snapTradeWebhookConnectionId(raw)).toBe("auth-1");
    expect(snapTradeWebhookConnectionId('{"eventType":"USER_REGISTERED"}')).toBeNull();
  });
});
