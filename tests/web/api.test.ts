import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, api, apiFetch, setUnauthorizedHandler } from "../../src/web/lib/api.ts";
import { STATUS_META, type SystemStatus } from "../../src/web/lib/types.ts";

type Call = { url: string; init: RequestInit };
const fetchMock = vi.fn<(input: string, init: RequestInit) => Promise<Response>>();

function respond(status: number, body?: unknown) {
  fetchMock.mockResolvedValueOnce(
    new Response(body === undefined ? null : JSON.stringify(body), {
      status,
      headers: body === undefined ? {} : { "Content-Type": "application/json" },
    }),
  );
}

function lastCall(): Call {
  const call = fetchMock.mock.calls.at(-1);
  if (call === undefined) throw new Error("fetch was not called");
  return { url: call[0], init: call[1] };
}

const header = (call: Call, name: string) => new Headers(call.init.headers).get(name);

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  setUnauthorizedHandler(undefined);
  vi.unstubAllGlobals();
});

describe("apiFetch requests", () => {
  it.each(["POST", "PATCH", "DELETE"])(
    "sends JSON content type, body {} and same-origin credentials on %s without a body",
    async (method) => {
      respond(200, { ok: true });
      await apiFetch("/api/x", { method });
      const call = lastCall();
      expect(call.init.method).toBe(method);
      expect(header(call, "Content-Type")).toBe("application/json");
      expect(call.init.body).toBe("{}");
      expect(call.init.credentials).toBe("same-origin");
    },
  );

  it("sends GET with same-origin credentials and no body or content type", async () => {
    respond(200, { ok: true });
    await apiFetch("/api/x");
    const call = lastCall();
    expect(call.init.method).toBe("GET");
    expect(call.init.body).toBeUndefined();
    expect(header(call, "Content-Type")).toBeNull();
    expect(call.init.credentials).toBe("same-origin");
  });

  it("serialises a JSON body and keeps caller headers", async () => {
    respond(200, { ok: true });
    await apiFetch("/api/x", { method: "PATCH", json: { name: "A" }, headers: { "X-Test": "1" } });
    const call = lastCall();
    expect(call.init.body).toBe('{"name":"A"}');
    expect(header(call, "X-Test")).toBe("1");
    expect(header(call, "Content-Type")).toBe("application/json");
  });

  it("resolves with the parsed JSON body", async () => {
    respond(200, { total: 3 });
    await expect(apiFetch("/api/summary")).resolves.toEqual({ total: 3 });
  });

  it("resolves with undefined on 204", async () => {
    respond(204);
    await expect(apiFetch("/api/systems/1", { method: "DELETE" })).resolves.toBeUndefined();
  });
});

describe("apiFetch errors", () => {
  it("rejects with an ApiError carrying the status, error.code and message", async () => {
    respond(409, {
      error: { code: "CONFLICT", message: "A system with this name already exists" },
    });
    const error = await apiFetch("/api/systems", { method: "POST" }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({
      status: 409,
      code: "CONFLICT",
      message: "A system with this name already exists",
    });
  });

  it("calls the unauthorized handler once on a 401 and still rejects", async () => {
    const handler = vi.fn();
    setUnauthorizedHandler(handler);
    respond(401, { error: { code: "UNAUTHENTICATED", message: "Session required" } });
    await expect(api.summary()).rejects.toMatchObject({ status: 401, code: "UNAUTHENTICATED" });
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it("does not call the handler for other errors or for a failed login", async () => {
    const handler = vi.fn();
    setUnauthorizedHandler(handler);
    respond(403, { error: { code: "FORBIDDEN", message: "No" } });
    await expect(api.systems()).rejects.toMatchObject({ status: 403, code: "FORBIDDEN" });
    respond(401, {
      error: { code: "INVALID_CREDENTIALS", message: "Invalid username or password" },
    });
    await expect(api.login("ana", "mal")).rejects.toMatchObject({ code: "INVALID_CREDENTIALS" });
    expect(handler).not.toHaveBeenCalled();
  });

  it("falls back to INTERNAL when the body is not an error envelope", async () => {
    fetchMock.mockResolvedValueOnce(new Response("<html>bad gateway</html>", { status: 502 }));
    await expect(apiFetch("/api/summary")).rejects.toMatchObject({ status: 502, code: "INTERNAL" });
  });

  it("turns a network failure into an ApiError with status 0", async () => {
    fetchMock.mockRejectedValueOnce(new TypeError("fetch failed"));
    await expect(apiFetch("/api/summary")).rejects.toMatchObject({ status: 0, code: "INTERNAL" });
  });
});

describe("api helpers", () => {
  it("unwraps user and items and builds the expected requests", async () => {
    respond(200, { user: { id: "u1", username: "ana", role: "admin" } });
    await expect(api.me()).resolves.toEqual({ id: "u1", username: "ana", role: "admin" });
    expect(lastCall().url).toBe("/api/auth/me");

    respond(200, { user: { id: "u1", username: "ana", role: "admin" } });
    await api.login("ana", "secreta");
    expect(lastCall()).toMatchObject({ url: "/api/auth/login", init: { method: "POST" } });
    expect(lastCall().init.body).toBe('{"username":"ana","password":"secreta"}');

    respond(200, { items: [{ id: "s1" }] });
    await expect(api.systems()).resolves.toEqual([{ id: "s1" }]);

    respond(200, { items: [] });
    await api.checks("a/b", 6);
    expect(lastCall().url).toBe("/api/systems/a%2Fb/checks?hours=6");

    respond(202, { queued: true });
    await expect(api.checkNow("s1")).resolves.toEqual({ queued: true });
    expect(lastCall()).toMatchObject({
      url: "/api/systems/s1/check-now",
      init: { method: "POST", body: "{}" },
    });

    respond(200, { id: "s1" });
    await api.updateSystem("s1", { authHeaderValue: null });
    expect(lastCall().init.body).toBe('{"authHeaderValue":null}');
  });
});

describe("STATUS_META", () => {
  it.each([
    ["UP", "En línea"],
    ["DEGRADED", "Degradado"],
    ["DOWN", "Caído"],
    ["PAUSED", "En pausa"],
    ["UNKNOWN", "Verificando"],
  ] as const)("labels %s as %s", (status: SystemStatus, label) => {
    expect(STATUS_META[status].label).toBe(label);
  });

  it("covers exactly the five statuses", () => {
    expect(Object.keys(STATUS_META).sort()).toEqual([
      "DEGRADED",
      "DOWN",
      "PAUSED",
      "UNKNOWN",
      "UP",
    ]);
  });
});
