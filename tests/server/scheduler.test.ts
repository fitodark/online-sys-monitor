import { readFileSync } from "node:fs";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../../src/server/app.ts";
import { createSessionToken, SESSION_COOKIE } from "../../src/server/auth/session.ts";
import { createDb } from "../../src/server/db/client.ts";
import { loadConfig, type RawEnv } from "../../src/server/env.ts";
import {
  createScheduler,
  type ProbeFn,
  type Scheduler,
} from "../../src/server/monitor/scheduler.ts";
import type { EndpointCheck, ProbeResult, ProbeTarget } from "../../src/server/probe.ts";
import { createSystem, type SystemSummary } from "../../src/server/systems/repo.ts";
import { createUser } from "../../src/server/users/users.ts";
import { resetDb, TEST_DATABASE_URL } from "../helpers/db.ts";

const KEY = Buffer.alloc(32, 7).toString("base64");
const env: RawEnv = {
  NODE_ENV: "test",
  DATABASE_URL: TEST_DATABASE_URL,
  JWT_SECRET: "test-jwt-secret-that-is-at-least-32-characters-long",
  MSL_ENCRYPTION_KEY: KEY,
  PROBE_CONCURRENCY: "2",
  PROBE_TICK_MS: "200",
  FAILURE_THRESHOLD: "3",
};
const config = loadConfig(env);
const { sql, db } = createDb(TEST_DATABASE_URL);
const ORIGIN = "http://msl.local";
const T0 = new Date("2026-12-22T10:00:00.000Z");
// Generous: the probes are fake, but the database round trips slow down when the machine is busy.
const WAIT = { timeout: 5000 };
const ago = (seconds: number) => new Date(T0.getTime() - seconds * 1000);

const okEndpoint: EndpointCheck = {
  ok: true,
  httpStatus: 200,
  bodyStatus: "ok",
  latencyMs: 5,
  errorCode: null,
  bodyExcerpt: '{"status":"ok"}',
  version: "1.0.0",
  commit: null,
};
const UP: ProbeResult = {
  raw: "UP",
  health: okEndpoint,
  ready: null,
  errorCode: null,
  version: "1.0.0",
  commit: null,
};

/** A fake probe that records each call and, when gated, waits until released. */
function fakeProbe(gated = false) {
  const calls: ProbeTarget[] = [];
  const gates: (() => void)[] = [];
  let inFlight = 0;
  let maxInFlight = 0;
  const probe: ProbeFn = async (target) => {
    calls.push(target);
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    if (gated) await new Promise<void>((resolve) => gates.push(resolve));
    inFlight -= 1;
    return UP;
  };
  return {
    probe,
    calls,
    urls: () => calls.map((c) => c.healthUrl).sort(),
    maxInFlight: () => maxInFlight,
    waiting: () => gates.length,
    releaseAll: () => {
      for (const release of gates.splice(0)) release();
    },
  };
}

type SystemOptions = {
  lastCheckedAt?: Date | null;
  intervalSeconds?: number;
  paused?: boolean;
  deleted?: boolean;
  authHeaderValue?: string;
};

async function newSystem(name: string, options: SystemOptions = {}): Promise<string> {
  const row = await createSystem(
    db,
    {
      name,
      environment: "DEV",
      healthUrl: `http://${name}.test/health`,
      intervalSeconds: options.intervalSeconds ?? 30,
      authHeaderValue: options.authHeaderValue,
    },
    KEY,
  );
  await sql`update msl.systems set
    last_checked_at = ${options.lastCheckedAt?.toISOString() ?? null},
    is_paused = ${options.paused ?? false},
    current_status = ${options.paused ? "PAUSED" : "UNKNOWN"},
    deleted_at = ${options.deleted ? ago(1).toISOString() : null}
    where id = ${row.id}`;
  return row.id;
}

const schedulers: Scheduler[] = [];
function scheduler(probe: ProbeFn, extra: Partial<Parameters<typeof createScheduler>[0]> = {}) {
  const created = createScheduler({ db, config, now: () => T0, probe, ...extra });
  schedulers.push(created);
  return created;
}

afterAll(async () => {
  await sql.end();
});

beforeEach(async () => {
  await resetDb(sql);
});

afterEach(async () => {
  await Promise.all(schedulers.splice(0).map((s) => s.stop()));
});

describe("tick", () => {
  it("probes exactly the due, non-paused, non-deleted systems and records them", async () => {
    await newSystem("never-checked");
    await newSystem("due-now", { lastCheckedAt: ago(30) });
    await newSystem("long-due", { lastCheckedAt: ago(3600), intervalSeconds: 600 });
    await newSystem("not-yet", { lastCheckedAt: ago(29) });
    await newSystem("slow-interval", { lastCheckedAt: ago(500), intervalSeconds: 600 });
    await newSystem("paused", { paused: true });
    await newSystem("deleted", { deleted: true });
    const fake = fakeProbe();
    const checked: SystemSummary[] = [];
    const s = scheduler(fake.probe, { onChecked: (summary) => checked.push(summary) });

    expect(s.lastHeartbeat()).toBeNull();
    await s.tick();
    await s.idle();

    expect(s.lastHeartbeat()).toEqual(T0);
    expect(fake.urls()).toEqual([
      "http://due-now.test/health",
      "http://long-due.test/health",
      "http://never-checked.test/health",
    ]);
    expect(checked.map((c) => c.name).sort()).toEqual(["due-now", "long-due", "never-checked"]);
    expect(checked.every((c) => c.status === "UP" && c.lastCheckedAt === T0.toISOString())).toBe(
      true,
    );
    expect(await sql`select 1 from msl.checks`).toHaveLength(3);

    // Same clock: everything was just checked, so nothing is due again.
    await s.tick();
    await s.idle();
    expect(fake.calls).toHaveLength(3);
  });

  it("never runs more than PROBE_CONCURRENCY probes and never probes a system twice at once", async () => {
    for (const name of ["a", "b", "c", "d", "e"]) await newSystem(name);
    const fake = fakeProbe(true);
    const s = scheduler(fake.probe);

    await s.tick();
    await vi.waitFor(() => expect(fake.waiting()).toBe(2), WAIT);
    await s.tick();
    await s.tick();
    expect(fake.calls).toHaveLength(2);

    while (fake.calls.length < 5 || fake.waiting() > 0) {
      fake.releaseAll();
      await new Promise((resolve) => setImmediate(resolve));
      await s.tick();
    }
    await s.idle();
    expect(fake.maxInFlight()).toBe(2);
    expect(fake.urls()).toEqual(["a", "b", "c", "d", "e"].map((n) => `http://${n}.test/health`));
    expect(await sql`select 1 from msl.checks`).toHaveLength(5);
  });

  it("decrypts the auth header for the probe, and probes without it when it is unreadable", async () => {
    await newSystem("with-header", { authHeaderValue: "Bearer t0ken" });
    const fake = fakeProbe();
    await scheduler(fake.probe).tick();
    await schedulers[0]?.idle();
    expect(fake.calls[0]?.authHeader).toEqual({ name: "Authorization", value: "Bearer t0ken" });

    await sql`update msl.systems set last_checked_at = null`;
    const errors: unknown[] = [];
    const otherKey = { ...config, MSL_ENCRYPTION_KEY: Buffer.alloc(32, 9).toString("base64") };
    const rotated = scheduler(fake.probe, { config: otherKey, onError: (e) => errors.push(e) });
    await rotated.tick();
    await rotated.idle();
    expect(fake.calls[1]?.authHeader).toBeNull();
    expect(String(errors[0])).toMatch(/cannot decrypt/);
    expect(String(errors[0])).not.toContain("t0ken");
  });

  it("reports a failing probe to onError and keeps probing the others", async () => {
    await newSystem("broken");
    await newSystem("healthy");
    const errors: unknown[] = [];
    const probe: ProbeFn = async (target) => {
      if (target.healthUrl.includes("broken")) throw new Error("probe exploded");
      return UP;
    };
    const s = scheduler(probe, { onError: (e) => errors.push(e) });
    await expect(s.tick()).resolves.toBeUndefined();
    await s.idle();
    expect(errors.map(String)).toEqual(["Error: probe exploded"]);
    expect(await sql`select 1 from msl.checks`).toHaveLength(1);
  });

  it("start() ticks at once and on its interval, and stop() ends it", async () => {
    await newSystem("live");
    const fake = fakeProbe();
    const s = scheduler(fake.probe);
    s.start();
    await vi.waitFor(() => expect(fake.calls).toHaveLength(1), WAIT);
    await s.stop();
    const beats = s.lastHeartbeat();
    expect(beats).toEqual(T0);
  });

  it("stop() drops queued runs and waits for the running ones", async () => {
    for (const name of ["a", "b", "c"]) await newSystem(name);
    const fake = fakeProbe(true);
    const s = scheduler(fake.probe);
    await s.tick();
    await vi.waitFor(() => expect(fake.waiting()).toBe(2), WAIT);
    const stopped = s.stop();
    fake.releaseAll();
    await stopped;
    expect(fake.calls).toHaveLength(2);
    expect(await sql`select 1 from msl.checks`).toHaveLength(2);
  });
});

describe("POST /api/systems/:id/check-now", () => {
  async function cookieFor(username: string, role: "admin" | "viewer") {
    const user = await createUser(db, { username, role, password: "Correct-Horse-12" });
    return `${SESSION_COOKIE}=${await createSessionToken(user, config)}`;
  }

  function checkNow(app: ReturnType<typeof createApp>, id: string, cookie: string) {
    return app.request(`${ORIGIN}/api/systems/${id}/check-now`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: ORIGIN, cookie },
      body: "{}",
    });
  }

  it("answers 202, records one check once settled and audits", async () => {
    const id = await newSystem("on-demand", { lastCheckedAt: ago(1) });
    const fake = fakeProbe();
    const s = scheduler(fake.probe);
    const app = createApp({ config, db, scheduler: s });
    const admin = await cookieFor("ana.ops", "admin");

    const res = await checkNow(app, id, admin);
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ queued: true });
    await s.idle();
    expect(await sql`select 1 from msl.checks where system_id = ${id}`).toHaveLength(1);
    const audits = await sql`select action, target_id from msl.audit_events`;
    expect(audits).toEqual([{ action: "system.check_now", target_id: id }]);
  });

  it("answers 409 for a paused system, 403 for a viewer and 404 for an unknown id", async () => {
    const paused = await newSystem("paused", { paused: true });
    const active = await newSystem("active");
    const fake = fakeProbe();
    const s = scheduler(fake.probe);
    const app = createApp({ config, db, scheduler: s });
    const admin = await cookieFor("ana.ops", "admin");
    const viewer = await cookieFor("leo.view", "viewer");

    const conflict = await checkNow(app, paused, admin);
    expect(conflict.status).toBe(409);
    expect(((await conflict.json()) as { error: { code: string } }).error.code).toBe("CONFLICT");
    const forbidden = await checkNow(app, active, viewer);
    expect(forbidden.status).toBe(403);
    expect(((await forbidden.json()) as { error: { code: string } }).error.code).toBe("FORBIDDEN");
    const missing = await checkNow(app, "8f1d7c2e-1111-4222-8333-944455556666", admin);
    expect(missing.status).toBe(404);
    await s.idle();
    expect(fake.calls).toHaveLength(0);
    expect(await sql`select 1 from msl.audit_events`).toHaveLength(0);
  });
});

describe("GET /ready", () => {
  const { version } = JSON.parse(readFileSync("package.json", "utf8")) as { version: string };

  async function ready(heartbeat: Date | null | "none", database = db) {
    const app = createApp({
      config,
      db: database,
      now: () => T0,
      scheduler:
        heartbeat === "none"
          ? undefined
          : { checkNow: async () => null, lastHeartbeat: () => heartbeat },
    });
    const res = await app.request(`${ORIGIN}/ready`);
    return { status: res.status, body: await res.json() };
  }

  it("answers 200 with a heartbeat younger than 90 s and a reachable database", async () => {
    expect(await ready(ago(89))).toEqual({
      status: 200,
      body: { status: "ok", version, commit: null },
    });
  });

  it.each([
    ["a 91 s old heartbeat", ago(91)],
    ["a 90 s old heartbeat", ago(90)],
    ["no heartbeat yet", null],
    ["no scheduler", "none" as const],
  ])("answers 503 with %s", async (_label, heartbeat) => {
    expect(await ready(heartbeat)).toEqual({
      status: 503,
      body: { status: "error", version, commit: null },
    });
  });

  it("answers 503 when the database is unreachable", async () => {
    const down = createDb("postgres://msl:msl@127.0.0.1:1/msl_test");
    try {
      expect((await ready(ago(1), down.db)).status).toBe(503);
    } finally {
      await down.sql.end({ timeout: 1 });
    }
  });
});
