import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createDb } from "../../src/server/db/client.ts";
import { loadConfig } from "../../src/server/env.ts";
import { recordCheck } from "../../src/server/monitor/record.ts";
import { type MonitorState, nextState } from "../../src/server/monitor/state.ts";
import type { EndpointCheck, ProbeResult, RawStatus } from "../../src/server/probe.ts";
import { resetDb, TEST_DATABASE_URL } from "../helpers/db.ts";

const { sql, db } = createDb(TEST_DATABASE_URL);
const T0 = new Date("2026-12-22T10:00:00.000Z");
const at = (minutes: number) => new Date(T0.getTime() + minutes * 60_000);

function endpoint(ok: boolean, errorCode: string | null = ok ? null : "HTTP_503"): EndpointCheck {
  return {
    ok,
    httpStatus: errorCode === "TIMEOUT" ? null : ok ? 200 : 503,
    bodyStatus: ok ? "ok" : null,
    latencyMs: 42,
    errorCode,
    bodyExcerpt: ok ? '{"status":"ok"}' : null,
    version: ok ? "2.1.0" : null,
    commit: ok ? "abc1234" : null,
  };
}

/** UP, DEGRADED (ready fails) or DOWN (health fails), with the error code given. */
function result(raw: RawStatus, errorCode = "HTTP_503"): ProbeResult {
  const health = endpoint(raw !== "DOWN", raw === "DOWN" ? errorCode : null);
  const ready = raw === "DEGRADED" ? endpoint(false, errorCode) : endpoint(true);
  return {
    raw,
    health,
    ready,
    errorCode: raw === "UP" ? null : errorCode,
    version: health.version,
    commit: health.commit,
  };
}

async function newSystem(name = "Facturación"): Promise<string> {
  const rows = await sql<{ id: string }[]>`insert into msl.systems
    (name, environment, health_url, ready_url) values
    (${name}, 'PROD', 'http://127.0.0.1:1/health', 'http://127.0.0.1:1/ready') returning id`;
  const id = rows[0]?.id;
  if (id === undefined) throw new Error("insert failed");
  return id;
}

function record(id: string, raw: RawStatus, minute: number, errorCode?: string) {
  return recordCheck(db, id, result(raw, errorCode), { threshold: 3, checkedAt: at(minute) });
}

type IncidentRow = {
  status: string;
  started_at: number;
  ended_at: number | null;
  first_error_code: string | null;
  last_error_code: string | null;
};

async function incidentsOf(id: string): Promise<IncidentRow[]> {
  return sql<IncidentRow[]>`select status,
    (extract(epoch from started_at) * 1000)::float8 as started_at,
    (extract(epoch from ended_at) * 1000)::float8 as ended_at, first_error_code,
    last_error_code from msl.incidents where system_id = ${id} order by started_at, created_at`;
}

async function maxOpenIncidents(): Promise<number> {
  const rows = await sql<{ n: number }[]>`select coalesce(max(n), 0)::int as n from (
    select count(*) as n from msl.incidents where ended_at is null group by system_id) t`;
  return rows[0]?.n ?? 0;
}

const ms = (minute: number) => at(minute).getTime();

afterAll(async () => {
  await sql.end();
});

beforeEach(async () => {
  await resetDb(sql);
});

describe("FAILURE_THRESHOLD and friends", () => {
  it("default to 3, 1000 and 10 and reject values out of range", () => {
    const base = {
      DATABASE_URL: TEST_DATABASE_URL,
      JWT_SECRET: "test-jwt-secret-that-is-at-least-32-characters-long",
      MSL_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"),
    };
    expect(loadConfig(base)).toMatchObject({
      FAILURE_THRESHOLD: 3,
      PROBE_TICK_MS: 1000,
      PROBE_CONCURRENCY: 10,
    });
    for (const [key, value] of [
      ["FAILURE_THRESHOLD", "0"],
      ["FAILURE_THRESHOLD", "11"],
      ["PROBE_TICK_MS", "199"],
      ["PROBE_TICK_MS", "10001"],
      ["PROBE_CONCURRENCY", "0"],
      ["PROBE_CONCURRENCY", "101"],
    ] as const) {
      expect(() => loadConfig({ ...base, [key]: value }), `${key}=${value}`).toThrow(key);
    }
  });
});

describe("nextState", () => {
  const statuses = ["UNKNOWN", "UP", "DEGRADED", "DOWN", "PAUSED"] as const;

  it.each(statuses)("goes to UP with 0 failures from %s", (status) => {
    expect(nextState({ status, consecutiveFailures: 7 }, "UP", 3)).toEqual({
      status: "UP",
      consecutiveFailures: 0,
      incident: "close",
    });
  });

  it.each(["UNKNOWN", "UP"] as const)("waits for the threshold from %s", (status) => {
    let state: MonitorState = { status, consecutiveFailures: 0 };
    const seen = (["DEGRADED", "DOWN", "DOWN"] as const).map((raw) => {
      const next = nextState(state, raw, 3);
      state = next;
      return next;
    });
    expect(seen).toEqual([
      { status, consecutiveFailures: 1, incident: "none" },
      { status, consecutiveFailures: 2, incident: "none" },
      { status: "DOWN", consecutiveFailures: 3, incident: "open" },
    ]);
  });

  it("switches at once between DEGRADED and DOWN", () => {
    expect(nextState({ status: "DEGRADED", consecutiveFailures: 3 }, "DOWN", 3)).toEqual({
      status: "DOWN",
      consecutiveFailures: 4,
      incident: "switch",
    });
    expect(nextState({ status: "DOWN", consecutiveFailures: 9 }, "DEGRADED", 3)).toEqual({
      status: "DEGRADED",
      consecutiveFailures: 10,
      incident: "switch",
    });
  });

  it.each(["DOWN", "DEGRADED"] as const)("only touches the incident on a repeated %s", (raw) => {
    expect(nextState({ status: raw, consecutiveFailures: 4 }, raw, 3)).toEqual({
      status: raw,
      consecutiveFailures: 5,
      incident: "touch",
    });
  });

  it("opens on the first failure with a threshold of 1", () => {
    expect(nextState({ status: "UP", consecutiveFailures: 0 }, "DEGRADED", 1)).toMatchObject({
      status: "DEGRADED",
      incident: "open",
    });
  });
});

describe("recordCheck", () => {
  it("writes the check and the system state, then opens, switches, touches and closes", async () => {
    const id = await newSystem();

    const up = await record(id, "UP", 0);
    expect(up).toMatchObject({
      status: "UP",
      consecutiveFailures: 0,
      lastCheckedAt: at(0).toISOString(),
      lastVersion: "2.1.0",
      lastCommit: "abc1234",
      lastErrorCode: null,
    });
    const [check] = await sql`select * from msl.checks where system_id = ${id}`;
    expect(check).toMatchObject({
      raw_status: "UP",
      health_http_status: 200,
      health_body_status: "ok",
      health_latency_ms: 42,
      health_error_code: null,
      ready_http_status: 200,
      ready_latency_ms: 42,
      version: "2.1.0",
      commit: "abc1234",
    });

    expect((await record(id, "DEGRADED", 1))?.status).toBe("UP");
    expect((await record(id, "DEGRADED", 2))?.status).toBe("UP");
    expect(await incidentsOf(id)).toEqual([]);
    const degraded = await record(id, "DEGRADED", 3, "HTTP_500");
    expect(degraded).toMatchObject({
      status: "DEGRADED",
      consecutiveFailures: 3,
      lastErrorCode: "HTTP_500",
      lastVersion: "2.1.0",
    });

    const down = await record(id, "DOWN", 4, "TIMEOUT");
    expect(down).toMatchObject({
      status: "DOWN",
      consecutiveFailures: 4,
      lastErrorCode: "TIMEOUT",
    });
    // A failing health keeps the last version seen instead of blanking it.
    expect(down).toMatchObject({ lastVersion: "2.1.0", lastCommit: "abc1234" });
    await record(id, "DOWN", 5, "ECONNREFUSED");
    expect(await maxOpenIncidents()).toBe(1);

    const back = await record(id, "UP", 6);
    expect(back).toMatchObject({ status: "UP", consecutiveFailures: 0, lastErrorCode: null });

    expect(await incidentsOf(id)).toEqual([
      {
        status: "DEGRADED",
        started_at: ms(3),
        ended_at: ms(4),
        first_error_code: "HTTP_500",
        last_error_code: "HTTP_500",
      },
      {
        status: "DOWN",
        started_at: ms(4),
        ended_at: ms(6),
        first_error_code: "TIMEOUT",
        last_error_code: "ECONNREFUSED",
      },
    ]);
    const rows = await sql`select raw_status from msl.checks where system_id = ${id}`;
    expect(rows).toHaveLength(7);
    expect(await maxOpenIncidents()).toBe(0);
  });

  it("stores the ready columns as null when the system has no readyUrl", async () => {
    const id = await newSystem();
    const onlyHealth: ProbeResult = { ...result("UP"), ready: null };
    await recordCheck(db, id, onlyHealth, { threshold: 3, checkedAt: at(0) });
    const [check] = await sql`select ready_http_status, ready_latency_ms, ready_error_code
      from msl.checks where system_id = ${id}`;
    expect(check).toEqual({
      ready_http_status: null,
      ready_latency_ms: null,
      ready_error_code: null,
    });
  });

  it("reopens an incident for a failing system that has none", async () => {
    const id = await newSystem();
    await sql`update msl.systems set current_status = 'DOWN', consecutive_failures = 5
      where id = ${id}`;
    await record(id, "DOWN", 0, "TIMEOUT");
    expect(await incidentsOf(id)).toMatchObject([{ status: "DOWN", ended_at: null }]);
  });

  it.each([
    ["paused", sql`update msl.systems set is_paused = true, current_status = 'PAUSED'`],
    ["soft-deleted", sql`update msl.systems set deleted_at = now()`],
  ])("writes nothing and returns null for a %s system", async (_label, change) => {
    const id = await newSystem();
    await change;
    expect(await record(id, "DOWN", 0)).toBeNull();
    expect(await sql`select 1 from msl.checks`).toHaveLength(0);
    const [system] = await sql`select current_status, last_checked_at from msl.systems`;
    expect(system?.last_checked_at).toBeNull();
  });

  it("returns null for an unknown id", async () => {
    const unknown = await recordCheck(db, "8f1d7c2e-1111-4222-8333-944455556666", result("UP"), {
      threshold: 3,
      checkedAt: at(0),
    });
    expect(unknown).toBeNull();
  });

  it("rolls the check back when the transaction fails", async () => {
    const id = await newSystem();
    const broken = { ...result("UP"), raw: "BROKEN" as RawStatus };
    await expect(recordCheck(db, id, broken, { threshold: 3, checkedAt: at(0) })).rejects.toThrow();
    expect(await sql`select 1 from msl.checks`).toHaveLength(0);
  });

  it("keeps one open incident per system when checks of several systems interleave", async () => {
    const ids = await Promise.all(["A", "B", "C"].map(newSystem));
    for (let minute = 0; minute < 6; minute += 1) {
      await Promise.all(ids.map((id) => record(id, minute % 2 ? "DOWN" : "DEGRADED", minute)));
    }
    expect(await maxOpenIncidents()).toBe(1);
    const open = await sql`select system_id from msl.incidents where ended_at is null`;
    expect(open).toHaveLength(3);
  });
});
