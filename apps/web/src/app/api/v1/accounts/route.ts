import {
  accountResponseSchema,
  accountsResponseSchema,
  createAccountRequestSchema,
} from "@warren/core";
import { createAccount, listAccounts, saveSnapshot } from "@warren/db";
import { defineRoute } from "@/server/api/handler";
import { analyse } from "@/server/sync/analyse";

export const GET = defineRoute({
  output: accountsResponseSchema,
  handle: async ({ db, userId }) => ({ accounts: await listAccounts(db, userId) }),
});

/** Adds an account the user keeps by hand, or one to import statements into. */
export const POST = defineRoute({
  body: createAccountRequestSchema,
  output: accountResponseSchema,
  status: 201,
  handle: async ({ db, userId, body, server }) => {
    const today = server.today();
    const account = await createAccount(db, userId, {
      name: body.name,
      type: body.type,
      currency: body.currency,
      balance: body.balance,
      balanceAsOf: today,
      ...(body.registeredType ? { registeredType: body.registeredType } : {}),
      ...(body.isSpending === undefined ? {} : { isSpending: body.isSpending }),
    });
    await saveSnapshot(db, userId, {
      accountId: account.id,
      date: today,
      balance: account.balance,
      currency: account.currency,
    });
    await analyse(db, userId, today);
    return { account };
  },
});
