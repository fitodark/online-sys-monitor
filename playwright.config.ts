import { existsSync, readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { defineConfig, devices } from "@playwright/test";

// Playwright is a standalone tool: nothing loads .env for it, so this config does.
const fileEnv: Record<string, string | undefined> = existsSync(".env")
  ? (parseEnv(readFileSync(".env", "utf8")) as Record<string, string | undefined>)
  : {};
const testDatabaseUrl =
  process.env.DATABASE_URL_TEST ??
  fileEnv.DATABASE_URL_TEST ??
  "postgres://msl:msl@127.0.0.1:55432/msl_test";

export default defineConfig({
  testDir: "./e2e",
  testMatch: "**/*.spec.ts",
  testIgnore: ["**/blueprints/**"],
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 180_000,
  expect: { timeout: 60_000 },
  reporter: [["list"]],
  use: {
    baseURL: "http://127.0.0.1:3100",
    trace: "retain-on-failure",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: [
    {
      command: "tsx e2e/fake-target.ts",
      url: "http://127.0.0.1:3201/health",
      reuseExistingServer: false,
      timeout: 30_000,
    },
    {
      // Requires `pnpm build` first: e2e runs the built server, exactly as production does.
      command: "tsx e2e/prepare.ts && node dist/server/index.js",
      url: "http://127.0.0.1:3100/health",
      reuseExistingServer: false,
      timeout: 90_000,
      env: {
        NODE_ENV: "production",
        HOST: "127.0.0.1",
        PORT: "3100",
        DATABASE_URL: testDatabaseUrl,
        JWT_SECRET: "msl-e2e-jwt-secret-not-for-production-0123456789",
        MSL_ENCRYPTION_KEY: "bXNsLWRldi1lbmNyeXB0aW9uLWtleS0zMi1ieXRlcyE=",
        COOKIE_SECURE: "false",
        TRUST_PROXY: "false",
        PROBE_TICK_MS: "1000",
        FAILURE_THRESHOLD: "2",
        LOG_LEVEL: "warn",
      },
    },
  ],
});
