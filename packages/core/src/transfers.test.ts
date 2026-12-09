import { beforeEach, describe, expect, test } from "vitest";
import { account, resetIds, tx } from "./testing/builders";
import { detectTransfers } from "./transfers";

beforeEach(resetIds);

const chequing = () => account("chequing", { id: "chq" });
const card = () => account("credit", { id: "card" });
const broker = () => account("investment", { id: "broker" });

describe("detectTransfers", () => {
  test("pairs a credit card payment with the credit on the card", () => {
    const out = tx({
      accountId: "chq",
      date: "2026-11-03",
      amount: -850,
      description: "PAYMENT TO VISA",
    });
    const inn = tx({
      accountId: "card",
      date: "2026-11-04",
      amount: 850,
      description: "PAYMENT THANK YOU",
    });
    expect(detectTransfers([out, inn], [chequing(), card()])).toEqual([
      { outflowId: out.id, inflowId: inn.id },
    ]);
  });

  test("pairs a deposit to a brokerage", () => {
    const out = tx({
      accountId: "chq",
      date: "2026-11-15",
      amount: -500,
      description: "QUESTRADE",
    });
    const inn = tx({
      accountId: "broker",
      date: "2026-11-17",
      amount: 500,
      description: "DEPOSIT",
    });
    expect(detectTransfers([out, inn], [chequing(), broker()])).toHaveLength(1);
  });

  test("does not pair amounts that differ by a cent", () => {
    const out = tx({ accountId: "chq", date: "2026-11-03", amount: -850, description: "X" });
    const inn = tx({ accountId: "card", date: "2026-11-03", amount: 850.01, description: "Y" });
    expect(detectTransfers([out, inn], [chequing(), card()])).toEqual([]);
  });

  test("does not pair dates more than three days apart", () => {
    const out = tx({ accountId: "chq", date: "2026-11-03", amount: -850, description: "X" });
    const three = tx({ accountId: "card", date: "2026-11-06", amount: 850, description: "Y" });
    const four = tx({ accountId: "card", date: "2026-11-07", amount: 850, description: "Y" });
    expect(detectTransfers([out, three], [chequing(), card()])).toHaveLength(1);
    expect(detectTransfers([out, four], [chequing(), card()])).toEqual([]);
  });

  test("with two candidates, the nearest date wins and the other stays unpaired", () => {
    const out = tx({ accountId: "chq", date: "2026-11-10", amount: -200, description: "X" });
    const far = tx({ accountId: "card", date: "2026-11-13", amount: 200, description: "far" });
    const near = tx({ accountId: "card", date: "2026-11-11", amount: 200, description: "near" });
    expect(detectTransfers([out, far, near], [chequing(), card()])).toEqual([
      { outflowId: out.id, inflowId: near.id },
    ]);
  });

  test("pairing is one-to-one: two payments match two credits", () => {
    const out1 = tx({ accountId: "chq", date: "2026-11-01", amount: -100, description: "A" });
    const out2 = tx({ accountId: "chq", date: "2026-11-02", amount: -100, description: "B" });
    const in1 = tx({ accountId: "card", date: "2026-11-01", amount: 100, description: "C" });
    const in2 = tx({ accountId: "card", date: "2026-11-02", amount: 100, description: "D" });
    const pairs = detectTransfers([out1, out2, in1, in2], [chequing(), card()]);
    expect(pairs).toEqual([
      { outflowId: out1.id, inflowId: in1.id },
      { outflowId: out2.id, inflowId: in2.id },
    ]);
  });

  test("never pairs across currencies", () => {
    const usd = account("chequing", { id: "usd", currency: "USD" });
    const out = tx({ accountId: "chq", date: "2026-11-03", amount: -100, description: "X" });
    const inn = tx({
      accountId: "usd",
      date: "2026-11-03",
      amount: 100,
      description: "Y",
      currency: "USD",
    });
    expect(detectTransfers([out, inn], [chequing(), usd])).toEqual([]);
  });

  test("never pairs two transactions in the same account", () => {
    const out = tx({ accountId: "chq", date: "2026-11-03", amount: -40, description: "SHOP" });
    const refund = tx({
      accountId: "chq",
      date: "2026-11-04",
      amount: 40,
      description: "SHOP REFUND",
    });
    expect(detectTransfers([out, refund], [chequing()])).toEqual([]);
  });

  test("a charge on a credit card is never the outflow side of a transfer", () => {
    // A $60 card purchase and an unrelated $60 deposit must not look like a transfer.
    const purchase = tx({
      accountId: "card",
      date: "2026-11-03",
      amount: -60,
      description: "SHOP",
    });
    const deposit = tx({
      accountId: "chq",
      date: "2026-11-03",
      amount: 60,
      description: "E-TRANSFER",
    });
    expect(detectTransfers([purchase, deposit], [chequing(), card()])).toEqual([]);
  });

  test("leaves existing pairs alone when run again with new data", () => {
    const out = {
      ...tx({ accountId: "chq", date: "2026-11-10", amount: -200, description: "X" }),
      transferPairId: "p1",
    };
    const inn = {
      ...tx({ accountId: "card", date: "2026-11-13", amount: 200, description: "Y" }),
      transferPairId: "p1",
    };
    const nearer = tx({ accountId: "card", date: "2026-11-10", amount: 200, description: "Z" });
    expect(detectTransfers([out, inn, nearer], [chequing(), card()])).toEqual([]);
  });
});
