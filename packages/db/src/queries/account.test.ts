import { eq } from "drizzle-orm";
import { describe, expect, test } from "vitest";
import { accounts, securityEvents, sessions, users } from "../schema";
import { createTestUser, withRollback } from "../testing/harness";
import {
  deleteUserById,
  exportUserData,
  listLiveConnections,
  listSecurityEvents,
  recordSecurityEvent,
} from "./account";
import { createAccount } from "./accounts";
import { createConnection, disconnectConnection } from "./connections";
import { createSetAside } from "./home";
import { insertNewTransactions } from "./transactions";
import { setEmailWarnings } from "./warnings";

describe("security events", () => {
  test("are listed newest first, at most the limit, and only the owner's", () =>
    withRollback(async (tx) => {
      const alice = await createTestUser(tx, "alice");
      const mallory = await createTestUser(tx, "mallory");
      for (let i = 0; i < 25; i++) {
        await recordSecurityEvent(tx, alice, {
          type: i % 2 ? "sign_in" : "sign_in_failed",
          ip: null,
          userAgent: "Firefox on Linux",
          at: new Date(Date.UTC(2026, 11, 1, 0, i)),
        });
      }
      await recordSecurityEvent(tx, mallory, { type: "sign_in", ip: "192.0.2.1", userAgent: null });

      const listed = await listSecurityEvents(tx, alice);
      expect(listed).toHaveLength(20);
      expect(listed[0]?.at.toISOString()).toBe("2026-12-01T00:24:00.000Z");
      expect(listed.every((e) => e.userAgent === "Firefox on Linux")).toBe(true);
      expect(await listSecurityEvents(tx, mallory, 5)).toHaveLength(1);
    }));

  test("leaves out a row whose type is not known, instead of failing the list", () =>
    withRollback(async (tx) => {
      const alice = await createTestUser(tx, "alice");
      await recordSecurityEvent(tx, alice, { type: "sign_in", ip: null, userAgent: null });
      await tx.insert(securityEvents).values({ userId: alice, type: "from_a_newer_version" });
      const listed = await listSecurityEvents(tx, alice);
      expect(listed.map((e) => e.type)).toEqual(["sign_in"]);
    }));
});

describe("export", () => {
  test("holds the user's own data and no tokens", () =>
    withRollback(async (tx) => {
      const alice = await createTestUser(tx, "alice");
      const mallory = await createTestUser(tx, "mallory");
      const account = await createAccount(tx, alice, {
        name: "Everyday",
        type: "chequing",
        currency: "CAD",
        balance: 12345,
      });
      await insertNewTransactions(tx, alice, account.id, [
        {
          date: "2026-11-05",
          amount: -1649,
          currency: "CAD",
          description: "STREAMING CO",
          merchant: "STREAMING CO",
          source: "import",
        },
      ]);
      await createSetAside(tx, alice, { amount: 5000, currency: "CAD" });
      await createAccount(tx, mallory, {
        name: "Not Alice's",
        type: "savings",
        currency: "CAD",
        balance: 1,
      });

      const data = await exportUserData(tx, alice);
      expect(data.user?.name).toBe("alice");
      expect(data.accounts.map((a) => a.name)).toEqual(["Everyday"]);
      expect(data.transactions).toHaveLength(1);
      expect(data.setAsides).toHaveLength(1);
      expect(data.preferences).toEqual({ emailWarnings: true });
      // Adding the account was her first; Mallory's is not in it.
      expect(data.funnelSteps.map((s) => s.step)).toEqual(["first_account"]);
      expect(JSON.stringify(data)).not.toContain("accessToken");

      await setEmailWarnings(tx, alice, false);
      expect((await exportUserData(tx, alice)).preferences).toEqual({ emailWarnings: false });
    }));
});

describe("deleting an account", () => {
  test("removes the user and everything under them, and nobody else's", () =>
    withRollback(async (tx) => {
      const alice = await createTestUser(tx, "alice");
      const mallory = await createTestUser(tx, "mallory");
      await createAccount(tx, alice, { name: "A", type: "chequing", currency: "CAD", balance: 1 });
      await createAccount(tx, mallory, {
        name: "M",
        type: "chequing",
        currency: "CAD",
        balance: 1,
      });
      await recordSecurityEvent(tx, alice, { type: "sign_in", ip: null, userAgent: null });
      await tx.insert(sessions).values({
        id: "s-alice",
        token: "t-alice",
        userId: alice,
        expiresAt: new Date(Date.UTC(2030, 0, 1)),
      });

      expect(await deleteUserById(tx, alice)).toBe(true);
      expect(await tx.select().from(users).where(eq(users.id, alice))).toEqual([]);
      expect(await tx.select().from(accounts).where(eq(accounts.userId, alice))).toEqual([]);
      expect(await tx.select().from(sessions).where(eq(sessions.userId, alice))).toEqual([]);
      expect(
        await tx.select().from(securityEvents).where(eq(securityEvents.userId, alice)),
      ).toEqual([]);
      expect(await tx.select().from(accounts).where(eq(accounts.userId, mallory))).toHaveLength(1);
      expect(await deleteUserById(tx, alice)).toBe(false);
    }));

  test("lists only connections that still hold a token", () =>
    withRollback(async (tx) => {
      const alice = await createTestUser(tx, "alice");
      const live = await createConnection(tx, alice, {
        provider: "plaid",
        institution: "Example Bank",
        providerItemId: "item-live",
        accessTokenEnc: "v1.x.y.z",
      });
      const gone = await createConnection(tx, alice, {
        provider: "plaid",
        institution: "Other Bank",
        providerItemId: "item-gone",
        accessTokenEnc: "v1.a.b.c",
      });
      await disconnectConnection(tx, alice, gone.id);
      expect((await listLiveConnections(tx, alice)).map((c) => c.id)).toEqual([live.id]);
    }));
});
