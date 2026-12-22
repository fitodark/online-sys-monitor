import { Agent, type Dispatcher, request } from "undici";

export type RawStatus = "UP" | "DEGRADED" | "DOWN";

export type EndpointCheck = {
  ok: boolean;
  httpStatus: number | null;
  bodyStatus: string | null;
  latencyMs: number;
  errorCode: string | null;
  bodyExcerpt: string | null;
  version: string | null;
  commit: string | null;
};

export type AuthHeader = { name: string; value: string };

export type ProbeTarget = {
  healthUrl: string;
  readyUrl: string | null;
  timeoutMs: number;
  allowSelfSigned: boolean;
  authHeader: AuthHeader | null;
};

export type ProbeResult = {
  raw: RawStatus;
  health: EndpointCheck;
  ready: EndpointCheck | null;
  errorCode: string | null;
  version: string | null;
  commit: string | null;
};

const MAX_BODY_BYTES = 1024 * 1024;
const EXCERPT_CHARS = 2048;
const FIELD_CHARS = 200;
// Above the largest timeoutMs, so the per-probe timeout always decides (undici defaults to 10 s).
const CONNECT_TIMEOUT_MS = 35_000;

const TIMEOUT_CODES = new Set([
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_BODY_TIMEOUT",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_ABORTED",
]);
const TIMEOUT_NAMES = new Set(["TimeoutError", "AbortError"]);

/** Postgres text columns reject NUL, and a broken target may send it. */
function clean(text: string, maxChars: number): string {
  return text.replaceAll("\0", "").slice(0, maxChars);
}

function textField(value: unknown): string | null {
  if (typeof value === "string") return clean(value, FIELD_CHARS);
  return typeof value === "number" || typeof value === "boolean" ? String(value) : null;
}

/** OK only for a 2xx whose JSON body has status "ok"; a non-2xx still reports what its body says. */
export function classifyResponse(
  httpStatus: number,
  bodyText: string,
): Omit<EndpointCheck, "latencyMs"> {
  let body: unknown;
  let isJson = true;
  try {
    body = JSON.parse(bodyText);
  } catch {
    isJson = false;
  }
  const fields: Record<string, unknown> =
    typeof body === "object" && body !== null ? { ...body } : {};

  let errorCode: string | null = null;
  if (httpStatus < 200 || httpStatus > 299) errorCode = `HTTP_${httpStatus}`;
  else if (!isJson) errorCode = "INVALID_JSON";
  else if (fields.status !== "ok") errorCode = "STATUS_NOT_OK";

  return {
    ok: errorCode === null,
    httpStatus,
    bodyStatus: textField(fields.status),
    errorCode,
    bodyExcerpt: clean(bodyText, EXCERPT_CHARS),
    version: textField(fields.version),
    commit: textField(fields.commit),
  };
}

function stringCode(error: unknown): string | null {
  if (typeof error !== "object" || error === null || !("code" in error)) return null;
  return typeof error.code === "string" && error.code !== "" ? error.code : null;
}

export function errorCodeFrom(error: unknown): string {
  const cause = error instanceof Error ? error.cause : undefined;
  // By name first: the DOMException of AbortSignal.timeout carries a numeric legacy code.
  for (const candidate of [error, cause]) {
    if (candidate instanceof Error && TIMEOUT_NAMES.has(candidate.name)) return "TIMEOUT";
  }
  const code = stringCode(error) ?? stringCode(cause);
  if (code === null) return "NETWORK_ERROR";
  return TIMEOUT_CODES.has(code) ? "TIMEOUT" : code;
}

export function rawStatus(
  health: Pick<EndpointCheck, "ok">,
  ready: Pick<EndpointCheck, "ok"> | null,
): RawStatus {
  if (!health.ok) return "DOWN";
  return ready === null || ready.ok ? "UP" : "DEGRADED";
}

export function dispatcherOptions(allowSelfSigned: boolean): {
  connect?: { rejectUnauthorized: false };
} {
  return allowSelfSigned ? { connect: { rejectUnauthorized: false } } : {};
}

export type Dispatchers = {
  getDispatcher: (allowSelfSigned: boolean) => Dispatcher;
  close: () => Promise<void>;
};

/** Two lazily created agents, so the TLS exception never reaches a system that did not ask for it. */
export function createDispatchers(): Dispatchers {
  const agents = new Map<boolean, Agent>();
  return {
    getDispatcher(allowSelfSigned) {
      let agent = agents.get(allowSelfSigned);
      if (agent === undefined) {
        const { connect } = dispatcherOptions(allowSelfSigned);
        agent = new Agent({ connect: { timeout: CONNECT_TIMEOUT_MS, ...connect } });
        agents.set(allowSelfSigned, agent);
      }
      return agent;
    },
    async close() {
      const open = [...agents.values()];
      agents.clear();
      await Promise.all(open.map((agent) => agent.destroy()));
    },
  };
}

/** Stops at the limit; leaving the loop destroys the stream, so the rest is never downloaded. */
async function readLimited(body: AsyncIterable<Buffer>): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of body) {
    chunks.push(chunk);
    size += chunk.length;
    if (size >= MAX_BODY_BYTES) break;
  }
  return new TextDecoder().decode(Buffer.concat(chunks).subarray(0, MAX_BODY_BYTES));
}

/**
 * A target that echoes its request must not leak the header value into msl.checks. Runs after the
 * classification, so a short value cannot alter the verdict, and before the excerpt is cut, so the
 * cut cannot leave half a secret behind.
 */
function redact(result: EndpointCheck, text: string, secret: string): EndpointCheck {
  const hide = (value: string) => value.replaceAll(secret, "[REDACTED]");
  const field = (value: string | null) => (value === null ? null : hide(value));
  return {
    ...result,
    bodyStatus: result.ok ? result.bodyStatus : field(result.bodyStatus),
    bodyExcerpt: clean(hide(text), EXCERPT_CHARS),
    version: field(result.version),
    commit: field(result.commit),
  };
}

/** Never rejects: every failure becomes an errorCode. */
export async function probeEndpoint(options: {
  url: string;
  timeoutMs: number;
  dispatcher: Dispatcher;
  authHeader: AuthHeader | null;
}): Promise<EndpointCheck> {
  const { url, timeoutMs, dispatcher, authHeader } = options;
  const startedAt = performance.now();
  const latencyMs = () => Math.round(performance.now() - startedAt);
  try {
    const response = await request(url, {
      method: "GET",
      dispatcher,
      signal: AbortSignal.timeout(timeoutMs),
      headersTimeout: timeoutMs,
      bodyTimeout: timeoutMs,
      headers: {
        accept: "application/json",
        ...(authHeader === null ? {} : { [authHeader.name.toLowerCase()]: authHeader.value }),
      },
    });
    const text = await readLimited(response.body);
    const result = { ...classifyResponse(response.statusCode, text), latencyMs: latencyMs() };
    return authHeader === null ? result : redact(result, text, authHeader.value);
  } catch (error) {
    return {
      ok: false,
      httpStatus: null,
      bodyStatus: null,
      latencyMs: latencyMs(),
      errorCode: errorCodeFrom(error),
      bodyExcerpt: null,
      version: null,
      commit: null,
    };
  }
}

export async function probeSystem(
  target: ProbeTarget,
  dispatchers: Pick<Dispatchers, "getDispatcher">,
): Promise<ProbeResult> {
  const { healthUrl, readyUrl, timeoutMs, authHeader } = target;
  const dispatcher = dispatchers.getDispatcher(target.allowSelfSigned);
  const check = (url: string) => probeEndpoint({ url, timeoutMs, dispatcher, authHeader });
  const [health, ready] = await Promise.all([
    check(healthUrl),
    readyUrl === null ? null : check(readyUrl),
  ]);
  return {
    raw: rawStatus(health, ready),
    health,
    ready,
    errorCode: health.errorCode ?? ready?.errorCode ?? null,
    version: health.version,
    commit: health.commit,
  };
}
