// Census Building Permits Survey (migration 0030). Mounted under /admin by routes/admin.ts, so
// the admin key guards every route here. Writes only source_snapshots, R2 (civic-sources) and
// src_census_bps (core/src/census-bps.ts); GET /status is read-only.
// scripts/load-census-bps.mjs drives a load: snapshot, then upsert in batches, then status.
import { Hono } from "hono";
import {
  BpsInputError,
  MAX_BPS_UPSERT_ROWS,
  censusBpsSnapshotFile,
  censusBpsStatus,
  isD1Overloaded,
  storeCensusBpsSnapshot,
  upsertCensusBps,
  validateBpsRow,
  type BpsRow,
} from "@gap-map/core";
import { createLogger } from "@open-data-works/logger";
import type { Env } from "../index.js";

const log = createLogger({ service: "gap-map-api" });
const censusBps = new Hono<{ Bindings: Env }>();

async function readBody(req: Request): Promise<Record<string, unknown>> {
  try {
    const body: unknown = await req.json();
    return typeof body === "object" && body !== null && !Array.isArray(body)
      ? (body as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

/** D1 overload (7429) → 503 so the loader backs off and retries; anything else is rethrown. */
function overloaded(err: unknown) {
  return isD1Overloaded(err)
    ? new Response(JSON.stringify({ error: "D1 overloaded (7429); retry after a pause" }), {
        status: 503,
        headers: { "Content-Type": "application/json", "Retry-After": "10" },
      })
    : null;
}

// GET /admin/census-bps/status?period=2025&unmatched=25 — rows and join counts per loaded file,
// coverage of active governments (count and population) for one place-file period (default: the
// newest annual), and the unmatched place rows with the most units. Read-only.
censusBps.get("/status", async (c) => {
  const period = c.req.query("period");
  if (period !== undefined && !/^\d{4}(-\d{2})?$/.test(period)) {
    return c.json({ error: "period must be YYYY or YYYY-MM" }, 400);
  }
  const unmatched = Number.parseInt(c.req.query("unmatched") ?? "25", 10);
  return c.json(
    await censusBpsStatus(c.env.GAPMAP_DB, {
      ...(period ? { period } : {}),
      unmatchedLimit: Number.isNaN(unmatched) ? 25 : unmatched,
    }),
  );
});

// POST /admin/census-bps/snapshot {file: "so2025a.txt"} — download that BPS file from census.gov,
// store it raw in R2 and register it (an unchanged re-download returns the existing snapshot,
// duplicate: true). Only file names core's bpsFile() knows are accepted.
censusBps.post("/snapshot", async (c) => {
  const body = await readBody(c.req.raw);
  const file = body["file"];
  if (typeof file !== "string") return c.json({ error: "file (string) is required" }, 400);
  try {
    const snap = await storeCensusBpsSnapshot(c.env.GAPMAP_DB, c.env.SOURCES, file);
    log.info("census bps snapshot", {
      file,
      snapshot_id: snap.snapshotId,
      duplicate: snap.duplicate,
      bytes: snap.bytes,
    });
    return c.json(snap);
  } catch (err) {
    if (err instanceof BpsInputError) return c.json({ error: err.message }, 400);
    log.error("census bps snapshot failed", { file, error: err, error_kind: "source_fetch" });
    return c.json({ error: String(err) }, 502);
  }
});

// POST /admin/census-bps/upsert {snapshot_id, rows[]} — rows parsed from that snapshot's file
// (period and place/county level are read from the snapshot, not the body). Every row is
// validated before anything is written; re-posting a row replaces it.
censusBps.post("/upsert", async (c) => {
  const b = await readBody(c.req.raw);
  const snapshotId = b["snapshot_id"];
  const rawRows = b["rows"];
  if (!Number.isInteger(snapshotId) || !Array.isArray(rawRows)) {
    return c.json({ error: "snapshot_id (integer) and rows (array) are required" }, 400);
  }
  if (rawRows.length > MAX_BPS_UPSERT_ROWS) {
    return c.json({ error: `at most ${MAX_BPS_UPSERT_ROWS} rows per request` }, 400);
  }
  try {
    const file = await censusBpsSnapshotFile(c.env.GAPMAP_DB, snapshotId as number);
    const rows: BpsRow[] = (rawRows as unknown[]).map((r) => validateBpsRow(r, file));
    const result = await upsertCensusBps(c.env.GAPMAP_DB, snapshotId as number, file, rows);
    log.info("census bps upsert", {
      snapshot_id: snapshotId,
      file: file.filename,
      ...result,
      count: result.upserted,
    });
    return c.json({ ok: true, ...result });
  } catch (err) {
    if (err instanceof BpsInputError) return c.json({ error: err.message }, 400);
    const busy = overloaded(err);
    if (busy) {
      log.warn("census bps upsert: D1 overloaded", {
        snapshot_id: snapshotId,
        error: err,
        error_kind: "rate_limited",
      });
      return busy;
    }
    throw err;
  }
});

export default censusBps;
