/**
 * The sum under the headline on Home (spec 14.3), kept apart from the markup so it can
 * be tested: whatever the signs of the balances, the terms shown add up to spare.
 */
import { daysBetween, LIABILITY_TYPES, type CashFlowResponse } from "@warren/core";
import {
  balanceLabel,
  HOME_CURRENCY,
  list,
  money,
  plural,
  relativeDay,
  spareUntil,
} from "./format";

/** One account behind a collapsed total: what the total opens to show (spec 14.3). */
export interface AccountLine {
  readonly id: string;
  readonly name: string;
  /** The balance, written without a sign when a word says which way it goes. */
  readonly amount: string;
  /** "owed", "in credit", "overdrawn", or null when the figure needs no word. */
  readonly note: string | null;
  /** "as of today", "as of November 18", or that there is no date. */
  readonly asOf: string;
  /** What this account adds to the total, in cents. */
  readonly value: number;
}

export interface Term {
  /** Written in front of the amount. The first term has none unless it is taken away. */
  readonly sign: "+" | "−" | "=" | null;
  /** Always written without a sign of its own, except the result. */
  readonly amount: string;
  readonly note: string;
  /** What this term adds to the result, in cents. For "=", the result itself. */
  readonly value: number;
  readonly tone?: "accent" | "income" | "shortfall";
  /** Set on a total that stands for several accounts: each of them, adding up to `value`. */
  readonly accounts?: readonly AccountLine[];
}

/** More account terms than this collapse into one total (spec 14.3). */
export const MAX_ACCOUNT_TERMS = 3;
/** More expected deposits than this collapse into one total. */
export const MAX_INCOME_TERMS = 3;

/**
 * The terms of the sum under the headline: what you have, less what is spoken for, plus
 * any other income expected before the horizon, less what is set aside, is spare. While
 * Warren needs more history it is what you have and nothing more: it knows of no bills,
 * so "nothing is due" and a spare figure would say more than it knows.
 */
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
    terms.push({
      ...signed(
        projection.spendableNow,
        `across ${plural(accounts.length, "account")}${oldest ? `, oldest balance as of ${asOf(oldest)}` : ""}`,
      ),
      // Money you have first, then what you owe.
      accounts: [...accounts]
        .sort((a, b) => b.balance - a.balance)
        .map((account) => ({
          id: account.id,
          name: account.name,
          ...balanceLabel(
            account.balance,
            HOME_CURRENCY,
            LIABILITY_TYPES.includes(account.type) ? "liability" : "cash",
          ),
          asOf:
            account.balanceAsOf === null ? "no balance date" : `as of ${asOf(account.balanceAsOf)}`,
          value: account.balance,
        })),
    });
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
  if (projection.headline.state === "needs_history") return terms;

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
  // Deposits other than the main pay that are expected before the horizon. The server
  // lists only those still to come; one that is due and has not arrived is not counted.
  const expected = projection.expectedIncome;
  if (expected.length > MAX_INCOME_TERMS) {
    terms.push({
      sign: "+",
      amount: money(projection.expectedIncomeTotal),
      value: projection.expectedIncomeTotal,
      note: `expected from ${plural(expected.length, "deposit")}`,
    });
  } else {
    for (const deposit of expected) {
      terms.push({
        sign: "+",
        amount: money(deposit.amount),
        value: deposit.amount,
        note: `expected from ${deposit.label}, ${relativeDay(deposit.date, projection.today)}`,
      });
    }
  }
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
    note: spareUntil(projection.horizon, projection.horizonReason, projection.today),
    tone: projection.spare < 0 ? "shortfall" : "accent",
  });
  return terms;
}
