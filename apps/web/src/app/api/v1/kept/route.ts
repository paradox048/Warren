import { keptResponseSchema } from "@warren/core";
import { defineRoute } from "@/server/api/handler";
import { keptResponse } from "@/server/api/views";

/** What each of the last six completed pay periods ended up with (spec 14.4). */
export const GET = defineRoute({
  output: keptResponseSchema,
  handle: ({ db, userId, server }) => keptResponse(db, userId, server.today()),
});
