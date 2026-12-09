import { okSchema } from "@warren/core";
import { disconnectConnection, purgeConnection } from "@warren/db";
import { z } from "zod";
import { defineRoute, notFound } from "@/server/api/handler";
import { idParams } from "@/server/api/params";
import { analyse } from "@/server/sync/analyse";

/**
 * Disconnects: the stored token is deleted and history is kept, so statements can still
 * be imported. With `?purge=true` the connection's accounts and everything under them
 * are deleted as well (spec 13.5).
 */
export const DELETE = defineRoute({
  params: idParams,
  query: z.object({ purge: z.enum(["true", "false"]).optional() }),
  output: okSchema,
  handle: async ({ db, userId, params, query, server }) => {
    const done =
      query.purge === "true"
        ? await purgeConnection(db, userId, params.id)
        : await disconnectConnection(db, userId, params.id);
    if (!done) throw notFound("That connection");
    if (query.purge === "true") await analyse(db, userId, server.today());
    return { ok: true as const };
  },
});
