import { alertsResponseSchema } from "@warren/core";
import { listAlerts } from "@warren/db";
import { defineRoute } from "@/server/api/handler";

export const GET = defineRoute({
  output: alertsResponseSchema,
  handle: async ({ db, userId }) => ({ alerts: await listAlerts(db, userId) }),
});
