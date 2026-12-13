"use client";

import type { CashFlowResponse } from "@warren/core";
import { useEffect, useId, useRef, useState } from "react";
import { onDay, plural } from "@/lib/format";
import { sumTerms, type AccountLine, type Term } from "@/lib/sum";
import { cx } from "../ui";

const SPOKEN: Readonly<Record<string, string>> = {
  "−": "minus ",
  "+": "plus ",
  "=": "equals ",
};

function Amount({ term }: { term: Term }) {
  return (
    <span
      data-testid={term.sign === "=" ? "spare" : undefined}
      className={cx(
        "text-xl",
        term.sign === "=" ? "font-semibold" : "font-medium",
        term.tone === "accent" && "text-accent",
        term.tone === "shortfall" && "text-shortfall",
      )}
    >
      <span className="sr-only">{term.sign ? SPOKEN[term.sign] : ""}</span>
      {term.amount}
    </span>
  );
}

const noteClass = (term: Term) =>
  cx("text-[13px]", term.tone === "income" ? "text-income" : "text-muted");

/**
 * A total that stands for several accounts, and opens to show each one (spec 14.3). The
 * button is the term itself, so it takes no more room than a plain term, and the list
 * opens over the page instead of pushing the rest of it down.
 *
 * Opening it moves focus into the list, so the arrow, Page and Space keys scroll it and
 * every account can be read without a mouse. Escape closes it and puts focus back on the
 * button. Tab from the list moves on and closes it.
 */
function AccountsTotal({ term, accounts }: { term: Term; accounts: readonly AccountLine[] }) {
  const [open, setOpen] = useState(false);
  const listId = useId();
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (open) list.current?.focus();
  }, [open]);
  return (
    <div
      className="relative flex flex-col"
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !open) return;
        event.stopPropagation();
        setOpen(false);
        button.current?.focus();
      }}
      onBlur={(event) => {
        // Close when the keyboard or a click moves on to something outside the list.
        if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      }}
    >
      <button
        ref={button}
        type="button"
        aria-expanded={open}
        aria-controls={listId}
        onClick={() => setOpen((was) => !was)}
        className="m-0 flex min-h-11 flex-col items-start rounded-control border-0 bg-transparent p-0 text-left text-ink"
      >
        <Amount term={term} />
        <span className={cx(noteClass(term), "underline decoration-dotted underline-offset-[3px]")}>
          {term.note}
          <span className="sr-only">. Show each account</span>
          <span aria-hidden="true" className="inline-block pl-1.5">
            {open ? "▴" : "▾"}
          </span>
        </span>
      </button>
      <div
        ref={list}
        id={listId}
        hidden={!open}
        // A focusable scroller: in the Tab order while open, and focused on opening.
        role="group"
        tabIndex={0}
        aria-label="Each account in this total. Escape closes."
        className="n absolute top-full left-0 z-10 mt-2 max-h-[60vh] w-[min(360px,calc(100vw-48px))] overflow-y-auto rounded-card border border-edge bg-surface px-4 py-1.5 shadow-[0_12px_32px_rgb(27_29_58/0.16)] focus-visible:outline-[3px] focus-visible:outline-offset-2 focus-visible:outline-accent focus-visible:outline-solid"
      >
        <ul className="m-0 list-none p-0">
          {accounts.map((account) => (
            <li
              key={account.id}
              className="flex items-baseline justify-between gap-4 border-b border-line py-2.5 last:border-b-0"
            >
              <span className="flex min-w-0 flex-col">
                <span className="font-semibold break-words">{account.name}</span>
                <span className="text-[13px] text-muted">{account.asOf}</span>
              </span>
              <span className="text-right whitespace-nowrap">
                <span className="font-semibold">{account.amount}</span>
                {account.note ? <span className="text-muted"> {account.note}</span> : null}
              </span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

export function Sum({ data }: { data: CashFlowResponse }) {
  const terms = sumTerms(data);
  return (
    <div
      className="n flex flex-wrap items-start gap-x-[18px] gap-y-2.5"
      role="group"
      aria-label={
        data.projection.headline.state === "needs_history"
          ? "What you have"
          : "How the spare figure is worked out"
      }
    >
      {terms.map((term, index) => (
        <div key={index} className="flex items-start gap-[18px]">
          {term.sign ? (
            <span aria-hidden="true" className="text-xl text-muted">
              {term.sign}
            </span>
          ) : null}
          {term.accounts ? (
            <AccountsTotal term={term} accounts={term.accounts} />
          ) : (
            <div className="flex flex-col">
              <Amount term={term} />
              <span className={noteClass(term)}>{term.note}</span>
            </div>
          )}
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
