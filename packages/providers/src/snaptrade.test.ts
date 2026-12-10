import { createHmac } from "node:crypto";
import { describe, expect, test } from "vitest";
import {
  canonicalJson,
  createSnapTradeProvider,
  mapSnapTradeAccount,
  mapSnapTradeCash,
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
    // A reply with no body at all, as a delete gives.
    if (body === null) return Promise.resolve(new Response(null, { status }));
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
      "GET /accounts/all": [{ results: [] }],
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

  test("brokerage type codes are whole words, whatever joins them", () => {
    expect(registeredTypeFrom("FRESP")).toBe("resp");
    expect(registeredTypeFrom("ca_tfsa")).toBe("tfsa");
    expect(registeredTypeFrom("Tax-Free Savings Account")).toBe("tfsa");
    expect(registeredTypeFrom("SRRSP")).toBe("rrsp");
    for (const code of ["LRRSP", "LRSP", "RIF", "RRIF", "SRIF", "LRIF", "PRIF", "LIF", "RDSP"]) {
      expect(registeredTypeFrom(code)).toBe("other");
    }
    // A code inside a longer word is not that code.
    expect(registeredTypeFrom("Respite fund")).toBe("none");
    expect(registeredTypeFrom("PRESPLIT")).toBe("none");
  });

  test("locked-in plans are not RRSPs, wherever the words fall", () => {
    expect(registeredTypeFrom("Locked-in RRSP")).toBe("other");
    expect(registeredTypeFrom("RRSP (locked in)")).toBe("other");
    expect(registeredTypeFrom("Locked-in Retirement Savings Plan")).toBe("other");
  });

  test("the brokerage's type decides; the name is used only when the type says nothing", () => {
    expect(registeredTypeFrom("RRSP", "RRSP (old TFSA money)")).toBe("rrsp");
    expect(registeredTypeFrom("RRSP", "My TFSA")).toBe("rrsp");
    expect(registeredTypeFrom("Margin", "First home down payment")).toBe("none");
    expect(registeredTypeFrom("Margin", "First Home Savings Account")).toBe("fhsa");
    expect(registeredTypeFrom(null, "RRSP (old TFSA money)")).toBe("rrsp");
    expect(registeredTypeFrom("Individual", "Questrade TFSA")).toBe("tfsa");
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

  test("an account with no balance is left out, not recorded as zero", () => {
    expect(mapSnapTradeAccount({ id: "a1", balance: { total: null } }, TODAY)).toBeNull();
    expect(mapSnapTradeAccount({ id: "a1", name: "Questrade TFSA" }, TODAY)).toBeNull();
    expect(
      mapSnapTradeAccount({ id: "a1", balance: { total: { amount: "", currency: "CAD" } } }, TODAY),
    ).toBeNull();
    // A total that is missing falls back to the net value.
    expect(
      mapSnapTradeAccount(
        { id: "a1", balance: { total: { amount: null } }, net_value: { amount: 12.34 } },
        TODAY,
      ),
    ).toMatchObject({ balance: 1234 });
    // A real zero is still a balance.
    expect(
      mapSnapTradeAccount({ id: "a1", balance: { total: { amount: 0, currency: "CAD" } } }, TODAY),
    ).toMatchObject({ balance: 0 });
  });

  test("a position with no price or quantity is left out, not valued at zero", () => {
    const symbol = { symbol: { symbol: "XEQT" } };
    expect(mapSnapTradePosition({ symbol, units: 520, price: null }, "a1", TODAY)).toBeNull();
    expect(mapSnapTradePosition({ symbol, units: 520 }, "a1", TODAY)).toBeNull();
    expect(mapSnapTradePosition({ symbol, price: 36 }, "a1", TODAY)).toBeNull();
    expect(
      mapSnapTradePosition({ symbol, units: null, fractional_units: 0.5, price: 36 }, "a1", TODAY),
    ).toMatchObject({ quantity: 0.5, value: 1800 });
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

  test("an account in the current shape: display name, net value and top-level type", () => {
    const current = {
      kind: "account",
      id: "11111111-1111-4111-8111-111111111111",
      connection_id: "auth-1",
      status: "open",
      display_name: "Maple Self-Directed",
      masked_account_number: "***4321",
      institution_account_id: "inst-acct-1",
      institution_id: "inst-1",
      opening_date: "2021-03-01",
      funding_date: null,
      sync_status: { holdings: { initial_sync_completed: true } },
      raw_type: "TFSA",
      cash_or_margin: "cash",
      is_paper: false,
      net_value: { amount: "24310.55", currency: "CAD" },
    };
    expect(mapSnapTradeAccount(current, TODAY, "Maple Brokerage")).toEqual({
      providerAccountId: "11111111-1111-4111-8111-111111111111",
      name: "Maple Self-Directed",
      type: "investment",
      registeredType: "tfsa",
      currency: "CAD",
      balance: 2431055,
      balanceAsOf: TODAY,
    });
    // No type code: the display name still says what the account is.
    expect(
      mapSnapTradeAccount({ ...current, raw_type: null, display_name: "Spousal RRSP" }, TODAY),
    ).toMatchObject({ name: "Spousal RRSP", registeredType: "rrsp" });
    // No net value yet: left out, not zero.
    expect(mapSnapTradeAccount({ ...current, net_value: null }, TODAY)).toBeNull();
  });

  test("an account the brokerage gave no name is named after the brokerage", () => {
    const unnamed = {
      id: "a1",
      connection_id: "auth-1",
      display_name: null,
      masked_account_number: "***4321",
      raw_type: "FHSA",
      net_value: { amount: "10.00", currency: "CAD" },
    };
    expect(mapSnapTradeAccount(unnamed, TODAY, "Maple Brokerage")).toMatchObject({
      name: "Maple Brokerage ***4321",
      registeredType: "fhsa",
    });
    expect(mapSnapTradeAccount(unnamed, TODAY)).toMatchObject({
      name: "Brokerage account ***4321",
    });
    expect(
      mapSnapTradeAccount({ ...unnamed, masked_account_number: null }, TODAY, "Maple Brokerage"),
    ).toMatchObject({ name: "Maple Brokerage" });
    // A name that is there is used as it is, without the number.
    expect(
      mapSnapTradeAccount({ ...unnamed, display_name: "Margin" }, TODAY, "Maple Brokerage"),
    ).toMatchObject({ name: "Margin" });
    // The brokerage's name is not read for the registered kind.
    expect(mapSnapTradeAccount({ ...unnamed, raw_type: null }, TODAY, "TFSA Direct")).toMatchObject(
      { registeredType: "none" },
    );
  });

  test("money is worked out from the decimal digits, not in floating point", () => {
    const position = (units: unknown, price: unknown) =>
      mapSnapTradePosition({ instrument: { symbol: "ABC" }, units, price }, "a1", TODAY)?.value;
    // 1.15 x 3 is 3.4499999999999997 in floating point, which would round down.
    expect(position("1.15", "3")).toBe(345);
    expect(position("0.1", "0.35")).toBe(4);
    expect(position("3", "1.005")).toBe(302);
    expect(position("1234567.891", "1000.01")).toBe(123458023668);
    expect(position(1.15, 3)).toBe(345);
    expect(position("1e2", "2.5")).toBe(25000);
    expect(position("abc", "3")).toBeUndefined();
    expect(position("", "3")).toBeUndefined();
    expect(position("1,000", "3")).toBeUndefined();
    expect(
      mapSnapTradeAccount({ id: "a1", net_value: { amount: "1.005", currency: "CAD" } }, TODAY),
    ).toMatchObject({ balance: 101 });
    expect(
      mapSnapTradeAccount({ id: "a1", net_value: { amount: "-250.10", currency: "CAD" } }, TODAY),
    ).toMatchObject({ balance: -25010 });
  });

  test("a position in the current shape; a short one keeps its sign", () => {
    const current = {
      instrument: {
        symbol: "XEQT",
        description: "iShares Core Equity ETF Portfolio",
        currency: "CAD",
      },
      units: "520",
      price: "36.00",
      currency: "CAD",
      cost_basis: "31.2500",
      cash_equivalent: false,
    };
    expect(mapSnapTradePosition(current, "a1", TODAY)).toEqual({
      providerAccountId: "a1",
      symbol: "XEQT",
      name: "iShares Core Equity ETF Portfolio",
      quantity: 520,
      value: 1872000,
      currency: "CAD",
      asOf: TODAY,
    });
    expect(mapSnapTradePosition({ ...current, units: "-10.5" }, "a1", TODAY)).toMatchObject({
      quantity: -10.5,
      value: -37800,
    });
    expect(mapSnapTradePosition({ ...current, units: null }, "a1", TODAY)).toBeNull();
    expect(mapSnapTradePosition({ ...current, price: null }, "a1", TODAY)).toBeNull();
    // The position's own currency is the one its price is in.
    expect(mapSnapTradePosition({ ...current, currency: "USD" }, "a1", TODAY)).toMatchObject({
      currency: "USD",
    });
  });

  test("cash becomes one row per currency, in the shapes Warren recognises", () => {
    const usd = {
      providerAccountId: "a1",
      symbol: "USD",
      name: "Cash",
      quantity: 850,
      value: 85000,
      currency: "USD",
      asOf: TODAY,
    };
    // A bare list, the currency as an object or as its code.
    expect(
      mapSnapTradeCash(
        [
          { currency: { id: "x", code: "USD", name: "US Dollar" }, cash: 850, buying_power: 1700 },
          { currency: "cad", cash: "12.345" },
        ],
        "a1",
        TODAY,
      ),
    ).toEqual([usd, { ...usd, symbol: "CAD", currency: "CAD", quantity: 12.345, value: 1235 }]);
    // An object holding a cash list beside figures that are not cash.
    expect(
      mapSnapTradeCash(
        {
          total_value: { amount: "9999.00", currency: "CAD" },
          buying_power: [{ currency: "USD", amount: "1700.00" }],
          cash: [{ currency: "USD", amount: "850.00" }],
        },
        "a1",
        TODAY,
      ),
    ).toEqual([usd]);
    expect(mapSnapTradeCash({ results: [{ currency: "USD", cash: "850" }] }, "a1", TODAY)).toEqual([
      usd,
    ]);
    expect(
      mapSnapTradeCash({ balances: [{ cash: { amount: "850", currency: "USD" } }] }, "a1", TODAY),
    ).toEqual([usd]);
    // Money owed on margin stays negative; nothing at all is not a row.
    expect(
      mapSnapTradeCash(
        [
          { currency: "CAD", cash: "-40.10" },
          { currency: "USD", cash: "0.00" },
        ],
        "a1",
        TODAY,
      ),
    ).toMatchObject([{ symbol: "CAD", value: -4010 }]);
  });

  test("a cash reply Warren does not recognise gives no rows, never a guess", () => {
    for (const unknown of [
      null,
      "850",
      {},
      { total: { amount: "9999.00", currency: "CAD" } },
      { cash: "850.00" },
      { cash: { amount: "850.00", currency: "USD" } },
      // Outside a list called cash, a bare amount could be anything.
      { results: [{ currency: "USD", amount: "850.00" }] },
      [{ currency: "USD", buying_power: "1700" }],
      [{ currency: "USD", cash: null }],
      [{ currency: "US dollars", cash: "850" }],
      [{ cash: "850" }],
      // The same currency twice: which one is right is not known.
      [
        { currency: "USD", cash: "850" },
        { currency: "USD", cash: "900" },
      ],
    ]) {
      expect(mapSnapTradeCash(unknown, "a1", TODAY)).toEqual([]);
    }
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

  const known = { externalUserId: "warren-user-1", secret: "user-secret-test" };
  const portal = { redirectURI: "https://app.snaptrade.com/x" };
  const exists = { status: 400, body: { detail: "User already exists", code: "1010" } };

  test("a disconnected connection gets a fresh sign-in, not a reconnect of a deleted one", async () => {
    const { provider, calls } = fakeSnapTrade({ "POST /snapTrade/login": [portal] }, known);
    expect(await provider.beginConnect("user-1", { ...conn, accessToken: null })).toEqual({
      kind: "redirect",
      value: "https://app.snaptrade.com/x",
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.body).not.toHaveProperty("reconnect");
  });

  test("when SnapTrade no longer has the connection, signing in again opens a fresh one", async () => {
    const { provider, calls } = fakeSnapTrade(
      {
        "POST /snapTrade/login": [
          { status: 404, body: { detail: "Not found", code: "1011" } },
          portal,
        ],
      },
      known,
    );
    expect(await provider.beginConnect("user-1", conn)).toMatchObject({ kind: "redirect" });
    expect(calls[0]?.body).toMatchObject({ reconnect: "auth-1" });
    expect(calls[1]?.body).not.toHaveProperty("reconnect");
    // Other failures are not retried as a new connection.
    const down = fakeSnapTrade({ "POST /snapTrade/login": [{ status: 503, body: {} }] }, known);
    await expect(down.provider.beginConnect("user-1", conn)).rejects.toMatchObject({
      kind: "temporary",
    });
    expect(down.calls).toHaveLength(1);
  });

  test("a user registered earlier whose secret was never saved is removed and registered again", async () => {
    const { provider, calls, saved } = fakeSnapTrade({
      "POST /snapTrade/registerUser": [
        exists,
        { userId: "warren-user-1", userSecret: "user-secret-test" },
      ],
      "DELETE /snapTrade/deleteUser": [{ status: "deleted", userId: "warren-user-1" }],
      "POST /snapTrade/login": [portal],
    });
    expect(await provider.beginConnect("user-1")).toMatchObject({ kind: "redirect" });
    expect(calls.map((call) => `${call.method} ${call.path}`)).toEqual([
      "POST /snapTrade/registerUser",
      "DELETE /snapTrade/deleteUser",
      "POST /snapTrade/registerUser",
      "POST /snapTrade/login",
    ]);
    // The delete names the user in the query, signed, with no secret.
    expect(calls[1]?.query.get("userId")).toBe("warren-user-1");
    expect(calls[1]?.query.has("userSecret")).toBe(false);
    expect(calls[1]?.signature).toBe(
      signSnapTradeRequest(
        KEY,
        "/snapTrade/deleteUser",
        calls[1]?.query.toString() ?? "",
        undefined,
      ),
    );
    expect(saved).toEqual([known]);
  });

  test("while SnapTrade is still removing the old user, a new id is registered", async () => {
    const { provider, calls, saved } = fakeSnapTrade({
      "POST /snapTrade/registerUser": [exists, exists, { userSecret: "user-secret-test" }],
      "DELETE /snapTrade/deleteUser": [{ status: "deleted" }],
      "POST /snapTrade/login": [portal],
    });
    await provider.beginConnect("user-1");
    const id = (calls[3]?.body as { userId: string }).userId;
    expect(id).toMatch(/^warren-user-1-[0-9a-f]{8}$/);
    expect(saved).toEqual([{ externalUserId: id, secret: "user-secret-test" }]);
    expect(calls[4]?.query.get("userId")).toBe(id);
  });

  test("a rejected signature while registering does not delete anything", async () => {
    const { provider, calls } = fakeSnapTrade({
      "POST /snapTrade/registerUser": [
        { status: 401, body: { detail: "Unable to verify signature sent", code: "1076" } },
      ],
    });
    await expect(provider.beginConnect("user-1")).rejects.toMatchObject({
      kind: "temporary",
      code: "CONFIG_1076",
    });
    expect(calls).toHaveLength(1);
  });

  test("a lost user record is rebuilt from the connection being signed in to again", async () => {
    const { provider, calls, saved } = fakeSnapTrade({ "POST /snapTrade/login": [portal] });
    await provider.beginConnect("user-1", conn);
    expect(saved).toEqual([known]);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.body).toMatchObject({ reconnect: "auth-1" });
  });

  test("two first connections at once register one user", async () => {
    const { provider, calls, saved } = fakeSnapTrade({
      "POST /snapTrade/registerUser": [{ userId: "warren-user-1", userSecret: "user-secret-test" }],
      "POST /snapTrade/login": [portal, portal],
    });
    await Promise.all([provider.beginConnect("user-1"), provider.beginConnect("user-1")]);
    expect(calls.filter((call) => call.path === "/snapTrade/registerUser")).toHaveLength(1);
    expect(saved).toEqual([known]);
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

  // The same three accounts as SnapTrade sends them now.
  const current = {
    results: [
      {
        id: "a1",
        connection_id: "auth-1",
        display_name: "Maple TFSA",
        masked_account_number: "***0001",
        raw_type: "TFSA",
        net_value: { amount: "100.00", currency: "CAD" },
      },
      {
        id: "a2",
        connection_id: "auth-1",
        display_name: null,
        masked_account_number: "***0002",
        raw_type: "Margin",
        net_value: { amount: "50.00", currency: "USD" },
      },
      {
        id: "b1",
        connection_id: "auth-other",
        display_name: "Elsewhere",
        raw_type: "RRSP",
        net_value: { amount: "9.00", currency: "CAD" },
      },
    ],
  };
  const healthy = {
    id: "auth-1",
    name: "Connection-1",
    type: "read",
    disabled: false,
    disabled_date: null,
    brokerage: { id: "br-1", slug: "MAPLE", name: "Maple", display_name: "Maple Brokerage" },
  };
  const noCash = { status: 404, body: { detail: "Not found", code: "1011" } };
  const paths = (calls: Call[]) => calls.map((call) => `${call.method} ${call.path}`);

  test("only this connection's accounts are returned", async () => {
    const { provider, calls } = fakeSnapTrade({
      "GET /authorizations/auth-1": [healthy],
      "GET /accounts/all": [current],
    });
    expect(
      (await provider.fetchAccounts(conn)).map((a) => [
        a.providerAccountId,
        a.name,
        a.registeredType,
        a.balance,
        a.currency,
      ]),
    ).toEqual([
      ["a1", "Maple TFSA", "tfsa", 10000, "CAD"],
      ["a2", "Maple Brokerage ***0002", "none", 5000, "USD"],
    ]);
    // Only addresses SnapTrade still serves.
    expect(paths(calls)).toEqual(["GET /authorizations/auth-1", "GET /accounts/all"]);
  });

  test("accounts in the older shape, sent as a bare list, are still read", async () => {
    const { provider } = fakeSnapTrade({
      "GET /authorizations/auth-1": [{ id: "auth-1", disabled: false }],
      "GET /accounts/all": [accounts],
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

  test("holdings per account, with its cash; empty positions are dropped", async () => {
    const { provider, calls } = fakeSnapTrade({
      "GET /accounts/all": [current],
      "GET /accounts/a1/positions/all": [
        {
          results: [
            {
              instrument: { symbol: "XEQT", description: "ETF", currency: "CAD" },
              units: "10",
              price: "30.00",
              currency: "CAD",
              cost_basis: "28.10",
              cash_equivalent: false,
            },
            { instrument: { symbol: "SOLD" }, units: "0", price: "5.00", currency: "CAD" },
            { instrument: { symbol: "SHRT" }, units: "-2", price: "5.00", currency: "CAD" },
          ],
          data_freshness: { as_of: "2026-12-10T14:00:00Z" },
        },
      ],
      "GET /accounts/a1/balances/v2": [[{ currency: { code: "CAD" }, cash: "12.50" }]],
      "GET /accounts/a2/positions/all": [
        {
          results: [
            {
              instrument: { symbol: "VTI", description: "ETF", currency: "USD" },
              units: "2",
              price: "100",
              currency: "USD",
            },
          ],
        },
      ],
      "GET /accounts/a2/balances/v2": [{ cash: [{ currency: "USD", amount: "850.00" }] }],
    });
    expect(
      (await provider.fetchHoldings?.(conn))?.map((h) => [
        h.providerAccountId,
        h.symbol,
        h.name,
        h.quantity,
        h.value,
        h.currency,
      ]),
    ).toEqual([
      ["a1", "XEQT", "ETF", 10, 30000, "CAD"],
      ["a1", "SHRT", "SHRT", -2, -1000, "CAD"],
      ["a1", "CAD", "Cash", 12.5, 1250, "CAD"],
      ["a2", "VTI", "ETF", 2, 20000, "USD"],
      ["a2", "USD", "Cash", 850, 85000, "USD"],
    ]);
    expect(paths(calls)).toEqual([
      "GET /accounts/all",
      "GET /accounts/a1/positions/all",
      "GET /accounts/a1/balances/v2",
      "GET /accounts/a2/positions/all",
      "GET /accounts/a2/balances/v2",
    ]);
  });

  test("positions in the older shape, sent as a bare list, are still read", async () => {
    const { provider } = fakeSnapTrade({
      "GET /accounts/all": [accounts],
      "GET /accounts/a1/positions/all": [
        [
          {
            symbol: { symbol: { symbol: "XEQT", description: "ETF", currency: { code: "CAD" } } },
            units: 10,
            price: 30,
          },
          { symbol: { symbol: { symbol: "SOLD" } }, units: 0, price: 5 },
        ],
      ],
      "GET /accounts/a1/balances/v2": [noCash],
      "GET /accounts/a2/positions/all": [{ positions: [] }],
      "GET /accounts/a2/balances/v2": [noCash],
    });
    expect(
      (await provider.fetchHoldings?.(conn))?.map((h) => [
        h.providerAccountId,
        h.symbol,
        h.value,
        h.currency,
      ]),
    ).toEqual([["a1", "XEQT", 30000, "CAD"]]);
  });

  test("when cash cannot be read, the positions are still returned", async () => {
    const position = {
      results: [{ instrument: { symbol: "XEQT" }, units: "10", price: "30", currency: "CAD" }],
    };
    for (const cash of [
      noCash,
      { status: 410, body: { detail: "This endpoint is no longer available for your account" } },
      { status: 400, body: { detail: "Bad request" } },
      { total: { amount: "9999.00", currency: "CAD" } },
      { status: 200, body: null },
    ]) {
      const { provider } = fakeSnapTrade({
        "GET /accounts/all": [{ results: [current.results[0]] }],
        "GET /accounts/a1/positions/all": [position],
        "GET /accounts/a1/balances/v2": [cash],
      });
      expect((await provider.fetchHoldings?.(conn))?.map((h) => h.symbol)).toEqual(["XEQT"]);
    }
    // Trouble that is not about cash is still reported.
    for (const [status, kind] of [
      [503, "temporary"],
      [429, "temporary"],
      [402, "auth"],
    ] as const) {
      const { provider } = fakeSnapTrade({
        "GET /accounts/all": [{ results: [current.results[0]] }],
        "GET /accounts/a1/positions/all": [position],
        "GET /accounts/a1/balances/v2": [{ status, body: {} }],
      });
      await expect(provider.fetchHoldings?.(conn)).rejects.toMatchObject({ kind });
    }
  });

  test("an address SnapTrade has retired is said plainly, and is not a sign-in problem", async () => {
    const retired = {
      status: 410,
      body: { detail: "This endpoint is no longer available for your account", code: "1234" },
    };
    const reason = "SnapTrade has retired the address Warren used. Warren needs an update.";
    const listing = fakeSnapTrade({
      "GET /authorizations/auth-1": [healthy],
      "GET /accounts/all": [retired],
    });
    const error = (await listing.provider.fetchAccounts(conn).catch((e: unknown) => e)) as Error;
    expect(error).toMatchObject({ kind: "temporary", code: "ENDPOINT_RETIRED", reason });
    expect(error.message).not.toMatch(/sign in|connect again|try again/i);
    const positions = fakeSnapTrade({
      "GET /accounts/all": [current],
      "GET /accounts/a1/positions/all": [retired],
    });
    await expect(positions.provider.fetchHoldings?.(conn)).rejects.toMatchObject({
      code: "ENDPOINT_RETIRED",
      reason,
    });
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

  test("an account with no balance yet is left out of the sync", async () => {
    const { provider } = fakeSnapTrade({
      "GET /authorizations/auth-1": [{ id: "auth-1", disabled: false }],
      "GET /accounts/all": [
        {
          results: [
            { id: "a1", connection_id: "auth-1", display_name: "Maple TFSA", net_value: null },
            { id: "a0", brokerage_authorization: "auth-1", balance: { total: null } },
            current.results[1],
          ],
        },
      ],
    });
    expect((await provider.fetchAccounts(conn)).map((a) => a.providerAccountId)).toEqual(["a2"]);
  });

  test("a holding with no price is left out", async () => {
    const { provider } = fakeSnapTrade({
      "GET /accounts/all": [[accounts[0]]],
      "GET /accounts/a1/positions/all": [
        [
          { symbol: { symbol: { symbol: "XEQT" } }, units: 10, price: 30 },
          { symbol: { symbol: { symbol: "NOQUOTE" } }, units: 4, price: null },
          { instrument: { symbol: "NOUNITS" }, units: null, price: "4.00" },
        ],
      ],
      "GET /accounts/a1/balances/v2": [noCash],
    });
    expect((await provider.fetchHoldings?.(conn))?.map((h) => h.symbol)).toEqual(["XEQT"]);
  });

  test("a connection SnapTrade no longer has needs connecting again, not another try", async () => {
    const gone = { status: 404, body: { detail: "Not found", code: "1011" } };
    const { provider } = fakeSnapTrade({ "GET /authorizations/auth-1": [gone] });
    const error = (await provider.fetchAccounts(conn).catch((e: unknown) => e)) as Error;
    expect(error).toMatchObject({ kind: "auth", code: "1011" });
    expect(error.message).toBe("This brokerage connection no longer exists. Connect it again.");
    const holdings = fakeSnapTrade({
      "GET /accounts/all": [[accounts[0]]],
      "GET /accounts/a1/positions/all": [gone],
    });
    await expect(holdings.provider.fetchHoldings?.(conn)).rejects.toMatchObject({ kind: "auth" });
  });

  test("a rejected signature or clock is Warren's set-up, not the user's brokerage", async () => {
    const failing = (status: number, body: unknown) =>
      fakeSnapTrade({ "GET /authorizations/auth-1": [{ status, body }] })
        .provider.fetchAccounts(conn)
        .catch((e: unknown) => e as Error & { kind: string; code: string });
    for (const body of [
      { detail: "Unable to verify signature sent", code: "1076" },
      { detail: "Invalid timestamp", code: 1077 },
      { detail: "Unable to verify signature sent user-secret-test" },
    ]) {
      const error = (await failing(401, body)) as Error & { kind: string; code: string };
      expect(error.kind).toBe("temporary");
      expect(error.code).toMatch(/^CONFIG_/);
      expect(error.message).not.toMatch(/sign in|connect again|user-secret-test/i);
    }
    // A reply about the user is still theirs to fix.
    expect(
      await failing(401, { detail: "Invalid userID or userSecret provided", code: "1083" }),
    ).toMatchObject({ kind: "auth" });
    expect(await failing(403, {})).toMatchObject({ kind: "auth" });
  });

  test("other refusals do not promise that trying again will help", async () => {
    const { provider } = fakeSnapTrade({
      "GET /authorizations/auth-1": [
        { status: 400, body: { detail: "user-secret-test", code: "x y" } },
      ],
    });
    const error = (await provider.fetchAccounts(conn).catch((e: unknown) => e)) as Error & {
      code: string;
    };
    expect(error).toMatchObject({ kind: "temporary", code: "HTTP_400" });
    expect(error.message).not.toMatch(/try again|user-secret-test/);
  });

  test("errors: disabled and refused mean sign in again; throttling and outages are retried", async () => {
    const failing = (status: number, body: unknown) =>
      fakeSnapTrade({ "GET /authorizations/auth-1": [{ status, body }] })
        .provider.fetchAccounts(conn)
        .catch((e: unknown) => e);
    expect(await failing(402, { code: "3003" })).toMatchObject({ kind: "auth" });
    expect(await failing(401, { detail: "refused user-secret-test" })).toMatchObject({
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

describe("disconnecting", () => {
  test("deletes the connection; an empty 204 reply is success", async () => {
    const { provider, calls } = fakeSnapTrade({
      "DELETE /connection/auth-1": [{ status: 204, body: null }],
    });
    await expect(provider.remove(conn)).resolves.toBeUndefined();
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ method: "DELETE", path: "/connection/auth-1" });
    expect(calls[0]?.query.get("userId")).toBe("warren-user-1");
    expect(calls[0]?.signature).toBe(
      signSnapTradeRequest(KEY, "/connection/auth-1", calls[0]?.query.toString() ?? "", undefined),
    );
  });

  test("a reply with a body, and one already removed, also count as done", async () => {
    const ok = fakeSnapTrade({
      "DELETE /connection/auth-1": [
        { detail: "Connection queued for deletion", connection_id: "auth-1" },
      ],
    });
    await expect(ok.provider.remove(conn)).resolves.toBeUndefined();
    const gone = fakeSnapTrade({
      "DELETE /connection/auth-1": [{ status: 404, body: { code: "1011" } }],
    });
    await expect(gone.provider.remove(conn)).resolves.toBeUndefined();
  });

  test("when SnapTrade could not be told, the caller hears about it", async () => {
    const down = fakeSnapTrade({ "DELETE /connection/auth-1": [{ status: 503, body: {} }] });
    await expect(down.provider.remove(conn)).rejects.toMatchObject({ kind: "temporary" });
    const unsigned = fakeSnapTrade({
      "DELETE /connection/auth-1": [
        { status: 401, body: { detail: "Unable to verify signature sent", code: "1076" } },
      ],
    });
    await expect(unsigned.provider.remove(conn)).rejects.toMatchObject({ kind: "temporary" });
  });

  test("nothing is asked of SnapTrade for a connection with no token or no id", async () => {
    const { provider, calls } = fakeSnapTrade({});
    await provider.remove({ ...conn, accessToken: null });
    await provider.remove({ ...conn, providerItemId: null });
    expect(calls).toHaveLength(0);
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
