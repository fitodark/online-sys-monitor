import { queryOptions, useQuery } from "@tanstack/react-query";
import { StatusPill } from "../components/status-pill.tsx";
import { Alert, Card, Skeleton } from "../components/ui.tsx";
import { api } from "../lib/api.ts";

export const systemsQuery = queryOptions({ queryKey: ["systems"], queryFn: api.systems });

/** Minimal panel: name and status of each system. Step 15 replaces it with the live dashboard. */
export function DashboardPage() {
  const { data: systems, isPending, isError } = useQuery(systemsQuery);

  return (
    <section aria-labelledby="dashboard-title" className="space-y-4">
      <h1 id="dashboard-title" className="text-xl font-semibold">
        Panel
      </h1>
      {isError ? <Alert>No se pudieron cargar los sistemas.</Alert> : null}
      {isPending ? (
        <div className="space-y-2">
          <Skeleton className="h-12" />
          <Skeleton className="h-12" />
        </div>
      ) : null}
      {systems?.length === 0 ? (
        <p className="text-sm text-muted-foreground">Todavía no hay sistemas registrados.</p>
      ) : null}
      {systems !== undefined && systems.length > 0 ? (
        <Card>
          <ul className="divide-y divide-border">
            {systems.map((system) => (
              <li key={system.id} className="flex items-center justify-between gap-4 px-4 py-3">
                <span className="truncate font-medium">{system.name}</span>
                <StatusPill status={system.status} />
              </li>
            ))}
          </ul>
        </Card>
      ) : null}
    </section>
  );
}
