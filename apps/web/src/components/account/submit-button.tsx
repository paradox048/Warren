"use client";

import { useSyncExternalStore, type ReactNode } from "react";
import { Button } from "@/components/ui";

const noChange = () => () => {};

/**
 * The submit button of a signed-out form. It stays disabled until the page has hydrated:
 * before that, a click would be sent by the browser itself and the page would reload with
 * what was typed thrown away.
 */
export function SubmitButton({ busy, children }: { busy: boolean; children: ReactNode }) {
  const hydrated = useSyncExternalStore(
    noChange,
    () => true,
    () => false,
  );
  return (
    <Button type="submit" variant="primary" disabled={!hydrated || busy}>
      {children}
    </Button>
  );
}
