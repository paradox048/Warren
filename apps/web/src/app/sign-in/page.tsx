"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui";
import { signIn } from "@/lib/api";

const field = "min-h-11 w-full rounded-control border border-edge bg-surface px-3 text-ink";

export default function SignInPage() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError(null);
    const result = await signIn(
      String(form.get("email") ?? ""),
      String(form.get("password") ?? ""),
    ).catch(() => ({
      ok: false as const,
      message: "Warren could not reach the server. Check your connection and try again.",
    }));
    if (result.ok) {
      queryClient.clear();
      router.replace("/");
      return;
    }
    setBusy(false);
    setError(result.message);
  }

  return (
    <main className="flex min-h-screen items-center justify-center p-6">
      <div className="flex w-full max-w-[400px] flex-col gap-6">
        <div className="flex flex-col gap-2">
          <p className="m-0 font-display text-[26px] font-bold tracking-[-0.02em]">Warren</p>
          <h1 className="m-0 font-display text-[34px] leading-[1.08] font-semibold tracking-[-0.02em]">
            Sign in
          </h1>
          <p className="m-0 text-muted">See whether you are covered until payday.</p>
        </div>
        <form onSubmit={submit} className="flex flex-col gap-4 rounded-card bg-surface p-6">
          <label className="flex flex-col gap-1.5 font-semibold">
            Email
            <input className={field} type="email" name="email" autoComplete="username" required />
          </label>
          <label className="flex flex-col gap-1.5 font-semibold">
            Password
            <input
              className={field}
              type="password"
              name="password"
              autoComplete="current-password"
              required
            />
          </label>
          {error ? (
            <p role="alert" className="m-0 font-semibold text-shortfall">
              {error}
            </p>
          ) : null}
          <Button type="submit" variant="primary" disabled={busy}>
            {busy ? "Signing in…" : "Sign in"}
          </Button>
        </form>
        <p className="m-0 text-[13px] text-muted">
          Warren is invitation-only. There is no sign-up page; accounts are created by the person
          who runs it.
        </p>
      </div>
    </main>
  );
}
