import { afterAll } from "vitest";
import { closeTestDb } from "./harness";

afterAll(closeTestDb);
