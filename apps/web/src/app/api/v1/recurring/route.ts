import {
  convertOn,
  isCounted,
  money,
  monthlyAmount,
  recurringResponseSchema,
  yearlyAmount,
} from "@warren/core";
import { listRates, listSeries } from "@warren/db";
import { defineRoute } from "@/server/api/handler";
import { DISPLAY_CURRENCY, seriesView } from "@/server/api/views";

export const GET = defineRoute({
  output: recurringResponseSchema,
  handle: async ({ db, userId, server }) => {
    const [series, rates] = await Promise.all([listSeries(db, userId), listRates(db)]);
    const today = server.today();
    const inDisplay = (amount: number, currency: string) =>
      convertOn(money(amount, currency), DISPLAY_CURRENCY, today, rates).amount;

    // Totals cover what leaves for good: subscriptions and bills that are counted.
    const counted = series.filter((s) => isCounted(s) && s.direction === "outflow");
    return {
      currency: DISPLAY_CURRENCY,
      series: series.map(seriesView),
      totals: {
        monthly: counted.reduce((sum, s) => sum + inDisplay(monthlyAmount(s), s.currency), 0),
        yearly: counted.reduce((sum, s) => sum + inDisplay(yearlyAmount(s), s.currency), 0),
      },
    };
  },
});
