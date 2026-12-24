import { Hono } from "hono";
import { createLogger } from "@open-data-works/logger";
import {
  REPORTS_DAILY_CAP,
  REPORTS_PUBLIC_LIMIT,
  REPORT_BODY_MAX_BYTES,
  REPORT_KINDS,
  REPORT_KIND_LABELS,
  REPORT_STATUS_LABELS,
  USER_REPORT_STATUSES,
  REPORT_OPEN_STATUSES,
  adminReports,
  isD1Exporting,
  parseReport,
  parseReportUpdate,
  publicReports,
  recordReport,
  reportsOnDay,
  reportsSummary,
  updateReport,
  type UserReportStatus,
} from "@gap-map/core";
import type { Env } from "../index.js";
import { publicLimit } from "../middleware/public-limit.js";
import { readCapped } from "./events.js";
import { GOVERNMENT_ID_RE } from "./public.js";

const log = createLogger({ service: "gap-map-api" });

/**
 * Reports from the public site (Desk ruling odw-reports-and-sources-2026-12-20; rules in
 * core/src/reports.ts). POST files one; GET is the public view (status and response times, never
 * the reporter's note or link). The admin routes (list, change status) are mounted under /admin.
 *
 * Limits per client per minute: filing 5, reading 60. At most REPORTS_DAILY_CAP filed per day.
 */
export const REPORTS_PER_MINUTE = 5;
export const REPORTS_READ_PER_MINUTE = 60;
/** The daily-cap count is re-read at most this often per isolate. */
export const REPORTS_CAP_CHECK_MS = 60_000;

let cap: { at: number; day: string; count: number } | null = null;
export function resetReportsCap(): void {
  cap = null;
}

const reportsRoute = new Hono<{ Bindings: Env }>();

/**
 * POST /v1/reports: JSON `{ government_id, section, kind, note?, url? }`, at most 4 KiB. 202 when
 * received (also for a filled honeypot, which stores nothing); 400 bad body, 404 unknown
 * government, 413 too large, 429 too fast, 503 past the day's cap.
 */
reportsRoute.post("/", publicLimit("reports", REPORTS_PER_MINUTE, "REPORTS_LIMITER"), async (c) => {
  const declared = Number(c.req.header("content-length") ?? "0");
  if (declared > REPORT_BODY_MAX_BYTES) return c.json({ error: "Too large." }, 413);
  const text = await readCapped(c.req.raw.body, REPORT_BODY_MAX_BYTES);
  if (text === null) return c.json({ error: "Too large." }, 413);
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return c.json({ error: "Expected JSON." }, 400);
  }
  const parsed = parseReport(body);
  if (!parsed.ok) return c.json({ error: parsed.error }, 400);
  if (parsed.honeypot) {
    log.info("report dropped: honeypot filled", { error_kind: "report_honeypot", count: 1 });
    return c.json({ status: "received" }, 202);
  }
  const now = new Date();
  const day = now.toISOString().slice(0, 10);
  try {
    if (!cap || cap.day !== day || now.getTime() - cap.at > REPORTS_CAP_CHECK_MS)
      cap = { at: now.getTime(), day, count: await reportsOnDay(c.env.GAPMAP_DB, day) };
    if (cap.count >= REPORTS_DAILY_CAP) {
      log.warn("report refused: daily cap reached", {
        error_kind: "reports_cap",
        count: cap.count,
      });
      return c.json({ error: "We have had many reports today. Please try again tomorrow." }, 503);
    }
    const stored = await recordReport(c.env.GAPMAP_DB, parsed.report, now);
    if (!stored.ok && stored.error === "daily_cap") {
      cap.count = REPORTS_DAILY_CAP;
      log.warn("report refused: daily cap reached", { error_kind: "reports_cap", count: 1 });
      return c.json({ error: "We have had many reports today. Please try again tomorrow." }, 503);
    }
    if (!stored.ok) return c.json({ error: "Government not found." }, 404);
    cap.count++;
    log.info("report filed", {
      report_id: stored.id,
      government_id: parsed.report.governmentId,
      section: parsed.report.section,
      kind: parsed.report.kind,
      count: 1,
    });
    return c.json({ status: "received" }, 202);
  } catch (err) {
    if (isD1Exporting(err)) throw err; // onError says to come back in a few minutes
    log.error("report not stored", { error: err, error_kind: "db" });
    return c.json({ error: "Could not save the report. Try again shortly." }, 500);
  }
});

/**
 * GET /v1/reports[?government=<id>][&limit=n]: the public view. Counts by status, the median days
 * to first response and to resolution over the last 90 days, and the reports newest first, each
 * with its status, response times and our public note. Labels come with it so the page never
 * hard-codes the vocabularies.
 */
reportsRoute.get(
  "/",
  // Its own count (the isolate limiter), so a town page's two reads do not halve the page limit.
  publicLimit("reports-read", REPORTS_READ_PER_MINUTE),
  async (c) => {
    const g = c.req.query("government");
    if (g !== undefined && !GOVERNMENT_ID_RE.test(g))
      return c.json({ error: "Government not found." }, 404);
    const limit = Number.parseInt(c.req.query("limit") ?? "", 10);
    const db = c.env.GAPMAP_DB;
    const [summary, reports] = await Promise.all([
      reportsSummary(db, new Date(), { governmentId: g ?? null }),
      publicReports(db, {
        governmentId: g ?? null,
        limit: Number.isFinite(limit) ? limit : REPORTS_PUBLIC_LIMIT,
      }),
    ]);
    c.header("Cache-Control", "public, max-age=60");
    return c.json({
      summary,
      reports,
      labels: {
        kinds: REPORT_KINDS.map((k) => ({ key: k, label: REPORT_KIND_LABELS[k] })),
        statuses: USER_REPORT_STATUSES.map((s) => ({
          key: s,
          label: REPORT_STATUS_LABELS[s],
          open: REPORT_OPEN_STATUSES.includes(s),
        })),
      },
    });
  },
);

export default reportsRoute;

// ── Admin (mounted at /admin/reports, behind the admin key) ──────────────────────────────────

export const adminReportsRoute = new Hono<{ Bindings: Env }>();

/** GET /admin/reports[?status=new|triaged|...|open][&limit=n]: oldest first, with note and url. */
adminReportsRoute.get("/", async (c) => {
  const status = c.req.query("status");
  if (
    status !== undefined &&
    status !== "open" &&
    !(USER_REPORT_STATUSES as readonly string[]).includes(status)
  )
    return c.json(
      { error: `status must be open or one of: ${USER_REPORT_STATUSES.join(", ")}.` },
      400,
    );
  const limit = Number.parseInt(c.req.query("limit") ?? "", 10);
  const reports = await adminReports(c.env.GAPMAP_DB, {
    status: (status as UserReportStatus | "open" | undefined) ?? null,
    ...(Number.isFinite(limit) ? { limit } : {}),
  });
  return c.json({ reports });
});

/** POST /admin/reports/:id `{ status?, public_note? }`: change a report; the change is logged. */
adminReportsRoute.post("/:id", async (c) => {
  const id = Number(c.req.param("id"));
  if (!Number.isInteger(id) || id < 1) return c.json({ error: "Report not found." }, 404);
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "Expected JSON." }, 400);
  }
  const parsed = parseReportUpdate(body);
  if (!parsed.ok) return c.json({ error: parsed.error }, 400);
  const report = await updateReport(c.env.GAPMAP_DB, id, parsed.update);
  if (!report) return c.json({ error: "Report not found." }, 404);
  log.info("report updated", { report_id: id, status: report.status, count: 1 });
  return c.json({ report });
});
