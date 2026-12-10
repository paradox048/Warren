import type { IsoDate } from "@warren/core";

/** One posted transaction read from a statement file. */
export interface StatementRow {
  readonly date: IsoDate;
  /** Whole cents, negative when money left the account. */
  readonly amount: number;
  readonly description: string;
}

export interface ParsedStatement {
  readonly format: "cibc-csv" | "ofx";
  readonly rows: StatementRow[];
  /** From the file when it says; otherwise the account's currency applies. */
  readonly currency: string | null;
  /**
   * The balance, when the file carries one (OFX LEDGERBAL). Signed as stored. Its date is
   * the day the balance was read, which for a download of a chosen range is the day of
   * the download: it says nothing about which days the transactions cover.
   */
  readonly balance: { readonly amount: number; readonly asOf: IsoDate } | null;
  /**
   * The days the file itself says its transaction list covers (OFX DTSTART and DTEND of
   * the transaction list). Either end is null when the file does not say; a CSV says
   * neither. The caller falls back to the first and last row.
   */
  readonly period: { readonly start: IsoDate | null; readonly end: IsoDate | null };
}

/** A file that could not be read. The message is shown to the user. */
export class StatementError extends Error {
  constructor(
    message: string,
    /** 1-based line in the file, when the problem is on one line. */
    readonly line: number | null = null,
  ) {
    super(line === null ? message : `Line ${line}: ${message}`);
    this.name = "StatementError";
  }
}
