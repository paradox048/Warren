import { convertOn, money, recurringResponseSchema } from "@warren/core";
import { listRates, listSeries } from "@warren/db";
import { defineRoute } from "@/server/api/handler";
import { DISPLAY_CURRENCY, regularTotals, seriesView } from "@/server/api/views";

export const GET = defineRoute({
  output: recurringResponseSchema,
  handle: async ({ db, userId, server }) => {
    const [series, rates] = await Promise.all([listSeries(db, userId), listRates(db)]);
    const today = server.today();
    return {
      currency: DISPLAY_CURRENCY,
      series: series.map(seriesView),
      // What leaves for good: counted subscriptions and bills, never saving or income.
      totals: regularTotals(
        series,
        (amount, currency) =>
          convertOn(money(amount, currency), DISPLAY_CURRENCY, today, rates).amount,
      ),
    };
  },
});
