import { queryOptions, useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { RefreshCw } from "lucide-react";
import { useMemo } from "react";
import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { meQuery } from "../components/app-shell.tsx";
import { StatusPill } from "../components/status-pill.tsx";
import { Alert, Badge, Button, Card, cn, focusRing, Skeleton } from "../components/ui.tsx";
import { ApiError, api } from "../lib/api.ts";
import { formatAge } from "../lib/dashboard.ts";
import { useLiveUpdates } from "../lib/sse.ts";
import type { Check, Incident } from "../lib/types.ts";
import { apiErrorText } from "./admin-systems.tsx";

const HOURS = 24;
export const systemQuery = (id: string) =>
  queryOptions({ queryKey: ["system", id], queryFn: () => api.system(id), retry: false });
const every = { refetchInterval: 60_000 }; // checks and incidents are not in the SSE stream
const checksQuery = (id: string) =>
  queryOptions({ queryKey: ["checks", id, HOURS], queryFn: () => api.checks(id, HOURS), ...every });
const incidentsQuery = (id: string) =>
  queryOptions({ queryKey: ["incidents", id], queryFn: () => api.incidents(id), ...every });

const dateTime = new Intl.DateTimeFormat("es", { dateStyle: "short", timeStyle: "medium" });
const time = new Intl.DateTimeFormat("es", { hour: "2-digit", minute: "2-digit" });
const fmt = (iso: string) => dateTime.format(new Date(iso));

function duration(startIso: string, endIso: string | null, now: number): string {
  const ms = (endIso === null ? now : Date.parse(endIso)) - Date.parse(startIso);
  const minutes = Math.max(0, Math.round(ms / 60_000));
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  return hours < 24
    ? `${hours} h ${minutes % 60} min`
    : `${Math.floor(hours / 24)} d ${hours % 24} h`;
}

const axis = { fill: "var(--muted-foreground)", fontSize: 12 };

function LatencyChart({ checks }: { checks: Check[] }) {
  const data = useMemo(
    () => [...checks].reverse().map((c) => ({ t: Date.parse(c.checkedAt), ms: c.healthLatencyMs })),
    [checks],
  );
  return (
    <div
      className="h-64"
      role="img"
      aria-label={`Latencia de health de las últimas ${HOURS} horas, ${data.length} chequeos`}
    >
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={data} margin={{ top: 8, right: 16, bottom: 0, left: 0 }}>
          <CartesianGrid stroke="var(--border)" strokeDasharray="3 3" />
          <XAxis
            dataKey="t"
            type="number"
            scale="time"
            domain={["dataMin", "dataMax"]}
            tickFormatter={(t: number) => time.format(t)}
            tick={axis}
            stroke="var(--border)"
          />
          <YAxis unit=" ms" tick={axis} stroke="var(--border)" width={64} />
          <Tooltip
            labelFormatter={(t) => (typeof t === "number" ? dateTime.format(t) : String(t))}
            formatter={(value) => [`${String(value)} ms`, "Latencia"]}
            contentStyle={{
              background: "var(--surface)",
              border: "1px solid var(--border)",
              color: "var(--foreground)",
              borderRadius: 8,
            }}
          />
          <Line
            type="monotone"
            dataKey="ms"
            stroke="var(--primary)"
            strokeWidth={2}
            dot={false}
            isAnimationActive={false}
          />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}

function Incidents({ items, now }: { items: Incident[]; now: number }) {
  if (items.length === 0) return <p className="text-sm text-muted-foreground">Sin incidentes</p>;
  return (
    <ul className="divide-y divide-border">
      {items.map((incident) => (
        <li key={incident.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-3 text-sm">
          <StatusPill status={incident.status} />
          <span>Inicio {fmt(incident.startedAt)}</span>
          <span>
            {incident.endedAt === null ? <Badge>Abierto</Badge> : `Fin ${fmt(incident.endedAt)}`}
          </span>
          <span className="text-muted-foreground">
            Duración {duration(incident.startedAt, incident.endedAt, now)}
          </span>
          {incident.firstErrorCode === null ? null : (
            <span className="font-mono text-xs text-status-down">
              {incident.firstErrorCode}
              {incident.lastErrorCode !== null && incident.lastErrorCode !== incident.firstErrorCode
                ? ` → ${incident.lastErrorCode}`
                : ""}
            </span>
          )}
        </li>
      ))}
    </ul>
  );
}

const CHECK_COLUMNS = ["Hora", "Estado", "HTTP health / ready", "Latencia", "Código", "Extracto"];

function ChecksTable({ checks }: { checks: Check[] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-sm">
        <thead className="border-b border-border bg-surface-2 text-xs text-muted-foreground">
          <tr>
            {CHECK_COLUMNS.map((label) => (
              <th key={label} scope="col" className="px-3 py-2 font-medium">
                {label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {checks.slice(0, 50).map((check) => {
            const code = check.healthErrorCode ?? check.readyErrorCode;
            const excerpt = [check.healthBodyExcerpt, check.readyBodyExcerpt]
              .filter((e) => e !== null)
              .join("\n");
            return (
              <tr key={check.id} className="align-top">
                <td className="whitespace-nowrap px-3 py-2">{fmt(check.checkedAt)}</td>
                <td className="px-3 py-2">
                  <StatusPill status={check.rawStatus} />
                </td>
                <td className="px-3 py-2 font-mono text-xs">
                  {check.healthHttpStatus ?? "—"} / {check.readyHttpStatus ?? "—"}
                </td>
                <td className="px-3 py-2 tabular-nums">{check.healthLatencyMs} ms</td>
                <td className="px-3 py-2 font-mono text-xs">{code ?? "—"}</td>
                <td className="px-3 py-2">
                  {excerpt === "" ? (
                    "—"
                  ) : (
                    <details>
                      <summary
                        className={cn("cursor-pointer rounded-sm text-xs text-primary", focusRing)}
                      >
                        Ver
                      </summary>
                      <pre className="mt-1 max-w-md overflow-x-auto whitespace-pre-wrap rounded-lg bg-surface-2 p-2 font-mono text-xs">
                        {excerpt}
                      </pre>
                    </details>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

export function SystemDetailPage({ systemId }: { systemId: string }) {
  useLiveUpdates();
  const { data: me } = useQuery(meQuery);
  const system = useQuery(systemQuery(systemId));
  const checks = useQuery(checksQuery(systemId));
  const incidents = useQuery(incidentsQuery(systemId));
  const checkNow = useMutation({ mutationFn: () => api.checkNow(systemId) });
  const now = Date.now();

  if (system.error instanceof ApiError && system.error.status === 404) {
    return (
      <Card className="flex flex-col items-center gap-3 p-10 text-center">
        <h1 className="text-lg font-semibold">Sistema no encontrado</h1>
        <Link to="/" className={cn("text-sm font-medium text-primary hover:underline", focusRing)}>
          Volver al panel
        </Link>
      </Card>
    );
  }
  if (system.isError) return <Alert>{apiErrorText(system.error)}</Alert>;
  if (system.data === undefined) {
    return (
      <div className="space-y-4" aria-busy="true">
        <span className="sr-only">Cargando sistema…</span>
        <Skeleton className="h-24" />
        <Skeleton className="h-64" />
        <Skeleton className="h-48" />
      </div>
    );
  }
  const s = system.data;

  return (
    <article aria-labelledby="system-title" className="space-y-6">
      <Card className="space-y-3 p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-2">
            <h1 id="system-title" className="text-xl font-semibold">
              {s.name}
            </h1>
            <div className="flex flex-wrap items-center gap-2">
              <StatusPill status={s.status} />
              <Badge>{s.environment}</Badge>
              <span className="font-mono text-xs text-muted-foreground">
                {s.lastVersion ?? "—"}
                {s.lastCommit === null ? "" : ` · ${s.lastCommit.slice(0, 7)}`}
              </span>
              <span className="text-xs text-muted-foreground">
                Último chequeo {formatAge(s.lastCheckedAt, now)}
              </span>
            </div>
          </div>
          {me?.role === "admin" ? (
            <div className="flex flex-col items-end gap-1">
              <Button
                variant="secondary"
                size="sm"
                disabled={s.isPaused || checkNow.isPending}
                onClick={() => checkNow.mutate()}
              >
                <RefreshCw
                  aria-hidden="true"
                  className={cn("size-4", checkNow.isPending && "motion-safe:animate-spin")}
                />
                Verificar ahora
              </Button>
              <span aria-live="polite" className="text-xs text-muted-foreground">
                {checkNow.isSuccess
                  ? "Verificación en cola"
                  : checkNow.isError
                    ? apiErrorText(checkNow.error)
                    : ""}
              </span>
            </div>
          ) : null}
        </div>
        <dl className="grid gap-2 text-sm sm:grid-cols-2">
          <div>
            <dt className="text-muted-foreground">URL de health</dt>
            <dd className="break-all font-mono text-xs">{s.healthUrl}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground">URL de ready</dt>
            <dd className="break-all font-mono text-xs">{s.readyUrl ?? "—"}</dd>
          </div>
        </dl>
      </Card>

      <Card className="p-5">
        <h2 className="mb-3 font-semibold">Latencia de health (24 h)</h2>
        {checks.isPending ? <Skeleton className="h-64" /> : null}
        {checks.isError ? <Alert>{apiErrorText(checks.error)}</Alert> : null}
        {checks.data?.length === 0 ? (
          <p className="text-sm text-muted-foreground">Sin chequeos en el periodo</p>
        ) : null}
        {checks.data !== undefined && checks.data.length > 0 ? (
          <LatencyChart checks={checks.data} />
        ) : null}
      </Card>

      <section aria-labelledby="incidents-title">
        <Card className="p-5">
          <h2 id="incidents-title" className="mb-2 font-semibold">
            Incidentes
          </h2>
          {incidents.isPending ? <Skeleton className="h-16" /> : null}
          {incidents.isError ? <Alert>{apiErrorText(incidents.error)}</Alert> : null}
          {incidents.data === undefined ? null : <Incidents items={incidents.data} now={now} />}
        </Card>
      </section>

      {checks.data !== undefined && checks.data.length > 0 ? (
        <Card className="p-5">
          <h2 className="mb-3 font-semibold">Últimos 50 chequeos</h2>
          <ChecksTable checks={checks.data} />
        </Card>
      ) : null}
    </article>
  );
}
