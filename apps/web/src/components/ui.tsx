import Link from "next/link";
import type { ButtonHTMLAttributes, ReactNode } from "react";

const cx = (...parts: (string | false | null | undefined)[]) => parts.filter(Boolean).join(" ");

export function Card({
  label,
  large,
  className,
  children,
  id,
}: {
  /** Read by assistive technology as the name of this region. */
  label: string;
  large?: boolean;
  className?: string;
  children: ReactNode;
  id?: string;
}) {
  return (
    <section
      id={id}
      aria-label={label}
      className={cx(
        "min-w-0 bg-surface",
        large ? "rounded-chart p-7" : "rounded-card p-6",
        className,
      )}
    >
      {children}
    </section>
  );
}

export function H2({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <h2
      className={cx(
        "m-0 font-display text-[22px] leading-tight font-semibold tracking-[-0.01em]",
        className,
      )}
    >
      {children}
    </h2>
  );
}

export function PageTitle({ children }: { children: ReactNode }) {
  return (
    <h1 className="n m-0 max-w-[16em] font-display text-[clamp(32px,4.4vw,52px)] leading-[1.05] font-semibold tracking-[-0.025em]">
      {children}
    </h1>
  );
}

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & { variant?: "primary" | "quiet" };

const BUTTON = "min-h-11 rounded-control px-4 font-semibold";
const PRIMARY = "border border-transparent bg-accent text-white hover:bg-accent-deep";

export function Button({ variant = "quiet", className, type = "button", ...rest }: ButtonProps) {
  return (
    <button
      type={type}
      className={cx(
        BUTTON,
        variant === "primary" ? PRIMARY : "border border-edge bg-surface text-ink hover:border-ink",
        className,
      )}
      {...rest}
    />
  );
}

/** A link that looks like the primary button: the next step, when it is on another page. */
export function PrimaryLink({
  href,
  className,
  children,
}: {
  href: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <Link
      href={href}
      className={cx(BUTTON, PRIMARY, "inline-flex items-center no-underline", className)}
    >
      {children}
    </Link>
  );
}

/** A row in a list: hairline underneath, except on the last one. */
export function Row({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div className={cx("n border-b border-line py-[13px] last:border-b-0", className)}>
      {children}
    </div>
  );
}

export function Notice({
  tone = "muted",
  children,
}: {
  tone?: "muted" | "shortfall";
  children: ReactNode;
}) {
  return (
    <p
      role={tone === "shortfall" ? "alert" : undefined}
      className={cx("m-0", tone === "shortfall" ? "font-semibold text-shortfall" : "text-muted")}
    >
      {children}
    </p>
  );
}

/** Shown while a screen's first data loads. Quiet, with the page's shape. */
export function Loading({ what }: { what: string }) {
  return (
    <p role="status" className="m-0 py-10 text-muted">
      Loading {what}…
    </p>
  );
}

export function Failed({ message, retry }: { message: string; retry?: () => void }) {
  return (
    <div role="alert" className="flex flex-wrap items-center gap-4 rounded-card bg-surface p-6">
      <p className="m-0 flex-1 basis-60">{message}</p>
      {retry ? <Button onClick={retry}>Try again</Button> : null}
    </div>
  );
}

export { cx };
