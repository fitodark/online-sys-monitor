import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../../src/server/app.ts";
import { createSessionToken, SESSION_COOKIE } from "../../src/server/auth/session.ts";
import { createDb } from "../../src/server/db/client.ts";
import { loadConfig } from "../../src/server/env.ts";
import { createEventBus } from "../../src/server/events.ts";
import { createScheduler } from "../../src/server/monitor/scheduler.ts";
import type { ProbeResult } from "../../src/server/probe.ts";
import { computeSummary, createSummaryPublisher, type Summary } from "../../src/server/reports.ts";
import type { MslEvent } from "../../src/server/systems/repo.ts";
import { createUser, disableUser } from "../../src/server/users/users.ts";
import { resetDb, TEST_DATABASE_URL } from "../helpers/db.ts";

const config = loadConfig({
  NODE_ENV: "test",
  DATABASE_URL: TEST_DATABASE_URL,
  JWT_SECRET: "test-jwt-secret-that-is-at-least-32-characters-long",
  MSL_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"),
});
const { sql, db } = createDb(TEST_DATABASE_URL);
const ORIGIN = "http://msl.local";
// 10:10 UTC: the current half-hour bucket starts at 10:00, the first one 23.5 h earlier.
const NOW = new Date("2026-12-22T10:10:00.000Z");
const minutesAgo = (m: number) => new Date(NOW.getTime() - m * 60_000);
const WAIT = { timeout: 5000 };

const UP: ProbeResult = {
  raw: "UP",
  health: {
    ok: true,
    httpStatus: 200,
    bodyStatus: "ok",
    latencyMs: 7,
    errorCode: null,
    bodyExcerpt: '{"status":"ok"}',
    version: "3.0.0",
    commit: null,
  },
  ready: null,
  errorCode: null,
  version: "3.0.0",
  commit: null,
};

async function cookieFor(username: string, role: "admin" | "viewer" = "viewer") {
  const user = await createUser(db, { username, role, password: "Correct-Horse-12" });
  return `${SESSION_COOKIE}=${await createSessionToken(user, config)}`;
}

async function newSystem(name: string, status = "UNKNOWN", deleted = false): Promise<string> {
  const rows = await sql<{ id: string }[]>`insert into msl.systems
    (name, environment, health_url, current_status, is_paused, deleted_at)
    values (${name}, 'PROD', ${`http://${name}.test/health`}, ${status},
      ${status === "PAUSED"}, ${deleted ? NOW.toISOString() : null})
    returning id`;
  const id = rows[0]?.id;
  if (id === undefined) throw new Error("insert failed");
  return id;
}

async function addCheck(systemId: string, at: Date, raw: string, latencyMs = 10) {
  await sql`insert into msl.checks (system_id, checked_at, raw_status, health_latency_ms)
    values (${systemId}, ${at.toISOString()}, ${raw}, ${latencyMs})`;
}

function get(app: ReturnType<typeof createApp>, path: string, cookie: string) {
  return app.request(`${ORIGIN}${path}`, { headers: { cookie } });
}

/** Reads SSE frames from a response body until one matches; null when the stream ends. */
function sseReader(res: Response) {
  if (res.body === null) throw new Error("no body");
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  return {
    async next(match: (frame: string) => boolean, timeoutMs = 5000): Promise<string | null> {
      const deadline = Date.now() + timeoutMs;
      for (;;) {
        const frames = buffer.split("\n\n");
        buffer = frames.pop() ?? "";
        const found = frames.find(match);
        if (found !== undefined) {
          const rest = frames.slice(frames.indexOf(found) + 1);
          buffer = [...rest, buffer].join("\n\n");
          return found;
        }
        const left = deadline - Date.now();
        if (left <= 0) throw new Error(`no matching SSE frame within ${timeoutMs} ms`);
        const timer = new Promise<"timeout">((resolve) => {
          setTimeout(() => resolve("timeout"), left).unref();
        });
        const chunk = await Promise.race([reader.read(), timer]);
        if (chunk === "timeout") continue;
        if (chunk.done) return null;
        buffer += decoder.decode(chunk.value, { stream: true });
      }
    },
    cancel: () => reader.cancel(),
  };
}

const dataOf = (frame: string | null) =>
  JSON.parse((frame ?? "").replace(/^[\s\S]*?^data: /m, "")) as unknown;

afterAll(async () => {
  await sql.end();
});

beforeEach(async () => {
  await resetDb(sql);
});

describe("GET /api/events", () => {
  it("answers 401 without a session and an event stream with one", async () => {
    const bus = createEventBus();
    const app = createApp({ config, db, bus });
    expect((await app.request(`${ORIGIN}/api/events`)).status).toBe(401);

    const res = await get(app, "/api/events", await cookieFor("leo.view"));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toMatch(/^text\/event-stream/);
    await vi.waitFor(() => expect(bus.size()).toBe(1), WAIT);
    await sseReader(res).cancel();
    await vi.waitFor(() => expect(bus.size()).toBe(0), WAIT);
  });

  it("delivers system.updated when a check is recorded and system.deleted on delete", async () => {
    const id = await newSystem("Facturación");
    const bus = createEventBus();
    const scheduler = createScheduler({
      db,
      config,
      probe: async () => UP,
      onChecked: (system) => bus.publish({ type: "system.updated", system }),
    });
    const app = createApp({ config, db, bus, scheduler, publish: bus.publish });
    const viewer = await cookieFor("leo.view");
    const stream = sseReader(await get(app, "/api/events", viewer));
    await vi.waitFor(() => expect(bus.size()).toBe(1), WAIT);

    await scheduler.checkNow(id);
    const updated = await stream.next((f) => f.startsWith("event: system.updated"));
    const current = await (await get(app, `/api/systems/${id}`, viewer)).json();
    expect(dataOf(updated)).toEqual(current);
    expect(current).toMatchObject({ status: "UP", lastVersion: "3.0.0" });

    const admin = await cookieFor("ana.ops", "admin");
    const res = await app.request(`${ORIGIN}/api/systems/${id}`, {
      method: "DELETE",
      headers: { "content-type": "application/json", origin: ORIGIN, cookie: admin },
      body: "{}",
    });
    expect(res.status).toBe(204);
    const deleted = await stream.next((f) => f.startsWith("event: system.deleted"));
    expect(dataOf(deleted)).toEqual({ id });

    await stream.cancel();
    await scheduler.stop();
  });

  it("sends heartbeats and closes the stream once the session is no longer valid", async () => {
    const bus = createEventBus();
    const app = createApp({ config, db, bus, sseHeartbeatMs: 50 });
    const stream = sseReader(await get(app, "/api/events", await cookieFor("leo.view")));
    expect(await stream.next((f) => f === ": heartbeat")).toBe(": heartbeat");

    await disableUser(db, "leo.view");
    expect(await stream.next(() => false)).toBeNull();
    expect(bus.size()).toBe(0);
  });
});

describe("GET /api/summary", () => {
  it("counts current systems and computes availability over 24 h of checks", async () => {
    const up = await newSystem("up", "UP");
    const down = await newSystem("down", "DOWN");
    await newSystem("paused", "PAUSED");
    await newSystem("unknown", "UNKNOWN");
    const gone = await newSystem("gone", "DOWN", true);
    await addCheck(up, minutesAgo(5), "UP");
    await addCheck(up, minutesAgo(600), "UP");
    await addCheck(down, minutesAgo(30), "UP");
    await addCheck(down, minutesAgo(10), "DOWN");
    await addCheck(up, minutesAgo(25 * 60), "DOWN");
    await addCheck(gone, minutesAgo(1), "DOWN");

    const app = createApp({ config, db, now: () => NOW });
    const res = await get(app, "/api/summary", await cookieFor("leo.view"));
    expect(await res.json()).toEqual({
      total: 4,
      up: 1,
      degraded: 0,
      down: 1,
      paused: 1,
      unknown: 1,
      availability24h: 75,
    });
  });

  it("is null without checks and rounds to one decimal", async () => {
    const id = await newSystem("solo", "UP");
    expect((await computeSummary(db, NOW)).availability24h).toBeNull();
    await addCheck(id, minutesAgo(1), "UP");
    await addCheck(id, minutesAgo(2), "UP");
    await addCheck(id, minutesAgo(3), "DEGRADED");
    expect((await computeSummary(db, NOW)).availability24h).toBe(66.7);
  });
});

describe("GET /api/timeline", () => {
  it("returns 48 buckets oldest first with the worst status, plus the last hour of latency", async () => {
    const a = await newSystem("a");
    const b = await newSystem("b");
    const gone = await newSystem("gone", "UNKNOWN", true);
    await addCheck(a, minutesAgo(5), "UP", 11);
    await addCheck(a, minutesAgo(2), "DOWN", 12);
    await addCheck(a, minutesAgo(30), "DEGRADED", 13);
    await addCheck(a, minutesAgo(90), "UP", 14);
    await addCheck(a, new Date("2026-12-21T10:30:00.000Z"), "UP", 15);
    await addCheck(a, new Date("2026-12-21T10:29:59.000Z"), "DOWN", 16);
    await addCheck(gone, minutesAgo(1), "DOWN");

    const app = createApp({ config, db, now: () => NOW });
    const res = await get(app, "/api/timeline", await cookieFor("leo.view"));
    const { items } = (await res.json()) as {
      items: { systemId: string; buckets: string[]; latency: { t: string; ms: number }[] }[];
    };
    expect(items.map((i) => i.systemId)).toEqual([a, b]);
    const [first, second] = items;
    expect(first?.buckets).toHaveLength(48);
    const expected = Array<string>(48).fill("NONE");
    expected[0] = "UP";
    expected[44] = "UP";
    expected[46] = "DEGRADED";
    expected[47] = "DOWN";
    expect(first?.buckets).toEqual(expected);
    expect(first?.latency).toEqual([
      { t: minutesAgo(30).toISOString(), ms: 13 },
      { t: minutesAgo(5).toISOString(), ms: 11 },
      { t: minutesAgo(2).toISOString(), ms: 12 },
    ]);
    expect(second).toEqual({ systemId: b, buckets: Array(48).fill("NONE"), latency: [] });
  });
});

describe("GET /api/systems/:id/checks and /incidents", () => {
  it("validates hours, filters the window newest first and answers 404 for unknown ids", async () => {
    const id = await newSystem("a");
    const other = await newSystem("b");
    const gone = await newSystem("gone", "UNKNOWN", true);
    await addCheck(id, minutesAgo(120), "UP");
    await addCheck(id, minutesAgo(61), "DOWN");
    await addCheck(id, minutesAgo(30), "DEGRADED");
    await addCheck(other, minutesAgo(1), "UP");
    const app = createApp({ config, db, now: () => NOW });
    const viewer = await cookieFor("leo.view");
    const list = async (query: string) => {
      const res = await get(app, `/api/systems/${id}/checks${query}`, viewer);
      return { status: res.status, body: (await res.json()) as Record<string, unknown> };
    };

    for (const hours of ["0", "169", "abc", "1.5"]) {
      const { status, body } = await list(`?hours=${hours}`);
      expect(status, hours).toBe(400);
      expect(body).toMatchObject({ error: { code: "VALIDATION_FAILED" } });
    }
    const lastHour = (await list("?hours=1")).body.items as {
      checkedAt: string;
      rawStatus: string;
    }[];
    expect(lastHour.map((c) => c.rawStatus)).toEqual(["DEGRADED"]);
    expect(lastHour[0]?.checkedAt).toBe(minutesAgo(30).toISOString());
    const day = (await list("")).body.items as { rawStatus: string }[];
    expect(day.map((c) => c.rawStatus)).toEqual(["DEGRADED", "DOWN", "UP"]);

    for (const target of ["8f1d7c2e-1111-4222-8333-944455556666", gone, "nope"]) {
      expect((await get(app, `/api/systems/${target}/checks`, viewer)).status).toBe(404);
      expect((await get(app, `/api/systems/${target}/incidents`, viewer)).status).toBe(404);
    }
    expect((await app.request(`${ORIGIN}/api/systems/${id}/checks`)).status).toBe(401);
  });

  it("lists the system's incidents newest first", async () => {
    const id = await newSystem("a");
    const other = await newSystem("b");
    const incident = (
      systemId: string,
      startedMin: number,
      endedMin: number | null,
      status: string,
    ) =>
      sql`insert into msl.incidents (system_id, status, started_at, ended_at, first_error_code)
        values (${systemId}, ${status}, ${minutesAgo(startedMin).toISOString()},
          ${endedMin === null ? null : minutesAgo(endedMin).toISOString()}, 'HTTP_503')`;
    await incident(id, 300, 200, "DOWN");
    await incident(id, 50, null, "DEGRADED");
    await incident(other, 10, null, "DOWN");

    const app = createApp({ config, db, now: () => NOW });
    const res = await get(app, `/api/systems/${id}/incidents`, await cookieFor("leo.view"));
    const { items } = (await res.json()) as { items: Record<string, unknown>[] };
    expect(items).toMatchObject([
      { status: "DEGRADED", startedAt: minutesAgo(50).toISOString(), endedAt: null },
      {
        status: "DOWN",
        startedAt: minutesAgo(300).toISOString(),
        endedAt: minutesAgo(200).toISOString(),
        firstErrorCode: "HTTP_503",
      },
    ]);
    expect(items).toHaveLength(2);
  });
});

describe("createSummaryPublisher", () => {
  it("coalesces requests into at most one summary per interval, ending on the latest", async () => {
    await newSystem("a", "UP");
    const published: MslEvent[] = [];
    const publisher = createSummaryPublisher({
      db,
      publish: (event) => published.push(event),
      minIntervalMs: 300,
      now: () => NOW,
    });
    publisher.request();
    publisher.request();
    await vi.waitFor(() => expect(published).toHaveLength(1), WAIT);
    await sql`update msl.systems set current_status = 'DOWN'`;
    publisher.request();
    publisher.request();
    expect(published).toHaveLength(1);
    await vi.waitFor(() => expect(published).toHaveLength(2), WAIT);
    const last = published[1];
    expect(last?.type).toBe("summary.updated");
    expect(last?.type === "summary.updated" && (last.summary as Summary).down).toBe(1);
    publisher.stop();
  });
});
