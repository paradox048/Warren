import {
  createAccount,
  createConnection,
  decryptToken,
  encryptToken,
  getConnectionForSync,
  insertAlerts,
  listAccounts,
  listAlerts,
  listConnections,
  recordSyncFailure,
  recordSyncSuccess,
} from "@warren/db";
import { FakeProvider, ProviderError, type ConnectionRef, type Provider } from "@warren/providers";
import { afterEach, describe, expect, test } from "vitest";
import * as importRoute from "@/app/api/v1/accounts/[id]/import/route";
import * as connectionRoute from "@/app/api/v1/connections/[id]/route";
import * as beginRoute from "@/app/api/v1/connections/begin/route";
import * as completeRoute from "@/app/api/v1/connections/complete/route";
import * as connectionsRoute from "@/app/api/v1/connections/route";
import * as todayRoute from "@/app/api/v1/today/route";
import { setProvidersForTests } from "../providers";
import { apiTest, TODAY } from "../testing/api";
import { webhookRoute } from "./webhook";

const KEY = Buffer.alloc(32, 7);

/** A bank adapter that records what it was asked and answers from a script. */
function scripted(
  overrides: Partial<Provider> & { remove?: (ref: ConnectionRef) => Promise<void> } = {},
) {
  const seen: {
    begin: (ConnectionRef | undefined)[];
    complete: unknown[];
    removed: ConnectionRef[];
  } = {
    begin: [],
    complete: [],
    removed: [],
  };
  const base = new FakeProvider("plaid");
  const provider = {
    id: "plaid" as const,
    beginConnect: (_userId: string, existing?: ConnectionRef) => {
      seen.begin.push(existing);
      return Promise.resolve({ kind: "link_token" as const, value: "link-test" });
    },
    completeConnect: (_userId: string, payload: unknown) => {
      seen.complete.push(payload);
      return Promise.resolve({
        institution: "Maple Bank",
        providerItemId: "item-1",
        accessToken: "access-test-1",
      });
    },
    fetchAccounts: base.fetchAccounts.bind(base),
    fetchActivity: base.fetchActivity.bind(base),
    remove: (ref: ConnectionRef) => {
      seen.removed.push(ref);
      return Promise.resolve();
    },
    ...overrides,
  };
  setProvidersForTests({ plaid: provider, snaptrade: null });
  return seen;
}

afterEach(() => setProvidersForTests({ plaid: null, snaptrade: null }));

describe("connecting an institution", () => {
  test(
    "the list says which kinds can be connected here",
    apiTest(async (t) => {
      expect((await t.call(connectionsRoute.GET, "GET", "/connections")).body.available).toEqual(
        [],
      );
      scripted();
      expect((await t.call(connectionsRoute.GET, "GET", "/connections")).body.available).toEqual([
        "plaid",
      ]);
    }),
  );

  test(
    "a new connection: the token is sealed, never returned, and a sync is queued",
    apiTest(async (t) => {
      const seen = scripted();
      const begin = await t.call(beginRoute.POST, "POST", "/connections/begin", {
        json: { provider: "plaid" },
      });
      expect(begin).toEqual({
        status: 200,
        body: { session: { kind: "link_token", value: "link-test" } },
      });
      expect(seen.begin).toEqual([undefined]);

      const done = await t.call(completeRoute.POST, "POST", "/connections/complete", {
        json: {
          provider: "plaid",
          payload: { publicToken: "public-test", institution: "Maple Bank" },
        },
      });
      expect(done.status).toBe(201);
      expect(done.body.connection).toMatchObject({
        provider: "plaid",
        institution: "Maple Bank",
        status: "healthy",
      });
      expect(JSON.stringify(done.body)).not.toContain("access-test-1");

      const id = done.body.connection.id as string;
      const stored = await getConnectionForSync(t.db, t.alice, id);
      expect(stored?.providerItemId).toBe("item-1");
      expect(stored?.accessTokenEnc).not.toContain("access-test-1");
      expect(decryptToken(stored?.accessTokenEnc as string, KEY)).toBe("access-test-1");
      expect(t.queued).toEqual([{ userId: t.alice, connectionId: id }]);
    }),
  );

  test(
    "a sign-in that hands back nothing does not create a connection",
    apiTest(async (t) => {
      scripted({
        completeConnect: () =>
          Promise.resolve({ institution: "", providerItemId: null, accessToken: null }),
      });
      const done = await t.call(completeRoute.POST, "POST", "/connections/complete", {
        json: { provider: "plaid", payload: {} },
      });
      expect(done).toMatchObject({ status: 400, body: { error: { code: "invalid_request" } } });
      expect(await listConnections(t.db, t.alice)).toEqual([]);
    }),
  );

  test(
    "signing in again hands the adapter the saved token and repairs the same connection",
    apiTest(async (t) => {
      const seen = scripted({
        completeConnect: () =>
          Promise.resolve({ institution: "", providerItemId: null, accessToken: null }),
      });
      const { encryptToken } = await import("@warren/db");
      const connection = await createConnection(t.db, t.alice, {
        provider: "plaid",
        institution: "Maple Bank",
        providerItemId: "item-1",
        accessTokenEnc: encryptToken("access-old", KEY),
      });
      await t.call(beginRoute.POST, "POST", "/connections/begin", {
        json: { provider: "plaid", connectionId: connection.id },
      });
      expect(seen.begin).toEqual([
        { connectionId: connection.id, providerItemId: "item-1", accessToken: "access-old" },
      ]);

      const done = await t.call(completeRoute.POST, "POST", "/connections/complete", {
        json: { provider: "plaid", connectionId: connection.id, payload: {} },
      });
      expect(done.status).toBe(201);
      expect(await listConnections(t.db, t.alice)).toHaveLength(1);
      // The saved token is untouched and a sync is queued to prove the sign-in works.
      expect(
        decryptToken(
          (await getConnectionForSync(t.db, t.alice, connection.id))?.accessTokenEnc as string,
          KEY,
        ),
      ).toBe("access-old");
      expect(t.queued).toEqual([{ userId: t.alice, connectionId: connection.id }]);
    }),
  );

  test(
    "signing in again to a connection whose token this server cannot read starts afresh",
    apiTest(async (t) => {
      const seen = scripted();
      const connection = await createConnection(t.db, t.alice, {
        provider: "plaid",
        institution: "Maple Bank",
        providerItemId: "item-old",
        accessTokenEnc: encryptToken("access-old", Buffer.alloc(32, 9)),
      });
      const begin = await t.call(beginRoute.POST, "POST", "/connections/begin", {
        json: { provider: "plaid", connectionId: connection.id },
      });
      expect(begin.status).toBe(200);
      expect(seen.begin).toEqual([
        { connectionId: connection.id, providerItemId: "item-old", accessToken: null },
      ]);
      const done = await t.call(completeRoute.POST, "POST", "/connections/complete", {
        json: { provider: "plaid", connectionId: connection.id, payload: {} },
      });
      expect(done.status).toBe(201);
      const stored = await getConnectionForSync(t.db, t.alice, connection.id);
      expect(decryptToken(stored?.accessTokenEnc ?? "", KEY)).toBe("access-test-1");
    }),
  );

  test(
    "finishing the same sign-in twice returns the one connection and refreshes its token",
    apiTest(async (t) => {
      let token = "access-test-1";
      scripted({
        completeConnect: () =>
          Promise.resolve({
            institution: "Maple Brokerage",
            providerItemId: "auth-1",
            accessToken: token,
          }),
      });
      const finish = () =>
        t.call(completeRoute.POST, "POST", "/connections/complete", {
          json: { provider: "plaid", payload: { authorizationId: "auth-1" } },
        });
      const first = await finish();
      expect(first.status).toBe(201);

      token = "access-test-2";
      const second = await finish();
      expect(second.status).toBe(201);
      expect(second.body.connection.id).toBe(first.body.connection.id);
      expect(JSON.stringify(second.body)).not.toContain("access-test");
      expect(await listConnections(t.db, t.alice)).toHaveLength(1);
      const stored = await getConnectionForSync(t.db, t.alice, first.body.connection.id);
      expect(decryptToken(stored?.accessTokenEnc as string, KEY)).toBe("access-test-2");
      expect(t.queued).toHaveLength(2);
    }),
  );

  test(
    "a sign-in again that lost track of its connection repairs it instead of failing",
    apiTest(async (t) => {
      scripted();
      const { encryptToken, recordSyncFailure } = await import("@warren/db");
      const connection = await createConnection(t.db, t.alice, {
        provider: "plaid",
        institution: "Maple Bank",
        providerItemId: "item-1",
        accessTokenEnc: encryptToken("access-old", KEY),
      });
      await recordSyncFailure(t.db, t.alice, connection.id, {
        kind: "auth",
        code: "X",
        reason: "x",
      });
      // No connectionId: the browser came back in another tab.
      const done = await t.call(completeRoute.POST, "POST", "/connections/complete", {
        json: { provider: "plaid", payload: {} },
      });
      expect(done.status).toBe(201);
      expect(done.body.connection).toMatchObject({ id: connection.id, status: "healthy" });
      expect(await listConnections(t.db, t.alice)).toHaveLength(1);
    }),
  );

  test(
    "a sign-in that is already someone else's connection, or another of one's own, is a clear 409",
    apiTest(async (t) => {
      scripted();
      const theirs = await createConnection(t.db, t.mallory, {
        provider: "plaid",
        institution: "Maple Bank",
        providerItemId: "item-1",
        accessTokenEnc: "sealed-theirs",
      });
      const taken = await t.call(completeRoute.POST, "POST", "/connections/complete", {
        json: { provider: "plaid", payload: {} },
      });
      expect(taken).toMatchObject({ status: 409, body: { error: { code: "conflict" } } });
      expect(await listConnections(t.db, t.alice)).toEqual([]);
      expect(t.queued).toEqual([]);

      // The same through a sign-in again to a connection of one's own.
      const mine = await createConnection(t.db, t.alice, {
        provider: "plaid",
        institution: "Maple Bank",
        providerItemId: "item-0",
        accessTokenEnc: "sealed-mine",
      });
      const moved = await t.call(completeRoute.POST, "POST", "/connections/complete", {
        json: { provider: "plaid", connectionId: mine.id, payload: {} },
      });
      expect(moved.status).toBe(409);
      expect(await getConnectionForSync(t.db, t.alice, mine.id)).toMatchObject({
        providerItemId: "item-0",
        accessTokenEnc: "sealed-mine",
      });

      // And when the item is on another connection of the same user.
      scripted({
        completeConnect: () =>
          Promise.resolve({
            institution: "Maple Bank",
            providerItemId: "item-0",
            accessToken: "access-test-1",
          }),
      });
      const other = await createConnection(t.db, t.alice, {
        provider: "plaid",
        institution: "Maple Bank",
        providerItemId: "item-9",
        accessTokenEnc: "sealed-other",
      });
      const crossed = await t.call(completeRoute.POST, "POST", "/connections/complete", {
        json: { provider: "plaid", connectionId: other.id, payload: {} },
      });
      expect(crossed.status).toBe(409);
      expect(await getConnectionForSync(t.db, t.alice, other.id)).toMatchObject({
        providerItemId: "item-9",
        accessTokenEnc: "sealed-other",
      });
      expect(await getConnectionForSync(t.db, t.mallory, theirs.id)).toMatchObject({
        accessTokenEnc: "sealed-theirs",
      });
      expect(t.queued).toEqual([]);
    }),
  );

  test(
    "nobody can sign in to, or finish, someone else's connection",
    apiTest(async (t) => {
      const seen = scripted();
      const theirs = await createConnection(t.db, t.mallory, {
        provider: "plaid",
        institution: "Other",
        accessTokenEnc: null,
      });
      for (const [route, path] of [
        [beginRoute.POST, "/connections/begin"],
        [completeRoute.POST, "/connections/complete"],
      ] as const) {
        const response = await t.call(route, "POST", path, {
          json: { provider: "plaid", connectionId: theirs.id, payload: {} },
        });
        expect(response.status).toBe(404);
      }
      expect(seen.begin).toEqual([]);
      expect(seen.complete).toEqual([]);
    }),
  );

  test(
    "an adapter's failure reaches the user as its plain reason",
    apiTest(async (t) => {
      scripted({
        beginConnect: () =>
          Promise.reject(
            new ProviderError(
              "temporary",
              "INSTITUTION_DOWN",
              "Your bank is not answering right now. Warren will try again.",
            ),
          ),
      });
      const begin = await t.call(beginRoute.POST, "POST", "/connections/begin", {
        json: { provider: "plaid" },
      });
      expect(begin.status).toBeGreaterThanOrEqual(400);
      expect(begin.body.error.message).toBe(
        "Your bank is not answering right now. Warren will try again.",
      );
    }),
  );

  test(
    "disconnecting tells the institution, and still disconnects when it cannot be reached",
    apiTest(async (t) => {
      const { encryptToken } = await import("@warren/db");
      const make = (item: string) =>
        createConnection(t.db, t.alice, {
          provider: "plaid",
          institution: "Maple Bank",
          providerItemId: item,
          accessTokenEnc: encryptToken("access-old", KEY),
        });

      const seen = scripted();
      const first = await make("item-1");
      expect(
        (
          await t.call(connectionRoute.DELETE, "DELETE", `/connections/${first.id}`, {
            params: { id: first.id },
          })
        ).status,
      ).toBe(200);
      expect(seen.removed).toMatchObject([{ accessToken: "access-old", providerItemId: "item-1" }]);
      expect(await getConnectionForSync(t.db, t.alice, first.id)).toMatchObject({
        status: "disconnected",
        accessTokenEnc: null,
      });

      scripted({ remove: () => Promise.reject(new Error("unreachable")) });
      const second = await make("item-2");
      expect(
        (
          await t.call(connectionRoute.DELETE, "DELETE", `/connections/${second.id}`, {
            params: { id: second.id },
          })
        ).status,
      ).toBe(200);
      expect(await getConnectionForSync(t.db, t.alice, second.id)).toMatchObject({
        status: "disconnected",
        accessTokenEnc: null,
      });

      // A token sealed with another key: the institution cannot be told, but the
      // connection is still disconnected here.
      const unreadable = scripted();
      const third = await createConnection(t.db, t.alice, {
        provider: "plaid",
        institution: "Maple Bank",
        providerItemId: "item-3",
        accessTokenEnc: encryptToken("access-old", Buffer.alloc(32, 9)),
      });
      expect(
        (
          await t.call(connectionRoute.DELETE, "DELETE", `/connections/${third.id}`, {
            params: { id: third.id },
          })
        ).status,
      ).toBe(200);
      expect(unreadable.removed).toEqual([]);
      expect(await getConnectionForSync(t.db, t.alice, third.id)).toMatchObject({
        status: "disconnected",
        accessTokenEnc: null,
      });
    }),
  );
});

describe("a connection the user has given up on, or the server cannot fetch from", () => {
  test(
    "disconnecting resolves the alerts that asked for that connection to be fixed",
    apiTest(async (t) => {
      scripted();
      const connection = await createConnection(t.db, t.alice, {
        provider: "plaid",
        institution: "Maple Bank",
        providerItemId: "item-1",
        accessTokenEnc: encryptToken("access-old", KEY),
      });
      await recordSyncFailure(t.db, t.alice, connection.id, {
        kind: "auth",
        code: "LOGIN",
        reason: "Sign in again.",
      });
      await insertAlerts(t.db, t.alice, [
        {
          type: "needs_reconnect",
          connectionId: connection.id,
          dedupeKey: `needs_reconnect:${connection.id}:`,
          message: "A connection needs you to sign in again.",
        },
        { type: "shortfall", dedupeKey: "shortfall:2026-12-12", message: "Short before pay." },
      ]);
      const response = await t.call(
        connectionRoute.DELETE,
        "DELETE",
        `/connections/${connection.id}`,
        { params: { id: connection.id } },
      );
      expect(response.status).toBe(200);
      // Home has nothing left to ask about the connection; the other alert is untouched.
      expect((await listAlerts(t.db, t.alice)).map((a) => a.type)).toEqual(["shortfall"]);
    }),
  );

  test(
    "an import sets the balance under a healthy connection only when its provider has no keys here",
    apiTest(async (t) => {
      const connection = await createConnection(t.db, t.alice, {
        provider: "plaid",
        institution: "Maple Bank",
        providerItemId: "item-1",
        accessTokenEnc: "sealed",
      });
      await recordSyncSuccess(t.db, t.alice, connection.id, "c1");
      const account = await createAccount(t.db, t.alice, {
        connectionId: connection.id,
        name: "Chequing",
        type: "chequing",
        currency: "CAD",
        balance: 240000,
        balanceAsOf: "2026-11-18",
      });
      const send = (day: string) => {
        const form = new FormData();
        form.set("file", new Blob([`2026-11-${day},CORNER SHOP,1.00,\n`]), "statement.csv");
        form.set("balance", "5000");
        form.set("balanceAsOf", TODAY);
        return t.call(importRoute.POST, "POST", `/accounts/${account.id}/import`, {
          params: { id: account.id },
          form,
        });
      };

      // Plaid is set up: the provider's balance stands.
      scripted();
      expect((await send("20")).status).toBe(200);
      expect((await listAccounts(t.db, t.alice))[0]).toMatchObject({ balance: 240000 });

      // The keys are gone. The connection still reads as healthy, and fetches nothing.
      setProvidersForTests({ plaid: null, snaptrade: null });
      expect((await send("21")).status).toBe(200);
      expect((await listConnections(t.db, t.alice))[0]).toMatchObject({ status: "healthy" });
      expect((await listAccounts(t.db, t.alice))[0]).toMatchObject({
        balance: 5000,
        balanceAsOf: TODAY,
      });
    }),
  );

  test(
    "today's date is answered on its own, with nothing else to go wrong",
    apiTest(async (t) => {
      const response = await t.call(todayRoute.GET, "GET", "/today");
      expect(response.status).toBe(200);
      expect(response.body).toEqual({ today: TODAY });
    }),
  );
});

describe("webhooks", () => {
  const post = (body: string) =>
    new Request("http://warren.test/api/v1/webhooks/plaid", { method: "POST", body });
  const spec = (genuine: boolean) => ({
    provider: "plaid" as const,
    verify: () => Promise.resolve(genuine),
    connectionOf: (raw: string) => (JSON.parse(raw) as { item_id?: string }).item_id ?? null,
  });

  test(
    "a verified webhook queues a sync for the connection it names, and nothing else",
    apiTest(async (t) => {
      const connection = await createConnection(t.db, t.alice, {
        provider: "plaid",
        institution: "Maple Bank",
        providerItemId: "item-1",
        accessTokenEnc: "sealed",
      });
      const route = webhookRoute(spec(true));
      expect((await route(post(JSON.stringify({ item_id: "item-1" })))).status).toBe(200);
      expect(t.queued).toEqual([{ userId: t.alice, connectionId: connection.id }]);
      // An item Warren does not know is acknowledged and ignored.
      expect((await route(post(JSON.stringify({ item_id: "item-unknown" })))).status).toBe(200);
      expect((await route(post("{}"))).status).toBe(200);
      expect(t.queued).toHaveLength(1);
    }),
  );

  test(
    "an unverified webhook is refused and starts nothing",
    apiTest(async (t) => {
      await createConnection(t.db, t.alice, {
        provider: "plaid",
        institution: "Maple Bank",
        providerItemId: "item-1",
        accessTokenEnc: "sealed",
      });
      for (const route of [
        webhookRoute(spec(false)),
        webhookRoute(null),
        webhookRoute({ ...spec(true), verify: () => Promise.reject(new Error("boom")) }),
      ]) {
        expect((await route(post(JSON.stringify({ item_id: "item-1" })))).status).toBe(401);
      }
      expect(t.queued).toEqual([]);
    }),
  );
});
