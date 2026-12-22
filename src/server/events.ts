import { Hono } from "hono";
import { getCookie } from "hono/cookie";
import { streamSSE } from "hono/streaming";
import { type AuthEnv, requireAction, requireSession } from "./auth/middleware.ts";
import { SESSION_COOKIE, verifySessionToken } from "./auth/session.ts";
import type { Db } from "./db/client.ts";
import type { AppConfig } from "./env.ts";
import type { MslEvent } from "./systems/repo.ts";
import { findUserById } from "./users/users.ts";

export type EventBus = {
  publish: (event: MslEvent) => void;
  /** Returns the unsubscribe function. */
  subscribe: (listener: (event: MslEvent) => void) => () => void;
  size: () => number;
};

/** In-process fan-out (single-instance rule): created once in index.ts, never at module level. */
export function createEventBus(): EventBus {
  const listeners = new Set<(event: MslEvent) => void>();
  return {
    publish(event) {
      for (const listener of listeners) {
        try {
          listener(event);
        } catch {
          // One broken listener must not stop the others nor the publisher.
        }
      }
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    size: () => listeners.size,
  };
}

export type EventsRouteDeps = {
  config: Pick<AppConfig, "JWT_SECRET">;
  db: Db;
  bus: EventBus;
  now?: () => Date;
  heartbeatMs?: number;
};

const HEARTBEAT_MS = 25_000;
// A client this far behind is not reading: drop it instead of buffering without bound.
const MAX_PENDING_WRITES = 500;

function eventData(event: MslEvent): string {
  if (event.type === "system.updated") return JSON.stringify(event.system);
  if (event.type === "system.deleted") return JSON.stringify({ id: event.id });
  return JSON.stringify(event.summary);
}

export function createEventsRoutes(deps: EventsRouteDeps) {
  const { config, db, bus } = deps;
  const now = deps.now ?? (() => new Date());
  const heartbeatMs = deps.heartbeatMs ?? HEARTBEAT_MS;

  /** Same rules as requireSession: valid token, user still active, token version unchanged. */
  async function sessionStillValid(token: string | undefined): Promise<boolean> {
    if (token === undefined) return false;
    const claims = await verifySessionToken(token, config, now());
    if (claims === null) return false;
    const user = await findUserById(db, claims.sub).catch(() => undefined);
    if (user === undefined) return false;
    return user.isActive && user.tokenVersion === claims.tv;
  }

  const routes = new Hono<AuthEnv>();
  routes.use("*", requireSession({ config, db, now }));

  routes.get("/", requireAction("system.read"), (c) => {
    const token = getCookie(c, SESSION_COOKIE);
    return streamSSE(c, async (stream) => {
      let pending = 0;
      let chain = Promise.resolve();
      let ended = false;
      let resolveEnded: () => void = () => {};
      const endedPromise = new Promise<void>((resolve) => {
        resolveEnded = resolve;
      });

      // Every way out goes through here: the client left, the session expired or it fell behind.
      const end = () => {
        if (ended) return;
        ended = true;
        clearInterval(heartbeat);
        unsubscribe();
        resolveEnded();
      };

      const write = (send: () => Promise<void>) => {
        if (ended) return;
        if (pending >= MAX_PENDING_WRITES) {
          end();
          return;
        }
        pending += 1;
        chain = chain
          .then(() => (ended ? undefined : send()))
          .catch(end)
          .finally(() => {
            pending -= 1;
          });
      };

      const unsubscribe = bus.subscribe((event) =>
        write(() => stream.writeSSE({ event: event.type, data: eventData(event) })),
      );
      const heartbeat = setInterval(() => {
        write(async () => {
          if (await sessionStillValid(token)) await stream.write(": heartbeat\n\n");
          else end();
        });
      }, heartbeatMs);
      heartbeat.unref();
      stream.onAbort(end);

      // streamSSE closes the stream once this callback returns.
      await endedPromise;
    });
  });

  return routes;
}
