"use client";

import { ApiError, createApiClient } from "@warren/core";

/** The one way screens talk to the server. Pages never query the database. */
export const api = createApiClient();

export interface SessionUser {
  readonly email: string;
  readonly name: string;
}

/** Who is signed in, or null. */
export async function fetchSession(): Promise<SessionUser | null> {
  const response = await fetch("/api/auth/get-session", { credentials: "include" });
  if (!response.ok) return null;
  const body = (await response.json().catch(() => null)) as { user?: SessionUser } | null;
  return body?.user ? { email: body.user.email, name: body.user.name } : null;
}

export async function signIn(
  email: string,
  password: string,
): Promise<{ ok: true } | { ok: false; message: string }> {
  const response = await fetch("/api/auth/sign-in/email", {
    method: "POST",
    credentials: "include",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  if (response.ok) return { ok: true };
  if (response.status === 401 || response.status === 400 || response.status === 403) {
    return { ok: false, message: "That email and password do not match an account." };
  }
  if (response.status === 429)
    return { ok: false, message: "Too many attempts. Wait a minute and try again." };
  return { ok: false, message: "Warren could not sign you in just now. Please try again." };
}

export async function signOut(): Promise<void> {
  await fetch("/api/auth/sign-out", {
    method: "POST",
    credentials: "include",
    headers: { "content-type": "application/json" },
    body: "{}",
  });
}

/** A sentence for the user when a request fails. */
export function errorMessage(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  return "Warren could not reach the server. Check your connection and try again.";
}

export const isSignedOut = (error: unknown) => error instanceof ApiError && error.status === 401;

/** Query keys in one place, so a change knows exactly what to refresh. */
export const keys = {
  session: ["session"] as const,
  cashFlow: ["cash-flow"] as const,
  kept: ["kept"] as const,
  setAsides: ["set-asides"] as const,
  digest: ["digest"] as const,
  recurring: ["recurring"] as const,
  accounts: ["accounts"] as const,
  connections: ["connections"] as const,
  holdings: ["holdings"] as const,
  netWorth: ["net-worth"] as const,
  transactions: (filter: unknown) => ["transactions", filter] as const,
};
