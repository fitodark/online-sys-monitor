import type { Context } from "hono";
import { deleteCookie, setCookie } from "hono/cookie";
import { jwtVerify, SignJWT } from "jose";
import type { AppConfig } from "../env.ts";

export const SESSION_COOKIE = "msl_session";

export type Role = "admin" | "viewer";

export function isRole(value: unknown): value is Role {
  return value === "admin" || value === "viewer";
}

export type SessionClaims = {
  sub: string;
  role: Role;
  tv: number;
};

type SessionConfig = Pick<AppConfig, "JWT_SECRET" | "SESSION_TTL_HOURS" | "COOKIE_SECURE">;

function secretKey(config: Pick<AppConfig, "JWT_SECRET">): Uint8Array {
  return new TextEncoder().encode(config.JWT_SECRET);
}

/** HS256 token with sub, role, tv and exp = now + SESSION_TTL_HOURS. */
export async function createSessionToken(
  user: { id: string; role: string; tokenVersion: number },
  config: SessionConfig,
  now: Date = new Date(),
): Promise<string> {
  // The DB column is text with a CHECK constraint; never sign a role outside admin|viewer.
  if (!isRole(user.role)) throw new Error(`refusing to sign unknown role "${user.role}"`);
  const issuedAt = Math.floor(now.getTime() / 1000);
  return new SignJWT({ role: user.role, tv: user.tokenVersion })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(user.id)
    .setIssuedAt(issuedAt)
    .setExpirationTime(issuedAt + config.SESSION_TTL_HOURS * 3600)
    .sign(secretKey(config));
}

/** Returns the claims, or null for a bad signature, an expired token or unexpected claims. */
export async function verifySessionToken(
  token: string,
  config: Pick<AppConfig, "JWT_SECRET">,
  now: Date = new Date(),
): Promise<SessionClaims | null> {
  try {
    const { payload } = await jwtVerify(token, secretKey(config), {
      algorithms: ["HS256"],
      currentDate: now,
    });
    const { sub, role, tv } = payload;
    if (typeof sub !== "string" || sub === "") return null;
    if (!isRole(role)) return null;
    if (typeof tv !== "number" || !Number.isInteger(tv)) return null;
    return { sub, role, tv };
  } catch {
    return null;
  }
}

export function setSessionCookie(c: Context, token: string, config: SessionConfig): void {
  setCookie(c, SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "Strict",
    path: "/",
    maxAge: config.SESSION_TTL_HOURS * 3600,
    secure: config.COOKIE_SECURE,
  });
}

export function clearSessionCookie(c: Context, config: Pick<AppConfig, "COOKIE_SECURE">): void {
  deleteCookie(c, SESSION_COOKIE, {
    httpOnly: true,
    sameSite: "Strict",
    path: "/",
    maxAge: 0,
    secure: config.COOKIE_SECURE,
  });
}
