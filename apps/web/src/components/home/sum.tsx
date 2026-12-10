import { daysBetween, type CashFlowResponse } from "@warren/core";
import { list, money, onDay, plural, relativeDay, spareUntil } from "@/lib/format";
import { cx } from "../ui";

interface Term {
  readonly sign: "+" | "\u2212" | "=" | null;
  readonly amount: string;
  readonly note: string;
  readonly tone?: "accent" | "income" | "shortfall";
}

/** More account terms than this collapse into one total (spec 14.3). */
const MAX_ACCOUNT_TERMS = 3;

/** The terms of the sum under the headline: what you have, less what is spoken for, is spare. */
export function sumTerms({ projection, accounts }: CashFlowResponse): Term[] {
  const terms: Term[] = [];
  const stale = (asOf: string | null) =>
    asOf !== null && daysBetween(asOf, projection.today) > 1
      ? `, as of ${relativeDay(asOf, projection.today).replace(/^on /, "")}`
      : "";

  if (accounts.length > MAX_ACCOUNT_TERMS) {
    terms.push({
      sign: null,
      amount: money(projection.spendableNow),
      note: `across ${plural(accounts.length, "account")}`,
    });
  } else {
    // Money you have first, then what you owe.
    for (const account of [...accounts].sort((a, b) => b.balance - a.balance)) {
      const owed = account.balance < 0 || account.type === "credit";
      terms.push({
        sign: terms.length === 0 ? null : owed ? "\u2212" : "+",
        amount: money(Math.abs(account.balance)),
        note: `${owed ? "owed on" : "in"} ${account.name}${stale(account.balanceAsOf)}`,
      });
    }
  }

  const committed = projection.committed;
  const first = committed[0];
  terms.push({
    sign: "\u2212",
    amount: money(projection.committedTotal),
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
      sign: "\u2212",
      amount: money(projection.setAside),
      note: "set aside by you",
      tone: "income",
    });
  }
  terms.push({
    sign: "=",
    amount: money(projection.spare),
    note: spareUntil(projection.horizon, projection.horizonReason),
    tone: projection.spare < 0 ? "shortfall" : "accent",
  });
  return terms;
}

export function Sum({ data }: { data: CashFlowResponse }) {
  const terms = sumTerms(data);
  return (
    <div
      className="n flex flex-wrap items-start gap-x-[18px] gap-y-2.5"
      role="group"
      aria-label="How the spare figure is worked out"
    >
      {terms.map((term, index) => (
        <div key={index} className="flex items-start gap-[18px]">
          {term.sign ? (
            <span aria-hidden="true" className="text-xl text-muted">
              {term.sign}
            </span>
          ) : null}
          <div className="flex flex-col">
            <span
              data-testid={term.sign === "=" ? "spare" : undefined}
              className={cx(
                "text-xl",
                term.sign === "=" ? "font-semibold" : "font-medium",
                term.tone === "accent" && "text-accent",
                term.tone === "shortfall" && "text-shortfall",
              )}
            >
              <span className="sr-only">
                {term.sign === "\u2212"
                  ? "minus "
                  : term.sign === "+"
                    ? "plus "
                    : term.sign === "="
                      ? "equals "
                      : ""}
              </span>
              {term.amount}
            </span>
            <span
              className={cx("text-[13px]", term.tone === "income" ? "text-income" : "text-muted")}
            >
              {term.note}
            </span>
          </div>
        </div>
      ))}
    </div>
  );
}

/** "Based on 10 regular charges Warren is sure about. 3 more need a yes or no from you." */
export function basedOn(counted: number, awaiting: number): string {
  const sure =
    counted === 0
      ? "Warren has not found any regular charges it is sure about yet."
      : `Based on ${plural(counted, "regular charge")} Warren is sure about.`;
  if (awaiting === 0) return sure;
  return `${sure} ${awaiting} more ${awaiting === 1 ? "needs" : "need"} a yes or no from you.`;
}

export { onDay };
