/**
 * Today's date as the server sees it (the calendar day in Toronto). Screens that only
 * need the date ask for this rather than for the cash-flow projection, which can fail
 * for reasons that have nothing to do with the date: a missing exchange rate, say.
 *
 * Shared by the route and the browser, so the two cannot disagree about the shape.
 */
import { isoDateSchema } from "@warren/core";
import { z } from "zod";

export const todayResponseSchema = z.object({ today: isoDateSchema });
export type TodayResponse = z.infer<typeof todayResponseSchema>;

export const todayKey = ["today"] as const;

export async function fetchToday(): Promise<TodayResponse> {
  const response = await fetch("/api/v1/today", {
    credentials: "include",
    headers: { accept: "application/json" },
  });
  if (!response.ok) throw new Error(`Today's date could not be fetched (${response.status})`);
  return todayResponseSchema.parse(await response.json());
}
