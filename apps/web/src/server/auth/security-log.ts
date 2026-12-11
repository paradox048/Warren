import { recordSecurityEvent, type Executor, type SecurityEventType } from "@warren/db";
import { addressFrom, summarizeUserAgent } from "./request-facts";

/** Where an event came from: the request's headers, when there was a request. */
export interface EventSource {
  readonly headers?: Headers | null;
}

/**
 * Writes security events. A failure to write one is logged by name and never stops the
 * sign-in, reset or change it describes. Nothing secret is ever passed in: only the type,
 * the trusted address and a short browser summary.
 */
export function securityLog(db: Executor) {
  return async function record(
    userId: string | null,
    type: SecurityEventType,
    source?: EventSource | null,
  ): Promise<void> {
    try {
      await recordSecurityEvent(db, userId, {
        type,
        // The clock, not the database's now(): that is fixed for a whole transaction.
        at: new Date(),
        ip: addressFrom(source?.headers),
        userAgent: summarizeUserAgent(source?.headers?.get("user-agent")),
      });
    } catch (error) {
      console.error(
        `[auth] could not record a ${type} event: ${error instanceof Error ? error.name : "error"}`,
      );
    }
  };
}

export type SecurityLog = ReturnType<typeof securityLog>;
