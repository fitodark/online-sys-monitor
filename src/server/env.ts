import { existsSync, readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { z } from "zod";

// Single source of environment configuration. Importing this module has no side effects:
// only index.ts, migrate.ts and cli/*.ts call loadConfig().

export type RawEnv = Record<string, string | undefined>;

/** Merges `.env` (skipped when NODE_ENV=test) with process.env; process.env wins, empty = absent. */
export function rawEnv(envFile = ".env"): RawEnv {
  const fromFile: RawEnv =
    process.env.NODE_ENV !== "test" && existsSync(envFile)
      ? parseEnv(readFileSync(envFile, "utf8"))
      : {};
  const merged: RawEnv = { ...fromFile, ...process.env };
  const result: RawEnv = {};
  for (const [key, value] of Object.entries(merged)) {
    if (value !== undefined && value !== "") result[key] = value;
  }
  return result;
}

const configSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  HOST: z.string().min(1).default("0.0.0.0"),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  GIT_COMMIT: z
    .string()
    .min(1)
    .optional()
    .transform((value) => value ?? null),
  DATABASE_URL: z.string().regex(/^postgres(ql)?:\/\//, "must be a postgres:// URL"),
  DATABASE_URL_TEST: z
    .string()
    .regex(/^postgres(ql)?:\/\//, "must be a postgres:// URL")
    .optional(),
});

export type AppConfig = z.infer<typeof configSchema>;

export function loadConfig(source: RawEnv = rawEnv()): AppConfig {
  const parsed = configSchema.safeParse(source);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
      .join("; ");
    throw new Error(`Invalid environment configuration: ${issues}`);
  }
  return parsed.data;
}
