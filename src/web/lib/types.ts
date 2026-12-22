// API shapes, duplicated on purpose: src/web never imports src/server (see CLAUDE.md, Límites).
// Keep them in step with src/server/systems/repo.ts and src/server/reports.ts.

export type SystemStatus = "UNKNOWN" | "UP" | "DEGRADED" | "DOWN" | "PAUSED";
export type CheckStatus = "UP" | "DEGRADED" | "DOWN";
export type BucketStatus = CheckStatus | "NONE";
export type Environment = "PROD" | "QA" | "DEV";
export type Role = "admin" | "viewer";

export type SystemSummary = {
  id: string;
  name: string;
  environment: Environment;
  healthUrl: string;
  readyUrl: string | null;
  intervalSeconds: number;
  timeoutMs: number;
  allowSelfSigned: boolean;
  authHeaderName: string | null;
  /** Whether a header value is stored. The value itself never leaves the server. */
  hasAuthHeader: boolean;
  isPaused: boolean;
  status: SystemStatus;
  consecutiveFailures: number;
  lastCheckedAt: string | null;
  lastVersion: string | null;
  lastCommit: string | null;
  lastErrorCode: string | null;
  createdAt: string;
  updatedAt: string;
};

export type Summary = {
  total: number;
  up: number;
  degraded: number;
  down: number;
  paused: number;
  unknown: number;
  /** Percentage of UP checks in the last 24 h, one decimal; null without checks. */
  availability24h: number | null;
};

export type TimelineItem = {
  systemId: string;
  /** 48 half-hour buckets, oldest first. */
  buckets: BucketStatus[];
  latency: { t: string; ms: number }[];
};

export type Check = {
  id: string;
  systemId: string;
  checkedAt: string;
  rawStatus: CheckStatus;
  healthHttpStatus: number | null;
  healthBodyStatus: string | null;
  healthLatencyMs: number;
  healthErrorCode: string | null;
  healthBodyExcerpt: string | null;
  readyHttpStatus: number | null;
  readyBodyStatus: string | null;
  readyLatencyMs: number | null;
  readyErrorCode: string | null;
  readyBodyExcerpt: string | null;
  version: string | null;
  commit: string | null;
};

export type Incident = {
  id: string;
  systemId: string;
  status: CheckStatus;
  startedAt: string;
  endedAt: string | null;
  firstErrorCode: string | null;
  lastErrorCode: string | null;
};

export type Me = { id: string; username: string; role: Role };

/** Body of POST /api/systems. */
export type SystemInput = {
  name: string;
  environment: Environment;
  healthUrl: string;
  readyUrl?: string | null;
  intervalSeconds?: number;
  timeoutMs?: number;
  allowSelfSigned?: boolean;
  authHeaderName?: string;
  authHeaderValue?: string;
};

/** Body of PATCH /api/systems/:id. authHeaderValue absent keeps it, null removes it. */
export type SystemPatch = Partial<Omit<SystemInput, "authHeaderValue">> & {
  authHeaderValue?: string | null;
};

export type MslEvent =
  | { type: "system.updated"; system: SystemSummary }
  | { type: "system.deleted"; id: string }
  | { type: "summary.updated"; summary: Summary };

export type StatusTone = "up" | "degraded" | "down" | "paused";

export const STATUS_META: Record<SystemStatus, { label: string; tone: StatusTone }> = {
  UP: { label: "En línea", tone: "up" },
  DEGRADED: { label: "Degradado", tone: "degraded" },
  DOWN: { label: "Caído", tone: "down" },
  PAUSED: { label: "En pausa", tone: "paused" },
  UNKNOWN: { label: "Verificando", tone: "paused" },
};
