import { normaliseMerchant, type IsoDate } from "@warren/core";
import {
  advanceHistoryThrough,
  getAccount,
  insertNewTransactions,
  listConnections,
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
 * changes nothing. Otherwise a balance from the form, or failing that the file, replaces
 * the stored one only when it is at least as recent: its date is on or after the stored
 * balance date and not after today. An older one is ignored, so importing an old
 * statement to fill in history never winds the balance back. New rows dated after the
 * balance date in force then move the balance, and its date, forward.
 *
 * History: a statement is the bank's full list up to its end, so the account's history
 * is then known to be complete through that day, and "kept" can count the quiet days
 * after the last row (spec 14.4). The end is the later of the closing-balance date the
 * file itself states and its latest row, never after today, and it never moves the
 * stored date back. A balance and date typed on the form play no part: they are the
 * user's word about the balance, not the bank's about the transactions.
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

    const end = statement.rows.reduce<IsoDate | null>(
      (latest, row) => (latest === null || row.date > latest ? row.date : latest),
      statement.balance?.asOf ?? null,
    );
    if (end !== null) {
      await advanceHistoryThrough(tx, userId, accountId, end > options.today ? options.today : end);
    }

    const connection =
      account.connectionId === null
        ? null
        : ((await listConnections(tx, userId)).find((c) => c.id === account.connectionId) ?? null);
    if (connection?.status !== "healthy") {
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
