import { importResponseSchema, isoDateSchema, minorUnitsSchema } from "@warren/core";
import { MAX_STATEMENT_BYTES, parseStatement, StatementError } from "@warren/providers";
import { z } from "zod";
import { MULTIPART_OVERHEAD_BYTES } from "@/server/api/body";
import { defineRoute, HttpError } from "@/server/api/handler";
import { idParams } from "@/server/api/params";
import { connectableSources } from "@/server/providers";
import { ImportError, importStatement } from "@/server/sync/import-statement";

/** A form field left empty means "not given". It is never read as a value such as zero. */
const blankIsAbsent = (value: unknown) =>
  typeof value === "string" && value.trim() === "" ? undefined : value;

const fields = z
  .object({
    /** Whole cents, written as digits. Number("") is 0, so the text is checked, not coerced. */
    balance: z.preprocess(
      blankIsAbsent,
      z
        .string()
        .trim()
        .regex(/^-?\d+$/, "Give the balance in cents, as a whole number")
        .transform(Number)
        .pipe(minorUnitsSchema)
        .optional(),
    ),
    balanceAsOf: z.preprocess(blankIsAbsent, isoDateSchema.optional()),
  })
  .refine((f) => f.balance === undefined || f.balanceAsOf !== undefined, {
    message: "Give a balance and its date together",
    path: ["balanceAsOf"],
  });

const tooLarge = () => new HttpError(413, "unreadable_file", "The file is larger than 5 MB.");

/** Uploads a statement. The file is parsed in memory and never stored (spec 13.4). */
export const POST = defineRoute({
  params: idParams,
  output: importResponseSchema,
  // Refused from Content-Length, or as it streams in, before the upload is held in memory.
  maxBodyBytes: MAX_STATEMENT_BYTES + MULTIPART_OVERHEAD_BYTES,
  tooLarge,
  form: async (form) => {
    const file = form.get("file");
    if (!(file instanceof Blob))
      throw new HttpError(400, "invalid_request", "Choose a statement file to import.");
    if (file.size > MAX_STATEMENT_BYTES) throw tooLarge();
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
    // A date sent with an empty balance says nothing on its own and is dropped.
    const { balance, balanceAsOf } = parsed.data;
    return {
      bytes: new Uint8Array(await file.arrayBuffer()),
      ...(balance !== undefined && balanceAsOf !== undefined ? { balance, balanceAsOf } : {}),
    };
  },
  handle: async ({ db, userId, params, body, server }) => {
    if (body.balanceAsOf !== undefined && body.balanceAsOf > server.today()) {
      const message = "The balance date cannot be after today.";
      throw new HttpError(400, "invalid_request", message, { balanceAsOf: message });
    }
    try {
      const statement = parseStatement(body.bytes);
      return await importStatement(db, userId, params.id, statement, {
        today: server.today(),
        // A connection this server has no keys for fetches nothing, so the import may
        // set the balance even though the connection still reads as healthy.
        available: connectableSources(),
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
