import type { BetterAuthPlugin } from "better-auth";
import {
  APIError,
  createAuthEndpoint,
  createAuthMiddleware,
  getSessionFromCtx,
  isAPIError,
  sessionMiddleware,
} from "better-auth/api";
import { deleteSessionCookie } from "better-auth/cookies";
import { z } from "zod";
import type { DeletionReport } from "./delete-account";
import { summarizeUserAgent } from "./request-facts";
import type { SecurityLog } from "./security-log";

export interface AccountPluginOptions {
  readonly allowSignUp: boolean;
  /** Seconds since sign-in within which a session may change two-step or delete the account. */
  readonly freshAge: number;
  readonly log: SecurityLog;
  readonly deleteAccount: (userId: string) => Promise<DeletionReport>;
  readonly passwordChanged: (user: { email: string; name: string }) => void;
}

/**
 * Changes, and reads of the two-step secret or new backup codes, that need a recent
 * sign-in on top of the password they already ask for.
 */
const NEEDS_FRESH_SESSION = new Set([
  "/two-factor/enable",
  "/two-factor/disable",
  "/two-factor/generate-backup-codes",
  "/two-factor/get-totp-uri",
]);
/** Where a successful call hands out a new, fully signed-in session. */
const SIGN_IN_PATHS = new Set([
  "/sign-in/email",
  "/two-factor/verify-totp",
  "/two-factor/verify-backup-code",
]);

export const NOT_FRESH = {
  code: "SESSION_NOT_FRESH",
  message: "For your safety, sign out and sign in again before making this change.",
} as const;

/** What Better Auth's own endpoints hand the hooks, read only as far as the log needs. */
const signInBody = z.object({ email: z.string() });
const changePasswordReply = z.object({
  user: z.object({ id: z.string(), email: z.string(), name: z.string() }),
});

function assertFresh(createdAt: Date | string, freshAge: number): void {
  if (Date.now() - new Date(createdAt).getTime() >= freshAge * 1000) {
    throw APIError.from("FORBIDDEN", NOT_FRESH);
  }
}

const headersOf = (ctx: { request?: Request | undefined; headers?: Headers | undefined }) => ({
  headers: ctx.request?.headers ?? ctx.headers ?? null,
});

/**
 * Warren's own account endpoints under /api/auth/account, served by Better Auth so they
 * share its session check, origin check and rate limits; and the hooks that write the
 * security log.
 */
export function accountPlugin(options: AccountPluginOptions) {
  return {
    id: "warren-account",
    endpoints: {
      /** Whether the sign-up page should offer a form. Needs no session. */
      signUpStatus: createAuthEndpoint("/account/sign-up-status", { method: "GET" }, async (ctx) =>
        ctx.json({ allowed: options.allowSignUp }),
      ),

      /** The user's signed-in devices, newest activity first. Tokens never leave the server. */
      accountSessions: createAuthEndpoint(
        "/account/sessions",
        { method: "GET", use: [sessionMiddleware] },
        async (ctx) => {
          const current = ctx.context.session;
          const sessions = await ctx.context.internalAdapter.listSessions(current.user.id, {
            onlyActiveSessions: true,
          });
          sessions.sort(
            (a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime(),
          );
          return ctx.json({
            sessions: sessions.map((s) => ({
              id: s.id,
              device: summarizeUserAgent(s.userAgent) ?? "Unknown browser",
              createdAt: new Date(s.createdAt).toISOString(),
              lastActiveAt: new Date(s.updatedAt).toISOString(),
              current: s.id === current.session.id,
            })),
          });
        },
      ),

      revokeAccountSession: createAuthEndpoint(
        "/account/sessions/revoke",
        { method: "POST", body: z.object({ id: z.string().min(1) }), use: [sessionMiddleware] },
        async (ctx) => {
          const current = ctx.context.session;
          if (ctx.body.id === current.session.id) {
            throw APIError.from("BAD_REQUEST", {
              code: "CURRENT_SESSION",
              message: "That is this device. Use Sign out instead.",
            });
          }
          const sessions = await ctx.context.internalAdapter.listSessions(current.user.id);
          const target = sessions.find((s) => s.id === ctx.body.id);
          if (!target) {
            throw APIError.from("NOT_FOUND", {
              code: "SESSION_NOT_FOUND",
              message: "That device is already signed out.",
            });
          }
          await ctx.context.internalAdapter.deleteSession(target.token);
          await options.log(current.user.id, "session_revoked", headersOf(ctx));
          return ctx.json({ ok: true });
        },
      ),

      revokeOtherAccountSessions: createAuthEndpoint(
        "/account/sessions/revoke-others",
        { method: "POST", use: [sessionMiddleware] },
        async (ctx) => {
          const current = ctx.context.session;
          const others = (await ctx.context.internalAdapter.listSessions(current.user.id)).filter(
            (s) => s.id !== current.session.id,
          );
          if (others.length > 0) {
            await ctx.context.internalAdapter.deleteSessions(others.map((s) => s.token));
            await options.log(current.user.id, "other_sessions_revoked", headersOf(ctx));
          }
          return ctx.json({ revoked: others.length });
        },
      ),

      /**
       * Deletes the account and everything in it, after the password, the word DELETE and
       * a recent sign-in. Says what could not be removed at the institutions.
       */
      deleteAccount: createAuthEndpoint(
        "/account/delete",
        {
          method: "POST",
          body: z.object({ password: z.string().max(256), confirm: z.string().max(32) }),
          use: [sessionMiddleware],
        },
        async (ctx) => {
          const { user, session } = ctx.context.session;
          if (ctx.body.confirm.trim() !== "DELETE") {
            throw APIError.from("BAD_REQUEST", {
              code: "CONFIRMATION_REQUIRED",
              message: "Type DELETE in capital letters to confirm.",
            });
          }
          assertFresh(session.createdAt, options.freshAge);
          const credential = await ctx.context.internalAdapter.findCredentialAccount(user.id);
          const valid =
            credential?.password != null &&
            (await ctx.context.password.verify({
              hash: credential.password,
              password: ctx.body.password,
            }));
          if (!valid) {
            throw APIError.from("BAD_REQUEST", {
              code: "INVALID_PASSWORD",
              message: "That password is not right.",
            });
          }
          const report = await options.deleteAccount(user.id);
          deleteSessionCookie(ctx);
          await options.log(null, "account_deleted", headersOf(ctx));
          return ctx.json({ deleted: true, ...report });
        },
      ),
    },

    hooks: {
      before: [
        {
          matcher: (ctx) => NEEDS_FRESH_SESSION.has(ctx.path ?? ""),
          handler: createAuthMiddleware(async (ctx) => {
            const session = await getSessionFromCtx(ctx);
            // No session: the endpoint itself answers that.
            if (session) assertFresh(session.session.createdAt, options.freshAge);
          }),
        },
      ],
      after: [
        {
          matcher: (ctx) => SIGN_IN_PATHS.has(ctx.path ?? ""),
          handler: createAuthMiddleware(async (ctx) => {
            const signedIn = ctx.context.newSession;
            // A password step that still needs its second factor made a session and then
            // deleted it again: that is not a sign-in yet. And a code that confirms a new
            // authenticator app replaces the session of someone already signed in: only a
            // code answering a sign-in challenge (which has its cookie) is a sign-in.
            const answersChallenge =
              ctx.path === "/sign-in/email" ||
              Boolean(ctx.getCookie(ctx.context.createAuthCookie("two_factor").name));
            if (
              signedIn &&
              answersChallenge &&
              (await ctx.context.internalAdapter.findSession(signedIn.session.token))
            ) {
              await options.log(signedIn.user.id, "sign_in", headersOf(ctx));
              return;
            }
            // A wrong password for an address that has an account. Unknown addresses are
            // not recorded: there is nobody to show them to.
            if (signedIn) return;
            const returned = ctx.context.returned;
            const body = signInBody.safeParse(ctx.body);
            if (
              ctx.path === "/sign-in/email" &&
              isAPIError(returned) &&
              returned.statusCode === 401 &&
              body.success
            ) {
              // Not awaited: a reply that waited for the lookup and the write would take
              // longer when the address has an account, and so give that away.
              const { internalAdapter } = ctx.context;
              const headers = headersOf(ctx);
              const record = async () => {
                const found = await internalAdapter.findUserByEmail(body.data.email.toLowerCase());
                if (found) await options.log(found.user.id, "sign_in_failed", headers);
              };
              ctx.context.runInBackground(
                record().catch((error: unknown) => {
                  console.error(
                    `[auth] A failed sign-in was not recorded: ${error instanceof Error ? error.name : "error"}`,
                  );
                }),
              );
            }
          }),
        },
        {
          matcher: (ctx) => ctx.path === "/change-password",
          handler: createAuthMiddleware(async (ctx) => {
            const changed = changePasswordReply.safeParse(ctx.context.returned);
            if (!changed.success) return;
            await options.log(changed.data.user.id, "password_changed", headersOf(ctx));
            options.passwordChanged(changed.data.user);
          }),
        },
      ],
    },

    rateLimit: [{ pathMatcher: (path: string) => path === "/account/delete", window: 60, max: 5 }],
  } satisfies BetterAuthPlugin;
}
