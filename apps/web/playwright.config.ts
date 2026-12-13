import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig, devices } from "@playwright/test";

const baseURL = process.env.E2E_BASE_URL ?? "http://localhost:3000";
// A server Playwright starts listens where E2E_BASE_URL points, and APP_URL follows, so
// the tests can run on another port while something else holds 3000.
const port = new URL(baseURL).port || "3000";

// Where the app writes emails during the tests, so a test can follow the links in them.
// A server Playwright starts inherits it; one that was already running must have been
// started with the same MAIL_OUTBOX_DIR, or the account spec cannot read its mail.
process.env.MAIL_OUTBOX_DIR ??= join(tmpdir(), "warren-e2e-outbox");

/**
 * The browser journey (plan M7). It needs the database running (`docker compose up -d`)
 * and a filled-in .env; it starts the app itself unless one is already running.
 */
export default defineConfig({
  testDir: "e2e",
  globalSetup: "./e2e/global-setup.ts",
  timeout: 120_000,
  expect: { timeout: 15_000 },
  workers: 1,
  reporter: [["list"]],
  use: { baseURL, trace: "retain-on-failure" },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    command: `pnpm exec next dev --port ${port}`,
    env: { APP_URL: baseURL },
    url: `${baseURL}/sign-in`,
    reuseExistingServer: true,
    timeout: 120_000,
  },
});
