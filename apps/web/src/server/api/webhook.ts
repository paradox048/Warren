import type { Source } from "@warren/core";
import { findConnectionByProviderItem } from "@warren/db";
import { getContext } from "../context";
import { BodyTooLargeError, MAX_WEBHOOK_BYTES, readLimited } from "./body";
import { apiError, apiHeaders } from "./handler";
import { enforceAddressLimit, RATE_LIMITS } from "./ratelimit";

/**
 * Webhooks carry no session: the provider's signature is the only proof of who is
 * calling. A call that cannot be verified is refused and never starts a sync or is
 * believed about anything. With no adapter configured, nothing can verify, so every
 * call is refused.
 *
 * Anyone can call these addresses, so each caller is counted by address before anything
 * else is done, and the body is read only up to a small limit: a larger one is refused
 * before it is held in memory. Whatever goes wrong, the answer is one of the API's own
 * error bodies and the log names only the request id and what kind of error it was.
 */
export interface WebhookSpec {
  readonly provider: Source;
  /** True only when the signature proves the provider sent exactly this body. */
  verify(request: Request, rawBody: string): Promise<boolean>;
  /** The provider's own id for the connection the event is about, if it names one. */
  connectionOf(rawBody: string): string | null;
}

export function webhookRoute(spec: WebhookSpec | null = null) {
  return async (request: Request): Promise<Response> => {
    const requestId = crypto.randomUUID();
    const headers = apiHeaders(requestId);
    const where = `[webhook] ${requestId} ${new URL(request.url).pathname}`;
    try {
      const limited = await enforceAddressLimit(RATE_LIMITS.webhook, request, headers);
      if (limited) {
        console.warn(`${where}: rate limited`);
        return limited;
      }
      let rawBody: string;
      try {
        rawBody = new TextDecoder().decode(await readLimited(request, MAX_WEBHOOK_BYTES));
      } catch (error) {
        if (!(error instanceof BodyTooLargeError)) throw error;
        console.warn(`${where}: rejected, body too large`);
        return apiError(413, "invalid_request", "That request is too large.", headers);
      }
      const genuine = spec !== null && (await spec.verify(request, rawBody).catch(() => false));
      if (!genuine || spec === null) {
        console.warn(`${where}: rejected, signature not verified`);
        return apiError(401, "unauthenticated", "Signature not verified.", headers);
      }

      // Whatever the event says, the response is the same: fetch again and see for
      // ourselves. A sign-in problem then shows up as a failed sync, with its reason.
      const itemId = spec.connectionOf(rawBody);
      if (itemId) {
        const server = getContext();
        const connection = await findConnectionByProviderItem(server.db, spec.provider, itemId);
        if (connection)
          await server.enqueueSync({ userId: connection.userId, connectionId: connection.id });
      }
      return Response.json({ ok: true }, { status: 200, headers });
    } catch (error) {
      // Names only: a database error's message can quote the query and the values in it.
      // The provider retries a webhook that was not answered with success.
      console.error(`${where}: ${error instanceof Error ? error.name : "error"}`);
      return apiError(500, "internal", "Something went wrong.", headers);
    }
  };
}
