import type { CashFlowResponse } from "@warren/core";
import { onDay, plural } from "@/lib/format";
import { sumTerms } from "@/lib/sum";
import { cx } from "../ui";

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
