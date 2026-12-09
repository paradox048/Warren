import { digestResponseSchema, isCounted, needsReview } from "@warren/core";
import { getLastHomeVisit, listAlerts, listAllTransactions, listSeries } from "@warren/db";
import { defineRoute } from "@/server/api/handler";
import { todayIn } from "@/server/today";

/** "Since you last looked" (spec 14.8). Reading it changes nothing; see POST /digest/seen. */
export const GET = defineRoute({
  output: digestResponseSchema,
  handle: async ({ db, userId, server }) => {
    const [since, alerts, series] = await Promise.all([
      getLastHomeVisit(db, userId),
      listAlerts(db, userId),
      listSeries(db, userId),
    ]);

    let postedCount = 0;
    if (since !== null) {
      const sinceDay = todayIn(since);
      const today = server.today();
      const counted = new Set(
        series.filter((s) => isCounted(s) && s.kind !== "income").map((s) => s.id),
      );
      postedCount = (await listAllTransactions(db, userId)).filter(
        (t) =>
          t.seriesId !== null && counted.has(t.seriesId) && t.date >= sinceDay && t.date <= today,
      ).length;
    }

    return {
      since: since?.toISOString() ?? null,
      alerts:
        since === null ? alerts : alerts.filter((a) => Date.parse(a.createdAt) > since.getTime()),
      reviewCount: series.filter(needsReview).length,
      postedCount,
    };
  },
});
