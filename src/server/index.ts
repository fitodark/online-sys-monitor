import { serve } from "@hono/node-server";
import { createApp } from "./app.ts";
import { createDb } from "./db/client.ts";
import { loadConfig } from "./env.ts";
import { createScheduler } from "./monitor/scheduler.ts";

const config = loadConfig();
// postgres.js connects lazily: startup does not require the database to be reachable yet.
const { sql, db } = createDb(config.DATABASE_URL);
const scheduler = createScheduler({
  db,
  config,
  // Until the logger of step 11: one JSON line per error, never a crash.
  onError: (error) =>
    console.error(
      JSON.stringify({
        level: "error",
        msg: "scheduler error",
        error: error instanceof Error ? error.message : String(error),
      }),
    ),
});
const app = createApp({ config, db, scheduler });

const server = serve({ fetch: app.fetch, port: config.PORT, hostname: config.HOST }, (info) => {
  console.log(JSON.stringify({ level: "info", msg: "msl listening", port: info.port }));
});
scheduler.start();

let shuttingDown = false;

function shutdown(signal: string): void {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(JSON.stringify({ level: "info", msg: "msl shutting down", signal }));
  // No new probes from here on; the database closes once running probes and requests finish.
  const schedulerStopped = scheduler.stop().catch(() => undefined);
  server.close((error) => {
    schedulerStopped
      .then(() => sql.end({ timeout: 5 }))
      .catch(() => undefined)
      .finally(() => {
        process.exitCode = error ? 1 : 0;
      });
  });
  // Do not hang forever on lingering keep-alive connections.
  setTimeout(() => process.exit(process.exitCode ?? 0), 10_000).unref();
}

process.once("SIGTERM", () => shutdown("SIGTERM"));
process.once("SIGINT", () => shutdown("SIGINT"));
