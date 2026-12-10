"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { Suspense, useEffect, type ReactNode } from "react";
import { api, fetchSession, keys, signOut } from "@/lib/api";
import { plural } from "@/lib/format";
import { cx } from "./ui";

const NAV = [
  { href: "/", label: "Home" },
  { href: "/recurring", label: "Recurring" },
  { href: "/transactions", label: "Transactions" },
  { href: "/accounts", label: "Accounts" },
  { href: "/net-worth", label: "Net worth" },
] as const;

/** Addresses used only for the synthetic household. */
const isDemo = (email: string) => email.endsWith("@warren.test");

export function AppShell({ children }: { children: ReactNode }) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const session = useQuery({ queryKey: keys.session, queryFn: fetchSession, staleTime: 60_000 });
  const signedIn = Boolean(session.data);
  const accounts = useQuery({
    queryKey: keys.accounts,
    queryFn: api.accounts.list,
    enabled: signedIn,
  });
  const connections = useQuery({
    queryKey: keys.connections,
    queryFn: api.connections.list,
    enabled: signedIn,
  });

  useEffect(() => {
    if (session.isSuccess && session.data === null) router.replace("/sign-in");
  }, [session.isSuccess, session.data, router]);

  const healthy = new Set(
    (connections.data?.connections ?? []).filter((c) => c.status === "healthy").map((c) => c.id),
  );
  const all = accounts.data?.accounts ?? [];
  const user = session.data;
  const upToDate = all.filter((a) => a.connectionId === null || healthy.has(a.connectionId)).length;

  return (
    <div className="flex min-h-screen flex-wrap">
      <nav
        aria-label="Main"
        className="box-border flex min-w-0 flex-[1_1_200px] flex-col gap-7 px-5 py-8 max-md:basis-full max-md:flex-row max-md:flex-wrap max-md:items-center max-md:gap-x-4 max-md:gap-y-2 max-md:px-4 max-md:pt-4 max-md:pb-0"
      >
        <Link
          href="/"
          className="px-3 font-display text-[26px] font-bold tracking-[-0.02em] text-ink no-underline hover:text-ink"
        >
          Warren
        </Link>
        <div className="flex flex-col gap-1 max-md:order-3 max-md:min-w-0 max-md:basis-full max-md:flex-row max-md:overflow-x-auto max-md:whitespace-nowrap">
          {/* The current page is known only in the browser; until then no link is marked. */}
          <Suspense fallback={<NavLinks pathname={null} />}>
            <CurrentNavLinks />
          </Suspense>
        </div>
        <div className="flex flex-col gap-1.5 px-3 text-[13px] text-muted max-md:ml-auto max-md:px-0 max-md:[&>span]:hidden">
          {all.length > 0 ? (
            <span>
              {upToDate === all.length
                ? `All ${plural(all.length, "account")} up to date`
                : `${upToDate} of ${plural(all.length, "account")} up to date`}
            </span>
          ) : null}
          {user ? (
            <>
              {isDemo(user.email) ? (
                <span>Demo household. Every figure here is made up.</span>
              ) : null}
              <span className="pt-2 break-all">{user.email}</span>
              <button
                type="button"
                className="min-h-11 self-start border-0 bg-transparent p-0 font-semibold text-accent hover:text-accent-deep"
                onClick={async () => {
                  await signOut();
                  queryClient.clear();
                  router.replace("/sign-in");
                }}
              >
                Sign out
              </button>
            </>
          ) : null}
        </div>
      </nav>
      <main className="box-border min-w-0 flex-[999_1_560px] px-8 pt-10 pb-16 max-sm:px-4">
        {/* The page is always rendered, so the server can send its shell, but it stays
            out of sight until Warren knows who is signed in. */}
        {user ? null : (
          <p role="status" className="m-0 py-10 text-muted">
            {session.isError
              ? "Warren could not reach the server. Reload to try again."
              : "Loading…"}
          </p>
        )}
        <div hidden={!user} className={cx("max-w-[1080px] flex-col gap-6", user && "flex")}>
          {children}
        </div>
      </main>
    </div>
  );
}

function CurrentNavLinks() {
  return <NavLinks pathname={usePathname()} />;
}

function NavLinks({ pathname }: { pathname: string | null }) {
  return (
    <>
      {NAV.map((item) => {
        const current =
          pathname !== null &&
          (item.href === "/" ? pathname === "/" : pathname.startsWith(item.href));
        return (
          <Link
            key={item.href}
            href={item.href}
            aria-current={current ? "page" : undefined}
            className={cx(
              "rounded-control px-3 py-[11px] text-ink no-underline hover:bg-surface/60 hover:text-ink",
              current && "bg-surface font-semibold hover:bg-surface",
            )}
          >
            {item.label}
          </Link>
        );
      })}
    </>
  );
}
