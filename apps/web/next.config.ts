import type { NextConfig } from "next";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { staticSecurityHeaders } from "./src/server/api/security-headers";

// The one .env lives at the repository root, shared with the worker and the scripts.
// Next only looks beside this file, so load the root one here. Real environment
// variables, as on a host, still win.
const rootEnv = join(process.cwd(), "../../.env");
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

const nextConfig: NextConfig = {
  // No development badge in the corner: it would show in the README screenshots.
  devIndicators: false,
  // A self-contained server for the Docker image (see Dockerfile). Traced from the
  // repository root so the workspace packages come along.
  output: "standalone",
  outputFileTracingRoot: join(process.cwd(), "../.."),
  // Says less about the stack to anyone probing it.
  poweredByHeader: false,
  // Workspace packages ship TypeScript source, so Next compiles them.
  transpilePackages: ["@warren/core", "@warren/db", "@warren/providers"],
  cacheComponents: true,
  partialPrefetching: true,
  // Fixed when the build is made; Strict-Transport-Security depends on APP_URL at start
  // and is added by src/proxy.ts. The policy and the reasons are in security-headers.ts.
  async headers() {
    return [
      {
        source: "/:path*",
        headers: staticSecurityHeaders({ dev: process.env.NODE_ENV === "development" }),
      },
    ];
  },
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
