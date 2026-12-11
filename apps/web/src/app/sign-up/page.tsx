"use client";

import { SubmitButton } from "@/components/account/submit-button";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useState, type FormEvent } from "react";
import { signUp, signUpStatus } from "@/components/account/auth-client";
import {
  AuthFrame,
  Done,
  Field,
  FormError,
  newPasswordProblem,
} from "@/components/account/form-parts";
import { Failed, Loading } from "@/components/ui";
import { MIN_PASSWORD_LENGTH } from "@/server/auth/limits";

type State =
  | { kind: "idle" }
  | { kind: "busy" }
  | { kind: "failed"; message: string }
  | { kind: "sent"; email: string };

export default function SignUpPage() {
  const status = useQuery({ queryKey: ["sign-up-status"], queryFn: signUpStatus });
  const [state, setState] = useState<State>({ kind: "idle" });

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const name = String(form.get("name") ?? "").trim();
    const email = String(form.get("email") ?? "").trim();
    const password = String(form.get("password") ?? "");
    const problem = newPasswordProblem(password, String(form.get("confirm") ?? ""));
    if (problem) {
      setState({ kind: "failed", message: problem });
      return;
    }
    setState({ kind: "busy" });
    const result = await signUp({ name, email, password });
    setState(
      result.kind === "ok" ? { kind: "sent", email } : { kind: "failed", message: result.message },
    );
  }

  const footer = (
    <p className="m-0">
      Already have an account? <Link href="/sign-in">Sign in</Link>
    </p>
  );

  if (status.isPending) {
    return (
      <AuthFrame title="Create an account" footer={footer} example>
        <Loading what="the form" />
      </AuthFrame>
    );
  }
  if (status.isError || status.data.kind === "failed") {
    return (
      <AuthFrame title="Create an account" footer={footer} example>
        <Failed
          message={
            status.data?.kind === "failed"
              ? status.data.message
              : "Warren could not reach the server."
          }
          retry={() => void status.refetch()}
        />
      </AuthFrame>
    );
  }
  if (!status.data.value.allowed) {
    return (
      <AuthFrame title="Sign-up is turned off" footer={footer}>
        <p className="m-0">
          The person who runs this Warren is not taking new accounts here. If you already have one,{" "}
          <Link href="/sign-in">sign in</Link>.
        </p>
      </AuthFrame>
    );
  }
  if (state.kind === "sent") {
    return (
      <AuthFrame title="Check your email" footer={footer}>
        <Done>
          We sent a link to {state.email}. Open it to confirm the address, then sign in. The link
          works for one hour.
        </Done>
        <p className="m-0 text-muted">
          Nothing arrived after a few minutes? Check your spam folder. If you already have an
          account with this address, <Link href="/sign-in">sign in</Link> or{" "}
          <Link href="/forgot-password">reset your password</Link> instead.
        </p>
      </AuthFrame>
    );
  }

  return (
    <AuthFrame
      example
      title="Create an account"
      lead="See whether you are covered until payday."
      footer={footer}
    >
      <form method="post" onSubmit={submit} className="flex flex-col gap-4">
        <Field label="Name" name="name" autoComplete="name" required maxLength={100} />
        <Field label="Email" type="email" name="email" autoComplete="email" required />
        <Field
          label="Password"
          type="password"
          name="password"
          autoComplete="new-password"
          required
          minLength={MIN_PASSWORD_LENGTH}
          hint={`At least ${MIN_PASSWORD_LENGTH} characters.`}
        />
        <Field
          label="Type the password again"
          type="password"
          name="confirm"
          autoComplete="new-password"
          required
        />
        {state.kind === "failed" ? <FormError message={state.message} /> : null}
        <SubmitButton busy={state.kind === "busy"}>
          {state.kind === "busy" ? "Creating your account…" : "Create account"}
        </SubmitButton>
      </form>
    </AuthFrame>
  );
}
