import type { NextConfig } from "next";
import { existsSync } from "node:fs";
import { join } from "node:path";

// The one .env lives at the repository root, shared with the worker and the scripts.
// Next only looks beside this file, so load the root one here. Real environment
// variables, as on a host, still win.
const rootEnv = join(process.cwd(), "../../.env");
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

const nextConfig: NextConfig = {
  // Workspace packages ship TypeScript source, so Next compiles them.
  transpilePackages: ["@warren/core", "@warren/db", "@warren/providers"],
  cacheComponents: true,
  partialPrefetching: true,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
