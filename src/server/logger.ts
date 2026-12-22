export type LogLevel = "debug" | "info" | "warn" | "error";

export type Logger = Record<LogLevel, (msg: string, fields?: Record<string, unknown>) => void>;

const RANK: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };
const SECRET_KEY = /authorization|password|token|cookie|secret|authheadervalue/i;
const REDACTED = "[REDACTED]";

/** Copies a value for JSON: secret keys redacted at any depth, errors readable, cycles cut. */
function sanitize(value: unknown, seen: WeakSet<object>): unknown {
  if (typeof value === "bigint") return value.toString();
  if (typeof value !== "object" || value === null) return value;
  if (value instanceof Date) return value.toISOString();
  if (seen.has(value)) return "[Circular]";
  seen.add(value);
  if (value instanceof Error) {
    // JSON.stringify(error) is "{}": keep what explains it; the cause chain may be long but small.
    return sanitize(
      {
        name: value.name,
        message: value.message,
        ...("code" in value ? { code: value.code } : {}),
        ...(value.cause === undefined ? {} : { cause: value.cause }),
      },
      seen,
    );
  }
  if (Array.isArray(value)) return value.map((item) => sanitize(item, seen));
  const result: Record<string, unknown> = {};
  for (const [key, inner] of Object.entries(value)) {
    result[key] = SECRET_KEY.test(key) ? REDACTED : sanitize(inner, seen);
  }
  return result;
}

/** One JSON line per entry: { ts, level, msg, ...fields }. Entries below `level` are dropped. */
export function createLogger(options: {
  level: LogLevel;
  write?: (line: string) => void;
  now?: () => Date;
}): Logger {
  const write = options.write ?? ((line: string) => process.stdout.write(line));
  const now = options.now ?? (() => new Date());
  const entry =
    (level: LogLevel) =>
    (msg: string, fields: Record<string, unknown> = {}): void => {
      if (RANK[level] < RANK[options.level]) return;
      const {
        ts: _ts,
        level: _level,
        msg: _msg,
        ...rest
      } = sanitize(fields, new WeakSet()) as Record<string, unknown>;
      // A field named ts, level or msg is dropped: it can never fake the envelope.
      write(`${JSON.stringify({ ts: now().toISOString(), level, msg, ...rest })}\n`);
    };
  return { debug: entry("debug"), info: entry("info"), warn: entry("warn"), error: entry("error") };
}
