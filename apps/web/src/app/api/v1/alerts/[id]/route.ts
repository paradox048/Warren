import { alertResponseSchema, updateAlertRequestSchema } from "@warren/core";
import { markAlertRead } from "@warren/db";
import { defineRoute, notFound } from "@/server/api/handler";
import { idParams } from "@/server/api/params";

export const PATCH = defineRoute({
  params: idParams,
  body: updateAlertRequestSchema,
  output: alertResponseSchema,
  handle: async ({ db, userId, params }) => {
    const alert = await markAlertRead(db, userId, params.id);
    if (!alert) throw notFound("That alert");
    return { alert };
  },
});
