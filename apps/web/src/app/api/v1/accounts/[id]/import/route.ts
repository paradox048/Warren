import { importResponseSchema, isoDateSchema, minorUnitsSchema } from "@warren/core";
import { MAX_STATEMENT_BYTES, parseStatement, StatementError } from "@warren/providers";
import { z } from "zod";
import { defineRoute, HttpError } from "@/server/api/handler";
import { idParams } from "@/server/api/params";
import { ImportError, importStatement } from "@/server/sync/import-statement";

const fields = z
  .object({
    balance: z.coerce.number().pipe(minorUnitsSchema).optional(),
    balanceAsOf: isoDateSchema.optional(),
  })
  .refine((f) => (f.balance === undefined) === (f.balanceAsOf === undefined), {
    message: "Give a balance and its date together",
    path: ["balanceAsOf"],
  });

/** Uploads a statement. The file is parsed in memory and never stored (spec 13.4). */
export const POST = defineRoute({
  params: idParams,
  output: importResponseSchema,
  form: async (form) => {
    const file = form.get("file");
    if (!(file instanceof Blob))
      throw new HttpError(400, "invalid_request", "Choose a statement file to import.");
    if (file.size > MAX_STATEMENT_BYTES)
      throw new HttpError(400, "unreadable_file", "The file is larger than 5 MB.");
    const parsed = fields.safeParse({
      balance: form.get("balance") ?? undefined,
      balanceAsOf: form.get("balanceAsOf") ?? undefined,
    });
    if (!parsed.success) {
      throw new HttpError(400, "invalid_request", "The balance is not valid.", {
        [parsed.error.issues[0]?.path.join(".") || "balance"]:
          parsed.error.issues[0]?.message ?? "Not valid",
      });
    }
    return { bytes: new Uint8Array(await file.arrayBuffer()), ...parsed.data };
  },
  handle: async ({ db, userId, params, body, server }) => {
    try {
      const statement = parseStatement(body.bytes);
      return await importStatement(db, userId, params.id, statement, {
        today: server.today(),
        ...(body.balance !== undefined && body.balanceAsOf !== undefined
          ? { balance: body.balance, balanceAsOf: body.balanceAsOf }
          : {}),
      });
    } catch (error) {
      // Nothing was written. The message says which line failed and why.
      if (error instanceof StatementError)
        throw new HttpError(400, "unreadable_file", error.message);
      if (error instanceof ImportError) {
        throw error.code === "account_not_found"
          ? new HttpError(404, "not_found", error.message)
          : new HttpError(400, "unreadable_file", error.message);
      }
      throw error;
    }
  },
});
