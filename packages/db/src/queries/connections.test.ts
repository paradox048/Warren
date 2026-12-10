import { describe, expect, test } from "vitest";
import type { Tx } from "../client";
import { createTestUser, withRollback } from "../testing/harness";
import { listAccounts, upsertProviderAccount } from "./accounts";
import { insertAlerts, listAlerts } from "./alerts";
import {
  createConnection,
  disconnectConnection,
  getConnectionByProviderItem,
  getConnectionForSync,
  ProviderItemTakenError,
  reconnect,
  recordSyncSuccess,
} from "./connections";
import {
  insertNewTransactions,
  listAllTransactions,
  type IncomingTransaction,
} from "./transactions";

const charge = (date: string, amount: number, providerId: string): IncomingTransaction => ({
  date,
  amount,
  currency: "CAD",
  description: "EXAMPLE SHOP",
  merchant: "EXAMPLE SHOP",
  source: "plaid",
  providerId,
});

/** What one sync of a bank with a chequing account and a card writes. */
async function sync(tx: Tx, userId: string, connectionId: string, ids: string) {
  const chequing = await upsertProviderAccount(tx, userId, connectionId, {
    providerAccountId: `${ids}-chq`,
    name: "Everyday Chequing",
    type: "chequing",
    currency: "CAD",
    balance: 250000,
  });
  const card = await upsertProviderAccount(tx, userId, connectionId, {
    providerAccountId: `${ids}-card`,
    name: "Example Card",
    type: "credit",
    currency: "CAD",
    balance: -80000,
  });
  const written = await insertNewTransactions(tx, userId, chequing.id, [
    charge("2026-11-03", -1200, `${ids}-t1`),
    charge("2026-11-03", -1200, `${ids}-t2`),
    charge("2026-11-10", -4500, `${ids}-t3`),
  ]);
  return { chequing, card, written };
}

describe("disconnecting", () => {
  test("resolves the alerts that asked the user to fix that connection, and no others", () =>
    withRollback(async (tx) => {
      const alice = await createTestUser(tx, "alice");
      const mallory = await createTestUser(tx, "mallory");
      const make = (userId: string, item: string) =>
        createConnection(tx, userId, {
          provider: "plaid",
          institution: "Example Bank",
          providerItemId: item,
          accessTokenEnc: "sealed",
        });
      const gone = await make(alice, "item-1");
      const kept = await make(alice, "item-2");
      const theirs = await make(mallory, "item-3");
      const trouble = (connectionId: string) => [
        {
          type: "needs_reconnect" as const,
          connectionId,
          dedupeKey: `needs_reconnect:${connectionId}:`,
          message: "A connection needs you to sign in again.",
        },
        {
          type: "connection_failing" as const,
          connectionId,
          dedupeKey: `connection_failing:${connectionId}:2026-12-09`,
          message: "A connection has failed three times in a row.",
        },
      ];
      await insertAlerts(tx, alice, [
        ...trouble(gone.id),
        ...trouble(kept.id),
        { type: "shortfall", dedupeKey: "shortfall:2026-12-12", message: "Short before pay." },
      ]);
      await insertAlerts(tx, mallory, trouble(theirs.id));

      // Another user's request disconnects nothing and resolves nothing.
      expect(await disconnectConnection(tx, mallory, gone.id)).toBe(false);
      expect(await listAlerts(tx, alice)).toHaveLength(5);

      expect(await disconnectConnection(tx, alice, gone.id)).toBe(true);
      const open = await listAlerts(tx, alice);
      expect(open.map((a) => [a.type, a.connectionId]).sort()).toEqual(
        [
          ["connection_failing", kept.id],
          ["needs_reconnect", kept.id],
          ["shortfall", null],
        ].sort(),
      );
      expect(await listAlerts(tx, alice, { includeResolved: true })).toHaveLength(5);
      expect(await listAlerts(tx, mallory)).toHaveLength(2);
    }));
});

describe("signing in again after a disconnect", () => {
  test("a new provider item is matched to the accounts and history already here", () =>
    withRollback(async (tx) => {
      const userId = await createTestUser(tx);
      const connection = await createConnection(tx, userId, {
        provider: "plaid",
        institution: "Example Bank",
        providerItemId: "item-old",
        accessTokenEnc: "sealed-old",
      });
      const before = await sync(tx, userId, connection.id, "old");
      await recordSyncSuccess(tx, userId, connection.id, "cursor-1");
      await disconnectConnection(tx, userId, connection.id);

      expect(await reconnect(tx, userId, connection.id, "sealed-new", "item-new")).toBe(true);
      expect(await getConnectionForSync(tx, userId, connection.id)).toMatchObject({
        providerItemId: "item-new",
        accessTokenEnc: "sealed-new",
        cursor: null,
        status: "healthy",
      });

      // The new item numbers every account and transaction afresh.
      const after = await sync(tx, userId, connection.id, "new");
      expect(after.chequing.id).toBe(before.chequing.id);
      expect(after.card.id).toBe(before.card.id);
      expect(after.written.inserted).toEqual([]);

      const accounts = await listAccounts(tx, userId);
      // Made in one transaction, the two share a creation time, so their order is not fixed.
      expect(accounts.map((a) => [a.name, a.balance]).sort()).toEqual([
        ["Everyday Chequing", 250000],
        ["Example Card", -80000],
      ]);
      const history = await listAllTransactions(tx, userId);
      expect(history.map((t) => t.providerId).sort()).toEqual(["new-t1", "new-t2", "new-t3"]);

      // And from then on the new ids are the ones recognised.
      const again = await sync(tx, userId, connection.id, "new");
      expect(again.written).toMatchObject({ inserted: [], updated: 3 });
      expect(await listAccounts(tx, userId)).toHaveLength(2);
    }));

  test("an account the institution did not have before is added, not merged into another", () =>
    withRollback(async (tx) => {
      const userId = await createTestUser(tx);
      const connection = await createConnection(tx, userId, {
        provider: "plaid",
        institution: "Example Bank",
        providerItemId: "item-old",
        accessTokenEnc: "sealed-old",
      });
      const before = await sync(tx, userId, connection.id, "old");
      await reconnect(tx, userId, connection.id, "sealed-new", "item-new");

      const savings = await upsertProviderAccount(tx, userId, connection.id, {
        providerAccountId: "new-sav",
        name: "Rainy Day Savings",
        type: "savings",
        currency: "CAD",
        balance: 100,
      });
      // Same type as a stored account but another name: a different account.
      const second = await upsertProviderAccount(tx, userId, connection.id, {
        providerAccountId: "new-chq-2",
        name: "Joint Chequing",
        type: "chequing",
        currency: "CAD",
        balance: 200,
      });
      expect([before.chequing.id, before.card.id]).not.toContain(savings.id);
      expect([before.chequing.id, before.card.id]).not.toContain(second.id);
      expect(await listAccounts(tx, userId)).toHaveLength(4);
    }));

  test("two stored accounts with one name are each claimed once", () =>
    withRollback(async (tx) => {
      const userId = await createTestUser(tx);
      const connection = await createConnection(tx, userId, {
        provider: "plaid",
        institution: "Example Bank",
        providerItemId: "item-old",
        accessTokenEnc: "sealed-old",
      });
      const twin = (providerAccountId: string) =>
        upsertProviderAccount(tx, userId, connection.id, {
          providerAccountId,
          name: "Savings",
          type: "savings",
          currency: "CAD",
          balance: 100,
        });
      const old = [await twin("old-a"), await twin("old-b")].map((a) => a.id);
      await reconnect(tx, userId, connection.id, "sealed-new", "item-new");
      const fresh = [await twin("new-a"), await twin("new-b")].map((a) => a.id);
      expect([...fresh].sort()).toEqual([...old].sort());
      expect(await listAccounts(tx, userId)).toHaveLength(2);
    }));

  test("the same provider item keeps its ids and its cursor", () =>
    withRollback(async (tx) => {
      const userId = await createTestUser(tx);
      const connection = await createConnection(tx, userId, {
        provider: "snaptrade",
        institution: "Example Brokerage",
        providerItemId: "auth-1",
        accessTokenEnc: "sealed-old",
      });
      await sync(tx, userId, connection.id, "old");
      await recordSyncSuccess(tx, userId, connection.id, "cursor-1");

      for (const item of ["auth-1", null, undefined]) {
        expect(await reconnect(tx, userId, connection.id, "sealed-new", item)).toBe(true);
      }
      expect(await getConnectionForSync(tx, userId, connection.id)).toMatchObject({
        providerItemId: "auth-1",
        cursor: "cursor-1",
        accessTokenEnc: "sealed-new",
      });
      expect((await listAllTransactions(tx, userId)).map((t) => t.providerId).sort()).toEqual([
        "old-t1",
        "old-t2",
        "old-t3",
      ]);
    }));

  test("another user's accounts and history are left alone", () =>
    withRollback(async (tx) => {
      const alice = await createTestUser(tx, "alice");
      const mallory = await createTestUser(tx, "mallory");
      const connection = await createConnection(tx, alice, {
        provider: "plaid",
        institution: "Example Bank",
        providerItemId: "item-old",
        accessTokenEnc: "sealed-old",
      });
      await sync(tx, alice, connection.id, "old");

      expect(await reconnect(tx, mallory, connection.id, "sealed-bad", "item-bad")).toBe(false);
      expect(await getConnectionForSync(tx, alice, connection.id)).toMatchObject({
        providerItemId: "item-old",
        accessTokenEnc: "sealed-old",
      });
      expect((await listAllTransactions(tx, alice)).every((t) => t.providerId !== null)).toBe(true);
    }));
});

describe("one connection per provider item", () => {
  test("a provider item already stored is refused without breaking the transaction", () =>
    withRollback(async (tx) => {
      const alice = await createTestUser(tx, "alice");
      const mallory = await createTestUser(tx, "mallory");
      const first = await createConnection(tx, alice, {
        provider: "snaptrade",
        institution: "Example Brokerage",
        providerItemId: "auth-1",
        accessTokenEnc: "sealed-1",
      });
      const input = {
        provider: "snaptrade" as const,
        institution: "Example Brokerage",
        providerItemId: "auth-1",
        accessTokenEnc: "sealed-2",
      };
      await expect(createConnection(tx, alice, input)).rejects.toBeInstanceOf(
        ProviderItemTakenError,
      );
      await expect(createConnection(tx, mallory, input)).rejects.toBeInstanceOf(
        ProviderItemTakenError,
      );

      // Moving a second connection onto the same item is refused and changes nothing.
      const second = await createConnection(tx, alice, { ...input, providerItemId: "auth-2" });
      await sync(tx, alice, second.id, "second");
      await expect(reconnect(tx, alice, second.id, "sealed-3", "auth-1")).rejects.toBeInstanceOf(
        ProviderItemTakenError,
      );
      expect(await getConnectionForSync(tx, alice, second.id)).toMatchObject({
        providerItemId: "auth-2",
        accessTokenEnc: "sealed-2",
      });
      expect((await listAccounts(tx, alice)).length).toBe(2);
      expect((await listAllTransactions(tx, alice)).every((t) => t.providerId !== null)).toBe(true);

      // The same item under another provider is a different thing.
      await createConnection(tx, alice, { ...input, provider: "plaid" });
      expect(await getConnectionForSync(tx, alice, first.id)).toMatchObject({
        accessTokenEnc: "sealed-1",
      });
    }));

  test("a user finds only their own connection by provider item", () =>
    withRollback(async (tx) => {
      const alice = await createTestUser(tx, "alice");
      const mallory = await createTestUser(tx, "mallory");
      const connection = await createConnection(tx, alice, {
        provider: "snaptrade",
        institution: "Example Brokerage",
        providerItemId: "auth-1",
        accessTokenEnc: "sealed-1",
      });
      expect((await getConnectionByProviderItem(tx, alice, "snaptrade", "auth-1"))?.id).toBe(
        connection.id,
      );
      expect(await getConnectionByProviderItem(tx, alice, "plaid", "auth-1")).toBeNull();
      expect(await getConnectionByProviderItem(tx, mallory, "snaptrade", "auth-1")).toBeNull();
    }));
});
