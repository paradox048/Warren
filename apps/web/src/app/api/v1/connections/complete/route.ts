import { completeConnectRequestSchema, connectionResponseSchema } from "@warren/core";
import {
  createConnection,
  encryptToken,
  getConnectionForSync,
  listConnections,
  reconnect,
} from "@warren/db";
import { connectableProvider } from "@/server/api/connect";
import { defineRoute, notFound } from "@/server/api/handler";

/** Finishes a connection after the user returns from the institution's own sign-in. */
export const POST = defineRoute({
  body: completeConnectRequestSchema,
  output: connectionResponseSchema,
  status: 201,
  handle: async ({ db, userId, body, server }) => {
    const provider = connectableProvider(body.provider);
    if (body.connectionId && !(await getConnectionForSync(db, userId, body.connectionId))) {
      throw notFound("That connection");
    }
    const result = await provider.completeConnect(userId, body.payload);
    // The token is sealed before it touches the database and is never sent to a client.
    const sealed =
      result.accessToken === null ? null : encryptToken(result.accessToken, server.tokenKey());

    let connectionId = body.connectionId;
    if (connectionId) {
      if (sealed !== null) await reconnect(db, userId, connectionId, sealed);
    } else {
      const created = await createConnection(db, userId, {
        provider: body.provider,
        institution: result.institution,
        providerItemId: result.providerItemId,
        accessTokenEnc: sealed,
      });
      connectionId = created.id;
    }
    await server.enqueueSync({ userId, connectionId });

    const connection = (await listConnections(db, userId)).find((c) => c.id === connectionId);
    if (!connection) throw notFound("That connection");
    return { connection };
  },
});
