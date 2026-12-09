import { schema, type Db } from "@warren/db";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";

export const MIN_PASSWORD_LENGTH = 12;

export interface AuthSettings {
  readonly db: Db;
  readonly secret: string;
  readonly baseUrl: string;
  /** Only the invite script turns this on. The running app never lets strangers sign up. */
  readonly allowSignUp?: boolean;
  /** The web server passes Better Auth's Next.js cookie plugin; scripts pass nothing. */
  readonly plugins?: NonNullable<Parameters<typeof betterAuth>[0]["plugins"]>;
}

/**
 * Email-and-password sign-in. Passwords are hashed by Better Auth and sessions live in
 * the database. Sign-up over the network is off: accounts are created with
 * `pnpm user:create`, because Warren is invitation-only until Phase 3.
 */
export function createAuth(settings: AuthSettings) {
  if (settings.secret.length < 32) {
    throw new Error(
      "AUTH_SECRET must be at least 32 characters. Generate one with: openssl rand -base64 32",
    );
  }
  return betterAuth({
    secret: settings.secret,
    baseURL: settings.baseUrl,
    database: drizzleAdapter(settings.db, {
      provider: "pg",
      schema: {
        user: schema.users,
        session: schema.sessions,
        account: schema.authAccounts,
        verification: schema.verifications,
      },
    }),
    emailAndPassword: {
      enabled: true,
      disableSignUp: !settings.allowSignUp,
      minPasswordLength: MIN_PASSWORD_LENGTH,
    },
    session: { expiresIn: 60 * 60 * 24 * 30, updateAge: 60 * 60 * 24 },
    plugins: settings.plugins ?? [],
  });
}

export type Auth = ReturnType<typeof createAuth>;
