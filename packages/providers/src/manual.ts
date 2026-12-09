import type { ActivityPage, ConnectSession, NewConnection, Provider, RawAccount } from "./types";

/**
 * Hand-entered assets and debts. There is nothing to fetch: the user edits the value,
 * and the account lives without a connection. It exists so that every source, including
 * this one, is a Provider.
 */
export const manualProvider: Provider = {
  id: "manual",
  beginConnect: (): Promise<ConnectSession> => Promise.resolve({ kind: "none", value: null }),
  completeConnect: (): Promise<NewConnection> =>
    Promise.resolve({ institution: "Manual", providerItemId: null, accessToken: null }),
  fetchAccounts: (): Promise<RawAccount[]> => Promise.resolve([]),
  fetchActivity: (_conn, cursor): Promise<ActivityPage> =>
    Promise.resolve({ added: [], removed: [], cursor: cursor ?? null, hasMore: false }),
};
