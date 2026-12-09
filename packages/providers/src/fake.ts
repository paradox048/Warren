import type { Source } from "@warren/core";
import {
  type ActivityPage,
  type ConnectionRef,
  type ConnectSession,
  type NewConnection,
  type Provider,
  type RawAccount,
  type RawHolding,
} from "./types";

/**
 * An in-memory provider for tests. Script it with accounts, a list of activity pages
 * and, when needed, an error to throw. Pages are keyed by cursor: the first page is
 * returned for no cursor, and each page names the cursor that fetches the next one.
 */
export class FakeProvider implements Provider {
  readonly id: Source;
  accounts: RawAccount[] = [];
  holdings: RawHolding[] | null = null;
  /** Thrown by the next fetch, then cleared. */
  failNext: Error | null = null;
  /** Thrown by every fetch until cleared. */
  failAlways: Error | null = null;
  /** Present only on a brokerage fake, as on the real adapters. */
  fetchHoldings?: () => Promise<RawHolding[]>;
  /** Cursors the engine asked for, in order. `null` is a first sync. */
  readonly cursorsSeen: (string | null)[] = [];
  private readonly pages = new Map<string, ActivityPage>();

  constructor(id: Source = "plaid") {
    this.id = id;
    if (id === "snaptrade") {
      this.fetchHoldings = () => {
        this.check();
        return Promise.resolve(this.holdings ?? []);
      };
    }
  }

  /** Registers the page returned when the engine asks with `after` (null for the first). */
  page(after: string | null, page: ActivityPage): this {
    this.pages.set(after ?? "", page);
    return this;
  }

  private check(): void {
    if (this.failAlways) throw this.failAlways;
    if (this.failNext) {
      const error = this.failNext;
      this.failNext = null;
      throw error;
    }
  }

  beginConnect(): Promise<ConnectSession> {
    return Promise.resolve({ kind: "none", value: null });
  }

  completeConnect(): Promise<NewConnection> {
    return Promise.resolve({
      institution: "Fake Bank",
      providerItemId: "fake-item",
      accessToken: "fake-token",
    });
  }

  fetchAccounts(): Promise<RawAccount[]> {
    this.check();
    return Promise.resolve(this.accounts);
  }

  fetchActivity(_conn: ConnectionRef, cursor?: string | null): Promise<ActivityPage> {
    this.check();
    this.cursorsSeen.push(cursor ?? null);
    return Promise.resolve(
      this.pages.get(cursor ?? "") ?? {
        added: [],
        removed: [],
        cursor: cursor ?? null,
        hasMore: false,
      },
    );
  }
}
