import { parseArgs } from "node:util";
import { eq, sql } from "drizzle-orm";
import type { Db } from "../db/client.ts";
import { users } from "../db/schema.ts";
import { hashPassword } from "../security.ts";

export type Role = "admin" | "viewer";
export type User = typeof users.$inferSelect;

export const MIN_PASSWORD_LENGTH = 12;
const USERNAME_PATTERN = /^[a-z0-9._-]{3,64}$/;
const ROLES: readonly Role[] = ["admin", "viewer"];

/** CLI exit codes: 0 ok · 1 usage/validation · 2 already exists · 3 not found. */
export const EXIT = { OK: 0, USAGE: 1, EXISTS: 2, NOT_FOUND: 3 } as const;

export const USER_CREATE_USAGE = `Usage: MSL_NEW_USER_PASSWORD='...' pnpm user:create --username <name> --role <admin|viewer>

  --username  3-64 characters [a-z0-9._-] (stored in lower case)
  --role      admin | viewer
  Password is read from MSL_NEW_USER_PASSWORD (at least ${MIN_PASSWORD_LENGTH} characters).

Exit codes: 0 created · 1 usage or validation error · 2 username already exists`;

export const USER_DISABLE_USAGE = `Usage: pnpm user:disable --username <name>

  Deactivates the user and revokes all of their sessions.

Exit codes: 0 disabled · 1 usage error · 3 user not found`;

export type Output = { log: (line: string) => void; error: (line: string) => void };

export function normalizeUsername(username: string): string {
  return username.trim().toLowerCase();
}

export async function findUserByUsername(db: Db, username: string): Promise<User | undefined> {
  const rows = await db
    .select()
    .from(users)
    .where(eq(users.username, normalizeUsername(username)))
    .limit(1);
  return rows[0];
}

export async function findUserById(db: Db, id: string): Promise<User | undefined> {
  const rows = await db.select().from(users).where(eq(users.id, id)).limit(1);
  return rows[0];
}

export async function createUser(
  db: Db,
  input: { username: string; role: Role; password: string },
): Promise<User> {
  const passwordHash = await hashPassword(input.password);
  const rows = await db
    .insert(users)
    .values({ username: normalizeUsername(input.username), role: input.role, passwordHash })
    .returning();
  const user = rows[0];
  if (user === undefined) throw new Error("insert returned no row");
  return user;
}

/** Sets is_active=false and bumps token_version, which revokes every session. */
export async function disableUser(db: Db, username: string): Promise<User | undefined> {
  const rows = await db
    .update(users)
    .set({
      isActive: false,
      tokenVersion: sql`${users.tokenVersion} + 1`,
      updatedAt: sql`now()`,
    })
    .where(eq(users.username, normalizeUsername(username)))
    .returning();
  return rows[0];
}

function parseFlags(
  argv: string[],
  names: string[],
): Record<string, string | undefined> | undefined {
  const options = Object.fromEntries(names.map((name) => [name, { type: "string" as const }]));
  try {
    const { values } = parseArgs({ args: argv, options, strict: true, allowPositionals: false });
    return values as Record<string, string | undefined>;
  } catch {
    return undefined;
  }
}

function isUniqueViolation(error: unknown): boolean {
  let current: unknown = error;
  while (typeof current === "object" && current !== null) {
    if ("code" in current && current.code === "23505") return true;
    current = "cause" in current ? current.cause : undefined;
  }
  return false;
}

export async function runUserCreate(
  argv: string[],
  deps: { db: Db; password: string | undefined; out: Output },
): Promise<number> {
  const { db, password, out } = deps;
  const flags = parseFlags(argv, ["username", "role"]);
  const username = flags?.username === undefined ? "" : normalizeUsername(flags.username);
  const role = flags?.role;
  if (flags === undefined || !USERNAME_PATTERN.test(username)) {
    out.error(USER_CREATE_USAGE);
    return EXIT.USAGE;
  }
  if (role === undefined || !ROLES.includes(role as Role)) {
    out.error("user:create: --role must be admin or viewer");
    return EXIT.USAGE;
  }
  if (password === undefined || password.length < MIN_PASSWORD_LENGTH) {
    out.error(
      `user:create: MSL_NEW_USER_PASSWORD must be set to at least ${MIN_PASSWORD_LENGTH} characters`,
    );
    return EXIT.USAGE;
  }
  if ((await findUserByUsername(db, username)) !== undefined) {
    out.error(`user:create: user "${username}" already exists`);
    return EXIT.EXISTS;
  }
  try {
    const user = await createUser(db, { username, role: role as Role, password });
    out.log(`user:create: created "${user.username}" (${user.role})`);
    return EXIT.OK;
  } catch (error) {
    if (isUniqueViolation(error)) {
      out.error(`user:create: user "${username}" already exists`);
      return EXIT.EXISTS;
    }
    throw error;
  }
}

export async function runUserDisable(
  argv: string[],
  deps: { db: Db; out: Output },
): Promise<number> {
  const { db, out } = deps;
  const flags = parseFlags(argv, ["username"]);
  if (flags?.username === undefined || flags.username.trim() === "") {
    out.error(USER_DISABLE_USAGE);
    return EXIT.USAGE;
  }
  const user = await disableUser(db, flags.username);
  if (user === undefined) {
    out.error(`user:disable: user "${normalizeUsername(flags.username)}" not found`);
    return EXIT.NOT_FOUND;
  }
  out.log(`user:disable: disabled "${user.username}"; all sessions revoked`);
  return EXIT.OK;
}
