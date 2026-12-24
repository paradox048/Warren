import { insertAlerts, type Executor, type NewAlert } from "@warren/db";
import { createTestUser, withRollback } from "@warren/db/testing";
import { describe, expect, test } from "vitest";
import { memoryMailer, offMailer, type Mailer, type MailMessage } from "./mailer";
import { sendWarnings, warningsIdempotencyKey } from "./warnings";

const APP = "https://warren.example.com";
const NOW = () => new Date();

const SHORT = "Your known charges before your next payday come to more than you have available.";
const RECONNECT = "A connection needs you to sign in again. Until then you can import a statement.";
const DUPLICATE = "You have 2 active subscriptions with Streamer. Check they are not duplicates.";
const AFTER_CANCEL = "Streamer charged $12.99 on 2026-12-01, after you marked it cancelled.";
const PRICE = "Streamer went up from $12.99 to $14.99.";

const alert = (type: NewAlert["type"], message: string): NewAlert => ({
  type,
  dedupeKey: `${type}|${message}`,
  message,
});

async function household(tx: Executor) {
  const alice = await createTestUser(tx, "alice", { emailVerified: true });
  const bob = await createTestUser(tx, "bob", { emailVerified: true });
  await insertAlerts(tx, alice, [
    alert("possible_duplicate", DUPLICATE),
    alert("needs_reconnect", RECONNECT),
    alert("price_increase", PRICE),
    alert("shortfall", SHORT),
  ]);
  await insertAlerts(tx, bob, [alert("charged_after_cancel", AFTER_CANCEL)]);
  return { alice, bob };
}

const to = (sent: readonly MailMessage[], label: string) =>
  sent.filter((m) => m.to.startsWith(`${label}-`));

describe("sendWarnings", () => {
  test("sends each user one email with every warning, most urgent first", () =>
    withRollback(async (tx) => {
      await household(tx);
      const mailer = memoryMailer();

      expect(await sendWarnings({ db: tx, mailer, now: NOW(), appUrl: APP })).toEqual({
        users: 2,
        emails: 2,
        failed: 0,
      });

      const [forAlice] = to(mailer.sent, "alice");
      expect(to(mailer.sent, "alice")).toHaveLength(1);
      expect(forAlice?.subject).toBe("Your money may run short soon");
      const text = forAlice?.text ?? "";
      expect(text.indexOf(SHORT)).toBeGreaterThan(-1);
      expect(text.indexOf(SHORT)).toBeLessThan(text.indexOf(RECONNECT));
      expect(text.indexOf(RECONNECT)).toBeLessThan(text.indexOf(DUPLICATE));
      expect(text).not.toContain(PRICE);
      expect(text).toContain(APP);
      expect(text).toContain(`${APP}/settings`);
      expect(forAlice?.html).toContain(`href="${APP}/settings"`);
      expect(forAlice?.idempotencyKey).toMatch(/^warnings-[0-9a-f]{64}$/);

      const [forBob] = to(mailer.sent, "bob");
      expect(forBob?.subject).toBe("A subscription you cancelled charged you again");
      expect(forBob?.text).toContain(AFTER_CANCEL);

      for (const message of mailer.sent) {
        // A subject shows on a locked phone: no amount, no date, no merchant.
        expect(message.subject).not.toMatch(/\$|\d|Streamer/);
        expect(`${message.subject}${message.text}`).not.toMatch(/—|!/);
      }
    }));

  test("marks what it sent, so a second run sends nothing", () =>
    withRollback(async (tx) => {
      await household(tx);
      const mailer = memoryMailer();
      await sendWarnings({ db: tx, mailer, now: NOW(), appUrl: APP });
      expect(await sendWarnings({ db: tx, mailer, now: NOW(), appUrl: APP })).toEqual({
        users: 0,
        emails: 0,
        failed: 0,
      });
      expect(mailer.sent).toHaveLength(2);
    }));

  test("a send that fails leaves that user's warnings for the next run, and logs no detail", () =>
    withRollback(async (tx) => {
      await household(tx);
      const delivered = memoryMailer();
      const failing: Mailer = {
        transport: "memory",
        send: (message) =>
          message.to.startsWith("alice-")
            ? Promise.reject(new TypeError(`Refused ${message.to}: ${message.text}`))
            : delivered.send(message),
      };
      const logged: string[] = [];

      expect(
        await sendWarnings({
          db: tx,
          mailer: failing,
          now: NOW(),
          appUrl: APP,
          log: (line) => logged.push(line),
        }),
      ).toEqual({ users: 2, emails: 1, failed: 1 });
      expect(to(delivered.sent, "bob")).toHaveLength(1);
      expect(logged).toHaveLength(1);
      expect(logged[0]).toContain("TypeError");
      expect(logged[0]).not.toMatch(/alice|Refused|payday/);

      const retry = memoryMailer();
      expect(await sendWarnings({ db: tx, mailer: retry, now: NOW(), appUrl: APP })).toEqual({
        users: 1,
        emails: 1,
        failed: 0,
      });
      expect(to(retry.sent, "alice")[0]?.text).toContain(SHORT);
    }));

  test("with mail off, sends nothing and marks nothing", () =>
    withRollback(async (tx) => {
      await household(tx);
      const warned: string[] = [];
      expect(
        await sendWarnings({
          db: tx,
          mailer: offMailer((line) => warned.push(line)),
          now: NOW(),
          appUrl: APP,
        }),
      ).toEqual({ users: 0, emails: 0, failed: 0 });
      expect(warned).toEqual([]);

      const later = memoryMailer();
      await sendWarnings({ db: tx, mailer: later, now: NOW(), appUrl: APP });
      expect(later.sent).toHaveLength(2);
    }));

  test("leaves out users who have not confirmed their address", () =>
    withRollback(async (tx) => {
      const unconfirmed = await createTestUser(tx, "unconfirmed");
      await insertAlerts(tx, unconfirmed, [alert("shortfall", SHORT)]);
      const mailer = memoryMailer();
      await sendWarnings({ db: tx, mailer, now: NOW(), appUrl: APP });
      expect(to(mailer.sent, "unconfirmed")).toEqual([]);
    }));

  test("escapes each warning in the HTML", () =>
    withRollback(async (tx) => {
      const alice = await createTestUser(tx, "alice", { emailVerified: true });
      const markup = "Shop <b>&</b> Co charged $5.00 on 2026-12-01, after you marked it cancelled.";
      await insertAlerts(tx, alice, [alert("charged_after_cancel", markup)]);
      const mailer = memoryMailer();
      await sendWarnings({ db: tx, mailer, now: NOW(), appUrl: APP });
      const [message] = to(mailer.sent, "alice");
      expect(message?.text).toContain(markup);
      expect(message?.html).toContain("Shop &lt;b&gt;&amp;&lt;/b&gt; Co");
      expect(message?.html).not.toContain("<b>");
    }));
});

describe("warningsIdempotencyKey", () => {
  const at = new Date("2026-12-09T13:00:00Z");
  const later = new Date("2026-12-09T20:00:00Z");
  const w = (id: string, createdAt = at) => ({ id, createdAt });

  test("is the same for the same user and warnings in any order, and different otherwise", () => {
    const key = warningsIdempotencyKey("user-1", [w("a"), w("b")]);
    expect(warningsIdempotencyKey("user-1", [w("b"), w("a")])).toBe(key);
    expect(warningsIdempotencyKey("user-1", [w("a"), w("b"), w("c")])).not.toBe(key);
    expect(warningsIdempotencyKey("user-2", [w("a"), w("b")])).not.toBe(key);
    expect(key).not.toContain("user-1");
  });

  test("a warning that comes back after it was resolved is a new email", () => {
    // Re-raising keeps the alert's id and sets a new raised time.
    expect(warningsIdempotencyKey("user-1", [w("a", later)])).not.toBe(
      warningsIdempotencyKey("user-1", [w("a")]),
    );
  });
});
