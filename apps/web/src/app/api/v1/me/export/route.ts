import { preferencesSchema } from "@warren/core";
import { exportUserData } from "@warren/db";
import { z } from "zod";
import { defineRoute } from "@/server/api/handler";

const rows = z.array(z.record(z.string(), z.unknown()));

/**
 * Everything the signed-in user has in Warren, as one JSON document: their preferences,
 * accounts, transactions, recurring series, holdings and set-asides, and when they first
 * reached each step of getting started. Money is in cents.
 */
export const GET = defineRoute({
  output: z.object({
    format: z.literal("warren-export-1"),
    exportedAt: z.date(),
    user: z.object({ name: z.string(), email: z.string(), createdAt: z.date() }).nullable(),
    preferences: preferencesSchema,
    accounts: rows,
    transactions: rows,
    recurringSeries: rows,
    holdings: rows,
    setAsides: rows,
    funnelSteps: z.array(z.object({ step: z.string(), reachedAt: z.date() })),
  }),
  handle: async ({ db, userId, server }) => ({
    format: "warren-export-1" as const,
    exportedAt: server.now(),
    ...(await exportUserData(db, userId)),
  }),
});
