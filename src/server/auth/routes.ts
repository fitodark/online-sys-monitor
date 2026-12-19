import { zValidator } from "@hono/zod-validator";
import { eq, sql } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { writeAudit } from "../audit.ts";
import type { Db } from "../db/client.ts";
import { users } from "../db/schema.ts";
import type { AppConfig } from "../env.ts";
import { hashPassword, verifyPassword } from "../security.ts";
import { findUserByUsername } from "../users/users.ts";
import { type AuthEnv, clientIp, errorBody, requireSession } from "./middleware.ts";
import { clearSessionCookie, createSessionToken, isRole, setSessionCookie } from "./session.ts";

export type AuthRouteDeps = {
  config: AppConfig;
  db: Db;
  now?: () => Date;
};

const RATE_LIMIT_MAX = 10;
const RATE_LIMIT_WINDOW_MS = 60_000;

const loginSchema = z.object({
  username: z.string().min(1).max(64),
  password: z.string().min(1).max(256),
});

const INVALID_CREDENTIALS_MESSAGE = "Invalid username or password";

/** Fixed-window-per-attempt limiter, in memory (single-instance rule). Every attempt counts. */
function createLoginLimiter(now: () => Date) {
  const attempts = new Map<string, number[]>();
  return {
    /** Records the attempt and returns false once the IP exceeds the limit in the window. */
    hit(ip: string): boolean {
      const at = now().getTime();
      const recent = (attempts.get(ip) ?? []).filter((t) => at - t < RATE_LIMIT_WINDOW_MS);
      recent.push(at);
      attempts.set(ip, recent);
      // Drop idle entries so the map does not grow without bound.
      if (attempts.size > 10_000) {
        for (const [key, times] of attempts) {
          if (times.every((t) => at - t >= RATE_LIMIT_WINDOW_MS)) attempts.delete(key);
        }
      }
      return recent.length <= RATE_LIMIT_MAX;
    },
  };
}

export function createAuthRoutes(deps: AuthRouteDeps) {
  const { config, db } = deps;
  const now = deps.now ?? (() => new Date());
  const limiter = createLoginLimiter(now);
  // Verified against when the username does not exist, so both paths take the same time.
  const dummyHash = hashPassword("msl-dummy-password-for-timing");
  const ipOf = (c: Parameters<typeof clientIp>[0]) => clientIp(c, config) ?? "unknown";

  const routes = new Hono<AuthEnv>();

  routes.post(
    "/login",
    async (c, next) => {
      if (!limiter.hit(ipOf(c))) {
        return c.json(errorBody("RATE_LIMITED", "Too many attempts, wait a minute"), 429);
      }
      await next();
    },
    zValidator("json", loginSchema, (result, c) => {
      if (!result.success) {
        return c.json(errorBody("VALIDATION_FAILED", "Invalid login request"), 400);
      }
    }),
    async (c) => {
      const { username, password } = c.req.valid("json");
      const ip = ipOf(c);
      const user = await findUserByUsername(db, username);
      const passwordOk = await verifyPassword(password, user?.passwordHash ?? (await dummyHash));

      if (user === undefined || !user.isActive || !passwordOk || !isRole(user.role)) {
        await writeAudit(db, {
          actorId: user?.id ?? null,
          actorIp: ip,
          action: "auth.login_failed",
          targetType: user ? "user" : null,
          targetId: user?.id ?? null,
          metadata: { username: username.trim().toLowerCase() },
        });
        return c.json(errorBody("INVALID_CREDENTIALS", INVALID_CREDENTIALS_MESSAGE), 401);
      }

      const role = user.role;
      await db.transaction(async (tx) => {
        await tx
          .update(users)
          .set({ lastLoginAt: now(), updatedAt: sql`now()` })
          .where(eq(users.id, user.id));
        await writeAudit(tx, {
          actorId: user.id,
          actorIp: ip,
          action: "auth.login",
          targetType: "user",
          targetId: user.id,
        });
      });
      const token = await createSessionToken(user, config, now());
      setSessionCookie(c, token, config);
      return c.json({ user: { id: user.id, username: user.username, role } }, 200);
    },
  );

  const session = requireSession({ config, db, now });

  routes.post("/logout", session, async (c) => {
    const user = c.get("user");
    await writeAudit(db, {
      actorId: user.id,
      actorIp: ipOf(c),
      action: "auth.logout",
      targetType: "user",
      targetId: user.id,
    });
    clearSessionCookie(c, config);
    return c.body(null, 204);
  });

  routes.get("/me", session, (c) => c.json({ user: c.get("user") }));

  return routes;
}
