import { BUCKET_LABEL, bucketStart, formatAge, isStale, sparklinePath } from "../lib/dashboard.ts";
import type { BucketStatus, SystemSummary, TimelineItem } from "../lib/types.ts";
import { StatusPill } from "./status-pill.tsx";
import { Badge, Card, cn, focusRing } from "./ui.tsx";

const SPARK_W = 120;
const SPARK_H = 28;

// Full class names so Tailwind finds them.
const BUCKET_CLASS: Record<BucketStatus, string> = {
  UP: "bg-status-up",
  DEGRADED: "bg-status-degraded",
  DOWN: "bg-status-down",
  NONE: "bg-border",
};

const timeFormat = new Intl.DateTimeFormat("es", { hour: "2-digit", minute: "2-digit" });

function Sparkline({ latency }: { latency: TimelineItem["latency"] }) {
  const d = sparklinePath(
    latency.map((point) => point.ms),
    SPARK_W,
    SPARK_H,
  );
  const last = latency.at(-1);
  return (
    <div className="flex items-end justify-between gap-3">
      <span className="text-xs text-muted-foreground">
        Latencia 1 h
        <span className="block font-mono text-foreground">
          {last === undefined ? "—" : `${last.ms} ms`}
        </span>
      </span>
      {d === "" ? (
        <span className="text-xs text-muted-foreground">Sin datos</span>
      ) : (
        <svg
          viewBox={`0 0 ${SPARK_W} ${SPARK_H}`}
          width={SPARK_W}
          height={SPARK_H}
          className="text-primary"
          role="img"
          aria-label={`Latencia de la última hora, ${latency.length} chequeos`}
        >
          <path d={d} fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinejoin="round" />
        </svg>
      )}
    </div>
  );
}

function StatusBar24h({ buckets, now }: { buckets: readonly BucketStatus[]; now: number }) {
  const down = buckets.filter((b) => b === "DOWN").length;
  const degraded = buckets.filter((b) => b === "DEGRADED").length;
  return (
    <div>
      <div
        className="flex h-5 gap-px"
        role="img"
        aria-label={`Últimas 24 horas: ${down} tramos caído, ${degraded} degradado`}
      >
        {buckets.map((bucket, i) => {
          const start = bucketStart(i, now);
          return (
            <span
              // biome-ignore lint/suspicious/noArrayIndexKey: the 48 buckets are positional.
              key={i}
              title={`${timeFormat.format(start)} · ${BUCKET_LABEL[bucket]}`}
              className={cn("flex-1 rounded-sm", BUCKET_CLASS[bucket])}
            />
          );
        })}
      </div>
      <div className="mt-1 flex justify-between text-[11px] text-muted-foreground">
        <span>hace 24 h</span>
        <span>ahora</span>
      </div>
    </div>
  );
}

const EMPTY_BUCKETS: BucketStatus[] = Array.from({ length: 48 }, () => "NONE");

export function SystemCard({
  system,
  timeline,
  now,
}: {
  system: SystemSummary;
  timeline: TimelineItem | undefined;
  now: number;
}) {
  const stale = isStale(system.lastCheckedAt, now, system.isPaused);
  const down = system.status === "DOWN";
  return (
    <article
      data-testid="system-card"
      data-status={system.status}
      aria-label={system.name}
      className="h-full"
    >
      <Card
        className={cn(
          "flex h-full flex-col gap-4 p-4",
          down && "border-status-down motion-safe:animate-pulse-ring",
        )}
      >
        <header className="flex items-start justify-between gap-3">
          <div className="min-w-0 space-y-1">
            <h2 className="truncate text-base font-semibold">
              {/* The detail route arrives in step 16; a plain link lands there through the SPA fallback. */}
              <a
                href={`/systems/${encodeURIComponent(system.id)}`}
                className={cn("rounded-sm hover:underline", focusRing)}
              >
                {system.name}
              </a>
            </h2>
            <div className="flex flex-wrap items-center gap-1.5">
              <Badge>{system.environment}</Badge>
              {stale ? (
                <Badge className="border-status-degraded text-status-degraded">
                  Sin datos recientes
                </Badge>
              ) : null}
            </div>
          </div>
          <StatusPill status={system.status} className="shrink-0" />
        </header>

        <dl className="grid grid-cols-2 gap-x-3 gap-y-2 text-xs">
          <div>
            <dt className="text-muted-foreground">Último chequeo</dt>
            <dd>
              {system.lastCheckedAt === null ? (
                "sin chequeos"
              ) : (
                <time dateTime={system.lastCheckedAt}>{formatAge(system.lastCheckedAt, now)}</time>
              )}
            </dd>
          </div>
          <div>
            <dt className="text-muted-foreground">Versión</dt>
            <dd className="truncate font-mono">
              {system.lastVersion ?? "—"}
              {system.lastCommit === null ? null : (
                <span className="text-muted-foreground"> · {system.lastCommit.slice(0, 7)}</span>
              )}
            </dd>
          </div>
          {system.lastErrorCode !== null && system.status !== "UP" ? (
            <div className="col-span-2">
              <dt className="text-muted-foreground">Error</dt>
              <dd className="font-mono text-status-down">{system.lastErrorCode}</dd>
            </div>
          ) : null}
        </dl>

        <div className="mt-auto space-y-3">
          <Sparkline latency={timeline?.latency ?? []} />
          <StatusBar24h buckets={timeline?.buckets ?? EMPTY_BUCKETS} now={now} />
        </div>
      </Card>
    </article>
  );
}
