import { preferencesSchema } from "@warren/core";
import { getEmailWarnings, setEmailWarnings } from "@warren/db";
import { defineRoute } from "@/server/api/handler";

/** How the signed-in user wants to be reached. Warning emails are on unless turned off. */
export const GET = defineRoute({
  output: preferencesSchema,
  handle: async ({ db, userId }) => ({ emailWarnings: await getEmailWarnings(db, userId) }),
});

export const PUT = defineRoute({
  body: preferencesSchema,
  output: preferencesSchema,
  handle: async ({ db, userId, body }) => ({
    emailWarnings: await setEmailWarnings(db, userId, body.emailWarnings),
  }),
});
