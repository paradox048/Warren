import { addDays, LOOK_AHEAD_DAYS, whatIfRequestSchema, whatIfResponseSchema } from "@warren/core";
import { defineRoute, HttpError } from "@/server/api/handler";
import { loadProjection, projectionView } from "@/server/api/views";

/**
 * The projection with one extra purchase added (spec 14.6). Nothing is stored. It is a
 * POST so the amount travels in the body and stays out of request logs.
 */
export const POST = defineRoute({
  body: whatIfRequestSchema,
  output: whatIfResponseSchema,
  handle: async ({ db, userId, body, server }) => {
    const today = server.today();
    if (body.date < today || body.date >= addDays(today, LOOK_AHEAD_DAYS)) {
      throw new HttpError(400, "invalid_request", "Pick a day in the next thirty days.", {
        date: "Outside the next thirty days",
      });
    }
    const { projection } = await loadProjection(db, userId, today, {
      date: body.date,
      amount: body.amount,
    });
    return { projection: projectionView(projection) };
  },
});
