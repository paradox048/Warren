import { okSchema } from "@warren/core";
import { releaseSetAside } from "@warren/db";
import { defineRoute, notFound } from "@/server/api/handler";
import { idParams } from "@/server/api/params";
import { analyse } from "@/server/sync/analyse";

/** Undo: the amount counts as spare again. */
export const DELETE = defineRoute({
  params: idParams,
  output: okSchema,
  handle: async ({ db, userId, params, server }) => {
    if (!(await releaseSetAside(db, userId, params.id))) throw notFound("That set-aside");
    await analyse(db, userId, server.today());
    return { ok: true as const };
  },
});
