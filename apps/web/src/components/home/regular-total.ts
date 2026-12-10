import type { SeriesView } from "@warren/core";
import { sumByCurrency } from "@/lib/format";

type Row = Pick<
  SeriesView,
  "counted" | "kind" | "direction" | "currency" | "monthlyAmount" | "yearlyAmount"
>;

/** A counted subscription or bill: what the "regular charges take" figure is about. */
export const takesMoney = (s: Pick<SeriesView, "counted" | "kind">) =>
  s.counted && (s.kind === "subscription" || s.kind === "bill");

/**
 * What counted subscriptions and bills take in a month or a year, as one amount for each
 * currency. It always equals the sum of the rows listed as subscriptions and bills.
 *
 * The server's total is used when it covers exactly those rows, because only the server
 * can convert a foreign charge into the display currency. It adds up by where a charge
 * was found (`direction`), not by what the user calls it (`kind`), so the two can differ:
 * a loan payment found as a transfer, or a charge the user relabelled as saving. Then the
 * rows are added up here instead, one currency at a time.
 */
export function regularTotals(
  series: readonly Row[],
  serverTotals: { readonly monthly: number; readonly yearly: number },
  shownIn: string,
  period: "month" | "year",
): { currency: string; amount: number }[] {
  const rows = series.filter(takesMoney);
  const serverRows = series.filter((s) => s.counted && s.direction === "outflow");
  const sameRows =
    rows.length === serverRows.length && rows.every((s) => s.direction === "outflow");
  if (sameRows || rows.length === 0) {
    const amount = rows.length === 0 ? 0 : serverTotals[period === "year" ? "yearly" : "monthly"];
    return [{ currency: shownIn, amount }];
  }
  return sumByCurrency(
    rows.map((s) => ({
      currency: s.currency,
      amount: period === "year" ? s.yearlyAmount : s.monthlyAmount,
    })),
  );
}
