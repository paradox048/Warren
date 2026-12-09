import { packageConfig } from "../../eslint.base.mjs";

// Dependency rule: core depends on nothing else in the repo.
export default packageConfig(
  ["@warren/db", "@warren/providers", "@warren/web"],
  "@warren/core must not import other workspace packages.",
);
