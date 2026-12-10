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
  saveRates,
  type Executor,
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

  test("an older statement's balance never replaces a newer stored one", () =>
    withRollback(async (tx) => {
      const userId = await createTestUser(tx);
      const account = await createAccount(tx, userId, {
        name: "Chequing",
        type: "chequing",
        currency: "CAD",
      });
      const ofx = (asOf: string, balance: string, rows: [string, string][]) =>
        parse(
          `<OFX><STMTRS><CURDEF>CAD<BANKTRANLIST>${rows
            .map(([d, a]) => `<STMTTRN><DTPOSTED>${d}<TRNAMT>${a}<NAME>CORNER SHOP</STMTTRN>`)
            .join(
              "",
            )}</BANKTRANLIST><LEDGERBAL><BALAMT>${balance}<DTASOF>${asOf}</LEDGERBAL></STMTRS></OFX>`,
        );
      const october = ofx("20261031", "1000.00", [["20261015", "-40.00"]]);
      await importStatement(tx, userId, account.id, october, { today: TODAY });
      expect((await listAccounts(tx, userId))[0]).toMatchObject({
        balance: 100000,
        balanceAsOf: "2026-10-31",
      });

      // November arrives as a CSV with no balance: its rows move the balance forward.
      const november = parse("2026-11-12,GROCER,150.00,\n2026-11-28,HARDWARE,50.00,\n");
      await importStatement(tx, userId, account.id, november, { today: TODAY });
      expect((await listAccounts(tx, userId))[0]).toMatchObject({
        balance: 80000,
        balanceAsOf: "2026-11-28",
      });

      // October again, by mistake: nothing is added and the balance stays where it was.
      expect(
        await importStatement(tx, userId, account.id, october, { today: TODAY }),
      ).toMatchObject({ added: 0, skipped: 1 });
      // An older statement with rows not seen before: history is filled in, the balance kept.
      const september = ofx("20260930", "310.00", [["20260910", "-25.00"]]);
      expect(
        await importStatement(tx, userId, account.id, september, { today: TODAY }),
      ).toMatchObject({ added: 1 });
      // The same goes for an older balance typed into the form.
      await importStatement(tx, userId, account.id, october, {
        today: TODAY,
        balance: 5,
        balanceAsOf: "2026-11-27",
      });
      expect((await listAccounts(tx, userId))[0]).toMatchObject({
        balance: 80000,
        balanceAsOf: "2026-11-28",
      });
      expect((await listSnapshots(tx, userId)).at(-1)).toMatchObject({
        date: TODAY,
        balance: 80000,
      });

      // A balance dated the same day or later does replace it.
      await importStatement(tx, userId, account.id, october, {
        today: TODAY,
        balance: 76000,
        balanceAsOf: "2026-11-28",
      });
      expect((await listAccounts(tx, userId))[0]).toMatchObject({
        balance: 76000,
        balanceAsOf: "2026-11-28",
      });
      // A file cannot know a balance from after today.
      const future = ofx("20270115", "9999.00", [["20261101", "-1.00"]]);
      await importStatement(tx, userId, account.id, future, { today: TODAY });
      expect((await listAccounts(tx, userId))[0]).toMatchObject({
        balance: 76000,
        balanceAsOf: "2026-11-28",
      });
    }));

  test("rows dated after a given balance are added to it", () =>
    withRollback(async (tx) => {
      const userId = await createTestUser(tx);
      const account = await createAccount(tx, userId, {
        name: "Chequing",
        type: "chequing",
        currency: "CAD",
      });
      await importStatement(
        tx,
        userId,
        account.id,
        parse("2026-11-20,BEFORE,10.00,\n2026-12-03,AFTER,25.00,\n"),
        { today: TODAY, balance: 50000, balanceAsOf: "2026-12-01" },
      );
      expect((await listAccounts(tx, userId))[0]).toMatchObject({
        balance: 47500,
        balanceAsOf: "2026-12-03",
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

describe("how far an import says the account's history runs", () => {
  const ofx = (asOf: string, rows: [string, string, string][]) =>
    parse(
      `<OFX><STMTRS><CURDEF>CAD<BANKTRANLIST>${rows
        .map(([d, a, name]) => `<STMTTRN><DTPOSTED>${d}<TRNAMT>${a}<NAME>${name}</STMTTRN>`)
        .join("")}</BANKTRANLIST><LEDGERBAL><BALAMT>0.00<DTASOF>${asOf}</LEDGERBAL></STMTRS></OFX>`,
    );
  const visa = (tx: Executor, userId: string) =>
    createAccount(tx, userId, { name: "Visa", type: "credit", currency: "CAD" });
  const historyThrough = async (tx: Executor, userId: string) =>
    (await listAccounts(tx, userId)).map((a) => a.historyThrough);

  test("a new account, and one whose balance was typed in, has no such day", () =>
    withRollback(async (tx) => {
      const userId = await createTestUser(tx);
      await createAccount(tx, userId, {
        name: "Chequing",
        type: "chequing",
        currency: "CAD",
        balance: 5000,
        balanceAsOf: TODAY,
      });
      expect(await historyThrough(tx, userId)).toEqual([null]);
    }));

  test("a statement that states its closing date covers the quiet days up to it", () =>
    withRollback(async (tx) => {
      const userId = await createTestUser(tx);
      const account = await visa(tx, userId);
      const file = ofx("20261130", [["20261118", "-50.00", "CORNER SHOP"]]);
      await importStatement(tx, userId, account.id, file, { today: TODAY });
      expect(await historyThrough(tx, userId)).toEqual(["2026-11-30"]);
    }));

  test("a file with no closing date runs to its latest row, whatever the form says", () =>
    withRollback(async (tx) => {
      const userId = await createTestUser(tx);
      const account = await visa(tx, userId);
      const file = parse("2026-11-18,CORNER SHOP,50.00,\n2026-11-02,BOOKS,30.00,\n");
      await importStatement(tx, userId, account.id, file, {
        today: TODAY,
        balance: -8000,
        balanceAsOf: TODAY,
      });
      expect(await listAccounts(tx, userId)).toMatchObject([
        { balanceAsOf: TODAY, historyThrough: "2026-11-18" },
      ]);
    }));

  test("a row later than the closing date counts, and the same file again changes nothing", () =>
    withRollback(async (tx) => {
      const userId = await createTestUser(tx);
      const account = await visa(tx, userId);
      const file = ofx("20261130", [["20261202", "-50.00", "CORNER SHOP"]]);
      await importStatement(tx, userId, account.id, file, { today: TODAY });
      await importStatement(tx, userId, account.id, file, { today: TODAY });
      expect(await historyThrough(tx, userId)).toEqual(["2026-12-02"]);
    }));

  test("an older statement imported afterwards never moves the day back", () =>
    withRollback(async (tx) => {
      const userId = await createTestUser(tx);
      const account = await visa(tx, userId);
      const november = ofx("20261130", [["20261118", "-50.00", "CORNER SHOP"]]);
      const october = ofx("20261031", [["20261015", "-40.00", "CORNER SHOP"]]);
      await importStatement(tx, userId, account.id, november, { today: TODAY });
      await importStatement(tx, userId, account.id, october, { today: TODAY });
      expect(await historyThrough(tx, userId)).toEqual(["2026-11-30"]);
    }));

  test("a statement dated after today is taken to run to today", () =>
    withRollback(async (tx) => {
      const userId = await createTestUser(tx);
      const account = await visa(tx, userId);
      const file = ofx("20261231", [["20261118", "-50.00", "CORNER SHOP"]]);
      await importStatement(tx, userId, account.id, file, { today: TODAY });
      expect(await historyThrough(tx, userId)).toEqual([TODAY]);
    }));

  test("a statement with no rows and no closing date says nothing", () =>
    withRollback(async (tx) => {
      const userId = await createTestUser(tx);
      const account = await visa(tx, userId);
      // The parsers refuse an empty file; the engine is held to the same rule on its own.
      const empty = { format: "ofx" as const, rows: [], currency: null, balance: null };
      await importStatement(tx, userId, account.id, empty, { today: TODAY });
      expect(await historyThrough(tx, userId)).toEqual([null]);
    }));

  test("an import into an account whose connection is broken moves the day forward too", () =>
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
        name: "Visa",
        type: "credit",
        currency: "CAD",
        historyThrough: "2026-11-01",
      });
      const file = ofx("20261130", [["20261118", "-50.00", "CORNER SHOP"]]);
      await importStatement(tx, userId, account.id, file, { today: TODAY });
      expect(await historyThrough(tx, userId)).toEqual(["2026-11-30"]);
    }));

  test("a household kept by statements alone sees its newest pay period once the statement covers it", () =>
    withRollback(async (tx) => {
      const userId = await createTestUser(tx);
      const chequing = await createAccount(tx, userId, {
        name: "Chequing",
        type: "chequing",
        currency: "CAD",
      });
      const card = await visa(tx, userId);
      const pay = (date: string): [string, string, string] => [
        date,
        "2400.00",
        "PAYROLL DEPOSIT NORTHWIND",
      ];
      await importStatement(
        tx,
        userId,
        chequing.id,
        ofx("20261208", [
          pay("20261002"),
          pay("20261016"),
          pay("20261030"),
          pay("20261113"),
          pay("20261127"),
        ]),
        { today: TODAY },
      );
      const starts = async () => {
        const income = (await listSeries(tx, userId)).find((s) => s.kind === "income");
        return keptByPeriod({
          transactions: await listAllTransactions(tx, userId),
          accounts: await listAccounts(tx, userId),
          rates: [],
          incomeSeriesId: income?.id ?? null,
          today: TODAY,
        }).map((p) => p.start);
      };

      // An export with no closing date: the card's last purchase, on 2026-11-18, is as far
      // as anyone can say its history runs, so the period from 2026-11-13 is held back.
      const rows = "2026-09-20,CORNER SHOP,12.00,\n2026-11-18,CORNER SHOP,50.00,\n";
      await importStatement(tx, userId, card.id, parse(rows), {
        today: TODAY,
        balance: -5000,
        balanceAsOf: TODAY,
      });
      expect(await starts()).toEqual(["2026-10-02", "2026-10-16", "2026-10-30"]);

      // The statement itself, closing on 2026-11-30: the quiet week is known to be quiet.
      await importStatement(
        tx,
        userId,
        card.id,
        ofx("20261130", [["20261118", "-50.00", "CORNER SHOP"]]),
        { today: TODAY },
      );
      expect(await starts()).toEqual(["2026-10-02", "2026-10-16", "2026-10-30", "2026-11-13"]);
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
      expect(accounts.map((a) => a.historyThrough)).toEqual(Array(6).fill(TODAY));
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

  test("seeding never replaces an exchange rate that is already stored", () =>
    withRollback(async (tx) => {
      // Rates are shared by every user. One stored for the very day the demo would write.
      await saveRates(tx, [{ date: "2025-11-04", from: "USD", to: "CAD", rate: 1.3621 }]);
      await seedDemo(tx, await createTestUser(tx, "first"), TODAY);
      expect(await listRates(tx)).toEqual([
        { date: "2025-11-04", from: "USD", to: "CAD", rate: 1.3621 },
      ]);
    }));

  test("seeding adds no made-up rate when an earlier real one already covers that day", () =>
    withRollback(async (tx) => {
      await saveRates(tx, [{ date: "2025-10-31", from: "USD", to: "CAD", rate: 1.3712 }]);
      await seedDemo(tx, await createTestUser(tx, "second"), TODAY);
      expect((await listRates(tx)).map((r) => [r.date, r.rate])).toEqual([["2025-10-31", 1.3712]]);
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
