import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../../src/server/app.ts";
import { createDb } from "../../src/server/db/client.ts";
import { loadConfig, type RawEnv } from "../../src/server/env.ts";
import { createUser, disableUser, findUserByUsername } from "../../src/server/users/users.ts";
import { resetDb, TEST_DATABASE_URL } from "../helpers/db.ts";

const baseEnv: RawEnv = {
  NODE_ENV: "test",
  DATABASE_URL: TEST_DATABASE_URL,
  JWT_SECRET: "test-jwt-secret-that-is-at-least-32-characters-long",
  SESSION_TTL_HOURS: "8",
  MSL_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"),
};
const { sql, db } = createDb(TEST_DATABASE_URL);
const PASSWORD = "Correct-Horse-12";
const ORIGIN = "http://msl.local";

type AuditRow = { action: string; actor_id: string | null; metadata: Record<string, unknown> };

function makeApp(env: RawEnv = {}, now?: () => Date) {
  return createApp({ config: loadConfig({ ...baseEnv, ...env }), db, now });
}

function post(path: string, body: unknown, headers: Record<string, string> = {}) {
  return {
    url: `${ORIGIN}${path}`,
    init: {
      method: "POST",
      headers: { "content-type": "application/json", origin: ORIGIN, ...headers },
      body: JSON.stringify(body),
    },
  };
}

async function login(app: ReturnType<typeof makeApp>, username: string, password: string) {
  const { url, init } = post("/api/auth/login", { username, password });
  return app.request(url, init);
}

function sessionCookie(res: Response): string | undefined {
  const header = res.headers.get("set-cookie") ?? "";
  return header.match(/msl_session=[^;]*/)?.[0];
}

async function auditRows(): Promise<AuditRow[]> {
  return sql<
    AuditRow[]
  >`select action, actor_id, metadata from msl.audit_events order by occurred_at`;
}

afterAll(async () => {
  await sql.end();
});

beforeEach(async () => {
  await resetDb(sql);
  await createUser(db, { username: "ana.ops", role: "admin", password: PASSWORD });
});

describe("POST /api/auth/login", () => {
  it("logs in an active user, sets the cookie, updates last_login_at and audits", async () => {
    const res = await login(makeApp(), "Ana.Ops", PASSWORD);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { user: { id: string; username: string; role: string } };
    expect(body.user).toMatchObject({ username: "ana.ops", role: "admin" });
    expect(Object.keys(body.user).sort()).toEqual(["id", "role", "username"]);

    const cookie = res.headers.get("set-cookie") ?? "";
    expect(cookie).toMatch(/^msl_session=[^;]+/);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Strict/i);
    expect(cookie).toMatch(/Path=\//);
    expect(cookie).toMatch(/Max-Age=28800/);
    expect(cookie).not.toMatch(/Secure/i);

    expect((await findUserByUsername(db, "ana.ops"))?.lastLoginAt).toBeInstanceOf(Date);
    const audits = await auditRows();
    expect(audits.map((a) => a.action)).toEqual(["auth.login"]);
    expect(audits[0]?.actor_id).toBe(body.user.id);
  });

  it("answers 401 INVALID_CREDENTIALS for a wrong password, sets no cookie, audits without the password", async () => {
    const res = await login(makeApp(), "ana.ops", "Wrong-Password-99");
    expect(res.status).toBe(401);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe(
      "INVALID_CREDENTIALS",
    );
    expect(res.headers.get("set-cookie")).toBeNull();
    const audits = await auditRows();
    expect(audits.map((a) => a.action)).toEqual(["auth.login_failed"]);
    expect(audits[0]?.metadata).toEqual({ username: "ana.ops" });
    expect(JSON.stringify(audits)).not.toContain("Wrong-Password-99");
  });

  it("answers 401 for a disabled user and for an unknown user, same message", async () => {
    await disableUser(db, "ana.ops");
    const app = makeApp();
    const disabled = await login(app, "ana.ops", PASSWORD);
    const unknown = await login(app, "nobody", PASSWORD);
    expect(disabled.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(sessionCookie(disabled)).toBeUndefined();
    const [a, b] = (await Promise.all([disabled.json(), unknown.json()])) as {
      error: { code: string; message: string };
    }[];
    expect(a?.error).toEqual(b?.error);
    expect(a?.error.code).toBe("INVALID_CREDENTIALS");
    const audits = await auditRows();
    expect(audits.map((x) => x.action)).toEqual(["auth.login_failed", "auth.login_failed"]);
    expect(audits[1]?.actor_id).toBeNull();
  });

  it("answers 400 VALIDATION_FAILED for a malformed body", async () => {
    const { url, init } = post("/api/auth/login", { username: "" });
    const res = await makeApp().request(url, init);
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe(
      "VALIDATION_FAILED",
    );
  });

  it("answers 429 RATE_LIMITED on the 11th attempt from one IP within 60 s, then recovers", async () => {
    let clock = new Date("2026-12-18T10:00:00Z");
    const app = makeApp({}, () => clock);
    for (let attempt = 1; attempt <= 10; attempt += 1) {
      const res = await login(app, "ana.ops", attempt === 10 ? PASSWORD : "Wrong-Password-99");
      expect(res.status, `attempt ${attempt}`).not.toBe(429);
    }
    clock = new Date(clock.getTime() + 59_000);
    const eleventh = await login(app, "ana.ops", PASSWORD);
    expect(eleventh.status).toBe(429);
    expect(((await eleventh.json()) as { error: { code: string } }).error.code).toBe(
      "RATE_LIMITED",
    );
    clock = new Date(clock.getTime() + 61_000);
    expect((await login(app, "ana.ops", PASSWORD)).status).toBe(200);
  });

  it("adds Secure to the cookie when COOKIE_SECURE=true", async () => {
    const res = await login(makeApp({ COOKIE_SECURE: "true" }), "ana.ops", PASSWORD);
    expect(res.status).toBe(200);
    expect(res.headers.get("set-cookie") ?? "").toMatch(/;\s*Secure/i);
  });
});

describe("GET /api/auth/me and POST /api/auth/logout", () => {
  it("returns the logged-in user, then logs out with 204 and Max-Age=0", async () => {
    const app = makeApp();
    const loginRes = await login(app, "ana.ops", PASSWORD);
    const { user } = (await loginRes.json()) as { user: { id: string } };
    const cookie = sessionCookie(loginRes) ?? "";

    const me = await app.request(`${ORIGIN}/api/auth/me`, { headers: { cookie } });
    expect(me.status).toBe(200);
    expect(await me.json()).toEqual({ user: { id: user.id, username: "ana.ops", role: "admin" } });

    const { url, init } = post("/api/auth/logout", {}, { cookie });
    const logout = await app.request(url, init);
    expect(logout.status).toBe(204);
    expect(logout.headers.get("set-cookie") ?? "").toMatch(/msl_session=;.*Max-Age=0/);
    expect((await auditRows()).map((a) => a.action)).toEqual(["auth.login", "auth.logout"]);
  });

  it("answers 401 without a session, while unknown /api paths stay 404", async () => {
    const app = makeApp();
    expect((await app.request(`${ORIGIN}/api/auth/me`)).status).toBe(401);
    const { url, init } = post("/api/auth/logout", {});
    expect((await app.request(url, init)).status).toBe(401);
    const missing = await app.request(`${ORIGIN}/api/does-not-exist`);
    expect(missing.status).toBe(404);
    expect(((await missing.json()) as { error: { code: string } }).error.code).toBe("NOT_FOUND");
  });

  it("rejects a cross-origin login with 403 CSRF_REJECTED", async () => {
    const { url, init } = post(
      "/api/auth/login",
      { username: "ana.ops", password: PASSWORD },
      { origin: "https://evil.example" },
    );
    const res = await makeApp().request(url, init);
    expect(res.status).toBe(403);
    expect(sessionCookie(res)).toBeUndefined();
  });
});
