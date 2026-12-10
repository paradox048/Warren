/**
 * SnapTrade adapter: brokerages such as Questrade (plan M9). Talks to SnapTrade's REST
 * API directly. The connection is opened read-only, so nothing here can place a trade.
 *
 * SnapTrade has its own idea of a user: Warren registers one per Warren user and keeps
 * the secret SnapTrade returns. That secret is stored encrypted by the caller and is
 * never logged.
 */
import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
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

/**
 * Brokerage type codes and phrases, as whole words. Locked-in and income plans are
 * "other"; they are listed apart because they win over anything else in the same label
 * ("Locked-in RRSP" is not an RRSP).
 */
const OTHER_REGISTERED: readonly string[] = [
  "LOCKED IN",
  "LOCKEDIN",
  "LIRA",
  "LRSP",
  "LRRSP",
  "RLSP",
  "LIF",
  "LRIF",
  "PRIF",
  "RLIF",
  "RRIF",
  "RIF",
  "SRIF",
  "RDSP",
  "RETIREMENT INCOME FUND",
  "LIFE INCOME FUND",
  "DISABILITY SAVINGS",
];
const REGISTERED_WORDS: readonly (readonly [string, RegisteredType])[] = [
  ["TFSA", "tfsa"],
  ["TAX FREE SAVINGS", "tfsa"],
  ["FHSA", "fhsa"],
  ["FIRST HOME SAVINGS", "fhsa"],
  ["RESP", "resp"],
  ["FRESP", "resp"],
  ["EDUCATION SAVINGS", "resp"],
  ["RRSP", "rrsp"],
  ["SRRSP", "rrsp"],
  ["RSP", "rrsp"],
  ["SRSP", "rrsp"],
  ["RETIREMENT SAVINGS", "rrsp"],
];

/** The registered kind one label names, or "none". Whole words only, any separators. */
function registeredTypeOfLabel(label: string): RegisteredType {
  // Upper case, with every run of anything that is not a letter turned into one space,
  // so "ca_tfsa", "Tax-Free Savings" and "RRSP (CAD)" all compare as plain words.
  const words = ` ${label
    .toUpperCase()
    .replace(/[^A-Z]+/g, " ")
    .trim()} `;
  if (OTHER_REGISTERED.some((word) => words.includes(` ${word} `))) return "other";
  // When a label names more than one kind, the one named first is what the account is.
  let found: RegisteredType = "none";
  let foundAt = Infinity;
  for (const [word, type] of REGISTERED_WORDS) {
    const at = words.indexOf(` ${word} `);
    if (at !== -1 && at < foundAt) {
      found = type;
      foundAt = at;
    }
  }
  return found;
}

/**
 * The registered kind of a brokerage account, read from the brokerage's own labels.
 * Labels are tried in the order given and the first that names a kind decides, so pass
 * the brokerage's type code before the account's name: a nickname cannot outvote it.
 */
export function registeredTypeFrom(...labels: (string | null | undefined)[]): RegisteredType {
  for (const label of labels) {
    if (!label) continue;
    const type = registeredTypeOfLabel(label);
    if (type !== "none") return type;
  }
  return "none";
}

/** A decimal from SnapTrade, which may be a number or a string. Null when there is none. */
function toNumber(value: unknown): number | null {
  const n =
    typeof value === "number"
      ? value
      : typeof value === "string" && value.trim() !== ""
        ? Number(value)
        : NaN;
  return Number.isFinite(n) ? n : null;
}

/** A decimal held exactly: `digits` divided by ten to the power `scale`. */
interface Decimal {
  readonly digits: bigint;
  readonly scale: number;
}

/**
 * Reads a decimal exactly, digit by digit, so that money is never worked out in binary
 * floating point. Null for anything that is not a plain decimal.
 */
function toDecimal(value: unknown): Decimal | null {
  const written =
    typeof value === "number"
      ? Number.isFinite(value)
        ? String(value)
        : ""
      : typeof value === "string"
        ? value.trim()
        : "";
  const match = /^([+-]?)(\d*)(?:\.(\d*))?(?:[eE]([+-]?\d{1,2}))?$/.exec(written);
  if (!match) return null;
  const whole = match[2] ?? "";
  const fraction = match[3] ?? "";
  if (whole === "" && fraction === "") return null;
  let digits = BigInt(whole + fraction);
  if (match[1] === "-") digits = -digits;
  let scale = fraction.length - Number(match[4] ?? 0);
  if (scale < 0) {
    digits *= 10n ** BigInt(-scale);
    scale = 0;
  }
  return { digits, scale };
}

/**
 * An amount (or an amount times a second factor, such as units times price) as whole
 * cents, rounded half away from zero. Null when it is too large to be a real figure.
 */
function toCents(amount: Decimal, times?: Decimal): number | null {
  const product = amount.digits * (times?.digits ?? 1n) * 100n;
  const divisor = 10n ** BigInt(amount.scale + (times?.scale ?? 0));
  const magnitude = ((product < 0n ? -product : product) + divisor / 2n) / divisor;
  const cents = Number(product < 0n ? -magnitude : magnitude);
  // Adding zero turns a negative zero into a plain one.
  return Number.isSafeInteger(cents) ? cents + 0 : null;
}

const text = (value: unknown) => (typeof value === "string" ? value : "");
const record = (value: unknown) =>
  value !== null && typeof value === "object" ? (value as Record<string, unknown>) : {};

/** A currency, which SnapTrade sends either as its code or as an object holding the code. */
const currencyOf = (value: unknown) => (text(value) || text(record(value).code)).toUpperCase();

/** A list SnapTrade sent bare, or inside an object under one of the given names. */
function listIn(value: unknown, ...keys: string[]): unknown[] | null {
  if (Array.isArray(value)) return value as unknown[];
  for (const key of keys) {
    const inner = record(value)[key];
    if (Array.isArray(inner)) return inner as unknown[];
  }
  return null;
}

/**
 * The connection an account belongs to. The current shape names it `connection_id`; the
 * older one sends `brokerage_authorization`, as either the id or the whole object.
 */
const authorizationOf = (account: Record<string, unknown>) =>
  text(account.connection_id) ||
  text(account.brokerage_authorization) ||
  text(record(account.brokerage_authorization).id);

/**
 * One account, in either of SnapTrade's shapes: the current one (`display_name`,
 * `net_value`, `raw_type`) or the older one (`name`, `balance.total`, `meta.type`).
 *
 * Null when the account has no id, or when SnapTrade has no balance for it yet. A missing
 * balance is not zero: the account is left out of this sync so the figure Warren already
 * has stays as it is.
 *
 * The current shape does not carry the brokerage's name, so the caller passes it. It is
 * used, with the masked account number, only for an account the brokerage gave no name.
 */
export function mapSnapTradeAccount(
  raw: unknown,
  today: IsoDate,
  institution?: string | null,
): RawAccount | null {
  const account = record(raw);
  const id = text(account.id);
  if (!id) return null;
  const total = record(record(account.balance).total);
  const netValue = record(account.net_value);
  const [amount, from] =
    toDecimal(total.amount) !== null
      ? [toDecimal(total.amount), total]
      : [toDecimal(netValue.amount), netValue];
  const balance = amount ? toCents(amount) : null;
  if (balance === null) return null;
  const rawType = text(account.raw_type) || text(record(account.meta).type);
  const given = (text(account.display_name) || text(account.name)).trim();
  const brokerage = (institution ?? "").trim() || text(account.institution_name).trim();
  const masked = text(account.masked_account_number).trim().slice(0, 24);
  const name =
    given || [brokerage || "Brokerage account", masked].filter((part) => part !== "").join(" ");
  return {
    providerAccountId: id,
    name,
    type: "investment",
    // Only the brokerage's own labels are read: a name Warren made up says nothing.
    registeredType: registeredTypeFrom(rawType, given),
    currency: currencyOf(from.currency) || "CAD",
    balance,
    balanceAsOf: today,
  };
}

/**
 * One position, in either of SnapTrade's shapes: the current one (`instrument.symbol`,
 * with units and price as decimal strings) or the older nested `symbol.symbol.symbol`.
 * Null when there is no symbol, or no quantity or price: a holding with no quote is left
 * out, not valued at nothing. A short position has negative units and so a negative value.
 */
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
  const units = position.units ?? position.fractional_units;
  const quantity = toNumber(units);
  const exactUnits = toDecimal(units);
  const price = toDecimal(position.price);
  if (quantity === null || exactUnits === null || price === null) return null;
  const value = toCents(exactUnits, price);
  if (value === null) return null;
  // The price is in the position's own currency, which can differ from the one the
  // instrument is listed in.
  const currency =
    currencyOf(position.currency) ||
    currencyOf(instrument.currency) ||
    currencyOf(inner.currency) ||
    "CAD";
  return {
    providerAccountId,
    symbol,
    name:
      text(instrument.description) || text(inner.description) || text(outer.description) || symbol,
    quantity,
    value,
    currency,
    asOf: today,
  };
}

/**
 * The cash in one account, as one holding per currency: the currency code as the symbol,
 * "Cash" as the name, and the amount as the quantity. Positions do not include cash.
 *
 * The exact shape of the balances reply has not been seen from a real brokerage, so this
 * accepts a list (bare, or under `cash`, `cash_balances`, `balances` or `results`) whose
 * items each name a currency and a cash figure, and returns nothing for anything else. A
 * figure is only ever one SnapTrade called cash: totals and buying power are not read.
 */
export function mapSnapTradeCash(
  raw: unknown,
  providerAccountId: string,
  today: IsoDate,
): RawHolding[] {
  // Inside a list that is itself called cash, an item's figure may be a plain `amount`.
  const cashList = Array.isArray(raw) ? null : listIn(raw, "cash", "cash_balances");
  const items = cashList ?? listIn(raw, "balances", "results");
  if (!items) return [];
  const rows = new Map<string, RawHolding>();
  for (const entry of items) {
    const item = record(entry);
    const nested = record(item.cash);
    const figure =
      item.cash !== null && typeof item.cash === "object"
        ? nested.amount
        : (item.cash ?? (cashList ? item.amount : undefined));
    const currency = currencyOf(item.currency) || currencyOf(nested.currency);
    const exact = toDecimal(figure);
    const quantity = toNumber(figure);
    if (!/^[A-Z]{3}$/.test(currency) || exact === null || quantity === null) continue;
    const value = toCents(exact);
    if (value === null) continue;
    // The same currency twice is not a shape Warren understands: adding the two, or
    // picking one, would be a guess.
    if (rows.has(currency)) return [];
    rows.set(currency, {
      providerAccountId,
      symbol: currency,
      name: "Cash",
      quantity,
      value,
      currency,
      asOf: today,
    });
  }
  return [...rows.values()].filter((row) => row.quantity !== 0);
}

/** What Warren stores as the connection's token: the SnapTrade user it belongs to. */
function userInToken(accessToken: string | null | undefined): SnapTradeUser | null {
  try {
    const parsed = JSON.parse(accessToken ?? "") as { u?: unknown; s?: unknown } | null;
    if (typeof parsed?.u === "string" && typeof parsed.s === "string" && parsed.u && parsed.s) {
      return { externalUserId: parsed.u, secret: parsed.s };
    }
  } catch {
    // Not a token.
  }
  return null;
}

function readToken(conn: ConnectionRef): SnapTradeUser {
  const user = userInToken(conn.accessToken);
  if (user) return user;
  throw new ProviderError(
    "auth",
    "NO_TOKEN",
    "This connection has no saved sign-in. Connect again.",
  );
}

/**
 * A reply SnapTrade refused, with its HTTP status so callers here can tell "not found"
 * from the rest. Only the status, SnapTrade's short code and Warren's own sentence are
 * kept: SnapTrade's detail text is never copied, since it can repeat what was sent.
 */
class SnapTradeError extends ProviderError {
  constructor(
    kind: "auth" | "temporary",
    code: string,
    reason: string,
    readonly status: number,
  ) {
    super(kind, code, reason);
    this.name = "ProviderError";
  }
}

const statusOf = (error: unknown) => (error instanceof SnapTradeError ? error.status : null);

const GONE = "This brokerage connection no longer exists. Connect it again.";
const RETIRED = "SnapTrade has retired the address Warren used. Warren needs an update.";
const NOT_SET_UP =
  "Warren's link to the brokerage connection service is not set up correctly. " +
  "Nothing is wrong with your brokerage sign-in.";

export interface SnapTradeProvider extends Provider {
  remove(conn: ConnectionRef): Promise<void>;
  /** Proves a webhook came from SnapTrade (signature and age). */
  verifyWebhook(signature: string | null, rawBody: string, now?: Date): boolean;
}

export function createSnapTradeProvider(config: SnapTradeConfig): SnapTradeProvider {
  const send = config.fetch ?? fetch;
  const now = config.now ?? (() => new Date());

  interface CallOptions {
    readonly body?: Record<string, unknown>;
    /** Extra query values, for the few calls that name a user without its secret. */
    readonly query?: Record<string, string>;
    /** The call is about one stored connection, so "not found" means it is gone. */
    readonly aboutConnection?: boolean;
  }

  /** Resolves with the parsed reply, or undefined when SnapTrade answered with no body. */
  async function call<T>(
    method: "GET" | "POST" | "DELETE",
    path: string,
    user: SnapTradeUser | null,
    options: CallOptions = {},
  ): Promise<T> {
    const { body } = options;
    // The query is built once and used both in the address and in what is signed.
    const query = new URLSearchParams({
      clientId: config.clientId,
      timestamp: String(Math.floor(now().getTime() / 1000)),
      ...(user ? { userId: user.externalUserId, userSecret: user.secret } : {}),
      ...options.query,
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
    } catch {
      // The cause is not kept: a fetch failure can carry the address, which has the
      // user's secret in its query.
      throw new ProviderError(
        "temporary",
        "NETWORK",
        "Warren could not reach the brokerage connection service.",
      );
    }
    const parsed: unknown = await response.json().catch(() => null);
    // Any 2xx is success. A delete answers 204 with nothing in the body.
    if (response.ok) return (parsed ?? undefined) as T;
    const status = response.status;
    // 410: SnapTrade has withdrawn this address for Warren's account. Nothing the user
    // does, and no amount of asking again, changes that: the adapter has to be updated.
    if (status === 410) {
      throw new SnapTradeError("temporary", "ENDPOINT_RETIRED", RETIRED, status);
    }
    const rawCode = record(parsed).code ?? record(parsed).default_code;
    const code =
      typeof rawCode === "number"
        ? String(rawCode)
        : /^[\w-]{1,32}$/.test(text(rawCode))
          ? text(rawCode)
          : `HTTP_${status}`;
    // 402: the connection is disabled.
    if (status === 402 || code === "3003" || code === "3019") {
      throw new SnapTradeError("auth", code, "Your brokerage needs you to sign in again.", status);
    }
    if (status === 401 || status === 403) {
      // SnapTrade answers 401 both when it no longer accepts this user and when it
      // rejects the request itself: a wrong or rotated consumer key, or a clock that has
      // drifted. The second is Warren's fault and reconnecting cannot fix it, so only a
      // reply that is about the user asks them to connect again. The detail is read to
      // tell the two apart and is never put in the error.
      const detail = text(record(parsed).detail);
      const aboutRequest =
        user === null ||
        code === "1076" ||
        /signature|timestamp|client ?id|consumer|partner/i.test(detail);
      const aboutUser = code === "1083" || /user ?(id|secret)/i.test(detail);
      if (aboutRequest && !aboutUser) {
        throw new SnapTradeError("temporary", `CONFIG_${code}`, NOT_SET_UP, status);
      }
      throw new SnapTradeError(
        "auth",
        code,
        "Warren's access to your brokerage is no longer accepted. Connect again.",
        status,
      );
    }
    if (status === 404 && options.aboutConnection) {
      throw new SnapTradeError("auth", code, GONE, status);
    }
    if (status === 429) {
      throw new SnapTradeError(
        "temporary",
        code,
        "Warren asked your brokerage too often. It will try again shortly.",
        status,
      );
    }
    if (status >= 500) {
      throw new SnapTradeError(
        "temporary",
        code,
        "Warren could not reach your brokerage just now. It will try again.",
        status,
      );
    }
    // Any other refusal: asking again the same way will get the same answer.
    throw new SnapTradeError(
      "temporary",
      code,
      "The brokerage connection service did not accept Warren's request.",
      status,
    );
  }

  async function register(externalUserId: string): Promise<SnapTradeUser> {
    const created = record(
      await call<unknown>("POST", "/snapTrade/registerUser", null, {
        body: { userId: externalUserId },
      }),
    );
    const secret = text(created.userSecret);
    if (!secret) {
      throw new ProviderError(
        "temporary",
        "NO_SECRET",
        "The brokerage connection service did not finish setting up.",
      );
    }
    return { externalUserId: text(created.userId) || externalUserId, secret };
  }

  /** A refusal that can mean "this user id is already registered". */
  const mayAlreadyExist = (error: unknown) => {
    const status = statusOf(error);
    return status !== null && status >= 400 && status < 500 && ![401, 403, 429].includes(status);
  };

  async function registerFor(userId: string): Promise<SnapTradeUser> {
    const externalUserId = `warren-${userId}`;
    try {
      return await register(externalUserId);
    } catch (error) {
      if (!mayAlreadyExist(error)) throw error;
    }
    // SnapTrade already has this id, and it gives a secret out only once. Another request
    // may have just registered it and saved the secret: use that if so.
    const saved = await config.users.get(userId);
    if (saved) return saved;
    // Otherwise the secret is lost (it was never saved, or the saved copy is gone), so the
    // SnapTrade user is unusable. Remove it and register again.
    try {
      await call("DELETE", "/snapTrade/deleteUser", null, { query: { userId: externalUserId } });
    } catch (error) {
      // Not found is fine. Anything else: the registration below reports what is wrong.
      if (statusOf(error) === null) throw error;
    }
    try {
      return await register(externalUserId);
    } catch (error) {
      if (!mayAlreadyExist(error)) throw error;
    }
    // SnapTrade removes a user in the background, so the id can stay taken for a while.
    // A new opaque id works at once; the store keeps whichever id was registered.
    return register(`${externalUserId}-${randomUUID().slice(0, 8)}`);
  }

  /** One registration at a time per user, so two first clicks cannot undo each other. */
  const registering = new Map<string, Promise<SnapTradeUser>>();

  async function userFor(userId: string, existing?: ConnectionRef): Promise<SnapTradeUser> {
    const known = await config.users.get(userId);
    if (known) return known;
    // A connection made earlier carries the user it was made with: nothing to register.
    const carried = userInToken(existing?.accessToken);
    if (carried) {
      await config.users.save(userId, carried);
      return carried;
    }
    const running = registering.get(userId);
    if (running) return running;
    const pending = (async () => {
      const user = await registerFor(userId);
      await config.users.save(userId, user);
      return user;
    })();
    registering.set(userId, pending);
    try {
      return await pending;
    } finally {
      registering.delete(userId);
    }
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
        { aboutConnection: true },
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
    // Every account of this SnapTrade user, across connections. The reply is an object
    // with a `results` list; a bare list is accepted too.
    const all = await call<unknown>("GET", "/accounts/all", user);
    return (listIn(all, "results") ?? [])
      .map(record)
      .filter((account) => authorizationOf(account) === conn.providerItemId);
  }

  /**
   * The cash in one account. Cash is an addition to the positions, so when SnapTrade has
   * no such address for this account, or refuses the request itself, the sync goes on
   * without it. Sign-in trouble, throttling and outages are still reported.
   */
  async function cashOf(id: string, user: SnapTradeUser, today: IsoDate): Promise<RawHolding[]> {
    let result: unknown;
    try {
      result = await call<unknown>("GET", `/accounts/${encodeURIComponent(id)}/balances/v2`, user);
    } catch (error) {
      const status = statusOf(error);
      const refused =
        error instanceof ProviderError &&
        error.kind !== "auth" &&
        status !== null &&
        status >= 400 &&
        status < 500 &&
        status !== 429;
      if (refused) return [];
      throw error;
    }
    return mapSnapTradeCash(result, id, today);
  }

  return {
    id: "snaptrade",

    async beginConnect(userId: string, existing?: ConnectionRef): Promise<ConnectSession> {
      const user = await userFor(userId, existing);
      const login = (reconnect: string | null) =>
        call<unknown>("POST", "/snapTrade/login", user, {
          body: {
            connectionType: "read",
            customRedirect: config.redirectUrl,
            immediateRedirect: true,
            ...(reconnect ? { reconnect } : {}),
          },
        });
      // Signing in again names the connection only while Warren still holds its token. A
      // disconnected one has had its authorization deleted at SnapTrade, so it gets a
      // fresh sign-in and the new authorization id is stored when it completes.
      const reconnect = existing?.accessToken ? existing.providerItemId : null;
      let result: unknown;
      try {
        result = await login(reconnect);
      } catch (error) {
        // The authorization is gone at SnapTrade's end (removed there or at the
        // brokerage): the same fresh sign-in is the way back.
        const status = statusOf(error);
        if (!reconnect || (status !== 400 && status !== 404)) throw error;
        result = await login(null);
      }
      const redirectURI = text(record(result).redirectURI);
      if (!redirectURI) {
        throw new ProviderError(
          "temporary",
          "NO_REDIRECT",
          "The brokerage connection service did not give a sign-in page.",
        );
      }
      return { kind: "redirect", value: redirectURI };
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
      const brokerage = record((await requireHealthy(conn, user)).brokerage);
      const institution = text(brokerage.display_name) || text(brokerage.name);
      const today = config.today();
      return (await accountsOf(conn, user))
        .map((account) => mapSnapTradeAccount(account, today, institution))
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
          `/accounts/${encodeURIComponent(id)}/positions/all`,
          user,
          { aboutConnection: true },
        );
        for (const position of listIn(result, "results", "positions") ?? []) {
          const holding = mapSnapTradePosition(position, id, today);
          if (holding && holding.quantity !== 0) holdings.push(holding);
        }
        holdings.push(...(await cashOf(id, user, today)));
      }
      return holdings;
    },

    /**
     * Deletes the connection at SnapTrade, which ends its access to the brokerage.
     * SnapTrade queues the deletion and answers at once. Resolves once it has accepted
     * that, including when the connection was already gone; throws when SnapTrade could
     * not be told, so the caller knows access has not ended.
     */
    async remove(conn: ConnectionRef): Promise<void> {
      if (!conn.providerItemId || !conn.accessToken) return;
      try {
        await call(
          "DELETE",
          `/connection/${encodeURIComponent(conn.providerItemId)}`,
          readToken(conn),
        );
      } catch (error) {
        // Already removed, or SnapTrade no longer knows this user: there is nothing left.
        if (statusOf(error) === 404) return;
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
