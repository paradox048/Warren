"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { LIABILITY_TYPES, type Account, type AccountType, type Holding } from "@warren/core";
import { useState, type FormEvent } from "react";
import { ConnectionsCard } from "@/components/connections-card";
import { Button, Card, Failed, H2, Loading, PageTitle } from "@/components/ui";
import { api, errorMessage, keys } from "@/lib/api";
import { balanceLabel, moneyIn, onDay, plural } from "@/lib/format";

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

export default function AccountsPage() {
  const accounts = useQuery({ queryKey: keys.accounts, queryFn: api.accounts.list });
  const holdings = useQuery({ queryKey: keys.holdings, queryFn: api.holdings.list });
  const cashFlow = useQuery({ queryKey: keys.cashFlow, queryFn: api.cashFlow.get });

  if (accounts.isPending) return <Loading what="your accounts" />;
  if (accounts.isError)
    return <Failed message={errorMessage(accounts.error)} retry={() => void accounts.refetch()} />;

  const all = accounts.data.accounts;
  const today = cashFlow.data?.projection.today;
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
        <p className="m-0 max-w-[62ch] text-muted">
          Accounts marked as day to day are the ones Home counts. Warren reads statements you
          import; it never moves money and never sees your bank password.
        </p>
      </header>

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
                />
              ))}
            </ul>
          </Card>
        );
      })}

      <ConnectionsCard today={today} />
      <AddAccount />
    </>
  );
}

function AccountRow({
  account,
  holdings,
  today,
}: {
  account: Account;
  holdings: Holding[];
  today: string | undefined;
}) {
  const refresh = useRefreshAll();
  const canBeSpending =
    account.type === "chequing" || account.type === "savings" || account.type === "credit";
  const [importing, setImporting] = useState(false);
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
  const canImport =
    account.connectionId === null &&
    (account.type === "chequing" || account.type === "savings" || account.type === "credit");

  return (
    <li className="n border-b border-line py-3.5 last:border-b-0">
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
        <span className="flex min-w-0 flex-[1_1_220px] flex-col">
          <span className="font-semibold">{account.name}</span>
          <span className="text-[13px] text-muted">
            {TYPE_LABEL[account.type]}
            {registered ? `, ${registered}` : ""}
            {account.currency !== "CAD" ? `, ${account.currency}` : ""}
            {account.balanceAsOf && today
              ? `. Balance as of ${onDay(account.balanceAsOf, today).replace(/^on /, "")}`
              : ""}
          </span>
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
          <Button aria-expanded={importing} onClick={() => setImporting((open) => !open)}>
            {importing ? "Close" : "Import a statement"}
          </Button>
        ) : null}
      </div>
      {toggle.isError ? (
        <p role="alert" className="m-0 pt-2 font-semibold text-shortfall">
          {errorMessage(toggle.error)}
        </p>
      ) : null}
      {holdings.length > 0 ? (
        <ul
          className="m-0 mt-3 list-none rounded-control bg-ground px-4 py-1"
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
      {importing && today ? <ImportStatement account={account} today={today} /> : null}
    </li>
  );
}

function ImportStatement({ account, today }: { account: Account; today: string }) {
  const refresh = useRefreshAll();
  const [problem, setProblem] = useState("");
  const send = useMutation({
    mutationFn: ({ file, balance }: { file: File; balance: number | null }) =>
      api.accounts.importStatement(
        account.id,
        file,
        balance === null ? undefined : { amount: balance, asOf: today },
      ),
    onSuccess: refresh,
  });
  const owed = LIABILITY_TYPES.includes(account.type);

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
    setProblem("");
    // A debt is stored as a negative balance, whichever way it was typed.
    send.mutate({ file, balance: balance === null ? null : owed ? -Math.abs(balance) : balance });
  }

  return (
    <form onSubmit={submit} className="mt-3 flex flex-col gap-3 rounded-control bg-ground p-4">
      <div className="flex flex-wrap items-end gap-3">
        <label className="flex flex-[1_1_260px] flex-col gap-1.5 font-semibold">
          Statement file
          <input
            className="min-h-11 text-[13px] font-normal"
            type="file"
            name="file"
            accept=".csv,.ofx,.qfx"
          />
        </label>
        <label className="flex flex-[0_1_200px] flex-col gap-1.5 font-semibold">
          {owed ? "Owed today (optional)" : "Balance today (optional)"}
          <input className={field} name="balance" inputMode="decimal" placeholder="0.00" />
        </label>
        <Button type="submit" variant="primary" disabled={send.isPending}>
          {send.isPending ? "Importing…" : "Import"}
        </Button>
      </div>
      <p className="m-0 text-[13px] text-muted">
        A CSV, OFX or QFX file downloaded from your bank. Importing the same statement twice is
        safe: rows Warren already has are skipped.
      </p>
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
    <Card label="Add an account">
      <H2 className="mb-1.5">Add an account</H2>
      <p className="m-0 pb-4 text-muted">Add it by hand, then import a statement into it.</p>
      <form onSubmit={submit} className="flex flex-wrap items-end gap-3">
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
