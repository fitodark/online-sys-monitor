import { readFileSync } from "node:fs";
import { createServer, type RequestListener, type Server } from "node:http";
import { createServer as createTlsServer } from "node:https";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import {
  classifyResponse,
  createDispatchers,
  dispatcherOptions,
  errorCodeFrom,
  type ProbeTarget,
  probeSystem,
  rawStatus,
} from "../../src/server/probe.ts";

const tls = {
  key: readFileSync(new URL("../fixtures/tls/key.pem", import.meta.url)),
  cert: readFileSync(new URL("../fixtures/tls/cert.pem", import.meta.url)),
};
const OK_BODY = '{"status":"ok","version":"1.0.0","commit":null}';
const dispatchers = createDispatchers();
const servers: Server[] = [];

async function listen(server: Server): Promise<number> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return (server.address() as AddressInfo).port;
}

function stop(server: Server): Promise<void> {
  server.closeAllConnections();
  return new Promise((resolve) => server.close(() => resolve()));
}

async function serve(handler: RequestListener): Promise<string> {
  const server = createServer(handler);
  servers.push(server);
  return `http://127.0.0.1:${await listen(server)}`;
}

async function serveTls(): Promise<string> {
  const server = createTlsServer(tls, (_req, res) => res.end(OK_BODY));
  servers.push(server);
  return `https://127.0.0.1:${await listen(server)}`;
}

function respond(status: number, body: string, headers: Record<string, string> = {}) {
  return serve((_req, res) => res.writeHead(status, headers).end(body));
}

function probe(healthUrl: string, overrides: Partial<ProbeTarget> = {}) {
  return probeSystem(
    {
      healthUrl,
      readyUrl: null,
      timeoutMs: 5000,
      allowSelfSigned: false,
      authHeader: null,
      ...overrides,
    },
    dispatchers,
  );
}

afterEach(async () => {
  await Promise.all(servers.splice(0).map(stop));
});

afterAll(async () => {
  await dispatchers.close();
});

describe("response classification", () => {
  it("accepts 200 with status ok and reads version and commit", async () => {
    const result = await probe(await respond(200, OK_BODY));
    expect(result).toMatchObject({ raw: "UP", errorCode: null, version: "1.0.0", commit: null });
    expect(result.ready).toBeNull();
    expect(result.health).toMatchObject({
      ok: true,
      httpStatus: 200,
      bodyStatus: "ok",
      errorCode: null,
      bodyExcerpt: OK_BODY,
      version: "1.0.0",
      commit: null,
    });
    expect(Number.isInteger(result.health.latencyMs)).toBe(true);
  });

  it.each([
    [200, '{"status":"degraded"}', "STATUS_NOT_OK", "degraded"],
    [200, "null", "STATUS_NOT_OK", null],
    [200, "<html>hola</html>", "INVALID_JSON", null],
    [200, "", "INVALID_JSON", null],
    [500, "boom", "HTTP_500", null],
    [503, '{"status":"error"}', "HTTP_503", "error"],
  ])("classifies %i %s as %s", async (status, body, errorCode, bodyStatus) => {
    const { raw, health } = await probe(await respond(status, body));
    expect(raw).toBe("DOWN");
    expect(health).toMatchObject({ ok: false, httpStatus: status, errorCode, bodyStatus });
  });

  it("reports a 302 without following it", async () => {
    const paths: (string | undefined)[] = [];
    const base = await serve((req, res) => {
      paths.push(req.url);
      if (req.url === "/health") res.writeHead(302, { location: "/elsewhere" }).end();
      else res.end(OK_BODY);
    });
    expect((await probe(`${base}/health`)).health.errorCode).toBe("HTTP_302");
    expect(paths).toEqual(["/health"]);
  });

  it("keeps a 2048-character excerpt without NUL characters", () => {
    const { bodyExcerpt } = classifyResponse(200, `\0${"x".repeat(5000)}`);
    expect(bodyExcerpt).toBe("x".repeat(2048));
  });

  it("stops reading an endless body at 1 MiB", async () => {
    let sent = 0;
    const chunk = Buffer.alloc(64 * 1024, "x");
    const base = await serve((_req, res) => {
      const write = () => {
        while (!res.destroyed) {
          sent += chunk.length;
          if (!res.write(chunk)) {
            res.once("drain", write);
            return;
          }
        }
      };
      write();
    });
    const { health } = await probe(base);
    expect(health).toMatchObject({ httpStatus: 200, errorCode: "INVALID_JSON" });
    expect(health.bodyExcerpt).toHaveLength(2048);
    expect(sent).toBeLessThan(64 * 1024 * 1024);
  });
});

describe("network errors", () => {
  it("answers TIMEOUT when headers are late or the body stalls", async () => {
    const silent = await serve((_req, res) => {
      setTimeout(() => res.end(OK_BODY), 2000).unref();
    });
    const stalled = await serve((_req, res) => {
      res.writeHead(200);
      res.write('{"status":');
    });
    const results = await Promise.all(
      [silent, stalled].map((url) => probe(url, { timeoutMs: 500 })),
    );
    for (const { raw, health } of results) {
      expect(raw).toBe("DOWN");
      expect(health).toMatchObject({ ok: false, httpStatus: null, errorCode: "TIMEOUT" });
      expect(health.latencyMs).toBeGreaterThanOrEqual(450);
      expect(health.latencyMs).toBeLessThan(1900);
    }
  });

  it("answers ECONNREFUSED when nothing listens", async () => {
    const server = createServer();
    const port = await listen(server);
    await stop(server);
    expect((await probe(`http://127.0.0.1:${port}`)).errorCode).toBe("ECONNREFUSED");
  });

  it("maps error shapes to codes", () => {
    const withCode = (code: string) => Object.assign(new Error("x"), { code });
    expect(errorCodeFrom(withCode("ENOTFOUND"))).toBe("ENOTFOUND");
    expect(errorCodeFrom(new Error("x", { cause: withCode("ECONNRESET") }))).toBe("ECONNRESET");
    for (const code of ["HEADERS_TIMEOUT", "BODY_TIMEOUT", "CONNECT_TIMEOUT", "ABORTED"]) {
      expect(errorCodeFrom(withCode(`UND_ERR_${code}`))).toBe("TIMEOUT");
    }
    expect(errorCodeFrom(new DOMException("x", "TimeoutError"))).toBe("TIMEOUT");
    expect(errorCodeFrom(new DOMException("x", "AbortError"))).toBe("TIMEOUT");
    expect(errorCodeFrom(new Error("x"))).toBe("NETWORK_ERROR");
    expect(errorCodeFrom("x")).toBe("NETWORK_ERROR");
  });
});

describe("auth header", () => {
  it("is sent on health and ready, and an echo of it is redacted", async () => {
    const value = "Bearer probe-secret";
    const seen: Record<string, unknown> = {};
    const base = await serve((req, res) => {
      seen[req.url ?? ""] = req.headers["x-api-key"];
      res.end(JSON.stringify({ status: "ok", echo: req.headers }));
    });
    const result = await probe(`${base}/health`, {
      readyUrl: `${base}/ready`,
      authHeader: { name: "X-Api-Key", value },
    });
    expect(result.raw).toBe("UP");
    expect(seen).toEqual({ "/health": value, "/ready": value });
    expect(result.health.bodyExcerpt).toContain("[REDACTED]");
    expect(JSON.stringify(result)).not.toContain(value);
  });

  it("does not let a short header value change the verdict", async () => {
    const authHeader = { name: "X-Api-Key", value: "ok" };
    const { health } = await probe(await respond(200, OK_BODY), { authHeader });
    expect(health).toMatchObject({ ok: true, bodyStatus: "ok", errorCode: null });
  });
});

describe("self-signed TLS", () => {
  it("fails by default and passes only with allowSelfSigned", async () => {
    const url = await serveTls();
    expect((await probe(url, { allowSelfSigned: true })).health.ok).toBe(true);
    // Probed second on purpose: the permissive agent must not affect the strict one.
    const strict = await probe(url);
    expect(strict.health.ok).toBe(false);
    expect(strict.errorCode).toMatch(/SELF_SIGNED/);
  });

  it("sets rejectUnauthorized only when asked", () => {
    expect(dispatcherOptions(true).connect?.rejectUnauthorized).toBe(false);
    expect(dispatcherOptions(false).connect?.rejectUnauthorized).not.toBe(false);
  });
});

describe("rawStatus", () => {
  it("combines health and ready", () => {
    const ok = { ok: true };
    const bad = { ok: false };
    expect(rawStatus(bad, null)).toBe("DOWN");
    expect(rawStatus(bad, ok)).toBe("DOWN");
    expect(rawStatus(ok, bad)).toBe("DEGRADED");
    expect(rawStatus(ok, ok)).toBe("UP");
    expect(rawStatus(ok, null)).toBe("UP");
  });

  it("is DEGRADED with the ready error code when only ready fails", async () => {
    const readyUrl = await respond(503, '{"status":"error"}');
    const result = await probe(await respond(200, OK_BODY), { readyUrl });
    expect(result).toMatchObject({ raw: "DEGRADED", errorCode: "HTTP_503", version: "1.0.0" });
  });
});
