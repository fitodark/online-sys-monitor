import { getConnInfo } from "@hono/node-server/conninfo";
import type { Context } from "hono";
import { getCookie } from "hono/cookie";
import { createMiddleware } from "hono/factory";
import type { Db } from "../db/client.ts";
import type { AppConfig } from "../env.ts";
import { findUserById } from "../users/users.ts";
import { type Role, SESSION_COOKIE, verifySessionToken } from "./session.ts";

export type Action =
  | "system.read"
  | "system.create"
  | "system.update"
  | "system.delete"
  | "system.pause"
  | "system.check";

export type SessionUser = { id: string; username: string; role: Role };

export type AuthEnv = { Variables: { user: SessionUser } };

export type ErrorCode =
  | "VALIDATION_FAILED"
  | "UNAUTHENTICATED"
  | "INVALID_CREDENTIALS"
  | "FORBIDDEN"
  | "CSRF_REJECTED"
  | "NOT_FOUND"
  | "CONFLICT"
  | "UNSUPPORTED_MEDIA_TYPE"
  | "RATE_LIMITED"
  | "INTERNAL";

export function errorBody(code: ErrorCode, message: string) {
  return { error: { code, message } };
}

/** The single authorization decision point: viewer may only read; admin may do everything. */
export function authorize(actor: { role: Role }, action: Action): boolean {
  if (actor.role === "admin") return true;
  return action === "system.read";
}

export type SessionDeps = {
  config: Pick<AppConfig, "JWT_SECRET">;
  db: Db;
  now?: () => Date;
};

/** Verifies the cookie, reloads the user on every request and checks is_active and tv. */
export function requireSession(deps: SessionDeps) {
  return createMiddleware<AuthEnv>(async (c, next) => {
    const unauthenticated = () =>
      c.json(errorBody("UNAUTHENTICATED", "Authentication required"), 401);
    const token = getCookie(c, SESSION_COOKIE);
    if (token === undefined || token === "") return unauthenticated();
    const claims = await verifySessionToken(token, deps.config, deps.now?.() ?? new Date());
    if (claims === null) return unauthenticated();
    const user = await findUserById(deps.db, claims.sub).catch(() => undefined);
    if (user === undefined || !user.isActive || user.tokenVersion !== claims.tv) {
      return unauthenticated();
    }
    if (user.role !== "admin" && user.role !== "viewer") return unauthenticated();
    c.set("user", { id: user.id, username: user.username, role: user.role });
    await next();
  });
}

/** Must run after requireSession. */
export function requireAction(action: Action) {
  return createMiddleware<AuthEnv>(async (c, next) => {
    const user = c.get("user");
    if (!authorize(user, action)) {
      return c.json(errorBody("FORBIDDEN", "You do not have permission for this action"), 403);
    }
    await next();
  });
}

const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/** Mutations need Content-Type: application/json and, when Origin is present, a same-host Origin. */
export function csrfGuard() {
  return createMiddleware(async (c, next) => {
    if (!MUTATING_METHODS.has(c.req.method)) {
      await next();
      return;
    }
    const contentType = (c.req.header("content-type") ?? "").split(";")[0]?.trim().toLowerCase();
    if (contentType !== "application/json") {
      return c.json(
        errorBody("UNSUPPORTED_MEDIA_TYPE", "Content-Type must be application/json"),
        415,
      );
    }
    const origin = c.req.header("origin");
    if (origin !== undefined) {
      const requestHost = c.req.header("host") ?? new URL(c.req.url).host;
      let originHost: string | null = null;
      try {
        originHost = new URL(origin).host;
      } catch {
        originHost = null;
      }
      if (originHost === null || originHost.toLowerCase() !== requestHost.toLowerCase()) {
        return c.json(errorBody("CSRF_REJECTED", "Cross-origin request rejected"), 403);
      }
    }
    await next();
  });
}

/** Client IP: first X-Forwarded-For hop only when TRUST_PROXY=true, else the socket address. */
export function clientIp(c: Context, config: Pick<AppConfig, "TRUST_PROXY">): string | null {
  if (config.TRUST_PROXY) {
    const forwarded = c.req.header("x-forwarded-for")?.split(",")[0]?.trim();
    if (forwarded) return forwarded;
    const realIp = c.req.header("x-real-ip")?.trim();
    if (realIp) return realIp;
  }
  try {
    return getConnInfo(c).remote.address ?? null;
  } catch {
    // app.request() in tests has no socket.
    return null;
  }
}
