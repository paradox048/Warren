/**
 * Checks the settings Warren needs before the web server or the worker starts, so a
 * missing or malformed one stops it at once with a clear message instead of failing
 * later, on some user's request. Messages name the setting and the rule it breaks and
 * never include its value, so they are safe to show in a host's log.
 */

import { signUpAllowed } from "./mail/mailer";

type Env = Record<string, string | undefined>;
export type Role = "web" | "worker";

/** A setting that is missing or wrong. Its message holds no value. */
export class EnvError extends Error {
  constructor(readonly problems: readonly string[]) {
    super(
      `Warren cannot start. Fix these settings and start it again:\n${problems
        .map((p) => `  - ${p}`)
        .join("\n")}`,
    );
    this.name = "EnvError";
  }
}

const MIN_AUTH_SECRET = 32;
const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

const set = (value: string | undefined): value is string =>
  value !== undefined && value.trim() !== "";

/** 32 bytes, base64 (with or without padding, either alphabet), as `openssl rand -base64 32` makes. */
export function isTokenKey(value: string): boolean {
  return /^[A-Za-z0-9+/_-]{43}=?$/.test(value) && Buffer.from(value, "base64").length === 32;
}

/**
 * Every problem with the settings for `role`, as sentences. Empty when all is well.
 *
 * In production every setting the role needs is required. In development the database
 * address falls back to the local Docker one and APP_URL to http://localhost:3000, as
 * the rest of the code already does, but a setting that is given must still be valid.
 */
export function envProblems(env: Env, role: Role): string[] {
  const production = env.NODE_ENV === "production";
  const problems: string[] = [];

  if (!set(env.DATABASE_URL)) {
    if (production) problems.push("DATABASE_URL is not set.");
  } else if (!/^postgres(ql)?:\/\//.test(env.DATABASE_URL)) {
    problems.push("DATABASE_URL must start with postgres:// or postgresql://.");
  }

  // Both roles: the web server serves this address, and the links in the worker's
  // warning emails point to it.
  let url: URL | null = null;
  if (!set(env.APP_URL)) {
    if (production) problems.push("APP_URL is not set. Give the address people use, https://.");
  } else {
    try {
      url = new URL(env.APP_URL);
    } catch {
      problems.push("APP_URL is not a valid address, such as https://warren.example.com.");
    }
    if (url && url.protocol !== "https:" && url.protocol !== "http:") {
      problems.push("APP_URL must start with https://.");
    } else if (url && production && url.protocol !== "https:" && !LOOPBACK.has(url.hostname)) {
      // Over plain http the session cookie and every balance would cross the network
      // readable. Only a machine talking to itself is exempt.
      problems.push("APP_URL must start with https:// in production.");
    }
  }

  if (role === "web") {
    if (!set(env.AUTH_SECRET)) {
      problems.push(
        `AUTH_SECRET is not set. Make one with: openssl rand -base64 ${MIN_AUTH_SECRET}`,
      );
    } else if (env.AUTH_SECRET.length < MIN_AUTH_SECRET) {
      problems.push(
        `AUTH_SECRET is shorter than ${MIN_AUTH_SECRET} characters. Make one with: openssl rand -base64 ${MIN_AUTH_SECRET}`,
      );
    }

    // In production the app serves plain http behind a TLS proxy. Unless it believes the
    // proxy's X-Forwarded-For, every signed-out caller shares one rate-limit bucket, so
    // one stranger could use up sign-in, the health check and webhooks for everyone.
    const proxyOff = env.TRUST_PROXY === undefined || env.TRUST_PROXY === "false";
    if (production && proxyOff && !(url && LOOPBACK.has(url.hostname))) {
      problems.push(
        "TRUST_PROXY must be true in production. Warren runs behind a proxy that appends the " +
          "caller's address to X-Forwarded-For; without it every signed-out caller shares one " +
          "rate limit, and one of them could lock everyone else out.",
      );
    }

    // Checked here so a missing key stops the start, not the first sign-in.
    if (production && signUpAllowed(env) && !(set(env.RESEND_API_KEY) && set(env.MAIL_FROM))) {
      problems.push(
        "RESEND_API_KEY and MAIL_FROM must both be set while sign-up is allowed, or new users " +
          "could never confirm their address. Set them, or turn sign-up off with ALLOW_SIGN_UP=false.",
      );
    }
  }

  // The worker loads the key as it starts. The web server needs it only to connect a
  // provider, so there it is required in production when a provider is set up, and
  // otherwise checked only if it is given.
  const providers = set(env.PLAID_CLIENT_ID) || set(env.SNAPTRADE_CLIENT_ID);
  const keyNeeded = role === "worker" || (production && providers);
  if (!set(env.TOKEN_ENCRYPTION_KEY)) {
    if (keyNeeded)
      problems.push("TOKEN_ENCRYPTION_KEY is not set. Make one with: openssl rand -base64 32");
  } else if (!isTokenKey(env.TOKEN_ENCRYPTION_KEY)) {
    problems.push(
      "TOKEN_ENCRYPTION_KEY must be 32 bytes written in base64. Make one with: openssl rand -base64 32",
    );
  }

  if (env.TRUST_PROXY !== undefined && env.TRUST_PROXY !== "true" && env.TRUST_PROXY !== "false") {
    problems.push("TRUST_PROXY must be true or false.");
  }

  return problems;
}

/** Throws an EnvError listing every problem, or returns quietly. */
export function assertEnv(env: Env, role: Role): void {
  const problems = envProblems(env, role);
  if (problems.length > 0) throw new EnvError(problems);
}

/**
 * For the web server's start: prints every problem, then exits in production so the host
 * sees a failed start and sends no traffic to it. In development it throws instead, so
 * the dev server shows the message without being killed.
 */
export function checkEnvAtStart(role: Role): void {
  const problems = envProblems(process.env, role);
  if (problems.length === 0) return;
  const error = new EnvError(problems);
  console.error(error.message);
  if (process.env.NODE_ENV === "production") process.exit(1);
  throw error;
}
