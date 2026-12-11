import { recordSecurityEvent } from "@warren/db";
import { describe, expect, test } from "vitest";
import * as exportRoute from "@/app/api/v1/me/export/route";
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
        expect(JSON.stringify(mine.body)).not.toMatch(/accessToken|token_enc|password/i);

        t.signInAs(t.mallory);
        const theirs = await t.call(exportRoute.GET, "GET", "/me/export");
        expect(theirs.body.user.email).toMatch(/^mallory-/);
        expect(theirs.body.accounts).toEqual([]);
        expect(theirs.body.transactions).toEqual([]);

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
