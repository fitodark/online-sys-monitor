import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createDb } from "../../src/server/db/client.ts";
import { loadConfig } from "../../src/server/env.ts";
import { createLogger, type LogLevel } from "../../src/server/logger.ts";
import { runRetention } from "../../src/server/retention.ts";
import { resetDb, TEST_DATABASE_URL } from "../helpers/db.ts";

const { sql, db } = createDb(TEST_DATABASE_URL);
const NOW = new Date("2026-12-22T12:00:00.000Z");
const daysAgo = (days: number) => new Date(NOW.getTime() - days * 86_400_000).toISOString();

async function newSystem(): Promise<string> {
  const rows = await sql<{ id: string }[]>`insert into msl.systems (name, environment, health_url)
    values ('retención', 'DEV', 'http://x.test/health') returning id`;
  const id = rows[0]?.id;
  if (id === undefined) throw new Error("insert failed");
  return id;
}

async function addChecks(systemId: string, at: string, count = 1) {
  await sql`insert into msl.checks (system_id, checked_at, raw_status, health_latency_ms)
    select ${systemId}, ${at}::timestamptz, 'UP', 5 from generate_series(1, ${count})`;
}

async function addIncident(systemId: string, startedAt: string, endedAt: string | null) {
  await sql`insert into msl.incidents (system_id, status, started_at, ended_at)
    values (${systemId}, 'DOWN', ${startedAt}, ${endedAt})`;
}

afterAll(async () => {
  await sql.end();
});

beforeEach(async () => {
  await resetDb(sql);
});

describe("retention settings", () => {
  const base = {
    DATABASE_URL: TEST_DATABASE_URL,
    JWT_SECRET: "test-jwt-secret-that-is-at-least-32-characters-long",
    MSL_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"),
  };

  it("default to 7 days, 90 days and info", () => {
    expect(loadConfig(base)).toMatchObject({
      CHECK_RETENTION_DAYS: 7,
      INCIDENT_RETENTION_DAYS: 90,
      LOG_LEVEL: "info",
    });
  });

  it.each([
    ["CHECK_RETENTION_DAYS", "0"],
    ["CHECK_RETENTION_DAYS", "366"],
    ["INCIDENT_RETENTION_DAYS", "0"],
    ["INCIDENT_RETENTION_DAYS", "3651"],
    ["LOG_LEVEL", "verbose"],
  ])("reject %s=%s", (key, value) => {
    expect(() => loadConfig({ ...base, [key]: value })).toThrow(key);
  });
});

describe("runRetention", () => {
  it("deletes checks older than checkDays and keeps the newer ones", async () => {
    const id = await newSystem();
    await addChecks(id, daysAgo(8), 2);
    await addChecks(id, new Date(new Date(daysAgo(7)).getTime() - 1000).toISOString());
    await addChecks(id, daysAgo(6), 3);
    await addChecks(id, daysAgo(0));

    const result = await runRetention({ db, now: NOW, checkDays: 7, incidentDays: 90 });
    expect(result).toEqual({ checksDeleted: 3, incidentsDeleted: 0 });
    const left = await sql`select checked_at from msl.checks`;
    expect(left).toHaveLength(4);
  });

  it("deletes closed incidents older than incidentDays and keeps open ones of any age", async () => {
    const id = await newSystem();
    await addIncident(id, daysAgo(120), daysAgo(91));
    await addIncident(id, daysAgo(120), daysAgo(89));
    await addIncident(id, daysAgo(400), null);

    const result = await runRetention({ db, now: NOW, checkDays: 7, incidentDays: 90 });
    expect(result).toEqual({ checksDeleted: 0, incidentsDeleted: 1 });
    const left = await sql<{ open: boolean }[]>`select ended_at is null as open
      from msl.incidents order by started_at`;
    expect(left).toEqual([{ open: true }, { open: false }]);
  });

  it("keeps deleting in batches until nothing old remains and returns the total", async () => {
    const id = await newSystem();
    await addChecks(id, daysAgo(30), 12);
    await addChecks(id, daysAgo(1), 2);
    for (let i = 0; i < 5; i += 1) await addIncident(id, daysAgo(200), daysAgo(100));

    const result = await runRetention({
      db,
      now: NOW,
      checkDays: 7,
      incidentDays: 90,
      batchSize: 5,
    });
    expect(result).toEqual({ checksDeleted: 12, incidentsDeleted: 5 });
    expect(await sql`select 1 from msl.checks`).toHaveLength(2);
    expect(await sql`select 1 from msl.incidents`).toHaveLength(0);
  });

  it("rejects a batch size below 1", async () => {
    await expect(
      runRetention({ db, now: NOW, checkDays: 7, incidentDays: 90, batchSize: 0 }),
    ).rejects.toThrow(/batchSize/);
  });
});

describe("createLogger", () => {
  function capture(level: LogLevel = "debug") {
    const lines: string[] = [];
    const logger = createLogger({ level, write: (line) => lines.push(line), now: () => NOW });
    return {
      logger,
      lines,
      parsed: () => lines.map((l) => JSON.parse(l) as Record<string, unknown>),
    };
  }

  it("writes one JSON line per entry with ts, level and msg", () => {
    const { logger, lines, parsed } = capture();
    logger.info("msl listening", { port: 3000 });
    logger.warn("slow", { ms: 900 });
    expect(lines.every((line) => line.endsWith("\n") && !line.slice(0, -1).includes("\n"))).toBe(
      true,
    );
    expect(Object.keys(parsed()[0] ?? {})).toEqual(["ts", "level", "msg", "port"]);
    expect(parsed()).toEqual([
      { ts: NOW.toISOString(), level: "info", msg: "msl listening", port: 3000 },
      { ts: NOW.toISOString(), level: "warn", msg: "slow", ms: 900 },
    ]);
  });

  it("redacts secret fields at any depth, whatever their case", () => {
    const { logger, lines, parsed } = capture();
    logger.error("request failed", {
      authorization: "Bearer abc",
      password: "hunter2-secret",
      token: "t-123",
      cookie: "msl_session=xyz",
      authHeaderValue: "Bearer probe",
      nested: { Authorization: "Bearer deep", list: [{ refreshToken: "r-1", ok: 1 }] },
      system: { name: "Facturación", hasAuthHeader: true },
    });
    expect(parsed()[0]).toMatchObject({
      authorization: "[REDACTED]",
      password: "[REDACTED]",
      token: "[REDACTED]",
      cookie: "[REDACTED]",
      authHeaderValue: "[REDACTED]",
      nested: { Authorization: "[REDACTED]", list: [{ refreshToken: "[REDACTED]", ok: 1 }] },
      system: { name: "Facturación", hasAuthHeader: true },
    });
    for (const secret of ["abc", "hunter2", "t-123", "xyz", "probe", "deep", "r-1"]) {
      expect(lines[0]).not.toContain(secret);
    }
  });

  it("drops entries below the level and keeps errors, causes and cycles readable", () => {
    const { logger, parsed } = capture("warn");
    logger.debug("hidden");
    logger.info("hidden");
    const loop: Record<string, unknown> = { name: "loop" };
    loop.self = loop;
    const cause = Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" });
    logger.error("scheduler error", { error: new Error("probe failed", { cause }), loop });
    logger.error("fields cannot fake the envelope", { level: "debug", msg: "x", ts: "y" });
    const [first, second] = parsed();
    expect(parsed()).toHaveLength(2);
    expect(first).toMatchObject({
      level: "error",
      error: {
        name: "Error",
        message: "probe failed",
        cause: { message: "connect ECONNREFUSED", code: "ECONNREFUSED" },
      },
      loop: { name: "loop", self: "[Circular]" },
    });
    expect(second).toEqual({
      ts: NOW.toISOString(),
      level: "error",
      msg: "fields cannot fake the envelope",
    });
  });
});
