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

/** "true" | "false" → boolean, default false. */
const booleanFlag = z
  .enum(["true", "false"])
  .default("false")
  .transform((value) => value === "true");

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
  JWT_SECRET: z.string().min(32, "must be at least 32 characters"),
  SESSION_TTL_HOURS: z.coerce.number().int().min(1).max(24).default(8),
  COOKIE_SECURE: booleanFlag,
  TRUST_PROXY: booleanFlag,
  MSL_ENCRYPTION_KEY: z
    .base64()
    .refine((value) => Buffer.from(value, "base64").length === 32, "must be 32 bytes in base64"),
  PROBE_TICK_MS: z.coerce.number().int().min(200).max(10_000).default(1000),
  PROBE_CONCURRENCY: z.coerce.number().int().min(1).max(100).default(10),
  FAILURE_THRESHOLD: z.coerce.number().int().min(1).max(10).default(3),
  CHECK_RETENTION_DAYS: z.coerce.number().int().min(1).max(365).default(7),
  INCIDENT_RETENTION_DAYS: z.coerce.number().int().min(1).max(3650).default(90),
  LOG_LEVEL: z.enum(["debug", "info", "warn", "error"]).default("info"),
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
