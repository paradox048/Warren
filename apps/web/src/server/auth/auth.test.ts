import { findUserIdByEmail, type Db } from "@warren/db";
import { withRollback } from "@warren/db/testing";
import { describe, expect, test } from "vitest";
import { createAuth } from "./auth";

const BASE = "http://localhost:3000";
const SECRET = "test-secret-test-secret-test-secret-0123";
const PASSWORD = "correct horse battery";

const post = (path: string, body: unknown, cookie?: string) =>
  new Request(`${BASE}/api/auth${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: BASE, ...(cookie ? { cookie } : {}) },
    body: JSON.stringify(body),
  });

describe("sign-in", () => {
  test("a short secret is refused at start-up", () => {
    expect(() => createAuth({ db: {} as Db, secret: "short", baseUrl: BASE })).toThrow(
      "AUTH_SECRET",
    );
  });

  test("an invited user can sign in and gets a session; strangers cannot sign up", () =>
    withRollback(async (tx) => {
      const db = tx as unknown as Db;
      const email = `invited-${Date.now()}@example.test`;
      // What `pnpm user:create` does.
      await createAuth({ db, secret: SECRET, baseUrl: BASE, allowSignUp: true }).api.signUpEmail({
        body: { email, password: PASSWORD, name: "Invited" },
      });
      const userId = await findUserIdByEmail(tx, email);
      expect(userId).not.toBeNull();

      // What the running app does.
      const auth = createAuth({ db, secret: SECRET, baseUrl: BASE });

      const stranger = `stranger-${Date.now()}@example.test`;
      const signUp = await auth.handler(
        post("/sign-up/email", { email: stranger, password: PASSWORD, name: "Stranger" }),
      );
      expect(signUp.ok).toBe(false);
      expect(await findUserIdByEmail(tx, stranger)).toBeNull();

      const wrong = await auth.handler(
        post("/sign-in/email", { email, password: "not the password" }),
      );
      expect(wrong.status).toBe(401);
      expect(wrong.headers.get("set-cookie")).toBeNull();

      const signIn = await auth.handler(post("/sign-in/email", { email, password: PASSWORD }));
      expect(signIn.status).toBe(200);
      const setCookie = signIn.headers.get("set-cookie") ?? "";
      expect(setCookie).toMatch(/HttpOnly/i);
      expect(setCookie).toMatch(/SameSite=Lax/i);
      const cookie = setCookie.split(";")[0] as string;

      const session = await auth.api.getSession({ headers: new Headers({ cookie }) });
      expect(session?.user.id).toBe(userId);
      expect(await auth.api.getSession({ headers: new Headers() })).toBeNull();
      expect(
        await auth.api.getSession({ headers: new Headers({ cookie: `${cookie}tampered` }) }),
      ).toBeNull();

      const signOut = await auth.handler(post("/sign-out", {}, cookie));
      expect(signOut.status).toBe(200);
      expect(await auth.api.getSession({ headers: new Headers({ cookie }) })).toBeNull();
    }));
});
