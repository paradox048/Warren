"use client";

import { z } from "zod";

/**
 * The browser's side of sign-up, sign-in and account settings. Every call answers with
 * either what was asked for or a sentence to show the user; nothing here throws.
 */
export type Outcome<T> = { kind: "ok"; value: T } | { kind: "failed"; message: string };

const errorBody = z.object({ code: z.string().optional(), message: z.string().optional() });

export const OFFLINE = "Warren could not reach the server. Check your connection and try again.";
const TOO_MANY = "Too many attempts. Wait a minute and try again.";
const UNKNOWN = "Something went wrong. Please try again.";
export const NOT_FRESH =
  "For your safety, this needs a recent sign-in. Sign out, sign in again, then try once more.";

/** What to say for each Better Auth error code this app can run into. */
const MESSAGES: Readonly<Record<string, string>> = {
  INVALID_EMAIL_OR_PASSWORD: "That email and password do not match an account.",
  INVALID_PASSWORD: "That password is not right.",
  INVALID_EMAIL: "That does not look like an email address.",
  PASSWORD_TOO_SHORT: "Use at least 12 characters for the password.",
  PASSWORD_TOO_LONG: "Use at most 128 characters for the password.",
  INVALID_TOKEN: "That link is not valid any more. Ask for a new one.",
  TOKEN_EXPIRED: "That link has expired. Ask for a new one.",
  EMAIL_PASSWORD_SIGN_UP_DISABLED: "Sign-up is turned off on this server.",
  SESSION_NOT_FRESH: NOT_FRESH,
  INVALID_CODE: "That code is not right. Check the app and try the newest code.",
  INVALID_BACKUP_CODE: "That backup code is not right, or it was used already.",
  INVALID_TWO_FACTOR_COOKIE: "This sign-in took too long. Go back and sign in again.",
  TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE: "Too many wrong codes. Go back and sign in again.",
  ACCOUNT_TEMPORARILY_LOCKED: "Too many wrong codes. Wait 15 minutes, then sign in again.",
  TOTP_ALREADY_ENABLED: "Two-step sign-in is already on.",
  CONFIRMATION_REQUIRED: "Type DELETE in capital letters to confirm.",
  CURRENT_SESSION: "That is this device. Use Sign out instead.",
  SESSION_NOT_FOUND: "That device is already signed out.",
};

async function call<T>(
  path: string,
  init: { method: "GET" } | { method: "POST"; body?: unknown },
  reply: z.ZodType<T>,
): Promise<Outcome<T>> {
  let response: Response;
  try {
    response = await fetch(`/api/auth${path}`, {
      method: init.method,
      credentials: "include",
      ...(init.method === "POST"
        ? { headers: { "content-type": "application/json" }, body: JSON.stringify(init.body ?? {}) }
        : {}),
    });
  } catch {
    return { kind: "failed", message: OFFLINE };
  }
  const json: unknown = await response.json().catch(() => null);
  if (response.ok) {
    const parsed = reply.safeParse(json);
    return parsed.success
      ? { kind: "ok", value: parsed.data }
      : { kind: "failed", message: UNKNOWN };
  }
  if (response.status === 429) return { kind: "failed", message: TOO_MANY };
  const error = errorBody.safeParse(json);
  const code = error.success ? error.data.code : undefined;
  return { kind: "failed", message: (code && MESSAGES[code]) ?? UNKNOWN };
}

const anything = z.unknown();

// --- Signing in and out ---------------------------------------------------------------

export type SignInResult =
  | { kind: "signed-in" }
  | { kind: "two-factor" }
  | { kind: "unverified" }
  | { kind: "failed"; message: string };

export async function signIn(email: string, password: string): Promise<SignInResult> {
  let response: Response;
  try {
    response = await fetch("/api/auth/sign-in/email", {
      method: "POST",
      credentials: "include",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, password }),
    });
  } catch {
    return { kind: "failed", message: OFFLINE };
  }
  const json: unknown = await response.json().catch(() => null);
  if (response.ok) {
    return z.object({ twoFactorRedirect: z.literal(true) }).safeParse(json).success
      ? { kind: "two-factor" }
      : { kind: "signed-in" };
  }
  if (response.status === 429) return { kind: "failed", message: TOO_MANY };
  const error = errorBody.safeParse(json);
  if (error.success && error.data.code === "EMAIL_NOT_VERIFIED") return { kind: "unverified" };
  if (response.status === 401 || response.status === 400) {
    return { kind: "failed", message: MESSAGES.INVALID_EMAIL_OR_PASSWORD ?? UNKNOWN };
  }
  return { kind: "failed", message: "Warren could not sign you in just now. Please try again." };
}

export const verifyTwoFactor = (code: string, method: "app" | "backup") =>
  call(
    method === "app" ? "/two-factor/verify-totp" : "/two-factor/verify-backup-code",
    { method: "POST", body: { code: code.replace(/\s+/g, "") } },
    anything,
  );

// --- Signing up, confirming, resetting ------------------------------------------------

export const signUpStatus = () =>
  call("/account/sign-up-status", { method: "GET" }, z.object({ allowed: z.boolean() }));

export const signUp = (input: { name: string; email: string; password: string }) =>
  call("/sign-up/email", { method: "POST", body: input }, anything);

export const verifyEmail = (token: string) =>
  call(`/verify-email?token=${encodeURIComponent(token)}`, { method: "GET" }, anything);

export const resendVerification = (email: string) =>
  call("/send-verification-email", { method: "POST", body: { email } }, anything);

export const requestPasswordReset = (email: string) =>
  call("/request-password-reset", { method: "POST", body: { email } }, anything);

export const resetPassword = (token: string, newPassword: string) =>
  call("/reset-password", { method: "POST", body: { token, newPassword } }, anything);

// --- Settings ------------------------------------------------------------------------

const sessionInfo = z
  .object({
    user: z.object({
      name: z.string(),
      email: z.string(),
      twoFactorEnabled: z.boolean().nullish(),
    }),
  })
  .nullable();

export const currentAccount = () => call("/get-session", { method: "GET" }, sessionInfo);

export const changePassword = (currentPassword: string, newPassword: string) =>
  call(
    "/change-password",
    { method: "POST", body: { currentPassword, newPassword, revokeOtherSessions: true } },
    anything,
  );

const deviceSchema = z.object({
  id: z.string(),
  device: z.string(),
  createdAt: z.string(),
  lastActiveAt: z.string(),
  current: z.boolean(),
});
export type Device = z.infer<typeof deviceSchema>;

export const listDevices = () =>
  call("/account/sessions", { method: "GET" }, z.object({ sessions: z.array(deviceSchema) }));

export const signOutDevice = (id: string) =>
  call("/account/sessions/revoke", { method: "POST", body: { id } }, anything);

export const signOutOtherDevices = () =>
  call("/account/sessions/revoke-others", { method: "POST" }, z.object({ revoked: z.number() }));

export const startTwoFactor = (password: string) =>
  call(
    "/two-factor/enable",
    { method: "POST", body: { password } },
    z.object({ totpURI: z.string(), backupCodes: z.array(z.string()) }).transform((value, ctx) => {
      // The key the user types into an authenticator app, taken from the setup address.
      const secret = URL.canParse(value.totpURI)
        ? new URL(value.totpURI).searchParams.get("secret")
        : null;
      if (!secret) {
        ctx.addIssue({ code: "custom", message: "The setup address has no key." });
        return z.NEVER;
      }
      return { ...value, secret };
    }),
  );

export const confirmTwoFactor = (code: string) =>
  call(
    "/two-factor/verify-totp",
    { method: "POST", body: { code: code.replace(/\s+/g, "") } },
    anything,
  );

export const turnOffTwoFactor = (password: string) =>
  call("/two-factor/disable", { method: "POST", body: { password } }, anything);

const deletionReport = z.object({
  removedAtProvider: z.array(z.string()),
  notRemoved: z.array(z.string()),
});
export type DeletionReport = z.infer<typeof deletionReport>;

export const deleteMyAccount = (password: string, confirm: string) =>
  call("/account/delete", { method: "POST", body: { password, confirm } }, deletionReport);

/** Where the sign-in page finds what a deletion could not remove, after the account is gone. */
export const DELETION_REPORT_KEY = "warren:deletion-report";
export const readDeletionReport = (raw: string | null): DeletionReport | null => {
  if (!raw) return null;
  try {
    const parsed = deletionReport.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
};
