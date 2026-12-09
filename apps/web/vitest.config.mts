import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  test: {
    // Server code is tested against the same real PostgreSQL as the database package.
    globalSetup: ["../../packages/db/src/testing/global-setup.ts"],
    setupFiles: ["./src/server/testing/setup.ts"],
    include: ["src/**/*.test.ts"],
  },
});
