/**
 * The one interface every data source implements (spec 5.1). Adapters convert to
 * Warren's conventions before returning: amounts are whole cents, negative when money
 * leaves the account; a balance is negative for a debt; dates are YYYY-MM-DD; only
 * posted transactions are returned.
 */
import type { AccountType, IsoDate, RegisteredType, Source } from "@warren/core";

/** What the client needs to show the provider's own sign-in. */
export interface ConnectSession {
  readonly kind: "link_token" | "redirect" | "none";
  readonly value: string | null;
}

/** A stored connection, as handed to an adapter. The token is already decrypted. */
export interface ConnectionRef {
  readonly connectionId: string;
  readonly providerItemId: string | null;
  readonly accessToken: string | null;
}

/** The result of finishing a connection: what to store. */
export interface NewConnection {
  readonly institution: string;
  readonly providerItemId: string | null;
  readonly accessToken: string | null;
}

export interface RawAccount {
  /** The provider's own id for the account. Stable across syncs. */
  readonly providerAccountId: string;
  readonly name: string;
  readonly type: AccountType;
  readonly registeredType?: RegisteredType;
  readonly currency: string;
  readonly balance: number;
  readonly balanceAsOf: IsoDate;
}

export interface RawTransaction {
  readonly providerAccountId: string;
  /** Null for a row that came from a statement file. */
  readonly providerId: string | null;
  readonly date: IsoDate;
  readonly amount: number;
  readonly currency: string;
  readonly description: string;
  readonly category?: string | null;
}

export interface ActivityPage {
  readonly added: readonly RawTransaction[];
  /** Transactions the provider says no longer exist, such as a pending one that posted. */
  readonly removed: readonly { providerAccountId: string; providerId: string }[];
  /** Pass this back to get what changed after this page. */
  readonly cursor: string | null;
  readonly hasMore: boolean;
}

export interface RawHolding {
  readonly providerAccountId: string;
  readonly symbol: string;
  readonly name: string;
  readonly quantity: number;
  readonly value: number;
  readonly currency: string;
  readonly asOf: IsoDate;
}

export interface Provider {
  readonly id: Source;
  /** Pass the stored connection to sign in again to it, not to make a new one. */
  beginConnect(userId: string, existing?: ConnectionRef): Promise<ConnectSession>;
  completeConnect(userId: string, payload: unknown): Promise<NewConnection>;
  fetchAccounts(conn: ConnectionRef): Promise<RawAccount[]>;
  /** Incremental: what changed since the cursor, and a new cursor. */
  fetchActivity(conn: ConnectionRef, cursor?: string | null): Promise<ActivityPage>;
  fetchHoldings?(conn: ConnectionRef): Promise<RawHolding[]>;
}

/**
 * Thrown by an adapter when a fetch fails. `auth` means the user has to sign in to the
 * institution again; `temporary` means trying later may work. The reason is shown to
 * the user, so it is a plain sentence with no provider jargon or secrets in it.
 */
export class ProviderError extends Error {
  constructor(
    readonly kind: "auth" | "temporary",
    readonly code: string,
    readonly reason: string,
    options?: { cause?: unknown },
  ) {
    super(reason, options);
    this.name = "ProviderError";
  }
}
