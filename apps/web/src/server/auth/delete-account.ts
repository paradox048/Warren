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

/** The key, or null when this server cannot load it. */
function loadKey(tokenKey: () => Buffer): Buffer | null {
  try {
    return tokenKey();
  } catch {
    return null;
  }
}

/** The stored token, or null when this server cannot read it. */
function open(sealed: string, key: Buffer | null): string | null {
  if (!key) return null;
  try {
    return decryptToken(sealed, key);
  } catch {
    return null;
  }
}

/**
 * Deletes a user and everything under them. Connections that still hold a token are first
 * removed at the institution, the same way disconnecting one does, so access really ends.
 * A provider that cannot be reached does not stop the deletion: the token is deleted here
 * either way, and the report says what the user may want to remove themselves.
 */
export async function deleteAccount(deps: DeletionDeps, userId: string): Promise<DeletionReport> {
  const removedAtProvider: string[] = [];
  const notRemoved: string[] = [];
  const key = loadKey(deps.tokenKey);
  // Institutions whose stored token this server could not read, so could not reach.
  const unreadable: string[] = [];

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
    const sealed = connection.accessTokenEnc;
    const accessToken = sealed === null ? null : open(sealed, key);
    if (sealed !== null && accessToken === null) {
      unreadable.push(connection.institution);
      continue;
    }
    try {
      await provider.remove({
        connectionId: connection.id,
        providerItemId: connection.providerItemId,
        accessToken,
      });
      removedAtProvider.push(connection.institution);
    } catch {
      console.warn("[account] the institution could not be told about a deleted account");
      notRemoved.push(
        `${connection.institution}: the institution could not be reached, so it may still list Warren as connected. Remove Warren from its list of connected apps.`,
      );
    }
  }

  if (unreadable.length > 0) {
    console.warn("[account] stored connection tokens could not be read for a deleted account");
    notRemoved.push(
      `This server cannot read its stored connection tokens, so it could not end them. Remove Warren's access at each institution yourself: ${unreadable.join(", ")}.`,
    );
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
