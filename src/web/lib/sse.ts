import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { applySystemUpdate, removeSystem } from "./dashboard.ts";
import type { Summary, SystemSummary } from "./types.ts";

const RETRY_MS = 5_000;

function parse<T>(event: Event): T | undefined {
  if (!(event instanceof MessageEvent) || typeof event.data !== "string") return undefined;
  try {
    return JSON.parse(event.data) as T;
  } catch {
    return undefined;
  }
}

/**
 * Keeps the query cache live from GET /api/events: every event is written with setQueryData,
 * never a refetch. After a reconnect, ["systems"] and ["summary"] are invalidated once, since
 * events may have been missed. Returns whether the stream is connected, for the
 * "Reconectando…" chip.
 */
export function useLiveUpdates(client?: QueryClient): { connected: boolean } {
  const fallback = useQueryClient();
  const queryClient = client ?? fallback;
  const [connected, setConnected] = useState(true);

  useEffect(() => {
    let source: EventSource | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let missedEvents = false;
    let stopped = false;

    const onSystemUpdated = (event: Event) => {
      const system = parse<SystemSummary>(event);
      if (system === undefined) return;
      queryClient.setQueryData<SystemSummary[]>(["systems"], (old) =>
        old === undefined ? old : applySystemUpdate(old, system),
      );
      queryClient.setQueryData(["system", system.id], system);
    };
    const onSystemDeleted = (event: Event) => {
      const id = parse<{ id: string }>(event)?.id;
      if (id === undefined) return;
      queryClient.setQueryData<SystemSummary[]>(["systems"], (old) =>
        old === undefined ? old : removeSystem(old, id),
      );
      queryClient.removeQueries({ queryKey: ["system", id] });
    };
    const onSummaryUpdated = (event: Event) => {
      const summary = parse<Summary>(event);
      if (summary !== undefined) queryClient.setQueryData(["summary"], summary);
    };

    const connect = () => {
      const es = new EventSource("/api/events");
      source = es;
      es.addEventListener("system.updated", onSystemUpdated);
      es.addEventListener("system.deleted", onSystemDeleted);
      es.addEventListener("summary.updated", onSummaryUpdated);
      es.onopen = () => {
        setConnected(true);
        if (!missedEvents) return;
        missedEvents = false;
        void queryClient.invalidateQueries({ queryKey: ["systems"] });
        void queryClient.invalidateQueries({ queryKey: ["summary"] });
      };
      es.onerror = () => {
        missedEvents = true;
        setConnected(false);
        // CONNECTING: the browser retries by itself. CLOSED: it gave up (for example a 401), so
        // retry later and re-check the session; a revoked one ends on /login via the 401 handler.
        if (es.readyState !== EventSource.CLOSED || stopped) return;
        es.close();
        void queryClient.invalidateQueries({ queryKey: ["me"] });
        retry = setTimeout(connect, RETRY_MS);
      };
    };

    connect();
    return () => {
      stopped = true;
      clearTimeout(retry);
      source?.close();
    };
  }, [queryClient]);

  return { connected };
}
