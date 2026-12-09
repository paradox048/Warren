import { beginConnectRequestSchema, beginConnectResponseSchema } from "@warren/core";
import { getConnectionForSync } from "@warren/db";
import { connectableProvider } from "@/server/api/connect";
import { defineRoute, notFound } from "@/server/api/handler";

/** Starts a connection, or a fresh sign-in to an existing one when `connectionId` is given. */
export const POST = defineRoute({
  body: beginConnectRequestSchema,
  output: beginConnectResponseSchema,
  handle: async ({ db, userId, body }) => {
    const provider = connectableProvider(body.provider);
    if (body.connectionId && !(await getConnectionForSync(db, userId, body.connectionId))) {
      throw notFound("That connection");
    }
    return { session: await provider.beginConnect(userId) };
  },
});
