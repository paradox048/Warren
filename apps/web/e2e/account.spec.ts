import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";

/**
 * A new account from sign-up to deletion: confirm the address from the emailed link, sign
 * in, change the password, sign out, reset a forgotten password, then delete it all. The
 * app must write its mail to MAIL_OUTBOX_DIR, which playwright.config.ts sets.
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

test("sign up, confirm, change and reset the password, then delete the account", async ({
  page,
}) => {
  const email = `signup-${randomBytes(6).toString("hex")}@warren.test`;
  const first = randomBytes(12).toString("base64url");
  const second = randomBytes(12).toString("base64url");
  const third = randomBytes(12).toString("base64url");

  // Sign up. No session until the address is confirmed.
  await page.goto("/sign-up");
  await page.getByLabel("Name").fill("Test Person");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(first);
  await page.getByLabel("Type the password again").fill(first);
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByRole("heading", { name: "Check your email" })).toBeVisible();

  await page.goto(await linkFrom(email, /Confirm/));
  await expect(page.getByRole("heading", { name: "Address confirmed" })).toBeVisible();

  await signIn(page, email, first);
  await expect(
    page.getByRole("heading", { level: 1, name: "Add an account to see where you stand." }),
  ).toBeVisible();

  // Change the password on Settings.
  await page.getByRole("link", { name: "Settings", exact: true }).click();
  const password = page.getByRole("region", { name: "Password", exact: true });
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
