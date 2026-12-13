import { useId, type InputHTMLAttributes, type ReactNode } from "react";
import { MIN_PASSWORD_LENGTH } from "@/server/auth/limits";

export const fieldClass =
  "min-h-11 w-full rounded-control border border-edge bg-surface px-3 text-ink";

/**
 * What Warren's Home says, with made-up figures: the one sentence the product exists to
 * answer, set as Home sets it. Beside sign-in and sign-up on wide screens, above them on
 * phones, so a newcomer sees what Warren is for before being asked for anything.
 */
function Example() {
  const terms = [
    { amount: "$1,840.00", label: "in chequing" },
    { sign: "−", amount: "$612.40", label: "owed on the card" },
    { sign: "−", amount: "$318.25", label: "spoken for" },
    { sign: "=", amount: "$909.35", label: "spare until Friday", spare: true },
  ];
  return (
    <section aria-label="An example of Home" className="flex flex-col gap-4 lg:gap-6">
      <p className="m-0 max-w-[12em] font-display text-[34px] leading-[1.04] font-semibold tracking-[-0.03em] lg:text-[clamp(44px,5vw,64px)] lg:leading-[1.02]">
        Everything is covered until Friday’s pay.
      </p>
      <div className="n flex flex-wrap items-start gap-x-[18px] gap-y-2.5">
        {terms.map((term) => (
          <div key={term.label} className="flex items-start gap-[18px]">
            {term.sign ? (
              <span aria-hidden="true" className="text-xl text-muted">
                {term.sign}
              </span>
            ) : null}
            <div className="flex flex-col">
              <span
                className={`text-lg font-semibold lg:text-xl ${term.spare ? "text-accent" : ""}`}
              >
                {term.amount}
              </span>
              <span className="text-[13px] text-muted">{term.label}</span>
            </div>
          </div>
        ))}
      </div>
      <p className="m-0 max-w-[46ch] text-muted">
        Home answers one question: will what you have last until you are paid? This is an example;
        every figure in it is made up.
      </p>
    </section>
  );
}

/**
 * The frame every signed-out page shares: the name, a heading, a line, then the form.
 * With `example`, the page also shows what Home looks like, so the first page a person
 * meets already says what Warren is for.
 */
export function AuthFrame({
  title,
  lead,
  children,
  footer,
  example = false,
}: {
  title: string;
  lead?: string;
  children: ReactNode;
  footer?: ReactNode;
  example?: boolean;
}) {
  return (
    <main className="mx-auto flex min-h-screen max-w-[1180px] flex-col justify-center px-6 py-10 lg:px-12">
      <p className="m-0 mb-8 font-display text-[26px] font-bold tracking-[-0.02em] lg:mb-14">
        Warren
      </p>
      <div
        className={
          example ? "grid items-center gap-10 lg:grid-cols-[minmax(0,1fr)_400px] lg:gap-20" : "flex"
        }
      >
        {example ? <Example /> : null}
        <div className="flex w-full max-w-[400px] flex-col gap-6">
          <div className="flex flex-col gap-2">
            <h1 className="m-0 font-display text-[34px] leading-[1.08] font-semibold tracking-[-0.02em]">
              {title}
            </h1>
            {lead ? <p className="m-0 text-muted">{lead}</p> : null}
          </div>
          <div className="flex flex-col gap-4 rounded-card bg-surface p-6">{children}</div>
          {footer ? (
            <div className="flex flex-col gap-2 text-[13px] text-muted">{footer}</div>
          ) : null}
        </div>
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
