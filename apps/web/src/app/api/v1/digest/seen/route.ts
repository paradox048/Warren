import { okSchema } from "@warren/core";
import { recordHomeVisit } from "@warren/db";
import { defineRoute } from "@/server/api/handler";

/** Records that Home was opened, so the next digest starts from now. */
export const POST = defineRoute({
  output: okSchema,
  handle: async ({ db, userId, server }) => {
    await recordHomeVisit(db, userId, server.now());
    return { ok: true as const };
  },
});
