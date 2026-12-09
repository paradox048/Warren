import { closeTestDb } from "@warren/db/testing";
import { afterAll } from "vitest";

afterAll(closeTestDb);
