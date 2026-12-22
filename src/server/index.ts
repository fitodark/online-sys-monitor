import { serve } from "@hono/node-server";
import { createApp } from "./app.ts";
import { createDb } from "./db/client.ts";
import { loadConfig } from "./env.ts";
import { createEventBus } from "./events.ts";
import { createLogger } from "./logger.ts";
import { createScheduler } from "./monitor/scheduler.ts";
import { createSummaryPublisher } from "./reports.ts";
import { runRetention } from "./retention.ts";
import type { MslEvent } from "./systems/repo.ts";

const config = loadConfig();
// postgres.js connects lazily: startup does not require the database to be reachable yet.
const { sql, db } = createDb(config.DATABASE_URL);
const RETENTION_FIRST_RUN_MS = 60_000;
const RETENTION_EVERY_MS = 3_600_000;

const logger = createLogger({ level: config.LOG_LEVEL });
// Errors are logged, never thrown: a failing probe, summary or cleanup must not stop the process.
const logError = (msg: string) => (error: unknown) => logger.error(msg, { error });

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
  logger.info("msl listening", { port: info.port, commit: config.GIT_COMMIT });
});
scheduler.start();

let retentionRunning = false;
async function retention(): Promise<void> {
  if (retentionRunning) return;
  retentionRunning = true;
  try {
    const result = await runRetention({
      db,
      checkDays: config.CHECK_RETENTION_DAYS,
      incidentDays: config.INCIDENT_RETENTION_DAYS,
    });
    logger.info("retention done", result);
  } catch (error) {
    logError("retention error")(error);
  } finally {
    retentionRunning = false;
  }
}
let retentionInterval: NodeJS.Timeout | undefined;
const retentionStart = setTimeout(() => {
  void retention();
  retentionInterval = setInterval(() => void retention(), RETENTION_EVERY_MS);
  retentionInterval.unref();
}, RETENTION_FIRST_RUN_MS);
retentionStart.unref();

let shuttingDown = false;

function shutdown(signal: string): void {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info("msl shutting down", { signal });
  clearTimeout(retentionStart);
  clearInterval(retentionInterval);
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
