// Pure helpers of the dashboard: no React, no DOM, so tests/web can run them in node.
import type { BucketStatus, Environment, SystemStatus, SystemSummary } from "./types.ts";

export const STATUS_ORDER: readonly SystemStatus[] = [
  "DOWN",
  "DEGRADED",
  "UNKNOWN",
  "UP",
  "PAUSED",
];
export const STALE_AFTER_MS = 90_000;
export const BUCKET_MS = 30 * 60_000;
export const BUCKET_COUNT = 48;

export type SystemFilters = { environment: Environment | "all"; status: SystemStatus | "all" };
export const NO_FILTERS: SystemFilters = { environment: "all", status: "all" };

/** Worst first (DOWN, DEGRADED, UNKNOWN, UP, PAUSED), then by name in Spanish order. */
export function sortSystems<T extends Pick<SystemSummary, "status" | "name">>(
  list: readonly T[],
): T[] {
  return [...list].sort(
    (a, b) =>
      STATUS_ORDER.indexOf(a.status) - STATUS_ORDER.indexOf(b.status) ||
      a.name.localeCompare(b.name, "es"),
  );
}

/** "all" does not filter. */
export function filterSystems<T extends Pick<SystemSummary, "status" | "environment">>(
  list: readonly T[],
  filters: SystemFilters,
): T[] {
  return list.filter(
    (system) =>
      (filters.environment === "all" || system.environment === filters.environment) &&
      (filters.status === "all" || system.status === filters.status),
  );
}

/** A running system with no check, or none in the last 90 s, shows "Sin datos recientes". */
export function isStale(lastCheckedAt: string | null, now: number, isPaused = false): boolean {
  if (isPaused) return false;
  if (lastCheckedAt === null) return true;
  const at = Date.parse(lastCheckedAt);
  return Number.isNaN(at) || now - at > STALE_AFTER_MS;
}

/** Replaces the system with the same id, or appends it when new. */
export function applySystemUpdate(
  list: readonly SystemSummary[],
  system: SystemSummary,
): SystemSummary[] {
  const index = list.findIndex((item) => item.id === system.id);
  if (index === -1) return [...list, system];
  return list.map((item, i) => (i === index ? system : item));
}

export function removeSystem(list: readonly SystemSummary[], id: string): SystemSummary[] {
  return list.filter((item) => item.id !== id);
}

const round = (n: number) => Math.round(n * 10) / 10;

/**
 * The `d` of an SVG <path> through the points, evenly spaced, oldest left and higher values up.
 * Empty below 2 points; a flat series draws a line across the middle.
 */
export function sparklinePath(points: readonly number[], width: number, height: number): string {
  if (points.length < 2) return "";
  const min = Math.min(...points);
  const max = Math.max(...points);
  const pad = 1;
  const span = height - 2 * pad;
  const step = width / (points.length - 1);
  return points
    .map((value, i) => {
      const y = max === min ? height / 2 : pad + span - ((value - min) / (max - min)) * span;
      return `${i === 0 ? "M" : "L"}${round(i * step)},${round(y)}`;
    })
    .join(" ");
}

/** Start of bucket `index` (0 = oldest) of the 24 h bar, aligned like the server's date_bin. */
export function bucketStart(index: number, now: number): Date {
  const lastBin = Math.floor(now / BUCKET_MS) * BUCKET_MS;
  return new Date(lastBin - (BUCKET_COUNT - 1 - index) * BUCKET_MS);
}

export const BUCKET_LABEL: Record<BucketStatus, string> = {
  UP: "En línea",
  DEGRADED: "Degradado",
  DOWN: "Caído",
  NONE: "Sin datos",
};

/** "hace 12 s", "hace 3 min", "hace 2 h", "hace 4 d"; "sin chequeos" when never checked. */
export function formatAge(iso: string | null, now: number): string {
  if (iso === null) return "sin chequeos";
  const at = Date.parse(iso);
  if (Number.isNaN(at)) return "sin chequeos";
  const seconds = Math.max(0, Math.floor((now - at) / 1000));
  if (seconds < 60) return `hace ${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `hace ${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `hace ${hours} h`;
  return `hace ${Math.floor(hours / 24)} d`;
}

export function formatAvailability(value: number | null): string {
  return value === null
    ? "—"
    : `${value.toLocaleString("es", { minimumFractionDigits: 1, maximumFractionDigits: 1 })} %`;
}
