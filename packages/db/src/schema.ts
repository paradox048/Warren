/**
 * PostgreSQL schema (spec 6 and 13.10).
 *
 * Conventions:
 *  - money is `bigint` minor units (cents) beside a three-letter currency;
 *  - calendar dates are `date` columns read as "YYYY-MM-DD" strings;
 *  - every user-owned table carries `user_id` directly, so each query can filter on it
 *    without a join and row-level security can be switched on later.
 */
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  char,
  date,
  doublePrecision,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";

const id = () =>
  text("id")
    .primaryKey()
    .$defaultFn(() => randomUUID());
const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
const money = (name: string) => bigint(name, { mode: "number" });
const currency = (name = "currency") => char(name, { length: 3 });
const day = (name: string) => date(name, { mode: "string" });

// --- Sign-in (managed by Better Auth; field names are the ones it expects) ----------

export const users = pgTable("users", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: boolean("email_verified").notNull().default(false),
  image: text("image"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  /** Set by Better Auth's two-factor plugin once an authenticator app is confirmed. */
  twoFactorEnabled: boolean("two_factor_enabled").notNull().default(false),
});

export const sessions = pgTable(
  "sessions",
  {
    id: text("id").primaryKey(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    token: text("token").notNull().unique(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
  },
  (t) => [index("sessions_user_idx").on(t.userId)],
);

export const authAccounts = pgTable(
  "auth_accounts",
  {
    id: text("id").primaryKey(),
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: timestamp("access_token_expires_at", { withTimezone: true }),
    refreshTokenExpiresAt: timestamp("refresh_token_expires_at", { withTimezone: true }),
    scope: text("scope"),
    password: text("password"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("auth_accounts_user_idx").on(t.userId)],
);

export const verifications = pgTable("verifications", {
  id: text("id").primaryKey(),
  identifier: text("identifier").notNull(),
  value: text("value").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * An authenticator app secret and its backup codes, for Better Auth's two-factor plugin.
 * Both are encrypted by Better Auth with AUTH_SECRET before they are stored.
 */
export const twoFactors = pgTable(
  "two_factors",
  {
    id: text("id").primaryKey(),
    secret: text("secret").notNull(),
    backupCodes: text("backup_codes").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** False between "turn on" and the first code from the app. */
    verified: boolean("verified").notNull().default(true),
    failedVerificationCount: integer("failed_verification_count").notNull().default(0),
    lockedUntil: timestamp("locked_until", { withTimezone: true }),
  },
  (t) => [index("two_factors_user_idx").on(t.userId)],
);

/** Better Auth's rate-limit counters, one row per address and path. Not tied to a user. */
export const rateLimits = pgTable("rate_limits", {
  id: text("id").primaryKey(),
  key: text("key").notNull().unique(),
  count: integer("count").notNull(),
  /** Milliseconds since 1970, as Better Auth writes it. */
  lastRequest: bigint("last_request", { mode: "number" }).notNull(),
});

/**
 * What happened to an account's security, shown to its owner on Settings. Holds no
 * password, token or code. `user_id` is null only for "account_deleted", written after
 * the user and everything else under them are gone.
 */
export const securityEvents = pgTable(
  "security_events",
  {
    id: id(),
    userId: text("user_id").references(() => users.id, { onDelete: "cascade" }),
    type: text("type").notNull(),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
    /** The client address when the app is told it sits behind a proxy; otherwise null. */
    ip: text("ip"),
    /** A short summary such as "Firefox on Windows", never the full header. */
    userAgent: text("user_agent"),
  },
  (t) => [index("security_events_user_at_idx").on(t.userId, t.at)],
);

const userId = () =>
  text("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" });

// --- Connections to institutions ---------------------------------------------------

export const connections = pgTable(
  "connections",
  {
    id: id(),
    userId: userId(),
    provider: text("provider").notNull(),
    institution: text("institution").notNull(),
    /** The provider's own id for this connection; webhooks are looked up by it. */
    providerItemId: text("provider_item_id"),
    /** AES-256-GCM ciphertext. Null once disconnected. */
    accessTokenEnc: text("access_token_enc"),
    cursor: text("cursor"),
    status: text("status").notNull().default("healthy"),
    consecutiveFailures: integer("consecutive_failures").notNull().default(0),
    lastSyncedAt: timestamp("last_synced_at", { withTimezone: true }),
    lastErrorCode: text("last_error_code"),
    lastErrorReason: text("last_error_reason"),
    createdAt: createdAt(),
  },
  (t) => [
    index("connections_user_idx").on(t.userId),
    uniqueIndex("connections_provider_item_idx")
      .on(t.provider, t.providerItemId)
      .where(sql`${t.providerItemId} is not null`),
  ],
);

/** A provider's own identity for one of our users. SnapTrade needs it before any connection exists. */
export const providerUsers = pgTable(
  "provider_users",
  {
    id: id(),
    userId: userId(),
    provider: text("provider").notNull(),
    externalUserId: text("external_user_id").notNull(),
    secretEnc: text("secret_enc").notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("provider_users_user_provider_idx").on(t.userId, t.provider)],
);

// --- Accounts and what is in them --------------------------------------------------

export const accounts = pgTable(
  "accounts",
  {
    id: id(),
    userId: userId(),
    connectionId: text("connection_id").references(() => connections.id, { onDelete: "cascade" }),
    providerAccountId: text("provider_account_id"),
    name: text("name").notNull(),
    type: text("type").notNull(),
    registeredType: text("registered_type").notNull().default("none"),
    currency: currency().notNull(),
    /** Negative for a liability. */
    balance: money("balance").notNull().default(0),
    balanceAsOf: day("balance_as_of"),
    /**
     * The first and last day of the newest unbroken stretch of days for which the
     * account's transactions are held in full. Worked out from `history_ranges` and kept
     * here so that reading an account needs no join. Both are null until a sync or a
     * statement import has said anything. Never set by a balance typed in by hand.
     */
    historyFrom: day("history_from"),
    historyThrough: day("history_through"),
    isSpending: boolean("is_spending").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    index("accounts_user_idx").on(t.userId),
    uniqueIndex("accounts_connection_provider_idx")
      .on(t.connectionId, t.providerAccountId)
      .where(sql`${t.providerAccountId} is not null`),
  ],
);

/**
 * The stretches of days for which an account's transactions are held in full. Each
 * statement import and each sync proves one stretch; stretches that touch or overlap are
 * stored as one. Two rows for one account therefore always have a gap of days between
 * them that nothing has covered yet.
 */
export const historyRanges = pgTable(
  "history_ranges",
  {
    id: id(),
    userId: userId(),
    accountId: text("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    /** First and last day, both included. */
    start: day("start").notNull(),
    end: day("end").notNull(),
  },
  (t) => [index("history_ranges_account_idx").on(t.accountId)],
);

export const recurringSeries = pgTable(
  "recurring_series",
  {
    id: id(),
    userId: userId(),
    accountId: text("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    merchant: text("merchant").notNull(),
    displayName: text("display_name"),
    kind: text("kind").notNull(),
    direction: text("direction").notNull(),
    interval: text("interval").notNull(),
    amount: money("amount").notNull(),
    currency: currency().notNull(),
    amountKind: text("amount_kind").notNull(),
    confidence: text("confidence").notNull(),
    status: text("status").notNull().default("active"),
    confirmed: boolean("confirmed").notNull().default(false),
    lastDate: day("last_date").notNull(),
    nextDate: day("next_date").notNull(),
    occurrences: integer("occurrences").notNull(),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("recurring_series_user_idx").on(t.userId)],
);

export const transactions = pgTable(
  "transactions",
  {
    id: id(),
    userId: userId(),
    accountId: text("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    date: day("date").notNull(),
    /** Negative when money leaves the account. */
    amount: money("amount").notNull(),
    currency: currency().notNull(),
    description: text("description").notNull(),
    merchant: text("merchant").notNull(),
    category: text("category"),
    source: text("source").notNull(),
    providerId: text("provider_id"),
    transferPairId: text("transfer_pair_id"),
    seriesId: text("series_id").references(() => recurringSeries.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [
    index("transactions_account_date_idx").on(t.accountId, t.date),
    index("transactions_user_date_idx").on(t.userId, t.date),
    index("transactions_series_idx").on(t.seriesId),
    uniqueIndex("transactions_account_provider_idx")
      .on(t.accountId, t.providerId)
      .where(sql`${t.providerId} is not null`),
  ],
);

export const holdings = pgTable(
  "holdings",
  {
    id: id(),
    userId: userId(),
    accountId: text("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    symbol: text("symbol").notNull(),
    name: text("name").notNull(),
    quantity: doublePrecision("quantity").notNull(),
    value: money("value").notNull(),
    currency: currency().notNull(),
    asOf: day("as_of").notNull(),
  },
  (t) => [index("holdings_account_idx").on(t.accountId)],
);

export const balanceSnapshots = pgTable(
  "balance_snapshots",
  {
    userId: userId(),
    accountId: text("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    date: day("date").notNull(),
    balance: money("balance").notNull(),
    currency: currency().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.accountId, t.date] }),
    index("balance_snapshots_user_date_idx").on(t.userId, t.date),
  ],
);

export const recurringPriceChanges = pgTable(
  "recurring_price_changes",
  {
    id: id(),
    userId: userId(),
    seriesId: text("series_id")
      .notNull()
      .references(() => recurringSeries.id, { onDelete: "cascade" }),
    date: day("date").notNull(),
    oldAmount: money("old_amount").notNull(),
    newAmount: money("new_amount").notNull(),
  },
  (t) => [uniqueIndex("recurring_price_changes_series_date_idx").on(t.seriesId, t.date)],
);

export const alerts = pgTable(
  "alerts",
  {
    id: id(),
    userId: userId(),
    type: text("type").notNull(),
    seriesId: text("series_id").references(() => recurringSeries.id, { onDelete: "cascade" }),
    connectionId: text("connection_id").references(() => connections.id, { onDelete: "cascade" }),
    /** One alert per event: a second insert with the same key is ignored. */
    dedupeKey: text("dedupe_key").notNull(),
    message: text("message").notNull(),
    createdAt: createdAt(),
    readAt: timestamp("read_at", { withTimezone: true }),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    /**
     * When the alert went out by email. Null until then, and null again when a resolved
     * alert is raised anew. Only types in `EMAILED_AT_ONCE` are ever set.
     */
    emailedAt: timestamp("emailed_at", { withTimezone: true }),
  },
  (t) => [uniqueIndex("alerts_user_dedupe_idx").on(t.userId, t.dedupeKey)],
);

/** Shared by all users: daily exchange rates. */
export const fxRates = pgTable(
  "fx_rates",
  {
    date: day("date").notNull(),
    from: currency("from_currency").notNull(),
    to: currency("to_currency").notNull(),
    rate: doublePrecision("rate").notNull(),
  },
  (t) => [primaryKey({ columns: [t.date, t.from, t.to] })],
);

/** Money the user has told Warren not to count as spare. Warren moves nothing (spec 14.5). */
export const setAsides = pgTable(
  "set_asides",
  {
    id: id(),
    userId: userId(),
    amount: money("amount").notNull(),
    currency: currency().notNull(),
    createdAt: createdAt(),
    /** Set when the user undoes it. A released set-aside no longer counts. */
    releasedAt: timestamp("released_at", { withTimezone: true }),
  },
  (t) => [index("set_asides_user_idx").on(t.userId)],
);

/**
 * How far each person has got: one row per step in `FUNNEL_STEPS`, written the first time
 * it is reached and never changed. Counted, without names or addresses, by `pnpm funnel`.
 * Deleting the user deletes their rows, so the funnel counts only people still here.
 */
export const funnelSteps = pgTable(
  "funnel_steps",
  {
    userId: userId(),
    step: text("step").notNull(),
    reachedAt: timestamp("reached_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.step] })],
);

/** One row per user: small facts about how they use Warren. */
export const userState = pgTable("user_state", {
  userId: text("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  /** When Home was last opened. The digest reports what changed since then (spec 14.8). */
  lastHomeVisitAt: timestamp("last_home_visit_at", { withTimezone: true }),
  /** Email warnings as they are raised. A user with no row here has it on. */
  emailWarnings: boolean("email_warnings").notNull().default(true),
});
