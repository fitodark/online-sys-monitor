import { zValidator } from "@hono/zod-validator";
import { and, desc, eq, gte, isNull, sql } from "drizzle-orm";
import { type Context, Hono } from "hono";
import { z } from "zod";
import { type AuthEnv, errorBody, requireAction, requireSession } from "./auth/middleware.ts";
import type { Db } from "./db/client.ts";
import { checks, incidents, systems } from "./db/schema.ts";
import type { AppConfig } from "./env.ts";
import type { MslEvent } from "./systems/repo.ts";

export type Summary = {
  total: number;
  up: number;
  degraded: number;
  down: number;
  paused: number;
  unknown: number;
  availability24h: number | null;
};

export type TimelineItem = {
  systemId: string;
  buckets: string[];
  latency: { t: string; ms: number }[];
};

const HOUR_MS = 3_600_000;
const BUCKET_MS = 30 * 60_000;
const BUCKETS = 48;
const MAX_CHECKS = 2000;
const MAX_INCIDENTS = 100;
// Rank of a raw status inside a bucket: the worst one wins.
const WORST = ["NONE", "UP", "DEGRADED", "DOWN"] as const;

const iso = (value: Date | string | null) =>
  value === null ? null : new Date(value).toISOString();

export async function computeSummary(db: Db, now: Date = new Date()): Promise<Summary> {
  const [counts] = await db
    .select({
      total: sql<number>`count(*)::int`,
      up: sql<number>`count(*) filter (where ${systems.currentStatus} = 'UP')::int`,
      degraded: sql<number>`count(*) filter (where ${systems.currentStatus} = 'DEGRADED')::int`,
      down: sql<number>`count(*) filter (where ${systems.currentStatus} = 'DOWN')::int`,
      paused: sql<number>`count(*) filter (where ${systems.currentStatus} = 'PAUSED')::int`,
      unknown: sql<number>`count(*) filter (where ${systems.currentStatus} = 'UNKNOWN')::int`,
    })
    .from(systems)
    .where(isNull(systems.deletedAt));
  const since = new Date(now.getTime() - 24 * HOUR_MS).toISOString();
  const [availability] = await db
    .select({
      total: sql<number>`count(*)::int`,
      up: sql<number>`count(*) filter (where ${checks.rawStatus} = 'UP')::int`,
    })
    .from(checks)
    .innerJoin(systems, eq(systems.id, checks.systemId))
    .where(and(isNull(systems.deletedAt), sql`${checks.checkedAt} >= ${since}::timestamptz`));
  const checked = availability?.total ?? 0;
  return {
    total: counts?.total ?? 0,
    up: counts?.up ?? 0,
    degraded: counts?.degraded ?? 0,
    down: counts?.down ?? 0,
    paused: counts?.paused ?? 0,
    unknown: counts?.unknown ?? 0,
    availability24h:
      checked === 0 ? null : Math.round((1000 * (availability?.up ?? 0)) / checked) / 10,
  };
}

export async function computeTimeline(db: Db, now: Date = new Date()): Promise<TimelineItem[]> {
  // The current half hour is the last bucket; date_bin aligns bins on the hour and half hour.
  const nowIso = now.toISOString();
  const binOf = (value: unknown) =>
    sql`date_bin('30 minutes', ${value}, '2000-01-01T00:00:00Z'::timestamptz)`;
  const lastBin = binOf(sql`${nowIso}::timestamptz`);
  // Parenthesised: it is subtracted from other expressions below.
  const firstBin = sql`(${lastBin} - interval '${sql.raw(String((BUCKETS - 1) * 30))} minutes')`;

  const live = await db
    .select({ id: systems.id })
    .from(systems)
    .where(isNull(systems.deletedAt))
    .orderBy(systems.name);
  const bins = await db
    .select({
      systemId: checks.systemId,
      offset: sql<number>`(extract(epoch from (${binOf(checks.checkedAt)} - ${firstBin})) / ${BUCKET_MS / 1000})::int`,
      worst: sql<number>`max(case ${checks.rawStatus} when 'DOWN' then 3 when 'DEGRADED' then 2 else 1 end)::int`,
    })
    .from(checks)
    .innerJoin(systems, eq(systems.id, checks.systemId))
    .where(
      and(
        isNull(systems.deletedAt),
        sql`${checks.checkedAt} >= ${firstBin}`,
        sql`${checks.checkedAt} <= ${nowIso}::timestamptz`,
      ),
    )
    .groupBy(checks.systemId, sql`2`);
  const since = new Date(now.getTime() - HOUR_MS).toISOString();
  const latency = await db
    .select({ systemId: checks.systemId, t: checks.checkedAt, ms: checks.healthLatencyMs })
    .from(checks)
    .innerJoin(systems, eq(systems.id, checks.systemId))
    .where(
      and(
        isNull(systems.deletedAt),
        sql`${checks.checkedAt} >= ${since}::timestamptz`,
        sql`${checks.checkedAt} <= ${nowIso}::timestamptz`,
      ),
    )
    .orderBy(checks.checkedAt);

  const items = new Map<string, TimelineItem>(
    live.map(({ id }) => [
      id,
      { systemId: id, buckets: Array<string>(BUCKETS).fill("NONE"), latency: [] },
    ]),
  );
  for (const bin of bins) {
    const item = items.get(bin.systemId);
    if (item !== undefined && bin.offset >= 0 && bin.offset < BUCKETS) {
      item.buckets[bin.offset] = WORST[bin.worst] ?? "NONE";
    }
  }
  for (const point of latency) {
    items.get(point.systemId)?.latency.push({ t: iso(point.t) ?? "", ms: point.ms });
  }
  return [...items.values()];
}

/** Coalesces summary.updated: at most one every minIntervalMs, always ending on the latest state. */
export function createSummaryPublisher(deps: {
  db: Db;
  publish: (event: MslEvent) => void;
  minIntervalMs?: number;
  now?: () => Date;
  onError?: (error: unknown) => void;
}) {
  const minIntervalMs = deps.minIntervalMs ?? 5000;
  const now = deps.now ?? (() => new Date());
  let lastAt = Number.NEGATIVE_INFINITY;
  let timer: NodeJS.Timeout | undefined;

  const emit = async () => {
    timer = undefined;
    lastAt = Date.now();
    try {
      deps.publish({ type: "summary.updated", summary: await computeSummary(deps.db, now()) });
    } catch (error) {
      deps.onError?.(error);
    }
  };

  return {
    request(): void {
      if (timer !== undefined) return;
      const wait = Math.max(0, lastAt + minIntervalMs - Date.now());
      timer = setTimeout(() => void emit(), wait);
      timer.unref();
    },
    stop(): void {
      clearTimeout(timer);
      timer = undefined;
    },
  };
}

export type ReportsRouteDeps = { config: AppConfig; db: Db; now?: () => Date };

const notFound = (c: Context) => c.json(errorBody("NOT_FOUND", "System not found"), 404);
const idParam = zValidator("param", z.object({ id: z.uuid() }), (result, c) => {
  if (!result.success) return notFound(c);
});
const hoursQuery = zValidator(
  "query",
  z.object({ hours: z.coerce.number().int().min(1).max(168).default(24) }),
  (result, c) => {
    if (!result.success) {
      return c.json(errorBody("VALIDATION_FAILED", "hours must be an integer 1..168"), 400);
    }
  },
);

/** Mounted under /api: /summary, /timeline, /systems/:id/checks and /systems/:id/incidents. */
export function createReportsRoutes(deps: ReportsRouteDeps) {
  const { config, db } = deps;
  const now = deps.now ?? (() => new Date());
  const routes = new Hono<AuthEnv>();
  const session = requireSession({ config, db, now });
  const read = requireAction("system.read");

  const liveSystem = async (id: string) => {
    const [row] = await db
      .select({ id: systems.id })
      .from(systems)
      .where(and(eq(systems.id, id), isNull(systems.deletedAt)));
    return row !== undefined;
  };

  routes.get("/summary", session, read, async (c) => c.json(await computeSummary(db, now())));

  routes.get("/timeline", session, read, async (c) =>
    c.json({ items: await computeTimeline(db, now()) }),
  );

  routes.get("/systems/:id/checks", session, read, idParam, hoursQuery, async (c) => {
    const { id } = c.req.valid("param");
    if (!(await liveSystem(id))) return notFound(c);
    const since = new Date(now().getTime() - c.req.valid("query").hours * HOUR_MS);
    const rows = await db
      .select()
      .from(checks)
      .where(and(eq(checks.systemId, id), gte(checks.checkedAt, since)))
      .orderBy(desc(checks.checkedAt))
      .limit(MAX_CHECKS);
    return c.json({ items: rows.map((row) => ({ ...row, checkedAt: iso(row.checkedAt) })) });
  });

  routes.get("/systems/:id/incidents", session, read, idParam, async (c) => {
    const { id } = c.req.valid("param");
    if (!(await liveSystem(id))) return notFound(c);
    const rows = await db
      .select({
        id: incidents.id,
        systemId: incidents.systemId,
        status: incidents.status,
        startedAt: incidents.startedAt,
        endedAt: incidents.endedAt,
        firstErrorCode: incidents.firstErrorCode,
        lastErrorCode: incidents.lastErrorCode,
      })
      .from(incidents)
      .where(eq(incidents.systemId, id))
      .orderBy(desc(incidents.startedAt))
      .limit(MAX_INCIDENTS);
    return c.json({
      items: rows.map((row) => ({
        ...row,
        startedAt: iso(row.startedAt),
        endedAt: iso(row.endedAt),
      })),
    });
  });

  return routes;
}
