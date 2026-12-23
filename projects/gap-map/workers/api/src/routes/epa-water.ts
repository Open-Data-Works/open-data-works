// EPA drinking water systems (migration 0028; core/src/epa-water.ts). Mounted under /admin by
// routes/admin.ts, so the admin key guards every route here. Writes only src_epa_water_systems;
// the GETs are read-only. The raw zip is stored through /admin/research-archive (source
// epa_sdwa); scripts/load-epa-water.mjs shapes and matches it, then posts the rows here.
import { Hono } from "hono";
import {
  MAX_WATER_UPSERT_ROWS,
  WaterInputError,
  listMatchGovernments,
  upsertWaterSystems,
  validateWaterRow,
  waterStatus,
  type WaterSystemRow,
} from "@gap-map/core";
import { createLogger } from "@open-data-works/logger";
import type { Env } from "../index.js";

const log = createLogger({ service: "gap-map-api" });
const epaWater = new Hono<{ Bindings: Env }>();

// GET /admin/epa-water/status — the newest loaded snapshot's rows by match reason, and the
// active governments with at least one joined system, by count and population. Read-only.
epaWater.get("/status", async (c) => c.json(await waterStatus(c.env.GAPMAP_DB)));

// GET /admin/epa-water/governments?state=OH — the state's active governments with the fields the
// matcher reads (id, name, gov_type, state, fips_county, population). Read-only.
epaWater.get("/governments", async (c) => {
  const state = (c.req.query("state") ?? "").toUpperCase();
  try {
    return c.json({ governments: await listMatchGovernments(c.env.GAPMAP_DB, state) });
  } catch (err) {
    if (err instanceof WaterInputError) return c.json({ error: err.message }, 400);
    throw err;
  }
});

// POST /admin/epa-water/upsert {snapshot_id, as_of, rows[]} — rows shaped from an epa_sdwa snapshot
// that runs to the quarter ending `as_of`; refused until EPA_WATER_AS_OF has the file (no rows: only
// that check). Every row is validated before anything is written.
epaWater.post("/upsert", async (c) => {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    body = null;
  }
  const b = typeof body === "object" && body !== null ? (body as Record<string, unknown>) : {};
  const snapshotId = b["snapshot_id"];
  const asOf = b["as_of"];
  const rawRows = b["rows"];
  if (!Number.isInteger(snapshotId) || typeof asOf !== "string" || !Array.isArray(rawRows)) {
    return c.json(
      { error: "snapshot_id (integer), as_of (YYYY-MM-DD) and rows (array) are required" },
      400,
    );
  }
  if (rawRows.length > MAX_WATER_UPSERT_ROWS) {
    return c.json({ error: `at most ${MAX_WATER_UPSERT_ROWS} rows per request` }, 400);
  }
  try {
    const rows: WaterSystemRow[] = (rawRows as unknown[]).map(validateWaterRow);
    const result = await upsertWaterSystems(c.env.GAPMAP_DB, snapshotId as number, asOf, rows);
    log.info("epa water upsert", { snapshot_id: snapshotId, ...result, count: result.upserted });
    return c.json({ ok: true, ...result });
  } catch (err) {
    if (err instanceof WaterInputError) return c.json({ error: err.message }, 400);
    throw err;
  }
});

export default epaWater;
