import { okSchema, sourceSchema } from "@warren/core";
import {
  decryptToken,
  disconnectConnection,
  getConnectionForSync,
  purgeConnection,
} from "@warren/db";
import type { ConnectionRef } from "@warren/providers";
import { z } from "zod";
import { defineRoute, notFound } from "@/server/api/handler";
import { idParams } from "@/server/api/params";
import { providerFor } from "@/server/providers";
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
    // The institution is told to forget the connection too, so access really ends and
    // not just Warren's copy of the token. If it cannot be reached, or this server cannot
    // read the stored token, disconnecting here still goes ahead: the token is deleted
    // either way.
    const connection = await getConnectionForSync(db, userId, params.id);
    if (!connection) throw notFound("That connection");
    const source = sourceSchema.safeParse(connection.provider);
    const provider = source.success ? providerFor(source.data) : null;
    if (provider && "remove" in provider && typeof provider.remove === "function") {
      const remove = provider.remove as (ref: ConnectionRef) => Promise<void>;
      try {
        await remove({
          connectionId: connection.id,
          providerItemId: connection.providerItemId,
          accessToken:
            connection.accessTokenEnc === null
              ? null
              : decryptToken(connection.accessTokenEnc, server.tokenKey()),
        });
      } catch {
        console.warn("[connections] the institution could not be told about a disconnect");
      }
    }
    const done =
      query.purge === "true"
        ? await purgeConnection(db, userId, params.id)
        : await disconnectConnection(db, userId, params.id);
    if (!done) throw notFound("That connection");
    if (query.purge === "true") await analyse(db, userId, server.today());
    return { ok: true as const };
  },
});
