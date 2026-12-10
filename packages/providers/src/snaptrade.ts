/**
 * SnapTrade adapter: brokerages such as Questrade (plan M9). Talks to SnapTrade's REST
 * API directly. The connection is opened read-only, so nothing here can place a trade.
 *
 * SnapTrade has its own idea of a user: Warren registers one per Warren user and keeps
 * the secret SnapTrade returns. That secret is stored encrypted by the caller and is
 * never logged.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import type { IsoDate, RegisteredType } from "@warren/core";
import {
  ProviderError,
  type ActivityPage,
  type ConnectionRef,
  type ConnectSession,
  type NewConnection,
  type Provider,
  type RawAccount,
  type RawHolding,
} from "./types";

export interface SnapTradeUser {
  /** The id Warren registered with SnapTrade. Opaque: never an email. */
  readonly externalUserId: string;
  readonly secret: string;
}

/** Where the SnapTrade user for each Warren user is kept. The caller encrypts the secret. */
export interface SnapTradeUserStore {
  get(userId: string): Promise<SnapTradeUser | null>;
  save(userId: string, user: SnapTradeUser): Promise<void>;
}

export interface SnapTradeConfig {
  readonly clientId: string;
  readonly consumerKey: string;
  readonly users: SnapTradeUserStore;
  /** Where SnapTrade sends the user after its own sign-in. */
  readonly redirectUrl: string;
  readonly fetch?: typeof fetch;
  readonly today: () => IsoDate;
  readonly now?: () => Date;
}

const HOST = "https://api.snaptrade.com";

/** JSON with keys sorted at every level and no spaces: what SnapTrade signs. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record)
    .filter((key) => record[key] !== undefined)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`)
    .join(",")}}`;
}

/** The Signature header for a request: HMAC-SHA256 over the body, path and query. */
export function signSnapTradeRequest(
  consumerKey: string,
  path: string,
  query: string,
  body: unknown,
): string {
  const content = body === undefined || body === null ? null : body;
  return createHmac("sha256", consumerKey)
    .update(canonicalJson({ content, path, query }))
    .digest("base64");
}

const REGISTERED_PATTERNS: readonly (readonly [RegExp, RegisteredType])[] = [
  [/\bTFSA\b|TAX[- ]FREE SAVINGS/i, "tfsa"],
  [/\bFHSA\b|FIRST HOME/i, "fhsa"],
  [/\bRESP\b|EDUCATION SAVINGS/i, "resp"],
  [/\bS?RRSP\b|\bRSP\b|RETIREMENT SAVINGS/i, "rrsp"],
  [/\bRRIF\b|\bLIRA\b|\bLIF\b|\bLRSP\b|\bRDSP\b|LOCKED[- ]IN/i, "other"],
];

/** The registered kind of a brokerage account, read from the brokerage's own labels. */
export function registeredTypeFrom(...labels: (string | null | undefined)[]): RegisteredType {
  const text = labels.filter(Boolean).join(" ");
  for (const [pattern, type] of REGISTERED_PATTERNS) if (pattern.test(text)) return type;
  return "none";
}

/** A decimal from SnapTrade, which may be a number or a string, as whole cents. */
function toCents(value: unknown): number {
  const amount =
    typeof value === "string" ? Number(value) : typeof value === "number" ? value : NaN;
  return Number.isFinite(amount) ? Math.round(amount * 100) : 0;
}
const toNumber = (value: unknown) => {
  const n = typeof value === "string" ? Number(value) : typeof value === "number" ? value : NaN;
  return Number.isFinite(n) ? n : 0;
};
const text = (value: unknown) => (typeof value === "string" ? value : "");
const record = (value: unknown) =>
  value !== null && typeof value === "object" ? (value as Record<string, unknown>) : {};

/** The connection an account belongs to: SnapTrade sends either its id or the whole object. */
const authorizationOf = (account: Record<string, unknown>) =>
  text(account.brokerage_authorization) ||
  text(record(account.brokerage_authorization).id) ||
  text(account.connection_id);

export function mapSnapTradeAccount(raw: unknown, today: IsoDate): RawAccount | null {
  const account = record(raw);
  const id = text(account.id);
  if (!id) return null;
  const total = record(record(account.balance).total);
  const netValue = record(account.net_value);
  const amount = total.amount ?? netValue.amount;
  const currency = text(total.currency) || text(netValue.currency) || "CAD";
  const rawType = text(account.raw_type) || text(record(account.meta).type);
  const name =
    text(account.name) ||
    text(account.display_name) ||
    text(account.institution_name) ||
    "Brokerage account";
  return {
    providerAccountId: id,
    name,
    type: "investment",
    registeredType: registeredTypeFrom(rawType, name),
    currency: currency.toUpperCase(),
    balance: toCents(amount),
    balanceAsOf: today,
  };
}

/** One position. Handles both the older nested symbol shape and the newer instrument shape. */
export function mapSnapTradePosition(
  raw: unknown,
  providerAccountId: string,
  today: IsoDate,
): RawHolding | null {
  const position = record(raw);
  const instrument = record(position.instrument);
  const outer = record(position.symbol);
  const inner = record(outer.symbol);
  const symbol =
    text(instrument.symbol) || text(inner.symbol) || text(inner.raw_symbol) || text(outer.symbol);
  if (!symbol) return null;
  const quantity = toNumber(position.units ?? position.fractional_units);
  const price = toNumber(position.price);
  const currencyOf = (value: unknown) => text(value) || text(record(value).code);
  const currency =
    currencyOf(instrument.currency) ||
    currencyOf(inner.currency) ||
    currencyOf(position.currency) ||
    "CAD";
  return {
    providerAccountId,
    symbol,
    name:
      text(instrument.description) || text(inner.description) || text(outer.description) || symbol,
    quantity,
    value: Math.round(quantity * price * 100),
    currency: currency.toUpperCase(),
    asOf: today,
  };
}

/** What Warren stores as the connection's token: the SnapTrade user it belongs to. */
function readToken(conn: ConnectionRef): SnapTradeUser {
  try {
    const parsed = JSON.parse(conn.accessToken ?? "") as { u?: unknown; s?: unknown };
    if (typeof parsed.u === "string" && typeof parsed.s === "string") {
      return { externalUserId: parsed.u, secret: parsed.s };
    }
  } catch {
    // Falls through to the error below.
  }
  throw new ProviderError(
    "auth",
    "NO_TOKEN",
    "This connection has no saved sign-in. Connect again.",
  );
}

export interface SnapTradeProvider extends Provider {
  remove(conn: ConnectionRef): Promise<void>;
  /** Proves a webhook came from SnapTrade (signature and age). */
  verifyWebhook(signature: string | null, rawBody: string, now?: Date): boolean;
}

export function createSnapTradeProvider(config: SnapTradeConfig): SnapTradeProvider {
  const send = config.fetch ?? fetch;
  const now = config.now ?? (() => new Date());

  async function call<T>(
    method: "GET" | "POST" | "DELETE",
    path: string,
    user: SnapTradeUser | null,
    body?: Record<string, unknown>,
  ): Promise<T> {
    // The query is built once and used both in the address and in what is signed.
    const query = new URLSearchParams({
      clientId: config.clientId,
      timestamp: String(Math.floor(now().getTime() / 1000)),
      ...(user ? { userId: user.externalUserId, userSecret: user.secret } : {}),
    }).toString();
    let response: Response;
    try {
      response = await send(`${HOST}${path}?${query}`, {
        method,
        headers: {
          Signature: signSnapTradeRequest(config.consumerKey, path, query, body),
          ...(body ? { "content-type": "application/json" } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
    } catch (cause) {
      throw new ProviderError(
        "temporary",
        "NETWORK",
        "Warren could not reach the brokerage connection service.",
        { cause },
      );
    }
    const parsed = (await response.json().catch(() => null)) as T | null;
    if (response.ok && parsed !== null) return parsed;
    const code =
      text(record(parsed).code) || text(record(parsed).default_code) || `HTTP_${response.status}`;
    // 402: the connection is disabled. 401 and 403: SnapTrade no longer accepts this user.
    if (response.status === 402 || code === "3003" || code === "3019") {
      throw new ProviderError("auth", code, "Your brokerage needs you to sign in again.");
    }
    if (response.status === 401 || response.status === 403) {
      throw new ProviderError(
        "auth",
        code,
        "Warren's access to your brokerage is no longer accepted. Connect again.",
      );
    }
    throw new ProviderError(
      "temporary",
      code,
      response.status === 429
        ? "Warren asked your brokerage too often. It will try again shortly."
        : "Warren could not reach your brokerage just now. It will try again.",
    );
  }

  async function userFor(userId: string): Promise<SnapTradeUser> {
    const known = await config.users.get(userId);
    if (known) return known;
    const externalUserId = `warren-${userId}`;
    const created = await call<{ userId?: string; userSecret?: string }>(
      "POST",
      "/snapTrade/registerUser",
      null,
      {
        userId: externalUserId,
      },
    );
    if (!created.userSecret) {
      throw new ProviderError(
        "temporary",
        "NO_SECRET",
        "The brokerage connection service did not finish setting up.",
      );
    }
    const user = { externalUserId: created.userId ?? externalUserId, secret: created.userSecret };
    await config.users.save(userId, user);
    return user;
  }

  /** Throws when the user has to sign in at the brokerage again. */
  async function requireHealthy(
    conn: ConnectionRef,
    user: SnapTradeUser,
  ): Promise<Record<string, unknown>> {
    if (!conn.providerItemId) {
      throw new ProviderError(
        "auth",
        "NO_CONNECTION",
        "This connection was not finished. Connect again.",
      );
    }
    const authorization = record(
      await call<unknown>(
        "GET",
        `/authorizations/${encodeURIComponent(conn.providerItemId)}`,
        user,
      ),
    );
    if (authorization.disabled === true) {
      throw new ProviderError(
        "auth",
        "CONNECTION_DISABLED",
        "Your brokerage needs you to sign in again.",
      );
    }
    return authorization;
  }

  async function accountsOf(
    conn: ConnectionRef,
    user: SnapTradeUser,
  ): Promise<Record<string, unknown>[]> {
    const all = await call<unknown>("GET", "/accounts", user);
    const list = Array.isArray(all)
      ? all
      : Array.isArray(record(all).results)
        ? (record(all).results as unknown[])
        : [];
    return list.map(record).filter((account) => authorizationOf(account) === conn.providerItemId);
  }

  return {
    id: "snaptrade",

    async beginConnect(userId: string, existing?: ConnectionRef): Promise<ConnectSession> {
      const user = await userFor(userId);
      const result = await call<{ redirectURI?: string }>("POST", "/snapTrade/login", user, {
        connectionType: "read",
        customRedirect: config.redirectUrl,
        immediateRedirect: true,
        ...(existing?.providerItemId ? { reconnect: existing.providerItemId } : {}),
      });
      if (!result.redirectURI) {
        throw new ProviderError(
          "temporary",
          "NO_REDIRECT",
          "The brokerage connection service did not give a sign-in page.",
        );
      }
      return { kind: "redirect", value: result.redirectURI };
    },

    async completeConnect(userId: string, payload: unknown): Promise<NewConnection> {
      const authorizationId = text(record(payload).authorizationId);
      if (!authorizationId) {
        throw new ProviderError(
          "temporary",
          "NO_CONNECTION",
          "The brokerage sign-in did not finish. Try again.",
        );
      }
      const user = await config.users.get(userId);
      if (!user)
        throw new ProviderError("auth", "NO_USER", "Start the brokerage connection again.");
      // Asking as this user proves the connection is theirs: SnapTrade refuses otherwise.
      const authorization = record(
        await call<unknown>("GET", `/authorizations/${encodeURIComponent(authorizationId)}`, user),
      );
      const brokerage = record(authorization.brokerage);
      return {
        institution: (text(brokerage.display_name) || text(brokerage.name) || "Brokerage").slice(
          0,
          80,
        ),
        providerItemId: text(authorization.id) || authorizationId,
        accessToken: JSON.stringify({ u: user.externalUserId, s: user.secret }),
      };
    },

    async fetchAccounts(conn: ConnectionRef): Promise<RawAccount[]> {
      const user = readToken(conn);
      await requireHealthy(conn, user);
      const today = config.today();
      return (await accountsOf(conn, user))
        .map((account) => mapSnapTradeAccount(account, today))
        .filter((account): account is RawAccount => account !== null);
    },

    /** Trades are out of scope for phase 1, so a brokerage contributes no transactions. */
    fetchActivity(_conn: ConnectionRef, cursor?: string | null): Promise<ActivityPage> {
      return Promise.resolve({ added: [], removed: [], cursor: cursor ?? null, hasMore: false });
    },

    async fetchHoldings(conn: ConnectionRef): Promise<RawHolding[]> {
      const user = readToken(conn);
      const today = config.today();
      const holdings: RawHolding[] = [];
      for (const account of await accountsOf(conn, user)) {
        const id = text(account.id);
        if (!id) continue;
        const result = await call<unknown>(
          "GET",
          `/accounts/${encodeURIComponent(id)}/positions`,
          user,
        );
        const positions = Array.isArray(result)
          ? result
          : Array.isArray(record(result).results)
            ? (record(result).results as unknown[])
            : Array.isArray(record(result).positions)
              ? (record(result).positions as unknown[])
              : [];
        for (const position of positions) {
          const holding = mapSnapTradePosition(position, id, today);
          if (holding && holding.quantity !== 0) holdings.push(holding);
        }
      }
      return holdings;
    },

    async remove(conn: ConnectionRef): Promise<void> {
      if (!conn.providerItemId || !conn.accessToken) return;
      try {
        // The path is singular in SnapTrade's reference: /connection/{id}.
        await call(
          "DELETE",
          `/connection/${encodeURIComponent(conn.providerItemId)}`,
          readToken(conn),
        );
      } catch (error) {
        if (error instanceof ProviderError && error.kind === "auth") return;
        throw error;
      }
    },

    verifyWebhook(signature: string | null, rawBody: string, at: Date = now()): boolean {
      try {
        if (!signature) return false;
        const payload = JSON.parse(rawBody) as Record<string, unknown>;
        // SnapTrade signs the payload re-serialised with sorted keys. Some senders sign
        // the bytes as sent, so either is accepted; both need the consumer key.
        const matches = [canonicalJson(payload), rawBody].some((signedText) => {
          const expected = Buffer.from(
            createHmac("sha256", config.consumerKey).update(signedText).digest("base64"),
          );
          const given = Buffer.from(signature);
          return expected.length === given.length && timingSafeEqual(expected, given);
        });
        if (!matches) return false;
        const age = at.getTime() - Date.parse(text(payload.eventTimestamp));
        return Number.isFinite(age) && age <= 300_000 && age >= -60_000;
      } catch {
        return false;
      }
    },
  };
}

/** Which connection a SnapTrade webhook is about, if any. */
export function snapTradeWebhookConnectionId(rawBody: string): string | null {
  try {
    const body = JSON.parse(rawBody) as { brokerageAuthorizationId?: unknown };
    return typeof body.brokerageAuthorizationId === "string" && body.brokerageAuthorizationId !== ""
      ? body.brokerageAuthorizationId
      : null;
  } catch {
    return null;
  }
}
