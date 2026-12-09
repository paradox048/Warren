import { webhookRoute } from "@/server/api/webhook";

// No session here by design: see webhookRoute. Signature verification is added with the adapter.
export const POST = webhookRoute();
