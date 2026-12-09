/**
 * Builders for synthetic accounts and transactions. Used by tests across the repo and by
 * the demo dataset. Nothing here is real financial data.
 */
import { addDays, addInterval, type Interval, type IsoDate } from "../dates";
import { normaliseMerchant } from "../merchants/normalise";
import type { Account, AccountType, Transaction } from "../model";

let counter = 0;

/** Resets generated ids so a test file gets the same ids on every run. */
export function resetIds(): void {
  counter = 0;
}

function nextId(prefix: string): string {
  counter += 1;
  return `${prefix}${counter}`;
}

/** Converts dollars written in a test (16.49) to cents (1649) without float drift. */
export function cents(dollars: number): number {
  return Math.round(dollars * 100);
}

export function account(type: AccountType, overrides: Partial<Account> = {}): Account {
  const id = overrides.id ?? nextId("acct");
  return {
    id,
    connectionId: null,
    name: `${type} ${id}`,
    type,
    registeredType: "none",
    currency: "CAD",
    balance: 0,
    balanceAsOf: null,
    isSpending: type === "chequing" || type === "credit",
    ...overrides,
  };
}

export interface TxOptions {
  readonly accountId: string;
  readonly date: IsoDate;
  /** Dollars. Negative is money out. */
  readonly amount: number;
  readonly description: string;
  readonly currency?: string;
  readonly category?: string | null;
  readonly id?: string;
}

export function tx(options: TxOptions): Transaction {
  return {
    id: options.id ?? nextId("tx"),
    accountId: options.accountId,
    date: options.date,
    amount: cents(options.amount),
    currency: options.currency ?? "CAD",
    description: options.description,
    merchant: normaliseMerchant(options.description),
    category: options.category ?? null,
    source: "import",
    providerId: null,
    transferPairId: null,
    seriesId: null,
  };
}

export interface RepeatOptions {
  readonly accountId: string;
  readonly description: string;
  /** Dollars per occurrence; a function receives the occurrence number, starting at 0. */
  readonly amount: number | ((index: number) => number);
  readonly from: IsoDate;
  readonly count: number;
  readonly interval: Interval;
  /** Days to shift each occurrence, to imitate a billing date that drifts. */
  readonly drift?: (index: number) => number;
  /** Occurrence numbers to leave out, to imitate a missed charge. */
  readonly skip?: readonly number[];
  readonly currency?: string;
  readonly category?: string | null;
}

/** A run of transactions on a schedule: a subscription, a bill or a pay deposit. */
export function repeat(options: RepeatOptions): Transaction[] {
  const out: Transaction[] = [];
  for (let i = 0; i < options.count; i++) {
    if (options.skip?.includes(i)) continue;
    const scheduled = addInterval(options.from, options.interval, i);
    const amount = typeof options.amount === "function" ? options.amount(i) : options.amount;
    out.push(
      tx({
        accountId: options.accountId,
        date: addDays(scheduled, options.drift?.(i) ?? 0),
        amount,
        description: options.description,
        ...(options.currency === undefined ? {} : { currency: options.currency }),
        ...(options.category === undefined ? {} : { category: options.category }),
      }),
    );
  }
  return out;
}
