import { headlineFor, keptByPeriod, projectCashFlow } from "@warren/core";
import {
  createAccount,
  createConnection,
  listAccounts,
  listAlerts,
  listAllTransactions,
  listHoldings,
  listRates,
  listSeries,
  listSnapshots,
  recordSyncFailure,
} from "@warren/db";
import { createTestUser, withRollback } from "@warren/db/testing";
import { parseStatement } from "@warren/providers";
import { describe, expect, test } from "vitest";
import { ImportError, importStatement } from "./import-statement";
import { seedDemo } from "./seed-demo";

const TODAY = "2026-12-09";
const parse = (text: string) => parseStatement(new TextEncoder().encode(text));

describe("importStatement", () => {
  test("re-importing the same file adds nothing", () =>
    withRollback(async (tx) => {
      const userId = await createTestUser(tx);
      const account = await createAccount(tx, userId, {
        name: "Chequing",
        type: "chequing",
        currency: "CAD",
      });
      const file = parse(
        "2026-11-01,COFFEE,4.25,\n2026-11-01,COFFEE,4.25,\n2026-11-02,BOOKS,30.00,\n",
      );
      expect(await importStatement(tx, userId, account.id, file, { today: TODAY })).toMatchObject({
        added: 3,
        skipped: 0,
      });
      expect(await importStatement(tx, userId, account.id, file, { today: TODAY })).toMatchObject({
        added: 0,
        skipped: 3,
      });
    }));

  test("a balance from the form is taken as given and snapshotted", () =>
    withRollback(async (tx) => {
      const userId = await createTestUser(tx);
      const account = await createAccount(tx, userId, {
        name: "Chequing",
        type: "chequing",
        currency: "CAD",
      });
      await importStatement(tx, userId, account.id, parse("2026-11-01,COFFEE,4.25,\n"), {
        today: TODAY,
        balance: 123456,
        balanceAsOf: "2026-12-08",
      });
      expect((await listAccounts(tx, userId))[0]).toMatchObject({
        balance: 123456,
        balanceAsOf: "2026-12-08",
      });
      expect(await listSnapshots(tx, userId)).toMatchObject([{ date: TODAY, balance: 123456 }]);
    }));

  test("an OFX closing balance is used when the form gives none", () =>
    withRollback(async (tx) => {
      const userId = await createTestUser(tx);
      const account = await createAccount(tx, userId, {
        name: "Visa",
        type: "credit",
        currency: "CAD",
      });
      const ofx =
        "<OFX><CURDEF>CAD<BANKTRANLIST><STMTTRN><DTPOSTED>20261110<TRNAMT>-18.99<NAME>NETFLIX.COM</STMTTRN></BANKTRANLIST><LEDGERBAL><BALAMT>-400.00<DTASOF>20261130</LEDGERBAL></OFX>";
      await importStatement(tx, userId, account.id, parse(ofx), { today: TODAY });
      expect((await listAccounts(tx, userId))[0]).toMatchObject({
        balance: -40000,
        balanceAsOf: "2026-11-30",
      });
    }));

  test("with no balance given, rows newer than the stored balance date move it forward", () =>
    withRollback(async (tx) => {
      const userId = await createTestUser(tx);
      const account = await createAccount(tx, userId, {
        name: "Chequing",
        type: "chequing",
        currency: "CAD",
        balance: 100000,
        balanceAsOf: "2026-11-15",
      });
      const file = parse(
        "2026-11-10,OLD,10.00,\n2026-11-20,NEWER,25.00,\n2026-11-28,PAY,,500.00\n",
      );
      await importStatement(tx, userId, account.id, file, { today: TODAY });
      expect((await listAccounts(tx, userId))[0]).toMatchObject({
        balance: 147500,
        balanceAsOf: "2026-11-28",
      });
      // Importing it again changes nothing more.
      await importStatement(tx, userId, account.id, file, { today: TODAY });
      expect((await listAccounts(tx, userId))[0]).toMatchObject({
        balance: 147500,
        balanceAsOf: "2026-11-28",
      });
    }));

  test("an account whose connection is failing takes its balance from the import", () =>
    withRollback(async (tx) => {
      const userId = await createTestUser(tx);
      const connection = await createConnection(tx, userId, {
        provider: "plaid",
        institution: "Fake Bank",
      });
      await recordSyncFailure(tx, userId, connection.id, {
        kind: "auth",
        code: "LOGIN",
        reason: "Sign in again.",
      });
      const account = await createAccount(tx, userId, {
        connectionId: connection.id,
        name: "Chequing",
        type: "chequing",
        currency: "CAD",
        balance: 100,
        balanceAsOf: "2026-11-01",
      });
      await importStatement(tx, userId, account.id, parse("2026-11-20,X,1.00,\n"), {
        today: TODAY,
        balance: 5000,
        balanceAsOf: TODAY,
      });
      expect((await listAccounts(tx, userId))[0]).toMatchObject({ balance: 5000 });
    }));

  test("a statement in another currency is refused and nothing is written", () =>
    withRollback(async (tx) => {
      const userId = await createTestUser(tx);
      const account = await createAccount(tx, userId, {
        name: "Chequing",
        type: "chequing",
        currency: "CAD",
      });
      const usd =
        "<OFX><CURDEF>USD<BANKTRANLIST><STMTTRN><DTPOSTED>20261110<TRNAMT>-18.99<NAME>X</STMTTRN></BANKTRANLIST></OFX>";
      await expect(
        importStatement(tx, userId, account.id, parse(usd), { today: TODAY }),
      ).rejects.toThrow(ImportError);
      expect(await listAllTransactions(tx, userId)).toEqual([]);
    }));

  test("another user's account is not found", () =>
    withRollback(async (tx) => {
      const alice = await createTestUser(tx, "alice");
      const mallory = await createTestUser(tx, "mallory");
      const account = await createAccount(tx, alice, {
        name: "Chequing",
        type: "chequing",
        currency: "CAD",
      });
      await expect(
        importStatement(tx, mallory, account.id, parse("2026-11-01,X,1.00,\n"), { today: TODAY }),
      ).rejects.toMatchObject({ code: "account_not_found" });
      expect(await listAllTransactions(tx, alice)).toEqual([]);
    }));
});

describe("the demo household in the database", () => {
  test("seeding runs the real pipeline and reproduces the hand calculation", () =>
    withRollback(async (tx) => {
      const userId = await createTestUser(tx);
      expect(await seedDemo(tx, userId, TODAY)).toBe(true);
      // A second call leaves the data alone.
      expect(await seedDemo(tx, userId, TODAY)).toBe(false);

      const accounts = await listAccounts(tx, userId);
      const series = await listSeries(tx, userId);
      const rates = await listRates(tx);
      expect(accounts).toHaveLength(6);
      expect(await listHoldings(tx, userId)).not.toHaveLength(0);

      const projection = projectCashFlow({ accounts, series, rates, today: TODAY });
      expect(projection).toMatchObject({
        spendableNow: 212647,
        horizon: "2026-12-11",
        committedTotal: 8500,
        leftToSpend: 204147,
        spare: 204147,
        chargesCounted: 10,
        awaitingReview: 3,
      });
      expect(headlineFor(projection).state).toBe("covered_until_payday");

      const kept = keptByPeriod({
        transactions: await listAllTransactions(tx, userId),
        accounts,
        rates,
        incomeSeriesId: projection.incomeSeriesId,
        today: TODAY,
      });
      expect(kept).toHaveLength(6);

      // A year of history for the net worth chart, and something for the digest to say.
      const snapshots = await listSnapshots(tx, userId);
      expect(snapshots.length).toBe(6 * 53);
      expect((await listAlerts(tx, userId)).length).toBeGreaterThan(0);
    }));

  test("importing a card statement into it adds a subscription and lowers what is spare", () =>
    withRollback(async (tx) => {
      const userId = await createTestUser(tx);
      await seedDemo(tx, userId, TODAY);
      const card = (await listAccounts(tx, userId)).find((a) => a.type === "credit");

      // A made-up streaming service charged on the 10th of the last four months: the
      // next charge falls on the 10th, before Friday's pay.
      const file = parse(
        ["2026-08-10", "2026-09-10", "2026-10-10", "2026-11-10"]
          .map((d) => `${d},MAPLEFLIX STREAMING 888-555-0100 ON,12.00,,4500********0000`)
          .join("\n"),
      );
      const result = await importStatement(tx, userId, card?.id as string, file, { today: TODAY });
      expect(result).toEqual({ format: "cibc-csv", added: 4, skipped: 0 });

      const series = await listSeries(tx, userId);
      const added = series.find((s) => s.merchant.includes("MAPLEFLIX"));
      expect(added).toMatchObject({
        interval: "monthly",
        amount: 1200,
        nextDate: "2026-12-10",
        status: "active",
      });

      const accounts = await listAccounts(tx, userId);
      const projection = projectCashFlow({
        accounts,
        series,
        rates: await listRates(tx),
        today: TODAY,
      });
      // The card's stored balance is dated today, so older rows do not move it.
      expect(projection.spendableNow).toBe(212647);
      // Four charges a month apart is enough to count it without asking.
      expect(added?.confidence).toBe("high");
      expect(projection).toMatchObject({
        committedTotal: 9700,
        leftToSpend: 202947,
        awaitingReview: 3,
      });
    }));
});
