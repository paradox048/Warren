import { snapTradeWebhookConnectionId } from "@warren/providers";
import { webhookRoute } from "@/server/api/webhook";
import { snapTradeProvider } from "@/server/providers";

// No session here by design: SnapTrade's signature is the proof. See webhookRoute.
export const POST = webhookRoute({
  provider: "snaptrade",
  verify: (request, rawBody) =>
    Promise.resolve(
      snapTradeProvider()?.verifyWebhook(request.headers.get("signature"), rawBody) ?? false,
    ),
  connectionOf: snapTradeWebhookConnectionId,
});
