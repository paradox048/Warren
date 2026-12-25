/**
 * A synthetic Canadian household: twelve months of accounts and transactions ending on
 * a given day. It is the end-to-end fixture for detection and the dataset behind demo
 * mode. Every name, merchant reference and amount is made up.
 *
 * The data is generated relative to `today`, so the demo always looks current, and from
 * a fixed seed, so the same day always produces the same data.
 */
import { addDays, addMonths, daysBetween, type IsoDate } from "../dates";
import { normaliseMerchant } from "../merchants/normalise";
import type { Account, Holding, Transaction } from "../model";

export interface DemoData {
  readonly accounts: Account[];
  readonly transactions: Transaction[];
  readonly holdings: Holding[];
}

export const DEMO_ACCOUNT_IDS = {
  chequing: "demo-chequing",
  card: "demo-card",
  savings: "demo-savings",
  tfsa: "demo-tfsa",
  usd: "demo-usd",
  car: "demo-car",
} as const;

/** Small deterministic random generator (mulberry32), so the demo never changes by chance. */
function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function buildDemoData(today: IsoDate): DemoData {
  const A = DEMO_ACCOUNT_IDS;
  const start = addMonths(today, -12);
  const random = seeded(20261209);
  const transactions: Transaction[] = [];
  let n = 0;

  const add = (
    accountId: string,
    date: IsoDate,
    dollars: number,
    description: string,
    currency = "CAD",
  ): void => {
    if (date < start || date > today) return;
    n += 1;
    transactions.push({
      id: `demo-tx-${n}`,
      accountId,
      date,
      amount: Math.round(dollars * 100),
      currency,
      description,
      merchant: normaliseMerchant(description),
      category: null,
      source: "import",
      providerId: null,
      transferPairId: null,
      seriesId: null,
    });
  };

  /** The given day of each of the last 13 months, oldest first. */
  const monthly = (day: number): IsoDate[] => {
    const firstOfThisMonth = `${today.slice(0, 8)}01`;
    return Array.from({ length: 14 }, (_, i) =>
      addDays(addMonths(firstOfThisMonth, i - 13), day - 1),
    );
  };
  const monthsAgo = (date: IsoDate) => daysBetween(date, today) / 30.44;

  // --- Income: paid every second Friday -------------------------------------------
  // The most recent payday was 12 days ago, so the next one is two days from "today".
  // It covers the pay period with the rent in it too, so every period keeps money and
  // the browser journey can set aside what the last one kept, whatever day it runs.
  const lastPayday = addDays(today, -12);
  for (let i = 0; i < 27; i++) {
    add(
      A.chequing,
      addDays(lastPayday, -14 * i),
      2880.15,
      "PAYROLL DEPOSIT NORTHWIND ANALYTICS INC",
    );
  }

  // --- Bills from chequing ---------------------------------------------------------
  for (const date of monthly(1)) {
    add(A.chequing, date, -1950, "INTERNET BANKING E-TRANSFER 105011223344 M PATEL");
  }
  for (const date of monthly(15)) {
    add(A.chequing, date, -142.33, "PREAUTHORIZED DEBIT INTACT INS 00481516");
  }
  const hydro = [
    96.4, 141.2, 158.9, 149.3, 118.6, 84.1, 71.5, 93.8, 127.4, 104.2, 79.6, 88.3, 121.7, 150.2,
  ];
  monthly(22).forEach((date, i) => {
    add(A.chequing, date, -(hydro[i] ?? 100), "INTERNET BILL PAY 000000778899 TORONTO HYDRO");
  });
  // Gym, every two weeks by pre-authorised debit.
  for (let i = 0; i < 27; i++) {
    add(
      A.chequing,
      addDays(today, -5 - 14 * i),
      -32.99,
      "PREAUTHORIZED DEBIT GOODLIFE FITNESS 4471",
    );
  }

  // --- Regular saving: chequing to the TFSA, arriving a day later -------------------
  // On the 15th, at least fourteen days from any 1st, so the saving and the rent never
  // fall in one pay period, not even in February.
  for (const date of monthly(15)) {
    add(A.chequing, date, -600, "INTERNET TRANSFER 000000556677");
    add(A.tfsa, addDays(date, 1), 600, "CONTRIBUTION");
  }

  // --- Subscriptions and bills on the credit card -----------------------------------
  for (const date of monthly(5)) {
    // Netflix raised its price three months ago.
    add(A.card, date, monthsAgo(date) > 3.2 ? -16.49 : -18.99, "NETFLIX.COM 866-579-7172 ON");
  }
  for (const date of monthly(9)) add(A.card, date, -11.99, "SPOTIFY P1A2B3C4D5 STOCKHOLM");
  for (const date of monthly(4)) add(A.card, date, -3.99, "APPLE.COM/BILL 866-712-7753 ON");
  for (const date of monthly(19)) add(A.card, date, -10.99, "APPLE.COM/BILL 866-712-7753 ON");
  for (const date of monthly(10)) add(A.card, date, -85, "ROGERS 888-764-3771 ON");
  const chatgpt = [
    27.41, 27.63, 27.12, 27.88, 27.5, 27.71, 27.36, 27.94, 27.22, 27.58, 27.8, 27.45, 27.67, 27.3,
  ];
  monthly(3).forEach((date, i) => {
    add(A.card, date, -(chatgpt[i] ?? 27.5), "OPENAI *CHATGPT SUBSCR");
  });
  // Crave was cancelled about five months ago.
  for (const date of monthly(10)) {
    if (monthsAgo(date) > 5) add(A.card, date, -9.99, "CRAVE 888-272-8388 ON");
  }
  // Disney+ is new: only two charges so far.
  for (const date of monthly(7).slice(-2)) add(A.card, date, -14.99, "DISNEY PLUS 888-9057888 CA");
  // One yearly renewal, four months ago.
  add(A.card, addDays(addMonths(today, -4), 3), -65, "COSTCO MEMBERSHIP RENEWAL");
  // The same merchant as a subscription, but one-off purchases: must not confuse it.
  add(A.card, addDays(addMonths(today, -7), 11), -1.39, "APPLE.COM/BILL 866-712-7753 ON");
  add(A.card, addDays(addMonths(today, -2), 23), -6.99, "APPLE.COM/BILL 866-712-7753 ON");

  // --- Everyday spending on the card: irregular on purpose --------------------------
  const everyday: readonly (readonly [string, number, number, number])[] = [
    // description, lowest amount, highest amount, average days between visits
    ["LOBLAWS 1024 TORONTO ON", 38, 164, 6],
    ["NO FRILLS #3382 TORONTO ON", 22, 97, 11],
    ["TIM HORTONS #1234 TORONTO ON", 2.5, 14, 4],
    ["PETRO-CANADA 91234 TORONTO ON", 41, 88, 13],
    ["SHOPPERS DRUG MART #08 TORONTO ON", 8, 62, 17],
    ["UBER CANADA/UBERTRIP TORONTO ON", 9, 46, 9],
    ["AMAZON.CA*1Z2Y3X4W5 AMAZON.CA BC", 12, 140, 15],
    ["LCBO/RAO #0217 TORONTO ON", 18, 74, 19],
    ["SQ *CORNER BAKERY Toronto ON", 4, 21, 8],
    ["PRESTO FARE TORONTO ON", 10, 40, 12],
  ];
  for (const [description, low, high, spacing] of everyday) {
    let date = addDays(start, Math.floor(random() * spacing));
    while (date <= today) {
      const dollars = low + random() * (high - low);
      add(A.card, date, -Math.round(dollars * 100) / 100, description);
      // Gaps vary from a third of the average to nearly double it.
      date = addDays(date, 1 + Math.floor(spacing * (0.33 + random() * 1.6)));
    }
  }

  // --- Paying the card from chequing each month -------------------------------------
  const payments = [
    1240.5, 1388.12, 1102.77, 1455.9, 1290.31, 1178.64, 1512.08, 1334.2, 1267.45, 1401.36, 1189.9,
    1356.71, 1298.03, 1420.6,
  ];
  monthly(25).forEach((date, i) => {
    const dollars = payments[i] ?? 1300;
    add(A.chequing, date, -dollars, "INTERNET BANKING PAYMENT TO CIBC VISA");
    add(A.card, addDays(date, 1), dollars, "PAYMENT THANK YOU/PAIEMENT MERCI");
  });

  transactions.sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));

  const accounts: Account[] = [
    {
      id: A.chequing,
      connectionId: null,
      name: "Everyday Chequing",
      type: "chequing",
      registeredType: "none",
      currency: "CAD",
      balance: 341287,
      balanceAsOf: today,
      isSpending: true,
    },
    {
      id: A.card,
      connectionId: null,
      name: "Cashback Visa",
      type: "credit",
      registeredType: "none",
      currency: "CAD",
      balance: -128640,
      balanceAsOf: today,
      isSpending: true,
    },
    {
      id: A.savings,
      connectionId: null,
      name: "High Interest Savings",
      type: "savings",
      registeredType: "none",
      currency: "CAD",
      balance: 850000,
      balanceAsOf: today,
      isSpending: false,
    },
    {
      id: A.tfsa,
      connectionId: null,
      name: "Questrade TFSA",
      type: "investment",
      registeredType: "tfsa",
      currency: "CAD",
      balance: 2431055,
      balanceAsOf: today,
      isSpending: false,
    },
    {
      id: A.usd,
      connectionId: null,
      name: "Questrade Margin (USD)",
      type: "investment",
      registeredType: "none",
      currency: "USD",
      balance: 512000,
      balanceAsOf: today,
      isSpending: false,
    },
    {
      id: A.car,
      connectionId: null,
      name: "Car",
      type: "asset",
      registeredType: "none",
      currency: "CAD",
      balance: 1450000,
      balanceAsOf: today,
      isSpending: false,
    },
  ];

  const holdings: Holding[] = [
    {
      id: "demo-h1",
      accountId: A.tfsa,
      symbol: "XEQT",
      name: "iShares Core Equity ETF Portfolio",
      quantity: 520,
      value: 1872000,
      currency: "CAD",
      asOf: today,
    },
    {
      id: "demo-h2",
      accountId: A.tfsa,
      symbol: "CASH",
      name: "Purpose High Interest Savings ETF",
      quantity: 111.811,
      value: 559055,
      currency: "CAD",
      asOf: today,
    },
    {
      id: "demo-h3",
      accountId: A.usd,
      symbol: "VTI",
      name: "Vanguard Total Stock Market ETF",
      quantity: 14,
      value: 427000,
      currency: "USD",
      asOf: today,
    },
    {
      id: "demo-h4",
      accountId: A.usd,
      symbol: "USD",
      name: "Cash",
      quantity: 850,
      value: 85000,
      currency: "USD",
      asOf: today,
    },
  ];

  return { accounts, transactions, holdings };
}
