/**
 * The shapes that cross the wire between Warren's server and its clients. The server
 * validates what it receives and what it sends against these; the web app and the phone
 * app get their types from the same place, so the two sides cannot drift apart.
 *
 * Money is whole cents. Dates are YYYY-MM-DD. Times are ISO 8601 strings.
 */
import { z } from "zod";
import {
  accountSchema,
  accountTypeSchema,
  alertSchema,
  CAN_BE_SPENDING,
  connectionSchema,
  currencySchema,
  holdingSchema,
  idSchema,
  isoDateSchema,
  minorUnitsSchema,
  recurringSeriesSchema,
  registeredTypeSchema,
  seriesKindSchema,
  sourceSchema,
  transactionSchema,
} from "../model";

// --- Errors --------------------------------------------------------------------------

export const apiErrorCodeSchema = z.enum([
  "unauthenticated",
  "not_found",
  "invalid_request",
  "forbidden",
  "conflict",
  "provider_unavailable",
  "unreadable_file",
  "rate_limited",
  "internal",
]);
export type ApiErrorCode = z.infer<typeof apiErrorCodeSchema>;

/** Every failed request answers with this body. `message` is safe to show to the user. */
export const apiErrorSchema = z.object({
  error: z.object({
    code: apiErrorCodeSchema,
    message: z.string(),
    /** For `invalid_request`: which fields were wrong, by path. */
    fields: z.record(z.string(), z.string()).optional(),
  }),
});
export type ApiErrorBody = z.infer<typeof apiErrorSchema>;

const okSchema = z.object({ ok: z.literal(true) });

// --- Accounts ------------------------------------------------------------------------

export const accountsResponseSchema = z.object({ accounts: z.array(accountSchema) });
export const accountResponseSchema = z.object({ account: accountSchema });

/** Why an account of another type cannot be made day-to-day (`CAN_BE_SPENDING`). */
export const ONLY_SPENDING_TYPES =
  "Only a chequing, savings or credit card account can be day-to-day.";

export const createAccountRequestSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    type: accountTypeSchema,
    registeredType: registeredTypeSchema.optional(),
    currency: currencySchema,
    /** Signed as stored: a debt is negative. */
    balance: minorUnitsSchema,
    isSpending: z.boolean().optional(),
  })
  .refine((account) => account.isSpending !== true || CAN_BE_SPENDING[account.type], {
    message: ONLY_SPENDING_TYPES,
    path: ["isSpending"],
  });

export const updateAccountRequestSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    balance: minorUnitsSchema,
    isSpending: z.boolean(),
  })
  .partial()
  .refine((patch) => Object.keys(patch).length > 0, "Nothing to change");

export const importResponseSchema = z.object({
  format: z.enum(["cibc-csv", "ofx"]),
  added: z.number().int().nonnegative(),
  skipped: z.number().int().nonnegative(),
});

// --- Connections ---------------------------------------------------------------------

export const connectionsResponseSchema = z.object({
  connections: z.array(connectionSchema),
  /** The kinds of institution this installation can connect to: those with keys set. */
  available: z.array(sourceSchema),
});

export const beginConnectRequestSchema = z.object({
  provider: sourceSchema,
  /** Set to sign in again to an existing connection. */
  connectionId: idSchema.optional(),
});
export const beginConnectResponseSchema = z.object({
  session: z.object({
    kind: z.enum(["link_token", "redirect", "none"]),
    value: z.string().nullable(),
  }),
});

export const completeConnectRequestSchema = z.object({
  provider: sourceSchema,
  connectionId: idSchema.optional(),
  /** Whatever the provider's own sign-in handed back. Its shape is the adapter's business. */
  payload: z.unknown(),
});
export const connectionResponseSchema = z.object({ connection: connectionSchema });
export const syncResponseSchema = z.object({ queued: z.boolean() });

// --- Transactions and holdings -------------------------------------------------------

export const transactionsQuerySchema = z.object({
  accountId: idSchema.optional(),
  seriesId: idSchema.optional(),
  from: isoDateSchema.optional(),
  to: isoDateSchema.optional(),
  q: z.string().trim().min(1).max(100).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
  /** A previous page's `nextCursor`: the last row's date and id, `2026-11-05_<id>`. */
  cursor: z
    .string()
    .max(100)
    .refine((value) => {
      const match = /^(\d{4}-\d{2}-\d{2})_.+$/s.exec(value);
      return match !== null && isoDateSchema.safeParse(match[1]).success;
    }, "Expected the nextCursor of an earlier page")
    .optional(),
});
export const transactionsResponseSchema = z.object({
  items: z.array(transactionSchema),
  nextCursor: z.string().nullable(),
});
export const holdingsResponseSchema = z.object({ holdings: z.array(holdingSchema) });

// --- Recurring -----------------------------------------------------------------------

export const seriesViewSchema = recurringSeriesSchema.extend({
  /** The user's name for it, or a readable merchant name. */
  label: z.string(),
  /** In the series' own currency. */
  monthlyAmount: minorUnitsSchema,
  yearlyAmount: minorUnitsSchema,
  /** Included in the figures shown on Home. */
  counted: z.boolean(),
  /** Waiting for the user to say yes or no. */
  needsReview: z.boolean(),
});
export type SeriesView = z.infer<typeof seriesViewSchema>;

export const recurringResponseSchema = z.object({
  currency: currencySchema,
  series: z.array(seriesViewSchema),
  /** Counted subscriptions and bills only, never saving or income, in the display currency. */
  totals: z.object({ monthly: minorUnitsSchema, yearly: minorUnitsSchema }),
});

export const updateSeriesRequestSchema = z
  .object({
    /** confirm: it is real. dismiss: it is not recurring. cancel: I cancelled it. restore: undo. */
    action: z.enum(["confirm", "dismiss", "cancel", "restore"]),
    displayName: z.string().trim().min(1).max(80).nullable(),
    kind: seriesKindSchema.exclude(["income"]),
  })
  .partial()
  .refine((patch) => Object.keys(patch).length > 0, "Nothing to change");
export const seriesResponseSchema = z.object({ series: seriesViewSchema });

// --- Cash flow (spec 5.5 and 14) ------------------------------------------------------

export const projectedItemSchema = z.object({
  seriesId: idSchema.nullable(),
  label: z.string(),
  kind: z.union([seriesKindSchema, z.literal("hypothetical")]),
  date: isoDateSchema,
  amount: minorUnitsSchema,
  overdue: z.boolean(),
  balanceAfter: minorUnitsSchema,
});

export const headlineSchema = z.object({
  state: z.enum([
    "no_accounts",
    "needs_history",
    "short",
    "short_unless_set_aside",
    "covered_pay_due",
    "covered_until_payday",
    "covered_until_month_end",
  ]),
  until: isoDateSchema,
  shortBy: minorUnitsSchema,
});

/** What the 30-day card says, from the same test as the headline (spec 14.6, 14.9). */
export const outlookSchema = z.object({
  state: z.enum(["short", "short_later", "above_zero"]),
  /** How far below zero for "short" and "short_later"; otherwise the lowest balance. */
  amount: minorUnitsSchema.nonnegative(),
  date: isoDateSchema,
  /** Deposits the line draws although they are due and have not arrived. */
  unpostedTotal: minorUnitsSchema.nonnegative(),
  unpostedCount: z.number().int().nonnegative(),
  unpostedLabel: z.string().nullable(),
});
export type OutlookView = z.infer<typeof outlookSchema>;

export const projectionSchema = z.object({
  currency: currencySchema,
  today: isoDateSchema,
  spendableNow: minorUnitsSchema,
  horizon: isoDateSchema,
  horizonReason: z.enum(["payday", "payday_due", "month_end"]),
  committed: z.array(projectedItemSchema),
  committedTotal: minorUnitsSchema,
  /**
   * Deposits other than the main pay expected after today and before the horizon. With
   * the accounts, `committedTotal` and `setAside` they add up to `spare`.
   */
  expectedIncome: z.array(projectedItemSchema),
  expectedIncomeTotal: minorUnitsSchema,
  setAside: minorUnitsSchema,
  spare: minorUnitsSchema,
  lookAhead: z.array(projectedItemSchema),
  /**
   * The lowest point of the drawn line, for the chart's marker only. The line counts
   * deposits that are due and have not arrived; `outlook` does not.
   */
  lowestBalance: minorUnitsSchema,
  lowestBalanceDate: isoDateSchema,
  outlook: outlookSchema,
  shortfall: z.boolean(),
  chargesCounted: z.number().int().nonnegative(),
  awaitingReview: z.number().int().nonnegative(),
  headline: headlineSchema,
});
export type ProjectionView = z.infer<typeof projectionSchema>;

export const cashFlowResponseSchema = z.object({
  projection: projectionSchema,
  /** The spending accounts behind "spendable now", in the display currency. */
  accounts: z.array(
    z.object({
      id: idSchema,
      name: z.string(),
      type: accountTypeSchema,
      balance: minorUnitsSchema,
      balanceAsOf: isoDateSchema.nullable(),
    }),
  ),
  /** Null until there are three completed pay periods to compare with. */
  pace: z
    .object({
      periodStart: isoDateSchema,
      current: minorUnitsSchema,
      usual: minorUnitsSchema,
      periodsCompared: z.number().int().positive(),
    })
    .nullable(),
});
export type CashFlowResponse = z.infer<typeof cashFlowResponseSchema>;

export const whatIfRequestSchema = z.object({
  /** A positive number of cents. */
  amount: minorUnitsSchema.positive().max(100_000_000),
  date: isoDateSchema,
});
export const whatIfResponseSchema = z.object({ projection: projectionSchema });

export const keptResponseSchema = z.object({
  currency: currencySchema,
  /** Completed pay periods, oldest first, at most six. */
  periods: z.array(
    z.object({
      start: isoDateSchema,
      end: isoDateSchema,
      moneyIn: minorUnitsSchema,
      moneyOut: minorUnitsSchema,
      kept: minorUnitsSchema,
    }),
  ),
  /**
   * True when the newest period listed is the one that ended with the latest pay. False
   * when an account's history stops early and later periods are left out, or when there
   * are no periods; then a period is named by its dates, not as "the last pay period".
   */
  newestIsLatest: z.boolean(),
});
export type KeptResponse = z.infer<typeof keptResponseSchema>;

export const setAsideSchema = z.object({
  id: idSchema,
  amount: minorUnitsSchema.positive(),
  currency: currencySchema,
  createdAt: z.string(),
});
export const setAsidesResponseSchema = z.object({
  setAsides: z.array(setAsideSchema),
  total: minorUnitsSchema,
});
export const createSetAsideRequestSchema = z.object({
  amount: minorUnitsSchema.positive().max(100_000_000),
});
export const setAsideResponseSchema = z.object({ setAside: setAsideSchema });

// --- Digest, alerts, net worth --------------------------------------------------------

export const digestResponseSchema = z.object({
  /** When Home was last opened; null on a first visit. */
  since: z.string().nullable(),
  /** Unresolved alerts raised since then, newest first. */
  alerts: z.array(alertSchema),
  /** Regular charges waiting for a yes or no. */
  reviewCount: z.number().int().nonnegative(),
  /** Counted regular charges that posted since then, as expected. */
  postedCount: z.number().int().nonnegative(),
});

export const alertsResponseSchema = z.object({ alerts: z.array(alertSchema) });
export const updateAlertRequestSchema = z.object({ read: z.literal(true) });
export const alertResponseSchema = z.object({ alert: alertSchema });

export const netWorthResponseSchema = z.object({
  currency: currencySchema,
  series: z.array(z.object({ date: isoDateSchema, netWorth: minorUnitsSchema })),
  breakdown: z.object({
    assets: minorUnitsSchema,
    liabilities: minorUnitsSchema,
    netWorth: minorUnitsSchema,
    byType: z.record(accountTypeSchema, minorUnitsSchema),
  }),
});

// --- Preferences ---------------------------------------------------------------------

/** How the user wants Warren to reach them. Read and written whole. */
export const preferencesSchema = z.object({
  /** Email the warnings in `EMAILED_AT_ONCE` as they are raised. On unless turned off. */
  emailWarnings: z.boolean(),
});
export type Preferences = z.infer<typeof preferencesSchema>;

export { okSchema };
