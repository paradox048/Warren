import type { Source } from "@warren/core";
import {
  decryptToken,
  encryptToken,
  getProviderUser,
  loadTokenKey,
  saveProviderUser,
} from "@warren/db";
import {
  createPlaidProvider,
  createSnapTradeProvider,
  importProvider,
  manualProvider,
  type PlaidProvider,
  type Provider,
  type SnapTradeProvider,
} from "@warren/providers";
import { todayIn } from "./today";

/**
 * The adapter for each source. Plaid and SnapTrade exist only when their keys are in the
 * environment; without them a connection of that kind has no adapter, the interface does
 * not offer it, and the worker skips it. Keys are read here and nowhere else.
 */
interface Built {
  plaid: PlaidProvider | null;
  snaptrade: SnapTradeProvider | null;
}

let built: Built | null = null;
let override: Partial<Record<Source, Provider | null>> | null = null;

const appUrl = () => (process.env.APP_URL ?? "http://localhost:3000").replace(/\/+$/, "");

function build(): Built {
  const env = process.env;
  const plaidReady = Boolean(env.PLAID_CLIENT_ID && env.PLAID_SECRET);
  const snapReady = Boolean(env.SNAPTRADE_CLIENT_ID && env.SNAPTRADE_CONSUMER_KEY);
  return {
    plaid: plaidReady
      ? createPlaidProvider({
          clientId: env.PLAID_CLIENT_ID as string,
          secret: env.PLAID_SECRET as string,
          environment: env.PLAID_ENV === "production" ? "production" : "sandbox",
          // Plaid can only reach a public https address, such as a tunnel.
          ...(appUrl().startsWith("https://")
            ? { webhookUrl: `${appUrl()}/api/v1/webhooks/plaid` }
            : {}),
          ...(env.PLAID_REDIRECT_URI ? { redirectUri: env.PLAID_REDIRECT_URI } : {}),
          today: () => todayIn(),
        })
      : null,
    snaptrade: snapReady
      ? createSnapTradeProvider({
          clientId: env.SNAPTRADE_CLIENT_ID as string,
          consumerKey: env.SNAPTRADE_CONSUMER_KEY as string,
          redirectUrl: `${appUrl()}/accounts/connected`,
          today: () => todayIn(),
          users: {
            // Loaded on demand: the worker never registers users and should not pull in
            // the web server's context.
            async get(userId) {
              const { getDb } = await import("./context");
              const row = await getProviderUser(getDb(), userId, "snaptrade");
              if (!row) return null;
              const key = loadTokenKey(process.env.TOKEN_ENCRYPTION_KEY);
              return {
                externalUserId: row.externalUserId,
                secret: decryptToken(row.secretEnc, key),
              };
            },
            async save(userId, user) {
              const { getDb } = await import("./context");
              const key = loadTokenKey(process.env.TOKEN_ENCRYPTION_KEY);
              await saveProviderUser(
                getDb(),
                userId,
                "snaptrade",
                user.externalUserId,
                encryptToken(user.secret, key),
              );
            },
          },
        })
      : null,
  };
}

const adapters = (): Built => (built ??= build());

export function providerFor(source: Source): Provider | null {
  if (override && source in override) return override[source] ?? null;
  if (source === "import") return importProvider;
  if (source === "manual") return manualProvider;
  return adapters()[source];
}

export const plaidProvider = (): PlaidProvider | null => adapters().plaid;
export const snapTradeProvider = (): SnapTradeProvider | null => adapters().snaptrade;

/** The kinds of institution a user can connect to here: those with keys set. */
export function connectableSources(): Source[] {
  return (["plaid", "snaptrade"] as const).filter((source) => providerFor(source) !== null);
}

/** For tests only: stands in for the adapters until called again with null. */
export function setProvidersForTests(
  providers: Partial<Record<Source, Provider | null>> | null,
): void {
  override = providers;
}
