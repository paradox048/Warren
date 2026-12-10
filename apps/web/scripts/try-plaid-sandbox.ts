/**
 * Runs the Plaid adapter against Plaid's sandbox, end to end, without a browser:
 *
 *   pnpm --filter @warren/web try:plaid
 *
 * It makes a pretend bank connection, reads it, and removes it again. Nothing is
 * written to Warren's database. It refuses to run unless PLAID_ENV is sandbox, and it
 * never prints a key or a token. Sandbox data is made up by Plaid.
 */
import { createPlaidProvider, ProviderError } from "@warren/providers";
import { fail } from "./shared";

const { PLAID_CLIENT_ID: clientId, PLAID_SECRET: secret, PLAID_ENV: environment } = process.env;
if (!clientId || !secret) fail("PLAID_CLIENT_ID and PLAID_SECRET must be set in .env.");
if (environment !== "sandbox") fail("This only runs with PLAID_ENV=sandbox.");

const today = new Date().toLocaleDateString("en-CA", { timeZone: "America/Toronto" });
const plaid = createPlaidProvider({ clientId, secret, environment: "sandbox", today: () => today });

async function sandbox<T>(path: string, body: Record<string, unknown>): Promise<T> {
  const response = await fetch(`https://sandbox.plaid.com${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ client_id: clientId, secret, ...body }),
  });
  const parsed = (await response.json()) as T & { error_code?: string; error_message?: string };
  if (!response.ok) throw new Error(`${path}: ${parsed.error_code} ${parsed.error_message}`);
  return parsed;
}

const step = async <T>(name: string, run: () => Promise<T>): Promise<T> => {
  try {
    const result = await run();
    console.log(`ok    ${name}`);
    return result;
  } catch (error) {
    const why =
      error instanceof ProviderError
        ? `${error.kind} ${error.code}: ${error.reason}`
        : error instanceof Error
          ? error.message
          : "unknown";
    console.log(`FAIL  ${name}: ${why}`);
    throw error;
  }
};

async function main(): Promise<void> {
  const session = await step("start a connection (link token)", () =>
    plaid.beginConnect("sandbox-user"),
  );
  console.log(`      kind ${session.kind}, value ${session.value?.length ?? 0} characters`);

  const institutions = await step("list Canadian sandbox institutions", () =>
    sandbox<{ institutions: { institution_id: string; name: string; products: string[] }[] }>(
      "/institutions/get",
      { count: 20, offset: 0, country_codes: ["CA"] },
    ),
  );
  const usable = institutions.institutions.filter((i) => i.products.includes("transactions"));
  console.log(
    `      ${institutions.institutions.length} listed, ${usable.length} with transactions`,
  );
  const institution = usable[0] ?? institutions.institutions[0];
  if (!institution) fail("Plaid's sandbox listed no Canadian institution.");
  console.log(`      using ${institution.name} (${institution.institution_id})`);

  const made = await step("pretend the user signed in (sandbox public token)", () =>
    sandbox<{ public_token: string }>("/sandbox/public_token/create", {
      institution_id: institution.institution_id,
      initial_products: ["transactions"],
    }),
  );

  const connected = await step("finish the connection", () =>
    plaid.completeConnect("sandbox-user", {
      publicToken: made.public_token,
      institution: institution.name,
    }),
  );
  const ref = {
    connectionId: "sandbox",
    providerItemId: connected.providerItemId,
    accessToken: connected.accessToken,
  };

  try {
    const accounts = await step("read accounts", () => plaid.fetchAccounts(ref));
    for (const a of accounts) {
      console.log(
        `      ${a.type.padEnd(10)} ${a.currency} ${String(a.balance).padStart(10)} cents  ${a.name}`,
      );
    }

    // History takes Plaid a little while to prepare after a new connection.
    let page = await step("sync transactions", () => plaid.fetchActivity(ref, null));
    for (let tries = 0; page.added.length === 0 && tries < 8; tries++) {
      await new Promise((resolve) => setTimeout(resolve, 4000));
      page = await plaid.fetchActivity(ref, null);
    }
    const amounts = page.added.map((t) => t.amount);
    const dates = page.added.map((t) => t.date).sort();
    console.log(
      `      ${page.added.length} added, ${page.removed.length} removed, cursor ${page.cursor ? "set" : "empty"}`,
    );
    console.log(
      `      ${amounts.filter((a) => a < 0).length} money out, ${amounts.filter((a) => a > 0).length} money in, ` +
        `all whole cents: ${amounts.every(Number.isInteger)}, from ${dates[0]} to ${dates.at(-1)}`,
    );
    const known = new Set(accounts.map((a) => a.providerAccountId));
    console.log(
      `      every transaction belongs to a listed account: ${page.added.every((t) => known.has(t.providerAccountId))}`,
    );
    for (const t of page.added.slice(0, 5)) {
      console.log(`      ${t.date} ${String(t.amount).padStart(9)} ${t.description}`);
    }

    if (page.cursor) {
      const again = await step("sync again from the saved place", () =>
        plaid.fetchActivity(ref, page.cursor),
      );
      console.log(
        `      ${again.added.length} added, ${again.removed.length} removed (expected 0 and 0)`,
      );
    }
    await step("start a fresh sign-in to the same connection (update mode)", () =>
      plaid.beginConnect("sandbox-user", ref),
    );
  } finally {
    await step("remove the connection at Plaid", () => plaid.remove(ref));
  }
}

main().catch(() => process.exit(1));
