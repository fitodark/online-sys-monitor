import { execFileSync } from "node:child_process";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";

// Runs inside Playwright's webServer command, before the built server starts:
// resets msl_test from the committed migrations and creates the e2e admin with the built CLI.
// Imports packages only; needs `pnpm build` to have produced dist/server/cli/user-create.js.
const url = process.env.DATABASE_URL;
if (!url?.includes("msl_test")) {
  console.error("e2e/prepare: DATABASE_URL must point at msl_test");
  process.exit(1);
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

execFileSync(
  process.execPath,
  ["dist/server/cli/user-create.js", "--username", "e2e-admin", "--role", "admin"],
  { stdio: "inherit", env: { ...process.env, MSL_NEW_USER_PASSWORD: "E2e-Admin-Passw0rd!" } },
);
console.log("e2e/prepare: msl_test reset, e2e-admin created");
