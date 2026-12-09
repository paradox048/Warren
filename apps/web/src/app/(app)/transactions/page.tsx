"use client";

import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Button, Card, cx, Failed, Loading, PageTitle } from "@/components/ui";
import { api, errorMessage, keys } from "@/lib/api";
import { fullDate, money } from "@/lib/format";

const field = "min-h-11 rounded-control border border-edge bg-surface px-3 text-ink";

export default function TransactionsPage() {
  const [text, setText] = useState("");
  const [search, setSearch] = useState("");
  const [accountId, setAccountId] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setSearch(text.trim()), 300);
    return () => clearTimeout(timer);
  }, [text]);

  const accounts = useQuery({ queryKey: keys.accounts, queryFn: api.accounts.list });
  const filter = { ...(search ? { q: search } : {}), ...(accountId ? { accountId } : {}) };
  const pages = useInfiniteQuery({
    queryKey: keys.transactions(filter),
    queryFn: ({ pageParam }) =>
      api.transactions.list({ ...filter, limit: 50, ...(pageParam ? { cursor: pageParam } : {}) }),
    initialPageParam: "",
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });

  const nameOf = new Map((accounts.data?.accounts ?? []).map((a) => [a.id, a.name]));
  const items = pages.data?.pages.flatMap((p) => p.items) ?? [];
  // Rows are grouped under the day they happened.
  const days: { date: string; rows: typeof items }[] = [];
  for (const item of items) {
    const last = days.at(-1);
    if (last && last.date === item.date) last.rows.push(item);
    else days.push({ date: item.date, rows: [item] });
  }

  return (
    <>
      <header className="flex flex-col gap-[18px] pt-2 pb-1">
        <PageTitle>Transactions</PageTitle>
        <div className="flex flex-wrap gap-3">
          <label className="flex flex-[1_1_260px] flex-col gap-1.5 font-semibold">
            Search
            <input
              className={field}
              type="search"
              value={text}
              placeholder="A merchant or a word"
              onChange={(event) => setText(event.target.value)}
            />
          </label>
          <label className="flex flex-[0_1_260px] flex-col gap-1.5 font-semibold">
            Account
            <select
              className={field}
              value={accountId}
              onChange={(event) => setAccountId(event.target.value)}
            >
              <option value="">All accounts</option>
              {(accounts.data?.accounts ?? []).map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
          </label>
        </div>
      </header>

      {pages.isPending ? (
        <Loading what="transactions" />
      ) : pages.isError ? (
        <Failed message={errorMessage(pages.error)} retry={() => void pages.refetch()} />
      ) : items.length === 0 ? (
        <Card label="Transactions">
          <p className="m-0 text-muted">
            {search || accountId
              ? "Nothing matches that."
              : "No transactions yet. Import a statement from the Accounts page."}
          </p>
        </Card>
      ) : (
        <Card label="Transactions" className="pt-2 pb-2.5">
          {days.map((day) => (
            <section key={day.date} aria-label={fullDate(day.date)}>
              <h2 className="m-0 pt-4 pb-1 text-[13px] font-semibold text-muted">
                {fullDate(day.date)}
              </h2>
              <ul className="m-0 list-none p-0">
                {day.rows.map((t) => (
                  <li
                    key={t.id}
                    className="n grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 border-b border-line py-[11px]"
                  >
                    <span className="flex min-w-0 flex-col">
                      <span className="truncate font-semibold">{t.description}</span>
                      <span className="text-[13px] text-muted">
                        {nameOf.get(t.accountId) ?? "Account"}
                        {t.transferPairId ? " · Transfer between your accounts" : ""}
                        {t.seriesId ? " · Regular" : ""}
                      </span>
                    </span>
                    <span className={cx("font-semibold", t.amount > 0 && "text-income")}>
                      {money(t.amount, { plus: true })}
                      {t.currency !== "CAD" ? ` ${t.currency}` : ""}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          ))}
          <div className="flex items-center gap-4 pt-4 pb-2">
            {pages.hasNextPage ? (
              <Button
                disabled={pages.isFetchingNextPage}
                onClick={() => void pages.fetchNextPage()}
              >
                {pages.isFetchingNextPage ? "Loading…" : "Show older"}
              </Button>
            ) : (
              <span className="text-muted">That is everything.</span>
            )}
          </div>
        </Card>
      )}
    </>
  );
}
