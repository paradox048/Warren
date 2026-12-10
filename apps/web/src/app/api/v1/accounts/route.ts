import {
  accountResponseSchema,
  accountsResponseSchema,
  createAccountRequestSchema,
} from "@warren/core";
import { createAccount, listAccounts, listRates, saveSnapshot } from "@warren/db";
import { defineRoute, HttpError } from "@/server/api/handler";
import { analyse } from "@/server/sync/analyse";

export const GET = defineRoute({
  output: accountsResponseSchema,
  handle: async ({ db, userId }) => ({ accounts: await listAccounts(db, userId) }),
});

/** Every total Warren shows is in this currency, so an account must be convertible to it. */
const HOME_CURRENCY = "CAD";

/**
 * Adds an account the user keeps by hand, or one to import statements into.
 *
 * An account in a currency Warren has no exchange rate for is refused: it could never be
 * added into Home or net worth, and every later total would fail on it.
 */
export const POST = defineRoute({
  body: createAccountRequestSchema,
  output: accountResponseSchema,
  status: 201,
  handle: async ({ db, userId, body, server }) => {
    const today = server.today();
    if (body.currency !== HOME_CURRENCY) {
      const convertible = (await listRates(db)).some(
        (r) =>
          (r.from === body.currency && r.to === HOME_CURRENCY) ||
          (r.from === HOME_CURRENCY && r.to === body.currency),
      );
      if (!convertible) {
        const message = `Warren cannot convert ${body.currency} to ${HOME_CURRENCY} yet, so it cannot keep an account in that currency.`;
        throw new HttpError(400, "invalid_request", message, { currency: message });
      }
    }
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
