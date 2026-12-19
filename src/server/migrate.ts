import { migrate } from "drizzle-orm/postgres-js/migrator";
import { createDb } from "./db/client.ts";
import { loadConfig } from "./env.ts";

// Explicit deployment step (`pnpm db:migrate` in dev, `node dist/server/migrate.js` in production).
// The app never migrates on startup.
async function main(): Promise<number> {
  const config = loadConfig();
  const { sql, db } = createDb(config.DATABASE_URL);
  try {
    await migrate(db, {
      migrationsFolder: "drizzle",
      migrationsSchema: "msl",
      migrationsTable: "__drizzle_migrations",
    });
    console.log("migrations applied");
    return 0;
  } catch (error) {
    console.error(`migration failed: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  } finally {
    await sql.end();
  }
}

process.exitCode = await main();
