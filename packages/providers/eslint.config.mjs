import { packageConfig } from "../../eslint.base.mjs";

// Dependency rule: providers may import @warren/core only.
export default packageConfig(
  ["@warren/db", "@warren/web"],
  "@warren/providers may only import @warren/core.",
);
