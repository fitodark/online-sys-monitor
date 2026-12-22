import { serve } from "@hono/node-server";
import { createApp } from "./app.ts";
import { createDb } from "./db/client.ts";
import { loadConfig } from "./env.ts";
import { createEventBus } from "./events.ts";
import { createScheduler } from "./monitor/scheduler.ts";
import { createSummaryPublisher } from "./reports.ts";
import type { MslEvent } from "./systems/repo.ts";

const config = loadConfig();
// postgres.js connects lazily: startup does not require the database to be reachable yet.
const { sql, db } = createDb(config.DATABASE_URL);
// Until the logger of step 11: one JSON line per error, never a crash.
const logError = (msg: string) => (error: unknown) =>
  console.error(
    JSON.stringify({
      level: "error",
      msg,
      error: error instanceof Error ? error.message : String(error),
    }),
  );

const bus = createEventBus();
const summary = createSummaryPublisher({
  db,
  publish: bus.publish,
  minIntervalMs: 5000,
  onError: logError("summary error"),
});
// Every change of a system reaches the live clients, followed by a coalesced summary.
const publish = (event: MslEvent) => {
  bus.publish(event);
  summary.request();
};
const scheduler = createScheduler({
  db,
  config,
  onChecked: (system) => publish({ type: "system.updated", system }),
  onError: logError("scheduler error"),
});
const app = createApp({ config, db, scheduler, bus, publish });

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
  summary.stop();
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
