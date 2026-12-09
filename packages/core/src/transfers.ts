import { daysBetween } from "./dates";
import { LIABILITY_TYPES, type Account, type Transaction } from "./model";

/** Two transactions that are one movement of money between the user's own accounts. */
export interface TransferPair {
  readonly outflowId: string;
  readonly inflowId: string;
}

/** A transfer can take a few days to appear on the receiving side. */
export const TRANSFER_WINDOW_DAYS = 3;

/**
 * Pairs each outflow with the matching inflow in another of the user's accounts
 * (spec 5.3 and 13.6): same currency, exactly opposite amounts, dates within three
 * days. The outflow must come from an account that is not a credit card or loan.
 *
 * Pairing is one-to-one. Where several candidates exist the closest dates win, and
 * ties go to the earliest outflow. Transactions that are already paired are left alone,
 * so running this again after new data arrives never rearranges earlier pairs.
 */
export function detectTransfers(
  transactions: readonly Transaction[],
  accounts: readonly Account[],
): TransferPair[] {
  const accountById = new Map(accounts.map((a) => [a.id, a]));
  const unpaired = transactions.filter((t) => t.transferPairId === null && t.amount !== 0);

  const outflows = unpaired.filter((t) => {
    const account = accountById.get(t.accountId);
    return t.amount < 0 && account !== undefined && !LIABILITY_TYPES.includes(account.type);
  });

  const inflowsByKey = new Map<string, Transaction[]>();
  for (const t of unpaired) {
    if (t.amount <= 0 || !accountById.has(t.accountId)) continue;
    const key = `${t.currency}:${t.amount}`;
    const list = inflowsByKey.get(key);
    if (list) list.push(t);
    else inflowsByKey.set(key, [t]);
  }

  const candidates: { out: Transaction; in: Transaction; distance: number }[] = [];
  for (const out of outflows) {
    for (const inflow of inflowsByKey.get(`${out.currency}:${-out.amount}`) ?? []) {
      if (inflow.accountId === out.accountId) continue;
      const distance = Math.abs(daysBetween(out.date, inflow.date));
      if (distance <= TRANSFER_WINDOW_DAYS) candidates.push({ out, in: inflow, distance });
    }
  }

  candidates.sort(
    (a, b) =>
      a.distance - b.distance ||
      a.out.date.localeCompare(b.out.date) ||
      a.in.date.localeCompare(b.in.date) ||
      a.out.id.localeCompare(b.out.id) ||
      a.in.id.localeCompare(b.in.id),
  );

  const used = new Set<string>();
  const pairs: TransferPair[] = [];
  for (const candidate of candidates) {
    if (used.has(candidate.out.id) || used.has(candidate.in.id)) continue;
    used.add(candidate.out.id);
    used.add(candidate.in.id);
    pairs.push({ outflowId: candidate.out.id, inflowId: candidate.in.id });
  }
  return pairs;
}
