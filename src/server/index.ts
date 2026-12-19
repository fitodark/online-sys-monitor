import { serve } from "@hono/node-server";
import { createApp } from "./app.ts";
import { loadConfig } from "./env.ts";

const config = loadConfig();
const app = createApp({ config });

const server = serve({ fetch: app.fetch, port: config.PORT, hostname: config.HOST }, (info) => {
  console.log(JSON.stringify({ level: "info", msg: "msl listening", port: info.port }));
});

function shutdown(signal: string): void {
  console.log(JSON.stringify({ level: "info", msg: "msl shutting down", signal }));
  server.close((error) => {
    process.exitCode = error ? 1 : 0;
  });
  // Do not hang forever on lingering keep-alive connections.
  setTimeout(() => process.exit(process.exitCode ?? 0), 10_000).unref();
}

process.once("SIGTERM", () => shutdown("SIGTERM"));
process.once("SIGINT", () => shutdown("SIGINT"));
