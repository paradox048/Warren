import { completeConnectRequestSchema, connectionResponseSchema } from "@warren/core";
import {
  createConnection,
  encryptToken,
  getConnectionForSync,
  listConnections,
  reconnect,
} from "@warren/db";
import { connectableProvider } from "@/server/api/connect";
import { defineRoute, HttpError, notFound } from "@/server/api/handler";

/** Finishes a connection after the user returns from the institution's own sign-in. */
export const POST = defineRoute({
  body: completeConnectRequestSchema,
  output: connectionResponseSchema,
  status: 201,
  handle: async ({ db, userId, body, server }) => {
    const provider = connectableProvider(body.provider);
    if (body.connectionId) {
      const existing = await getConnectionForSync(db, userId, body.connectionId);
      if (!existing || existing.provider !== body.provider) throw notFound("That connection");
    }
    const result = await provider.completeConnect(userId, body.payload);
    // The token is sealed before it touches the database and is never sent to a client.
    const sealed =
      result.accessToken === null ? null : encryptToken(result.accessToken, server.tokenKey());

    let connectionId = body.connectionId;
    if (connectionId) {
      // A sign-in repaired in place hands back no new token: the saved one works again.
      if (sealed !== null) await reconnect(db, userId, connectionId, sealed, result.providerItemId);
    } else {
      if (sealed === null || result.providerItemId === null) {
        throw new HttpError(
          400,
          "invalid_request",
          "The sign-in did not finish. Try connecting again.",
        );
      }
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
