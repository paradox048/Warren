"use client";

import { z } from "zod";
import { OFFLINE, type Outcome } from "./auth-client";

/** Query keys for Settings, so a change knows what to refresh. */
export const settingsKeys = {
  account: ["settings", "account"] as const,
  devices: ["settings", "devices"] as const,
  events: ["settings", "security-events"] as const,
  preferences: ["settings", "preferences"] as const,
};

const EVENT_TYPES = [
  "sign_in",
  "sign_in_failed",
  "password_changed",
  "password_reset",
  "two_factor_enabled",
  "two_factor_disabled",
  "session_revoked",
  "other_sessions_revoked",
  "account_deleted",
] as const;
type EventType = (typeof EVENT_TYPES)[number];

export const EVENT_LABEL: Readonly<Record<EventType, string>> = {
  sign_in: "Signed in",
  sign_in_failed: "Wrong password typed",
  password_changed: "Password changed",
  password_reset: "Password reset by email link",
  two_factor_enabled: "Two-step sign-in turned on",
  two_factor_disabled: "Two-step sign-in turned off",
  session_revoked: "A device was signed out",
  other_sessions_revoked: "Every other device was signed out",
  account_deleted: "Account deleted",
};

const eventsReply = z.object({
  events: z.array(
    z.object({
      id: z.string(),
      type: z.enum(EVENT_TYPES),
      at: z.string(),
      ip: z.string().nullable(),
      userAgent: z.string().nullable(),
    }),
  ),
});
export type SecurityEvent = z.infer<typeof eventsReply>["events"][number];

const apiError = z.object({ error: z.object({ message: z.string() }) });

async function getJson<T>(path: string, schema: z.ZodType<T>): Promise<Outcome<T>> {
  let response: Response;
  try {
    response = await fetch(path, { credentials: "include" });
  } catch {
    return { kind: "failed", message: OFFLINE };
  }
  const json: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const error = apiError.safeParse(json);
    return {
      kind: "failed",
      message: error.success ? error.data.error.message : "Something went wrong. Please try again.",
    };
  }
  const parsed = schema.safeParse(json);
  return parsed.success
    ? { kind: "ok", value: parsed.data }
    : { kind: "failed", message: "Something went wrong. Please try again." };
}

export const listSecurityEvents = () => getJson("/api/v1/me/security-events", eventsReply);

/** The export as the server sent it, kept as text so the download is exactly that. */
export async function downloadExport(): Promise<Outcome<{ text: string; day: string }>> {
  const result = await getJson("/api/v1/me/export", z.looseObject({ exportedAt: z.string() }));
  if (result.kind === "failed") return result;
  return {
    kind: "ok",
    value: {
      text: JSON.stringify(result.value, null, 2),
      day: result.value.exportedAt.slice(0, 10),
    },
  };
}

const formatter = new Intl.DateTimeFormat("en-CA", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "America/Toronto",
});
/** A moment the server reported, in Toronto time. */
export const when = (iso: string) => formatter.format(Date.parse(iso));
