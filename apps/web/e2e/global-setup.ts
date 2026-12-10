import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const JOURNEY_EMAIL = "journey@warren.test";

/** Creates the journey's user and statements, and hands their details to the tests. */
export default function globalSetup(): void {
  const password = randomBytes(18).toString("base64url");
  const directory = mkdtempSync(join(tmpdir(), "warren-journey-"));
  const output = execFileSync(
    process.execPath,
    [
      "node_modules/tsx/dist/cli.mjs",
      "--env-file-if-exists=../../.env",
      "scripts/e2e-prepare.ts",
      JOURNEY_EMAIL,
      directory,
    ],
    { env: { ...process.env, E2E_PASSWORD: password }, encoding: "utf8" },
  );
  const lastLine = output.trim().split("\n").at(-1) ?? "{}";
  process.env.E2E_PASSWORD = password;
  process.env.E2E_STATEMENTS = lastLine;
}
