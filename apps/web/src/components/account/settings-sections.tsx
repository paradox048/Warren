"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useState, type FormEvent, type ReactNode } from "react";
import { api, errorMessage } from "@/lib/api";
import { MIN_PASSWORD_LENGTH } from "@/server/auth/limits";
import { Button, Card, Failed, H2, Loading, Notice, Row } from "../ui";
import {
  changePassword,
  confirmTwoFactor,
  currentAccount,
  DELETION_REPORT_KEY,
  deleteMyAccount,
  listDevices,
  signOutDevice,
  signOutOtherDevices,
  startTwoFactor,
  turnOffTwoFactor,
  type Outcome,
} from "./auth-client";
import { Done, Field, FormError, newPasswordProblem } from "./form-parts";
import {
  downloadExport,
  EVENT_LABEL,
  listSecurityEvents,
  settingsKeys,
  when,
} from "./settings-data";

/** What a form in a card is doing. */
type FormState =
  | { kind: "idle" }
  | { kind: "busy" }
  | { kind: "failed"; message: string }
  | { kind: "done"; message: string };

const failed = (message: string): FormState => ({ kind: "failed", message });

function Status({ state }: { state: FormState }) {
  if (state.kind === "failed") return <FormError message={state.message} />;
  if (state.kind === "done") return <Done>{state.message}</Done>;
  return null;
}

/** Unwraps an outcome for useQuery: a failure becomes an error the card can show. */
async function unwrap<T>(outcome: Promise<Outcome<T>>): Promise<T> {
  const result = await outcome;
  if (result.kind === "failed") throw new Error(result.message);
  return result.value;
}

const errorText = (error: unknown) =>
  error instanceof Error ? error.message : "Something went wrong. Please try again.";

function Section({
  label,
  title,
  children,
}: {
  label: string;
  title: string;
  children: ReactNode;
}) {
  return (
    <Card label={label} className="flex flex-col gap-4">
      <H2>{title}</H2>
      {children}
    </Card>
  );
}

const formClass = "flex max-w-[420px] flex-col gap-4";

/**
 * A form that waits behind one button, so the page reads as what is true rather than as
 * a stack of empty fields. Opening it moves focus to its first field; Cancel closes it.
 */
function Opener({
  label,
  danger = false,
  primary = false,
  children,
}: {
  label: string;
  danger?: boolean;
  /** The one action this page most wants taken. */
  primary?: boolean;
  children: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  if (open) {
    return (
      <div
        ref={(node) => {
          node?.querySelector<HTMLInputElement>("input")?.focus();
        }}
      >
        {children(() => setOpen(false))}
      </div>
    );
  }
  return (
    <Button
      variant={primary ? "primary" : "quiet"}
      className={
        danger ? "self-start border-shortfall text-shortfall hover:border-shortfall" : "self-start"
      }
      onClick={() => setOpen(true)}
    >
      {label}
    </Button>
  );
}

function CancelButton({ onClick }: { onClick: () => void }) {
  return (
    <Button className="self-start" onClick={onClick}>
      Cancel
    </Button>
  );
}

// --- Password ------------------------------------------------------------------------

export function PasswordSection() {
  const queryClient = useQueryClient();
  const [state, setState] = useState<FormState>({ kind: "idle" });
  // Bumped on success, which closes the form by starting the opener afresh.
  const [round, setRound] = useState(0);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const target = event.currentTarget;
    const form = new FormData(target);
    const next = String(form.get("new") ?? "");
    const problem = newPasswordProblem(next, String(form.get("confirm") ?? ""));
    if (problem) return setState(failed(problem));
    setState({ kind: "busy" });
    const result = await changePassword(String(form.get("current") ?? ""), next);
    if (result.kind === "failed") return setState(failed(result.message));
    target.reset();
    setRound((r) => r + 1);
    setState({
      kind: "done",
      message: "Password changed. Every other device was signed out, and we emailed you a notice.",
    });
    void queryClient.invalidateQueries({ queryKey: ["settings"] });
  }

  return (
    <Section label="Password" title="Password">
      {state.kind === "done" ? <Status state={state} /> : null}
      <Opener key={round} label="Change password">
        {(close) => (
          <form method="post" onSubmit={submit} className={formClass}>
            <Field
              label="Current password"
              type="password"
              name="current"
              autoComplete="current-password"
              required
            />
            <Field
              label="New password"
              type="password"
              name="new"
              autoComplete="new-password"
              required
              minLength={MIN_PASSWORD_LENGTH}
              hint={`At least ${MIN_PASSWORD_LENGTH} characters. Changing it signs out every other device.`}
            />
            <Field
              label="Type the new password again"
              type="password"
              name="confirm"
              autoComplete="new-password"
              required
            />
            {state.kind === "failed" ? <Status state={state} /> : null}
            <div className="flex flex-wrap gap-3">
              <Button type="submit" variant="primary" disabled={state.kind === "busy"}>
                {state.kind === "busy" ? "Changing…" : "Change password"}
              </Button>
              <CancelButton onClick={close} />
            </div>
          </form>
        )}
      </Opener>
    </Section>
  );
}

// --- Two-step sign-in ----------------------------------------------------------------

type Setup = { totpURI: string; secret: string; backupCodes: string[] };

export function TwoStepSection() {
  const queryClient = useQueryClient();
  const account = useQuery({
    queryKey: settingsKeys.account,
    queryFn: () => unwrap(currentAccount()),
  });
  const [setup, setSetup] = useState<Setup | null>(null);
  const [state, setState] = useState<FormState>({ kind: "idle" });
  const refresh = () => queryClient.invalidateQueries({ queryKey: ["settings"] });

  if (account.isPending) return <Loading what="two-step sign-in" />;
  if (account.isError) {
    return <Failed message={errorText(account.error)} retry={() => void account.refetch()} />;
  }
  const on = account.data?.user.twoFactorEnabled === true;

  async function start(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const password = String(new FormData(event.currentTarget).get("password") ?? "");
    setState({ kind: "busy" });
    const result = await startTwoFactor(password);
    if (result.kind === "failed") return setState(failed(result.message));
    setSetup(result.value);
    setState({ kind: "idle" });
  }

  async function confirm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const code = String(new FormData(event.currentTarget).get("code") ?? "");
    setState({ kind: "busy" });
    const result = await confirmTwoFactor(code);
    if (result.kind === "failed") return setState(failed(result.message));
    setSetup(null);
    setState({
      kind: "done",
      message: "Two-step sign-in is on. Signing in will now ask for a code from the app.",
    });
    await refresh();
  }

  async function turnOff(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const password = String(new FormData(event.currentTarget).get("password") ?? "");
    setState({ kind: "busy" });
    const result = await turnOffTwoFactor(password);
    if (result.kind === "failed") return setState(failed(result.message));
    setState({
      kind: "done",
      message: "Two-step sign-in is off. Signing in needs only the password.",
    });
    await refresh();
  }

  if (setup) {
    return (
      <Section label="Two-step sign-in" title="Set up your authenticator app">
        <ol className="m-0 flex max-w-[620px] flex-col gap-3 pl-5">
          <li>
            In your authenticator app, add an account and choose to type a setup key. Use this key:
            <code
              className="mt-1 block rounded-control bg-ground px-3 py-2 break-all"
              data-testid="setup-key"
            >
              {setup.secret.replace(/(.{4})/g, "$1 ").trim()}
            </code>
            <span className="text-[13px] text-muted">
              Some apps take the whole setup address instead:{" "}
              <code className="break-all">{setup.totpURI}</code>
            </span>
          </li>
          <li>
            Save these backup codes somewhere safe, away from this device. Each one signs you in
            once if you lose the app.
            <ul
              className="mt-1 grid grid-cols-2 gap-1 pl-0 font-mono [list-style:none]"
              aria-label="Backup codes"
            >
              {setup.backupCodes.map((code) => (
                <li key={code}>{code}</li>
              ))}
            </ul>
          </li>
          <li>Type the 6-digit code the app now shows for Warren.</li>
        </ol>
        <form method="post" onSubmit={confirm} className={formClass}>
          <Field
            label="Code from the app"
            name="code"
            autoComplete="one-time-code"
            inputMode="numeric"
            required
          />
          <Status state={state} />
          <div className="flex flex-wrap gap-3">
            <Button type="submit" variant="primary" disabled={state.kind === "busy"}>
              {state.kind === "busy" ? "Checking…" : "Turn on two-step sign-in"}
            </Button>
            <Button
              onClick={() => {
                setSetup(null);
                setState({ kind: "idle" });
              }}
            >
              Cancel
            </Button>
          </div>
        </form>
      </Section>
    );
  }

  return (
    <Section label="Two-step sign-in" title="Two-step sign-in">
      <p className="m-0">
        {on
          ? "On. Signing in asks for your password and a code from your authenticator app."
          : "Off. Turn it on to ask for a code from an authenticator app as well as your password."}
      </p>
      {state.kind === "done" ? <Status state={state} /> : null}
      <Opener
        primary={!on}
        key={String(on)}
        label={on ? "Turn off two-step sign-in" : "Set up two-step sign-in"}
      >
        {(close) => (
          <form method="post" onSubmit={on ? turnOff : start} className={formClass}>
            <Field
              label="Your password"
              type="password"
              name="password"
              autoComplete="current-password"
              required
              hint={on ? undefined : "Next you add Warren to your authenticator app."}
            />
            {state.kind === "failed" ? <Status state={state} /> : null}
            <div className="flex flex-wrap gap-3">
              <Button
                type="submit"
                variant={on ? "quiet" : "primary"}
                disabled={state.kind === "busy"}
              >
                {on ? "Turn off two-step sign-in" : "Continue"}
              </Button>
              <CancelButton onClick={close} />
            </div>
          </form>
        )}
      </Opener>
    </Section>
  );
}

// --- Email warnings ------------------------------------------------------------------

export function EmailWarningsSection() {
  const queryClient = useQueryClient();
  const preferences = useQuery({
    queryKey: settingsKeys.preferences,
    queryFn: () => api.preferences.get(),
  });
  const [state, setState] = useState<FormState>({ kind: "idle" });

  async function change(on: boolean) {
    setState({ kind: "busy" });
    try {
      const saved = await api.preferences.update({ emailWarnings: on });
      queryClient.setQueryData(settingsKeys.preferences, saved);
      setState({
        kind: "done",
        message: saved.emailWarnings
          ? "Saved. Warren will email you these warnings."
          : "Saved. Warren will not email you warnings. They still show on Home.",
      });
    } catch (error) {
      setState(failed(`Not saved. ${errorMessage(error)}`));
    }
  }

  return (
    <Section label="Email warnings" title="Email warnings">
      <p className="m-0 max-w-[620px]">
        Warren can email you as soon as your money may run short before payday, a bank or brokerage
        connection needs you to sign in again, a subscription charges you after you cancelled it, or
        you may be paying twice for the same subscription.
      </p>
      {preferences.isPending ? (
        <Loading what="your email setting" />
      ) : preferences.isError ? (
        <Failed
          message={errorMessage(preferences.error)}
          retry={() => void preferences.refetch()}
        />
      ) : (
        <label className="flex min-h-11 items-center gap-2 self-start">
          <input
            type="checkbox"
            className="h-5 w-5 accent-accent"
            checked={preferences.data.emailWarnings}
            disabled={state.kind === "busy"}
            onChange={(event) => void change(event.target.checked)}
          />
          Email me these warnings
        </label>
      )}
      {state.kind === "busy" ? <Done>Saving…</Done> : <Status state={state} />}
    </Section>
  );
}

// --- Devices -------------------------------------------------------------------------

export function DevicesSection() {
  const queryClient = useQueryClient();
  const devices = useQuery({
    queryKey: settingsKeys.devices,
    queryFn: () => unwrap(listDevices()),
  });
  const [state, setState] = useState<FormState>({ kind: "idle" });
  const refresh = () => queryClient.invalidateQueries({ queryKey: ["settings"] });

  async function act(run: () => Promise<Outcome<unknown>>, done: string) {
    setState({ kind: "busy" });
    const result = await run();
    setState(result.kind === "failed" ? failed(result.message) : { kind: "done", message: done });
    await refresh();
  }

  return (
    <Section label="Signed-in devices" title="Signed-in devices">
      {devices.isPending ? (
        <Loading what="your devices" />
      ) : devices.isError ? (
        <Failed message={errorText(devices.error)} retry={() => void devices.refetch()} />
      ) : (
        <>
          <ul className="m-0 flex flex-col p-0 [list-style:none]">
            {devices.data.sessions.map((device) => (
              <li key={device.id}>
                <Row className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex flex-col">
                    <span className="font-semibold">
                      {device.device}
                      {device.current ? " (this device)" : ""}
                    </span>
                    <span className="text-[13px] text-muted">
                      Signed in {when(device.createdAt)}, last active {when(device.lastActiveAt)}
                    </span>
                  </div>
                  {device.current ? null : (
                    <Button
                      disabled={state.kind === "busy"}
                      onClick={() =>
                        void act(() => signOutDevice(device.id), `${device.device} was signed out.`)
                      }
                    >
                      Sign out
                    </Button>
                  )}
                </Row>
              </li>
            ))}
          </ul>
          <Notice>Last active is updated at most once a day.</Notice>
          <Status state={state} />
          {devices.data.sessions.length > 1 ? (
            <Button
              className="self-start"
              disabled={state.kind === "busy"}
              onClick={() => void act(signOutOtherDevices, "Every other device was signed out.")}
            >
              Sign out everywhere else
            </Button>
          ) : null}
        </>
      )}
    </Section>
  );
}

// --- Security log --------------------------------------------------------------------

export function SecurityLogSection() {
  const events = useQuery({
    queryKey: settingsKeys.events,
    queryFn: () => unwrap(listSecurityEvents()),
  });
  return (
    <Section label="Recent security activity" title="Recent security activity">
      {events.isPending ? (
        <Loading what="recent activity" />
      ) : events.isError ? (
        <Failed message={errorText(events.error)} retry={() => void events.refetch()} />
      ) : events.data.events.length === 0 ? (
        <Notice>Nothing recorded yet.</Notice>
      ) : (
        <ul className="m-0 flex flex-col p-0 [list-style:none]">
          {events.data.events.map((event) => (
            <li key={event.id}>
              <Row className="flex flex-wrap justify-between gap-x-4 gap-y-1">
                <span className="font-semibold">{EVENT_LABEL[event.type]}</span>
                <span className="text-[13px] text-muted">
                  {when(event.at)}
                  {event.userAgent ? `, ${event.userAgent}` : ""}
                  {event.ip ? `, from ${event.ip}` : ""}
                </span>
              </Row>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

// --- Your data -----------------------------------------------------------------------

export function DataSection() {
  const [state, setState] = useState<FormState>({ kind: "idle" });
  async function download() {
    setState({ kind: "busy" });
    const result = await downloadExport();
    if (result.kind === "failed") return setState(failed(result.message));
    const url = URL.createObjectURL(new Blob([result.value.text], { type: "application/json" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `warren-export-${result.value.day}.json`;
    link.click();
    // Revoked a moment later: some browsers cancel a download whose address is gone.
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setState({ kind: "idle" });
  }
  return (
    <Section label="Your data" title="Your data">
      <p className="m-0 max-w-[620px]">
        Download everything Warren holds about you as one JSON file: your name and address,
        settings, accounts, transactions, regular charges, holdings, set-asides and the steps you
        have reached in Warren, such as your first account. Amounts are in cents.
      </p>
      <Status state={state} />
      <Button
        className="self-start"
        disabled={state.kind === "busy"}
        onClick={() => void download()}
      >
        {state.kind === "busy" ? "Preparing…" : "Download my data"}
      </Button>
    </Section>
  );
}

// --- Delete --------------------------------------------------------------------------

export function DeleteSection() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [state, setState] = useState<FormState>({ kind: "idle" });

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const confirm = String(form.get("confirm") ?? "");
    if (confirm.trim() !== "DELETE")
      return setState(failed("Type DELETE in capital letters to confirm."));
    setState({ kind: "busy" });
    const result = await deleteMyAccount(String(form.get("password") ?? ""), confirm);
    if (result.kind === "failed") return setState(failed(result.message));
    sessionStorage.setItem(DELETION_REPORT_KEY, JSON.stringify(result.value));
    queryClient.clear();
    router.replace("/sign-in");
  }

  return (
    <Section label="Delete my account" title="Delete my account">
      <p className="m-0 max-w-[620px]">
        This deletes your account and everything in it: accounts, transactions, regular charges,
        holdings and set-asides. Connections to your bank or brokerage are ended there first. It
        cannot be undone, so download your data first if you want a copy.
      </p>
      <Opener label="Delete my account" danger>
        {(close) => (
          <form method="post" onSubmit={submit} className={formClass}>
            <Field
              label="Your password"
              type="password"
              name="password"
              autoComplete="current-password"
              required
            />
            <Field label="Type DELETE to confirm" name="confirm" autoComplete="off" required />
            <Status state={state} />
            <div className="flex flex-wrap gap-3">
              <Button
                type="submit"
                className="border-shortfall text-shortfall hover:border-shortfall"
                disabled={state.kind === "busy"}
              >
                {state.kind === "busy" ? "Deleting…" : "Delete my account"}
              </Button>
              <CancelButton onClick={close} />
            </div>
          </form>
        )}
      </Opener>
    </Section>
  );
}
