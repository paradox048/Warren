import { isIsoDate } from "@warren/core";
import { parseCents } from "./amount";
import { StatementError, type ParsedStatement, type StatementRow } from "./types";

/**
 * Reads CIBC's transaction download. The file has no header row. Each line is
 *
 *   date, description, money out, money in[, card number]
 *
 * with the date as YYYY-MM-DD and exactly one of the two amount columns filled. The
 * chequing and credit card layouts differ only by the trailing card number, which is
 * ignored and never stored. On a card, "money out" is a purchase and "money in" a
 * payment or refund, so both layouts map to the same signs.
 */
export function parseCibcCsv(text: string): ParsedStatement {
  const rows: StatementRow[] = [];
  const lines = text.replace(/^\uFEFF/, "").split(/\r\n|\n|\r/);
  lines.forEach((line, index) => {
    if (line.trim() === "") return;
    const lineNumber = index + 1;
    const fields = splitCsvLine(line, lineNumber);
    if (fields.length < 4) {
      throw new StatementError("Expected a date, a description and two amount columns", lineNumber);
    }
    const [date, description, out, into] = fields.map((f) => f.trim()) as [
      string,
      string,
      string,
      string,
    ];
    if (!isIsoDate(date)) {
      // A header row is tolerated on the first line only.
      if (rows.length === 0 && /date/i.test(date)) return;
      throw new StatementError(`"${date}" is not a date`, lineNumber);
    }
    const debit = out === "" ? null : parseCents(out);
    const credit = into === "" ? null : parseCents(into);
    if ((out !== "" && debit === null) || (into !== "" && credit === null)) {
      throw new StatementError("An amount could not be read", lineNumber);
    }
    if ((debit === null) === (credit === null)) {
      throw new StatementError(
        "Expected an amount in exactly one of the two amount columns",
        lineNumber,
      );
    }
    rows.push({ date, description, amount: debit !== null ? -debit : (credit as number) });
  });
  if (rows.length === 0) throw new StatementError("The file has no transactions in it");
  return {
    format: "cibc-csv",
    rows,
    currency: null,
    balance: null,
    period: { start: null, end: null },
  };
}

/** Splits one CSV line, honouring double-quoted fields and doubled quotes inside them. */
function splitCsvLine(line: string, lineNumber: number): string[] {
  const fields: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i] as string;
    if (quoted) {
      if (c === '"' && line[i + 1] === '"') {
        field += '"';
        i++;
      } else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"' && field === "") quoted = true;
    else if (c === ",") {
      fields.push(field);
      field = "";
    } else field += c;
  }
  if (quoted) throw new StatementError("A quoted field is not closed", lineNumber);
  fields.push(field);
  return fields;
}
