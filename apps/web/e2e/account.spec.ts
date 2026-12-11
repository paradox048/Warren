import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createHmac, randomBytes } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";

/**
 * A new account from sign-up to deletion: confirm the address from the emailed link, sign
 * in, change the password, sign out, reset a forgotten password, then delete it all. And
 * two-step sign-in, with the app's codes and with backup codes. The app must write its
 * mail to MAIL_OUTBOX_DIR, which playwright.config.ts sets.
 */

const outbox = process.env.MAIL_OUTBOX_DIR ?? "";

/** The link in the newest email to `to` whose subject matches, once it has arrived. */
async function linkFrom(to: string, subject: RegExp): Promise<string> {
  let link: string | null = null;
  await expect
    .poll(
      () => {
        if (!existsSync(outbox)) return null;
        const names = readdirSync(outbox)
          .filter((name) => name.endsWith(".json"))
          .sort();
        for (const name of names.reverse()) {
          const message: unknown = JSON.parse(readFileSync(join(outbox, name), "utf8"));
          if (
            typeof message === "object" &&
            message !== null &&
            "to" in message &&
            "subject" in message &&
            "text" in message &&
            message.to === to &&
            typeof message.subject === "string" &&
            subject.test(message.subject) &&
            typeof message.text === "string"
          ) {
            link = message.text.match(/https?:\/\/\S+token=\S+/)?.[0] ?? null;
            return link;
          }
        }
        return null;
      },
      {
        message: `No email to ${to} arrived in ${outbox}. A dev server that was already running must be restarted with MAIL_OUTBOX_DIR=${outbox}.`,
        timeout: 20_000,
      },
    )
    .not.toBeNull();
  return link ?? "";
}

async function signIn(page: Page, email: string, password: string) {
  await page.goto("/sign-in");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
}

const HOME = "Add an account to see where you stand.";

/** Signs up and confirms the address from the email, then signs in. */
async function newAccount(page: Page, email: string, password: string) {
  await page.goto("/sign-up");
  await page.getByLabel("Name").fill("Test Person");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByLabel("Type the password again").fill(password);
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByRole("heading", { name: "Check your email" })).toBeVisible();

  await page.goto(await linkFrom(email, /Confirm/));
  await expect(page.getByRole("heading", { name: "Address confirmed" })).toBeVisible();

  await signIn(page, email, password);
  await expect(page.getByRole("heading", { level: 1, name: HOME })).toBeVisible();
}

/** RFC 6238: what an authenticator app shows for `base32` at `at`. */
function totp(base32: string, at = Date.now()): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const bits = [...base32.replace(/[\s=]+/g, "").toUpperCase()]
    .map((c) => alphabet.indexOf(c).toString(2).padStart(5, "0"))
    .join("");
  const key = Buffer.from((bits.match(/.{8}/g) ?? []).map((byte) => parseInt(byte, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 30_000)));
  const hash = createHmac("sha1", key).update(counter).digest();
  const offset = (hash.at(-1) ?? 0) & 15;
  return String((hash.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}

/** A 6-digit code the app would not accept now: none of the last, current or next. */
function wrongCode(base32: string): string {
  const near = [-30_000, 0, 30_000].map((shift) => totp(base32, Date.now() + shift));
  for (let n = 0; ; n++) {
    const code = String(n).padStart(6, "0");
    if (!near.includes(code)) return code;
  }
}

/**
 * Forgets Better Auth's sign-in counts. In development every browser shares one address,
 * and the specs together sign in more often than its limit of five a minute.
 */
function clearSignInLimits(): void {
  execFileSync(
    process.execPath,
    [
      "node_modules/tsx/dist/cli.mjs",
      "--env-file-if-exists=../../.env",
      "scripts/e2e-clear-limits.ts",
    ],
    { stdio: "inherit" },
  );
}

/** Answers the second step of signing in with `code`, as an app code or a backup code. */
async function secondStep(page: Page, code: string, method: "app" | "backup") {
  await expect(page.getByRole("heading", { level: 1, name: "Two-step sign-in" })).toBeVisible();
  if (method === "backup")
    await page.getByRole("button", { name: "Use a backup code instead" }).click();
  const label = method === "app" ? "Code from the app" : "Backup code";
  await page.getByLabel(label).filter({ visible: true }).fill(code);
  await page.getByRole("button", { name: "Continue" }).click();
}

const signOut = async (page: Page) => {
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await expect(page).toHaveURL(/\/sign-in$/);
};

test("sign up, confirm, change and reset the password, then delete the account", async ({
  page,
}) => {
  const email = `signup-${randomBytes(6).toString("hex")}@warren.test`;
  const first = randomBytes(12).toString("base64url");
  const second = randomBytes(12).toString("base64url");
  const third = randomBytes(12).toString("base64url");

  // Sign up. No session until the address is confirmed.
  await newAccount(page, email, first);

  // Change the password on Settings.
  await page.getByRole("link", { name: "Settings", exact: true }).click();
  const password = page.getByRole("region", { name: "Password", exact: true });
  await password.getByRole("button", { name: "Change password" }).click();
  await password.getByLabel("Current password").fill(first);
  await password.getByLabel("New password", { exact: true }).fill(second);
  await password.getByLabel("Type the new password again").fill(second);
  await password.getByRole("button", { name: "Change password" }).click();
  await expect(password.getByText(/^Password changed\./)).toBeVisible();
  const log = page.getByRole("region", { name: "Recent security activity" });
  await expect(log.getByText("Password changed", { exact: true })).toBeVisible();
  await expect(log.getByText("Signed in", { exact: true })).toBeVisible();

  // Sign out; the old password no longer works.
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await expect(page).toHaveURL(/\/sign-in$/);
  await signIn(page, email, first);
  // Scoped to the page: Next also announces each navigation in an alert of its own.
  await expect(page.getByRole("main").getByRole("alert")).toHaveText(
    "That email and password do not match an account.",
  );

  // Forgot it: reset by email.
  await page.getByRole("link", { name: "Forgot your password?" }).click();
  // Next keeps the sign-in page in the document, hidden, and it has an Email field too.
  await expect(page.getByRole("heading", { level: 1, name: "Reset your password" })).toBeVisible();
  await page.getByLabel("Email").filter({ visible: true }).fill(email);
  await page.getByRole("button", { name: "Send the link" }).click();
  await expect(page.getByRole("heading", { name: "Check your email" })).toBeVisible();
  await page.goto(await linkFrom(email, /Reset/));
  await page.getByLabel("New password", { exact: true }).fill(third);
  await page.getByLabel("Type the new password again").fill(third);
  await page.getByRole("button", { name: "Save the new password" }).click();
  await expect(page.getByRole("heading", { name: "Password changed" })).toBeVisible();

  await page.getByRole("link", { name: "Sign in with the new password" }).click();
  await signIn(page, email, third);
  await expect(
    page.getByRole("heading", { level: 1, name: "Add an account to see where you stand." }),
  ).toBeVisible();

  // Delete the account and everything in it.
  await page.getByRole("link", { name: "Settings", exact: true }).click();
  const remove = page.getByRole("region", { name: "Delete my account" });
  await remove.getByRole("button", { name: "Delete my account" }).click();
  await remove.getByLabel("Your password").fill(third);
  await remove.getByLabel("Type DELETE to confirm").fill("DELETE");
  await remove.getByRole("button", { name: "Delete my account" }).click();
  await expect(page).toHaveURL(/\/sign-in$/);
  await expect(page.getByText("Your account and everything in it were deleted.")).toBeVisible();
  await signIn(page, email, third);
  // Scoped to the page: Next also announces each navigation in an alert of its own.
  await expect(page.getByRole("main").getByRole("alert")).toHaveText(
    "That email and password do not match an account.",
  );
});

test("two-step sign-in asks for a code, refuses a wrong one, and takes each backup code once", async ({
  page,
}) => {
  clearSignInLimits();
  const email = `twostep-${randomBytes(6).toString("hex")}@warren.test`;
  const password = randomBytes(12).toString("base64url");
  await newAccount(page, email, password);

  // Turn it on: the setup key goes into the app, and a code from it confirms.
  await page.getByRole("link", { name: "Settings", exact: true }).click();
  const twoStep = page.getByRole("region", { name: "Two-step sign-in" });
  await twoStep.getByRole("button", { name: "Set up two-step sign-in" }).click();
  await twoStep.getByLabel("Your password").fill(password);
  await twoStep.getByRole("button", { name: "Continue" }).click();
  const key = (await twoStep.getByTestId("setup-key").textContent()) ?? "";
  const backupCodes = await twoStep
    .getByRole("list", { name: "Backup codes" })
    .getByRole("listitem")
    .allTextContents();
  expect(backupCodes.length).toBeGreaterThan(0);
  const [backup = ""] = backupCodes;
  await twoStep.getByLabel("Code from the app").fill(totp(key));
  await twoStep.getByRole("button", { name: "Turn on two-step sign-in" }).click();
  await expect(twoStep.getByText(/^Two-step sign-in is on\./)).toBeVisible();
  await signOut(page);

  // The password alone is not enough; a wrong code is refused, the right one signs in.
  await signIn(page, email, password);
  await secondStep(page, wrongCode(key), "app");
  await expect(page.getByRole("main").getByRole("alert")).toBeVisible();
  await expect(page).toHaveURL(/\/two-factor$/);
  await page.getByLabel("Code from the app").filter({ visible: true }).fill(totp(key));
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByRole("heading", { level: 1, name: HOME })).toBeVisible();
  await signOut(page);

  // A backup code works once.
  await signIn(page, email, password);
  await secondStep(page, backup, "backup");
  await expect(page.getByRole("heading", { level: 1, name: HOME })).toBeVisible();
  await signOut(page);
  await signIn(page, email, password);
  await secondStep(page, backup, "backup");
  await expect(page.getByRole("main").getByRole("alert")).toBeVisible();
  await expect(page).toHaveURL(/\/two-factor$/);
});
