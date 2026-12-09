import { describe, expect, test } from "vitest";
import { FakeProvider } from "./fake";
import { manualProvider } from "./manual";
import { ProviderError, type ConnectionRef } from "./types";

const conn: ConnectionRef = { connectionId: "c1", providerItemId: "item", accessToken: "t" };

describe("FakeProvider", () => {
  test("returns scripted pages by cursor and records what was asked", async () => {
    const fake = new FakeProvider()
      .page(null, { added: [], removed: [], cursor: "a", hasMore: true })
      .page("a", { added: [], removed: [], cursor: "b", hasMore: false });
    expect((await fake.fetchActivity(conn)).cursor).toBe("a");
    expect((await fake.fetchActivity(conn, "a")).cursor).toBe("b");
    // An unknown cursor is "nothing new".
    expect(await fake.fetchActivity(conn, "b")).toEqual({
      added: [],
      removed: [],
      cursor: "b",
      hasMore: false,
    });
    expect(fake.cursorsSeen).toEqual([null, "a", "b"]);
  });

  test("failNext throws once; failAlways keeps throwing", async () => {
    const fake = new FakeProvider();
    fake.failNext = new ProviderError("temporary", "DOWN", "The bank did not answer.");
    expect(() => fake.fetchAccounts()).toThrow(ProviderError);
    await expect(fake.fetchAccounts()).resolves.toEqual([]);
    fake.failAlways = new ProviderError("auth", "LOGIN", "Sign in again.");
    expect(() => fake.fetchAccounts()).toThrow("Sign in again.");
    expect(() => fake.fetchActivity(conn)).toThrow("Sign in again.");
  });

  test("only a brokerage fake offers holdings", () => {
    expect(new FakeProvider("plaid").fetchHoldings).toBeUndefined();
    expect(new FakeProvider("snaptrade").fetchHoldings).toBeTypeOf("function");
  });
});

test("the manual provider has nothing to fetch", async () => {
  expect(await manualProvider.fetchAccounts(conn)).toEqual([]);
  expect(await manualProvider.fetchActivity(conn, "x")).toEqual({
    added: [],
    removed: [],
    cursor: "x",
    hasMore: false,
  });
});
