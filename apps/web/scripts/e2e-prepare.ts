/**
 * Prepares the browser journey: a fresh user with nothing in it, and two synthetic
 * statements to import, written outside the repository.
 *
 *   tsx scripts/e2e-prepare.ts <email> <output directory>
 *
 * The password comes from E2E_PASSWORD. Every name and figure is made up.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildDemoData, DEMO_ACCOUNT_IDS } from "@warren/core/testing";
import { clearRateLimits, deleteUserByEmail } from "@warren/db";
import { todayIn } from "../src/server/today";
import { fail, openForScript } from "./shared";

const [email, directory] = process.argv.slice(2);
const password = process.env.E2E_PASSWORD;
if (!email || !email.endsWith("@warren.test") || !directory || !password) {
  fail("Usage: E2E_PASSWORD=... tsx scripts/e2e-prepare.ts someone@warren.test <output directory>");
}

const cell = (text: string) => (/[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text);
const dollars = (cents: number) => (Math.abs(cents) / 100).toFixed(2);

async function main(): Promise<void> {
  const { db, auth, close } = await openForScript();
  try {
    await deleteUserByEmail(db, email as string);
    // Each run signs in and signs up several times; earlier runs must not count against it.
    await clearRateLimits(db);
    await auth.api.signUpEmail({
      body: { email: email as string, password: password as string, name: "Journey" },
    });

    const demo = buildDemoData(todayIn());
    mkdirSync(directory as string, { recursive: true });
    const result: Record<string, { file: string; balance: string; rows: number }> = {};
    for (const [key, id] of [
      ["chequing", DEMO_ACCOUNT_IDS.chequing],
      ["card", DEMO_ACCOUNT_IDS.card],
    ] as const) {
      const account = demo.accounts.find((a) => a.id === id);
      if (!account) throw new Error(`The demo household has no ${key} account`);
      const rows = demo.transactions.filter((t) => t.accountId === id);
      // CIBC's layout: date, description, money out, money in.
      const lines = rows.map((t) =>
        [
          t.date,
          cell(t.description),
          t.amount < 0 ? dollars(t.amount) : "",
          t.amount > 0 ? dollars(t.amount) : "",
        ].join(","),
      );
      const file = join(directory as string, `${key}.csv`);
      writeFileSync(file, `${lines.join("\n")}\n`, "utf8");
      result[key] = { file, balance: dollars(account.balance), rows: rows.length };
    }
    console.log(JSON.stringify(result));
  } finally {
    await close();
  }
}

main().catch((error: unknown) =>
  fail(error instanceof Error ? error.message : "Could not prepare the journey"),
);
