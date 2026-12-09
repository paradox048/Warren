import { holdingsResponseSchema } from "@warren/core";
import { listHoldings } from "@warren/db";
import { defineRoute } from "@/server/api/handler";

export const GET = defineRoute({
  output: holdingsResponseSchema,
  handle: async ({ db, userId }) => ({ holdings: await listHoldings(db, userId) }),
});
