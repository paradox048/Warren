import { expect, test, type Page } from "@playwright/test";
import { JOURNEY_EMAIL } from "./global-setup";

interface Statement {
  file: string;
  balance: string;
  rows: number;
}

const cents = (text: string) => {
  const sign = /[\u2212-]/.test(text) ? -1 : 1;
  return sign * Math.round(Number(text.replace(/[^0-9.]/g, "")) * 100);
};
const spare = async (page: Page) => cents(await page.getByTestId("spare").innerText());

test("sign in, import statements, and use the home screen", async ({ page }) => {
  const statements = JSON.parse(process.env.E2E_STATEMENTS ?? "{}") as {
    chequing: Statement;
    card: Statement;
  };

  // Signed out, every screen leads to sign-in.
  await page.goto("/");
  await expect(page).toHaveURL(/\/sign-in$/);
  await page.getByLabel("Email").fill(JOURNEY_EMAIL);
  await page.getByLabel("Password").fill(process.env.E2E_PASSWORD ?? "");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(
    page.getByRole("heading", { level: 1, name: "Add an account to see where you stand." }),
  ).toBeVisible();

  // Two accounts by hand.
  await page.getByRole("link", { name: "Accounts", exact: true }).click();
  const add = page.getByRole("region", { name: "Add an account" });
  const accounts = [
    ["Everyday Chequing", "Chequing", statements.chequing],
    ["Cashback Visa", "Credit card", statements.card],
  ] as const;
  for (const [name, type, statement] of accounts) {
    await add.getByLabel("Name").fill(name);
    await add.getByLabel("Type").selectOption({ label: type });
    await add.getByLabel(/Balance|Amount owed/).fill(statement.balance);
    await add.getByRole("button", { name: "Add account" }).click();
    await expect(page.getByRole("listitem").filter({ hasText: name })).toBeVisible();
  }

  // With balances and no history, Home claims nothing about bills, and says what to do.
  await page.getByRole("link", { name: "Home", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    "Warren knows your balance, not your bills yet.",
  );
  await expect(page.getByTestId("spare")).toHaveCount(0);
  await expect(page.getByRole("region", { name: "The next 30 days" })).toHaveCount(0);
  await page.getByRole("link", { name: "Import or connect" }).click();

  // Each account filled from a statement.
  for (const [name, , statement] of accounts) {
    const row = page.getByRole("listitem").filter({ hasText: name });
    await row.getByRole("button", { name: "Import a statement" }).click();
    await row.getByLabel("Statement file").setInputFiles(statement.file);
    await row.getByRole("button", { name: "Import", exact: true }).click();
    await expect(
      row.getByText(`Added ${statement.rows} transactions. None were duplicates.`),
    ).toBeVisible();

    // The same file again adds nothing.
    await row.getByLabel("Statement file").setInputFiles(statement.file);
    await row.getByRole("button", { name: "Import", exact: true }).click();
    await expect(
      row.getByText(`Added 0 transactions. Skipped ${statement.rows} Warren already had.`),
    ).toBeVisible();
  }

  // Home says whether everything is covered, and shows the sum behind the spare figure.
  await page.getByRole("link", { name: "Home", exact: true }).click();
  const headline = page.getByRole("heading", { level: 1 });
  await expect(headline).toHaveText(/^Everything is covered/);
  await expect(headline).not.toContainText("$");
  const before = await spare(page);
  expect(before).toBeGreaterThan(0);

  // Answering a review question changes what is counted.
  const basedOn = page.getByText(/^Based on \d+ regular charges?/);
  const countedBefore = await basedOn.innerText();
  const review = page.getByRole("region", { name: "Needs a yes or no" });
  await review
    .getByRole("button", { name: /^Yes, / })
    .first()
    .click();
  await expect(basedOn).not.toHaveText(countedBefore);
  const afterAnswer = await spare(page);

  // Setting an amount aside lowers spare by exactly that amount; undo restores it.
  const kept = page.getByRole("region", { name: "Kept" });
  const setAside = kept.getByRole("button", { name: /^Set the .* aside$/ });
  const amount = cents(await setAside.innerText());
  expect(amount).toBeGreaterThan(0);
  await setAside.click();
  await expect(page.getByText("set aside by you")).toBeVisible();
  await expect.poll(() => spare(page)).toBe(afterAnswer - amount);
  await kept.getByRole("button", { name: "Undo" }).click();
  await expect.poll(() => spare(page)).toBe(afterAnswer);

  // A what-if purchase larger than what is spare says how short it would leave you.
  const chart = page.getByRole("region", { name: "The next 30 days" });
  await chart.getByLabel("What if I spend").fill(String(Math.ceil(afterAnswer / 100) + 5000));
  await expect(chart.getByText(/^With that, you would be \$[\d,.]+ short/)).toBeVisible();
  // The what-if never changes the real figure.
  expect(await spare(page)).toBe(afterAnswer);
});
