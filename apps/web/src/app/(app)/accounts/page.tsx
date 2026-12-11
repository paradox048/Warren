"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { LIABILITY_TYPES, type Account, type AccountType, type Holding } from "@warren/core";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { ConnectionsCard } from "@/components/connections-card";
import { Button, Card, cx, Failed, H2, Loading, PageTitle } from "@/components/ui";
import { api, errorMessage, keys } from "@/lib/api";
import {
  accountAnchor,
  balanceAge,
  freshness,
  notUpdating,
  type Freshness,
} from "@/lib/connection-health";
import { balanceLabel, moneyIn, onDay, plural } from "@/lib/format";
import { fetchToday, todayKey } from "@/lib/today";

const field = "min-h-11 rounded-control border border-edge bg-surface px-3 text-ink";

const TYPE_LABEL: Readonly<Record<AccountType, string>> = {
  chequing: "Chequing",
  savings: "Savings",
  credit: "Credit card",
  investment: "Investment",
  loan: "Loan",
  asset: "Something you own",
};
const REGISTERED: Readonly<Record<string, string>> = {
  tfsa: "TFSA",
  rrsp: "RRSP",
  fhsa: "FHSA",
  resp: "RESP",
  other: "Registered",
};
const GROUPS: readonly { title: string; types: readonly AccountType[] }[] = [
  { title: "Day to day", types: ["chequing", "credit"] },
  { title: "Savings and investments", types: ["savings", "investment"] },
  { title: "Everything else", types: ["asset", "loan"] },
];

/** Dollars as typed, to cents. Null when it is not an amount. */
function cents(text: string): number | null {
  const value = Number(text.replace(/[$,\s]/g, ""));
  return text.trim() !== "" && Number.isFinite(value) ? Math.round(value * 100) : null;
}

function useRefreshAll() {
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries();
}

const importFileId = (accountId: string) => `import-file-${accountId}`;

export default function AccountsPage() {
  const accounts = useQuery({ queryKey: keys.accounts, queryFn: api.accounts.list });
  const holdings = useQuery({ queryKey: keys.holdings, queryFn: api.holdings.list });
  // Today's date comes from its own small request, not from the cash-flow projection:
  // that one fails when an exchange rate is missing, and importing a statement, the way
  // out of most trouble on this page, must not fail with it.
  const day = useQuery({ queryKey: todayKey, queryFn: fetchToday });
  const connections = useQuery({ queryKey: keys.connections, queryFn: api.connections.list });

  // Which accounts have their statement import open, and the one the user was just sent to.
  const [importing, setImporting] = useState<ReadonlySet<string>>(new Set());
  const [sentTo, setSentTo] = useState<{ accountId: string; times: number } | null>(null);
  const toggleImport = (accountId: string) =>
    setImporting((open) => {
      const next = new Set(open);
      if (!next.delete(accountId)) next.add(accountId);
      return next;
    });
  const openImport = (accountId: string) => {
    setImporting((open) => new Set(open).add(accountId));
    setSentTo((last) => ({ accountId, times: (last?.times ?? 0) + 1 }));
  };
  useEffect(() => {
    if (!sentTo) return;
    const row = document.getElementById(accountAnchor(sentTo.accountId));
    row?.scrollIntoView({ block: "center" });
    (document.getElementById(importFileId(sentTo.accountId)) ?? row)?.focus({
      preventScroll: true,
    });
  }, [sentTo]);

  // A link from Home or the navigation names a connection or an account. The page's
  // data arrives after the browser has looked for it, so go there once it is on screen.
  const ready = accounts.isSuccess && !connections.isPending && !day.isPending;
  const arrived = useRef(false);
  useEffect(() => {
    if (!ready || arrived.current) return;
    arrived.current = true;
    const id = decodeURIComponent(window.location.hash.slice(1));
    if (!id) return;
    const target = document.getElementById(id);
    target?.scrollIntoView();
    target?.focus({ preventScroll: true });
  }, [ready]);

  if (accounts.isPending) return <Loading what="your accounts" />;
  if (accounts.isError)
    return <Failed message={errorMessage(accounts.error)} retry={() => void accounts.refetch()} />;

  const all = accounts.data.accounts;
  const today = day.data?.today;
  const known = connections.data?.connections;
  const available = connections.data?.available ?? [];
  const canConnect = available.includes("plaid") || available.includes("snaptrade");
  // Until the connections are known, nothing is called out of date. A connection this
  // server has no keys for counts as not updating. Without today's date the age of a
  // balance cannot be judged, but whether anything is updating it still can.
  const stateOf = (account: Account): Freshness =>
    !known
      ? "current"
      : today
        ? freshness(account, known, today, connections.data?.available)
        : notUpdating(account, known, connections.data?.available)
          ? "paused"
          : "current";
  const held = new Map<string, Holding[]>();
  for (const holding of holdings.data?.holdings ?? []) {
    held.set(holding.accountId, [...(held.get(holding.accountId) ?? []), holding]);
  }

  return (
    <>
      <header className="flex flex-col gap-3 pt-2 pb-1">
        <PageTitle>
          {all.length === 0 ? "No accounts yet." : `You have ${plural(all.length, "account")}.`}
        </PageTitle>
        {all.length === 0 ? (
          <p className="m-0 max-w-[62ch] text-muted">
            Warren works from your accounts. Start with the one your pay lands in, or the card you
            use most; you can add the rest later. Warren never moves money and never sees your bank
            password.
          </p>
        ) : (
          <p className="m-0 max-w-[62ch] text-muted">
            Accounts marked as day to day are the ones Home counts. Warren reads statements you
            import; it never moves money and never sees your bank password.
          </p>
        )}
      </header>

      {all.length === 0 && !connections.isPending ? <WaysToStart canConnect={canConnect} /> : null}

      {GROUPS.map((group) => {
        const rows = all.filter((a) => group.types.includes(a.type));
        if (rows.length === 0) return null;
        return (
          <Card key={group.title} label={group.title} className="pb-2.5">
            <H2 className="mb-1.5">{group.title}</H2>
            <ul className="m-0 list-none p-0">
              {rows.map((account) => (
                <AccountRow
                  key={account.id}
                  account={account}
                  holdings={held.get(account.id) ?? []}
                  today={today}
                  state={stateOf(account)}
                  importing={importing.has(account.id)}
                  onToggleImport={() => toggleImport(account.id)}
                />
              ))}
            </ul>
          </Card>
        );
      })}

      <ConnectionsCard today={today} accounts={all} onImport={openImport} />
      <AddAccount />
    </>
  );
}

/** The first-run choices. Each one leads to a control that is on this page. */
function WaysToStart({ canConnect }: { canConnect: boolean }) {
  const way = "inline-flex min-h-11 items-center font-semibold";
  return (
    <Card label="Ways to start">
      <H2 className="mb-1.5">Ways to start</H2>
      <ol className="m-0 flex list-none flex-col p-0">
        {canConnect ? (
          <li className="border-b border-line py-2">
            <a href="#connections" className={way}>
              Connect a bank or brokerage
            </a>
            <p className="m-0 max-w-[62ch] text-muted">
              Warren fetches your balances and transactions for you. You sign in on your
              bank&rsquo;s side, not here.
            </p>
          </li>
        ) : null}
        <li className="border-b border-line py-2">
          <a href="#add-account" className={way}>
            Add an account by hand
          </a>
          <p className="m-0 max-w-[62ch] text-muted">
            Give it a name and today&rsquo;s balance. That is enough for Home to work.
          </p>
        </li>
        <li className="py-2">
          <a href="#add-account" className={way}>
            Import a statement
          </a>
          <p className="m-0 max-w-[62ch] text-muted">
            Add the account first, then import a CSV, OFX or QFX file downloaded from your bank.
            Warren finds what repeats on its own.
          </p>
        </li>
      </ol>
    </Card>
  );
}

function AccountRow({
  account,
  holdings,
  today,
  state,
  importing,
  onToggleImport,
}: {
  account: Account;
  holdings: Holding[];
  today: string | undefined;
  /** Whether a connection is keeping this account's balance up to date. */
  state: Freshness;
  importing: boolean;
  onToggleImport: () => void;
}) {
  const refresh = useRefreshAll();
  const canBeSpending =
    account.type === "chequing" || account.type === "savings" || account.type === "credit";
  const toggle = useMutation({
    mutationFn: (isSpending: boolean) => api.accounts.update(account.id, { isSpending }),
    onSuccess: refresh,
  });
  const shown = balanceLabel(
    account.balance,
    account.currency,
    LIABILITY_TYPES.includes(account.type)
      ? "liability"
      : account.type === "chequing" || account.type === "savings"
        ? "cash"
        : "other",
  );
  const registered = REGISTERED[account.registeredType];
  // The newest date any of the holdings was read on.
  const heldAsOf = holdings.reduce((latest, h) => (h.asOf > latest ? h.asOf : latest), "");
  // An account whose connection has stopped can always be kept up by statement (spec 13.4).
  const canImport =
    state !== "current" ||
    (account.connectionId === null &&
      (account.type === "chequing" || account.type === "savings" || account.type === "credit"));

  return (
    <li
      id={accountAnchor(account.id)}
      tabIndex={-1}
      className="n scroll-mt-4 border-b border-line py-3.5 last:border-b-0"
    >
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
        <span className="flex min-w-0 flex-[1_1_220px] flex-col">
          <span className="font-semibold">{account.name}</span>
          <span className="text-[13px] text-muted">
            {TYPE_LABEL[account.type]}
            {registered ? `, ${registered}` : ""}
            {account.currency !== "CAD" ? `, ${account.currency}` : ""}
            {state === "current" && account.balanceAsOf && today
              ? `. Balance as of ${onDay(account.balanceAsOf, today).replace(/^on /, "")}`
              : ""}
          </span>
          {state !== "current" ? (
            <span
              className={cx(
                "text-[13px]",
                state === "stale" ? "font-semibold text-attention" : "text-muted",
              )}
            >
              {today ? `${balanceAge(account.balanceAsOf, today)}. ` : ""}Not updating.
            </span>
          ) : null}
        </span>
        <span className="flex flex-col items-end">
          <span className="font-semibold">{shown.amount}</span>
          {shown.note ? <span className="text-[13px] text-muted">{shown.note}</span> : null}
        </span>
        {/* Only money you can spend from, or a card you spend on, can be day to day. */}
        {canBeSpending ? (
          <label className="flex min-h-11 items-center gap-2 text-[13px]">
            <input
              type="checkbox"
              className="h-5 w-5 accent-accent"
              checked={account.isSpending}
              disabled={toggle.isPending}
              onChange={(event) => toggle.mutate(event.target.checked)}
            />
            Day to day
          </label>
        ) : null}
        {canImport ? (
          <Button aria-expanded={importing} onClick={onToggleImport}>
            {importing ? "Close" : "Import a statement"}
          </Button>
        ) : null}
      </div>
      {toggle.isError ? (
        <p role="alert" className="m-0 pt-2 font-semibold text-shortfall">
          {errorMessage(toggle.error)}
        </p>
      ) : null}
      {/* Holdings only change when a connection fetches them, so their date is shown
          whenever nothing is fetching. */}
      {holdings.length > 0 && state !== "current" ? (
        <p className="m-0 mt-3 max-w-[62ch] text-[13px] text-muted">
          Holdings last updated {today ? onDay(heldAsOf, today) : `on ${heldAsOf}`}. Importing a
          statement does not update them.
        </p>
      ) : null}
      {holdings.length > 0 ? (
        <ul
          className={cx(
            "m-0 list-none rounded-control bg-ground px-4 py-1",
            state === "current" ? "mt-3" : "mt-1.5",
          )}
          aria-label={`Holdings in ${account.name}`}
        >
          {[...holdings]
            .sort((a, b) => b.value - a.value)
            .map((holding) => (
              <li
                key={holding.id}
                className="grid grid-cols-[minmax(0,1fr)_auto] gap-3 border-b border-line py-2.5 last:border-b-0"
              >
                <span className="flex min-w-0 flex-col">
                  <span className="font-semibold">{holding.symbol}</span>
                  <span className="truncate text-[13px] text-muted">
                    {holding.name} ·{" "}
                    {holding.quantity.toLocaleString("en-CA", { maximumFractionDigits: 4 })} held
                  </span>
                </span>
                <span className="font-semibold">{moneyIn(holding.value, holding.currency)}</span>
              </li>
            ))}
        </ul>
      ) : null}
      {importing ? <ImportStatement account={account} today={today} /> : null}
    </li>
  );
}

/**
 * The import form. It is shown whether or not today's date is known: the file alone can
 * always be sent. Only a typed balance needs the date, because it is recorded as today's.
 */
function ImportStatement({ account, today }: { account: Account; today: string | undefined }) {
  const refresh = useRefreshAll();
  const [problem, setProblem] = useState("");
  const send = useMutation({
    mutationFn: ({
      file,
      balance,
    }: {
      file: File;
      balance: { amount: number; asOf: string } | null;
    }) => api.accounts.importStatement(account.id, file, balance ?? undefined),
    onSuccess: refresh,
  });
  const owed = LIABILITY_TYPES.includes(account.type);
  const invested = account.type === "investment";

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const file = form.get("file");
    const typed = String(form.get("balance") ?? "");
    const balance = cents(typed);
    if (!(file instanceof File) || file.size === 0)
      return setProblem("Choose a statement file first.");
    if (typed.trim() !== "" && balance === null)
      return setProblem("That balance is not an amount.");
    if (balance !== null && today === undefined)
      return setProblem(
        "Warren could not get today's date, so it cannot take a balance just now. Clear the balance to import the file alone, or try again in a moment.",
      );
    setProblem("");
    send.mutate({
      file,
      balance:
        balance === null || today === undefined
          ? null
          : // A debt is stored as a negative balance, whichever way it was typed.
            { amount: owed ? -Math.abs(balance) : balance, asOf: today },
    });
  }

  return (
    <form
      method="post"
      onSubmit={submit}
      className="mt-3 flex flex-col gap-3 rounded-control bg-ground p-4"
    >
      <div className="flex flex-wrap items-end gap-3">
        <label className="flex flex-[1_1_260px] flex-col gap-1.5 font-semibold">
          Statement file
          <input
            id={importFileId(account.id)}
            className="min-h-11 text-[13px] font-normal"
            type="file"
            name="file"
            accept=".csv,.ofx,.qfx"
          />
        </label>
        <label className="flex flex-[0_1_200px] flex-col gap-1.5 font-semibold">
          {owed
            ? "Owed today (optional)"
            : invested
              ? "Account value today (optional)"
              : "Balance today (optional)"}
          <input className={field} name="balance" inputMode="decimal" placeholder="0.00" />
        </label>
        <Button type="submit" variant="primary" disabled={send.isPending}>
          {send.isPending ? "Importing…" : "Import"}
        </Button>
      </div>
      <p className="m-0 max-w-[62ch] text-[13px] text-muted">
        A CSV, OFX or QFX file downloaded from your bank. Importing the same statement twice is
        safe: rows Warren already has are skipped. Leave no days out between one statement and the
        next: Warren only counts a pay period when it holds every day of it.
      </p>
      {invested ? (
        <p className="m-0 max-w-[62ch] text-[13px] text-muted">
          For an investment account a statement adds cash transactions only. It does not update
          holdings. Type the account&rsquo;s value above to keep that figure current.
        </p>
      ) : null}
      <p
        aria-live="polite"
        className={`m-0 ${problem || send.isError ? "font-semibold text-shortfall" : "font-semibold"}`}
      >
        {problem
          ? problem
          : send.isError
            ? errorMessage(send.error)
            : send.data
              ? `Added ${plural(send.data.added, "transaction")}. ${
                  send.data.skipped > 0
                    ? `Skipped ${send.data.skipped} Warren already had.`
                    : "None were duplicates."
                }`
              : ""}
      </p>
    </form>
  );
}

function AddAccount() {
  const refresh = useRefreshAll();
  const [type, setType] = useState<AccountType>("chequing");
  const [problem, setProblem] = useState("");
  const add = useMutation({ mutationFn: api.accounts.create, onSuccess: refresh });
  const owed = LIABILITY_TYPES.includes(type);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const target = event.currentTarget;
    const form = new FormData(target);
    const name = String(form.get("name") ?? "").trim();
    const balance = cents(String(form.get("balance") ?? ""));
    if (!name) return setProblem("Give the account a name.");
    if (balance === null) return setProblem("Enter the balance as an amount, like 1250.00.");
    setProblem("");
    add.mutate(
      { name, type, currency: "CAD", balance: owed ? -Math.abs(balance) : balance },
      { onSuccess: () => target.reset() },
    );
  }

  return (
    <Card id="add-account" label="Add an account" className="scroll-mt-4">
      <H2 className="mb-1.5">Add an account</H2>
      <p className="m-0 pb-4 text-muted">Add it by hand, then import a statement into it.</p>
      <form method="post" onSubmit={submit} className="flex flex-wrap items-end gap-3">
        <label className="flex flex-[2_1_220px] flex-col gap-1.5 font-semibold">
          Name
          <input className={field} name="name" maxLength={80} placeholder="Everyday Chequing" />
        </label>
        <label className="flex flex-[1_1_170px] flex-col gap-1.5 font-semibold">
          Type
          <select
            className={field}
            value={type}
            onChange={(event) => setType(event.target.value as AccountType)}
          >
            {(Object.keys(TYPE_LABEL) as AccountType[]).map((option) => (
              <option key={option} value={option}>
                {TYPE_LABEL[option]}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-[1_1_150px] flex-col gap-1.5 font-semibold">
          {owed ? "Amount owed" : "Balance"}
          <input className={field} name="balance" inputMode="decimal" placeholder="0.00" />
        </label>
        <Button type="submit" variant="primary" disabled={add.isPending}>
          {add.isPending ? "Adding…" : "Add account"}
        </Button>
      </form>
      <p
        aria-live="polite"
        className={`m-0 pt-3 ${problem || add.isError ? "font-semibold text-shortfall" : "text-muted"}`}
      >
        {problem ? problem : add.isError ? errorMessage(add.error) : add.isSuccess ? "Added." : ""}
      </p>
    </Card>
  );
}
