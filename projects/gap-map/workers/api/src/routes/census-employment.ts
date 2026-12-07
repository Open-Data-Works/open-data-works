// Census of Governments employment and payroll (migration 0029). Mounted under /admin by
// routes/admin.ts, so the admin key guards every route here. Writes only src_census_employment
// (core/src/census-employment.ts); GET /status is read-only. Each raw file (one per
// CENSUS_EMPLOYMENT_SOURCES entry) is stored by POST /admin/sources/<source>/snapshot;
// scripts/load-census-employment.mjs --source <source> shapes it.
import { Hono } from "hono";
import {
  EmploymentInputError,
  MAX_EMPLOYMENT_UPSERT_ROWS,
  censusEmploymentStatus,
  upsertCensusEmployment,
  validateEmploymentRow,
  type EmploymentRow,
} from "@gap-map/core";
import { createLogger } from "@open-data-works/logger";
import type { Env } from "../index.js";

const log = createLogger({ service: "gap-map-api" });
const censusEmployment = new Hono<{ Bindings: Env }>();

// GET /admin/census-employment/status — per-snapshot rows, units and join counts, how the unit
// totals (function 000) are flagged (reported, imputed, unflagged), coverage of active
// governments by count and population, and Census's disclaimer. Read-only.
censusEmployment.get("/status", async (c) => c.json(await censusEmploymentStatus(c.env.GAPMAP_DB)));

// POST /admin/census-employment/upsert {snapshot_id, rows[]} — rows shaped from a snapshot of a
// CENSUS_EMPLOYMENT_SOURCES entry. Every row is validated before anything is written.
censusEmployment.post("/upsert", async (c) => {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    body = null;
  }
  const b = typeof body === "object" && body !== null ? (body as Record<string, unknown>) : {};
  const snapshotId = b["snapshot_id"];
  const rawRows = b["rows"];
  if (!Number.isInteger(snapshotId) || !Array.isArray(rawRows)) {
    return c.json({ error: "snapshot_id (integer) and rows (array) are required" }, 400);
  }
  if (rawRows.length > MAX_EMPLOYMENT_UPSERT_ROWS) {
    return c.json({ error: `at most ${MAX_EMPLOYMENT_UPSERT_ROWS} rows per request` }, 400);
  }
  try {
    const rows: EmploymentRow[] = (rawRows as unknown[]).map(validateEmploymentRow);
    const result = await upsertCensusEmployment(c.env.GAPMAP_DB, snapshotId as number, rows);
    log.info("census employment upsert", {
      snapshot_id: snapshotId,
      ...result,
      count: result.upserted,
    });
    return c.json({ ok: true, ...result });
  } catch (err) {
    if (err instanceof EmploymentInputError) return c.json({ error: err.message }, 400);
    throw err;
  }
});

export default censusEmployment;
