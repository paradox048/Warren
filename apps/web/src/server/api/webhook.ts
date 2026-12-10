import type { ApiErrorBody, Source } from "@warren/core";
import { findConnectionByProviderItem } from "@warren/db";
import { getContext } from "../context";
import { BodyTooLargeError, MAX_WEBHOOK_BYTES, readLimited } from "./body";

/**
 * Webhooks carry no session: the provider's signature is the only proof of who is
 * calling. A call that cannot be verified is refused and never starts a sync or is
 * believed about anything. With no adapter configured, nothing can verify, so every
 * call is refused.
 *
 * Anyone can call these addresses, so the body is read only up to a small limit: a
 * larger one is refused before it is held in memory.
 */
export interface WebhookSpec {
  readonly provider: Source;
  /** True only when the signature proves the provider sent exactly this body. */
  verify(request: Request, rawBody: string): Promise<boolean>;
  /** The provider's own id for the connection the event is about, if it names one. */
  connectionOf(rawBody: string): string | null;
}

const reply = (status: number, body: ApiErrorBody | { ok: true }) =>
  Response.json(body, { status, headers: { "cache-control": "no-store" } });

export function webhookRoute(spec: WebhookSpec | null = null) {
  return async (request: Request): Promise<Response> => {
    const path = new URL(request.url).pathname;
    let rawBody: string;
    try {
      rawBody = new TextDecoder().decode(await readLimited(request, MAX_WEBHOOK_BYTES));
    } catch (error) {
      if (!(error instanceof BodyTooLargeError)) throw error;
      console.warn(`[webhook] rejected ${path}: body too large`);
      return reply(413, {
        error: { code: "invalid_request", message: "That request is too large." },
      });
    }
    const genuine = spec !== null && (await spec.verify(request, rawBody).catch(() => false));
    if (!genuine || spec === null) {
      console.warn(`[webhook] rejected ${path}: signature not verified`);
      return reply(401, { error: { code: "unauthenticated", message: "Signature not verified." } });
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
    return reply(200, { ok: true });
  };
}
