/**
 * Structured logger for Cloudflare Workers + Workers Observability.
 * @module
 *
 * Emits ONE object per log line via `console.{debug,info,warn,error}` — never a
 * pre-stringified JSON string. This is deliberate: Workers Observability
 * deserializes the logged object and indexes every top-level field as a
 * queryable key, so `log.error("classify failed", { domain, error_kind })`
 * makes `domain` and `error_kind` filterable/groupable in the Query Builder.
 * A baked string like `"failed " + domain` is only matchable by full-text
 * search. See the official guidance and this repo's reasoning in
 * `.claude/rules/observability.md` and `docs/adr/0005-structured-logging.md`.
 *
 * Isomorphic: the only runtime dependency is `console`, so it runs unchanged in
 * the browser (admin/ui SPAs). Browser logs surface in devtools but do NOT
 * reach Workers Observability — that backend only ingests Worker/Pages-Function
 * invocations. A browser sink would need to ship logs to an endpoint.
 *
 * Zero dependencies. Never throws — a logging failure must never break a Worker.
 */

/** Severity levels, ascending. The console method matches the level so that
 *  Observability's `$metadata.level` (derived from the console method) stays
 *  accurate for `error`/`warn`. */
export const LOG_LEVELS = ["debug", "info", "warn", "error"] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

const LEVEL_RANK: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

/** Levels that bypass sampling — operational signal must never be dropped. */
const ALWAYS_EMIT: Record<LogLevel, boolean> = {
  debug: false,
  info: false,
  warn: true,
  error: true,
};

/**
 * Fields with conventional meaning across the platform. Use these names so that
 * Observability queries are uniform across workers (group by `error_kind`,
 * filter by `domain`, correlate by `requestId`). Arbitrary extra fields are
 * always allowed via the index signature on {@link LogFields}.
 */
export interface StandardFields {
  /** Cloudflare request id — correlate every line from one invocation. */
  requestId?: string;
  /** The .gov domain a log line is about. */
  domain?: string;
  /** Coarse, low-cardinality error category for grouping (e.g. "rate_limited",
   *  "timeout", "db", "unreachable"). Prefer this over grouping on raw messages. */
  error_kind?: string;
  /** An `Error` (or thrown value) — serialized to `{ name, message, stack }`. */
  error?: unknown;
  /** Duration of an operation, in milliseconds. */
  durationMs?: number;
  /** A countable quantity (batch size, rows affected, …). */
  count?: number;
}

export type LogFields = StandardFields & Record<string, unknown>;

/** A finished, ready-to-emit log record. */
export type LogRecord = Record<string, unknown> & {
  level: LogLevel;
  message: string;
  service: string;
};

export interface LoggerOptions {
  /** Service name. Set to the Worker's script name (e.g. "gap-map-classifier")
   *  so it lines up with Observability's `$workers.scriptName`. */
  service: string;
  /** Minimum level to emit. Default `"info"`. */
  level?: LogLevel;
  /** Field names whose values are replaced with `"[redacted]"` before emit.
   *  Use for secrets/PII that might otherwise be passed in fields. */
  redact?: readonly string[];
  /** Keep-rate for `debug`/`info` lines on hot paths (0–1). `1` keeps all
   *  (default). `warn`/`error` always emit regardless. */
  sampleRate?: number;
  /** Bound fields merged into every record. Set by {@link Logger.child}. */
  base?: LogFields;
  /** Emit sink. Defaults to passing the record OBJECT to `console[level]`
   *  (required for Observability field indexing). Override in tests. */
  sink?: (level: LogLevel, record: LogRecord) => void;
}

export interface Logger {
  debug(message: string, fields?: LogFields): void;
  info(message: string, fields?: LogFields): void;
  warn(message: string, fields?: LogFields): void;
  error(message: string, fields?: LogFields): void;
  /** Returns a child logger with additional bound fields (e.g. `{ requestId,
   *  domain }`). Child fields merge over parent fields. */
  child(fields: LogFields): Logger;
  /** The minimum level this logger emits. */
  readonly level: LogLevel;
}

/** Default sink: hand the OBJECT (not a string) to the matching console method
 *  so Workers Observability indexes its fields. */
function consoleSink(level: LogLevel, record: LogRecord): void {
  (console[level] as (...args: unknown[]) => void)(record);
}

/** Serialize an `Error` (or anything) into a plain, JSON-safe shape. Non-errors
 *  pass through unchanged. */
function serializeValue(value: unknown): unknown {
  if (value instanceof Error) {
    return { name: value.name, message: value.message, stack: value.stack };
  }
  return value;
}

export function createLogger(options: LoggerOptions): Logger {
  const service = options.service;
  const minRank = LEVEL_RANK[options.level ?? "info"];
  const redact = options.redact ?? [];
  const sampleRate = options.sampleRate ?? 1;
  const base = options.base ?? {};
  const sink = options.sink ?? consoleSink;

  function emit(level: LogLevel, message: string, fields?: LogFields): void {
    try {
      if (LEVEL_RANK[level] < minRank) return;
      // Probabilistic drop for noisy debug/info; warn/error always pass.
      if (!ALWAYS_EMIT[level] && sampleRate < 1 && Math.random() >= sampleRate) {
        return;
      }

      const merged: Record<string, unknown> = { ...base, ...fields };
      for (const key of Object.keys(merged)) {
        if (redact.includes(key)) {
          merged[key] = "[redacted]";
        } else {
          merged[key] = serializeValue(merged[key]);
        }
      }

      const record: LogRecord = {
        level,
        message,
        service,
        ...merged,
        ts: new Date().toISOString(),
      };
      sink(level, record);
    } catch {
      // Logging must never throw. Last-ditch best effort, no fields.
      try {
        console.error({ level, message, service, log_error: true });
      } catch {
        /* give up silently */
      }
    }
  }

  return {
    level: options.level ?? "info",
    debug: (message, fields) => emit("debug", message, fields),
    info: (message, fields) => emit("info", message, fields),
    warn: (message, fields) => emit("warn", message, fields),
    error: (message, fields) => emit("error", message, fields),
    child: (fields) =>
      createLogger({
        ...options,
        base: { ...base, ...fields },
        sink,
      }),
  };
}
