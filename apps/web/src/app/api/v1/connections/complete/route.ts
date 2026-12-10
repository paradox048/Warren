import { completeConnectRequestSchema, connectionResponseSchema } from "@warren/core";
import {
  createConnection,
  encryptToken,
  getConnectionByProviderItem,
  getConnectionForSync,
  listConnections,
  ProviderItemTakenError,
  reconnect,
} from "@warren/db";
import { connectableProvider } from "@/server/api/connect";
import { defineRoute, HttpError, notFound } from "@/server/api/handler";

const unfinished = () =>
  new HttpError(400, "invalid_request", "The sign-in did not finish. Try connecting again.");

/** The institution's connection is stored on a different connection than the one asked for. */
const alreadyConnected = () =>
  new HttpError(
    409,
    "conflict",
    "That sign-in is already connected elsewhere, so nothing was changed.",
  );

/**
 * Finishes a connection after the user returns from the sign-in. Finishing the same
 * sign-in again returns the connection it made the first time.
 */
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

    // The institution's own id says which connection this is. One that is already stored
    // for this user is repaired in place, whether or not the browser said so: finishing
    // the same sign-in twice (a reload, a lost reply, another tab) is not an error.
    const stored =
      result.providerItemId === null
        ? null
        : await getConnectionByProviderItem(db, userId, body.provider, result.providerItemId);
    if (stored && body.connectionId && stored.id !== body.connectionId) throw alreadyConnected();

    let connectionId = body.connectionId ?? stored?.id;
    try {
      if (connectionId) {
        // A sign-in repaired in place hands back no new token: the saved one works again.
        if (sealed !== null) {
          await reconnect(db, userId, connectionId, sealed, result.providerItemId);
        } else if (stored && stored.accessTokenEnc === null) {
          throw unfinished();
        }
      } else {
        if (sealed === null || result.providerItemId === null) throw unfinished();
        const created = await createConnection(db, userId, {
          provider: body.provider,
          institution: result.institution,
          providerItemId: result.providerItemId,
          accessTokenEnc: sealed,
        });
        connectionId = created.id;
      }
    } catch (error) {
      if (!(error instanceof ProviderItemTakenError) || result.providerItemId === null) throw error;
      // Stored between the look-up above and the write. If it is this user's own (the
      // same sign-in finished twice at once), that is the connection; refresh its token.
      const raced = await getConnectionByProviderItem(
        db,
        userId,
        body.provider,
        result.providerItemId,
      );
      if (!raced || (body.connectionId && raced.id !== body.connectionId)) {
        throw alreadyConnected();
      }
      if (sealed !== null) await reconnect(db, userId, raced.id, sealed, result.providerItemId);
      connectionId = raced.id;
    }
    // A new sign-in: the institution may take a few minutes to hand over all its history.
    await server.enqueueSync({ userId, connectionId }, true);

    const connection = (await listConnections(db, userId)).find((c) => c.id === connectionId);
    if (!connection) throw notFound("That connection");
    return { connection };
  },
});
