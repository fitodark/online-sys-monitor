import { existsSync, readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import postgres from "postgres";

// `pnpm db:check` — proves every table of blueprint §4 exists in schema msl and that the drizzle
// migrations table landed in msl, not in drizzle's default schema. Loads .env itself (standalone tool).
const PRESENT = [
  "msl.users",
  "msl.systems",
  "msl.checks",
  "msl.incidents",
  "msl.audit_events",
  "msl.__drizzle_migrations",
];
const ABSENT = ["drizzle.__drizzle_migrations", "public.__drizzle_migrations"];

const fileEnv: Record<string, string | undefined> = existsSync(".env")
  ? (parseEnv(readFileSync(".env", "utf8")) as Record<string, string | undefined>)
  : {};
const url = process.env.DATABASE_URL ?? fileEnv.DATABASE_URL;
if (!url) {
  console.error("db-check: DATABASE_URL is not set (environment or .env)");
  process.exit(1);
}

const sql = postgres(url, { max: 1, onnotice: () => {} });
let failures = 0;

async function exists(name: string): Promise<boolean> {
  const rows = await sql<
    { present: boolean }[]
  >`select to_regclass(${name}) is not null as present`;
  return rows[0]?.present === true;
}

try {
  for (const name of PRESENT) {
    const ok = await exists(name);
    console.log(`${ok ? "ok     " : "MISSING"} ${name}`);
    if (!ok) failures += 1;
  }
  for (const name of ABSENT) {
    const present = await exists(name);
    console.log(`${present ? "UNEXPECTED" : "absent    "} ${name}`);
    if (present) failures += 1;
  }
} finally {
  await sql.end();
}

process.exitCode = failures === 0 ? 0 : 1;
