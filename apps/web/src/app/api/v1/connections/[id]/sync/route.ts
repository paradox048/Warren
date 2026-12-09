import { syncResponseSchema } from "@warren/core";
import { getConnectionForSync } from "@warren/db";
import { defineRoute, HttpError, notFound } from "@/server/api/handler";
import { idParams } from "@/server/api/params";

/** "Refresh now". The sync itself runs in the worker; this only asks for it. */
export const POST = defineRoute({
  params: idParams,
  output: syncResponseSchema,
  status: 202,
  handle: async ({ db, userId, params, server }) => {
    const connection = await getConnectionForSync(db, userId, params.id);
    if (!connection) throw notFound("That connection");
    if (connection.status === "disconnected") {
      throw new HttpError(
        409,
        "conflict",
        "This connection is disconnected. Connect it again or import a statement.",
      );
    }
    return { queued: await server.enqueueSync({ userId, connectionId: connection.id }) };
  },
});
