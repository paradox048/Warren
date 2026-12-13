"use client";

import { SubmitButton } from "@/components/account/submit-button";
import { useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useSyncExternalStore, type FormEvent } from "react";
import {
  DELETION_REPORT_KEY,
  readDeletionReport,
  resendVerification,
  signIn,
} from "@/components/account/auth-client";
import { AuthFrame, Field, FormError } from "@/components/account/form-parts";

type State =
  | { kind: "idle" }
  | { kind: "busy" }
  | { kind: "failed"; message: string }
  | { kind: "unverified"; email: string };

const noSubscription = () => () => undefined;

export default function SignInPage() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [state, setState] = useState<State>({ kind: "idle" });
  // Left by Settings after an account is deleted: what could not be removed elsewhere.
  // It stays until the next sign-in attempt in this tab, so it never greets another account.
  const deletion = readDeletionReport(
    useSyncExternalStore(
      noSubscription,
      () => sessionStorage.getItem(DELETION_REPORT_KEY),
      () => null,
    ),
  );

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    sessionStorage.removeItem(DELETION_REPORT_KEY);
    const form = new FormData(event.currentTarget);
    const email = String(form.get("email") ?? "").trim();
    setState({ kind: "busy" });
    const result = await signIn(email, String(form.get("password") ?? ""));
    switch (result.kind) {
      case "signed-in":
        queryClient.clear();
        router.replace("/");
        return;
      case "two-factor":
        router.push("/two-factor");
        return;
      case "unverified":
        setState({ kind: "unverified", email });
        return;
      case "failed":
        setState({ kind: "failed", message: result.message });
        return;
      default: {
        const _exhaustive: never = result;
        void _exhaustive;
      }
    }
  }

  return (
    <AuthFrame
      example
      title="Sign in"
      lead="See whether you are covered until payday."
      footer={
        <>
          <Link
            href="/sign-up"
            className="flex min-h-11 items-center justify-center rounded-control border border-edge bg-surface px-4 text-[15px] font-semibold text-ink no-underline hover:border-ink hover:text-ink"
          >
            New to Warren? Create an account
          </Link>
          <p className="m-0">
            <Link href="/forgot-password">Forgot your password?</Link>
          </p>
        </>
      }
    >
      {deletion ? (
        <div role="status" className="flex flex-col gap-2 border-b border-line pb-4">
          <p className="m-0 font-semibold">Your account and everything in it were deleted.</p>
          {deletion.notRemoved.length > 0 ? (
            <>
              <p className="m-0">Warren could not remove these, so you may want to:</p>
              <ul className="m-0 flex flex-col gap-1 pl-5">
                {deletion.notRemoved.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            </>
          ) : null}
        </div>
      ) : null}
      <form method="post" onSubmit={submit} className="flex flex-col gap-4">
        <Field label="Email" type="email" name="email" autoComplete="username" required />
        <Field
          label="Password"
          type="password"
          name="password"
          autoComplete="current-password"
          required
        />
        {state.kind === "failed" ? <FormError message={state.message} /> : null}
        {state.kind === "unverified" ? <Unverified email={state.email} /> : null}
        <SubmitButton busy={state.kind === "busy"}>
          {state.kind === "busy" ? "Signing in…" : "Sign in"}
        </SubmitButton>
      </form>
    </AuthFrame>
  );
}

type Resend =
  { kind: "idle" } | { kind: "busy" } | { kind: "sent" } | { kind: "failed"; message: string };

function Unverified({ email }: { email: string }) {
  const [resend, setResend] = useState<Resend>({ kind: "idle" });
  return (
    <div role="alert" className="flex flex-col gap-2">
      <p className="m-0 font-semibold text-attention">
        Confirm your email address first. We have sent a new link to {email}. Open it, then sign in
        here.
      </p>
      {resend.kind === "sent" ? (
        <p className="m-0 text-muted">Sent again. It can take a few minutes to arrive.</p>
      ) : resend.kind === "failed" ? (
        <FormError message={resend.message} />
      ) : (
        <button
          type="button"
          disabled={resend.kind === "busy"}
          className="min-h-11 self-start border-0 bg-transparent p-0 font-semibold text-accent hover:text-accent-deep"
          onClick={async () => {
            setResend({ kind: "busy" });
            const result = await resendVerification(email);
            setResend(
              result.kind === "ok" ? { kind: "sent" } : { kind: "failed", message: result.message },
            );
          }}
        >
          Send the link again
        </button>
      )}
    </div>
  );
}
