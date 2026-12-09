import { normaliseMerchant, type IsoDate } from "@warren/core";
import {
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
 * changes nothing. Otherwise a balance from the form or the file is taken as given, and
 * failing that, new rows dated after the stored balance date move the balance forward.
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

    const connection =
      account.connectionId === null
        ? null
        : ((await listConnections(tx, userId)).find((c) => c.id === account.connectionId) ?? null);
    if (connection?.status !== "healthy") {
      const given =
        options.balance !== undefined && options.balanceAsOf !== undefined
          ? { amount: options.balance, asOf: options.balanceAsOf }
          : statement.balance;
      if (given) {
        await updateAccount(tx, userId, accountId, {
          balance: given.amount,
          balanceAsOf: given.asOf,
        });
      } else if (account.balanceAsOf !== null) {
        const since = account.balanceAsOf;
        const newer = inserted.filter((t) => t.date > since);
        if (newer.length > 0) {
          await updateAccount(tx, userId, accountId, {
            balance: account.balance + newer.reduce((sum, t) => sum + t.amount, 0),
            balanceAsOf: newer.reduce((latest, t) => (t.date > latest ? t.date : latest), since),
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
