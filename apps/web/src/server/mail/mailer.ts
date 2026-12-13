import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

/** One email, in plain text and in simple HTML. */
export interface MailMessage {
  readonly to: string;
  readonly subject: string;
  readonly text: string;
  readonly html: string;
  /**
   * Names this send, so a retry of it is not delivered twice. Resend keeps a key for 24
   * hours; the other transports ignore it.
   */
  readonly idempotencyKey?: string;
}

/** Something that can deliver a message. Each transport says what it is, for start-up logs. */
export interface Mailer {
  readonly transport: "resend" | "outbox" | "console" | "off" | "memory";
  send(message: MailMessage): Promise<void>;
}

type Env = Record<string, string | undefined>;
type Fetch = typeof fetch;

/**
 * Sends through Resend's HTTP API with a plain fetch, so there is no SDK to install.
 * Throws when Resend refuses, with its status only: the reply may quote the message.
 */
export function resendMailer(settings: { apiKey: string; from: string; fetch?: Fetch }): Mailer {
  const send = settings.fetch ?? fetch;
  return {
    transport: "resend",
    async send(message) {
      const response = await send("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          authorization: `Bearer ${settings.apiKey}`,
          "content-type": "application/json",
          ...(message.idempotencyKey ? { "idempotency-key": message.idempotencyKey } : {}),
        },
        body: JSON.stringify({
          from: settings.from,
          to: [message.to],
          subject: message.subject,
          text: message.text,
          html: message.html,
        }),
      });
      if (!response.ok)
        throw new Error(`Resend refused the message with status ${response.status}`);
    },
  };
}

/**
 * For tests that drive a browser: each message is written as a JSON file to `directory`,
 * named by time so the newest sorts last. Never used in production.
 */
export function outboxMailer(directory: string): Mailer {
  return {
    transport: "outbox",
    async send(message) {
      mkdirSync(directory, { recursive: true });
      const name = `${Date.now()}-${randomUUID()}.json`;
      writeFileSync(join(directory, name), JSON.stringify(message, null, 2), "utf8");
    },
  };
}

/** For development: the whole message, link included, goes to the server's console. */
export function consoleMailer(log: (line: string) => void = console.log): Mailer {
  return {
    transport: "console",
    async send(message) {
      log(
        [
          "",
          "[mail] ---- not sent: no mail keys, so here it is instead ----",
          `[mail] To: ${message.to}`,
          `[mail] Subject: ${message.subject}`,
          ...message.text.split("\n").map((line) => `[mail] ${line}`),
          "[mail] ------------------------------------------------------",
          "",
        ].join("\n"),
      );
    },
  };
}

/**
 * For production without mail keys, which is allowed only while sign-up is off. Says
 * that a message could not be sent and never what was in it, since it may hold a link
 * that signs someone in.
 */
export function offMailer(warn: (line: string) => void = console.warn): Mailer {
  return {
    transport: "off",
    async send(message) {
      warn(`[mail] Not sent ("${message.subject}"): RESEND_API_KEY and MAIL_FROM are not set.`);
    },
  };
}

/** For unit tests: keeps every message in memory. Recorded at once, before any await. */
export function memoryMailer(): Mailer & { readonly sent: MailMessage[] } {
  const sent: MailMessage[] = [];
  return {
    transport: "memory",
    sent,
    send(message) {
      sent.push(message);
      return Promise.resolve();
    },
  };
}

export const isProduction = (env: Env) => env.NODE_ENV === "production";

/** Sign-up is on unless the operator turns it off with ALLOW_SIGN_UP=false. */
export const signUpAllowed = (env: Env) => env.ALLOW_SIGN_UP?.trim().toLowerCase() !== "false";

/**
 * Picks how mail is delivered:
 *  - RESEND_API_KEY and MAIL_FROM set: Resend;
 *  - MAIL_OUTBOX_DIR set, outside production: a directory the browser tests read;
 *  - otherwise, outside production: the server console;
 *  - otherwise (production, no keys): refuses to start while sign-up is allowed, because
 *    nobody could confirm their address; with sign-up off, sending is skipped with a warning.
 */
export function mailerFromEnv(env: Env = process.env): Mailer {
  const apiKey = env.RESEND_API_KEY?.trim();
  const from = env.MAIL_FROM?.trim();
  if (apiKey && from) return resendMailer({ apiKey, from });
  if (isProduction(env)) {
    if (signUpAllowed(env)) {
      throw new Error(
        "Email is not set up, so new users could never confirm their address. Set RESEND_API_KEY " +
          "and MAIL_FROM, or turn sign-up off with ALLOW_SIGN_UP=false.",
      );
    }
    return offMailer();
  }
  const outbox = env.MAIL_OUTBOX_DIR?.trim();
  if (outbox) return outboxMailer(outbox);
  return consoleMailer();
}
