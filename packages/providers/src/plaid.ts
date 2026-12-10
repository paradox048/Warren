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

export function mapPlaidAccount(account: PlaidAccount, today: IsoDate): RawAccount | null {
  const mapped = mapPlaidAccountType(account.type, account.subtype);
  if (!mapped) return null;
  const amount = account.balances.current ?? account.balances.available ?? 0;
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

  // Keys Plaid signs webhooks with, by id. They rotate rarely.
  const keys = new Map<string, JsonWebKey & { expired_at?: number | null }>();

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
      const result = await post<{ link_token: string }>(
        "/link/token/create",
        existing?.accessToken
          ? // Update mode: the same connection, signed in again. No products are named.
            { ...common, access_token: existing.accessToken }
          : {
              ...common,
              products: ["transactions"],
              transactions: { days_requested: DAYS_REQUESTED },
              ...(config.webhookUrl ? { webhook: config.webhookUrl } : {}),
            },
      );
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
              // A changed transaction replaces what was stored: remove it, then add it.
              removed.set(t.transaction_id, {
                providerAccountId: t.account_id,
                providerId: t.transaction_id,
              });
              // Pending charges change or vanish; Warren counts money only once it posts.
              if (t.pending) latest.delete(t.transaction_id);
              else latest.set(t.transaction_id, mapPlaidTransaction(t));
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
        const [head, payload, signature] = (header ?? "").split(".");
        if (!head || !payload || !signature) return false;
        const decode = (part: string) =>
          JSON.parse(Buffer.from(part, "base64url").toString("utf8")) as Record<string, unknown>;
        const { alg, kid } = decode(head);
        if (alg !== "ES256" || typeof kid !== "string") return false;

        let key = keys.get(kid);
        if (!key) {
          key = (
            await post<{ key: JsonWebKey & { expired_at?: number | null } }>(
              "/webhook_verification_key/get",
              { key_id: kid },
            )
          ).key;
          keys.set(kid, key);
        }
        if (key.expired_at != null) return false;

        const genuine = verifySignature(
          "sha256",
          Buffer.from(`${head}.${payload}`),
          { key: createPublicKey({ key, format: "jwk" }), dsaEncoding: "ieee-p1363" },
          Buffer.from(signature, "base64url"),
        );
        if (!genuine) return false;

        const claims = decode(payload);
        const age = now.getTime() / 1000 - Number(claims.iat);
        if (!Number.isFinite(age) || age > 300 || age < -60) return false;

        const expected = Buffer.from(String(claims.request_body_sha256 ?? ""), "utf8");
        const actual = Buffer.from(
          createHash("sha256").update(rawBody, "utf8").digest("hex"),
          "utf8",
        );
        return expected.length === actual.length && timingSafeEqual(expected, actual);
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
