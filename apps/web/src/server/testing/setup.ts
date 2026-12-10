import { closeTestDb } from "@warren/db/testing";
import { afterAll } from "vitest";
import { setProvidersForTests } from "../providers";

// Tests never talk to a real institution, whatever keys this machine has in its .env.
setProvidersForTests({ plaid: null, snaptrade: null });

afterAll(closeTestDb);
