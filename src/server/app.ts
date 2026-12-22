import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { serveStatic } from "@hono/node-server/serve-static";
import { sql } from "drizzle-orm";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { csrfGuard, errorBody } from "./auth/middleware.ts";
import { createAuthRoutes } from "./auth/routes.ts";
import type { Db } from "./db/client.ts";
import type { AppConfig } from "./env.ts";
import { createEventBus, createEventsRoutes, type EventBus } from "./events.ts";
import { createReportsRoutes } from "./reports.ts";
import type { MslEvent } from "./systems/repo.ts";
import { createSystemsRoutes } from "./systems/routes.ts";

export type AppDeps = {
  config: AppConfig;
  db: Db;
  now?: () => Date;
  publish?: (event: MslEvent) => void;
  scheduler?: SchedulerHandle;
  bus?: EventBus;
  /** SSE heartbeat; 25 s unless a test needs it sooner. */
  sseHeartbeatMs?: number;
};

export type SchedulerHandle = {
  checkNow(id: string): Promise<unknown>;
  lastHeartbeat(): Date | null;
};

const HEARTBEAT_MAX_AGE_MS = 90_000;

const STATIC_ROOT = "./dist/public";
const SPA_INDEX = `${STATIC_ROOT}/index.html`;

const SECURITY_HEADERS: Record<string, string> = {
  "Content-Security-Policy":
    "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; " +
    "img-src 'self' data:; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; " +
    "base-uri 'self'; form-action 'self'",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
};

function readVersion(): string {
  // src/server never imports outside itself; the version is read from package.json once, at startup.
  const pkg = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as {
    version: string;
  };
  return pkg.version;
}

function notFoundBody() {
  return errorBody("NOT_FOUND", "Not found");
}

export function createApp(deps: AppDeps): Hono {
  const { config, db, now, publish, scheduler } = deps;
  const version = readVersion();
  const app = new Hono();

  app.use("*", async (c, next) => {
    await next();
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
      c.res.headers.set(name, value);
    }
  });

  app.get("/health", (c) => c.json({ status: "ok", version, commit: config.GIT_COMMIT }));

  // Ready = the database answers and the scheduler ticked within the last 90 s.
  app.get("/ready", async (c) => {
    const heartbeat = scheduler?.lastHeartbeat() ?? null;
    const age = heartbeat === null ? null : (now?.() ?? new Date()).getTime() - heartbeat.getTime();
    let databaseOk = false;
    try {
      await db.execute(sql`select 1`);
      databaseOk = true;
    } catch {
      databaseOk = false;
    }
    const ready = databaseOk && age !== null && age < HEARTBEAT_MAX_AGE_MS;
    return c.json(
      { status: ready ? "ok" : "error", version, commit: config.GIT_COMMIT },
      ready ? 200 : 503,
    );
  });

  // CSRF applies to every /api mutation. requireSession is mounted per sub-router, never on /api/*,
  // so an unknown /api path still answers 404 NOT_FOUND instead of 401.
  app.use("/api/*", csrfGuard());
  app.route("/api/auth", createAuthRoutes({ config, db, now }));
  app.route("/api/systems", createSystemsRoutes({ config, db, now, publish, scheduler }));
  app.route(
    "/api/events",
    createEventsRoutes({
      config,
      db,
      now,
      bus: deps.bus ?? createEventBus(),
      heartbeatMs: deps.sseHeartbeatMs,
    }),
  );
  app.route("/api", createReportsRoutes({ config, db, now }));

  // Registered after every app.route(...): Hono resolves in registration order.
  app.all("/api/*", (c) => c.json(notFoundBody(), 404));

  app.use("*", serveStatic({ root: STATIC_ROOT }));

  // SPA fallback: any other GET returns index.html so client-side routes (e.g. /login) load.
  app.get("*", async (c) => {
    try {
      return c.html(await readFile(SPA_INDEX, "utf8"));
    } catch {
      return c.json(notFoundBody(), 404);
    }
  });

  app.notFound((c) => c.json(notFoundBody(), 404));
  app.onError((error, c) => {
    // Hono's validator throws this for a body that is not parseable JSON, before zod runs.
    if (error instanceof HTTPException && error.status === 400) {
      return c.json(errorBody("VALIDATION_FAILED", "Malformed request"), 400);
    }
    console.error(JSON.stringify({ level: "error", msg: "unhandled error", error: error.message }));
    return c.json(errorBody("INTERNAL", "Internal server error"), 500);
  });

  return app;
}
