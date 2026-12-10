import { transactionsQuerySchema, transactionsResponseSchema } from "@warren/core";
import { InvalidCursorError, listTransactions } from "@warren/db";
import { defineRoute, HttpError } from "@/server/api/handler";

export const GET = defineRoute({
  query: transactionsQuerySchema,
  output: transactionsResponseSchema,
  handle: async ({ db, userId, query }) =>
    // The schema already refuses a malformed cursor; this keeps it a 400 if the two drift.
    listTransactions(db, userId, {
      ...(query.accountId ? { accountId: query.accountId } : {}),
      ...(query.seriesId ? { seriesId: query.seriesId } : {}),
      ...(query.from ? { from: query.from } : {}),
      ...(query.to ? { to: query.to } : {}),
      ...(query.q ? { search: query.q } : {}),
      ...(query.limit ? { limit: query.limit } : {}),
      ...(query.cursor ? { cursor: query.cursor } : {}),
    }).catch((error: unknown) => {
      if (error instanceof InvalidCursorError) {
        throw new HttpError(400, "invalid_request", "The query is not valid.", {
          cursor: "Expected the nextCursor of an earlier page",
        });
      }
      throw error;
    }),
});
