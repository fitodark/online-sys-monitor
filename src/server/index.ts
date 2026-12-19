import { serve } from "@hono/node-server";
import { createApp } from "./app.ts";
import { createDb } from "./db/client.ts";
import { loadConfig } from "./env.ts";

const config = loadConfig();
// postgres.js connects lazily: startup does not require the database to be reachable yet.
const { sql, db } = createDb(config.DATABASE_URL);
const app = createApp({ config, db });

const server = serve({ fetch: app.fetch, port: config.PORT, hostname: config.HOST }, (info) => {
  console.log(JSON.stringify({ level: "info", msg: "msl listening", port: info.port }));
});

let shuttingDown = false;

function shutdown(signal: string): void {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(JSON.stringify({ level: "info", msg: "msl shutting down", signal }));
  server.close((error) => {
    sql
      .end({ timeout: 5 })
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
