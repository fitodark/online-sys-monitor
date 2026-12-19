import { existsSync, readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";

// Vitest globalSetup: rebuilds the msl_test schema from the committed migrations once per run.
// Imports packages only — never project source — so it type-checks before step 2 exists.
function testDatabaseUrl(): string {
  const fileEnv: Record<string, string | undefined> = existsSync(".env")
    ? (parseEnv(readFileSync(".env", "utf8")) as Record<string, string | undefined>)
    : {};
  return (
    process.env.DATABASE_URL_TEST ??
    fileEnv.DATABASE_URL_TEST ??
    "postgres://msl:msl@127.0.0.1:55432/msl_test"
  );
}

export async function setup(): Promise<void> {
  const url = testDatabaseUrl();
  if (!url.includes("msl_test")) {
    throw new Error("global-setup: refusing to reset a database whose name is not msl_test");
  }
  const sql = postgres(url, { max: 1, onnotice: () => {} });
  try {
    await sql`drop schema if exists msl cascade`;
    await migrate(drizzle(sql), {
      migrationsFolder: "drizzle",
      migrationsSchema: "msl",
      migrationsTable: "__drizzle_migrations",
    });
  } finally {
    await sql.end();
  }
}
