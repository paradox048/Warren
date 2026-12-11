/**
 * Creates a user. The address is taken as confirmed, so the user can sign in at once.
 *
 *   pnpm user:create you@example.com "Your Name"
 *
 * The password is read from NEW_USER_PASSWORD when set. Otherwise one is generated and
 * printed once, here in your terminal; it is not stored anywhere readable.
 */
import { randomBytes } from "node:crypto";
import { MIN_PASSWORD_LENGTH } from "../src/server/auth/auth";
import { fail, openForScript } from "./shared";

const [email, name] = process.argv.slice(2);
if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
  fail('Usage: pnpm user:create you@example.com "Your Name"');
}

const given = process.env.NEW_USER_PASSWORD;
if (given !== undefined && given.length < MIN_PASSWORD_LENGTH) {
  fail(`NEW_USER_PASSWORD must be at least ${MIN_PASSWORD_LENGTH} characters.`);
}
const password = given ?? randomBytes(18).toString("base64url");

// Wrapped in a function because this package compiles scripts as CommonJS.
async function main(): Promise<void> {
  const { auth, close } = await openForScript();
  try {
    await auth.api.signUpEmail({
      body: { email, password, name: name ?? email.split("@")[0] ?? "User" },
    });
    console.log(`Created ${email}.`);
    if (given === undefined) console.log(`Password (shown once): ${password}`);
  } catch (error) {
    fail(`Could not create the user: ${error instanceof Error ? error.message : "unknown error"}`);
  } finally {
    await close();
  }
}

void main();
