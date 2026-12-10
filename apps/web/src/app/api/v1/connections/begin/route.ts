import { beginConnectRequestSchema, beginConnectResponseSchema } from "@warren/core";
import { decryptToken, getConnectionForSync } from "@warren/db";
import type { ConnectionRef } from "@warren/providers";
import { connectableProvider } from "@/server/api/connect";
import { defineRoute, notFound } from "@/server/api/handler";

/** Starts a connection, or a fresh sign-in to an existing one when `connectionId` is given. */
export const POST = defineRoute({
  body: beginConnectRequestSchema,
  output: beginConnectResponseSchema,
  handle: async ({ db, userId, body, server }) => {
    const provider = connectableProvider(body.provider);
    let existing: ConnectionRef | undefined;
    if (body.connectionId) {
      const connection = await getConnectionForSync(db, userId, body.connectionId);
      if (!connection || connection.provider !== body.provider) throw notFound("That connection");
      existing = {
        connectionId: connection.id,
        providerItemId: connection.providerItemId,
        accessToken:
          connection.accessTokenEnc === null
            ? null
            : decryptToken(connection.accessTokenEnc, server.tokenKey()),
      };
    }
    return { session: await provider.beginConnect(userId, existing) };
  },
});
