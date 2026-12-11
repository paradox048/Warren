"use client";

import { useLinkToken } from "@/components/account/use-link-token";
import { SubmitButton } from "@/components/account/submit-button";
import Link from "next/link";
import { useState, type FormEvent } from "react";
import { resetPassword } from "@/components/account/auth-client";
import {
  AuthFrame,
  Done,
  Field,
  FormError,
  newPasswordProblem,
} from "@/components/account/form-parts";
import { MIN_PASSWORD_LENGTH } from "@/server/auth/limits";

type State =
  { kind: "idle" } | { kind: "busy" } | { kind: "failed"; message: string } | { kind: "done" };

export function ResetPasswordForm() {
  const token = useLinkToken();
  const [state, setState] = useState<State>({ kind: "idle" });

  if (!token) {
    return (
      <AuthFrame title="That link is not complete">
        <p className="m-0">
          The address is missing part of the link from the email. Open the link again, or{" "}
          <Link href="/forgot-password">ask for a new one</Link>.
        </p>
      </AuthFrame>
    );
  }
  if (state.kind === "done") {
    return (
      <AuthFrame title="Password changed">
        <Done>
          Your new password is set, and every device that was signed in has been signed out.
        </Done>
        <Link href="/sign-in" className="font-semibold">
          Sign in with the new password
        </Link>
      </AuthFrame>
    );
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!token) return;
    const form = new FormData(event.currentTarget);
    const password = String(form.get("password") ?? "");
    const problem = newPasswordProblem(password, String(form.get("confirm") ?? ""));
    if (problem) {
      setState({ kind: "failed", message: problem });
      return;
    }
    setState({ kind: "busy" });
    const result = await resetPassword(token, password);
    setState(result.kind === "ok" ? { kind: "done" } : { kind: "failed", message: result.message });
  }

  return (
    <AuthFrame
      title="Choose a new password"
      footer={
        <p className="m-0">
          Link not working? <Link href="/forgot-password">Ask for a new one</Link>
        </p>
      }
    >
      <form method="post" onSubmit={submit} className="flex flex-col gap-4">
        <Field
          label="New password"
          type="password"
          name="password"
          autoComplete="new-password"
          required
          minLength={MIN_PASSWORD_LENGTH}
          hint={`At least ${MIN_PASSWORD_LENGTH} characters.`}
        />
        <Field
          label="Type the new password again"
          type="password"
          name="confirm"
          autoComplete="new-password"
          required
        />
        {state.kind === "failed" ? <FormError message={state.message} /> : null}
        <SubmitButton busy={state.kind === "busy"}>
          {state.kind === "busy" ? "Saving…" : "Save the new password"}
        </SubmitButton>
      </form>
    </AuthFrame>
  );
}
