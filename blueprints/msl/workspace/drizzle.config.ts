import { existsSync, readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { defineConfig } from "drizzle-kit";

// drizzle-kit is a standalone CLI: nothing loads .env for it, so this config does.
const fileEnv: Record<string, string | undefined> = existsSync(".env")
  ? (parseEnv(readFileSync(".env", "utf8")) as Record<string, string | undefined>)
  : {};

export default defineConfig({
  dialect: "postgresql",
  schema: "./src/server/db/schema.ts",
  out: "./drizzle",
  schemaFilter: ["msl"],
  migrations: { schema: "msl", table: "__drizzle_migrations" },
  dbCredentials: {
    url:
      process.env.DATABASE_URL ??
      fileEnv.DATABASE_URL ??
      "postgres://msl:msl@127.0.0.1:55432/msl",
  },
});
