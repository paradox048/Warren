import type { Executor } from "@warren/db";
import { createTestUser, withRollback } from "@warren/db/testing";
import { setContextForTests } from "../context";
import type { SyncJob } from "../jobs/queues";
import { seedDemo } from "../sync/seed-demo";

export const TODAY = "2026-12-09";
export const NOW = new Date("2026-12-09T17:00:00Z");

type Handler = (
  request: Request,
  context: { params: Promise<Record<string, string>> },
) => Promise<Response>;

export interface ApiTest {
  readonly db: Executor;
  /** The signed-in user. */
  readonly alice: string;
  /** Another user, who must never see or change Alice's data. */
  readonly mallory: string;
  readonly queued: SyncJob[];
  /** Whose session the next calls carry. Null means signed out. */
  signInAs(userId: string | null): void;
  call(
    handler: Handler,
    method: string,
    path: string,
    options?: {
      json?: unknown;
      form?: FormData;
      params?: Record<string, string>;
      headers?: Record<string, string>;
    },
  ): Promise<{ status: number; body: any }>; // eslint-disable-line @typescript-eslint/no-explicit-any
}

/**
 * Runs a test against real route handlers and a real database, inside a transaction that
 * is rolled back. `demo: true` starts Alice with the synthetic household.
 */
export function apiTest(
  fn: (t: ApiTest) => Promise<void>,
  options: { demo?: boolean } = {},
): () => Promise<void> {
  return () =>
    withRollback(async (tx) => {
      const alice = await createTestUser(tx, "alice");
      const mallory = await createTestUser(tx, "mallory");
      if (options.demo) await seedDemo(tx, alice, TODAY);

      let current: string | null = alice;
      const queued: SyncJob[] = [];
      setContextForTests({
        db: tx,
        session: () => Promise.resolve(current === null ? null : { userId: current }),
        today: () => TODAY,
        now: () => NOW,
        enqueueSync: (job) => {
          queued.push(job);
          return Promise.resolve(true);
        },
        tokenKey: () => Buffer.alloc(32, 7),
      });
      try {
        await fn({
          db: tx,
          alice,
          mallory,
          queued,
          signInAs: (userId) => {
            current = userId;
          },
          call: async (handler, method, path, opts = {}) => {
            const init: RequestInit = { method, headers: { host: "warren.test", ...opts.headers } };
            if (opts.json !== undefined) {
              init.body = JSON.stringify(opts.json);
              init.headers = { ...init.headers, "content-type": "application/json" };
            } else if (opts.form) {
              init.body = opts.form;
            }
            const response = await handler(new Request(`http://warren.test/api/v1${path}`, init), {
              params: Promise.resolve(opts.params ?? {}),
            });
            return { status: response.status, body: await response.json() };
          },
        });
      } finally {
        setContextForTests(null);
      }
    });
}
