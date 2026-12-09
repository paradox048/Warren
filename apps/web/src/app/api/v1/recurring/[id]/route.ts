import { seriesResponseSchema, updateSeriesRequestSchema } from "@warren/core";
import { getSeries, updateSeriesDecision, type SeriesDecision } from "@warren/db";
import { defineRoute, HttpError, notFound } from "@/server/api/handler";
import { idParams } from "@/server/api/params";
import { seriesView } from "@/server/api/views";
import { analyse } from "@/server/sync/analyse";

const DECISIONS: Record<"confirm" | "dismiss" | "cancel" | "restore", SeriesDecision> = {
  confirm: { confirmed: true, status: "active" },
  dismiss: { status: "dismissed" },
  cancel: { status: "cancelled" },
  restore: { status: "active" },
};

/** The user's say on a regular charge. Detection never overwrites these choices. */
export const PATCH = defineRoute({
  params: idParams,
  body: updateSeriesRequestSchema,
  output: seriesResponseSchema,
  handle: async ({ db, userId, params, body, server }) => {
    const existing = await getSeries(db, userId, params.id);
    if (!existing) throw notFound("That regular charge");
    if (body.kind !== undefined && existing.kind === "income") {
      throw new HttpError(
        400,
        "invalid_request",
        "A regular deposit cannot be changed into a charge.",
        {
          kind: "Not allowed for income",
        },
      );
    }
    const series = await updateSeriesDecision(db, userId, params.id, {
      ...(body.action ? DECISIONS[body.action] : {}),
      ...(body.displayName === undefined ? {} : { displayName: body.displayName }),
      ...(body.kind === undefined ? {} : { kind: body.kind }),
    });
    if (!series) throw notFound("That regular charge");
    // A yes or a no changes what is spoken for, so the shortfall check runs again.
    await analyse(db, userId, server.today());
    return { series: seriesView(series) };
  },
});
