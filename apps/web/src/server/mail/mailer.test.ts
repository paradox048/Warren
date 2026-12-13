import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import {
  consoleMailer,
  mailerFromEnv,
  offMailer,
  outboxMailer,
  passwordChangedMessage,
  resendMailer,
  resetPasswordMessage,
  signUpAllowed,
  verifyEmailMessage,
} from ".";

const LINK = "http://localhost:3000/verify-email?token=abc.def.ghi";
const to = { email: "someone@warren.test", name: "Sam <b>" };

describe("choosing a transport", () => {
  test("Resend when both keys are set, in any environment", () => {
    expect(
      mailerFromEnv({ NODE_ENV: "production", RESEND_API_KEY: "re_x", MAIL_FROM: "a@warren.test" })
        .transport,
    ).toBe("resend");
  });

  test("the outbox only outside production, and the console otherwise", () => {
    expect(mailerFromEnv({ NODE_ENV: "development", MAIL_OUTBOX_DIR: "/tmp/x" }).transport).toBe(
      "outbox",
    );
    expect(mailerFromEnv({ NODE_ENV: "development" }).transport).toBe("console");
    expect(mailerFromEnv({ NODE_ENV: "test", RESEND_API_KEY: "re_x" }).transport).toBe("console");
  });

  test("production without keys refuses to start while sign-up is on", () => {
    expect(() => mailerFromEnv({ NODE_ENV: "production", MAIL_OUTBOX_DIR: "/tmp/x" })).toThrow(
      /RESEND_API_KEY and MAIL_FROM/,
    );
    expect(
      mailerFromEnv({ NODE_ENV: "production", ALLOW_SIGN_UP: "false", MAIL_OUTBOX_DIR: "/tmp/x" })
        .transport,
    ).toBe("off");
  });

  test("sign-up is on unless ALLOW_SIGN_UP is false", () => {
    expect(signUpAllowed({})).toBe(true);
    expect(signUpAllowed({ ALLOW_SIGN_UP: "true" })).toBe(true);
    expect(signUpAllowed({ ALLOW_SIGN_UP: " FALSE " })).toBe(false);
  });
});

describe("transports", () => {
  test("Resend is sent the message with the key, and a refusal throws", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    let status = 200;
    const mailer = resendMailer({
      apiKey: "re_test",
      from: "Warren <mail@warren.test>",
      fetch: async (url, init) => {
        calls.push({ url: String(url), init: init ?? {} });
        return new Response("{}", { status });
      },
    });
    const message = verifyEmailMessage(to, LINK);
    await mailer.send(message);
    expect(calls[0]?.url).toBe("https://api.resend.com/emails");
    expect(new Headers(calls[0]?.init.headers).get("authorization")).toBe("Bearer re_test");
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({
      from: "Warren <mail@warren.test>",
      to: ["someone@warren.test"],
      subject: message.subject,
      text: message.text,
      html: message.html,
    });
    expect(new Headers(calls[0]?.init.headers).has("idempotency-key")).toBe(false);
    status = 422;
    await expect(mailer.send(message)).rejects.toThrow("422");
  });

  test("Resend is given the message's idempotency key as a header", async () => {
    const calls: RequestInit[] = [];
    const mailer = resendMailer({
      apiKey: "re_test",
      from: "Warren <mail@warren.test>",
      fetch: async (_url, init) => {
        calls.push(init ?? {});
        return new Response("{}", { status: 200 });
      },
    });
    await mailer.send({ ...verifyEmailMessage(to, LINK), idempotencyKey: "warnings-abc" });
    expect(new Headers(calls[0]?.headers).get("idempotency-key")).toBe("warnings-abc");
    expect(JSON.parse(String(calls[0]?.body))).not.toHaveProperty("idempotencyKey");
  });

  test("the outbox writes each message as a file a test can read", async () => {
    const directory = mkdtempSync(join(tmpdir(), "warren-outbox-"));
    await outboxMailer(directory).send(verifyEmailMessage(to, LINK));
    const files = readdirSync(directory);
    expect(files).toHaveLength(1);
    const saved = JSON.parse(readFileSync(join(directory, files[0] ?? ""), "utf8")) as unknown;
    expect(saved).toMatchObject({ to: "someone@warren.test" });
    expect(JSON.stringify(saved)).toContain(LINK);
  });

  test("development prints the link; production without keys never does", async () => {
    const printed: string[] = [];
    await consoleMailer((line) => printed.push(line)).send(verifyEmailMessage(to, LINK));
    expect(printed.join("\n")).toContain(LINK);

    const warned: string[] = [];
    await offMailer((line) => warned.push(line)).send(verifyEmailMessage(to, LINK));
    expect(warned).toHaveLength(1);
    expect(warned.join("\n")).not.toContain("token");
    expect(warned.join("\n")).not.toContain(to.email);
  });
});

describe("messages", () => {
  test("carry the link in text and HTML, and escape what the user typed", () => {
    for (const message of [verifyEmailMessage(to, LINK), resetPasswordMessage(to, LINK)]) {
      expect(message.to).toBe(to.email);
      expect(message.text).toContain(LINK);
      expect(message.html).toContain(LINK);
      expect(message.html).toContain("Sam &lt;b&gt;");
      expect(message.html).not.toContain("<b>");
      expect(`${message.subject}${message.text}`).not.toContain("—");
    }
  });

  test("the password notice holds no link that acts on the account", () => {
    const message = passwordChangedMessage(to, "changed", "http://localhost:3000/sign-in");
    expect(message.text).not.toMatch(/token=/);
    expect(message.text).toContain("signed out");
  });
});
