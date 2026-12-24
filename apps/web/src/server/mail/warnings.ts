import { createHash } from "node:crypto";
import { EMAILED_ALERT_TYPES } from "@warren/core";
import { markWarningsEmailed, pendingWarnings, type Executor } from "@warren/db";
import type { Mailer } from "./mailer";
import { warningsMessage } from "./templates";

/** Older than this, a warning is not emailed: it is old news, or the user has seen it. */
export const WARNING_MAX_AGE_MS = 48 * 3_600_000;

export interface SendWarningsResult {
  /** Users who had warnings waiting. */
  readonly users: number;
  /** Emails sent: one per user at most. */
  readonly emails: number;
  /** Users whose email could not be sent. Their warnings wait for the next run. */
  readonly failed: number;
}

/**
 * Names one email: the same user and the same warnings always give the same key, so a
 * resend of it is dropped by the mail service. A warning that is resolved and then
 * comes back keeps its id but gets a new raised time, so it is a new email; on the id
 * alone the mail service would drop it as a resend for a day. Hashed, so no id leaves
 * the server.
 */
export function warningsIdempotencyKey(
  userId: string,
  warnings: readonly { readonly id: string; readonly createdAt: Date }[],
): string {
  const parts = warnings.map((w) => `${w.id}@${w.createdAt.toISOString()}`).sort();
  const digest = createHash("sha256")
    .update(`${userId}\n${parts.join(",")}`)
    .digest("hex");
  return `warnings-${digest}`;
}

/**
 * Emails each user every warning waiting for them, in one message, and then marks those
 * warnings emailed. Sending comes first, so a crash in between means the next run sends
 * again; the idempotency key lets the mail service drop that second copy. A user whose
 * send fails is counted and passed over, and their warnings wait for the next run. With
 * mail off, nothing is sent and nothing is marked.
 */
export async function sendWarnings(deps: {
  readonly db: Executor;
  readonly mailer: Mailer;
  readonly now: Date;
  readonly appUrl: string;
  readonly log?: (line: string) => void;
}): Promise<SendWarningsResult> {
  if (deps.mailer.transport === "off") return { users: 0, emails: 0, failed: 0 };
  const log = deps.log ?? ((line: string) => console.warn(line));
  const pending = await pendingWarnings(deps.db, {
    now: deps.now,
    types: EMAILED_ALERT_TYPES,
    maxAgeMs: WARNING_MAX_AGE_MS,
  });
  let emails = 0;
  let failed = 0;
  for (const user of pending) {
    const ids = user.warnings.map((w) => w.id);
    try {
      await deps.mailer.send({
        ...warningsMessage(user, user.warnings, deps.appUrl),
        idempotencyKey: warningsIdempotencyKey(user.userId, user.warnings),
      });
    } catch (error) {
      // The name only: a transport's message can quote the address or the message.
      log(`warnings: an email could not be sent: ${error instanceof Error ? error.name : "error"}`);
      failed++;
      continue;
    }
    await markWarningsEmailed(deps.db, user.userId, ids, deps.now);
    emails++;
  }
  return { users: pending.length, emails, failed };
}
