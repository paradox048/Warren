import { expect, test } from "vitest";
import { DEPENDS_ON, PACKAGE_NAME } from "./index";

test("providers package loads and resolves core", () => {
  expect(PACKAGE_NAME).toBe("@warren/providers");
  expect(DEPENDS_ON).toEqual(["@warren/core"]);
});
