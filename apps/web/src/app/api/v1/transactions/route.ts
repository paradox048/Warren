import { transactionsQuerySchema, transactionsResponseSchema } from "@warren/core";
import { listTransactions } from "@warren/db";
import { defineRoute } from "@/server/api/handler";

export const GET = defineRoute({
  query: transactionsQuerySchema,
  output: transactionsResponseSchema,
  handle: async ({ db, userId, query }) =>
    listTransactions(db, userId, {
      ...(query.accountId ? { accountId: query.accountId } : {}),
      ...(query.seriesId ? { seriesId: query.seriesId } : {}),
      ...(query.from ? { from: query.from } : {}),
      ...(query.to ? { to: query.to } : {}),
      ...(query.q ? { search: query.q } : {}),
      ...(query.limit ? { limit: query.limit } : {}),
      ...(query.cursor ? { cursor: query.cursor } : {}),
    }),
});
