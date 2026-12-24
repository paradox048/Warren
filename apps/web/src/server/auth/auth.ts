import { schema, type Db } from "@warren/db";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { twoFactor } from "better-auth/plugins/two-factor";
import { countFunnelSteps } from "../funnel";
import {
  passwordChangedMessage,
  resetPasswordMessage,
  verifyEmailMessage,
  type Mailer,
  type MailMessage,
} from "../mail";
import { accountPlugin } from "./account-plugin";
import type { DeletionReport } from "./delete-account";
import { MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH } from "./limits";
import { CLIENT_ADDRESS_HEADER, withClientAddress } from "./request-facts";
import { securityLog } from "./security-log";

export { MIN_PASSWORD_LENGTH } from "./limits";
export const SESSION_DAYS = 30;
/** A session older than this must sign in again before changing two-step or deleting the account. */
export const FRESH_SESSION_SECONDS = 60 * 60;

/**
 * Who the auth is built for.
 *  - "app": the web server. Strangers may sign up when `allowSignUp`; everyone confirms
 *    their address by email before they get a session.
 *  - "script": the command-line scripts that create users directly (`pnpm user:create`,
 *    the demo seed, the browser-test setup). Users they make arrive confirmed and no mail
 *    is sent.
 */
export type AuthPurpose =
  | {
      readonly kind: "app";
      readonly allowSignUp: boolean;
      readonly mailer: Mailer;
      readonly deleteAccount: (userId: string) => Promise<DeletionReport>;
      /** Better Auth's own limits on its routes. Tests that sign in many times turn them off. */
      readonly rateLimit?: boolean;
    }
  | { readonly kind: "script" };

export interface AuthSettings {
  readonly db: Db;
  readonly secret: string;
  /** APP_URL: where the app is served. Links in emails point here. */
  readonly baseUrl: string;
  readonly purpose: AuthPurpose;
  /** The web server passes Better Auth's Next.js cookie plugin; scripts pass nothing. */
  readonly plugins?: NonNullable<Parameters<typeof betterAuth>[0]["plugins"]>;
}

/** Stricter limits where guessing or flooding would pay. Windows are in seconds. */
const RATE_LIMITS = {
  "/sign-in/email": { window: 60, max: 5 },
  "/sign-up/email": { window: 60, max: 3 },
  "/request-password-reset": { window: 300, max: 3 },
  "/send-verification-email": { window: 300, max: 3 },
  "/reset-password": { window: 60, max: 5 },
  "/change-password": { window: 60, max: 5 },
  "/two-factor/*": { window: 60, max: 5 },
} as const;

/**
 * Email-and-password accounts with a confirmed address, optional two-step sign-in with an
 * authenticator app, and sessions in the database. Passwords are hashed by Better Auth.
 */
export function createAuth(settings: AuthSettings) {
  if (settings.secret.length < 32) {
    throw new Error(
      "AUTH_SECRET must be at least 32 characters. Generate one with: openssl rand -base64 32",
    );
  }
  const { purpose } = settings;
  const appUrl = settings.baseUrl.replace(/\/+$/, "");
  const https = appUrl.startsWith("https://");
  const log = securityLog(settings.db);

  // Sending is not awaited, so a reply takes as long whether or not the address has an
  // account. A failure is logged by name only: the message holds a link that signs in.
  const deliver = (message: MailMessage) => {
    if (purpose.kind !== "app") return;
    purpose.mailer.send(message).catch((error: unknown) => {
      console.error(
        `[mail] "${message.subject}" was not sent: ${error instanceof Error ? error.name : "error"}`,
      );
    });
  };

  const auth = betterAuth({
    appName: "Warren",
    secret: settings.secret,
    baseURL: appUrl,
    trustedOrigins: [new URL(appUrl).origin],
    database: drizzleAdapter(settings.db, {
      provider: "pg",
      schema: {
        user: schema.users,
        session: schema.sessions,
        account: schema.authAccounts,
        verification: schema.verifications,
        twoFactor: schema.twoFactors,
        rateLimit: schema.rateLimits,
      },
    }),
    emailAndPassword: {
      enabled: true,
      disableSignUp: purpose.kind === "app" && !purpose.allowSignUp,
      requireEmailVerification: true,
      minPasswordLength: MIN_PASSWORD_LENGTH,
      maxPasswordLength: MAX_PASSWORD_LENGTH,
      autoSignIn: false,
      resetPasswordTokenExpiresIn: 60 * 60,
      revokeSessionsOnPasswordReset: true,
      sendResetPassword: async ({ user, token }) =>
        deliver(
          resetPasswordMessage(user, `${appUrl}/reset-password?token=${encodeURIComponent(token)}`),
        ),
      onPasswordReset: async ({ user }, request) => {
        await log(user.id, "password_reset", { headers: request?.headers });
        deliver(passwordChangedMessage(user, "reset", `${appUrl}/sign-in`));
      },
    },
    emailVerification: {
      sendOnSignUp: purpose.kind === "app",
      sendOnSignIn: true,
      // Off on purpose. Anyone can sign up with someone else's address and a password of
      // their own. If confirming signed the owner in, the owner would land in that account,
      // and might connect a bank to it, while the other person still knew its password.
      // Signing in by hand sends the owner to a password reset instead, which locks them out.
      autoSignInAfterVerification: false,
      expiresIn: 60 * 60,
      sendVerificationEmail: async ({ user, token }) =>
        deliver(
          verifyEmailMessage(user, `${appUrl}/verify-email?token=${encodeURIComponent(token)}`),
        ),
      afterEmailVerification: async (user) =>
        countFunnelSteps(settings.db, user.id, "email_confirmed"),
    },
    session: {
      expiresIn: 60 * 60 * 24 * SESSION_DAYS,
      updateAge: 60 * 60 * 24,
      freshAge: FRESH_SESSION_SECONDS,
    },
    rateLimit: {
      enabled: purpose.kind === "app" && purpose.rateLimit !== false,
      storage: "database",
      window: 60,
      max: 100,
      customRules: RATE_LIMITS,
    },
    advanced: {
      useSecureCookies: https,
      defaultCookieAttributes: { httpOnly: true, sameSite: "lax", secure: https },
      // Written by the handler below from clientAddress(), never taken from the client.
      ipAddress: { ipAddressHeaders: [CLIENT_ADDRESS_HEADER] },
    },
    databaseHooks: {
      user: {
        create: {
          before: async (user) =>
            purpose.kind === "script" ? { data: { ...user, emailVerified: true } } : undefined,
          // Only a sign-up counts. Users a script makes (the demo, browser tests,
          // `user:create`) never reach the funnel's first step.
          after: async (user) => {
            if (purpose.kind === "app") {
              await countFunnelSteps(settings.db, user.id, "signed_up", user.createdAt);
            }
          },
        },
        update: {
          // Better Auth changes this flag only when a first code confirms the app, and
          // when two-step is turned off.
          after: async (user, ctx) => {
            if (ctx?.path === "/two-factor/verify-totp" && user.twoFactorEnabled === true) {
              await log(user.id, "two_factor_enabled", { headers: ctx.request?.headers });
            } else if (ctx?.path === "/two-factor/disable") {
              await log(user.id, "two_factor_disabled", { headers: ctx.request?.headers });
            }
          },
        },
      },
    },
    disabledPaths: [
      // Codes by email or text are not offered; only an authenticator app and backup codes.
      "/two-factor/send-otp",
      "/two-factor/verify-otp",
      // Signing devices out goes through /account/sessions, which writes the security log.
      "/revoke-session",
      "/revoke-sessions",
      "/revoke-other-sessions",
    ],
    plugins: [
      twoFactor({ issuer: "Warren", backupCodeOptions: { amount: 10 } }),
      // After twoFactor, so a sign-in waiting for its second step is not logged as done.
      accountPlugin({
        allowSignUp: purpose.kind === "app" && purpose.allowSignUp,
        freshAge: FRESH_SESSION_SECONDS,
        log,
        deleteAccount: (userId) =>
          purpose.kind === "app"
            ? purpose.deleteAccount(userId)
            : Promise.reject(new Error("Scripts do not delete accounts this way")),
        passwordChanged: (user) =>
          deliver(passwordChangedMessage(user, "changed", `${appUrl}/sign-in`)),
      }),
      ...(settings.plugins ?? []),
    ],
  });

  // Every request reaches Better Auth with the client address Warren believes, which its
  // rate limits and session records read.
  const handler = auth.handler;
  return Object.assign(auth, {
    handler: (request: Request) => handler(withClientAddress(request)),
  });
}

export type Auth = ReturnType<typeof createAuth>;
