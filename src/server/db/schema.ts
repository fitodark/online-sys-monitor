// src/server/db/schema.ts — sin importaciones relativas (drizzle-kit lo carga solo)
import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgSchema,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

export const msl = pgSchema("msl");

const timestamps = {
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
};

export const users = msl.table(
  "users",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    username: text("username").notNull(),
    passwordHash: text("password_hash").notNull(),
    role: text("role").notNull(),
    tokenVersion: integer("token_version").notNull().default(0),
    isActive: boolean("is_active").notNull().default(true),
    lastLoginAt: timestamp("last_login_at", { withTimezone: true }),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("users_username_key").on(t.username),
    check("users_role_check", sql`role in ('admin', 'viewer')`),
    check("users_username_lower_check", sql`username = lower(username)`),
  ],
);

export const systems = msl.table(
  "systems",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    environment: text("environment").notNull(),
    healthUrl: text("health_url").notNull(),
    readyUrl: text("ready_url"),
    intervalSeconds: integer("interval_seconds").notNull().default(30),
    timeoutMs: integer("timeout_ms").notNull().default(5000),
    allowSelfSigned: boolean("allow_self_signed").notNull().default(false),
    authHeaderName: text("auth_header_name"),
    authHeaderValueEnc: text("auth_header_value_enc"),
    isPaused: boolean("is_paused").notNull().default(false),
    currentStatus: text("current_status").notNull().default("UNKNOWN"),
    consecutiveFailures: integer("consecutive_failures").notNull().default(0),
    lastCheckedAt: timestamp("last_checked_at", { withTimezone: true }),
    lastVersion: text("last_version"),
    lastCommit: text("last_commit"),
    lastErrorCode: text("last_error_code"),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("systems_name_active_key").on(t.name).where(sql`deleted_at is null`),
    index("systems_due_idx").on(t.isPaused, t.lastCheckedAt).where(sql`deleted_at is null`),
    check("systems_environment_check", sql`environment in ('PROD', 'QA', 'DEV')`),
    check("systems_interval_check", sql`interval_seconds between 10 and 3600`),
    check("systems_timeout_check", sql`timeout_ms between 500 and 30000`),
    check(
      "systems_status_check",
      sql`current_status in ('UNKNOWN', 'UP', 'DEGRADED', 'DOWN', 'PAUSED')`,
    ),
  ],
);

export const checks = msl.table(
  "checks",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    systemId: uuid("system_id")
      .notNull()
      .references(() => systems.id, { onDelete: "cascade" }),
    checkedAt: timestamp("checked_at", { withTimezone: true }).notNull(),
    rawStatus: text("raw_status").notNull(),
    healthHttpStatus: integer("health_http_status"),
    healthBodyStatus: text("health_body_status"),
    healthLatencyMs: integer("health_latency_ms").notNull(),
    healthErrorCode: text("health_error_code"),
    healthBodyExcerpt: text("health_body_excerpt"),
    readyHttpStatus: integer("ready_http_status"),
    readyBodyStatus: text("ready_body_status"),
    readyLatencyMs: integer("ready_latency_ms"),
    readyErrorCode: text("ready_error_code"),
    readyBodyExcerpt: text("ready_body_excerpt"),
    version: text("version"),
    commit: text("commit"),
  },
  (t) => [
    index("checks_system_checked_idx").on(t.systemId, t.checkedAt.desc()),
    index("checks_checked_idx").on(t.checkedAt),
    check("checks_raw_status_check", sql`raw_status in ('UP', 'DEGRADED', 'DOWN')`),
  ],
);

export const incidents = msl.table(
  "incidents",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    systemId: uuid("system_id")
      .notNull()
      .references(() => systems.id, { onDelete: "cascade" }),
    status: text("status").notNull(),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    firstErrorCode: text("first_error_code"),
    lastErrorCode: text("last_error_code"),
    ...timestamps,
  },
  (t) => [
    index("incidents_system_started_idx").on(t.systemId, t.startedAt.desc()),
    uniqueIndex("incidents_one_open_key").on(t.systemId).where(sql`ended_at is null`),
    check("incidents_status_check", sql`status in ('DOWN', 'DEGRADED')`),
  ],
);

export const auditEvents = msl.table(
  "audit_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    actorId: uuid("actor_id").references(() => users.id),
    actorIp: text("actor_ip"),
    action: text("action").notNull(),
    targetType: text("target_type"),
    targetId: text("target_id"),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull().defaultNow(),
    metadata: jsonb("metadata").notNull().default(sql`'{}'::jsonb`),
  },
  (t) => [
    index("audit_events_occurred_idx").on(t.occurredAt.desc()),
    index("audit_events_target_idx").on(t.targetType, t.targetId),
  ],
);
