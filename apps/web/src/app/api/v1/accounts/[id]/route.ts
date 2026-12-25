import {
  accountResponseSchema,
  CAN_BE_SPENDING,
  ONLY_SPENDING_TYPES,
  updateAccountRequestSchema,
} from "@warren/core";
import { getAccount, listConnections, updateAccount } from "@warren/db";
import { defineRoute, HttpError, notFound } from "@/server/api/handler";
import { idParams } from "@/server/api/params";
import { analyse } from "@/server/sync/analyse";

export const PATCH = defineRoute({
  params: idParams,
  body: updateAccountRequestSchema,
  output: accountResponseSchema,
  handle: async ({ db, userId, params, body, server }) => {
    const existing = await getAccount(db, userId, params.id);
    if (!existing) throw notFound("That account");
    if (body.isSpending === true && !CAN_BE_SPENDING[existing.type]) {
      throw new HttpError(409, "conflict", ONLY_SPENDING_TYPES);
    }

    if (body.balance !== undefined && existing.connectionId !== null) {
      const connection = (await listConnections(db, userId)).find(
        (c) => c.id === existing.connectionId,
      );
      if (connection?.status === "healthy") {
        throw new HttpError(
          409,
          "conflict",
          "This account's balance comes from your institution and cannot be edited.",
        );
      }
    }

    const today = server.today();
    const account = await updateAccount(db, userId, params.id, {
      ...(body.name === undefined ? {} : { name: body.name }),
      ...(body.isSpending === undefined ? {} : { isSpending: body.isSpending }),
      ...(body.balance === undefined ? {} : { balance: body.balance, balanceAsOf: today }),
    });
    if (!account) throw notFound("That account");
    // Writes today's snapshot and rechecks the figures the change affects.
    await analyse(db, userId, today);
    return { account };
  },
});
