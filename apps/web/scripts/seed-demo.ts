/**
 * Creates the demo user and fills it with the synthetic household, by running the real
 * pipeline over made-up data. Nothing in it is real.
 *
 *   pnpm demo:seed            create it if it is not there
 *   pnpm demo:seed --reset    delete the demo user and build it again, dated from today
 *
 * Sign in with DEMO_EMAIL and DEMO_PASSWORD from .env (defaults are in .env.example).
 */
import { deleteUserByEmail, findUserIdByEmail } from "@warren/db";
import { MIN_PASSWORD_LENGTH } from "../src/server/auth/auth";
import { seedDemo } from "../src/server/sync/seed-demo";
import { todayIn } from "../src/server/today";
import { fail, openForScript } from "./shared";

const email = process.env.DEMO_EMAIL ?? "demo@warren.test";
const password = process.env.DEMO_PASSWORD ?? "";
if (password.length < MIN_PASSWORD_LENGTH) {
  fail(
    `DEMO_PASSWORD must be set to at least ${MIN_PASSWORD_LENGTH} characters. See .env.example.`,
  );
}

// Wrapped in a function because this package compiles scripts as CommonJS.
async function main(): Promise<void> {
  const { db, auth, close } = await openForScript();
  try {
    // Deleting the user removes everything under it.
    if (process.argv.includes("--reset")) await deleteUserByEmail(db, email);
    let userId = await findUserIdByEmail(db, email);
    if (userId === null) {
      await auth.api.signUpEmail({ body: { email, password, name: "Demo" } });
      userId = await findUserIdByEmail(db, email);
    }
    if (userId === null) fail("The demo user could not be created.");
    const seeded = await seedDemo(db, userId, todayIn());
    console.log(
      seeded
        ? `Demo household created for ${email}.`
        : `${email} already has data. Use --reset to rebuild it.`,
    );
  } finally {
    await close();
  }
}

void main();
