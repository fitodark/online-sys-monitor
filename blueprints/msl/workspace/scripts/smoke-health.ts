import { type ChildProcess, spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer } from "node:net";

// `pnpm smoke`            — starts dist/server/index.js on a free port and checks it.
// `pnpm smoke --url URL`  — checks an already running server (the Docker container in step 18).
// Checks: /health (200, status "ok", version = package.json, commit null|string),
//         / and /login (200 text/html with <div id="root">), /api/does-not-exist (404 NOT_FOUND).
const pkg = JSON.parse(readFileSync("package.json", "utf8")) as { version: string };

function argValue(flag: string): string | undefined {
  const index = process.argv.indexOf(flag);
  return index === -1 ? undefined : process.argv[index + 1];
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address !== null ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForHealth(baseUrl: string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/health`);
      if (res.status === 200) return;
    } catch {
      // not listening yet
    }
    await sleep(250);
  }
  throw new Error(`smoke: ${baseUrl}/health did not answer 200 within ${timeoutMs} ms`);
}

async function runChecks(baseUrl: string): Promise<string[]> {
  const failures: string[] = [];

  const health = await fetch(`${baseUrl}/health`);
  const body = (await health.json()) as { status?: unknown; version?: unknown; commit?: unknown };
  if (health.status !== 200) failures.push(`/health status ${health.status}, expected 200`);
  if (body.status !== "ok") failures.push(`/health status field ${String(body.status)}`);
  if (body.version !== pkg.version) failures.push(`/health version ${String(body.version)}`);
  if (!(body.commit === null || typeof body.commit === "string")) {
    failures.push("/health commit is neither null nor a string");
  }

  for (const path of ["/", "/login"]) {
    const res = await fetch(`${baseUrl}${path}`);
    const text = await res.text();
    const type = res.headers.get("content-type") ?? "";
    if (res.status !== 200 || !type.includes("text/html") || !text.includes('<div id="root">')) {
      failures.push(`${path}: expected 200 text/html with <div id="root">, got ${res.status}`);
    }
  }

  const missing = await fetch(`${baseUrl}/api/does-not-exist`);
  const missingBody = (await missing.json().catch(() => null)) as {
    error?: { code?: unknown };
  } | null;
  if (missing.status !== 404 || missingBody?.error?.code !== "NOT_FOUND") {
    failures.push(`/api/does-not-exist: expected 404 NOT_FOUND, got ${missing.status}`);
  }

  return failures;
}

async function main(): Promise<number> {
  const external = argValue("--url");
  let child: ChildProcess | undefined;
  let baseUrl = external;
  if (baseUrl === undefined) {
    const port = await freePort();
    baseUrl = `http://127.0.0.1:${port}`;
    child = spawn(process.execPath, ["dist/server/index.js"], {
      env: { ...process.env, HOST: "127.0.0.1", PORT: String(port) },
      stdio: ["ignore", "inherit", "inherit"],
    });
  }
  try {
    await waitForHealth(baseUrl, external === undefined ? 20_000 : 60_000);
    const failures = await runChecks(baseUrl);
    for (const failure of failures) console.error(`smoke: FAIL ${failure}`);
    if (failures.length === 0) console.log(`smoke: ok (${baseUrl})`);
    return failures.length === 0 ? 0 : 1;
  } finally {
    child?.kill();
  }
}

process.exitCode = await main();
