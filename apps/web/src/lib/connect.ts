"use client";

import { api } from "./api";

interface PlaidHandler {
  open(): void;
  destroy(): void;
}
interface PlaidLink {
  create(options: {
    token: string;
    onSuccess: (
      publicToken: string | null,
      metadata: { institution?: { name?: string } | null },
    ) => void;
    onExit: (error: unknown) => void;
  }): PlaidHandler;
}

const PLAID_SCRIPT = "https://cdn.plaid.com/link/v2/stable/link-initialize.js";

/** Plaid asks that its sign-in is always loaded from its own address, never bundled. */
function loadPlaid(): Promise<PlaidLink> {
  const ready = () => (window as unknown as { Plaid?: PlaidLink }).Plaid;
  const loaded = ready();
  if (loaded) return Promise.resolve(loaded);
  return new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = PLAID_SCRIPT;
    script.async = true;
    script.onload = () => {
      const plaid = ready();
      if (plaid) resolve(plaid);
      else reject(new Error("The bank sign-in did not load."));
    };
    script.onerror = () =>
      reject(new Error("The bank sign-in did not load. Check your connection and try again."));
    document.head.append(script);
  });
}

export type ConnectOutcome = "connected" | "cancelled";

/**
 * Opens Plaid's sign-in window and finishes the connection. Warren never sees or
 * stores the bank password: it is typed into Plaid's window (or the bank's own page,
 * where the bank offers one), not Warren's.
 * Pass `connectionId` to sign in again to an existing connection.
 */
export async function connectBank(connectionId?: string): Promise<ConnectOutcome> {
  const [{ session }, plaid] = await Promise.all([
    api.connections.begin({ provider: "plaid", ...(connectionId ? { connectionId } : {}) }),
    loadPlaid(),
  ]);
  if (session.kind !== "link_token" || !session.value)
    throw new Error("The bank sign-in could not start.");
  const token = session.value;
  return new Promise((resolve, reject) => {
    const handler = plaid.create({
      token,
      onSuccess: (publicToken, metadata) => {
        handler.destroy();
        api.connections
          .complete({
            provider: "plaid",
            ...(connectionId ? { connectionId } : {}),
            payload: { publicToken, institution: metadata.institution?.name ?? null },
          })
          .then(() => resolve("connected"), reject);
      },
      onExit: () => {
        handler.destroy();
        resolve("cancelled");
      },
    });
    handler.open();
  });
}

const RECONNECTING = "warren.reconnecting";

/** Sends the browser to SnapTrade's brokerage sign-in. It comes back to /accounts/connected. */
export async function connectBrokerage(connectionId?: string): Promise<void> {
  const { session } = await api.connections.begin({
    provider: "snaptrade",
    ...(connectionId ? { connectionId } : {}),
  });
  if (session.kind !== "redirect" || !session.value)
    throw new Error("The brokerage sign-in could not start.");
  // Remembered for the return trip, so a reconnect that is handed a new authorization
  // repairs the same connection. Only a hint: when it is lost (another tab, storage
  // off), the server still recognises an authorization it already holds.
  if (connectionId) sessionStorage.setItem(RECONNECTING, connectionId);
  else sessionStorage.removeItem(RECONNECTING);
  window.location.assign(session.value);
}

/** Finishes a brokerage connection after the browser returns from the sign-in. */
export async function finishBrokerage(authorizationId: string): Promise<void> {
  const connectionId = sessionStorage.getItem(RECONNECTING) ?? undefined;
  sessionStorage.removeItem(RECONNECTING);
  await api.connections.complete({
    provider: "snaptrade",
    ...(connectionId ? { connectionId } : {}),
    payload: { authorizationId },
  });
}
