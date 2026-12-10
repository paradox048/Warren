/**
 * What to say, and what to offer, when a connection to a bank or brokerage is not
 * bringing in new data. Pure functions: "today" is always passed in.
 */
import {
  daysBetween,
  type Account,
  type Connection,
  type ConnectionStatus,
  type IsoDate,
  type Source,
} from "@warren/core";

/** A balance older than this, on an account that is not updating, is shown as needing attention. */
export const STALE_AFTER_DAYS = 3;

/** The calendar day in Toronto of a moment. */
export const dayOf = (iso: string): IsoDate =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Toronto",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(iso));

/** Where on Accounts a connection, or an account, can be found. Used as element ids. */
export const connectionAnchor = (connectionId: string) => `connection-${connectionId}`;
export const accountAnchor = (accountId: string) => `account-${accountId}`;
/** The link that takes the user to the place a connection can be fixed. */
export const connectionHref = (connectionId: string | null) =>
  connectionId ? `/accounts#${connectionAnchor(connectionId)}` : "/accounts#connections";

/** A connection whose last sync failed, or that was disconnected. */
export const isBroken = (status: ConnectionStatus) => status !== "healthy";

/**
 * Whether this server can fetch from a connection's provider at all. `available` is the
 * list the connections response carries: the providers with keys set here. A connection
 * to any other provider is never synced, so its status never changes again: one that was
 * healthy at its last sync stays "healthy" for ever while nothing arrives. When the list
 * or the provider is not known, nothing is claimed and the status alone decides.
 */
export const canFetch = (
  connection: { readonly provider?: Source },
  available: readonly Source[] | undefined,
): boolean =>
  available === undefined ||
  connection.provider === undefined ||
  available.includes(connection.provider);

/** A connection as far as its health goes. The provider is optional for older callers. */
type Health = Pick<Connection, "status"> & { readonly provider?: Source };

/** True when the connection is bringing in data: working, and fetched from by this server. */
export const isFetching = (connection: Health, available?: readonly Source[]): boolean =>
  !isBroken(connection.status) && canFetch(connection, available);

/** "today", "yesterday", "3 days ago", "2 weeks ago", "5 months ago", "over a year ago". */
export function ago(date: IsoDate, today: IsoDate): string {
  const days = daysBetween(date, today);
  if (days <= 0) return "today";
  if (days === 1) return "yesterday";
  if (days < 14) return `${days} days ago`;
  if (days < 60) return `${Math.floor(days / 7)} weeks ago`;
  if (days < 365) return `${Math.floor(days / 30)} months ago`;
  return "over a year ago";
}

const FALLBACK_REASON: Readonly<Record<Exclude<ConnectionStatus, "healthy">, string>> = {
  needs_reconnect: "Your sign-in there has expired, so Warren cannot fetch anything new.",
  degraded: "The last refresh did not work. Warren will try again on its own.",
  disconnected:
    "You disconnected this. Your accounts and history are kept, but nothing new arrives.",
};

/** Said in place of any stored reason: no retry and no sign-in can happen from here. */
export const CANNOT_FETCH_HERE =
  "Warren cannot fetch from it on this server: connecting to it is not set up here. Nothing new will arrive on its own.";

/**
 * One or two plain sentences on what happened. Null for a connection that is bringing
 * in data. Given `available`, a connection this server cannot fetch from says so,
 * whatever its stored status: "Warren will try again" would not be true of it.
 */
export function whatHappened(
  connection: Pick<Connection, "status" | "lastErrorReason"> & { readonly provider?: Source },
  available?: readonly Source[],
): string | null {
  // Disconnecting is the user's own doing; an older stored failure would only mislead.
  if (connection.status === "disconnected") return FALLBACK_REASON.disconnected;
  if (!canFetch(connection, available)) return CANNOT_FETCH_HERE;
  if (connection.status === "healthy") return null;
  const stored = connection.lastErrorReason?.trim();
  return stored ? stored : FALLBACK_REASON[connection.status];
}

/** "Warren last got data 3 days ago." Says so plainly when it never has. */
export function lastGotData(lastSyncedAt: string | null, today: IsoDate): string {
  return lastSyncedAt
    ? `Warren last got data ${ago(dayOf(lastSyncedAt), today)}.`
    : "Warren has not got any data from it yet.";
}

export interface WaysForward {
  /** Signing in again would help, and this installation can do it. */
  readonly signIn: boolean;
  /** Asking for another refresh is possible and might help. */
  readonly refresh: boolean;
  /**
   * True for every connection that is not bringing in data: a statement can be imported
   * whatever else fails.
   */
  readonly importStatement: boolean;
  /** This installation has no keys for the provider, so only the import remains. */
  readonly importOnly: boolean;
}

/** Which controls a connection gets. Nothing is offered that cannot work. */
export function waysForward(
  connection: Pick<Connection, "status" | "provider">,
  available: readonly Source[],
): WaysForward {
  const usable = available.includes(connection.provider);
  const broken = isBroken(connection.status);
  const wantsSignIn =
    connection.status === "needs_reconnect" || connection.status === "disconnected";
  return {
    signIn: usable && wantsSignIn,
    refresh: usable && !wantsSignIn,
    importStatement: broken || !usable,
    importOnly: !usable,
  };
}

export interface StatusLine {
  readonly label: string;
  readonly tone: "good" | "attention" | "bad" | "quiet";
}

/**
 * The few words beside a connection's name. "Up to date" is said only when it is known
 * to be true: the connection is working, this server fetches from it, and data arrived
 * within the last few days. A working connection that has not synced lately, or not
 * yet, is only "Connected"; the line under it says when data last arrived.
 */
export function statusLine(
  connection: Pick<Connection, "status" | "provider" | "lastSyncedAt">,
  available: readonly Source[],
  today: IsoDate | undefined,
): StatusLine {
  if (connection.status === "disconnected") return { label: "Disconnected", tone: "quiet" };
  if (!canFetch(connection, available)) return { label: "Not updating", tone: "attention" };
  if (connection.status === "needs_reconnect")
    return { label: "Needs you to sign in again", tone: "bad" };
  if (connection.status === "degraded") return { label: "Having trouble", tone: "attention" };
  const recent =
    today !== undefined &&
    connection.lastSyncedAt !== null &&
    daysBetween(dayOf(connection.lastSyncedAt), today) <= STALE_AFTER_DAYS;
  return recent ? { label: "Up to date", tone: "good" } : { label: "Connected", tone: "quiet" };
}

export type Freshness =
  /** Kept by hand, or by a connection that is bringing in data. */
  | "current"
  /** Its connection is not bringing in data, but the balance is still recent. */
  | "paused"
  /** Its connection is not bringing in data and the balance is days old, or undated. */
  | "stale";

/** How far an account's balance can be trusted. */
export function freshness(
  account: Pick<Account, "connectionId" | "balanceAsOf">,
  connections: readonly (Health & Pick<Connection, "id">)[],
  today: IsoDate,
  available?: readonly Source[],
): Freshness {
  if (!notUpdating(account, connections, available)) return "current";
  if (account.balanceAsOf === null) return "stale";
  return daysBetween(account.balanceAsOf, today) > STALE_AFTER_DAYS ? "stale" : "paused";
}

/**
 * True when the account hangs off a connection that is not bringing in data: one that is
 * broken, or one this server cannot fetch from (when `available` is given).
 */
export function notUpdating(
  account: Pick<Account, "connectionId">,
  connections: readonly (Health & Pick<Connection, "id">)[],
  available?: readonly Source[],
): boolean {
  if (account.connectionId === null) return false;
  const connection = connections.find((c) => c.id === account.connectionId);
  // An account whose connection is not in the list is not being kept up to date by anything.
  return connection === undefined || !isFetching(connection, available);
}

/** "Balance as of 3 days ago", or that there is no date to give. */
export function balanceAge(balanceAsOf: IsoDate | null, today: IsoDate): string {
  return balanceAsOf ? `Balance as of ${ago(balanceAsOf, today)}` : "Balance date not known";
}

export interface AccountsLine {
  readonly text: string;
  /** Where to go to fix it. Null when nothing needs fixing. */
  readonly href: string | null;
}

/**
 * The line under the navigation. It only says "up to date" when every account is either
 * kept by hand or fed by a connection that is bringing in data; otherwise it counts the
 * ones that are not. A connection this server cannot fetch from counts as not updating.
 */
export function accountsLine(
  accounts: readonly Pick<Account, "connectionId">[],
  connections: readonly (Health & Pick<Connection, "id">)[] | undefined,
  available?: readonly Source[],
): AccountsLine | null {
  // Until the connections are known, nothing can be claimed either way.
  if (accounts.length === 0 || connections === undefined) return null;
  const behind = accounts.filter((a) => notUpdating(a, connections, available));
  const total = `${accounts.length} ${accounts.length === 1 ? "account" : "accounts"}`;
  if (behind.length === 0) {
    return {
      text: accounts.length === 1 ? "Your account is up to date" : `All ${total} up to date`,
      href: null,
    };
  }
  const ids = new Set(behind.map((a) => a.connectionId));
  const only = ids.size === 1 ? ([...ids][0] ?? null) : null;
  return {
    text:
      behind.length === accounts.length
        ? accounts.length === 1
          ? "Your account is not updating"
          : `None of your ${total} are updating`
        : `${behind.length} of ${total} ${behind.length === 1 ? "is" : "are"} not updating`,
    href: connectionHref(connections.some((c) => c.id === only) ? only : null),
  };
}
