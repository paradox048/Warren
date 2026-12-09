import { packageConfig } from "../../eslint.base.mjs";

// Dependency rule: db may import @warren/core only.
export default [
  ...packageConfig(
    ["@warren/providers", "@warren/web"],
    "@warren/db may only import @warren/core.",
  ),
  {
    // Tests assert that a row they just inserted exists; a missing row fails the test anyway.
    files: ["**/*.test.ts"],
    rules: { "@typescript-eslint/no-non-null-assertion": "off" },
  },
];
