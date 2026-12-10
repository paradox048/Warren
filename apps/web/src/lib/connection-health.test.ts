import { describe, expect, test } from "vitest";
import {
  accountsLine,
  ago,
  balanceAge,
  connectionHref,
  dayOf,
  freshness,
  lastGotData,
  notUpdating,
  statusLine,
  waysForward,
  whatHappened,
} from "./connection-health";

const TODAY = "2026-12-09";
const BANK = "00000000-0000-4000-8000-000000000001";
const BROKER = "00000000-0000-4000-8000-000000000002";

describe("ago", () => {
  test("counts in days, then weeks, then months", () => {
    expect(ago("2026-12-09", TODAY)).toBe("today");
    expect(ago("2026-12-08", TODAY)).toBe("yesterday");
    expect(ago("2026-12-06", TODAY)).toBe("3 days ago");
    expect(ago("2026-11-26", TODAY)).toBe("13 days ago");
    expect(ago("2026-11-25", TODAY)).toBe("2 weeks ago");
    expect(ago("2026-10-11", TODAY)).toBe("8 weeks ago");
    expect(ago("2026-10-10", TODAY)).toBe("2 months ago");
    expect(ago("2025-12-10", TODAY)).toBe("12 months ago");
    expect(ago("2025-12-09", TODAY)).toBe("over a year ago");
  });

  test("a date after today is never called the past", () => {
    expect(ago("2026-12-10", TODAY)).toBe("today");
  });
});

describe("dayOf", () => {
  test("is the day in Toronto, not in UTC", () => {
    expect(dayOf("2026-12-09T03:30:00Z")).toBe("2026-12-08");
    expect(dayOf("2026-12-09T15:00:00Z")).toBe("2026-12-09");
  });
});

describe("whatHappened", () => {
  test("uses the stored reason when there is one", () => {
    expect(
      whatHappened({
        status: "needs_reconnect",
        lastErrorReason: "Your brokerage needs you to sign in again.",
      }),
    ).toBe("Your brokerage needs you to sign in again.");
  });

  test("has plain words when nothing was stored", () => {
    expect(whatHappened({ status: "needs_reconnect", lastErrorReason: null })).toMatch(/expired/);
    expect(whatHappened({ status: "degraded", lastErrorReason: "  " })).toMatch(/try again/);
  });

  test("a disconnected connection never repeats an old failure", () => {
    expect(whatHappened({ status: "disconnected", lastErrorReason: "An old failure." })).toMatch(
      /^You disconnected this/,
    );
  });

  test("says nothing about a working connection", () => {
    expect(whatHappened({ status: "healthy", lastErrorReason: "An old failure." })).toBeNull();
    expect(
      whatHappened({ status: "healthy", lastErrorReason: null, provider: "plaid" }, ["plaid"]),
    ).toBeNull();
  });

  test("a connection this server cannot fetch from says so, and promises no retry", () => {
    for (const status of ["healthy", "degraded", "needs_reconnect"] as const) {
      const said = whatHappened(
        { status, lastErrorReason: "Not answering. Warren will try again.", provider: "plaid" },
        ["snaptrade"],
      );
      expect(said).toMatch(/cannot fetch from it on this server/);
      expect(said).not.toMatch(/try again/);
    }
    expect(
      whatHappened({ status: "disconnected", lastErrorReason: null, provider: "plaid" }, []),
    ).toMatch(/^You disconnected this/);
  });
});

describe("lastGotData", () => {
  test("gives the age in words", () => {
    expect(lastGotData("2026-12-06T15:00:00Z", TODAY)).toBe("Warren last got data 3 days ago.");
  });
  test("says so when nothing ever arrived", () => {
    expect(lastGotData(null, TODAY)).toBe("Warren has not got any data from it yet.");
  });
});

describe("waysForward", () => {
  test("a lapsed sign-in offers both ways when the provider is set up", () => {
    expect(waysForward({ status: "needs_reconnect", provider: "plaid" }, ["plaid"])).toEqual({
      signIn: true,
      refresh: false,
      importStatement: true,
      importOnly: false,
    });
  });

  test("without provider keys the import is the only way, and nothing dead is offered", () => {
    for (const status of ["needs_reconnect", "degraded", "disconnected"] as const) {
      expect(waysForward({ status, provider: "plaid" }, ["snaptrade"])).toEqual({
        signIn: false,
        refresh: false,
        importStatement: true,
        importOnly: true,
      });
    }
  });

  test("a failing connection can be refreshed or bypassed", () => {
    const ways = waysForward({ status: "degraded", provider: "snaptrade" }, ["snaptrade"]);
    expect(ways).toMatchObject({ signIn: false, refresh: true, importStatement: true });
  });

  test("a working connection needs no fallback", () => {
    expect(waysForward({ status: "healthy", provider: "plaid" }, ["plaid"])).toEqual({
      signIn: false,
      refresh: true,
      importStatement: false,
      importOnly: false,
    });
  });

  test("a healthy connection this server cannot fetch from is offered the import", () => {
    expect(waysForward({ status: "healthy", provider: "plaid" }, ["snaptrade"])).toEqual({
      signIn: false,
      refresh: false,
      importStatement: true,
      importOnly: true,
    });
  });
});

describe("statusLine", () => {
  const plaid = (status: "healthy" | "degraded" | "needs_reconnect" | "disconnected") => ({
    status,
    provider: "plaid" as const,
    lastSyncedAt: "2026-12-08T15:00:00Z",
  });

  test("up to date is said only when data arrived lately", () => {
    expect(statusLine(plaid("healthy"), ["plaid"], TODAY).label).toBe("Up to date");
    const old = { ...plaid("healthy"), lastSyncedAt: "2026-11-18T15:00:00Z" };
    expect(statusLine(old, ["plaid"], TODAY).label).toBe("Connected");
    expect(statusLine({ ...old, lastSyncedAt: null }, ["plaid"], TODAY).label).toBe("Connected");
    // Without today's date nothing can be said about how recent it is.
    expect(statusLine(plaid("healthy"), ["plaid"], undefined).label).toBe("Connected");
  });

  test("a healthy connection whose provider is not set up here is not up to date", () => {
    expect(statusLine(plaid("healthy"), ["snaptrade"], TODAY)).toEqual({
      label: "Not updating",
      tone: "attention",
    });
    expect(statusLine(plaid("degraded"), [], TODAY).label).toBe("Not updating");
  });

  test("a broken connection is named for what is wrong", () => {
    expect(statusLine(plaid("needs_reconnect"), ["plaid"], TODAY).label).toMatch(/sign in again/);
    expect(statusLine(plaid("degraded"), ["plaid"], TODAY).label).toBe("Having trouble");
    expect(statusLine(plaid("disconnected"), [], TODAY).label).toBe("Disconnected");
  });
});

describe("freshness", () => {
  const connections = [
    { id: BANK, status: "needs_reconnect" as const },
    { id: BROKER, status: "healthy" as const },
  ];

  test("an account kept by hand or by a working connection is current", () => {
    expect(freshness({ connectionId: null, balanceAsOf: "2026-01-01" }, connections, TODAY)).toBe(
      "current",
    );
    expect(freshness({ connectionId: BROKER, balanceAsOf: "2026-12-01" }, connections, TODAY)).toBe(
      "current",
    );
  });

  test("under a broken connection it is stale after a few days", () => {
    expect(freshness({ connectionId: BANK, balanceAsOf: "2026-12-06" }, connections, TODAY)).toBe(
      "paused",
    );
    expect(freshness({ connectionId: BANK, balanceAsOf: "2026-12-05" }, connections, TODAY)).toBe(
      "stale",
    );
    expect(freshness({ connectionId: BANK, balanceAsOf: null }, connections, TODAY)).toBe("stale");
  });

  test("an account whose connection is missing is not being updated", () => {
    expect(notUpdating({ connectionId: BANK }, [])).toBe(true);
  });

  test("a healthy connection this server cannot fetch from does not keep an account current", () => {
    const keysGone = [{ id: BANK, status: "healthy" as const, provider: "plaid" as const }];
    const account = { connectionId: BANK, balanceAsOf: "2026-11-18" };
    expect(freshness(account, keysGone, TODAY, ["plaid"])).toBe("current");
    expect(freshness(account, keysGone, TODAY, ["snaptrade"])).toBe("stale");
    expect(freshness(account, keysGone, TODAY, [])).toBe("stale");
    expect(notUpdating(account, keysGone, [])).toBe(true);
    // Until the list of providers is known, the status alone decides.
    expect(notUpdating(account, keysGone)).toBe(false);
  });
});

describe("balanceAge", () => {
  test("in words", () => {
    expect(balanceAge("2026-12-06", TODAY)).toBe("Balance as of 3 days ago");
    expect(balanceAge(null, TODAY)).toBe("Balance date not known");
  });
});

describe("accountsLine", () => {
  const byHand = { connectionId: null };
  const onBank = { connectionId: BANK };
  const onBroker = { connectionId: BROKER };

  test("says up to date only when every account is", () => {
    const healthy = [{ id: BANK, status: "healthy" as const }];
    expect(accountsLine([byHand, onBank], healthy)).toEqual({
      text: "All 2 accounts up to date",
      href: null,
    });
    expect(accountsLine([byHand], [])).toEqual({ text: "Your account is up to date", href: null });
  });

  test("a healthy connection this server cannot fetch from is counted as not updating", () => {
    const connections = [
      { id: BANK, status: "healthy" as const, provider: "plaid" as const },
      { id: BROKER, status: "healthy" as const, provider: "snaptrade" as const },
    ];
    expect(accountsLine([onBank, onBroker], connections, ["plaid", "snaptrade"])?.text).toBe(
      "All 2 accounts up to date",
    );
    expect(accountsLine([byHand, onBank, onBroker], connections, ["snaptrade"])).toEqual({
      text: "1 of 3 accounts is not updating",
      href: `/accounts#connection-${BANK}`,
    });
    expect(accountsLine([onBank], connections, [])?.text).toBe("Your account is not updating");
  });

  test("counts the accounts that are not updating and links to their connection", () => {
    const connections = [
      { id: BANK, status: "needs_reconnect" as const },
      { id: BROKER, status: "healthy" as const },
    ];
    expect(accountsLine([byHand, onBank, onBank, onBroker], connections)).toEqual({
      text: "2 of 4 accounts are not updating",
      href: `/accounts#connection-${BANK}`,
    });
    expect(accountsLine([byHand, onBank], connections)?.text).toBe(
      "1 of 2 accounts is not updating",
    );
  });

  test("links to the whole list when more than one connection is broken", () => {
    const connections = [
      { id: BANK, status: "degraded" as const },
      { id: BROKER, status: "disconnected" as const },
    ];
    expect(accountsLine([onBank, onBroker], connections)).toEqual({
      text: "None of your 2 accounts are updating",
      href: "/accounts#connections",
    });
    expect(accountsLine([onBank], connections)?.text).toBe("Your account is not updating");
  });

  test("claims nothing before the connections are known, or with no accounts", () => {
    expect(accountsLine([onBank], undefined)).toBeNull();
    expect(accountsLine([], [])).toBeNull();
  });
});

describe("connectionHref", () => {
  test("points at the connection, or at the list", () => {
    expect(connectionHref(BANK)).toBe(`/accounts#connection-${BANK}`);
    expect(connectionHref(null)).toBe("/accounts#connections");
  });
});
