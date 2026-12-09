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
  /** The closing balance, when the file carries one (OFX LEDGERBAL). Signed as stored. */
  readonly balance: { readonly amount: number; readonly asOf: IsoDate } | null;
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
