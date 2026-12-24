import { createHmac } from "node:crypto";
import {
  createConnection,
  encryptToken,
  findUserIdByEmail,
  listConnections,
  listFunnelSteps,
  listSecurityEvents,
  schema,
  saveProviderUser,
  type Db,
  type SecurityEventType,
} from "@warren/db";
import { withRollback } from "@warren/db/testing";
import { manualProvider, type ConnectionRef, type Provider } from "@warren/providers";
import { describe, expect, test } from "vitest";
import { memoryMailer, type MailMessage } from "../mail";
import { createAuth, type AuthPurpose } from "./auth";
import { deleteAccount } from "./delete-account";

const BASE = "http://localhost:3000";
const SECRET = "test-secret-test-secret-test-secret-0123";
const PASSWORD = "correct horse battery";
const NEW_PASSWORD = "a different horse entirely";
const KEY = Buffer.alloc(32, 7);

/** A browser's cookies, kept from one response to the next. */
class Browser {
  private readonly cookies = new Map<string, string>();
  constructor(
    private readonly auth: ReturnType<typeof createAuth>,
    private readonly userAgent = "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:140.0) Gecko/20100101 Firefox/140.0",
  ) {}

  get header(): string {
    return [...this.cookies].map(([name, value]) => `${name}=${value}`).join("; ");
  }

  hasSession(): boolean {
    return [...this.cookies.keys()].some((name) => name.endsWith("session_token"));
  }

  async call(method: "GET" | "POST", path: string, body?: unknown) {
    const response = await this.auth.handler(
      new Request(`${BASE}/api/auth${path}`, {
        method,
        headers: {
          origin: BASE,
          "user-agent": this.userAgent,
          ...(body === undefined ? {} : { "content-type": "application/json" }),
          ...(this.cookies.size ? { cookie: this.header } : {}),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    );
    for (const line of response.headers.getSetCookie()) {
      const [pair = "", ...attributes] = line.split(";");
      const at = pair.indexOf("=");
      const name = pair.slice(0, at).trim();
      const value = pair.slice(at + 1);
      const expired = attributes.some((a) => /^\s*max-age=0\s*$/i.test(a)) || value === "";
      if (expired) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
    const text = await response.text();
    return { status: response.status, body: text ? (JSON.parse(text) as unknown) : null };
  }

  async userId(): Promise<string | null> {
    const session = await this.auth.api.getSession({
      headers: new Headers({ cookie: this.header }),
    });
    return session?.user.id ?? null;
  }
}

const tokenIn = (message: MailMessage | undefined) => {
  const match = message?.text.match(/token=([^\s&]+)/);
  if (!match?.[1]) throw new Error(`No link in ${message?.subject ?? "a missing message"}`);
  return decodeURIComponent(match[1]);
};

/** RFC 6238: what an authenticator app shows for `base32` now. */
function totp(base32: string, at = Date.now()): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const bits = [...base32.replace(/=+$/, "").toUpperCase()]
    .map((c) => alphabet.indexOf(c).toString(2).padStart(5, "0"))
    .join("");
  const key = Buffer.from((bits.match(/.{8}/g) ?? []).map((byte) => parseInt(byte, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 30_000)));
  const hash = createHmac("sha1", key).update(counter).digest();
  const offset = (hash.at(-1) ?? 0) & 15;
  return String((hash.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}

interface World {
  readonly db: Db;
  readonly mail: ReturnType<typeof memoryMailer>;
  readonly auth: ReturnType<typeof createAuth>;
  readonly removed: string[];
  /** A user made the way `pnpm user:create` makes one. */
  invite(email: string): Promise<string>;
  events(userId: string): Promise<SecurityEventType[]>;
}

function world(
  fn: (w: World) => Promise<void>,
  options: { allowSignUp?: boolean; rateLimit?: boolean; providerFails?: boolean } = {},
) {
  return () =>
    withRollback(async (tx) => {
      const db = tx as unknown as Db;
      const mail = memoryMailer();
      const removed: string[] = [];
      const fakePlaid: Provider & { remove(ref: ConnectionRef): Promise<void> } = {
        ...manualProvider,
        id: "plaid",
        remove: async (ref) => {
          if (options.providerFails) throw new Error("unreachable");
          removed.push(ref.accessToken ?? "");
        },
      };
      const purpose: AuthPurpose = {
        kind: "app",
        allowSignUp: options.allowSignUp ?? true,
        mailer: mail,
        rateLimit: options.rateLimit ?? false,
        deleteAccount: (userId) =>
          deleteAccount(
            { db, providerFor: (s) => (s === "plaid" ? fakePlaid : null), tokenKey: () => KEY },
            userId,
          ),
      };
      const auth = createAuth({ db, secret: SECRET, baseUrl: BASE, purpose });
      const script = createAuth({ db, secret: SECRET, baseUrl: BASE, purpose: { kind: "script" } });
      await fn({
        db,
        mail,
        auth,
        removed,
        invite: async (email) => {
          await script.api.signUpEmail({ body: { email, password: PASSWORD, name: "Invited" } });
          const id = await findUserIdByEmail(tx, email);
          if (!id) throw new Error("not created");
          return id;
        },
        events: async (userId) => (await listSecurityEvents(tx, userId)).map((e) => e.type),
      });
    });
}

const unique = (label: string) =>
  `${label}-${Date.now()}-${Math.random().toString(36).slice(2)}@warren.test`;

describe("start-up", () => {
  test("a short secret is refused", () => {
    expect(() =>
      createAuth({ db: {} as Db, secret: "short", baseUrl: BASE, purpose: { kind: "script" } }),
    ).toThrow("AUTH_SECRET");
  });
});

describe("sign-in", () => {
  test(
    "a user made by a script can sign in at once; the cookie is httpOnly and lax",
    world(async ({ auth, invite, events }) => {
      const email = unique("invited");
      const userId = await invite(email);
      const browser = new Browser(auth);

      const wrong = await browser.call("POST", "/sign-in/email", {
        email,
        password: "not it at all",
      });
      expect(wrong.status).toBe(401);
      expect(browser.hasSession()).toBe(false);

      const response = await auth.handler(
        new Request(`${BASE}/api/auth/sign-in/email`, {
          method: "POST",
          headers: { "content-type": "application/json", origin: BASE },
          body: JSON.stringify({ email, password: PASSWORD }),
        }),
      );
      expect(response.status).toBe(200);
      const setCookie = response.headers.get("set-cookie") ?? "";
      expect(setCookie).toMatch(/HttpOnly/i);
      expect(setCookie).toMatch(/SameSite=Lax/i);
      expect(setCookie).not.toMatch(/Secure/i);
      await expect.poll(() => events(userId)).toContain("sign_in_failed");
      expect((await events(userId)).sort()).toEqual(["sign_in", "sign_in_failed"]);
    }),
  );

  test(
    "a wrong password is answered before the failure is recorded",
    world(async ({ auth, invite, events }) => {
      const email = unique("timing");
      const userId = await invite(email);
      const reply = await new Browser(auth).call("POST", "/sign-in/email", {
        email,
        password: "not it at all",
      });
      expect(reply.status).toBe(401);
      // The test's queries run one after another on one connection, so this read lands
      // before the write the reply did not wait for.
      expect(await events(userId)).toEqual([]);
      await expect.poll(() => events(userId)).toEqual(["sign_in_failed"]);
    }),
  );

  test(
    "a wrong password for an unknown address records nothing and answers like a known one",
    world(async ({ auth, db }) => {
      const browser = new Browser(auth);
      const reply = await browser.call("POST", "/sign-in/email", {
        email: unique("nobody"),
        password: "whatever whatever",
      });
      expect(reply.status).toBe(401);
      expect(await db.select().from(schema.securityEvents)).toEqual([]);
    }),
  );
});

describe("sign-up", () => {
  test(
    "is refused when turned off, and creates nobody",
    world(
      async ({ auth, db }) => {
        const email = unique("stranger");
        const reply = await new Browser(auth).call("POST", "/sign-up/email", {
          email,
          password: PASSWORD,
          name: "Stranger",
        });
        expect(reply.status).toBe(400);
        expect(await findUserIdByEmail(db, email)).toBeNull();
        expect(await new Browser(auth).call("GET", "/account/sign-up-status")).toEqual({
          status: 200,
          body: { allowed: false },
        });
      },
      { allowSignUp: false },
    ),
  );

  test(
    "gives no session until the address is confirmed by the emailed link",
    world(async ({ auth, mail, db }) => {
      const email = unique("new");
      const browser = new Browser(auth);
      const signUp = await browser.call("POST", "/sign-up/email", {
        email,
        password: PASSWORD,
        name: "New Person",
      });
      expect(signUp.status).toBe(200);
      expect(browser.hasSession()).toBe(false);

      const early = await browser.call("POST", "/sign-in/email", { email, password: PASSWORD });
      expect(early.status).toBe(403);
      expect(browser.hasSession()).toBe(false);
      const userId = await findUserIdByEmail(db, email);
      expect(userId).not.toBeNull();

      // One link on sign-up, another for the early sign-in. Either works.
      const links = mail.sent.filter((m) => m.to === email && /Confirm/.test(m.subject));
      expect(links).toHaveLength(2);
      expect(links[0]?.text).toContain(`${BASE}/verify-email?token=`);
      expect((await browser.call("GET", `/verify-email?token=${tokenIn(links[0])}`)).status).toBe(
        200,
      );

      const signIn = await browser.call("POST", "/sign-in/email", { email, password: PASSWORD });
      expect(signIn.status).toBe(200);
      expect(await browser.userId()).toBe(userId);
    }),
  );

  test(
    "counts a sign-up and its confirmation in the funnel, and not a user made by a script",
    world(async ({ auth, mail, db, invite }) => {
      const email = unique("counted");
      const browser = new Browser(auth);
      await browser.call("POST", "/sign-up/email", { email, password: PASSWORD, name: "Counted" });
      const userId = await findUserIdByEmail(db, email);
      if (!userId) throw new Error("not created");
      const steps = async () => (await listFunnelSteps(db, userId)).map((s) => s.step).sort();
      expect(await steps()).toEqual(["signed_up"]);

      const link = mail.sent.find((m) => m.to === email && /Confirm/.test(m.subject));
      expect((await browser.call("GET", `/verify-email?token=${tokenIn(link)}`)).status).toBe(200);
      expect(await steps()).toEqual(["email_confirmed", "signed_up"]);

      const invited = await invite(unique("invited"));
      expect(await listFunnelSteps(db, invited)).toEqual([]);
    }),
  );

  test(
    "answers the same whether or not the address already has an account",
    world(async ({ auth, invite, mail }) => {
      const taken = unique("taken");
      await invite(taken);
      const fresh = unique("fresh");
      const shape = (body: unknown) =>
        JSON.stringify(body, (key, value: unknown) =>
          ["id", "email", "createdAt", "updatedAt"].includes(key) ? "*" : value,
        );

      const a = await new Browser(auth).call("POST", "/sign-up/email", {
        email: taken,
        password: PASSWORD,
        name: "Someone",
      });
      const b = await new Browser(auth).call("POST", "/sign-up/email", {
        email: fresh,
        password: PASSWORD,
        name: "Someone",
      });
      expect([a.status, shape(a.body)]).toEqual([b.status, shape(b.body)]);
      // Only the new address is sent a link.
      expect(mail.sent.map((m) => m.to)).toEqual([fresh]);
    }),
  );
});

describe("passwords", () => {
  test(
    "forgot password answers the same for any address; the reset signs out every session",
    world(async ({ auth, invite, mail, events }) => {
      const email = unique("forgetful");
      const userId = await invite(email);
      const laptop = new Browser(auth);
      await laptop.call("POST", "/sign-in/email", { email, password: PASSWORD });
      expect(await laptop.userId()).toBe(userId);

      const known = await new Browser(auth).call("POST", "/request-password-reset", { email });
      const unknown = await new Browser(auth).call("POST", "/request-password-reset", {
        email: unique("nobody"),
      });
      expect(known).toEqual(unknown);
      expect(mail.sent).toHaveLength(1);
      expect(mail.sent[0]?.text).toContain(`${BASE}/reset-password?token=`);

      const reset = await new Browser(auth).call("POST", "/reset-password", {
        token: tokenIn(mail.sent[0]),
        newPassword: NEW_PASSWORD,
      });
      expect(reset.status).toBe(200);
      expect(await laptop.userId()).toBeNull();
      expect(mail.sent.at(-1)?.subject).toBe("Your Warren password was changed");

      const again = await new Browser(auth).call("POST", "/reset-password", {
        token: tokenIn(mail.sent[0]),
        newPassword: "and yet another one",
      });
      expect(again.status).toBe(400);
      const signIn = new Browser(auth);
      await signIn.call("POST", "/sign-in/email", { email, password: NEW_PASSWORD });
      expect(await signIn.userId()).toBe(userId);
      expect(await events(userId)).toEqual(["sign_in", "password_reset", "sign_in"]);
    }),
  );

  test(
    "changing the password asks for the current one and signs out other devices",
    world(async ({ auth, invite, mail, events }) => {
      const email = unique("changer");
      const userId = await invite(email);
      const here = new Browser(auth);
      const there = new Browser(auth);
      await here.call("POST", "/sign-in/email", { email, password: PASSWORD });
      await there.call("POST", "/sign-in/email", { email, password: PASSWORD });

      const wrong = await here.call("POST", "/change-password", {
        currentPassword: "not the password",
        newPassword: NEW_PASSWORD,
        revokeOtherSessions: true,
      });
      expect(wrong.status).toBe(400);
      expect(await there.userId()).toBe(userId);

      const changed = await here.call("POST", "/change-password", {
        currentPassword: PASSWORD,
        newPassword: NEW_PASSWORD,
        revokeOtherSessions: true,
      });
      expect(changed.status).toBe(200);
      expect(await here.userId()).toBe(userId);
      expect(await there.userId()).toBeNull();
      expect(mail.sent.map((m) => m.subject)).toEqual(["Your Warren password was changed"]);
      expect((await events(userId))[0]).toBe("password_changed");
    }),
  );
});

describe("sessions", () => {
  test(
    "lists devices without tokens, revokes one, and signs out everywhere else",
    world(async ({ auth, invite, events }) => {
      const email = unique("devices");
      const userId = await invite(email);
      const here = new Browser(auth);
      const phone = new Browser(
        auth,
        "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
      );
      const third = new Browser(auth);
      for (const b of [here, phone, third]) {
        await b.call("POST", "/sign-in/email", { email, password: PASSWORD });
      }

      const listed = await here.call("GET", "/account/sessions");
      const sessions = (
        listed.body as { sessions: { id: string; device: string; current: boolean }[] }
      ).sessions;
      expect(sessions).toHaveLength(3);
      expect(sessions.filter((s) => s.current)).toHaveLength(1);
      expect(sessions.map((s) => s.device).sort()).toEqual([
        "Firefox on Windows",
        "Firefox on Windows",
        "Safari on iPhone",
      ]);
      expect(JSON.stringify(listed.body)).not.toMatch(/token/i);

      const mine = sessions.find((s) => s.current);
      expect((await here.call("POST", "/account/sessions/revoke", { id: mine?.id })).status).toBe(
        400,
      );
      const phoneSession = sessions.find((s) => s.device === "Safari on iPhone");
      expect(
        (await here.call("POST", "/account/sessions/revoke", { id: phoneSession?.id })).status,
      ).toBe(200);
      expect(await phone.userId()).toBeNull();
      expect(await third.userId()).toBe(userId);

      expect(await here.call("POST", "/account/sessions/revoke-others")).toMatchObject({
        status: 200,
        body: { revoked: 1 },
      });
      expect(await third.userId()).toBeNull();
      expect(await here.userId()).toBe(userId);
      expect((await events(userId)).slice(0, 2)).toEqual([
        "other_sessions_revoked",
        "session_revoked",
      ]);
    }),
  );

  test(
    "Better Auth's own sign-out routes are off, since they write no security log",
    world(async ({ auth, invite }) => {
      const email = unique("builtin");
      const userId = await invite(email);
      const here = new Browser(auth);
      const other = new Browser(auth);
      for (const b of [here, other]) {
        await b.call("POST", "/sign-in/email", { email, password: PASSWORD });
      }
      for (const path of ["/revoke-session", "/revoke-sessions", "/revoke-other-sessions"]) {
        const response = await auth.handler(
          new Request(`${BASE}/api/auth${path}`, {
            method: "POST",
            headers: { origin: BASE, "content-type": "application/json", cookie: here.header },
            body: JSON.stringify({ token: "anything" }),
          }),
        );
        expect(response.status).toBe(404);
      }
      expect(await other.userId()).toBe(userId);
      expect(await here.userId()).toBe(userId);
    }),
  );

  test(
    "another user's session cannot be revoked",
    world(async ({ auth, invite }) => {
      const alice = new Browser(auth);
      const mallory = new Browser(auth);
      const aliceEmail = unique("alice");
      const malloryEmail = unique("mallory");
      await invite(aliceEmail);
      await invite(malloryEmail);
      await alice.call("POST", "/sign-in/email", { email: aliceEmail, password: PASSWORD });
      await mallory.call("POST", "/sign-in/email", { email: malloryEmail, password: PASSWORD });
      const aliceSessions = (
        (await alice.call("GET", "/account/sessions")).body as { sessions: { id: string }[] }
      ).sessions;
      const reply = await mallory.call("POST", "/account/sessions/revoke", {
        id: aliceSessions[0]?.id,
      });
      expect(reply.status).toBe(404);
      expect(await alice.userId()).not.toBeNull();
    }),
  );
});

describe("two-step sign-in", () => {
  test(
    "is turned on with a confirmed code, then asked for at sign-in, then turned off",
    world(async ({ auth, invite, events }) => {
      const email = unique("twostep");
      const userId = await invite(email);
      const browser = new Browser(auth);
      await browser.call("POST", "/sign-in/email", { email, password: PASSWORD });

      const enable = await browser.call("POST", "/two-factor/enable", { password: PASSWORD });
      expect(enable.status).toBe(200);
      const { totpURI, backupCodes } = enable.body as { totpURI: string; backupCodes: string[] };
      const secret = new URL(totpURI).searchParams.get("secret") ?? "";
      expect(backupCodes).toHaveLength(10);
      // Not on until a code proves the app has the key.
      expect(await events(userId)).not.toContain("two_factor_enabled");
      expect(
        (await browser.call("POST", "/two-factor/verify-totp", { code: totp(secret) })).status,
      ).toBe(200);
      expect(await events(userId)).toContain("two_factor_enabled");

      // Signing in now stops after the password.
      const next = new Browser(auth);
      const first = await next.call("POST", "/sign-in/email", { email, password: PASSWORD });
      expect(first.body).toMatchObject({ twoFactorRedirect: true });
      expect(await next.userId()).toBeNull();
      expect((await next.call("POST", "/two-factor/verify-totp", { code: "000000" })).status).toBe(
        401,
      );
      const second = await next.call("POST", "/two-factor/verify-backup-code", {
        code: backupCodes[0],
      });
      expect(second.status).toBe(200);
      expect(await next.userId()).toBe(userId);

      // A used backup code does not work twice.
      const later = new Browser(auth);
      await later.call("POST", "/sign-in/email", { email, password: PASSWORD });
      expect(
        (await later.call("POST", "/two-factor/verify-backup-code", { code: backupCodes[0] }))
          .status,
      ).toBe(401);

      expect(
        (await browser.call("POST", "/two-factor/disable", { password: "wrong one" })).status,
      ).toBe(400);
      expect(
        (await browser.call("POST", "/two-factor/disable", { password: PASSWORD })).status,
      ).toBe(200);
      const types = await events(userId);
      expect(types[0]).toBe("two_factor_disabled");
      expect(types.filter((t) => t === "sign_in")).toHaveLength(2);
    }),
  );

  test(
    "cannot be changed from a session signed in more than an hour ago",
    world(async ({ auth, invite, db }) => {
      const email = unique("stale");
      const userId = await invite(email);
      const browser = new Browser(auth);
      await browser.call("POST", "/sign-in/email", { email, password: PASSWORD });
      // Inside this test's transaction the only sessions are this user's.
      await db
        .update(schema.sessions)
        .set({ createdAt: new Date(Date.now() - 2 * 60 * 60 * 1000) });
      for (const path of [
        "/two-factor/enable",
        "/two-factor/disable",
        "/two-factor/generate-backup-codes",
        "/two-factor/get-totp-uri",
      ]) {
        const reply = await browser.call("POST", path, { password: PASSWORD });
        expect(reply).toMatchObject({ status: 403, body: { code: "SESSION_NOT_FRESH" } });
      }
      const deletion = await browser.call("POST", "/account/delete", {
        password: PASSWORD,
        confirm: "DELETE",
      });
      expect(deletion).toMatchObject({ status: 403, body: { code: "SESSION_NOT_FRESH" } });
      expect(await findUserIdByEmail(db, email)).toBe(userId);
    }),
  );
});

describe("deleting an account", () => {
  test(
    "needs the word DELETE and the password, ends connections first, then removes everything",
    world(async ({ auth, invite, db, removed }) => {
      const email = unique("leaving");
      const userId = await invite(email);
      await createConnection(db, userId, {
        provider: "plaid",
        institution: "Example Bank",
        providerItemId: "item-1",
        accessTokenEnc: encryptToken("access-sandbox-1", KEY),
      });
      await createConnection(db, userId, {
        provider: "snaptrade",
        institution: "Example Brokerage",
        providerItemId: "auth-1",
        accessTokenEnc: encryptToken("snap-secret", KEY),
      });
      await saveProviderUser(db, userId, "snaptrade", "warren-x", encryptToken("s", KEY));
      const browser = new Browser(auth);
      await browser.call("POST", "/sign-in/email", { email, password: PASSWORD });

      expect(
        await browser.call("POST", "/account/delete", { password: PASSWORD, confirm: "delete" }),
      ).toMatchObject({ status: 400, body: { code: "CONFIRMATION_REQUIRED" } });
      expect(
        await browser.call("POST", "/account/delete", { password: "nope nope", confirm: "DELETE" }),
      ).toMatchObject({ status: 400, body: { code: "INVALID_PASSWORD" } });
      expect(await findUserIdByEmail(db, email)).toBe(userId);

      const reply = await browser.call("POST", "/account/delete", {
        password: PASSWORD,
        confirm: "DELETE",
      });
      expect(reply.status).toBe(200);
      const report = reply.body as { removedAtProvider: string[]; notRemoved: string[] };
      expect(report.removedAtProvider).toEqual(["Example Bank"]);
      expect(removed).toEqual(["access-sandbox-1"]);
      // No SnapTrade keys in this test, and SnapTrade's own user record is never removed.
      expect(report.notRemoved).toHaveLength(2);
      expect(report.notRemoved[0]).toMatch(/^Example Brokerage: /);
      expect(report.notRemoved[1]).toMatch(/^SnapTrade: /);

      expect(await findUserIdByEmail(db, email)).toBeNull();
      expect(browser.hasSession()).toBe(false);
      expect(await listConnections(db, userId)).toEqual([]);
      const left = await db.select().from(schema.securityEvents);
      expect(left.map((e) => [e.userId, e.type])).toContainEqual([null, "account_deleted"]);
      expect(left.filter((e) => e.userId === userId)).toEqual([]);
    }),
  );

  test(
    "goes ahead when an institution cannot be reached, and says so",
    world(
      async ({ auth, invite, db }) => {
        const email = unique("unreachable");
        const userId = await invite(email);
        await createConnection(db, userId, {
          provider: "plaid",
          institution: "Example Bank",
          providerItemId: "item-2",
          accessTokenEnc: encryptToken("access-sandbox-2", KEY),
        });
        const browser = new Browser(auth);
        await browser.call("POST", "/sign-in/email", { email, password: PASSWORD });
        const reply = await browser.call("POST", "/account/delete", {
          password: PASSWORD,
          confirm: "DELETE",
        });
        expect(reply).toMatchObject({ status: 200, body: { removedAtProvider: [] } });
        expect((reply.body as { notRemoved: string[] }).notRemoved[0]).toMatch(
          /^Example Bank: the institution could not be reached/,
        );
        expect(await findUserIdByEmail(db, email)).toBeNull();
      },
      { providerFails: true },
    ),
  );

  test(
    "goes ahead when this server cannot read its stored tokens, and says that instead",
    world(async ({ invite, db }) => {
      const removed: string[] = [];
      const plaid = {
        ...manualProvider,
        id: "plaid" as const,
        remove: async (ref: ConnectionRef) => {
          removed.push(ref.accessToken ?? "");
        },
      };
      const unreadable = {
        removedAtProvider: [],
        notRemoved: [
          "This server cannot read its stored connection tokens, so it could not end them. Remove Warren's access at each institution yourself: Example Bank.",
        ],
      };
      const cases = [
        {
          tokenKey: () => {
            throw new Error("TOKEN_ENCRYPTION_KEY is not set");
          },
          expected: unreadable,
        },
        { tokenKey: () => Buffer.alloc(32, 9), expected: unreadable },
        { tokenKey: () => KEY, expected: { removedAtProvider: ["Example Bank"], notRemoved: [] } },
      ];
      for (const [i, { tokenKey, expected }] of cases.entries()) {
        const email = unique("tokens");
        const userId = await invite(email);
        await createConnection(db, userId, {
          provider: "plaid",
          institution: "Example Bank",
          providerItemId: `item-tokens-${i}`,
          accessTokenEnc: encryptToken("access-sandbox-3", KEY),
        });
        const report = await deleteAccount({ db, providerFor: () => plaid, tokenKey }, userId);
        expect(report).toEqual(expected);
        expect(await findUserIdByEmail(db, email)).toBeNull();
      }
      expect(removed).toEqual(["access-sandbox-3"]);
    }),
  );
});

describe("rate limits", () => {
  test(
    "a sixth sign-in attempt within a minute is refused",
    world(
      async ({ auth, invite }) => {
        const email = unique("hammer");
        await invite(email);
        const browser = new Browser(auth);
        const statuses: number[] = [];
        for (let i = 0; i < 6; i++) {
          statuses.push(
            (await browser.call("POST", "/sign-in/email", { email, password: "wrong wrong wrong" }))
              .status,
          );
        }
        expect(statuses).toEqual([401, 401, 401, 401, 401, 429]);
      },
      { rateLimit: true },
    ),
  );
});
