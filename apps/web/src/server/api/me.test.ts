import { recordSecurityEvent } from "@warren/db";
import { describe, expect, test } from "vitest";
import * as exportRoute from "@/app/api/v1/me/export/route";
import * as preferencesRoute from "@/app/api/v1/me/preferences/route";
import * as eventsRoute from "@/app/api/v1/me/security-events/route";
import { apiTest, NOW } from "../testing/api";

describe("download my data", () => {
  test(
    "is the signed-in user's own data, with no tokens",
    apiTest(
      async (t) => {
        const mine = await t.call(exportRoute.GET, "GET", "/me/export");
        expect(mine.status).toBe(200);
        expect(mine.body.format).toBe("warren-export-1");
        expect(mine.body.exportedAt).toBe(NOW.toISOString());
        expect(mine.body.user.email).toMatch(/^alice-/);
        expect(mine.body.accounts.length).toBeGreaterThan(0);
        expect(mine.body.transactions.length).toBeGreaterThan(0);
        expect(mine.body.recurringSeries.length).toBeGreaterThan(0);
        expect(Array.isArray(mine.body.holdings)).toBe(true);
        expect(Array.isArray(mine.body.setAsides)).toBe(true);
        expect(mine.body.preferences).toEqual({ emailWarnings: true });
        // The demo household's accounts made Alice's first account.
        expect(mine.body.funnelSteps.map((s: { step: string }) => s.step)).toEqual([
          "first_account",
        ]);
        expect(JSON.stringify(mine.body)).not.toMatch(/accessToken|token_enc|password/i);

        t.signInAs(t.mallory);
        const theirs = await t.call(exportRoute.GET, "GET", "/me/export");
        expect(theirs.body.user.email).toMatch(/^mallory-/);
        expect(theirs.body.accounts).toEqual([]);
        expect(theirs.body.transactions).toEqual([]);
        expect(theirs.body.funnelSteps).toEqual([]);

        t.signInAs(null);
        expect((await t.call(exportRoute.GET, "GET", "/me/export")).status).toBe(401);
      },
      { demo: true },
    ),
  );
});

describe("security events", () => {
  test(
    "lists the newest 20 of the user's own",
    apiTest(async (t) => {
      for (let i = 0; i < 22; i++) {
        await recordSecurityEvent(t.db, t.alice, {
          type: "sign_in",
          ip: null,
          userAgent: "Firefox on Windows",
          at: new Date(Date.UTC(2026, 11, 1, 0, i)),
        });
      }
      await recordSecurityEvent(t.db, t.mallory, {
        type: "sign_in_failed",
        ip: null,
        userAgent: null,
      });
      const listed = await t.call(eventsRoute.GET, "GET", "/me/security-events");
      expect(listed.status).toBe(200);
      expect(listed.body.events).toHaveLength(20);
      expect(listed.body.events[0]).toMatchObject({
        type: "sign_in",
        at: "2026-12-01T00:21:00.000Z",
        userAgent: "Firefox on Windows",
      });
    }),
  );
});

describe("preferences", () => {
  test(
    "warning emails are on until the user turns them off, and only for that user",
    apiTest(async (t) => {
      const path = "/me/preferences";
      expect(await t.call(preferencesRoute.GET, "GET", path)).toEqual({
        status: 200,
        body: { emailWarnings: true },
      });

      const off = await t.call(preferencesRoute.PUT, "PUT", path, {
        json: { emailWarnings: false },
      });
      expect(off).toEqual({ status: 200, body: { emailWarnings: false } });
      expect((await t.call(preferencesRoute.GET, "GET", path)).body).toEqual({
        emailWarnings: false,
      });
      expect((await t.call(exportRoute.GET, "GET", "/me/export")).body.preferences).toEqual({
        emailWarnings: false,
      });

      t.signInAs(t.mallory);
      expect((await t.call(preferencesRoute.GET, "GET", path)).body).toEqual({
        emailWarnings: true,
      });

      t.signInAs(t.alice);
      const on = await t.call(preferencesRoute.PUT, "PUT", path, { json: { emailWarnings: true } });
      expect(on.body).toEqual({ emailWarnings: true });
    }),
  );

  test(
    "a change must be a yes or no, sent from this site, by someone signed in",
    apiTest(async (t) => {
      const path = "/me/preferences";
      const wrong = await t.call(preferencesRoute.PUT, "PUT", path, {
        json: { emailWarnings: "no" },
      });
      expect(wrong).toMatchObject({ status: 400, body: { error: { code: "invalid_request" } } });

      const elsewhere = await t.call(preferencesRoute.PUT, "PUT", path, {
        json: { emailWarnings: false },
        headers: { origin: "https://evil.example" },
      });
      expect(elsewhere).toMatchObject({ status: 403, body: { error: { code: "forbidden" } } });
      expect((await t.call(preferencesRoute.GET, "GET", path)).body).toEqual({
        emailWarnings: true,
      });

      t.signInAs(null);
      const anonymous = await t.call(preferencesRoute.PUT, "PUT", path, {
        json: { emailWarnings: false },
      });
      expect(anonymous.status).toBe(401);
    }),
  );
});
