import { useId, type InputHTMLAttributes, type ReactNode } from "react";
import { MIN_PASSWORD_LENGTH } from "@/server/auth/limits";

export const fieldClass =
  "min-h-11 w-full rounded-control border border-edge bg-surface px-3 text-ink";

/** The frame every signed-out page shares: the name, a heading, a line, then the card. */
export function AuthFrame({
  title,
  lead,
  children,
  footer,
}: {
  title: string;
  lead?: string;
  children: ReactNode;
  footer?: ReactNode;
}) {
  return (
    <main className="flex min-h-screen items-center justify-center p-6">
      <div className="flex w-full max-w-[400px] flex-col gap-6">
        <div className="flex flex-col gap-2">
          <p className="m-0 font-display text-[26px] font-bold tracking-[-0.02em]">Warren</p>
          <h1 className="m-0 font-display text-[34px] leading-[1.08] font-semibold tracking-[-0.02em]">
            {title}
          </h1>
          {lead ? <p className="m-0 text-muted">{lead}</p> : null}
        </div>
        <div className="flex flex-col gap-4 rounded-card bg-surface p-6">{children}</div>
        {footer ? <div className="flex flex-col gap-2 text-[13px] text-muted">{footer}</div> : null}
      </div>
    </main>
  );
}

/** A labelled input. The label text alone is its name; a hint is linked as a description. */
export function Field({
  label,
  hint,
  ...input
}: { label: string; hint?: string } & InputHTMLAttributes<HTMLInputElement>) {
  const hintId = useId();
  return (
    <div className="flex flex-col gap-1.5">
      <label className="flex flex-col gap-1.5 font-semibold">
        {label}
        <input className={fieldClass} aria-describedby={hint ? hintId : undefined} {...input} />
      </label>
      {hint ? (
        <span id={hintId} className="text-[13px] text-muted">
          {hint}
        </span>
      ) : null}
    </div>
  );
}

export function FormError({ message }: { message: string | null }) {
  return message ? (
    <p role="alert" className="m-0 font-semibold text-shortfall">
      {message}
    </p>
  ) : null;
}

export function Done({ children }: { children: ReactNode }) {
  return (
    <p role="status" className="m-0">
      {children}
    </p>
  );
}

/** Checks a new password before it is sent. Null when it is fine. */
export function newPasswordProblem(password: string, confirm: string) {
  if (password.length < MIN_PASSWORD_LENGTH) {
    return `Use at least ${MIN_PASSWORD_LENGTH} characters for the password.`;
  }
  if (password !== confirm) return "The two passwords are not the same. Type them again.";
  return null;
}
