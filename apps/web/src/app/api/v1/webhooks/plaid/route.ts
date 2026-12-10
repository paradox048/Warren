import { plaidWebhookItemId } from "@warren/providers";
import { webhookRoute } from "@/server/api/webhook";
import { plaidProvider } from "@/server/providers";

// No session here by design: Plaid's signature is the proof. See webhookRoute.
export const POST = webhookRoute({
  provider: "plaid",
  verify: (request, rawBody) =>
    plaidProvider()?.verifyWebhook(request.headers.get("plaid-verification"), rawBody) ??
    Promise.resolve(false),
  connectionOf: plaidWebhookItemId,
});
