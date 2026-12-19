import { existsSync, readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { defineConfig } from "vitest/config";

// Vitest is a standalone tool: nothing loads .env for it, so this config does.
// Tests always talk to msl_test — DATABASE_URL is overridden so no test can reach the dev database.
const fileEnv: Record<string, string | undefined> = existsSync(".env")
  ? (parseEnv(readFileSync(".env", "utf8")) as Record<string, string | undefined>)
  : {};
const testDatabaseUrl =
  process.env.DATABASE_URL_TEST ??
  fileEnv.DATABASE_URL_TEST ??
  "postgres://msl:msl@127.0.0.1:55432/msl_test";

export default defineConfig({
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
    exclude: ["blueprints/**", "e2e/**", "node_modules/**", "dist/**"],
    globalSetup: ["./tests/setup/global-setup.ts"],
    fileParallelism: false,
    testTimeout: 20_000,
    hookTimeout: 30_000,
    env: {
      NODE_ENV: "test",
      DATABASE_URL: testDatabaseUrl,
      DATABASE_URL_TEST: testDatabaseUrl,
    },
  },
});
