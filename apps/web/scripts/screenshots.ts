/**
 * Takes the screenshots in docs/screenshots from a throwaway user holding the synthetic
 * demo household. Nothing in them is real. The app must be running (`pnpm dev`).
 *
 *   pnpm --filter @warren/web screenshots
 *
 * It then breaks a made-up connection to show what Warren offers when a bank stops
 * answering, and deletes the user when it is done.
 */
import { randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { chromium, type Browser, type Page } from "@playwright/test";
import { createConnection, deleteUserByEmail, findUserIdByEmail } from "@warren/db";
import { FakeProvider, ProviderError } from "@warren/providers";
import { addDays } from "@warren/core";
import { runSync } from "../src/server/sync/run-sync";
import { seedDemo } from "../src/server/sync/seed-demo";
import { todayIn } from "../src/server/today";
import { fail, openForScript } from "./shared";

const baseUrl = process.env.APP_URL ?? "http://localhost:3000";
const out = resolve(process.argv[2] ?? "../../docs/screenshots");
const email = `screenshots-${randomBytes(4).toString("hex")}@warren.test`;
const password = randomBytes(18).toString("base64url");

const DESKTOP = { width: 1280, height: 900 };
const PHONE = { width: 390, height: 844 };

async function signIn(browser: Browser, viewport: typeof DESKTOP): Promise<Page> {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 2 });
  const page = await context.newPage();
  await page.goto(`${baseUrl}/sign-in`);
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.getByRole("link", { name: "Accounts", exact: true }).first().waitFor();
  return page;
}

async function shoot(page: Page, path: string, name: string): Promise<void> {
  await page.goto(`${baseUrl}${path}`);
  await page.waitForLoadState("networkidle");
  await page.screenshot({ path: join(out, `${name}.png`), fullPage: true });
  console.log(`  ${name}.png`);
}

/** A made-up bank that answers once and then asks for a new sign-in. */
async function breakAConnection(
  db: Parameters<typeof runSync>[0],
  userId: string,
  today: string,
): Promise<void> {
  const connection = await createConnection(db, userId, {
    provider: "plaid",
    institution: "Maple Credit Union",
    providerItemId: `screenshots-${randomBytes(4).toString("hex")}`,
    accessTokenEnc: "not-a-token",
  });
  const fake = new FakeProvider();
  const asOf = addDays(today, -4);
  fake.accounts = [
    {
      providerAccountId: "mcu-chq",
      name: "Joint Chequing",
      type: "chequing",
      currency: "CAD",
      balance: 184250,
      balanceAsOf: asOf,
    },
    {
      providerAccountId: "mcu-sav",
      name: "Rainy Day Savings",
      type: "savings",
      currency: "CAD",
      balance: 620000,
      balanceAsOf: asOf,
    },
  ];
  fake.page(null, {
    added: [
      {
        providerAccountId: "mcu-chq",
        providerId: "mcu-1",
        date: addDays(today, -6),
        amount: -6420,
        currency: "CAD",
        description: "CORNER GROCER",
      },
    ],
    removed: [],
    cursor: "c1",
    hasMore: false,
  });
  const deps = { provider: fake, decrypt: () => "not-a-token", today: asOf };
  await runSync(db, deps, userId, connection.id);
  fake.failAlways = new ProviderError("auth", "LOGIN_REQUIRED", "Sign in again.");
  await runSync(db, { ...deps, today }, userId, connection.id);
}

async function main(): Promise<void> {
  try {
    await fetch(`${baseUrl}/sign-in`);
  } catch {
    fail(`Nothing is answering at ${baseUrl}. Start the app with: pnpm dev`);
  }
  mkdirSync(out, { recursive: true });
  const { db, auth, close } = await openForScript();
  const browser = await chromium.launch();
  try {
    await auth.api.signUpEmail({ body: { email, password, name: "Demo" } });
    const userId = await findUserIdByEmail(db, email);
    if (userId === null) fail("The throwaway user could not be created.");
    const today = todayIn();
    await seedDemo(db, userId, today);

    console.log(`Writing to ${out}`);
    const visitor = await (
      await browser.newContext({ viewport: DESKTOP, deviceScaleFactor: 2 })
    ).newPage();
    await shoot(visitor, "/sign-in", "sign-in");
    const desktop = await signIn(browser, DESKTOP);
    await shoot(desktop, "/", "home");
    await shoot(desktop, "/recurring", "recurring");
    await shoot(desktop, "/transactions", "transactions");
    await shoot(desktop, "/accounts", "accounts");
    await shoot(desktop, "/net-worth", "net-worth");
    await shoot(desktop, "/settings", "settings");
    const phone = await signIn(browser, PHONE);
    await shoot(phone, "/", "home-phone");

    await breakAConnection(db, userId, today);
    await shoot(desktop, "/accounts", "accounts-broken-connection");
    await shoot(desktop, "/", "home-broken-connection");
    await shoot(phone, "/accounts", "accounts-broken-connection-phone");
  } finally {
    await browser.close();
    await deleteUserByEmail(db, email);
    await close();
  }
}

void main();
