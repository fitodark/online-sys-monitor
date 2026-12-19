import { Hono } from "hono";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import {
  type Action,
  type AuthEnv,
  authorize,
  csrfGuard,
  requireAction,
  requireSession,
} from "../../src/server/auth/middleware.ts";
import {
  createSessionToken,
  SESSION_COOKIE,
  verifySessionToken,
} from "../../src/server/auth/session.ts";
import { createDb } from "../../src/server/db/client.ts";
import { loadConfig } from "../../src/server/env.ts";
import { createUser, disableUser } from "../../src/server/users/users.ts";
import { resetDb, TEST_DATABASE_URL } from "../helpers/db.ts";

const config = loadConfig({
  NODE_ENV: "test",
  DATABASE_URL: TEST_DATABASE_URL,
  JWT_SECRET: "test-jwt-secret-that-is-at-least-32-characters-long",
  SESSION_TTL_HOURS: "8",
  MSL_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"),
});
const { sql, db } = createDb(TEST_DATABASE_URL);
const PASSWORD = "Correct-Horse-12";

function buildApp() {
  const app = new Hono<AuthEnv>();
  app.use("/api/*", csrfGuard());
  const guarded = new Hono<AuthEnv>();
  guarded.use("*", requireSession({ config, db }));
  guarded.get("/me", (c) => c.json(c.get("user")));
  guarded.post("/systems", requireAction("system.create"), (c) => c.json({ ok: true }, 201));
  app.route("/api/test", guarded);
  // An unguarded mutation, to exercise the CSRF guard on its own.
  app.post("/api/echo", (c) => c.json({ ok: true }));
  return app;
}

async function cookieFor(username: string, role: "admin" | "viewer") {
  const user = await createUser(db, { username, role, password: PASSWORD });
  const token = await createSessionToken(user, config);
  return { user, cookie: `${SESSION_COOKIE}=${token}` };
}

afterAll(async () => {
  await sql.end();
});

beforeEach(async () => {
  await resetDb(sql);
});

describe("createSessionToken / verifySessionToken", () => {
  const user = {
    id: "8f1d7c2e-1111-4222-8333-944455556666",
    role: "admin" as const,
    tokenVersion: 3,
  };

  it("round-trips sub, role and tv with the same secret", async () => {
    const token = await createSessionToken(user, config);
    expect(await verifySessionToken(token, config)).toEqual({
      sub: user.id,
      role: "admin",
      tv: 3,
    });
  });

  it("rejects a token signed with another secret", async () => {
    const other = { ...config, JWT_SECRET: "another-secret-that-is-also-32-characters-plus" };
    const token = await createSessionToken(user, other);
    expect(await verifySessionToken(token, config)).toBeNull();
  });

  it("rejects a token past its exp and garbage input", async () => {
    const issued = new Date("2026-01-01T00:00:00Z");
    const token = await createSessionToken(user, config, issued);
    const justBefore = new Date(issued.getTime() + 8 * 3600 * 1000 - 1000);
    const after = new Date(issued.getTime() + 8 * 3600 * 1000 + 1000);
    expect(await verifySessionToken(token, config, justBefore)).not.toBeNull();
    expect(await verifySessionToken(token, config, after)).toBeNull();
    expect(await verifySessionToken("not.a.jwt", config)).toBeNull();
  });
});

describe("requireSession", () => {
  it("answers 401 UNAUTHENTICATED without a cookie or with an invalid one", async () => {
    const app = buildApp();
    const cases: Record<string, string>[] = [{}, { cookie: `${SESSION_COOKIE}=garbage` }];
    for (const headers of cases) {
      const res = await app.request("/api/test/me", { headers });
      expect(res.status).toBe(401);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe(
        "UNAUTHENTICATED",
      );
    }
  });

  it("lets a valid session through and exposes the user", async () => {
    const { cookie } = await cookieFor("ana.ops", "viewer");
    const res = await buildApp().request("/api/test/me", { headers: { cookie } });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ username: "ana.ops", role: "viewer" });
  });

  it("answers 401 when tv differs from token_version or the user is inactive", async () => {
    const app = buildApp();
    const { user } = await cookieFor("ana.ops", "admin");
    const stale = await createSessionToken({ ...user, tokenVersion: 7 }, config);
    const staleRes = await app.request("/api/test/me", {
      headers: { cookie: `${SESSION_COOKIE}=${stale}` },
    });
    expect(staleRes.status).toBe(401);

    const { cookie } = await cookieFor("bob.ops", "admin");
    expect((await app.request("/api/test/me", { headers: { cookie } })).status).toBe(200);
    await disableUser(db, "bob.ops");
    const disabled = await app.request("/api/test/me", { headers: { cookie } });
    expect(disabled.status).toBe(401);
    expect(((await disabled.json()) as { error: { code: string } }).error.code).toBe(
      "UNAUTHENTICATED",
    );
  });
});

describe("authorize / requireAction", () => {
  const actions: Action[] = [
    "system.read",
    "system.create",
    "system.update",
    "system.delete",
    "system.pause",
    "system.check",
  ];

  it("allows viewer only system.read and admin everything", () => {
    for (const action of actions) {
      expect(authorize({ role: "admin" }, action)).toBe(true);
      expect(authorize({ role: "viewer" }, action)).toBe(action === "system.read");
    }
  });

  it("answers 403 FORBIDDEN for a viewer on a guarded mutation and 201 for an admin", async () => {
    const app = buildApp();
    const json = { "content-type": "application/json" };
    const viewer = await cookieFor("vera.view", "viewer");
    const denied = await app.request("/api/test/systems", {
      method: "POST",
      headers: { ...json, cookie: viewer.cookie },
      body: "{}",
    });
    expect(denied.status).toBe(403);
    expect(((await denied.json()) as { error: { code: string } }).error.code).toBe("FORBIDDEN");

    const admin = await cookieFor("ana.ops", "admin");
    const allowed = await app.request("/api/test/systems", {
      method: "POST",
      headers: { ...json, cookie: admin.cookie },
      body: "{}",
    });
    expect(allowed.status).toBe(201);
  });
});

describe("csrfGuard", () => {
  it("answers 415 UNSUPPORTED_MEDIA_TYPE for a POST without application/json", async () => {
    const app = buildApp();
    const cases: Record<string, string>[] = [{}, { "content-type": "text/plain" }];
    for (const headers of cases) {
      const res = await app.request("http://msl.local/api/echo", {
        method: "POST",
        headers,
        body: "x",
      });
      expect(res.status).toBe(415);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe(
        "UNSUPPORTED_MEDIA_TYPE",
      );
    }
  });

  it("answers 403 CSRF_REJECTED when Origin's host differs from the request host", async () => {
    const res = await buildApp().request("http://msl.local/api/echo", {
      method: "POST",
      headers: { "content-type": "application/json", origin: "https://evil.example" },
      body: "{}",
    });
    expect(res.status).toBe(403);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("CSRF_REJECTED");
  });

  it("accepts a same-host Origin, a missing Origin, and leaves GET alone", async () => {
    const app = buildApp();
    const json = { "content-type": "application/json; charset=utf-8" };
    const same = await app.request("http://msl.local/api/echo", {
      method: "POST",
      headers: { ...json, origin: "http://msl.local" },
      body: "{}",
    });
    expect(same.status).toBe(200);
    const noOrigin = await app.request("http://msl.local/api/echo", {
      method: "POST",
      headers: json,
      body: "{}",
    });
    expect(noOrigin.status).toBe(200);
    const get = await app.request("http://msl.local/api/test/me");
    expect(get.status).toBe(401);
  });
});
