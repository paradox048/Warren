import type { ApiErrorBody } from "@warren/core";
import { clientAddress } from "./client-address";

/**
 * Request limits for the API. Every route built with `defineRoute` or `webhookRoute`
 * passes through here, so a route cannot forget to be limited.
 *
 * A signed-in caller is counted by user id. A caller with no session, and a webhook, is
 * counted by client address (see client-address.ts for when an address is known).
 *
 * Counting is a fixed window: the first request opens a window, requests inside it are
 * counted, and the count starts again when the window ends. A caller can therefore send
 * up to twice the limit across the edge of two windows. That is accepted: the limits are
 * there to stop abuse and runaway clients, not to meter usage exactly.
 */

/** Where counts are kept. */
export interface RateLimitStore {
  /** Adds one to the count for `key` and returns the count and when its window ends. */
  increment(
    key: string,
    windowMs: number,
    now: number,
  ): Promise<{ readonly count: number; readonly resetAt: number }>;
}

/**
 * Counts held in this process's memory.
 *
 * NOTE: this is only correct with ONE app instance. Two instances would each keep their
 * own counts, so the real limit would be the configured one times the number of
 * instances, and a restart forgets every count. Running more than one instance needs a
 * store both can see (a PostgreSQL table or Redis) behind the same interface.
 */
export class MemoryRateLimitStore implements RateLimitStore {
  private readonly windows = new Map<string, { count: number; resetAt: number }>();
  private nextSweep = 0;

  /** `maxKeys` bounds memory: a flood of distinct keys cannot grow the map without end. */
  constructor(private readonly maxKeys = 50_000) {}

  increment(key: string, windowMs: number, now: number) {
    this.sweep(now);
    const current = this.windows.get(key);
    if (current && current.resetAt > now) {
      current.count += 1;
      return Promise.resolve({ count: current.count, resetAt: current.resetAt });
    }
    // Deleted first so a renewed key moves to the end: the map stays oldest-first.
    this.windows.delete(key);
    if (this.windows.size >= this.maxKeys) {
      const oldest = this.windows.keys().next();
      if (!oldest.done) this.windows.delete(oldest.value);
    }
    const fresh = { count: 1, resetAt: now + windowMs };
    this.windows.set(key, fresh);
    return Promise.resolve({ count: fresh.count, resetAt: fresh.resetAt });
  }

  /** How many keys are held. For tests. */
  get size(): number {
    return this.windows.size;
  }

  /** Drops ended windows, at most once every half minute. */
  private sweep(now: number): void {
    if (now < this.nextSweep) return;
    this.nextSweep = now + 30_000;
    for (const [key, window] of this.windows) {
      if (window.resetAt <= now) this.windows.delete(key);
    }
  }
}

export interface RateLimitRule {
  /** Part of the bucket key, so each rule counts separately. */
  readonly name: string;
  readonly limit: number;
  readonly windowMs: number;
}

const MINUTE = 60_000;

/**
 * The limits. The app's own screens make a handful of reads per page and a write per
 * click, so these sit far above honest use and well below what a script can send.
 */
export const RATE_LIMITS = {
  /** GET and HEAD by a signed-in user. Home alone makes about six. */
  read: { name: "read", limit: 300, windowMs: MINUTE },
  /** Anything that changes data. */
  write: { name: "write", limit: 60, windowMs: MINUTE },
  /**
   * The costly ones: a statement upload (up to 5 MB parsed in memory) and starting or
   * finishing a connection (each calls Plaid or SnapTrade, which bill and limit us), and
   * the data export, which reads every row the user has.
   */
  sensitive: { name: "sensitive", limit: 10, windowMs: MINUTE },
  /** Requests to /api/v1 with no session, per client address. All of them answer 401. */
  anonymous: { name: "anonymous", limit: 60, windowMs: MINUTE },
  /** Webhook calls, per client address, counted before the signature is checked. */
  webhook: { name: "webhook", limit: 120, windowMs: MINUTE },
  /** The health check, per client address. A probe every few seconds fits easily. */
  health: { name: "health", limit: 60, windowMs: MINUTE },
} as const satisfies Record<string, RateLimitRule>;

export type RateLimitTier = keyof typeof RATE_LIMITS;

/** Costly whatever the method, so checked before a read is let through as a read. */
const SENSITIVE_ANY_METHOD = [/^\/api\/v1\/me\/export\/?$/];

const SENSITIVE_PATHS = [
  /^\/api\/v1\/accounts\/[^/]+\/import\/?$/,
  /^\/api\/v1\/connections\/(?:begin|complete)\/?$/,
];

/**
 * Which limit a signed-in request falls under, from its method and address alone. Kept
 * here, not in each route file, so the whole policy can be read in one place.
 */
export function tierForRequest(method: string, pathname: string): RateLimitTier {
  if (SENSITIVE_ANY_METHOD.some((pattern) => pattern.test(pathname))) return "sensitive";
  if (method === "GET" || method === "HEAD") return "read";
  return SENSITIVE_PATHS.some((pattern) => pattern.test(pathname)) ? "sensitive" : "write";
}

export type RateLimitDecision =
  | { readonly kind: "allowed" }
  /** `retryAfterSeconds`: whole seconds until the window ends, at least 1. */
  | { readonly kind: "limited"; readonly retryAfterSeconds: number };

export class RateLimiter {
  constructor(
    private readonly store: RateLimitStore = new MemoryRateLimitStore(),
    private readonly now: () => number = Date.now,
  ) {}

  /** Counts one request by `subject` (a user id or an address) against `rule`. */
  async check(rule: RateLimitRule, subject: string): Promise<RateLimitDecision> {
    const now = this.now();
    const { count, resetAt } = await this.store.increment(
      `${rule.name}:${subject}`,
      rule.windowMs,
      now,
    );
    if (count <= rule.limit) return { kind: "allowed" };
    return { kind: "limited", retryAfterSeconds: Math.max(1, Math.ceil((resetAt - now) / 1000)) };
  }
}

// Kept on globalThis so a development reload does not forget every count.
const globals = globalThis as typeof globalThis & { __warrenRateLimiter?: RateLimiter };
let override: RateLimiter | null = null;

export function getRateLimiter(): RateLimiter {
  return override ?? (globals.__warrenRateLimiter ??= new RateLimiter());
}

/** For tests only: replaces the limiter until called again with null. */
export function setRateLimiterForTests(limiter: RateLimiter | null): void {
  override = limiter;
}

/** The 429 answer: the API's usual error body, plus when to try again. */
export function tooManyRequests(
  retryAfterSeconds: number,
  headers: Record<string, string> = {},
): Response {
  const body: ApiErrorBody = {
    error: {
      code: "rate_limited",
      message: "Too many requests. Wait a moment and try again.",
    },
  };
  return Response.json(body, {
    status: 429,
    headers: {
      "cache-control": "no-store",
      "retry-after": String(retryAfterSeconds),
      ...headers,
    },
  });
}

/**
 * Counts one request by `subject` against `rule` and answers 429 when it is over the
 * limit, or null when it may go ahead.
 */
export async function enforceLimit(
  rule: RateLimitRule,
  subject: string,
  headers: Record<string, string> = {},
): Promise<Response | null> {
  const decision = await getRateLimiter().check(rule, subject);
  return decision.kind === "allowed" ? null : tooManyRequests(decision.retryAfterSeconds, headers);
}

/** The same, for a caller known only by the address it came from. */
export function enforceAddressLimit(
  rule: RateLimitRule,
  request: Request,
  headers: Record<string, string> = {},
): Promise<Response | null> {
  return enforceLimit(rule, `address:${clientAddress(request)}`, headers);
}

/** The same, for a signed-in user: the tier follows from the method and the address. */
export function enforceUserLimit(
  request: Request,
  userId: string,
  headers: Record<string, string> = {},
): Promise<Response | null> {
  const tier = tierForRequest(request.method, new URL(request.url).pathname);
  return enforceLimit(RATE_LIMITS[tier], `user:${userId}`, headers);
}
