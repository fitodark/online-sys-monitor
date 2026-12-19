import type { Db } from "./db/client.ts";
import { auditEvents } from "./db/schema.ts";

/** A Db or the transaction handle a db.transaction callback receives. */
export type DbOrTx = Db | Parameters<Parameters<Db["transaction"]>[0]>[0];

export type AuditAction =
  | "auth.login"
  | "auth.login_failed"
  | "auth.logout"
  | "system.create"
  | "system.update"
  | "system.delete"
  | "system.pause"
  | "system.resume"
  | "system.check_now";

export type AuditEntry = {
  actorId: string | null;
  actorIp: string | null;
  action: AuditAction;
  targetType?: string | null;
  targetId?: string | null;
  metadata?: Record<string, unknown>;
};

// Any key that looks like a secret is dropped, at every depth, before the row is written.
const SECRET_KEY = /password|authorization|authheadervalue|token|secret|cookie/i;

export function redactMetadata(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redactMetadata);
  if (typeof value === "object" && value !== null && !(value instanceof Date)) {
    const result: Record<string, unknown> = {};
    for (const [key, inner] of Object.entries(value)) {
      if (SECRET_KEY.test(key)) continue;
      result[key] = redactMetadata(inner);
    }
    return result;
  }
  return value;
}

/** Pass the transaction handle so the audit row commits or rolls back with the mutation. */
export async function writeAudit(dbOrTx: DbOrTx, entry: AuditEntry): Promise<void> {
  const metadata = redactMetadata(entry.metadata ?? {}) as Record<string, unknown>;
  await dbOrTx.insert(auditEvents).values({
    actorId: entry.actorId,
    actorIp: entry.actorIp,
    action: entry.action,
    targetType: entry.targetType ?? null,
    targetId: entry.targetId ?? null,
    metadata,
  });
}
