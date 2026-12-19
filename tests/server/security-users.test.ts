import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createDb } from "../../src/server/db/client.ts";
import {
  decryptSecret,
  encryptSecret,
  hashPassword,
  verifyPassword,
} from "../../src/server/security.ts";
import {
  findUserByUsername,
  type Output,
  runUserCreate,
  runUserDisable,
} from "../../src/server/users/users.ts";
import { resetDb, TEST_DATABASE_URL } from "../helpers/db.ts";

const { sql, db } = createDb(TEST_DATABASE_URL);
const PASSWORD = "Correct-Horse-12";

function captureOutput(): Output & { lines: string[] } {
  const lines: string[] = [];
  return { lines, log: (line) => lines.push(line), error: (line) => lines.push(line) };
}

async function userCount(): Promise<number> {
  const rows = await sql<{ n: number }[]>`select count(*)::int as n from msl.users`;
  return rows[0]?.n ?? -1;
}

afterAll(async () => {
  await sql.end();
});

describe("hashPassword / verifyPassword", () => {
  it("produces scrypt$N$r$p$salt$hash and verifies only the right password", async () => {
    const stored = await hashPassword(PASSWORD);
    expect(stored).toMatch(/^scrypt\$16384\$8\$1\$[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+$/);
    expect(await verifyPassword(PASSWORD, stored)).toBe(true);
    expect(await verifyPassword("Wrong-Password-1", stored)).toBe(false);
  });

  it("uses a fresh salt each time and rejects malformed stored values", async () => {
    expect(await hashPassword(PASSWORD)).not.toBe(await hashPassword(PASSWORD));
    expect(await verifyPassword(PASSWORD, "not-a-hash")).toBe(false);
    expect(await verifyPassword(PASSWORD, "scrypt$x$8$1$AAAA$AAAA")).toBe(false);
  });
});

describe("encryptSecret / decryptSecret", () => {
  const key = randomBytes(32).toString("base64");

  it("round-trips through v1:<iv>:<tag>:<ct>", () => {
    const encrypted = encryptSecret("Bearer s3cr3t-token", key);
    expect(encrypted).toMatch(/^v1:[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+$/);
    expect(encrypted).not.toContain("s3cr3t");
    expect(decryptSecret(encrypted, key)).toBe("Bearer s3cr3t-token");
  });

  it("throws on an altered ciphertext, a wrong key or a bad format", () => {
    const encrypted = encryptSecret("Bearer s3cr3t-token", key);
    const [version, iv, tag, ct] = encrypted.split(":");
    const ctBytes = Buffer.from(ct ?? "", "base64");
    ctBytes[0] = (ctBytes[0] ?? 0) ^ 0xff;
    const altered = [version, iv, tag, ctBytes.toString("base64")].join(":");
    expect(() => decryptSecret(altered, key)).toThrow();
    expect(() => decryptSecret(encrypted, randomBytes(32).toString("base64"))).toThrow();
    expect(() => decryptSecret("v2:a:b:c", key)).toThrow();
    expect(() => encryptSecret("x", randomBytes(16).toString("base64"))).toThrow();
  });
});

describe("runUserCreate / runUserDisable", () => {
  beforeEach(async () => {
    await resetDb(sql);
  });

  it("creates a lower-cased admin with token_version 0", async () => {
    const out = captureOutput();
    const code = await runUserCreate(["--username", "Ana.Ops", "--role", "admin"], {
      db,
      password: PASSWORD,
      out,
    });
    expect(code).toBe(0);
    expect(await userCount()).toBe(1);
    const user = await findUserByUsername(db, "ana.ops");
    expect(user?.username).toBe("ana.ops");
    expect(user?.role).toBe("admin");
    expect(user?.tokenVersion).toBe(0);
    expect(user?.isActive).toBe(true);
    expect(await verifyPassword(PASSWORD, user?.passwordHash ?? "")).toBe(true);
    expect(out.lines.join("\n")).not.toContain(PASSWORD);
  });

  it("returns 2 for an existing username and inserts nothing", async () => {
    const args = ["--username", "ana.ops", "--role", "viewer"];
    expect(await runUserCreate(args, { db, password: PASSWORD, out: captureOutput() })).toBe(0);
    const again = ["--username", "ANA.OPS", "--role", "admin"];
    expect(await runUserCreate(again, { db, password: PASSWORD, out: captureOutput() })).toBe(2);
    expect(await userCount()).toBe(1);
  });

  it("returns 1 when the password is missing or shorter than 12 characters", async () => {
    const args = ["--username", "bob", "--role", "viewer"];
    expect(await runUserCreate(args, { db, password: undefined, out: captureOutput() })).toBe(1);
    expect(await runUserCreate(args, { db, password: "short-pw-11", out: captureOutput() })).toBe(
      1,
    );
    expect(await userCount()).toBe(0);
  });

  it("returns 1 for an invalid role, username or unknown flag", async () => {
    const out = captureOutput();
    const deps = { db, password: PASSWORD, out };
    expect(await runUserCreate(["--username", "bob", "--role", "root"], deps)).toBe(1);
    expect(await runUserCreate(["--username", "b", "--role", "viewer"], deps)).toBe(1);
    expect(await runUserCreate(["--username", "bob"], deps)).toBe(1);
    expect(await runUserCreate(["--username", "bob", "--role", "viewer", "--x", "1"], deps)).toBe(
      1,
    );
    expect(await userCount()).toBe(0);
  });

  it("disables an active user, bumps token_version, and returns 3 for an unknown one", async () => {
    await runUserCreate(["--username", "ana.ops", "--role", "admin"], {
      db,
      password: PASSWORD,
      out: captureOutput(),
    });
    expect(await runUserDisable(["--username", "Ana.Ops"], { db, out: captureOutput() })).toBe(0);
    const user = await findUserByUsername(db, "ana.ops");
    expect(user?.isActive).toBe(false);
    expect(user?.tokenVersion).toBe(1);

    expect(await runUserDisable(["--username", "nobody"], { db, out: captureOutput() })).toBe(3);
    expect(await runUserDisable([], { db, out: captureOutput() })).toBe(1);
  });
});

describe("CLI --help", () => {
  // An unreachable DATABASE_URL proves --help never connects (or even loads the config).
  const env = { ...process.env, DATABASE_URL: "not-a-url", NODE_ENV: "test" };

  for (const [script, marker] of [
    ["src/server/cli/user-create.ts", "pnpm user:create"],
    ["src/server/cli/user-disable.ts", "pnpm user:disable"],
  ] as const) {
    it(`${script} --help prints usage and exits 0 without the database`, () => {
      const output = execFileSync(process.execPath, ["--import", "tsx", script, "--help"], {
        env,
        encoding: "utf8",
      });
      expect(output).toContain(marker);
    });
  }
});
