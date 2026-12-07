// Opioid settlement payments (migration 0031). Mounted under /admin by routes/admin.ts, so the
// admin key guards every route here. Writes only src_opioid_payments and
// src_opioid_state_payments (core/src/opioid-payments.ts); GET /status is read-only. Each raw
// file (one per OPIOID_SOURCES entry) is stored by POST /admin/sources/<source>/snapshot;
// scripts/load-opioid-payments.mjs --source <source> shapes it.
import { Hono } from "hono";
import {
  MAX_OPIOID_UPSERT_ROWS,
  OpioidInputError,
  opioidPaymentsStatus,
  upsertOpioidPayments,
  upsertOpioidStatePayments,
  validateOpioidPaymentRow,
  validateOpioidStatePaymentRow,
} from "@gap-map/core";
import { createLogger } from "@open-data-works/logger";
import type { Context } from "hono";
import type { Env } from "../index.js";

const log = createLogger({ service: "gap-map-api" });
const opioidPayments = new Hono<{ Bindings: Env }>();

// GET /admin/opioid-payments/status — per snapshot: rows, recipients matched / ambiguous /
// unmatched, money by amount kind; state dashboard snapshots; the recipients not linked.
opioidPayments.get("/status", async (c) => c.json(await opioidPaymentsStatus(c.env.GAPMAP_DB)));

async function readBody(
  c: Context<{ Bindings: Env }>,
): Promise<{ snapshotId: unknown; rows: unknown }> {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    body = null;
  }
  const b = typeof body === "object" && body !== null ? (body as Record<string, unknown>) : {};
  return { snapshotId: b["snapshot_id"], rows: b["rows"] };
}

function badShape(snapshotId: unknown, rows: unknown): string | null {
  if (!Number.isInteger(snapshotId) || !Array.isArray(rows)) {
    return "snapshot_id (integer) and rows (array) are required";
  }
  if (rows.length > MAX_OPIOID_UPSERT_ROWS)
    return `at most ${MAX_OPIOID_UPSERT_ROWS} rows per request`;
  return null;
}

// POST /admin/opioid-payments/upsert {snapshot_id, rows[]} — recipient rows shaped from a
// snapshot of a recipients source. Every row is validated before anything is written; each
// recipient is matched to a government of the source's state on the way in.
opioidPayments.post("/upsert", async (c) => {
  const { snapshotId, rows } = await readBody(c);
  const bad = badShape(snapshotId, rows);
  if (bad) return c.json({ error: bad }, 400);
  try {
    const valid = (rows as unknown[]).map(validateOpioidPaymentRow);
    const result = await upsertOpioidPayments(c.env.GAPMAP_DB, snapshotId as number, valid);
    log.info("opioid payments upsert", {
      snapshot_id: snapshotId,
      ...result,
      count: result.upserted,
    });
    return c.json({ ok: true, ...result });
  } catch (err) {
    if (err instanceof OpioidInputError) return c.json({ error: err.message }, 400);
    throw err;
  }
});

// POST /admin/opioid-payments/state-upsert {snapshot_id, rows[]} — state rows shaped from a
// snapshot of a national administrator dashboard.
opioidPayments.post("/state-upsert", async (c) => {
  const { snapshotId, rows } = await readBody(c);
  const bad = badShape(snapshotId, rows);
  if (bad) return c.json({ error: bad }, 400);
  try {
    const valid = (rows as unknown[]).map(validateOpioidStatePaymentRow);
    const result = await upsertOpioidStatePayments(c.env.GAPMAP_DB, snapshotId as number, valid);
    log.info("opioid state payments upsert", { snapshot_id: snapshotId, count: result.upserted });
    return c.json({ ok: true, ...result });
  } catch (err) {
    if (err instanceof OpioidInputError) return c.json({ error: err.message }, 400);
    throw err;
  }
});

export default opioidPayments;
