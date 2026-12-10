import { addDays, normaliseMerchant, type IsoDate } from "@warren/core";
import { buildDemoData } from "@warren/core/testing";
import {
  createAccount,
  insertNewTransactions,
  listAccounts,
  listRates,
  recordHistory,
  recordHomeVisit,
  replaceHoldings,
  saveRates,
  saveSnapshot,
  type Executor,
} from "@warren/db";
import { analyse } from "./analyse";

/** The rate the demo's US-dollar account and subscription are converted at. */
export const DEMO_USD_CAD = 1.4;
/** How far back the demo's net worth history goes, in weeks. */
const HISTORY_WEEKS = 52;

/**
 * Fills an empty user with the synthetic household from `@warren/core/testing` and runs
 * the real pipeline over it, so demo mode shows what the product actually computes.
 * Every name and number is made up. Does nothing if the user already has accounts.
 */
export async function seedDemo(db: Executor, userId: string, today: IsoDate): Promise<boolean> {
  return db.transaction(async (tx) => {
    if ((await listAccounts(tx, userId)).length > 0) return false;
    const demo = buildDemoData(today);

    const idOf = new Map<string, string>();
    for (const account of demo.accounts) {
      const created = await createAccount(tx, userId, {
        name: account.name,
        type: account.type,
        registeredType: account.registeredType,
        currency: account.currency,
        balance: account.balance,
        balanceAsOf: account.balanceAsOf,
        isSpending: account.isSpending,
      });
      idOf.set(account.id, created.id);
    }

    for (const account of demo.accounts) {
      const accountId = idOf.get(account.id) as string;
      const rows = demo.transactions.filter((t) => t.accountId === account.id);
      await insertNewTransactions(
        tx,
        userId,
        accountId,
        rows.map((t) => ({
          date: t.date,
          amount: t.amount,
          currency: t.currency,
          description: t.description,
          merchant: normaliseMerchant(t.description),
          category: t.category,
          source: "import" as const,
        })),
      );
      // The household is written whole, from each account's first transaction up to
      // today: nothing in between or newer is missing.
      const first = rows.reduce<IsoDate>((min, t) => (t.date < min ? t.date : min), today);
      await recordHistory(tx, userId, accountId, { from: first, through: today });
      await replaceHoldings(
        tx,
        userId,
        accountId,
        demo.holdings
          .filter((h) => h.accountId === account.id)
          .map((h) => ({
            symbol: h.symbol,
            name: h.name,
            quantity: h.quantity,
            value: h.value,
            currency: h.currency,
            asOf: h.asOf,
          })),
      );

      // A year of weekly balances, worked backwards from today's balance through the
      // account's own transactions, so the net worth chart has a history to draw.
      for (let week = 1; week <= HISTORY_WEEKS; week++) {
        const date = addDays(today, -7 * week);
        const since = rows.filter((t) => t.date > date).reduce((sum, t) => sum + t.amount, 0);
        await saveSnapshot(tx, userId, {
          accountId,
          date,
          balance: account.balance - since,
          currency: account.currency,
        });
      }
    }

    // Rates are shared by every user, and saving one replaces what is stored for that
    // day. The made-up rate is only added when no real one already covers that day.
    const rateDate = addDays(today, -400);
    const covered = (await listRates(tx)).some(
      (r) => r.from === "USD" && r.to === "CAD" && r.date <= rateDate,
    );
    if (!covered) {
      await saveRates(tx, [{ date: rateDate, from: "USD", to: "CAD", rate: DEMO_USD_CAD }]);
    }
    // Home's digest reports what changed since the last visit: pretend that was two days ago.
    await recordHomeVisit(tx, userId, new Date(Date.parse(`${addDays(today, -2)}T12:00:00Z`)));
    await analyse(tx, userId, today);
    return true;
  });
}
