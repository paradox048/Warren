import { netWorthBreakdown, netWorthResponseSchema, netWorthSeries } from "@warren/core";
import { listAccounts, listRates, listSnapshots } from "@warren/db";
import { defineRoute } from "@/server/api/handler";
import { DISPLAY_CURRENCY } from "@/server/api/views";

export const GET = defineRoute({
  output: netWorthResponseSchema,
  handle: async ({ db, userId, server }) => {
    const today = server.today();
    const [accounts, snapshots, rates] = await Promise.all([
      listAccounts(db, userId),
      listSnapshots(db, userId),
      listRates(db),
    ]);
    const breakdown = netWorthBreakdown(accounts, rates, today, DISPLAY_CURRENCY);
    return {
      currency: DISPLAY_CURRENCY,
      series: netWorthSeries(snapshots, rates, today, DISPLAY_CURRENCY),
      breakdown: {
        assets: breakdown.assets,
        liabilities: breakdown.liabilities,
        netWorth: breakdown.netWorth,
        byType: breakdown.byType,
      },
    };
  },
});
