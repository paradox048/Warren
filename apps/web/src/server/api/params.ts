import { z } from "zod";

/** The `[id]` part of an address. */
export const idParams = z.object({ id: z.string().min(1).max(64) });
