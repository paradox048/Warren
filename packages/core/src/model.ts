/**
 * The shared vocabulary of Warren. Every package and every API payload uses these shapes.
 *
 * Sign conventions (spec 13.1):
 *  - a transaction amount is negative when money leaves the account;
 *  - a balance is negative for a liability (a credit card with $400 owing is -40000).
 */
import { z } from "zod";
import { isIsoDate } from "./dates";

export const isoDateSchema = z.string().refine(isIsoDate, "Expected a YYYY-MM-DD calendar date");
export const currencySchema = z.string().regex(/^[A-Z]{3}$/, "Expected a three-letter currency");
/** Integer minor units (cents). */
export const minorUnitsSchema = z.number().int().safe();
export const idSchema = z.string().min(1);

export const accountTypeSchema = z.enum([
  "chequing",
  "savings",
  "credit",
  "investment",
  "loan",
  "asset",
]);
export type AccountType = z.infer<typeof accountTypeSchema>;

/** Account types whose balance is money owed. */
export const LIABILITY_TYPES: readonly AccountType[] = ["credit", "loan"];

/** Account types that count as spending accounts unless the user says otherwise. */
export const DEFAULT_SPENDING_TYPES: readonly AccountType[] = ["chequing", "credit"];

/**
 * Which account types may be day-to-day (`isSpending`). Day-to-day money counts towards
 * what is spare, so an investment, a loan or an asset never is, whatever a client sends.
 * A new account type does not compile until it is decided here.
 */
export const CAN_BE_SPENDING = {
  chequing: true,
  savings: true,
  credit: true,
  investment: false,
  loan: false,
  asset: false,
} as const satisfies Record<AccountType, boolean>;

export const registeredTypeSchema = z.enum(["none", "tfsa", "rrsp", "fhsa", "resp", "other"]);
export type RegisteredType = z.infer<typeof registeredTypeSchema>;

export const sourceSchema = z.enum(["plaid", "snaptrade", "import", "manual"]);
export type Source = z.infer<typeof sourceSchema>;

export const intervalSchema = z.enum([
  "weekly",
  "biweekly",
  "monthly",
  "bimonthly",
  "quarterly",
  "yearly",
]);

export const connectionStatusSchema = z.enum([
  "healthy",
  "degraded",
  "needs_reconnect",
  "disconnected",
]);
export type ConnectionStatus = z.infer<typeof connectionStatusSchema>;

export const connectionSchema = z.object({
  id: idSchema,
  provider: sourceSchema,
  institution: z.string(),
  status: connectionStatusSchema,
  lastSyncedAt: z.string().nullable(),
  lastErrorCode: z.string().nullable(),
  lastErrorReason: z.string().nullable(),
});
export type Connection = z.infer<typeof connectionSchema>;

export const accountSchema = z.object({
  id: idSchema,
  connectionId: idSchema.nullable(),
  name: z.string().min(1),
  type: accountTypeSchema,
  registeredType: registeredTypeSchema,
  currency: currencySchema,
  balance: minorUnitsSchema,
  balanceAsOf: isoDateSchema.nullable(),
  /** Day-to-day money moves through this account; it counts towards "left to spend". */
  isSpending: z.boolean(),
});
export type Account = z.infer<typeof accountSchema> & {
  /**
   * The last day through which Warren holds this account's transactions in full: the day
   * of its last successful sync, or the end of the latest statement imported into it.
   * Null or absent when neither has happened. A balance typed in by hand never sets it.
   *
   * Kept on the server: it is not part of `accountSchema`, so API responses, which are
   * parsed through that schema, do not carry it.
   */
  readonly historyThrough?: string | null;
};

export const transactionSchema = z.object({
  id: idSchema,
  accountId: idSchema,
  date: isoDateSchema,
  amount: minorUnitsSchema,
  currency: currencySchema,
  /** Text exactly as the bank or provider gave it. Kept so merchant rules can be re-run. */
  description: z.string(),
  merchant: z.string(),
  category: z.string().nullable(),
  source: sourceSchema,
  providerId: z.string().nullable(),
  /** Set on both halves of a transfer between the user's own accounts. */
  transferPairId: idSchema.nullable(),
  seriesId: idSchema.nullable(),
});
export type Transaction = z.infer<typeof transactionSchema>;

export const holdingSchema = z.object({
  id: idSchema,
  accountId: idSchema,
  symbol: z.string(),
  name: z.string(),
  quantity: z.number(),
  value: minorUnitsSchema,
  currency: currencySchema,
  asOf: isoDateSchema,
});
export type Holding = z.infer<typeof holdingSchema>;

export const balanceSnapshotSchema = z.object({
  accountId: idSchema,
  date: isoDateSchema,
  balance: minorUnitsSchema,
  currency: currencySchema,
});
export type BalanceSnapshot = z.infer<typeof balanceSnapshotSchema>;

export const seriesKindSchema = z.enum(["subscription", "bill", "income", "saving"]);
export type SeriesKind = z.infer<typeof seriesKindSchema>;

/** Which stream of transactions a series was found in. Unlike `kind`, the user cannot change it. */
export const seriesDirectionSchema = z.enum(["outflow", "income", "saving"]);
export type SeriesDirection = z.infer<typeof seriesDirectionSchema>;

export const confidenceSchema = z.enum(["high", "low"]);
export type Confidence = z.infer<typeof confidenceSchema>;

export const seriesStatusSchema = z.enum(["active", "cancelled", "dismissed", "ended"]);
export type SeriesStatus = z.infer<typeof seriesStatusSchema>;

export const amountKindSchema = z.enum(["fixed", "variable"]);
export type AmountKind = z.infer<typeof amountKindSchema>;

export const recurringSeriesSchema = z.object({
  id: idSchema,
  accountId: idSchema,
  merchant: z.string(),
  /** Name chosen by the user, if any. */
  displayName: z.string().nullable(),
  kind: seriesKindSchema,
  direction: seriesDirectionSchema,
  interval: intervalSchema,
  /** Size of one occurrence, always positive. `direction` says which way it flows. */
  amount: minorUnitsSchema.nonnegative(),
  currency: currencySchema,
  amountKind: amountKindSchema,
  confidence: confidenceSchema,
  status: seriesStatusSchema,
  /** The user has confirmed this series is real. */
  confirmed: z.boolean(),
  /** Date of the most recent matching transaction. */
  lastDate: isoDateSchema,
  nextDate: isoDateSchema,
  occurrences: z.number().int().nonnegative(),
});
export type RecurringSeries = z.infer<typeof recurringSeriesSchema>;

export const priceChangeSchema = z.object({
  seriesId: idSchema,
  date: isoDateSchema,
  oldAmount: minorUnitsSchema,
  newAmount: minorUnitsSchema,
});
export type PriceChange = z.infer<typeof priceChangeSchema>;

export const alertTypeSchema = z.enum([
  "price_increase",
  "charged_after_cancel",
  "possible_duplicate",
  "new_series",
  "shortfall",
  "connection_failing",
  "needs_reconnect",
]);
export type AlertType = z.infer<typeof alertTypeSchema>;

/**
 * Which alerts are emailed as soon as they are raised: the ones that can still be acted
 * on before money is lost. The others are shown in Warren only; a weekly summary of them
 * is planned and not built. A new alert type does not compile until it is decided here.
 */
export const EMAILED_AT_ONCE = {
  shortfall: true,
  needs_reconnect: true,
  charged_after_cancel: true,
  possible_duplicate: true,
  price_increase: false,
  new_series: false,
  connection_failing: false,
} as const satisfies Record<AlertType, boolean>;

export type EmailedAlertType = {
  [T in AlertType]: (typeof EMAILED_AT_ONCE)[T] extends true ? T : never;
}[AlertType];

export const EMAILED_ALERT_TYPES: readonly EmailedAlertType[] = alertTypeSchema.options.filter(
  (type): type is EmailedAlertType => EMAILED_AT_ONCE[type],
);

export const alertSchema = z.object({
  id: idSchema,
  type: alertTypeSchema,
  seriesId: idSchema.nullable(),
  connectionId: idSchema.nullable(),
  /** Identifies the event, so the same event never raises a second alert. */
  dedupeKey: z.string(),
  message: z.string(),
  createdAt: z.string(),
  readAt: z.string().nullable(),
  resolvedAt: z.string().nullable(),
});
export type Alert = z.infer<typeof alertSchema>;

/** True when a series should be counted in figures shown to the user (spec 13.8). */
export function isCounted(
  series: Pick<RecurringSeries, "status" | "confidence" | "confirmed">,
): boolean {
  return series.status === "active" && (series.confidence === "high" || series.confirmed);
}

/** True when a series is waiting for the user to confirm or dismiss it. */
export function needsReview(
  series: Pick<RecurringSeries, "status" | "confidence" | "confirmed">,
): boolean {
  return series.status === "active" && series.confidence === "low" && !series.confirmed;
}
