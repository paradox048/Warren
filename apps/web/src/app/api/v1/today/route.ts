import { defineRoute } from "@/server/api/handler";
import { todayResponseSchema } from "@/lib/today";

/** Today's date in Toronto. Reads nothing, so it answers whenever the server does. */
export const GET = defineRoute({
  output: todayResponseSchema,
  handle: ({ server }) => Promise.resolve({ today: server.today() }),
});
