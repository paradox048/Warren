import { expect, test } from "vitest";
import { DEPENDS_ON, PACKAGE_NAME } from "./index";

test("db package loads and resolves core", () => {
  expect(PACKAGE_NAME).toBe("@warren/db");
  expect(DEPENDS_ON).toEqual(["@warren/core"]);
});
