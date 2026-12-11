"use client";

import { SubmitButton } from "@/components/account/submit-button";
import Link from "next/link";
import { useState, type FormEvent } from "react";
import { requestPasswordReset } from "@/components/account/auth-client";
import { AuthFrame, Done, Field, FormError } from "@/components/account/form-parts";

type State =
  | { kind: "idle" }
  | { kind: "busy" }
  | { kind: "failed"; message: string }
  | { kind: "sent"; email: string };

export default function ForgotPasswordPage() {
  const [state, setState] = useState<State>({ kind: "idle" });

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const email = String(new FormData(event.currentTarget).get("email") ?? "").trim();
    setState({ kind: "busy" });
    const result = await requestPasswordReset(email);
    setState(
      result.kind === "ok" ? { kind: "sent", email } : { kind: "failed", message: result.message },
    );
  }

  const footer = (
    <p className="m-0">
      Remembered it? <Link href="/sign-in">Sign in</Link>
    </p>
  );

  if (state.kind === "sent") {
    return (
      <AuthFrame title="Check your email" footer={footer}>
        {/* The same words whether or not the address has an account. */}
        <Done>
          If {state.email} belongs to a Warren account, we sent it a link to choose a new password.
          The link works for one hour.
        </Done>
        <p className="m-0 text-muted">
          Nothing arrived after a few minutes? Check your spam folder, or check that you typed the
          address you signed up with.
        </p>
      </AuthFrame>
    );
  }

  return (
    <AuthFrame
      title="Reset your password"
      lead="Type the email address you sign in with. We will send a link to choose a new password."
      footer={footer}
    >
      <form method="post" onSubmit={submit} className="flex flex-col gap-4">
        <Field label="Email" type="email" name="email" autoComplete="username" required />
        {state.kind === "failed" ? <FormError message={state.message} /> : null}
        <SubmitButton busy={state.kind === "busy"}>
          {state.kind === "busy" ? "Sending…" : "Send the link"}
        </SubmitButton>
      </form>
    </AuthFrame>
  );
}
