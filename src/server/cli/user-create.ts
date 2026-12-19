import { createDb } from "../db/client.ts";
import { loadConfig, rawEnv } from "../env.ts";
import { runUserCreate, USER_CREATE_USAGE } from "../users/users.ts";

const argv = process.argv.slice(2);

if (argv.includes("--help")) {
  // Usage only: no configuration, no database connection.
  console.log(USER_CREATE_USAGE);
  process.exitCode = 0;
} else {
  const config = loadConfig();
  const { sql, db } = createDb(config.DATABASE_URL);
  try {
    process.exitCode = await runUserCreate(argv, {
      db,
      password: rawEnv().MSL_NEW_USER_PASSWORD,
      out: console,
    });
  } catch (error) {
    console.error(`user:create: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  } finally {
    await sql.end();
  }
}
