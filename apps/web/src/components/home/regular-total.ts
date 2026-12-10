import type { SeriesView } from "@warren/core";

/** A counted subscription or bill: what the "regular charges take" figure is about. */
export const takesMoney = (s: Pick<SeriesView, "counted" | "kind">) =>
  s.counted && (s.kind === "subscription" || s.kind === "bill");

/**
 * What counted subscriptions and bills take in a month or a year. The server works this
 * out, by what each charge is, and converts foreign charges into the display currency,
 * so it is one amount and it is not added up again here.
 *
 * `series` is not read. It stays so that callers written before the server did this
 * keep working, and the result stays a list for the same reason.
 */
export function regularTotals(
  _series: readonly unknown[],
  serverTotals: { readonly monthly: number; readonly yearly: number },
  shownIn: string,
  period: "month" | "year",
): { currency: string; amount: number }[] {
  return [{ currency: shownIn, amount: serverTotals[period === "year" ? "yearly" : "monthly"] }];
}
