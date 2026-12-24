import { beforeEach, describe, expect, it, vi } from "vitest";

const core = vi.hoisted(() => ({
  cleanupSiteEvents: vi.fn(),
  runDailyReport: vi.fn(),
  verifyWebsiteCandidates: vi.fn(),
}));
vi.mock("@gap-map/core", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  ...core,
}));

import { EVENTS_BODY_MAX_BYTES, EVENTS_DAILY_CAP } from "@gap-map/core";
import {
  ANALYTICS_CLEANUP_UTC,
  ANALYTICS_REPORT_UTC,
  app,
  isAnalyticsCleanupTick,
  isAnalyticsReportTick,
  isStaleSweepTick,
  reportSender,
  scheduled,
  type Env,
} from "../index.js";
import { resetPublicLimits } from "../middleware/public-limit.js";
import { EVENTS_PER_MINUTE, resetEventsCap } from "../routes/events.js";

const TAB = "0123456789abcdef0123456789abcdef";
const good = {
  tab: TAB,
  device: "phone",
  events: [
    { type: "search", page: "/", text: "Daphne", n: 2 },
    { type: "view", page: "/g/1", value: "Alabama" },
  ],
};

function makeEnv(count = 0) {
  const inserts: unknown[][] = [];
  const stmt = {
    bind: (...b: unknown[]) => {
      inserts.push(b);
      return { b };
    },
  };
  const db = {
    prepare: (sql: string) =>
      sql.includes("COUNT(*)")
        ? { bind: () => ({ first: () => Promise.resolve({ n: count }) }) }
        : stmt,
    batch: vi.fn(() => Promise.resolve([])),
  };
  const env = { GAPMAP_DB: db as unknown as D1Database, SOURCES: {} as R2Bucket } satisfies Env;
  return { env, db, inserts };
}

const post = (env: Env, body: unknown, ip = "1.1.1.1", raw = false) =>
  app.request(
    "/v1/events",
    {
      method: "POST",
      headers: { "cf-connecting-ip": ip, "content-type": "application/json" },
      body: raw ? (body as string) : JSON.stringify(body),
    },
    env,
  );

beforeEach(() => {
  resetPublicLimits();
  resetEventsCap();
  vi.resetAllMocks();
});

describe("POST /v1/events", () => {
  it("stores a valid batch and answers 204 with no body", async () => {
    const { env, db, inserts } = makeEnv();
    const res = await post(env, good);
    expect(res.status).toBe(204);
    expect(await res.text()).toBe("");
    expect(db.batch).toHaveBeenCalledTimes(1);
    expect(inserts).toHaveLength(2);
    // (at, day, tab, device, type, page, name, value, text, n): no address, no user agent.
    expect(inserts[0]!.slice(2)).toEqual([TAB, "phone", "search", "/", null, null, "Daphne", 2]);
    expect(JSON.stringify(inserts)).not.toContain("1.1.1.1");
  });

  it("stores a request's valid events and drops the invalid ones", async () => {
    const { env, inserts } = makeEnv();
    const res = await post(env, { ...good, events: [...good.events, { type: "nope" }] });
    expect(res.status).toBe(204);
    expect(inserts).toHaveLength(2);
  });

  it("answers 400 for a bad envelope, bad JSON or no valid events, and stores nothing", async () => {
    const { env, db } = makeEnv();
    for (const body of [
      { ...good, tab: "x" },
      { ...good, device: "tv" },
      { ...good, events: [{ type: "nope" }] },
      { ...good, events: [] },
    ]) {
      expect((await post(env, body)).status).toBe(400);
    }
    expect((await post(env, "{not json", "1.1.1.1", true)).status).toBe(400);
    expect(db.batch).not.toHaveBeenCalled();
  });

  it("answers 413 over the size cap, declared or actual", async () => {
    const { env, db } = makeEnv();
    const big = JSON.stringify({ ...good, pad: "x".repeat(EVENTS_BODY_MAX_BYTES) });
    expect((await post(env, big, "1.1.1.1", true)).status).toBe(413);
    const declared = await app.request(
      "/v1/events",
      {
        method: "POST",
        headers: { "content-length": String(EVENTS_BODY_MAX_BYTES + 1) },
        body: "{}",
      },
      env,
    );
    expect(declared.status).toBe(413);
    expect(db.batch).not.toHaveBeenCalled();
  });

  it("stops reading a chunked body past the cap", async () => {
    const { env, db } = makeEnv();
    let pulled = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(ctrl) {
        pulled++;
        ctrl.enqueue(new Uint8Array(1024));
        if (pulled > 1000) ctrl.close();
      },
    });
    const res = await app.request(
      "/v1/events",
      { method: "POST", body: stream, duplex: "half" } as RequestInit,
      env,
    );
    expect(res.status).toBe(413);
    expect(pulled).toBeLessThan(20);
    expect(db.batch).not.toHaveBeenCalled();
  });

  it("is rate-limited per client address", async () => {
    const { env } = makeEnv();
    for (let i = 0; i < EVENTS_PER_MINUTE; i++) expect((await post(env, good)).status).toBe(204);
    const over = await post(env, good);
    expect(over.status).toBe(429);
    expect(over.headers.get("retry-after")).toBeTruthy();
    expect((await post(env, good, "2.2.2.2")).status).toBe(204);
  });

  it("uses the Rate Limiting binding when there is one", async () => {
    const { env } = makeEnv();
    const limit = vi.fn(() => Promise.resolve({ success: false }));
    const res = await post({ ...env, EVENTS_LIMITER: { limit } }, good);
    expect(res.status).toBe(429);
    expect(limit).toHaveBeenCalledWith({ key: "1.1.1.1" });
  });

  it("drops events past the daily cap but still answers 204", async () => {
    const { env, db } = makeEnv(EVENTS_DAILY_CAP);
    expect((await post(env, good)).status).toBe(204);
    expect(db.batch).not.toHaveBeenCalled();
  });

  it("only accepts POST", async () => {
    const { env } = makeEnv();
    expect((await app.request("/v1/events", {}, env)).status).toBe(404);
  });

  it("surfaces a storage failure as a 500 (logged), not a silent success", async () => {
    const { env, db } = makeEnv();
    db.batch.mockRejectedValueOnce(new Error("d1 down"));
    expect((await post(env, good)).status).toBe(500);
  });
});

describe("analytics cron ticks", () => {
  const ctx = {
    waitUntil: () => {},
    passThroughOnException: () => {},
  } as unknown as ExecutionContext;
  const at = (iso: string) => ({ scheduledTime: Date.parse(iso) }) as ScheduledController;
  const e = () => makeEnv().env;

  it("picks the cleanup minute and the report window, away from the other jobs", () => {
    expect(ANALYTICS_CLEANUP_UTC).toEqual({ hour: 6, minute: 7 });
    expect(isAnalyticsCleanupTick(Date.parse("2026-12-14T06:07:00Z"))).toBe(true);
    expect(isAnalyticsCleanupTick(Date.parse("2026-12-14T06:08:00Z"))).toBe(false);
    expect(isStaleSweepTick(Date.parse("2026-12-14T06:07:00Z"))).toBe(false);
    for (const m of [0, 5, 9]) {
      expect(isAnalyticsReportTick(Date.parse(`2026-12-14T13:0${m}:00Z`))).toBe(true);
    }
    expect(isAnalyticsReportTick(Date.parse("2026-12-14T13:10:00Z"))).toBe(false);
    expect(isAnalyticsReportTick(Date.parse("2026-12-14T12:59:00Z"))).toBe(false);
    expect(ANALYTICS_REPORT_UTC.hour).toBe(13);
  });

  it("runs the roll-up on its tick and skips verification that minute", async () => {
    core.cleanupSiteEvents.mockResolvedValue({ days: 1, rolled_rows: 3, deleted: 5, more: false });
    await scheduled(at("2026-12-14T06:07:00Z"), e(), ctx);
    expect(core.cleanupSiteEvents).toHaveBeenCalledTimes(1);
    expect(core.verifyWebsiteCandidates).not.toHaveBeenCalled();
  });

  it("does not let a cleanup error escape unlogged: it is caught and logged", async () => {
    core.cleanupSiteEvents.mockRejectedValue(new Error("d1"));
    await expect(scheduled(at("2026-12-14T06:07:00Z"), e(), ctx)).resolves.toBeUndefined();
  });

  it("runs the report on its tick with no sender when nothing is wired", async () => {
    core.runDailyReport.mockResolvedValue({
      status: "not_configured",
      day: "2026-12-13",
      events: 3,
    });
    await scheduled(at("2026-12-14T13:00:00Z"), e(), ctx);
    expect(core.runDailyReport).toHaveBeenCalledWith(
      expect.anything(),
      null,
      new Date("2026-12-14T13:00:00Z"),
      ["wastewater: unreadable"], // this test has no R2
      null,
    );
    expect(core.verifyWebsiteCandidates).not.toHaveBeenCalled();
  });

  it("logs each removed name that needs a look, by meeting id", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    core.runDailyReport.mockResolvedValue({
      status: "sent",
      day: "2026-12-13",
      takedowns: [{ meeting_id: 7, places: 3, missed: 1 }],
    });
    await scheduled(at("2026-12-14T13:00:00Z"), e(), ctx);
    expect(logged).toHaveBeenCalledWith(
      expect.objectContaining({ error_kind: "takedown_check", meeting_id: 7, missed: 1 }),
    );
    logged.mockRestore();
  });

  it("carries on with verification when today's report was already settled", async () => {
    core.runDailyReport.mockResolvedValue({ status: "already_done", day: "2026-12-13" });
    core.verifyWebsiteCandidates.mockResolvedValue({ checked: 0, reclaimed: 0 });
    await scheduled(at("2026-12-14T13:03:00Z"), e(), ctx);
    expect(core.verifyWebsiteCandidates).toHaveBeenCalledTimes(1);
  });

  it("reads the website queue the cheap way, and the complete way every tenth minute", async () => {
    core.runDailyReport.mockResolvedValue({ status: "already_done", day: "2026-12-13" });
    core.verifyWebsiteCandidates.mockResolvedValue({ checked: 0, reclaimed: 0 });
    for (const [time, complete] of [
      ["2026-12-14T15:03:00Z", false],
      ["2026-12-14T15:20:00Z", true],
    ] as const) {
      core.verifyWebsiteCandidates.mockClear();
      await scheduled(at(time), e(), ctx);
      expect(core.verifyWebsiteCandidates).toHaveBeenCalledTimes(1);
      expect(core.verifyWebsiteCandidates.mock.calls[0]?.[2]).toMatchObject({
        recheckStale: complete,
        quickClaim: !complete,
      });
    }
  });

  it("builds the sender only when the binding and a real destination are both present", async () => {
    expect(reportSender({})).toBeNull();
    const send = vi.fn(() => Promise.resolve({ messageId: "m" }));
    const mail = { send } as unknown as SendEmail;
    expect(reportSender({ REPORT_EMAIL: mail })).toBeNull();
    expect(reportSender({ REPORT_EMAIL: mail, REPORT_TO: "" })).toBeNull();
    expect(
      reportSender({ REPORT_EMAIL: mail, REPORT_TO: "ANALYTICS_EMAIL_TO_PLACEHOLDER" }),
    ).toBeNull();
    const s = reportSender({ REPORT_EMAIL: mail, REPORT_TO: "me@example.org" });
    await s!("Subject", "Body");
    expect(send).toHaveBeenCalledWith({
      from: { name: "Open Data Works", email: "reports@opendataworks.org" },
      to: "me@example.org",
      subject: "Subject",
      text: "Body",
    });
    await reportSender({
      REPORT_EMAIL: mail,
      REPORT_TO: "me@example.org",
      REPORT_FROM: "x@y.org",
    })!("S", "B");
    expect(send).toHaveBeenLastCalledWith(
      expect.objectContaining({ from: { name: "Open Data Works", email: "x@y.org" } }),
    );
  });
});
