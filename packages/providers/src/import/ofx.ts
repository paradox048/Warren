import { isIsoDate } from "@warren/core";
import { parseCents } from "./amount";
import { StatementError, type ParsedStatement, type StatementRow } from "./types";

/**
 * Reads an OFX or QFX statement (bank or credit card). Both the older SGML style, where
 * values have no closing tag, and the XML style are accepted: values are read as the
 * text after a tag up to the next tag.
 *
 * TRNAMT is already signed the way Warren stores amounts (negative when money leaves),
 * and LEDGERBAL is negative for a card that has money owing.
 *
 * A file is imported into one account, so a file holding statements for several
 * accounts is refused: its rows could not be told apart once stored.
 */
export function parseOfx(text: string): ParsedStatement {
  if (!/<OFX>/i.test(text)) throw new StatementError("This is not an OFX or QFX statement");

  const statements = text.match(/<(?:STMTRS|CCSTMTRS|INVSTMTRS)>/gi)?.length ?? 0;
  if (statements > 1) {
    throw new StatementError(
      "This file holds statements for more than one account. Download one account per file and import each into its own account",
    );
  }

  const blocks = [
    ...text.matchAll(/<STMTTRN>([\s\S]*?)(?=<\/STMTTRN>|<STMTTRN>|<\/BANKTRANLIST>)/gi),
  ];
  const rows: StatementRow[] = [];
  for (const block of blocks) {
    const body = block[1] as string;
    // Worked out only when a row is refused: counting for every row would re-read the
    // file once per transaction.
    const line = () => text.slice(0, block.index).split(/\r\n|\n|\r/).length;
    const date = ofxDate(tag(body, "DTPOSTED"));
    if (date === null) throw new StatementError("A transaction has no readable date", line());
    const amount = parseCents(tag(body, "TRNAMT") ?? "");
    if (amount === null) throw new StatementError("A transaction has no readable amount", line());
    const name = tag(body, "NAME") ?? "";
    const memo = tag(body, "MEMO") ?? "";
    const description = name && memo && !name.includes(memo) ? `${name} ${memo}` : name || memo;
    rows.push({ date, amount, description: description || "Transaction" });
  }
  if (rows.length === 0) throw new StatementError("The file has no transactions in it");

  const ledger =
    /<LEDGERBAL>([\s\S]*?)(?=<\/LEDGERBAL>|<AVAILBAL>|<\/STMTRS>|<\/CCSTMTRS>|$)/i.exec(text);
  let balance: ParsedStatement["balance"] = null;
  if (ledger) {
    const amount = parseCents(tag(ledger[1] as string, "BALAMT") ?? "");
    const asOf = ofxDate(tag(ledger[1] as string, "DTASOF"));
    if (amount !== null && asOf !== null) balance = { amount, asOf };
  }

  const currency = tag(text, "CURDEF");
  return {
    format: "ofx",
    rows,
    currency: currency && /^[A-Z]{3}$/.test(currency) ? currency : null,
    balance,
  };
}

/** The text of the first `<NAME>` element, decoded and trimmed, or null. */
function tag(body: string, name: string): string | null {
  const match = new RegExp(`<${name}>([^<\\r\\n]*)`, "i").exec(body);
  if (!match) return null;
  const value = (match[1] as string)
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .trim();
  return value === "" ? null : value;
}

/** OFX dates are YYYYMMDD, optionally followed by a time and zone. The day is kept as written. */
function ofxDate(value: string | null): string | null {
  const match = /^(\d{4})(\d{2})(\d{2})/.exec(value ?? "");
  if (!match) return null;
  const date = `${match[1]}-${match[2]}-${match[3]}`;
  return isIsoDate(date) ? date : null;
}
