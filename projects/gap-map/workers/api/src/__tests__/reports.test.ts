import { beforeEach, describe, expect, it, vi } from "vitest";

const core = vi.hoisted(() => ({
  recordReport: vi.fn(),
  reportsOnDay: vi.fn(),
  publicReports: vi.fn(),
  reportsSummary: vi.fn(),
  adminReports: vi.fn(),
  updateReport: vi.fn(),
}));
vi.mock("@gap-map/core", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  ...core,
}));

import {
  REPORTS_DAILY_CAP,
  REPORT_BODY_MAX_BYTES,
  REPORT_HONEYPOT_FIELD,
  REPORT_KINDS,
  USER_REPORT_STATUSES,
} from "@gap-map/core";
import { app, type Env } from "../index.js";
import { resetPublicLimits } from "../middleware/public-limit.js";
import { REPORTS_PER_MINUTE, resetReportsCap } from "../routes/reports.js";
import { TEST_ADMIN_KEY, TEST_ADMIN_KEY_SHA256 } from "./admin-key.js";

const env = {
  GAPMAP_DB: {} as D1Database,
  SOURCES: {} as R2Bucket,
  ADMIN_KEY_SHA256: TEST_ADMIN_KEY_SHA256,
} satisfies Env;

const good = { government_id: "194122", section: "meetings", kind: "missing", note: "x" };
const post = (body: unknown, ip = "1.1.1.1", raw = false) =>
  app.request(
    "/v1/reports",
    {
      method: "POST",
      headers: { "content-type": "application/json", "cf-connecting-ip": ip },
      body: raw ? (body as string) : JSON.stringify(body),
    },
    env,
  );
const get = (path: string, ip = "1.1.1.1") =>
  app.request(path, { headers: { "cf-connecting-ip": ip } }, env);
const admin = (path: string, init: RequestInit = {}) =>
  app.request(
    path,
    {
      ...init,
      headers: {
        Authorization: `Bearer ${TEST_ADMIN_KEY}`,
        "content-type": "application/json",
        ...(init.headers as Record<string, string> | undefined),
      },
    },
    env,
  );

beforeEach(() => {
  resetPublicLimits();
  resetReportsCap();
  vi.resetAllMocks();
  core.reportsOnDay.mockResolvedValue(0);
  core.recordReport.mockResolvedValue({ ok: true, id: 7 });
});

describe("POST /v1/reports", () => {
  it("stores a valid report and answers 202 with nothing about it", async () => {
    const res = await post(good);
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ status: "received" });
    expect(core.recordReport).toHaveBeenCalledWith(
      env.GAPMAP_DB,
      { governmentId: "194122", section: "meetings", kind: "missing", note: "x", url: null },
      expect.any(Date),
    );
  });

  it("answers a filled honeypot like a success and stores nothing", async () => {
    const res = await post({ ...good, [REPORT_HONEYPOT_FIELD]: "bot" });
    expect(res.status).toBe(202);
    expect(core.recordReport).not.toHaveBeenCalled();
  });

  it.each([
    [{ ...good, kind: "spam" }, 400],
    [{ ...good, url: "javascript:alert(1)" }, 400],
    [{ ...good, section: "nope" }, 400],
    ["not json", 400],
  ])("refuses %j", async (body, status) => {
    const res = await post(body, "1.1.1.1", typeof body === "string");
    expect(res.status).toBe(status);
    expect(core.recordReport).not.toHaveBeenCalled();
  });

  it("refuses a body over the size cap", async () => {
    const res = await post({ ...good, note: "x".repeat(REPORT_BODY_MAX_BYTES) });
    expect(res.status).toBe(413);
    expect(core.recordReport).not.toHaveBeenCalled();
  });

  it("answers 404 for a government that does not exist", async () => {
    core.recordReport.mockResolvedValue({ ok: false, error: "unknown_government" });
    expect((await post(good)).status).toBe(404);
  });

  it("rate-limits per client", async () => {
    for (let i = 0; i < REPORTS_PER_MINUTE; i++) expect((await post(good)).status).toBe(202);
    const res = await post(good);
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBeTruthy();
    expect((await post(good, "2.2.2.2")).status).toBe(202);
  });

  it("stops at the day's cap", async () => {
    core.reportsOnDay.mockResolvedValue(REPORTS_DAILY_CAP);
    expect((await post(good)).status).toBe(503);
    expect(core.recordReport).not.toHaveBeenCalled();
  });

  it("answers 503 when the insert itself finds the day's cap reached (other isolates filed)", async () => {
    core.recordReport.mockResolvedValue({ ok: false, error: "daily_cap" });
    expect((await post(good)).status).toBe(503);
    // The cached count now knows: the next filing is refused before the database.
    expect((await post(good, "3.3.3.3")).status).toBe(503);
    expect(core.recordReport).toHaveBeenCalledTimes(1);
  });

  it("answers 500 and stores nothing more when the database fails", async () => {
    core.recordReport.mockRejectedValue(new Error("D1 down"));
    const res = await post(good);
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "Could not save the report. Try again shortly." });
  });

  it("says to come back in a few minutes during the backup", async () => {
    core.recordReport.mockRejectedValue(
      new Error("D1_ERROR: Currently processing a long-running export."),
    );
    const res = await post(good);
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ error_kind: "db_exporting" });
  });

  it("only accepts POST and GET", async () => {
    const res = await app.request("/v1/reports", { method: "DELETE" }, env);
    expect(res.status).toBe(404);
  });
});

describe("GET /v1/reports", () => {
  it("returns the summary, the list and the labels, for one government or all", async () => {
    core.reportsSummary.mockResolvedValue({ total: 1 });
    core.publicReports.mockResolvedValue([{ id: 1 }]);
    const res = await get("/v1/reports?government=194122&limit=10");
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toContain("max-age=60");
    const body = await res.json<{
      summary: unknown;
      reports: unknown[];
      labels: { kinds: { key: string }[]; statuses: { key: string; open: boolean }[] };
    }>();
    expect(body.summary).toEqual({ total: 1 });
    expect(body.labels.kinds.map((k) => k.key)).toEqual([...REPORT_KINDS]);
    expect(body.labels.statuses.map((k) => k.key)).toEqual([...USER_REPORT_STATUSES]);
    expect(body.labels.statuses.find((s) => s.key === "fixed")!.open).toBe(false);
    expect(core.publicReports).toHaveBeenCalledWith(env.GAPMAP_DB, {
      governmentId: "194122",
      limit: 10,
    });
    await get("/v1/reports");
    expect(core.publicReports).toHaveBeenLastCalledWith(env.GAPMAP_DB, {
      governmentId: null,
      limit: 50,
    });
  });

  it("refuses a malformed government id", async () => {
    expect((await get("/v1/reports?government=../x")).status).toBe(404);
    expect(core.publicReports).not.toHaveBeenCalled();
  });
});

describe("/admin/reports", () => {
  it("needs the admin key", async () => {
    expect((await get("/admin/reports")).status).toBe(401);
    const res = await app.request(
      "/admin/reports/1",
      { method: "POST", body: JSON.stringify({ status: "fixed" }) },
      env,
    );
    expect(res.status).toBe(401);
    expect(core.updateReport).not.toHaveBeenCalled();
  });

  it("lists by status, or all open", async () => {
    core.adminReports.mockResolvedValue([{ id: 1, note: "private" }]);
    const res = await admin("/admin/reports?status=open&limit=20");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ reports: [{ id: 1, note: "private" }] });
    expect(core.adminReports).toHaveBeenCalledWith(env.GAPMAP_DB, { status: "open", limit: 20 });
    await admin("/admin/reports");
    expect(core.adminReports).toHaveBeenLastCalledWith(env.GAPMAP_DB, { status: null });
    expect((await admin("/admin/reports?status=closed")).status).toBe(400);
  });

  it("changes a status and public note", async () => {
    core.updateReport.mockResolvedValue({ id: 3, status: "fixed" });
    const res = await admin("/admin/reports/3", {
      method: "POST",
      body: JSON.stringify({ status: "fixed", public_note: "Done." }),
    });
    expect(res.status).toBe(200);
    expect(core.updateReport).toHaveBeenCalledWith(env.GAPMAP_DB, 3, {
      status: "fixed",
      public_note: "Done.",
    });
  });

  it("refuses a bad change and an unknown report", async () => {
    expect(
      (await admin("/admin/reports/3", { method: "POST", body: JSON.stringify({ status: "new" }) }))
        .status,
    ).toBe(400);
    expect((await admin("/admin/reports/x", { method: "POST", body: "{}" })).status).toBe(404);
    expect((await admin("/admin/reports/3", { method: "POST", body: "nope" })).status).toBe(400);
    core.updateReport.mockResolvedValue(null);
    expect(
      (
        await admin("/admin/reports/9", {
          method: "POST",
          body: JSON.stringify({ status: "fixed" }),
        })
      ).status,
    ).toBe(404);
  });
});
