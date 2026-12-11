import { listSecurityEvents, SECURITY_EVENT_TYPES } from "@warren/db";
import { z } from "zod";
import { defineRoute } from "@/server/api/handler";

/** The newest 20 security events on the signed-in user's account. */
export const GET = defineRoute({
  output: z.object({
    events: z.array(
      z.object({
        id: z.string(),
        type: z.enum(SECURITY_EVENT_TYPES),
        at: z.date(),
        ip: z.string().nullable(),
        userAgent: z.string().nullable(),
      }),
    ),
  }),
  handle: async ({ db, userId }) => ({ events: await listSecurityEvents(db, userId, 20) }),
});
