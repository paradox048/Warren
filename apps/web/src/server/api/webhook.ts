import type { ApiErrorBody } from "@warren/core";

/**
 * Webhooks carry no session: the provider's signature is the only proof of who is
 * calling. Verification for each provider arrives with its adapter (plan M8 and M9).
 * Until then nothing can verify, so every call is refused. That is the safe default: an
 * unverified webhook must never start a sync or be believed about anything.
 */
export type WebhookVerifier = (request: Request, rawBody: string) => Promise<boolean>;

const refuseAll: WebhookVerifier = () => Promise.resolve(false);

export function webhookRoute(verify: WebhookVerifier = refuseAll) {
  return async (request: Request): Promise<Response> => {
    const rawBody = await request.text();
    const genuine = await verify(request, rawBody).catch(() => false);
    if (!genuine) {
      console.warn(`[webhook] rejected ${new URL(request.url).pathname}: signature not verified`);
      const body: ApiErrorBody = {
        error: { code: "unauthenticated", message: "Signature not verified." },
      };
      return Response.json(body, { status: 401, headers: { "cache-control": "no-store" } });
    }
    return Response.json({ ok: true }, { headers: { "cache-control": "no-store" } });
  };
}
