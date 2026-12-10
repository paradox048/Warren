import { connectionsResponseSchema } from "@warren/core";
import { listConnections } from "@warren/db";
import { defineRoute } from "@/server/api/handler";
import { connectableSources } from "@/server/providers";

export const GET = defineRoute({
  output: connectionsResponseSchema,
  handle: async ({ db, userId }) => ({
    connections: await listConnections(db, userId),
    available: connectableSources(),
  }),
});
