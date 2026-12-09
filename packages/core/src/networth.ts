import { addDays, type IsoDate } from "./dates";
import { rateOn, type FxRate } from "./fx";
import { LIABILITY_TYPES, type Account, type AccountType, type BalanceSnapshot } from "./model";
import { convert, money } from "./money";

export interface NetWorthPoint {
  readonly date: IsoDate;
  readonly netWorth: number;
}

/**
 * Converts for a historical date. History can begin before the first stored exchange
 * rate; in that case the earliest known rate is used, since an approximate conversion
 * is more useful than no figure.
 */
function convertForDate(
  amount: number,
  from: string,
  to: string,
  date: IsoDate,
  rates: readonly FxRate[],
): number {
  if (from === to) return amount;
  let rate = rateOn(rates, date, from, to);
  if (rate === null) {
    const earliest = rates
      .filter((r) => (r.from === from && r.to === to) || (r.from === to && r.to === from))
      .sort((a, b) => a.date.localeCompare(b.date))[0];
    if (!earliest) throw new Error(`No exchange rate between ${from} and ${to}`);
    rate = earliest.from === from ? earliest.rate : 1 / earliest.rate;
  }
  return convert(money(amount, from), rate, to).amount;
}

/**
 * Net worth for each day from the first snapshot to `to` (spec 5.6).
 *
 * Each account contributes its most recent snapshot on or before the day, so a day
 * without a sync carries the last known balance forward. Liabilities are stored as
 * negative balances and so subtract by themselves.
 */
export function netWorthSeries(
  snapshots: readonly BalanceSnapshot[],
  rates: readonly FxRate[],
  to: IsoDate,
  currency = "CAD",
): NetWorthPoint[] {
  const sorted = [...snapshots]
    .filter((s) => s.date <= to)
    .sort((a, b) => a.date.localeCompare(b.date));
  const first = sorted[0];
  if (!first) return [];

  const latest = new Map<string, BalanceSnapshot>();
  const points: NetWorthPoint[] = [];
  let index = 0;
  for (let date = first.date; date <= to; date = addDays(date, 1)) {
    while (index < sorted.length && (sorted[index] as BalanceSnapshot).date <= date) {
      const snapshot = sorted[index] as BalanceSnapshot;
      latest.set(snapshot.accountId, snapshot);
      index += 1;
    }
    let netWorth = 0;
    for (const snapshot of latest.values()) {
      netWorth += convertForDate(snapshot.balance, snapshot.currency, currency, date, rates);
    }
    points.push({ date, netWorth });
  }
  return points;
}

export interface NetWorthBreakdown {
  readonly currency: string;
  readonly assets: number;
  /** Total owed, as a positive number. */
  readonly liabilities: number;
  readonly netWorth: number;
  readonly byType: Readonly<Record<AccountType, number>>;
}

/** Today's net worth from current balances, split into assets and liabilities and by account type. */
export function netWorthBreakdown(
  accounts: readonly Account[],
  rates: readonly FxRate[],
  date: IsoDate,
  currency = "CAD",
): NetWorthBreakdown {
  const byType: Record<AccountType, number> = {
    chequing: 0,
    savings: 0,
    credit: 0,
    investment: 0,
    loan: 0,
    asset: 0,
  };
  let assets = 0;
  let liabilities = 0;
  for (const account of accounts) {
    const value = convertForDate(account.balance, account.currency, currency, date, rates);
    byType[account.type] += value;
    // An overdrawn chequing account is a debt; a card in credit is an asset.
    if (value < 0) liabilities -= value;
    else assets += value;
  }
  return { currency, assets, liabilities, netWorth: assets - liabilities, byType };
}

/** True for account types whose balance is normally money owed. */
export function isLiability(type: AccountType): boolean {
  return LIABILITY_TYPES.includes(type);
}
