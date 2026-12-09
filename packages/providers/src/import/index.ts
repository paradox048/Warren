import { parseCibcCsv } from "./cibc-csv";
import { parseOfx } from "./ofx";
import { StatementError, type ParsedStatement } from "./types";
import type { ActivityPage, ConnectSession, NewConnection, Provider, RawAccount } from "../types";

export { parseCents } from "./amount";
export { parseCibcCsv } from "./cibc-csv";
export { parseOfx } from "./ofx";
export { StatementError, type ParsedStatement, type StatementRow } from "./types";

/** The largest statement file accepted, in bytes. A year of activity is far smaller. */
export const MAX_STATEMENT_BYTES = 5 * 1024 * 1024;

/**
 * Reads a statement file, working out the format from its contents rather than its
 * name. The bytes are parsed in memory and never stored (spec 13.4).
 */
export function parseStatement(bytes: Uint8Array): ParsedStatement {
  if (bytes.byteLength === 0) throw new StatementError("The file is empty");
  if (bytes.byteLength > MAX_STATEMENT_BYTES)
    throw new StatementError("The file is larger than 5 MB");
  const text = new TextDecoder("utf-8").decode(bytes);
  if (text.includes("\u0000")) throw new StatementError("This is not a text statement file");
  if (/<OFX>/i.test(text) || /^\s*OFXHEADER/i.test(text)) return parseOfx(text);
  return parseCibcCsv(text);
}

/**
 * Statement files as a provider. There is nothing to fetch on a schedule: the upload
 * route calls `parseStatement` and writes the rows through the same pipeline as a sync.
 */
export const importProvider: Provider = {
  id: "import",
  beginConnect: (): Promise<ConnectSession> => Promise.resolve({ kind: "none", value: null }),
  completeConnect: (): Promise<NewConnection> =>
    Promise.resolve({
      institution: "Imported statements",
      providerItemId: null,
      accessToken: null,
    }),
  fetchAccounts: (): Promise<RawAccount[]> => Promise.resolve([]),
  fetchActivity: (_conn, cursor): Promise<ActivityPage> =>
    Promise.resolve({ added: [], removed: [], cursor: cursor ?? null, hasMore: false }),
};
