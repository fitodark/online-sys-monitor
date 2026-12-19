import { createServer, type ServerResponse } from "node:http";

// A monitored system for the e2e suite. Modes switch with POST /__control/<mode>:
//   up         -> /health 200 ok, /ready 200 ok
//   ready-down -> /health 200 ok, /ready 503 error   (MSL shows DEGRADED)
//   down       -> /health 503 error, /ready 503 error (MSL shows DOWN)
type Mode = "up" | "down" | "ready-down";

const port = 3201;
let mode: Mode = "up";

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

const server = createServer((req, res) => {
  const url = req.url ?? "/";
  if (req.method === "POST" && url.startsWith("/__control/")) {
    const next = url.slice("/__control/".length);
    if (next === "up" || next === "down" || next === "ready-down") {
      mode = next;
      send(res, 200, { mode });
      return;
    }
    send(res, 400, { error: "unknown mode" });
    return;
  }
  if (url === "/health") {
    const ok = mode !== "down";
    send(res, ok ? 200 : 503, { status: ok ? "ok" : "error", version: "9.9.9", commit: "e2e0001" });
    return;
  }
  if (url === "/ready") {
    const ok = mode === "up";
    send(res, ok ? 200 : 503, { status: ok ? "ok" : "error", version: "9.9.9", commit: "e2e0001" });
    return;
  }
  send(res, 404, { error: "not found" });
});

server.listen(port, "127.0.0.1", () => {
  console.log(`fake-target listening on http://127.0.0.1:${port}`);
});
