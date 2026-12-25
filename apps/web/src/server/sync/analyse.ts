import {
  detectRecurring,
  detectTransfers,
  MissingRateError,
  projectCashFlow,
  reconcile,
  shortfallAlert,
  SHORTFALL_KEY_PREFIX,
  type IsoDate,
} from "@warren/core";
import {
  applyReconcile,
  insertAlerts,
  listAccounts,
  listAllTransactions,
  listOpenSetAsides,
  listRates,
  listSeries,
  lockUser,
  resolveAlerts,
  saveSnapshot,
  setTransferPairs,
  type Executor,
} from "@warren/db";

export interface AnalysisResult {
  readonly transfersPaired: number;
  readonly seriesCreated: number;
  readonly seriesUpdated: number;
  readonly alertsRaised: number;
}

/**
 * Everything that follows new data, in the order the spec fixes (13.13): transfers,
 * recurring detection and reconciliation, the day's balance snapshot, then alerts.
 * It reads the user's whole history each time, so it gives the same answer whether it
 * runs after a sync, an import, a manual edit or the daily run, and running it twice
 * changes nothing. Two runs for one user wait for each other.
 */
export async function analyse(
  db: Executor,
  userId: string,
  today: IsoDate,
): Promise<AnalysisResult> {
  return db.transaction(async (tx) => {
    await lockUser(tx, userId);
    const accounts = await listAccounts(tx, userId);

    const pairs = detectTransfers(await listAllTransactions(tx, userId), accounts);
    await setTransferPairs(tx, userId, pairs);

    const transactions = await listAllTransactions(tx, userId);
    const detected = detectRecurring({ transactions, accounts, today });
    const reconciled = reconcile({ detected, existing: await listSeries(tx, userId), today });
    const applied = await applyReconcile(tx, userId, reconciled);

    for (const account of accounts) {
      await saveSnapshot(tx, userId, {
        accountId: account.id,
        date: today,
        balance: account.balance,
        currency: account.currency,
      });
    }

    let alertsRaised = applied.alerts;
    try {
      const setAside = (await listOpenSetAsides(tx, userId)).reduce((sum, s) => sum + s.amount, 0);
      const projection = projectCashFlow({
        accounts,
        series: await listSeries(tx, userId),
        rates: await listRates(tx),
        today,
        setAside,
        // So a deposit that arrived early is not expected a second time, as on Home.
        transactions: await listAllTransactions(tx, userId),
      });
      const alert = shortfallAlert(projection);
      await resolveAlerts(tx, userId, SHORTFALL_KEY_PREFIX, alert?.dedupeKey);
      if (alert) {
        alertsRaised += await insertAlerts(tx, userId, [
          { type: alert.type, dedupeKey: alert.dedupeKey, message: alert.message },
        ]);
      }
    } catch (error) {
      // Without an exchange rate there is no honest projection to alert on. The data
      // itself is still stored; the rate job fills the gap.
      if (!(error instanceof MissingRateError)) throw error;
    }

    return {
      transfersPaired: pairs.length,
      seriesCreated: applied.created,
      seriesUpdated: applied.updated,
      alertsRaised,
    };
  });
}
