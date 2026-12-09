import { expect, test } from "vitest";
import { PACKAGE_NAME } from "./index";

test("core package loads", () => {
  expect(PACKAGE_NAME).toBe("@warren/core");
});
