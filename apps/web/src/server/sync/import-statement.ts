import { normaliseMerchant, type IsoDate, type Source } from "@warren/core";
import {
  getAccount,
  insertNewTransactions,
  listConnections,
  recordHistory,
  saveSnapshot,
  updateAccount,
  type Executor,
} from "@warren/db";
import type { ParsedStatement } from "@warren/providers";
import { analyse } from "./analyse";

export interface ImportOptions {
  readonly today: IsoDate;
  /** The account's balance as the user entered it on the form, signed as stored. */
  readonly balance?: number;
  readonly balanceAsOf?: IsoDate;
  /**
   * The providers this server can fetch from (those with keys set). A connection to any
   * other provider brings in nothing here, whatever its stored status says. Left out,
   * every provider is taken to be working.
   */
  readonly available?: readonly Source[];
}

export interface ImportResult {
  readonly format: ParsedStatement["format"];
  readonly added: number;
  /** Rows already known from an earlier import or a sync. */
  readonly skipped: number;
}

/** A statement that parsed but cannot go into this account. The message is shown to the user. */
export class ImportError extends Error {
  constructor(
    readonly code: "account_not_found" | "currency_mismatch",
    message: string,
  ) {
    super(message);
    this.name = "ImportError";
  }
}

/**
 * Writes a parsed statement into an account through the same de-duplication as a sync,
 * then runs the analysis (spec 13.4). The file itself is never stored.
 *
 * Balance: where a provider keeps the account up to date, its balance wins and the file
 * changes nothing. A provider keeps it up to date only while the connection is healthy
 * and this server can fetch from that provider at all: a connection whose keys are gone
 * stays "healthy" for ever and updates nothing, so the import must be allowed to.
 * Otherwise a balance from the form, or failing that the file, replaces
 * the stored one only when it is at least as recent: its date is on or after the stored
 * balance date and not after today. An older one is ignored, so importing an old
 * statement to fill in history never winds the balance back. New rows dated after the
 * balance date in force then move the balance, and its date, forward.
 *
 * History: a statement is the bank's full list for the days it covers, and for no
 * others. Those days run from the start to the end of the transaction range the file
 * itself states (OFX DTSTART and DTEND), widened to its first and last row; a file that
 * states no range (a CSV) covers its first row to its last. Never after today. The
 * range is recorded, and `recordHistory` joins it to what is already held only where the
 * two touch, so "kept" counts quiet days inside a statement (spec 14.4) but never the
 * days between two statements that nobody imported.
 *
 * The date of the file's balance plays no part: for a download of a chosen range it is
 * the day of the download, not the end of the list. Nor do a balance and date typed on
 * the form: they are the user's word about the balance, not the bank's about the
 * transactions.
 */
export async function importStatement(
  db: Executor,
  userId: string,
  accountId: string,
  statement: ParsedStatement,
  options: ImportOptions,
): Promise<ImportResult> {
  const result = await db.transaction(async (tx) => {
    const account = await getAccount(tx, userId, accountId);
    if (!account) throw new ImportError("account_not_found", "That account does not exist.");
    if (statement.currency !== null && statement.currency !== account.currency) {
      throw new ImportError(
        "currency_mismatch",
        `This statement is in ${statement.currency} and the account is in ${account.currency}.`,
      );
    }

    const { inserted, skipped } = await insertNewTransactions(
      tx,
      userId,
      accountId,
      statement.rows.map((row) => ({
        date: row.date,
        amount: row.amount,
        currency: account.currency,
        description: row.description,
        merchant: normaliseMerchant(row.description),
        source: "import" as const,
      })),
    );

    const covered = coveredDays(statement, options.today);
    if (covered !== null) await recordHistory(tx, userId, accountId, covered);

    const connection =
      account.connectionId === null
        ? null
        : ((await listConnections(tx, userId)).find((c) => c.id === account.connectionId) ?? null);
    const providerKeepsIt =
      connection?.status === "healthy" &&
      (options.available === undefined || options.available.includes(connection.provider));
    if (!providerKeepsIt) {
      const stored = account.balanceAsOf;
      const offered =
        options.balance !== undefined && options.balanceAsOf !== undefined
          ? { amount: options.balance, asOf: options.balanceAsOf }
          : statement.balance;
      const given =
        offered !== null &&
        offered.asOf <= options.today &&
        (stored === null || offered.asOf >= stored)
          ? offered
          : null;
      const base = given ?? (stored === null ? null : { amount: account.balance, asOf: stored });
      if (base !== null) {
        const newer = inserted.filter((t) => t.date > base.asOf);
        if (given !== null || newer.length > 0) {
          await updateAccount(tx, userId, accountId, {
            balance: base.amount + newer.reduce((sum, t) => sum + t.amount, 0),
            balanceAsOf: newer.reduce(
              (latest, t) => (t.date > latest ? t.date : latest),
              base.asOf,
            ),
          });
        }
      }
    }

    const after = await getAccount(tx, userId, accountId);
    if (after) {
      await saveSnapshot(tx, userId, {
        accountId,
        date: options.today,
        balance: after.balance,
        currency: after.currency,
      });
    }
    return { format: statement.format, added: inserted.length, skipped };
  });

  await analyse(db, userId, options.today);
  return result;
}

/**
 * The days a statement proves the account's transactions for, first and last included.
 * Null when it proves nothing: no rows and no stated range, or all of it after today.
 */
function coveredDays(
  statement: ParsedStatement,
  today: IsoDate,
): { from: IsoDate; through: IsoDate } | null {
  let from = statement.period.start;
  let through = statement.period.end;
  for (const row of statement.rows) {
    if (from === null || row.date < from) from = row.date;
    if (through === null || row.date > through) through = row.date;
  }
  if (from === null || through === null) return null;
  if (through > today) through = today;
  return from > through ? null : { from, through };
}
