import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Pause, Pencil, Play, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { StatusPill } from "../components/status-pill.tsx";
import { SystemForm } from "../components/system-form.tsx";
import { Alert, Button, Card, cn, Dialog, focusRing, Skeleton } from "../components/ui.tsx";
import { ApiError, api } from "../lib/api.ts";
import type { SystemInput, SystemPatch, SystemSummary } from "../lib/types.ts";
import { systemsQuery } from "./dashboard.tsx";

/** Spanish text for an API failure; the server's messages are technical and in English. */
export function apiErrorText(error: unknown): string {
  if (!(error instanceof ApiError)) return "Ocurrió un error inesperado";
  switch (error.code) {
    case "CONFLICT":
      return error.status === 409 && error.message.includes("name")
        ? "Ya existe un sistema con ese nombre"
        : "La operación no es posible en el estado actual del sistema";
    case "VALIDATION_FAILED":
      return `Revisa los datos enviados (${error.message})`;
    case "NOT_FOUND":
      return "El sistema ya no existe";
    case "FORBIDDEN":
      return "No tienes permiso para esta acción";
    default:
      return error.message || "Ocurrió un error inesperado";
  }
}

type Editing = { mode: "create" } | { mode: "edit"; system: SystemSummary } | null;

export function AdminSystemsPage() {
  const queryClient = useQueryClient();
  const systems = useQuery(systemsQuery);
  const [editing, setEditing] = useState<Editing>(null);
  const [deleting, setDeleting] = useState<SystemSummary | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [pageError, setPageError] = useState<string | null>(null);

  // Not optimistic: refresh from the server once it answers (the SSE event also arrives).
  const refresh = () => queryClient.invalidateQueries({ queryKey: ["systems"] });

  const save = useMutation({
    mutationFn: (payload: SystemInput | SystemPatch) =>
      editing?.mode === "edit"
        ? api.updateSystem(editing.system.id, payload)
        : api.createSystem(payload as SystemInput),
    onSuccess: async () => {
      setEditing(null);
      await refresh();
    },
    onError: (error) => setFormError(apiErrorText(error)),
  });
  const toggle = useMutation({
    mutationFn: (system: SystemSummary) =>
      system.isPaused ? api.resumeSystem(system.id) : api.pauseSystem(system.id),
    onSuccess: refresh,
    onError: (error) => setPageError(apiErrorText(error)),
  });
  const remove = useMutation({
    mutationFn: (system: SystemSummary) => api.deleteSystem(system.id),
    onSuccess: async () => {
      setDeleting(null);
      await refresh();
    },
    onError: (error) => {
      setDeleting(null);
      setPageError(apiErrorText(error));
    },
  });

  const openForm = (next: Editing) => {
    setFormError(null);
    setEditing(next);
  };
  const list = systems.data
    ? [...systems.data].sort((a, b) => a.name.localeCompare(b.name, "es"))
    : [];

  return (
    <section aria-labelledby="admin-title" className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 id="admin-title" className="text-xl font-semibold">
          Sistemas
        </h1>
        <Button onClick={() => openForm({ mode: "create" })}>
          <Plus aria-hidden="true" className="size-4" />
          Nuevo sistema
        </Button>
      </div>

      {pageError === null ? null : (
        <Alert className="flex items-center justify-between gap-3">
          <span>{pageError}</span>
          <Button variant="ghost" size="sm" onClick={() => setPageError(null)}>
            Cerrar
          </Button>
        </Alert>
      )}
      {systems.isError ? <Alert>{apiErrorText(systems.error)}</Alert> : null}

      <Card className="overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead className="border-b border-border bg-surface-2 text-xs text-muted-foreground">
            <tr>
              <th scope="col" className="px-4 py-2 font-medium">
                Nombre
              </th>
              <th scope="col" className="px-4 py-2 font-medium">
                Entorno
              </th>
              <th scope="col" className="px-4 py-2 font-medium">
                Estado
              </th>
              <th scope="col" className="px-4 py-2 font-medium">
                Intervalo
              </th>
              <th scope="col" className="px-4 py-2 text-right font-medium">
                Acciones
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {systems.isPending
              ? Array.from({ length: 3 }, (_, i) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: placeholders without identity.
                  <tr key={i}>
                    <td colSpan={5} className="px-4 py-3">
                      <Skeleton className="h-6" />
                    </td>
                  </tr>
                ))
              : null}
            {list.map((system) => (
              <tr key={system.id}>
                <td className="px-4 py-3 font-medium">
                  <Link
                    to="/systems/$systemId"
                    params={{ systemId: system.id }}
                    className={cn("rounded-sm hover:underline", focusRing)}
                  >
                    {system.name}
                  </Link>
                </td>
                <td className="px-4 py-3">{system.environment}</td>
                <td className="px-4 py-3">
                  <StatusPill status={system.status} />
                </td>
                <td className="px-4 py-3 tabular-nums">{system.intervalSeconds} s</td>
                <td className="px-4 py-3">
                  <div className="flex justify-end gap-1">
                    <Button
                      variant="ghost"
                      size="sm"
                      aria-label={`Editar ${system.name}`}
                      onClick={() => openForm({ mode: "edit", system })}
                    >
                      <Pencil aria-hidden="true" className="size-4" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      aria-label={`${system.isPaused ? "Reanudar" : "Pausar"} ${system.name}`}
                      disabled={toggle.isPending && toggle.variables?.id === system.id}
                      onClick={() => toggle.mutate(system)}
                    >
                      {system.isPaused ? (
                        <Play aria-hidden="true" className="size-4" />
                      ) : (
                        <Pause aria-hidden="true" className="size-4" />
                      )}
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      aria-label={`Eliminar ${system.name}`}
                      onClick={() => setDeleting(system)}
                    >
                      <Trash2 aria-hidden="true" className="size-4 text-status-down" />
                    </Button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {systems.data?.length === 0 ? (
          <div className="flex flex-col items-center gap-3 p-10 text-center">
            <p className="text-muted-foreground">No hay sistemas</p>
            <Button variant="secondary" onClick={() => openForm({ mode: "create" })}>
              Nuevo sistema
            </Button>
          </div>
        ) : null}
      </Card>

      <Dialog
        open={editing !== null}
        onClose={() => setEditing(null)}
        title={editing?.mode === "edit" ? `Editar ${editing.system.name}` : "Nuevo sistema"}
        className="max-w-2xl"
      >
        <SystemForm
          system={editing?.mode === "edit" ? editing.system : undefined}
          submitLabel={editing?.mode === "edit" ? "Guardar cambios" : "Crear sistema"}
          apiError={formError}
          onSubmit={(payload) => {
            setFormError(null);
            return save.mutateAsync(payload).catch(() => undefined);
          }}
          onCancel={() => setEditing(null)}
        />
      </Dialog>

      <Dialog
        open={deleting !== null}
        onClose={() => setDeleting(null)}
        title="Eliminar sistema"
        description={
          deleting === null
            ? undefined
            : `Se dejará de monitorear "${deleting.name}" y saldrá del panel.`
        }
      >
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={() => setDeleting(null)}>
            Cancelar
          </Button>
          <Button
            variant="destructive"
            disabled={remove.isPending}
            onClick={() => {
              if (deleting !== null) remove.mutate(deleting);
            }}
          >
            Eliminar
          </Button>
        </div>
      </Dialog>
    </section>
  );
}
