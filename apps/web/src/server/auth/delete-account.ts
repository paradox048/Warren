import { sourceSchema } from "@warren/core";
import {
  decryptToken,
  deleteUserById,
  listLiveConnections,
  listProviderUsers,
  type Executor,
} from "@warren/db";
import type { ConnectionRef, Provider } from "@warren/providers";

export interface DeletionReport {
  /** Institutions told to end Warren's access before the account was deleted. */
  readonly removedAtProvider: string[];
  /** Plain sentences about what could not be removed, for the user to follow up on. */
  readonly notRemoved: string[];
}

export interface DeletionDeps {
  readonly db: Executor;
  readonly providerFor: (source: "plaid" | "snaptrade") => Provider | null;
  /** Throws when the key is not set; then no stored token can be used to reach a provider. */
  readonly tokenKey: () => Buffer;
}

type Removable = Provider & { remove(ref: ConnectionRef): Promise<void> };
/** Plaid and SnapTrade adapters can end a connection at the institution; others cannot. */
const canRemove = (provider: Provider): provider is Removable =>
  "remove" in provider && typeof provider.remove === "function";

const PROVIDER_NAME = { plaid: "Plaid", snaptrade: "SnapTrade" } as const;

/**
 * Deletes a user and everything under them. Connections that still hold a token are first
 * removed at the institution, the same way disconnecting one does, so access really ends.
 * A provider that cannot be reached does not stop the deletion: the token is deleted here
 * either way, and the report says what the user may want to remove themselves.
 */
export async function deleteAccount(deps: DeletionDeps, userId: string): Promise<DeletionReport> {
  const removedAtProvider: string[] = [];
  const notRemoved: string[] = [];

  for (const connection of await listLiveConnections(deps.db, userId)) {
    const source = sourceSchema.safeParse(connection.provider);
    const kind =
      source.success && (source.data === "plaid" || source.data === "snaptrade")
        ? source.data
        : null;
    const provider = kind ? deps.providerFor(kind) : null;
    if (!provider || !canRemove(provider)) {
      notRemoved.push(
        `${connection.institution}: this server has no keys for ${kind ? PROVIDER_NAME[kind] : "its provider"}, so the connection could not be ended there. Remove Warren from the institution's list of connected apps.`,
      );
      continue;
    }
    try {
      await provider.remove({
        connectionId: connection.id,
        providerItemId: connection.providerItemId,
        accessToken:
          connection.accessTokenEnc === null
            ? null
            : decryptToken(connection.accessTokenEnc, deps.tokenKey()),
      });
      removedAtProvider.push(connection.institution);
    } catch {
      console.warn("[account] the institution could not be told about a deleted account");
      notRemoved.push(
        `${connection.institution}: the institution could not be reached, so it may still list Warren as connected. Remove Warren from its list of connected apps.`,
      );
    }
  }

  // SnapTrade keeps a user record of its own. Warren has no way to delete it yet.
  for (const row of await listProviderUsers(deps.db, userId)) {
    if (row.provider === "snaptrade") {
      notRemoved.push(
        "SnapTrade: the SnapTrade user Warren registered for you was not deleted. It holds no brokerage sign-in once its connections are removed.",
      );
    }
  }

  await deleteUserById(deps.db, userId);
  return { removedAtProvider, notRemoved };
}
