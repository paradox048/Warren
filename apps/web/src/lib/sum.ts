/**
 * The sum under the headline on Home (spec 14.3), kept apart from the markup so it can
 * be tested: whatever the signs of the balances, the terms shown add up to spare.
 */
import { daysBetween, LIABILITY_TYPES, type CashFlowResponse } from "@warren/core";
import { list, money, plural, relativeDay, spareUntil } from "./format";

export interface Term {
  /** Written in front of the amount. The first term has none unless it is taken away. */
  readonly sign: "+" | "−" | "=" | null;
  /** Always written without a sign of its own, except the result. */
  readonly amount: string;
  readonly note: string;
  /** What this term adds to the result, in cents. For "=", the result itself. */
  readonly value: number;
  readonly tone?: "accent" | "income" | "shortfall";
}

/** More account terms than this collapse into one total (spec 14.3). */
export const MAX_ACCOUNT_TERMS = 3;

/** The terms of the sum under the headline: what you have, less what is spoken for, is spare. */
export function sumTerms({ projection, accounts }: CashFlowResponse): Term[] {
  const terms: Term[] = [];
  const isStale = (asOf: string | null): asOf is string =>
    asOf !== null && daysBetween(asOf, projection.today) > 1;
  const asOf = (date: string) => relativeDay(date, projection.today).replace(/^on /, "");
  /** A term whose sign and wording follow the sign of the value. */
  const signed = (value: number, note: string): Term => ({
    sign: value < 0 ? "−" : terms.length === 0 ? null : "+",
    amount: money(Math.abs(value)),
    note,
    value,
  });

  if (accounts.length > MAX_ACCOUNT_TERMS) {
    const oldest = accounts
      .map((a) => a.balanceAsOf)
      .filter(isStale)
      .sort()[0];
    terms.push(
      signed(
        projection.spendableNow,
        `across ${plural(accounts.length, "account")}${oldest ? `, oldest balance as of ${asOf(oldest)}` : ""}`,
      ),
    );
  } else {
    // Money you have first, then what you owe.
    for (const account of [...accounts].sort((a, b) => b.balance - a.balance)) {
      const liability = LIABILITY_TYPES.includes(account.type);
      const how =
        account.balance < 0
          ? liability
            ? "owed on"
            : "overdrawn in"
          : liability
            ? account.balance > 0
              ? "in credit on"
              : "owed on"
            : "in";
      terms.push(
        signed(
          account.balance,
          `${how} ${account.name}${isStale(account.balanceAsOf) ? `, as of ${asOf(account.balanceAsOf)}` : ""}`,
        ),
      );
    }
  }

  const committed = projection.committed;
  const first = committed[0];
  terms.push({
    sign: "−",
    amount: money(projection.committedTotal),
    value: -projection.committedTotal,
    note:
      committed.length === 0
        ? "spoken for: nothing is due"
        : committed.length === 1 && first
          ? `spoken for: ${first.label}, ${first.overdue ? "expected by now" : relativeDay(first.date, projection.today)}`
          : committed.length <= 3
            ? `spoken for: ${list(committed.map((c) => c.label))}`
            : `spoken for: ${plural(committed.length, "charge")}`,
  });
  if (projection.setAside > 0) {
    terms.push({
      sign: "−",
      amount: money(projection.setAside),
      value: -projection.setAside,
      note: "set aside by you",
      tone: "income",
    });
  }
  terms.push({
    sign: "=",
    amount: money(projection.spare),
    value: projection.spare,
    note: spareUntil(projection.horizon, projection.horizonReason),
    tone: projection.spare < 0 ? "shortfall" : "accent",
  });
  return terms;
}
