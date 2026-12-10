/**
 * Checks that Warren can talk to SnapTrade with the keys in .env:
 *
 *   pnpm --filter @warren/web try:snaptrade
 *
 * It registers a throwaway SnapTrade user, asks for the sign-in page address, lists
 * that user's (empty) accounts and deletes the user again. Nothing is written to
 * Warren's database and no brokerage is connected. It never prints a key or a secret:
 * only each request's method, path and status.
 */
import { randomBytes } from "node:crypto";
import {
  createSnapTradeProvider,
  ProviderError,
  signSnapTradeRequest,
  type SnapTradeUser,
} from "@warren/providers";
import { fail } from "./shared";

const { SNAPTRADE_CLIENT_ID: clientId, SNAPTRADE_CONSUMER_KEY: consumerKey } = process.env;
if (!clientId || !consumerKey)
  fail("SNAPTRADE_CLIENT_ID and SNAPTRADE_CONSUMER_KEY must be set in .env.");

/** Paths can hold ids but never secrets; the query string, which does, is dropped. */
const watched: typeof fetch = async (input, init) => {
  const url = new URL(
    typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
  );
  const response = await fetch(input, init);
  let note = "";
  if (!response.ok) {
    const body = (await response
      .clone()
      .json()
      .catch(() => null)) as { code?: unknown; detail?: unknown } | null;
    note = `  code ${String(body?.code ?? "?")}: ${String(body?.detail ?? "").slice(0, 160)}`;
  }
  console.log(`      ${init?.method ?? "GET"} ${url.pathname} -> ${response.status}${note}`);
  return response;
};

const today = new Date().toLocaleDateString("en-CA", { timeZone: "America/Toronto" });
const userId = `warren-trial-${randomBytes(4).toString("hex")}`;
let saved: SnapTradeUser | null = null;
const snaptrade = createSnapTradeProvider({
  clientId,
  consumerKey,
  redirectUrl: "http://localhost:3000/accounts/connected",
  today: () => today,
  fetch: watched,
  users: {
    get: () => Promise.resolve(saved),
    save: (_id, user) => {
      saved = user;
      return Promise.resolve();
    },
  },
});

const step = async <T>(name: string, run: () => Promise<T>): Promise<T | null> => {
  try {
    const result = await run();
    console.log(`ok    ${name}`);
    return result;
  } catch (error) {
    const why =
      error instanceof ProviderError
        ? `${error.kind} ${error.code}: ${error.reason}`
        : error instanceof Error
          ? error.message
          : "unknown";
    console.log(`FAIL  ${name}: ${why}`);
    return null;
  }
};

async function signed(
  method: string,
  path: string,
  params: Record<string, string>,
): Promise<Response> {
  const query = new URLSearchParams({
    clientId: clientId as string,
    timestamp: String(Math.floor(Date.now() / 1000)),
    ...params,
  }).toString();
  return watched(`https://api.snaptrade.com${path}?${query}`, {
    method,
    headers: { Signature: signSnapTradeRequest(consumerKey as string, path, query, null) },
  });
}

async function main(): Promise<void> {
  const session = await step("register a user and ask for the sign-in page", () =>
    snaptrade.beginConnect(userId),
  );
  if (session) {
    const host =
      session.kind === "redirect" && session.value
        ? new URL(session.value).host
        : "(not a redirect)";
    console.log(`      kind ${session.kind}, page on ${host}`);
  }
  const user = saved as SnapTradeUser | null;
  if (user) {
    console.log(
      `      user saved: id ${user.externalUserId === userId ? "as asked" : "changed"}, secret ${user.secret.length} characters`,
    );
    await step("list this user's accounts (expect none)", async () => {
      const response = await signed("GET", "/accounts", {
        userId: user.externalUserId,
        userSecret: user.secret,
      });
      const body: unknown = await response.json();
      console.log(`      ${Array.isArray(body) ? `${body.length} accounts` : "not a list"}`);
    });
    for (const path of (process.env.PROBE ?? "").split(",").filter(Boolean)) {
      await step(`probe ${path}`, async () => {
        await signed("GET", path, { userId: user.externalUserId, userSecret: user.secret });
      });
    }
    await step("list brokerage connections (expect none)", async () => {
      const response = await signed("GET", "/authorizations", {
        userId: user.externalUserId,
        userSecret: user.secret,
      });
      const body: unknown = await response.json();
      console.log(`      ${Array.isArray(body) ? `${body.length} connections` : "not a list"}`);
    });
    await step("delete the throwaway user", async () => {
      const response = await signed("DELETE", "/snapTrade/deleteUser", {
        userId: user.externalUserId,
      });
      if (!response.ok) throw new Error(`status ${response.status}`);
    });
  }
}

main().catch(() => process.exit(1));
