// Census of Governments finances (layer 0 depth, migration 0023). Mounted under /admin by
// routes/admin.ts, so the admin key guards every route here. Writes only src_census_finance
// (core/src/census-finance.ts); GET /status is read-only. Each raw file (one per
// CENSUS_FINANCE_SOURCES entry) is stored by POST /admin/sources/<source>/snapshot;
// scripts/load-census-finance.mjs --source <source> shapes it.
import { Hono } from "hono";
import {
  FinanceInputError,
  MAX_FINANCE_UPSERT_ROWS,
  censusFinanceStatus,
  upsertCensusFinance,
  validateFinanceRow,
  type FinanceUnitRow,
} from "@gap-map/core";
import { createLogger } from "@open-data-works/logger";
import type { Env } from "../index.js";

const log = createLogger({ service: "gap-map-api" });
const censusFinance = new Hono<{ Bindings: Env }>();

// GET /admin/census-finance/status — per-snapshot join counts, then coverage by count and
// population taking each government's latest data year: revenue/spending/debt counts, imputed
// share, and Census's caution. Read-only.
censusFinance.get("/status", async (c) => c.json(await censusFinanceStatus(c.env.GAPMAP_DB)));

// POST /admin/census-finance/upsert {snapshot_id, rows[]} — rows shaped from a snapshot of a
// CENSUS_FINANCE_SOURCES entry, each carrying that source's survey year. Every row is validated
// before anything is written.
censusFinance.post("/upsert", async (c) => {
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
  if (rawRows.length > MAX_FINANCE_UPSERT_ROWS) {
    return c.json({ error: `at most ${MAX_FINANCE_UPSERT_ROWS} rows per request` }, 400);
  }
  try {
    const rows: FinanceUnitRow[] = (rawRows as unknown[]).map(validateFinanceRow);
    const result = await upsertCensusFinance(c.env.GAPMAP_DB, snapshotId as number, rows);
    log.info("census finance upsert", {
      snapshot_id: snapshotId,
      ...result,
      count: result.upserted,
    });
    return c.json({ ok: true, ...result });
  } catch (err) {
    if (err instanceof FinanceInputError) return c.json({ error: err.message }, 400);
    throw err;
  }
});

export default censusFinance;
