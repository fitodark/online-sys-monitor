import { and, eq, isNull } from "drizzle-orm";
import type { DbOrTx } from "../audit.ts";
import type { Db } from "../db/client.ts";
import { checks, incidents, systems } from "../db/schema.ts";
import type { EndpointCheck, ProbeResult } from "../probe.ts";
import { type SystemStatus, type SystemSummary, toSystemSummary } from "../systems/repo.ts";
import { type IncidentAction, nextState } from "./state.ts";

export type RecordOptions = { threshold: number; checkedAt: Date };

function endpointColumns(check: EndpointCheck | null) {
  return {
    httpStatus: check?.httpStatus ?? null,
    bodyStatus: check?.bodyStatus ?? null,
    latencyMs: check?.latencyMs ?? null,
    errorCode: check?.errorCode ?? null,
    bodyExcerpt: check?.bodyExcerpt ?? null,
  };
}

async function applyIncident(
  tx: DbOrTx,
  systemId: string,
  action: IncidentAction,
  status: SystemStatus,
  errorCode: string | null,
  at: Date,
): Promise<void> {
  const open = and(eq(incidents.systemId, systemId), isNull(incidents.endedAt));
  const openNew = () =>
    tx.insert(incidents).values({
      systemId,
      status,
      startedAt: at,
      firstErrorCode: errorCode,
      lastErrorCode: errorCode,
      createdAt: at,
      updatedAt: at,
    });

  // Close before opening: the partial unique index allows one open incident per system.
  if (action === "close" || action === "switch" || action === "open") {
    await tx.update(incidents).set({ endedAt: at, updatedAt: at }).where(open);
  }
  if (action === "open" || action === "switch") await openNew();
  if (action === "touch") {
    const touched = await tx
      .update(incidents)
      .set({ lastErrorCode: errorCode, updatedAt: at })
      .where(open)
      .returning({ id: incidents.id });
    // A failing system with no open incident (e.g. data fixed by hand) gets one again.
    if (touched.length === 0) await openNew();
  }
}

/**
 * Writes one check in one transaction: the checks row, the system's state and its incident.
 * Returns null, writing nothing, when the system was paused or deleted while it was being probed.
 */
export async function recordCheck(
  db: Db,
  systemId: string,
  result: ProbeResult,
  options: RecordOptions,
): Promise<SystemSummary | null> {
  const { threshold, checkedAt } = options;
  return db.transaction(async (tx) => {
    const [system] = await tx
      .select()
      .from(systems)
      .where(and(eq(systems.id, systemId), isNull(systems.deletedAt)))
      .for("update");
    if (system === undefined || system.isPaused) return null;

    const next = nextState(
      {
        status: system.currentStatus as SystemStatus,
        consecutiveFailures: system.consecutiveFailures,
      },
      result.raw,
      threshold,
    );
    const health = endpointColumns(result.health);
    const ready = endpointColumns(result.ready);

    await tx.insert(checks).values({
      systemId,
      checkedAt,
      rawStatus: result.raw,
      healthHttpStatus: health.httpStatus,
      healthBodyStatus: health.bodyStatus,
      healthLatencyMs: result.health.latencyMs,
      healthErrorCode: health.errorCode,
      healthBodyExcerpt: health.bodyExcerpt,
      readyHttpStatus: ready.httpStatus,
      readyBodyStatus: ready.bodyStatus,
      readyLatencyMs: ready.latencyMs,
      readyErrorCode: ready.errorCode,
      readyBodyExcerpt: ready.bodyExcerpt,
      version: result.version,
      commit: result.commit,
    });

    // Version and commit come from a health body that passed; an error page carries neither, so
    // a failing check keeps the last known values instead of blanking them.
    const versionChanges = result.health.ok
      ? { lastVersion: result.version, lastCommit: result.commit }
      : {};
    const [after] = await tx
      .update(systems)
      .set({
        currentStatus: next.status,
        consecutiveFailures: next.consecutiveFailures,
        lastCheckedAt: checkedAt,
        lastErrorCode: result.raw === "UP" ? null : result.errorCode,
        ...versionChanges,
        updatedAt: checkedAt,
      })
      .where(eq(systems.id, systemId))
      .returning();
    if (after === undefined) throw new Error("update of systems returned no row");

    await applyIncident(tx, systemId, next.incident, next.status, result.errorCode, checkedAt);
    return toSystemSummary(after);
  });
}
