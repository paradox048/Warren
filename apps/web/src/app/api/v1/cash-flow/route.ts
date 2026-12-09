import { cashFlowResponseSchema } from "@warren/core";
import { defineRoute } from "@/server/api/handler";
import { cashFlowResponse } from "@/server/api/views";

/** Home's headline: whether the user is covered, the sum behind what is spare, the look-ahead. */
export const GET = defineRoute({
  output: cashFlowResponseSchema,
  handle: ({ db, userId, server }) => cashFlowResponse(db, userId, server.today()),
});
