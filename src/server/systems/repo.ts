import { and, asc, eq, isNull } from "drizzle-orm";
import type { DbOrTx } from "../audit.ts";
import { incidents, systems } from "../db/schema.ts";
import { decryptSecret, encryptSecret } from "../security.ts";

export type SystemRow = typeof systems.$inferSelect;
export type Environment = "PROD" | "QA" | "DEV";
export type SystemStatus = "UNKNOWN" | "UP" | "DEGRADED" | "DOWN" | "PAUSED";

/** Public shape of a system. Never carries the auth header value nor its ciphertext. */
export type SystemSummary = {
  id: string;
  name: string;
  environment: Environment;
  healthUrl: string;
  readyUrl: string | null;
  intervalSeconds: number;
  timeoutMs: number;
  allowSelfSigned: boolean;
  authHeaderName: string | null;
  hasAuthHeader: boolean;
  isPaused: boolean;
  status: SystemStatus;
  consecutiveFailures: number;
  lastCheckedAt: string | null;
  lastVersion: string | null;
  lastCommit: string | null;
  lastErrorCode: string | null;
  createdAt: string;
  updatedAt: string;
};

export type MslEvent =
  | { type: "system.updated"; system: SystemSummary }
  | { type: "system.deleted"; id: string }
  | { type: "summary.updated"; summary: unknown };

export type SystemInput = {
  name: string;
  environment: Environment;
  healthUrl: string;
  readyUrl?: string | null;
  intervalSeconds?: number;
  timeoutMs?: number;
  allowSelfSigned?: boolean;
  authHeaderName?: string;
  authHeaderValue?: string;
};

/** authHeaderValue: absent = keep, null = remove name and value, string = replace. */
export type SystemPatch = Partial<Omit<SystemInput, "authHeaderValue">> & {
  authHeaderValue?: string | null;
};

export type SystemChange = { before: SystemRow; after: SystemRow };

const DEFAULT_AUTH_HEADER_NAME = "Authorization";

// Fields are listed one by one on purpose: a new column is never exposed by accident.
export function toSystemSummary(row: SystemRow): SystemSummary {
  return {
    id: row.id,
    name: row.name,
    environment: row.environment as Environment,
    healthUrl: row.healthUrl,
    readyUrl: row.readyUrl,
    intervalSeconds: row.intervalSeconds,
    timeoutMs: row.timeoutMs,
    allowSelfSigned: row.allowSelfSigned,
    authHeaderName: row.authHeaderName,
    hasAuthHeader: row.authHeaderValueEnc !== null,
    isPaused: row.isPaused,
    status: row.currentStatus as SystemStatus,
    consecutiveFailures: row.consecutiveFailures,
    lastCheckedAt: row.lastCheckedAt?.toISOString() ?? null,
    lastVersion: row.lastVersion,
    lastCommit: row.lastCommit,
    lastErrorCode: row.lastErrorCode,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** Decrypted header for the probe engine only: never return, log or audit the result. */
export function getAuthHeader(
  row: Pick<SystemRow, "authHeaderName" | "authHeaderValueEnc">,
  key: string,
): { name: string; value: string } | null {
  if (row.authHeaderValueEnc === null) return null;
  return {
    name: row.authHeaderName ?? DEFAULT_AUTH_HEADER_NAME,
    value: decryptSecret(row.authHeaderValueEnc, key),
  };
}

const active = (id: string) => and(eq(systems.id, id), isNull(systems.deletedAt));

export async function listSystems(db: DbOrTx): Promise<SystemRow[]> {
  return db.select().from(systems).where(isNull(systems.deletedAt)).orderBy(asc(systems.name));
}

export async function getSystem(db: DbOrTx, id: string): Promise<SystemRow | undefined> {
  const [row] = await db.select().from(systems).where(active(id));
  return row;
}

export async function createSystem(
  db: DbOrTx,
  input: SystemInput,
  key: string,
): Promise<SystemRow> {
  const { authHeaderName, authHeaderValue, ...fields } = input;
  // A header name without a value means nothing to the probe, so it is not stored.
  const header =
    authHeaderValue === undefined
      ? {}
      : {
          authHeaderName: authHeaderName ?? DEFAULT_AUTH_HEADER_NAME,
          authHeaderValueEnc: encryptSecret(authHeaderValue, key),
        };
  const [row] = await db
    .insert(systems)
    .values({ ...fields, ...header })
    .returning();
  if (row === undefined) throw new Error("insert into systems returned no row");
  return row;
}

function authHeaderChanges(before: SystemRow, patch: SystemPatch, key: string) {
  if (patch.authHeaderValue === null) return { authHeaderName: null, authHeaderValueEnc: null };
  const name = patch.authHeaderName ?? before.authHeaderName ?? DEFAULT_AUTH_HEADER_NAME;
  if (patch.authHeaderValue !== undefined) {
    return { authHeaderName: name, authHeaderValueEnc: encryptSecret(patch.authHeaderValue, key) };
  }
  return before.authHeaderValueEnc === null ? {} : { authHeaderName: name };
}

/**
 * Locks the row, applies the changes and returns both versions; undefined when the id is unknown or
 * deleted. Call it inside a transaction: the lock keeps `before` true until the commit.
 */
async function changeSystem(
  tx: DbOrTx,
  id: string,
  now: Date,
  changes: (before: SystemRow) => Partial<typeof systems.$inferInsert>,
): Promise<SystemChange | undefined> {
  const [before] = await tx.select().from(systems).where(active(id)).for("update");
  if (before === undefined) return undefined;
  const [after] = await tx
    .update(systems)
    .set({ ...changes(before), updatedAt: now })
    .where(eq(systems.id, id))
    .returning();
  return after === undefined ? undefined : { before, after };
}

async function closeOpenIncident(tx: DbOrTx, systemId: string, now: Date): Promise<void> {
  await tx
    .update(incidents)
    .set({ endedAt: now, updatedAt: now })
    .where(and(eq(incidents.systemId, systemId), isNull(incidents.endedAt)));
}

export async function updateSystem(
  tx: DbOrTx,
  id: string,
  patch: SystemPatch,
  key: string,
  now: Date,
): Promise<SystemChange | undefined> {
  const { authHeaderName: _name, authHeaderValue: _value, ...fields } = patch;
  return changeSystem(tx, id, now, (before) => ({
    ...fields,
    ...authHeaderChanges(before, patch, key),
  }));
}

export async function pauseSystem(tx: DbOrTx, id: string, now: Date) {
  const change = await changeSystem(tx, id, now, () => ({
    isPaused: true,
    currentStatus: "PAUSED",
  }));
  if (change !== undefined) await closeOpenIncident(tx, id, now);
  return change;
}

export async function resumeSystem(tx: DbOrTx, id: string, now: Date) {
  const change = await changeSystem(tx, id, now, () => ({
    isPaused: false,
    currentStatus: "UNKNOWN",
    consecutiveFailures: 0,
  }));
  if (change !== undefined) await closeOpenIncident(tx, id, now);
  return change;
}

export async function softDeleteSystem(tx: DbOrTx, id: string, now: Date) {
  const change = await changeSystem(tx, id, now, () => ({ deletedAt: now }));
  if (change !== undefined) await closeOpenIncident(tx, id, now);
  return change;
}

/** True when the error (or a cause wrapped by Drizzle) is the active-name unique index. */
export function isNameConflict(error: unknown): boolean {
  let current: unknown = error;
  while (typeof current === "object" && current !== null) {
    if ("constraint_name" in current && current.constraint_name === "systems_name_active_key") {
      return true;
    }
    current = "cause" in current ? current.cause : undefined;
  }
  return false;
}
