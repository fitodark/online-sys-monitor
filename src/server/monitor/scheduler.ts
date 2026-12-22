import { and, asc, eq, isNull, or, sql } from "drizzle-orm";
import type { Db } from "../db/client.ts";
import { systems } from "../db/schema.ts";
import type { AppConfig } from "../env.ts";
import {
  type AuthHeader,
  createDispatchers,
  type Dispatchers,
  type ProbeResult,
  type ProbeTarget,
  probeSystem,
} from "../probe.ts";
import { getAuthHeader, type SystemRow, type SystemSummary } from "../systems/repo.ts";
import { recordCheck } from "./record.ts";

export type ProbeFn = (target: ProbeTarget, dispatchers: Dispatchers) => Promise<ProbeResult>;

export type SchedulerDeps = {
  db: Db;
  config: Pick<
    AppConfig,
    "MSL_ENCRYPTION_KEY" | "PROBE_TICK_MS" | "PROBE_CONCURRENCY" | "FAILURE_THRESHOLD"
  >;
  now?: () => Date;
  probe?: ProbeFn;
  onChecked?: (summary: SystemSummary) => void;
  onError?: (error: unknown) => void;
};

export type Scheduler = {
  start: () => void;
  stop: () => Promise<void>;
  tick: () => Promise<void>;
  /** Probes now; resolves null when the system is unknown, paused or deleted. */
  checkNow: (id: string) => Promise<SystemSummary | null>;
  /** Resolves once nothing is queued or running. */
  idle: () => Promise<void>;
  lastHeartbeat: () => Date | null;
};

/** Every piece of state lives in this closure: one scheduler per process (single-instance rule). */
export function createScheduler(deps: SchedulerDeps): Scheduler {
  const { db, config } = deps;
  const now = deps.now ?? (() => new Date());
  const probe = deps.probe ?? probeSystem;
  const onError = deps.onError ?? (() => {});
  const dispatchers = createDispatchers();

  // id → its pending run, queued or running: a system is never probed twice at once.
  const inFlight = new Map<string, Promise<SystemSummary | null>>();
  // checkNow lookups not yet enqueued: idle() waits for them too.
  const lookups = new Set<Promise<unknown>>();
  const queue: (() => void)[] = [];
  let running = 0;
  let heartbeat: Date | null = null;
  let selecting = false;
  // Runs that finished while a selection was reading: its rows for them predate their check.
  const finishedWhileSelecting = new Set<string>();
  let timer: NodeJS.Timeout | undefined;
  let stopped = false;

  function drain(): void {
    while (running < config.PROBE_CONCURRENCY && !stopped) {
      const next = queue.shift();
      if (next === undefined) return;
      running += 1;
      next();
    }
  }

  function authHeaderOf(row: SystemRow): AuthHeader | null {
    try {
      return getAuthHeader(row, config.MSL_ENCRYPTION_KEY);
    } catch (error) {
      // A rotated key leaves the header unreadable: probe without it, so the target's 401 shows.
      onError(new Error(`cannot decrypt the auth header of system ${row.id}`, { cause: error }));
      return null;
    }
  }

  async function run(row: SystemRow): Promise<SystemSummary | null> {
    const checkedAt = now();
    const target: ProbeTarget = {
      healthUrl: row.healthUrl,
      readyUrl: row.readyUrl,
      timeoutMs: row.timeoutMs,
      allowSelfSigned: row.allowSelfSigned,
      authHeader: authHeaderOf(row),
    };
    const result = await probe(target, dispatchers);
    const summary = await recordCheck(db, row.id, result, {
      threshold: config.FAILURE_THRESHOLD,
      checkedAt,
    });
    if (summary !== null) deps.onChecked?.(summary);
    return summary;
  }

  function enqueue(row: SystemRow): Promise<SystemSummary | null> {
    const pending = inFlight.get(row.id);
    if (pending !== undefined) return pending;
    const job = new Promise<SystemSummary | null>((resolve) => {
      queue.push(() => {
        // A run still queued when stop() was called is dropped instead of started.
        const work = stopped
          ? Promise.resolve(null)
          : run(row).catch((error: unknown) => {
              onError(error);
              return null;
            });
        void work.then((summary) => {
          running -= 1;
          inFlight.delete(row.id);
          if (selecting) finishedWhileSelecting.add(row.id);
          resolve(summary);
          drain();
        });
      });
    });
    inFlight.set(row.id, job);
    drain();
    return job;
  }

  async function tick(): Promise<void> {
    const at = now();
    heartbeat = at;
    if (selecting || stopped) return;
    selecting = true;
    finishedWhileSelecting.clear();
    try {
      const due = await db
        .select()
        .from(systems)
        .where(
          and(
            isNull(systems.deletedAt),
            eq(systems.isPaused, false),
            or(
              isNull(systems.lastCheckedAt),
              sql`${systems.lastCheckedAt} <= ${at.toISOString()}::timestamptz - make_interval(secs => ${systems.intervalSeconds})`,
            ),
          ),
        )
        .orderBy(sql`${systems.lastCheckedAt} asc nulls first`, asc(systems.name));
      for (const row of due) {
        if (!finishedWhileSelecting.has(row.id)) void enqueue(row);
      }
    } catch (error) {
      onError(error);
    } finally {
      selecting = false;
    }
  }

  return {
    start() {
      if (timer !== undefined) return;
      stopped = false;
      void tick();
      timer = setInterval(() => void tick(), config.PROBE_TICK_MS);
      timer.unref();
    },
    async stop() {
      stopped = true;
      clearInterval(timer);
      timer = undefined;
      // Queued runs resolve null without probing; running ones finish, so no check is cut halfway.
      for (const start of queue.splice(0)) {
        running += 1;
        start();
      }
      await Promise.all(inFlight.values());
      await dispatchers.close();
    },
    tick,
    checkNow(id) {
      const lookup = db
        .select()
        .from(systems)
        .where(and(eq(systems.id, id), isNull(systems.deletedAt)))
        .then(([row]) => (row === undefined || row.isPaused ? null : enqueue(row)))
        .catch((error: unknown) => {
          // The route does not wait for this promise: a rejection would crash the process.
          onError(error);
          return null;
        });
      lookups.add(lookup);
      return lookup.finally(() => lookups.delete(lookup));
    },
    async idle() {
      while (inFlight.size > 0 || lookups.size > 0) {
        await Promise.allSettled([...lookups, ...inFlight.values()]);
      }
    },
    lastHeartbeat: () => heartbeat,
  };
}
