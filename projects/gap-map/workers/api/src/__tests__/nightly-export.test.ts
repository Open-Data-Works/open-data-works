// The nightly public files in the api: the cron tick (04:45 UTC start, a step a minute after, the
// minute kept only when work was done) and GET/POST /admin/export-nightly/status|run.
import { beforeEach, describe, expect, it, vi } from "vitest";

const core = vi.hoisted(() => ({
  runNightlyStep: vi.fn(),
  verifyWebsiteCandidates: vi.fn(() => Promise.resolve({ checked: 0, reclaimed: 0 })),
}));
vi.mock("@gap-map/core", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  verifyWebsiteCandidates: core.verifyWebsiteCandidates,
}));
vi.mock("@gap-map/core/nightly-job", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  runNightlyStep: core.runNightlyStep,
}));

import {
  NIGHTLY_EXPORT_START_UTC,
  app,
  isAnalyticsCleanupTick,
  isAnalyticsReportTick,
  isStaleSweepTick,
  isNightlyStartTick,
  scheduled,
  type Env,
} from "../index.js";
import { TEST_ADMIN_KEY, TEST_ADMIN_KEY_SHA256 } from "./admin-key.js";

const ctx = {
  waitUntil: () => {},
  passThroughOnException: () => {},
} as unknown as ExecutionContext;
const at = (iso: string) => ({ scheduledTime: Date.parse(iso) }) as ScheduledController;
const AUTH = { Authorization: `Bearer ${TEST_ADMIN_KEY}` };

function bucketWith(objects: Record<string, unknown> = {}) {
  return {
    get: vi.fn((key: string) =>
      Promise.resolve(
        key in objects
          ? {
              etag: "e1",
              json: () => Promise.resolve(objects[key]),
              text: () => Promise.resolve(""),
            }
          : null,
      ),
    ),
  } as unknown as R2Bucket;
}

const db = {
  prepare: () => ({
    bind: () => ({
      first: () => Promise.resolve(null),
      all: () => Promise.resolve({ results: [] }),
    }),
    first: () => Promise.resolve(null),
    all: () => Promise.resolve({ results: [] }),
  }),
} as unknown as D1Database;

const env = (over: Partial<Env> = {}, noBucket = false): Env => ({
  GAPMAP_DB: db,
  SOURCES: {} as R2Bucket,
  ...(noBucket ? {} : { EXPORTS: bucketWith() }),
  ...over,
});

beforeEach(() => {
  core.runNightlyStep.mockReset();
  core.verifyWebsiteCandidates.mockClear();
});

describe("the nightly tick", () => {
  it("starts at 04:45 UTC, away from the backup, the sweep and the other daily jobs", () => {
    expect(NIGHTLY_EXPORT_START_UTC).toEqual({ hour: 4, minute: 45 });
    const t = Date.parse("2026-12-16T04:45:00Z");
    expect(isNightlyStartTick(t)).toBe(true);
    expect(isNightlyStartTick(t + 60_000)).toBe(false);
    expect(isNightlyStartTick(t + 3_600_000)).toBe(false);
    expect(isStaleSweepTick(t)).toBe(false);
    expect(isAnalyticsCleanupTick(t)).toBe(false);
    expect(isAnalyticsReportTick(t)).toBe(false);
  });

  it("asks for a start from 04:45 for two hours (a missed tick is retried), always as the daily start", async () => {
    core.runNightlyStep.mockResolvedValue({ status: "idle" });
    for (const t of ["04:44", "04:45", "04:46", "06:44", "06:45"])
      await scheduled(at(`2026-12-16T${t}:00Z`), env(), ctx);
    const calls = core.runNightlyStep.mock.calls.map(
      (c) => c[1] as { start: boolean; daily: boolean },
    );
    expect(calls.map((c) => c.start)).toEqual([false, true, true, true, false]);
    expect(calls.every((c) => c.daily)).toBe(true);
  });

  it("keeps the minute when a step did work, and carries on to verification when not", async () => {
    core.runNightlyStep.mockResolvedValue({
      status: "step",
      stage: "collect",
      detail: "",
      done: false,
    });
    await scheduled(at("2026-12-16T04:50:00Z"), env(), ctx);
    expect(core.verifyWebsiteCandidates).not.toHaveBeenCalled();
    for (const status of ["idle", "busy"]) {
      core.runNightlyStep.mockResolvedValue({ status });
      await scheduled(at("2026-12-16T04:51:00Z"), env(), ctx);
    }
    expect(core.verifyWebsiteCandidates).toHaveBeenCalledTimes(2);
  });

  it("logs a failed step and carries on, so a lasting failure does not starve verification", async () => {
    core.runNightlyStep.mockRejectedValue(new Error("r2 down"));
    await expect(scheduled(at("2026-12-16T04:52:00Z"), env(), ctx)).resolves.toBeUndefined();
    expect(core.verifyWebsiteCandidates).toHaveBeenCalledTimes(1);
  });

  it("is off without the bucket or with NIGHTLY_EXPORT=0", async () => {
    await scheduled(at("2026-12-16T04:45:00Z"), env({}, true), ctx);
    await scheduled(at("2026-12-16T04:45:00Z"), env({ NIGHTLY_EXPORT: "0" }), ctx);
    expect(core.runNightlyStep).not.toHaveBeenCalled();
  });
});

describe("the coverage tick", () => {
  it("counts into the bucket and keeps the minute; a failure starves nothing", async () => {
    core.runNightlyStep.mockResolvedValue({ status: "idle" });
    const put = vi.fn(() => Promise.resolve(null));
    const EXPORTS = { ...bucketWith(), put } as unknown as R2Bucket;
    await scheduled(at("2026-12-24T12:03:00Z"), env({ EXPORTS }), ctx);
    expect(put).toHaveBeenCalledWith("coverage.json", expect.any(String), expect.anything());
    expect(core.verifyWebsiteCandidates).not.toHaveBeenCalled();
    put.mockRejectedValue(new Error("r2 down"));
    await scheduled(at("2026-12-24T12:08:00Z"), env({ EXPORTS }), ctx);
    expect(core.verifyWebsiteCandidates).toHaveBeenCalledTimes(1);
  });
});

describe("the takedown time tick", () => {
  it("makes a missing one once an hour, and never replaces one", async () => {
    core.runNightlyStep.mockResolvedValue({ status: "idle" });
    const put = vi.fn((_key: string, _text: string, _opts: unknown) => Promise.resolve(null));
    const EXPORTS = { ...bucketWith(), put } as unknown as R2Bucket;
    await scheduled(at("2026-12-24T12:12:00Z"), env({ EXPORTS }), ctx);
    const marks = () => put.mock.calls.filter(([key]) => key === "takedown-latest.json");
    expect(marks()).toEqual([]);
    await scheduled(at("2026-12-24T12:13:00Z"), env({ EXPORTS }), ctx);
    expect(marks()).toEqual([
      [
        "takedown-latest.json",
        '{"at":"2026-12-24T12:13:00.000Z"}',
        expect.objectContaining({ onlyIf: { etagDoesNotMatch: "*" } }),
      ],
    ]);
  });
});

describe("/admin/export-nightly", () => {
  const e = (noBucket = false) => ({
    ...env({}, noBucket),
    ADMIN_KEY_SHA256: TEST_ADMIN_KEY_SHA256,
  });

  it("needs the admin key", async () => {
    expect((await app.request("/admin/export-nightly/status", {}, e())).status).toBe(401);
    expect((await app.request("/admin/export-nightly/run", { method: "POST" }, e())).status).toBe(
      401,
    );
  });

  it("reports no run and no publication on an empty bucket", async () => {
    const res = await app.request("/admin/export-nightly/status", { headers: AUTH }, e());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ run: null, latest: null, manifest_files: null });
  });

  it("runs one step, passing start and force through", async () => {
    core.runNightlyStep.mockResolvedValue({ status: "unchanged", changed: [] });
    const res = await app.request(
      "/admin/export-nightly/run?start=1&force=1",
      { method: "POST", headers: AUTH },
      e(),
    );
    expect(await res.json()).toEqual({ status: "unchanged", changed: [] });
    expect(core.runNightlyStep.mock.calls[0]?.[1]).toEqual({ start: true, force: true });
    await app.request("/admin/export-nightly/run", { method: "POST", headers: AUTH }, e());
    expect(core.runNightlyStep.mock.calls[1]?.[1]).toEqual({ start: false, force: false });
  });

  it("names the error in the 500 instead of hiding it", async () => {
    core.runNightlyStep.mockRejectedValue(new Error("D1_ERROR: too many SQL variables"));
    const res = await app.request(
      "/admin/export-nightly/run?start=1",
      { method: "POST", headers: AUTH },
      e(),
    );
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({
      error: "Error: D1_ERROR: too many SQL variables",
      step: "run",
    });
    const bad = {
      ...e(),
      GAPMAP_DB: {
        prepare: () => ({ first: () => Promise.reject(new Error("D1 query timed out")) }),
      } as unknown as D1Database,
    };
    const fp = await app.request("/admin/export-nightly/fingerprint", { headers: AUTH }, bad);
    expect(fp.status).toBe(500);
    expect(await fp.json()).toEqual({ error: "Error: D1 query timed out", step: "fingerprint" });
  });

  it("removes older builds only for the admin, and never on a request it cannot read", async () => {
    const path = "/admin/export-nightly/remove";
    const post = (body: string, headers = {}) => ({ method: "POST", headers, body });
    expect((await app.request(path, post("{}"), e())).status).toBe(401);
    for (const [body, why] of [
      ["", "JSON object"],
      ["[]", "JSON object"],
      ['{"dates":["2026-12-16"],"aply":true}', "unknown field: aply"],
      ['{"dates":["latest"],"apply":true}', "calendar date"],
      ['{"dates":["2026-12-16"],"apply":true}', "latest.json names no build"],
    ] as const) {
      const res = await app.request(path, post(body, AUTH), e());
      expect(res.status).toBe(400);
      expect(await res.text()).toContain(why);
    }
    expect((await app.request(path, post("{}", AUTH), e(true))).status).toBe(503);
  });

  it("answers 503 when the bucket is not bound", async () => {
    const x = e(true);
    expect((await app.request("/admin/export-nightly/status", { headers: AUTH }, x)).status).toBe(
      503,
    );
    expect(
      (await app.request("/admin/export-nightly/run", { method: "POST", headers: AUTH }, x)).status,
    ).toBe(503);
  });
});
