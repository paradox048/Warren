/** Converts database rows to the shared core types, dropping columns clients never see. */
import type {
  Account,
  AccountWithHistory,
  Alert,
  BalanceSnapshot,
  Connection,
  Holding,
  PriceChange,
  RecurringSeries,
  Transaction,
} from "@warren/core";
import type * as schema from "../schema";

type Row<T extends { $inferSelect: unknown }> = T["$inferSelect"];

export const toAccount = (r: Row<typeof schema.accounts>): AccountWithHistory => ({
  id: r.id,
  connectionId: r.connectionId,
  name: r.name,
  type: r.type as Account["type"],
  registeredType: r.registeredType as Account["registeredType"],
  currency: r.currency,
  balance: r.balance,
  balanceAsOf: r.balanceAsOf,
  historyFrom: r.historyFrom,
  historyThrough: r.historyThrough,
  isSpending: r.isSpending,
});

export const toTransaction = (r: Row<typeof schema.transactions>): Transaction => ({
  id: r.id,
  accountId: r.accountId,
  date: r.date,
  amount: r.amount,
  currency: r.currency,
  description: r.description,
  merchant: r.merchant,
  category: r.category,
  source: r.source as Transaction["source"],
  providerId: r.providerId,
  transferPairId: r.transferPairId,
  seriesId: r.seriesId,
});

export const toSeries = (r: Row<typeof schema.recurringSeries>): RecurringSeries => ({
  id: r.id,
  accountId: r.accountId,
  merchant: r.merchant,
  displayName: r.displayName,
  kind: r.kind as RecurringSeries["kind"],
  direction: r.direction as RecurringSeries["direction"],
  interval: r.interval as RecurringSeries["interval"],
  amount: r.amount,
  currency: r.currency,
  amountKind: r.amountKind as RecurringSeries["amountKind"],
  confidence: r.confidence as RecurringSeries["confidence"],
  status: r.status as RecurringSeries["status"],
  confirmed: r.confirmed,
  lastDate: r.lastDate,
  nextDate: r.nextDate,
  occurrences: r.occurrences,
});

export const toPriceChange = (r: Row<typeof schema.recurringPriceChanges>): PriceChange => ({
  seriesId: r.seriesId,
  date: r.date,
  oldAmount: r.oldAmount,
  newAmount: r.newAmount,
});

export const toHolding = (r: Row<typeof schema.holdings>): Holding => ({
  id: r.id,
  accountId: r.accountId,
  symbol: r.symbol,
  name: r.name,
  quantity: r.quantity,
  value: r.value,
  currency: r.currency,
  asOf: r.asOf,
});

export const toSnapshot = (r: Row<typeof schema.balanceSnapshots>): BalanceSnapshot => ({
  accountId: r.accountId,
  date: r.date,
  balance: r.balance,
  currency: r.currency,
});

export const toAlert = (r: Row<typeof schema.alerts>): Alert => ({
  id: r.id,
  type: r.type as Alert["type"],
  seriesId: r.seriesId,
  connectionId: r.connectionId,
  dedupeKey: r.dedupeKey,
  message: r.message,
  createdAt: r.createdAt.toISOString(),
  readAt: r.readAt?.toISOString() ?? null,
  resolvedAt: r.resolvedAt?.toISOString() ?? null,
});

/** The connection as clients see it: never the token or cursor. */
export const toConnection = (r: Row<typeof schema.connections>): Connection => ({
  id: r.id,
  provider: r.provider as Connection["provider"],
  institution: r.institution,
  status: r.status as Connection["status"],
  lastSyncedAt: r.lastSyncedAt?.toISOString() ?? null,
  lastErrorCode: r.lastErrorCode,
  lastErrorReason: r.lastErrorReason,
});
