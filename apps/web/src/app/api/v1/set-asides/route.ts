import {
  createSetAsideRequestSchema,
  setAsideResponseSchema,
  setAsidesResponseSchema,
} from "@warren/core";
import { createSetAside, listOpenSetAsides } from "@warren/db";
import { defineRoute } from "@/server/api/handler";
import { DISPLAY_CURRENCY } from "@/server/api/views";
import { analyse } from "@/server/sync/analyse";

export const GET = defineRoute({
  output: setAsidesResponseSchema,
  handle: async ({ db, userId }) => {
    const setAsides = await listOpenSetAsides(db, userId);
    return { setAsides, total: setAsides.reduce((sum, s) => sum + s.amount, 0) };
  },
});

/** Tells Warren to stop counting an amount as spare. No money is moved (spec 14.5). */
export const POST = defineRoute({
  body: createSetAsideRequestSchema,
  output: setAsideResponseSchema,
  status: 201,
  handle: async ({ db, userId, body, server }) => {
    const setAside = await createSetAside(db, userId, {
      amount: body.amount,
      currency: DISPLAY_CURRENCY,
    });
    await analyse(db, userId, server.today());
    return { setAside };
  },
});
