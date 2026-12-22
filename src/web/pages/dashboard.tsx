import { queryOptions, useQuery } from "@tanstack/react-query";
import { type ChangeEvent, useEffect, useMemo, useState } from "react";
import { meQuery } from "../components/app-shell.tsx";
import { SystemCard } from "../components/system-card.tsx";
import { Alert, Button, Card, cn, focusRing, Label, Select, Skeleton } from "../components/ui.tsx";
import { api } from "../lib/api.ts";
import {
  filterSystems,
  formatAvailability,
  NO_FILTERS,
  STATUS_ORDER,
  type SystemFilters,
  sortSystems,
} from "../lib/dashboard.ts";
import { useLiveUpdates } from "../lib/sse.ts";
import { type Environment, STATUS_META, type Summary, type SystemStatus } from "../lib/types.ts";

export const systemsQuery = queryOptions({ queryKey: ["systems"], queryFn: api.systems });
export const summaryQuery = queryOptions({ queryKey: ["summary"], queryFn: api.summary });
export const timelineQuery = queryOptions({
  queryKey: ["timeline"],
  queryFn: api.timeline,
  refetchInterval: 60_000,
});

const ENVIRONMENTS: Environment[] = ["PROD", "QA", "DEV"];
const GRID = "grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4";

/** Re-renders every `ms` so the "hace N s" ages and the stale badge stay current. */
function useNow(ms: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(id);
  }, [ms]);
  return now;
}

function KpiStrip({ summary }: { summary: Summary | undefined }) {
  const items: { label: string; value: string; tone?: string }[] = [
    { label: "Total", value: String(summary?.total ?? "—") },
    { label: "En línea", value: String(summary?.up ?? "—"), tone: "text-status-up" },
    { label: "Degradado", value: String(summary?.degraded ?? "—"), tone: "text-status-degraded" },
    { label: "Caído", value: String(summary?.down ?? "—"), tone: "text-status-down" },
    { label: "Disponibilidad 24 h", value: formatAvailability(summary?.availability24h ?? null) },
  ];
  return (
    <dl className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5">
      {items.map((item) => (
        <Card key={item.label} className="p-4">
          <dt className="text-sm text-muted-foreground">{item.label}</dt>
          <dd className={cn("mt-1 text-3xl font-bold tabular-nums", item.tone)}>{item.value}</dd>
        </Card>
      ))}
    </dl>
  );
}

function Filters({
  filters,
  onChange,
}: {
  filters: SystemFilters;
  onChange: (next: SystemFilters) => void;
}) {
  const setEnvironment = (event: ChangeEvent<HTMLSelectElement>) => {
    const value = event.target.value;
    const environment = ENVIRONMENTS.find((env) => env === value) ?? "all";
    onChange({ ...filters, environment });
  };
  const setStatus = (event: ChangeEvent<HTMLSelectElement>) => {
    const value = event.target.value;
    const status: SystemStatus | "all" = STATUS_ORDER.find((s) => s === value) ?? "all";
    onChange({ ...filters, status });
  };
  return (
    <div className="flex flex-wrap items-end gap-4">
      <div className="space-y-1.5">
        <Label className="block" htmlFor="filter-environment">
          Entorno
        </Label>
        <Select
          id="filter-environment"
          value={filters.environment}
          onChange={setEnvironment}
          className="w-40"
        >
          <option value="all">Todos</option>
          {ENVIRONMENTS.map((env) => (
            <option key={env} value={env}>
              {env}
            </option>
          ))}
        </Select>
      </div>
      <div className="space-y-1.5">
        <Label className="block" htmlFor="filter-status">
          Estado
        </Label>
        <Select id="filter-status" value={filters.status} onChange={setStatus} className="w-44">
          <option value="all">Todos</option>
          {STATUS_ORDER.map((status) => (
            <option key={status} value={status}>
              {STATUS_META[status].label}
            </option>
          ))}
        </Select>
      </div>
    </div>
  );
}

export function DashboardPage() {
  const { connected } = useLiveUpdates();
  const now = useNow(5_000);
  const [filters, setFilters] = useState<SystemFilters>(NO_FILTERS);
  const { data: me } = useQuery(meQuery);
  const systems = useQuery(systemsQuery);
  const { data: summary } = useQuery(summaryQuery);
  const { data: timeline } = useQuery(timelineQuery);

  const byId = useMemo(() => new Map(timeline?.map((item) => [item.systemId, item])), [timeline]);
  const visible = useMemo(
    () => sortSystems(filterSystems(systems.data ?? [], filters)),
    [systems.data, filters],
  );

  return (
    <section aria-labelledby="dashboard-title" className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 id="dashboard-title" className="text-xl font-semibold">
          Panel
        </h1>
        <div aria-live="polite">
          {connected ? null : (
            <span className="inline-flex items-center gap-2 rounded-full bg-status-degraded-bg px-3 py-1 text-xs font-medium text-status-degraded">
              Reconectando…
            </span>
          )}
        </div>
      </div>

      <KpiStrip summary={summary} />
      <Filters filters={filters} onChange={setFilters} />

      {systems.isError ? (
        <Alert className="flex flex-wrap items-center justify-between gap-3">
          <span>{systems.error.message || "No se pudieron cargar los sistemas."}</span>
          <Button variant="secondary" size="sm" onClick={() => void systems.refetch()}>
            Reintentar
          </Button>
        </Alert>
      ) : null}

      {systems.isPending ? (
        <div className={GRID} aria-busy="true">
          <span className="sr-only">Cargando sistemas…</span>
          {Array.from({ length: 6 }, (_, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: placeholders without identity.
            <Skeleton key={i} className="h-64 rounded-xl" />
          ))}
        </div>
      ) : null}

      {systems.data?.length === 0 ? (
        <Card className="flex flex-col items-center gap-3 p-10 text-center">
          <p className="text-muted-foreground">Aún no hay sistemas registrados</p>
          {me?.role === "admin" ? (
            // The admin page arrives in step 16.
            <a
              href="/admin/systems"
              className={cn("text-sm font-medium text-primary hover:underline", focusRing)}
            >
              Registrar sistema
            </a>
          ) : null}
        </Card>
      ) : null}

      {systems.data !== undefined && systems.data.length > 0 && visible.length === 0 ? (
        <Card className="flex flex-col items-center gap-3 p-10 text-center">
          <p className="text-muted-foreground">Ningún sistema coincide con los filtros</p>
          <Button variant="secondary" size="sm" onClick={() => setFilters(NO_FILTERS)}>
            Limpiar filtros
          </Button>
        </Card>
      ) : null}

      {visible.length > 0 ? (
        <div className={GRID}>
          {visible.map((system) => (
            <SystemCard key={system.id} system={system} timeline={byId.get(system.id)} now={now} />
          ))}
        </div>
      ) : null}
    </section>
  );
}
