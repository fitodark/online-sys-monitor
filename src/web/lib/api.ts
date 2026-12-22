import type {
  Check,
  Incident,
  Me,
  Summary,
  SystemInput,
  SystemPatch,
  SystemSummary,
  TimelineItem,
} from "./types.ts";

/** A failed API call: HTTP status plus the code of the server's error envelope. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

export type ApiInit = Omit<RequestInit, "body"> & {
  /** Sent as JSON. Mutations without it send `{}`, which the server's content-type guard expects. */
  json?: unknown;
  /** false: a 401 here is an expected answer (wrong password), not an expired session. */
  notifyUnauthorized?: boolean;
};

const MUTATIONS = new Set(["POST", "PATCH", "PUT", "DELETE"]);
let unauthorizedHandler: (() => void) | undefined;

/** Called on every 401 (the session expired or was revoked); pass undefined to remove it. */
export function setUnauthorizedHandler(handler: (() => void) | undefined): void {
  unauthorizedHandler = handler;
}

async function toApiError(response: Response): Promise<ApiError> {
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    body = undefined;
  }
  const error =
    typeof body === "object" && body !== null && "error" in body ? body.error : undefined;
  if (typeof error === "object" && error !== null && "code" in error) {
    const message = "message" in error && typeof error.message === "string" ? error.message : "";
    if (typeof error.code === "string") return new ApiError(response.status, error.code, message);
  }
  return new ApiError(
    response.status,
    "INTERNAL",
    response.statusText || `HTTP ${response.status}`,
  );
}

export async function apiFetch<T>(path: string, init: ApiInit = {}): Promise<T> {
  const { json, notifyUnauthorized = true, headers: given, ...rest } = init;
  const method = (rest.method ?? "GET").toUpperCase();
  const headers = new Headers(given);
  headers.set("Accept", "application/json");
  let body: string | undefined;
  if (json !== undefined || MUTATIONS.has(method)) {
    headers.set("Content-Type", "application/json");
    body = JSON.stringify(json ?? {});
  }

  let response: Response;
  try {
    response = await fetch(path, { ...rest, method, headers, body, credentials: "same-origin" });
  } catch (cause) {
    throw new ApiError(0, "INTERNAL", "No se pudo contactar al servidor", { cause });
  }

  if (!response.ok) {
    const error = await toApiError(response);
    if (response.status === 401 && notifyUnauthorized) unauthorizedHandler?.();
    throw error;
  }
  if (response.status === 204) return undefined as T;
  const text = await response.text();
  return (text === "" ? undefined : JSON.parse(text)) as T;
}

const json = (method: string, value?: unknown): ApiInit => ({ method, json: value });
const system = (id: string) => `/api/systems/${encodeURIComponent(id)}`;
type Items<T> = { items: T[] };

export const api = {
  me: async () => (await apiFetch<{ user: Me }>("/api/auth/me")).user,
  login: async (username: string, password: string) =>
    (
      await apiFetch<{ user: Me }>("/api/auth/login", {
        ...json("POST", { username, password }),
        notifyUnauthorized: false,
      })
    ).user,
  logout: () => apiFetch<void>("/api/auth/logout", json("POST")),
  summary: () => apiFetch<Summary>("/api/summary"),
  timeline: async () => (await apiFetch<Items<TimelineItem>>("/api/timeline")).items,
  systems: async () => (await apiFetch<Items<SystemSummary>>("/api/systems")).items,
  system: (id: string) => apiFetch<SystemSummary>(system(id)),
  createSystem: (input: SystemInput) =>
    apiFetch<SystemSummary>("/api/systems", json("POST", input)),
  updateSystem: (id: string, patch: SystemPatch) =>
    apiFetch<SystemSummary>(system(id), json("PATCH", patch)),
  deleteSystem: (id: string) => apiFetch<void>(system(id), json("DELETE")),
  pauseSystem: (id: string) => apiFetch<SystemSummary>(`${system(id)}/pause`, json("POST")),
  resumeSystem: (id: string) => apiFetch<SystemSummary>(`${system(id)}/resume`, json("POST")),
  checkNow: (id: string) => apiFetch<{ queued: true }>(`${system(id)}/check-now`, json("POST")),
  checks: async (id: string, hours = 24) =>
    (await apiFetch<Items<Check>>(`${system(id)}/checks?hours=${hours}`)).items,
  incidents: async (id: string) =>
    (await apiFetch<Items<Incident>>(`${system(id)}/incidents`)).items,
};
