"use client";

import { SubmitButton } from "@/components/account/submit-button";
import { useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { verifyTwoFactor } from "@/components/account/auth-client";
import { AuthFrame, Field, FormError } from "@/components/account/form-parts";

type State = { kind: "idle" } | { kind: "busy" } | { kind: "failed"; message: string };

/** The second step of signing in, for accounts with two-step sign-in on. */
export default function TwoFactorPage() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [method, setMethod] = useState<"app" | "backup">("app");
  const [state, setState] = useState<State>({ kind: "idle" });

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const code = String(new FormData(event.currentTarget).get("code") ?? "");
    setState({ kind: "busy" });
    const result = await verifyTwoFactor(code, method);
    if (result.kind === "ok") {
      queryClient.clear();
      router.replace("/");
      return;
    }
    setState({ kind: "failed", message: result.message });
  }

  return (
    <AuthFrame
      title="Two-step sign-in"
      lead={
        method === "app"
          ? "Type the 6-digit code your authenticator app shows for Warren."
          : "Type one of the backup codes you saved when you turned on two-step sign-in. Each works once."
      }
      footer={
        <p className="m-0">
          Wrong account? <Link href="/sign-in">Start again</Link>
        </p>
      }
    >
      <form method="post" onSubmit={submit} className="flex flex-col gap-4">
        <Field
          key={method}
          label={method === "app" ? "Code from the app" : "Backup code"}
          name="code"
          autoComplete="one-time-code"
          inputMode={method === "app" ? "numeric" : "text"}
          required
          autoFocus
        />
        {state.kind === "failed" ? <FormError message={state.message} /> : null}
        <SubmitButton busy={state.kind === "busy"}>
          {state.kind === "busy" ? "Checking…" : "Continue"}
        </SubmitButton>
        <button
          type="button"
          className="min-h-11 self-start border-0 bg-transparent p-0 font-semibold text-accent hover:text-accent-deep"
          onClick={() => {
            setMethod(method === "app" ? "backup" : "app");
            setState({ kind: "idle" });
          }}
        >
          {method === "app" ? "Use a backup code instead" : "Use the app instead"}
        </button>
      </form>
    </AuthFrame>
  );
}
