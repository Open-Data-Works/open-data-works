import { describe, it, expect } from "vitest";
import { createLogger, LOG_LEVELS, type LogLevel, type LogRecord } from "../index.js";

/** A capturing sink for assertions — avoids touching the real console. */
function capture() {
  const records: LogRecord[] = [];
  return {
    records,
    sink: (_level: LogLevel, record: LogRecord) => {
      records.push(record);
    },
  };
}

describe("createLogger — emit + record shape", () => {
  it("emits level, message, service, ts and merged fields", () => {
    const { records, sink } = capture();
    const log = createLogger({ service: "gap-map-classifier", sink });

    log.info("batch received", { batchSize: 91 });

    expect(records).toHaveLength(1);
    const r = records[0]!;
    expect(r.level).toBe("info");
    expect(r.message).toBe("batch received");
    expect(r.service).toBe("gap-map-classifier");
    expect(r.batchSize).toBe(91);
    expect(typeof r.ts).toBe("string");
  });

  it("uses the console method matching the level (sink receives the level)", () => {
    const seen: LogLevel[] = [];
    const log = createLogger({ service: "svc", level: "debug", sink: (lvl) => seen.push(lvl) });
    log.debug("d");
    log.info("i");
    log.warn("w");
    log.error("e");
    expect(seen).toEqual(["debug", "info", "warn", "error"]);
  });
});

describe("level threshold", () => {
  it("drops records below the configured level", () => {
    const { records, sink } = capture();
    const log = createLogger({ service: "svc", level: "warn", sink });
    log.debug("nope");
    log.info("nope");
    log.warn("yes");
    log.error("yes");
    expect(records.map((r) => r.level)).toEqual(["warn", "error"]);
  });

  it("defaults to info", () => {
    const { records, sink } = capture();
    const log = createLogger({ service: "svc", sink });
    log.debug("nope");
    log.info("yes");
    expect(records.map((r) => r.level)).toEqual(["info"]);
  });
});

describe("child loggers", () => {
  it("merges bound fields into every record, child overriding parent", () => {
    const { records, sink } = capture();
    const log = createLogger({ service: "svc", sink, base: { region: "enam" } });
    const child = log.child({ requestId: "abc", domain: "data.ny.gov" });
    child.error("classify failed", { domain: "override.gov", error_kind: "timeout" });

    const r = records[0]!;
    expect(r.region).toBe("enam"); // from createLogger base
    expect(r.requestId).toBe("abc"); // from child
    expect(r.domain).toBe("override.gov"); // call field overrides child binding
    expect(r.error_kind).toBe("timeout");
  });

  it("does not mutate the parent's bound context", () => {
    const { records, sink } = capture();
    const log = createLogger({ service: "svc", sink });
    log.child({ requestId: "x" }).info("a");
    log.info("b");
    expect(records[1]!.requestId).toBeUndefined();
  });
});

describe("error serialization", () => {
  it("serializes Error values to { name, message, stack }", () => {
    const { records, sink } = capture();
    const log = createLogger({ service: "svc", sink });
    log.error("boom", { error: new TypeError("bad input") });

    const err = records[0]!.error as { name: string; message: string; stack?: string };
    expect(err.name).toBe("TypeError");
    expect(err.message).toBe("bad input");
    expect(typeof err.stack).toBe("string");
  });

  it("leaves non-error values untouched", () => {
    const { records, sink } = capture();
    const log = createLogger({ service: "svc", sink });
    log.error("boom", { error: "Queue send failed: Too Many Requests" });
    expect(records[0]!.error).toBe("Queue send failed: Too Many Requests");
  });
});

describe("redaction", () => {
  it("replaces redacted field values with [redacted]", () => {
    const { records, sink } = capture();
    const log = createLogger({ service: "svc", sink, redact: ["secret"] });
    log.info("auth", { secret: "hunter2", user: "alice" });
    expect(records[0]!.secret).toBe("[redacted]");
    expect(records[0]!.user).toBe("alice");
  });
});

describe("sampling", () => {
  it("drops debug/info below the keep-rate but always keeps warn/error", () => {
    const { records, sink } = capture();
    const log = createLogger({ service: "svc", level: "debug", sampleRate: 0, sink });
    for (let i = 0; i < 50; i++) {
      log.debug("noise");
      log.info("noise");
    }
    log.warn("kept");
    log.error("kept");
    expect(records.map((r) => r.level)).toEqual(["warn", "error"]);
  });
});

describe("robustness", () => {
  it("never throws even if a field serializes badly", () => {
    const { sink } = capture();
    const log = createLogger({ service: "svc", sink });
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(() => log.info("circular", { circular })).not.toThrow();
  });
});

// Golden-path: every level must be wired in every registry and exposed as a method.
describe("level registry completeness", () => {
  it("exposes a method for every LOG_LEVEL", () => {
    const { sink } = capture();
    const log = createLogger({ service: "svc", level: "debug", sink }) as unknown as Record<
      string,
      unknown
    >;
    for (const level of LOG_LEVELS) {
      expect(typeof log[level]).toBe("function");
    }
  });
});
