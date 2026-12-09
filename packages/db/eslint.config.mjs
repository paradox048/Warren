import { packageConfig } from "../../eslint.base.mjs";

// Dependency rule: db may import @warren/core only.
export default packageConfig(
  ["@warren/providers", "@warren/web"],
  "@warren/db may only import @warren/core.",
);
