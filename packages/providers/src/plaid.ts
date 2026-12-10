/**
 * Plaid adapter: banks and credit cards (plan M8). Talks to Plaid's REST API directly,
 * so there is no SDK to keep in step and every request is visible here.
 *
 * Read-only by construction: the only product asked for is Transactions. Nothing in
 * this file can move money. Request and response bodies are never logged, because they
 * hold the access token and the user's transactions.
 */
import {
  createHash,
  createPublicKey,
  timingSafeEqual,
  verify as verifySignature,
  type JsonWebKey,
} from "node:crypto";
import type { AccountType, IsoDate, RegisteredType } from "@warren/core";
import {
  ProviderError,
  type ActivityPage,
  type ConnectionRef,
  type ConnectSession,
  type NewConnection,
  type Provider,
  type RawAccount,
  type RawTransaction,
} from "./types";

export type PlaidEnvironment = "sandbox" | "production";

export interface PlaidConfig {
  readonly clientId: string;
  readonly secret: string;
  readonly environment: PlaidEnvironment;
  /** Where Plaid sends webhooks. Left out when the app has no public address. */
  readonly webhookUrl?: string;
  /** Needed only for institutions that sign in on their own site (OAuth). */
  readonly redirectUri?: string;
  readonly fetch?: typeof fetch;
  /** The calendar day balances are stamped with. */
  readonly today: () => IsoDate;
}

const HOSTS: Readonly<Record<PlaidEnvironment, string>> = {
  sandbox: "https://sandbox.plaid.com",
  production: "https://production.plaid.com",
};

/** The most history Plaid will give, in days. It cannot be raised after linking. */
const DAYS_REQUESTED = 730;
const PAGE_SIZE = 500;
/** How many times a sync restarts when Plaid's data changes underneath it. */
const MAX_RESTARTS = 3;
/** A runaway guard: 500 pages of 500 is far beyond two years of anyone's banking. */
const MAX_PAGES = 500;

/** Codes that mean Plaid no longer has the connection at all, so it can only be made anew. */
const ITEM_GONE = new Set(["ITEM_NOT_FOUND", "INVALID_ACCESS_TOKEN"]);

/** What a Plaid-Verification header may be, at most. A real one is a few hundred characters. */
const MAX_WEBHOOK_HEADER = 4096;
/** Plaid's key ids are UUIDs. Anything that is not a short plain id is never looked up. */
const KEY_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{7,63}$/;
/** An ES256 signature is two 32-byte numbers. */
const SIGNATURE_BYTES = 64;
/** How long a fetched signing key is trusted before Plaid is asked about it again. */
const KEY_LIFETIME_MS = 15 * 60 * 1000;
/** How long a key id Plaid did not vouch for is refused without asking again. */
const UNKNOWN_KEY_LIFETIME_MS = 5 * 60 * 1000;
/** How long to wait before asking again about a known key whose refresh failed. */
const KEY_RETRY_MS = 60 * 1000;
/** Plaid uses one or two keys at a time, so this is generous. */
const MAX_CACHED_KEYS = 32;
/** How many key ids not seen before may be looked up in one window. */
const MAX_NEW_KEY_LOOKUPS = 5;
const NEW_KEY_WINDOW_MS = 60 * 1000;

/** Codes that mean the user has to sign in at the institution again. */
const NEEDS_SIGN_IN = new Set([
  "ITEM_LOGIN_REQUIRED",
  "INVALID_CREDENTIALS",
  "INVALID_MFA",
  "INVALID_UPDATED_USERNAME",
  "INSUFFICIENT_CREDENTIALS",
  "ITEM_LOCKED",
  "PASSWORD_RESET_REQUIRED",
  "USER_SETUP_REQUIRED",
  "ACCESS_NOT_GRANTED",
  "USER_PERMISSION_REVOKED",
  "USER_ACCOUNT_REVOKED",
  "ITEM_NOT_FOUND",
  "NO_ACCOUNTS",
  "INVALID_ACCESS_TOKEN",
]);

const REASONS: Readonly<Record<string, string>> = {
  ITEM_LOGIN_REQUIRED: "Your bank needs you to sign in again.",
  ITEM_LOCKED: "Your bank has locked this sign-in. Unlock it with your bank, then connect again.",
  PASSWORD_RESET_REQUIRED:
    "Your bank wants you to reset your password. Do that with your bank, then connect again.",
  USER_SETUP_REQUIRED:
    "Your bank needs you to finish something on its own site. Do that, then connect again.",
  ACCESS_NOT_GRANTED:
    "Your bank did not share the accounts Warren needs. Connect again and allow them.",
  USER_PERMISSION_REVOKED:
    "You withdrew Warren's access to this bank. Connect again to restore it.",
  NO_ACCOUNTS: "Your bank reports no open accounts on this sign-in.",
  INSTITUTION_DOWN: "Your bank is not answering right now. Warren will try again.",
  INSTITUTION_NOT_RESPONDING: "Your bank is not answering right now. Warren will try again.",
  INSTITUTION_NOT_AVAILABLE: "Your bank is down for maintenance. Warren will try again.",
  RATE_LIMIT_EXCEEDED: "Warren asked your bank too often. It will try again shortly.",
  INVALID_API_KEYS: "Warren's bank-connection keys are not set up correctly.",
};

interface PlaidErrorBody {
  readonly error_type?: string;
  readonly error_code?: string;
}

/** Turns a Plaid error into what the sync engine understands. Never carries Plaid's own message. */
export function plaidError(body: PlaidErrorBody | null, status: number): ProviderError {
  const code = body?.error_code ?? `HTTP_${status}`;
  const auth = NEEDS_SIGN_IN.has(code);
  const reason =
    REASONS[code] ??
    (auth
      ? "Your bank needs you to sign in again."
      : "Warren could not reach your bank just now. It will try again.");
  return new ProviderError(auth ? "auth" : "temporary", code, reason);
}

interface PlaidAccount {
  readonly account_id: string;
  readonly name: string;
  readonly official_name?: string | null;
  readonly type: string;
  readonly subtype?: string | null;
  readonly balances: {
    readonly available?: number | null;
    readonly current?: number | null;
    readonly limit?: number | null;
    readonly iso_currency_code?: string | null;
    readonly unofficial_currency_code?: string | null;
  };
}

interface PlaidTransaction {
  readonly transaction_id: string;
  readonly account_id: string;
  readonly amount: number;
  readonly iso_currency_code?: string | null;
  readonly date: string;
  readonly name?: string | null;
  readonly merchant_name?: string | null;
  readonly original_description?: string | null;
  readonly pending?: boolean;
  readonly personal_finance_category?: { readonly primary?: string | null } | null;
}

interface SyncResponse {
  readonly added: readonly PlaidTransaction[];
  readonly modified: readonly PlaidTransaction[];
  readonly removed: readonly { transaction_id: string; account_id: string }[];
  readonly next_cursor: string;
  readonly has_more: boolean;
}

const SPENDING_DEPOSITS = new Set(["checking", "prepaid", "paypal", "cash management", "ebt"]);
const REGISTERED: Readonly<Record<string, RegisteredType>> = {
  tfsa: "tfsa",
  rrsp: "rrsp",
  lrsp: "rrsp",
  fhsa: "fhsa",
  resp: "resp",
  rrif: "other",
  lira: "other",
  lif: "other",
  lrif: "other",
  prif: "other",
  rlif: "other",
  rdsp: "other",
};

/** Plaid's account type and subtype as Warren's, or null for kinds Warren does not track. */
export function mapPlaidAccountType(
  type: string,
  subtype: string | null | undefined,
): { type: AccountType; registeredType: RegisteredType } | null {
  const sub = (subtype ?? "").toLowerCase();
  const registeredType = REGISTERED[sub] ?? "none";
  switch (type) {
    case "depository":
      return { type: SPENDING_DEPOSITS.has(sub) ? "chequing" : "savings", registeredType };
    case "credit":
      return { type: "credit", registeredType: "none" };
    case "loan":
      return { type: "loan", registeredType: "none" };
    case "investment":
    case "brokerage":
      return { type: "investment", registeredType };
    default:
      return null;
  }
}

/** A decimal amount from Plaid as whole cents. */
const toCents = (amount: number) => Math.round(amount * 100);

const isAmount = (value: number | null | undefined): value is number =>
  typeof value === "number" && Number.isFinite(value);

/**
 * The figure Plaid gives for an account, or null when it gives none that means "balance".
 * `available` is spendable money for a deposit account, so it can stand in for a missing
 * `current` there. For a card it is the credit left, not what is owed, so what is owed is
 * worked out from the limit instead. It is never used for a loan or an investment.
 */
function plaidBalance(account: PlaidAccount, type: AccountType): number | null {
  const { current, available, limit } = account.balances;
  if (isAmount(current)) return current;
  if (type === "chequing" || type === "savings") return isAmount(available) ? available : null;
  if (type === "credit" && isAmount(limit) && isAmount(available)) return limit - available;
  return null;
}

/**
 * Null for a kind of account Warren does not track. Throws a temporary ProviderError when
 * Plaid sent no usable balance: a made-up zero, or credit left shown as debt, would be
 * worse than keeping yesterday's figure and trying again.
 */
export function mapPlaidAccount(account: PlaidAccount, today: IsoDate): RawAccount | null {
  const mapped = mapPlaidAccountType(account.type, account.subtype);
  if (!mapped) return null;
  const amount = plaidBalance(account, mapped.type);
  if (amount === null) {
    throw new ProviderError(
      "temporary",
      "BALANCE_UNAVAILABLE",
      "Your bank did not send a balance for one of your accounts. Warren will try again.",
    );
  }
  // Plaid reports what is owed as a positive number; Warren stores a debt as negative.
  const owed = mapped.type === "credit" || mapped.type === "loan";
  return {
    providerAccountId: account.account_id,
    name: account.official_name?.trim() || account.name,
    type: mapped.type,
    registeredType: mapped.registeredType,
    currency:
      account.balances.iso_currency_code ?? account.balances.unofficial_currency_code ?? "CAD",
    balance: owed ? -toCents(amount) : toCents(amount),
    balanceAsOf: today,
  };
}

export function mapPlaidTransaction(t: PlaidTransaction): RawTransaction {
  return {
    providerAccountId: t.account_id,
    providerId: t.transaction_id,
    date: t.date,
    // Plaid: positive is money leaving the account. Warren: negative is.
    amount: -toCents(t.amount),
    currency: t.iso_currency_code ?? "CAD",
    // The bank's own text, when Plaid has it, so Warren's merchant rules see what a
    // statement would show.
    description: (t.original_description ?? t.name ?? t.merchant_name ?? "").trim() || "Unknown",
    category: t.personal_finance_category?.primary ?? null,
  };
}

function requireToken(conn: ConnectionRef): string {
  if (!conn.accessToken) {
    throw new ProviderError(
      "auth",
      "NO_TOKEN",
      "This connection has no saved sign-in. Connect again.",
    );
  }
  return conn.accessToken;
}

export interface PlaidProvider extends Provider {
  /** Tells Plaid to forget the connection. Safe to call for one that is already gone. */
  remove(conn: ConnectionRef): Promise<void>;
  /** Proves a webhook came from Plaid (signature, age and body hash). */
  verifyWebhook(header: string | null, rawBody: string, now?: Date): Promise<boolean>;
}

export function createPlaidProvider(config: PlaidConfig): PlaidProvider {
  const send = config.fetch ?? fetch;

  async function post<T>(path: string, body: Record<string, unknown>): Promise<T> {
    let response: Response;
    try {
      response = await send(`${HOSTS[config.environment]}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ client_id: config.clientId, secret: config.secret, ...body }),
      });
    } catch (cause) {
      throw new ProviderError(
        "temporary",
        "NETWORK",
        "Warren could not reach the bank connection service.",
        { cause },
      );
    }
    const parsed = (await response.json().catch(() => null)) as (T & PlaidErrorBody) | null;
    if (!response.ok || parsed === null) throw plaidError(parsed, response.status);
    return parsed;
  }

  const syncPage = (accessToken: string, cursor: string | null) =>
    post<SyncResponse>("/transactions/sync", {
      access_token: accessToken,
      count: PAGE_SIZE,
      ...(cursor ? { cursor } : {}),
      options: { include_original_description: true },
    });

  type WebhookKey = JsonWebKey & { expired_at?: number | null };
  interface CachedKey {
    /** Null when Plaid did not vouch for the id. */
    readonly key: WebhookKey | null;
    /** Until when this answer is used without asking Plaid again. */
    readonly freshUntil: number;
    /** Set when a refresh failed: the key is not trusted and not asked about until then. */
    readonly retryAt?: number;
  }
  // Keys Plaid signs webhooks with, by id. Each is held for a short time only, so a key
  // Plaid retires stops being trusted, and the map is capped so strangers cannot grow it.
  const keyCache = new Map<string, CachedKey>();
  const keyLookups = new Map<string, Promise<WebhookKey | null>>();
  let newKeyWindow = { start: 0, count: 0 };

  function remember(kid: string, entry: CachedKey): void {
    keyCache.delete(kid);
    if (keyCache.size >= MAX_CACHED_KEYS) {
      // Refused ids go first, so a flood of made-up ids does not push out a real key.
      let evict: string | undefined;
      for (const [id, cached] of keyCache) {
        evict ??= id;
        if (cached.key === null) {
          evict = id;
          break;
        }
      }
      if (evict !== undefined) keyCache.delete(evict);
    }
    keyCache.set(kid, entry);
  }

  /** Whether one more key id that has never been vouched for may be looked up now. */
  function mayLookUpNewKey(nowMs: number): boolean {
    const elapsed = nowMs - newKeyWindow.start;
    if (elapsed < 0 || elapsed >= NEW_KEY_WINDOW_MS) newKeyWindow = { start: nowMs, count: 0 };
    if (newKeyWindow.count >= MAX_NEW_KEY_LOOKUPS) return false;
    newKeyWindow.count += 1;
    return true;
  }

  /**
   * The signing key for an id, or null when it cannot be trusted right now. The id comes
   * from a header nobody has proved yet, so the number of requests this can cause is
   * bounded: answers are remembered (refusals too) and new ids are rationed.
   */
  async function webhookKey(kid: string, nowMs: number): Promise<WebhookKey | null> {
    const cached = keyCache.get(kid);
    if (cached) {
      if (nowMs < cached.freshUntil) return cached.key;
      if (cached.retryAt !== undefined && nowMs < cached.retryAt) return null;
    }
    const pending = keyLookups.get(kid);
    if (pending) return pending;
    // A key Plaid vouched for before is refreshed outside the ration, so a flood of
    // made-up ids cannot stop genuine webhooks from being checked.
    const known = cached?.key ?? null;
    if (known === null && !mayLookUpNewKey(nowMs)) return null;

    const lookup = post<{ key?: WebhookKey | null }>("/webhook_verification_key/get", {
      key_id: kid,
    })
      .then((result): WebhookKey | null => {
        const key = result.key;
        if (typeof key !== "object" || key === null) throw new Error("no key");
        remember(kid, { key, freshUntil: nowMs + KEY_LIFETIME_MS });
        return key;
      })
      .catch((): null => {
        remember(
          kid,
          known === null
            ? { key: null, freshUntil: nowMs + UNKNOWN_KEY_LIFETIME_MS }
            : { key: known, freshUntil: 0, retryAt: nowMs + KEY_RETRY_MS },
        );
        return null;
      })
      .finally(() => {
        keyLookups.delete(kid);
      });
    keyLookups.set(kid, lookup);
    return lookup;
  }

  return {
    id: "plaid",

    async beginConnect(userId: string, existing?: ConnectionRef): Promise<ConnectSession> {
      const common = {
        client_name: "Warren",
        language: "en",
        country_codes: ["CA"],
        // An opaque id only: never an email or a name.
        user: { client_user_id: userId },
        ...(config.redirectUri ? { redirect_uri: config.redirectUri } : {}),
      };
      const create = (body: Record<string, unknown>) =>
        post<{ link_token: string }>("/link/token/create", body);
      if (existing?.accessToken) {
        try {
          // Update mode: the same connection, signed in again. No products are named.
          const result = await create({ ...common, access_token: existing.accessToken });
          return { kind: "link_token", value: result.link_token };
        } catch (error) {
          // Plaid no longer has this connection, so there is nothing to sign in to again.
          // The user connects anew instead; completeConnect then hands back a new token.
          if (!(error instanceof ProviderError) || !ITEM_GONE.has(error.code)) throw error;
        }
      }
      const result = await create({
        ...common,
        products: ["transactions"],
        transactions: { days_requested: DAYS_REQUESTED },
        ...(config.webhookUrl ? { webhook: config.webhookUrl } : {}),
      });
      return { kind: "link_token", value: result.link_token };
    },

    async completeConnect(_userId: string, payload: unknown): Promise<NewConnection> {
      const given = (payload ?? {}) as { publicToken?: unknown; institution?: unknown };
      if (typeof given.publicToken !== "string" || given.publicToken === "") {
        // Update mode hands back nothing to exchange: the saved token keeps working.
        return { institution: "", providerItemId: null, accessToken: null };
      }
      const result = await post<{ access_token: string; item_id: string }>(
        "/item/public_token/exchange",
        {
          public_token: given.publicToken,
        },
      );
      const institution =
        typeof given.institution === "string" ? given.institution.trim().slice(0, 80) : "";
      return {
        institution: institution || "Bank",
        providerItemId: result.item_id,
        accessToken: result.access_token,
      };
    },

    async fetchAccounts(conn: ConnectionRef): Promise<RawAccount[]> {
      const result = await post<{ accounts: PlaidAccount[] }>("/accounts/get", {
        access_token: requireToken(conn),
      });
      const today = config.today();
      return result.accounts
        .map((a) => mapPlaidAccount(a, today))
        .filter((a): a is RawAccount => a !== null);
    },

    /**
     * Everything that changed since the cursor, in one page. Plaid asks that a sync
     * interrupted by new data starts again from the cursor it began with, so the pages
     * are gathered here and the new cursor is only handed back once all of them are in.
     */
    async fetchActivity(conn: ConnectionRef, cursor?: string | null): Promise<ActivityPage> {
      const accessToken = requireToken(conn);
      for (let attempt = 0; ; attempt++) {
        try {
          const latest = new Map<string, RawTransaction>();
          const removed = new Map<string, { providerAccountId: string; providerId: string }>();
          let at = cursor ?? null;
          for (let pages = 0; ; pages++) {
            if (pages >= MAX_PAGES) {
              throw new ProviderError(
                "temporary",
                "TOO_MANY_PAGES",
                "Your bank sent more than Warren could read in one go.",
              );
            }
            const page = await syncPage(accessToken, at);
            for (const gone of page.removed) {
              latest.delete(gone.transaction_id);
              removed.set(gone.transaction_id, {
                providerAccountId: gone.account_id,
                providerId: gone.transaction_id,
              });
            }
            for (const t of [...page.added, ...page.modified]) {
              if (t.pending) {
                // Pending charges change or vanish; Warren counts money only once it
                // posts. One that was posted and went back to pending must go.
                latest.delete(t.transaction_id);
                removed.set(t.transaction_id, {
                  providerAccountId: t.account_id,
                  providerId: t.transaction_id,
                });
              } else {
                // A posted transaction is stored or updated in place by its id. It must
                // never also be listed as removed: removals are applied after additions,
                // so it would be deleted again.
                latest.set(t.transaction_id, mapPlaidTransaction(t));
                removed.delete(t.transaction_id);
              }
            }
            at = page.next_cursor || at;
            if (!page.has_more) break;
          }
          return {
            added: [...latest.values()],
            removed: [...removed.values()],
            cursor: at,
            hasMore: false,
          };
        } catch (error) {
          const restart =
            error instanceof ProviderError &&
            error.code === "TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION";
          if (!restart || attempt >= MAX_RESTARTS) throw error;
        }
      }
    },

    async remove(conn: ConnectionRef): Promise<void> {
      if (!conn.accessToken) return;
      try {
        await post("/item/remove", { access_token: conn.accessToken });
      } catch (error) {
        // Already gone on Plaid's side is the outcome that was wanted.
        if (error instanceof ProviderError && error.kind === "auth") return;
        throw error;
      }
    },

    async verifyWebhook(
      header: string | null,
      rawBody: string,
      now: Date = new Date(),
    ): Promise<boolean> {
      try {
        if (!header || header.length > MAX_WEBHOOK_HEADER) return false;
        const parts = header.split(".");
        if (parts.length !== 3) return false;
        const [head, payload, signature] = parts;
        if (!head || !payload || !signature) return false;
        const decode = (part: string) =>
          JSON.parse(Buffer.from(part, "base64url").toString("utf8")) as Record<string, unknown>;
        const { alg, kid } = decode(head);
        if (alg !== "ES256" || typeof kid !== "string" || !KEY_ID.test(kid)) return false;
        const signed = Buffer.from(signature, "base64url");
        if (signed.length !== SIGNATURE_BYTES) return false;

        // Everything that can be checked without the key is checked first, so a request
        // that could never pass does not cost a call to Plaid. These claims are not yet
        // proven; the signature check below is what proves them.
        const claims = decode(payload);
        const iat = claims.iat;
        if (typeof iat !== "number") return false;
        const age = now.getTime() / 1000 - iat;
        if (!Number.isFinite(age) || age > 300 || age < -60) return false;
        const expected = Buffer.from(String(claims.request_body_sha256 ?? ""), "utf8");
        const actual = Buffer.from(
          createHash("sha256").update(rawBody, "utf8").digest("hex"),
          "utf8",
        );
        if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return false;

        const key = await webhookKey(kid, now.getTime());
        // A key Plaid has given an expiry is one it has retired.
        if (key === null || key.expired_at != null) return false;

        return verifySignature(
          "sha256",
          Buffer.from(`${head}.${payload}`),
          { key: createPublicKey({ key, format: "jwk" }), dsaEncoding: "ieee-p1363" },
          signed,
        );
      } catch {
        return false;
      }
    },
  };
}

/** What Warren needs from a Plaid webhook body: which connection it is about. */
export function plaidWebhookItemId(rawBody: string): string | null {
  try {
    const body = JSON.parse(rawBody) as { item_id?: unknown };
    return typeof body.item_id === "string" && body.item_id !== "" ? body.item_id : null;
  } catch {
    return null;
  }
}
