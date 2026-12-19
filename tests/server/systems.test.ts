import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../../src/server/app.ts";
import { createSessionToken, SESSION_COOKIE } from "../../src/server/auth/session.ts";
import { createDb } from "../../src/server/db/client.ts";
import { loadConfig, type RawEnv } from "../../src/server/env.ts";
import {
  getAuthHeader,
  getSystem,
  type MslEvent,
  type SystemSummary,
} from "../../src/server/systems/repo.ts";
import { createUser } from "../../src/server/users/users.ts";
import { resetDb, TEST_DATABASE_URL } from "../helpers/db.ts";

const KEY = Buffer.alloc(32, 7).toString("base64");
const env: RawEnv = {
  NODE_ENV: "test",
  DATABASE_URL: TEST_DATABASE_URL,
  JWT_SECRET: "test-jwt-secret-that-is-at-least-32-characters-long",
  MSL_ENCRYPTION_KEY: KEY,
};
const config = loadConfig(env);
const { sql, db } = createDb(TEST_DATABASE_URL);
const ORIGIN = "http://msl.local";
const SECRET = "Bearer super-secret-probe-token";
const UNKNOWN_ID = "8f1d7c2e-1111-4222-8333-944455556666";
const valid = {
  name: "Facturación",
  environment: "PROD",
  healthUrl: "https://fact.intra/health",
};

let events: MslEvent[] = [];
const app = createApp({ config, db, publish: (event) => events.push(event) });
let admin = { id: "", cookie: "" };
let viewer = { id: "", cookie: "" };

async function sessionFor(username: string, role: "admin" | "viewer") {
  const user = await createUser(db, { username, role, password: "Correct-Horse-12" });
  return { id: user.id, cookie: `${SESSION_COOKIE}=${await createSessionToken(user, config)}` };
}

async function call(method: string, path: string, body?: unknown, cookie = admin.cookie) {
  return app.request(`${ORIGIN}/api/systems${path}`, {
    method,
    headers: { "content-type": "application/json", origin: ORIGIN, cookie },
    body: method === "GET" ? undefined : JSON.stringify(body ?? {}),
  });
}

async function create(overrides: Record<string, unknown> = {}): Promise<SystemSummary> {
  const res = await call("POST", "", { ...valid, ...overrides });
  expect(res.status).toBe(201);
  return (await res.json()) as SystemSummary;
}

async function expectError(res: Response, status: number, code: string) {
  expect(res.status).toBe(status);
  expect(((await res.json()) as { error: { code: string } }).error.code).toBe(code);
}

async function audits() {
  return sql<
    { action: string; actor_id: string; target_id: string; metadata: Record<string, unknown> }[]
  >`select action, actor_id, target_id, metadata from msl.audit_events order by occurred_at`;
}

async function storedHeader(id: string) {
  const row = await getSystem(db, id);
  if (row === undefined) throw new Error("system not found");
  return { enc: row.authHeaderValueEnc, header: getAuthHeader(row, KEY) };
}

async function openIncident(id: string) {
  await sql`insert into msl.incidents (system_id, status, started_at)
    values (${id}, 'DOWN', now() - interval '5 minutes')`;
}

async function openIncidents(id: string): Promise<number> {
  const rows = await sql`select 1 from msl.incidents where system_id = ${id} and ended_at is null`;
  return rows.length;
}

afterAll(async () => {
  await sql.end();
});

beforeEach(async () => {
  await resetDb(sql);
  admin = await sessionFor("ana.ops", "admin");
  viewer = await sessionFor("leo.view", "viewer");
  events = [];
});

describe("MSL_ENCRYPTION_KEY", () => {
  it("is required and must decode to 32 bytes", () => {
    for (const key of [undefined, "not base64!", Buffer.alloc(16).toString("base64")]) {
      expect(() => loadConfig({ ...env, MSL_ENCRYPTION_KEY: key })).toThrow(/MSL_ENCRYPTION_KEY/);
    }
  });
});

describe("POST /api/systems", () => {
  it("creates with defaults, audits once and publishes", async () => {
    const system = await create({ name: "  Facturación " });
    expect(system).toMatchObject({
      ...valid,
      readyUrl: null,
      intervalSeconds: 30,
      timeoutMs: 5000,
      allowSelfSigned: false,
      authHeaderName: null,
      hasAuthHeader: false,
      isPaused: false,
      status: "UNKNOWN",
      consecutiveFailures: 0,
    });
    const rows = await audits();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      action: "system.create",
      actor_id: admin.id,
      target_id: system.id,
      metadata: { after: system },
    });
    expect(events).toEqual([{ type: "system.updated", system }]);
  });

  it.each([
    ["a non-URL", { healthUrl: "nope" }],
    ["a non-http URL", { healthUrl: "ftp://fact.intra/health" }],
    ["an invalid readyUrl", { readyUrl: "javascript:alert(1)" }],
    ["interval 9", { intervalSeconds: 9 }],
    ["interval 3601", { intervalSeconds: 3601 }],
    ["timeout 499", { timeoutMs: 499 }],
    ["timeout 30001", { timeoutMs: 30_001 }],
    ["a blank name", { name: "   " }],
    ["an unknown environment", { environment: "STAGING" }],
    ["a header value with a line break", { authHeaderValue: "a\r\nX-Evil: 1" }],
  ])("answers 400 for %s", async (_label, overrides) => {
    await expectError(await call("POST", "", { ...valid, ...overrides }), 400, "VALIDATION_FAILED");
    expect(await audits()).toHaveLength(0);
    expect(events).toHaveLength(0);
  });

  it("accepts the limits themselves", async () => {
    await create({ name: "min", intervalSeconds: 10, timeoutMs: 500 });
    await create({ name: "max", intervalSeconds: 3600, timeoutMs: 30_000 });
  });

  it("answers 400, not 500, for a body that is not JSON", async () => {
    const res = await app.request(`${ORIGIN}/api/systems`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: admin.cookie },
      body: "{not json",
    });
    await expectError(res, 400, "VALIDATION_FAILED");
  });

  it("answers 409 for a name in use, on create and on rename, and frees it on delete", async () => {
    const first = await create();
    await expectError(await call("POST", "", valid), 409, "CONFLICT");
    const other = await create({ name: "Nómina" });
    await expectError(await call("PATCH", `/${other.id}`, { name: valid.name }), 409, "CONFLICT");
    expect((await audits()).map((a) => a.action)).toEqual(["system.create", "system.create"]);
    expect((await call("DELETE", `/${first.id}`)).status).toBe(204);
    await create();
  });
});

describe("auth header secrecy", () => {
  it("stores it encrypted and never returns, audits or publishes it", async () => {
    const system = await create({ authHeaderValue: SECRET });
    expect(system).toMatchObject({ hasAuthHeader: true, authHeaderName: "Authorization" });
    const { enc, header } = await storedHeader(system.id);
    expect(enc).toMatch(/^v1:/);
    expect(header).toEqual({ name: "Authorization", value: SECRET });

    const patched = await call("PATCH", `/${system.id}`, { authHeaderValue: `${SECRET}-2` });
    const rejected = await call("PATCH", `/${system.id}`, { authHeaderValue: `${SECRET}\n` });
    expect(rejected.status).toBe(400);
    const { enc: enc2 } = await storedHeader(system.id);
    const exposed = [
      JSON.stringify(system),
      await patched.text(),
      await rejected.text(),
      await (await call("GET", "")).text(),
      await (await call("GET", `/${system.id}`)).text(),
      JSON.stringify(await audits()),
      JSON.stringify(events),
    ].join("\n");
    expect(exposed).not.toContain(SECRET);
    expect(exposed).not.toContain(enc);
    expect(exposed).not.toContain(enc2);
    expect(exposed).not.toContain("v1:");
  });
});

describe("PATCH /api/systems/:id", () => {
  it("keeps the header when absent, replaces it with a string and removes it with null", async () => {
    const { id } = await create({ authHeaderName: "X-Api-Key", authHeaderValue: SECRET });
    const original = await storedHeader(id);

    expect((await call("PATCH", `/${id}`, { timeoutMs: 900 })).status).toBe(200);
    expect(await storedHeader(id)).toEqual(original);

    await call("PATCH", `/${id}`, { authHeaderValue: "new-value" });
    expect((await storedHeader(id)).header).toEqual({ name: "X-Api-Key", value: "new-value" });

    await call("PATCH", `/${id}`, { authHeaderName: "X-Other" });
    expect((await storedHeader(id)).header).toEqual({ name: "X-Other", value: "new-value" });

    const removed = await call("PATCH", `/${id}`, { authHeaderValue: null });
    expect(await removed.json()).toMatchObject({ hasAuthHeader: false, authHeaderName: null });
    expect(await storedHeader(id)).toEqual({ enc: null, header: null });
  });

  it("changes only the fields sent and audits before and after", async () => {
    const before = await create({
      readyUrl: "https://fact.intra/ready",
      intervalSeconds: 60,
      timeoutMs: 900,
      allowSelfSigned: true,
    });
    const res = await call("PATCH", `/${before.id}`, { name: "Facturas" });
    const after = (await res.json()) as SystemSummary;
    expect(after).toEqual({ ...before, name: "Facturas", updatedAt: after.updatedAt });
    expect((await audits())[1]).toMatchObject({
      action: "system.update",
      metadata: { before, after },
    });
    expect(events[1]).toEqual({ type: "system.updated", system: after });
    await expectError(
      await call("PATCH", `/${before.id}`, { intervalSeconds: 5 }),
      400,
      "VALIDATION_FAILED",
    );
  });
});

describe("authorization and unknown ids", () => {
  const mutations: [string, string][] = [
    ["PATCH", ""],
    ["DELETE", ""],
    ["POST", "/pause"],
    ["POST", "/resume"],
  ];

  it("lets a viewer read but answers 403 to every mutation", async () => {
    const system = await create();
    const list = await call("GET", "", undefined, viewer.cookie);
    expect(await list.json()).toEqual({ items: [system] });
    const one = await call("GET", `/${system.id}`, undefined, viewer.cookie);
    expect(await one.json()).toEqual(system);
    await expectError(await call("POST", "", valid, viewer.cookie), 403, "FORBIDDEN");
    for (const [method, suffix] of mutations) {
      const res = await call(method, `/${system.id}${suffix}`, {}, viewer.cookie);
      await expectError(res, 403, "FORBIDDEN");
    }
    expect(await audits()).toHaveLength(1);
  });

  it("answers 401 without a session", async () => {
    await expectError(await call("GET", "", undefined, ""), 401, "UNAUTHENTICATED");
  });

  it("answers 404 for unknown, malformed and soft-deleted ids", async () => {
    const { id } = await create();
    await call("DELETE", `/${id}`);
    for (const target of [UNKNOWN_ID, "not-a-uuid", id]) {
      for (const [method, suffix] of [["GET", ""] as const, ...mutations]) {
        await expectError(await call(method, `/${target}${suffix}`), 404, "NOT_FOUND");
      }
    }
    expect((await audits()).map((a) => a.action)).toEqual(["system.create", "system.delete"]);
  });
});

describe("pause, resume and delete", () => {
  it("moves through the states, closes open incidents, keeps the row and audits", async () => {
    const { id } = await create();
    await sql`update msl.systems set current_status = 'DOWN', consecutive_failures = 4
      where id = ${id}`;
    await openIncident(id);

    const paused = await call("POST", `/${id}/pause`);
    expect(paused.status).toBe(200);
    expect(await paused.json()).toMatchObject({ status: "PAUSED", isPaused: true });
    expect(await openIncidents(id)).toBe(0);

    const resumed = await call("POST", `/${id}/resume`);
    expect(resumed.status).toBe(200);
    expect(await resumed.json()).toMatchObject({
      status: "UNKNOWN",
      isPaused: false,
      consecutiveFailures: 0,
    });

    await openIncident(id);
    expect((await call("DELETE", `/${id}`)).status).toBe(204);
    expect(await openIncidents(id)).toBe(0);
    const rows = await sql`select deleted_at from msl.systems where id = ${id}`;
    expect(rows).toEqual([{ deleted_at: expect.any(String) }]);
    expect(await (await call("GET", "")).json()).toEqual({ items: [] });

    expect((await audits()).map((a) => a.action)).toEqual([
      "system.create",
      "system.pause",
      "system.resume",
      "system.delete",
    ]);
    expect(events.map((e) => e.type)).toEqual([
      "system.updated",
      "system.updated",
      "system.updated",
      "system.deleted",
    ]);
    expect(events[3]).toEqual({ type: "system.deleted", id });
  });
});
