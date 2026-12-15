// Dissolution pre-check (core/src/dissolution-precheck.ts). Mounted under /admin by
// routes/admin.ts, so the admin key guards every route. POST /snapshot writes only
// source_snapshots and R2; POST /match is read-only. Nothing here records a dissolution:
// that stays scripts/dissolve.mjs, after a person looks at the list.
import { Hono } from "hono";
import {
  BasInputError,
  basEntityKind,
  deletedEntities,
  matchDeletedEntities,
  storeBasSnapshot,
  type BasChange,
} from "@gap-map/core";
import { createLogger } from "@open-data-works/logger";
import type { Env } from "../index.js";

const log = createLogger({ service: "gap-map-api" });
const precheck = new Hono<{ Bindings: Env }>();

/** Most deleted entities one /match call takes (a year has a few dozen). */
export const MAX_PRECHECK_CHANGES = 500;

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

const text = (v: unknown, max = 200): string | null =>
  typeof v === "string" && v.length <= max ? v : null;

/** One posted change, checked field by field; null when it is not a usable deleted entity. */
function readChange(raw: unknown): BasChange | null {
  if (typeof raw !== "object" || raw === null) return null;
  const r = raw as Record<string, unknown>;
  const basId = text(r["basId"], 11);
  const name = text(r["name"]);
  const fipsCode = text(r["fipsCode"], 5);
  const countyFips = text(r["countyFips"], 3);
  const stateFips = text(r["stateFips"], 2);
  if (!basId || !/^\d{11}$/.test(basId) || !basEntityKind(basId)) return null;
  if (!name || !fipsCode || !/^\d{5}$/.test(fipsCode)) return null;
  if (countyFips === null || !/^(\d{3})?$/.test(countyFips)) return null;
  if (!stateFips || !/^\d{2}$/.test(stateFips)) return null;
  const date = text(r["effectiveDate"], 10);
  const keying = r["keyingYear"];
  return {
    basId,
    name,
    fipsCode,
    countyFips,
    countyName: text(r["countyName"]) ?? "",
    action: text(r["action"], 2) ?? "",
    authorizationType: text(r["authorizationType"], 2) ?? "",
    effectiveNumber: text(r["effectiveNumber"]) ?? "",
    effectiveDate: date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : null,
    keyingYear: Number.isInteger(keying) ? (keying as number) : null,
    stateUsps: text(r["stateUsps"], 2) ?? "",
    stateFips,
    certFlag: text(r["certFlag"], 2) ?? "",
  };
}

// POST /admin/dissolution-precheck/snapshot {year: 2024} — download that BAS boundary-change file
// from census.gov, store it raw in R2 and register it (an unchanged re-download returns the
// existing snapshot, duplicate: true). Only years core's basFile() knows are accepted.
precheck.post("/snapshot", async (c) => {
  const body = await readBody(c.req.raw);
  const year = body["year"];
  if (typeof year !== "number") return c.json({ error: "year (number) is required" }, 400);
  try {
    const snap = await storeBasSnapshot(c.env.GAPMAP_DB, c.env.SOURCES, year);
    log.info("bas snapshot", { year, snapshot_id: snap.snapshotId, duplicate: snap.duplicate });
    return c.json(snap);
  } catch (err) {
    if (err instanceof BasInputError) return c.json({ error: err.message }, 400);
    log.error("bas snapshot failed", { year, error: err, error_kind: "source_fetch" });
    return c.json({ error: String(err) }, 502);
  }
});

// POST /admin/dissolution-precheck/match {changes: [BasChange...]} — the deleted entities among
// them (action X on a place or subdivision), matched to ACTIVE governments on FIPS. Read-only.
precheck.post("/match", async (c) => {
  const body = await readBody(c.req.raw);
  const raw = body["changes"];
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_PRECHECK_CHANGES) {
    return c.json({ error: `changes must be an array of 1-${MAX_PRECHECK_CHANGES}` }, 400);
  }
  const changes: BasChange[] = [];
  for (const [i, r] of raw.entries()) {
    const change = readChange(r);
    if (!change) return c.json({ error: `changes[${i}] is not a valid BAS change` }, 400);
    changes.push(change);
  }
  const result = await matchDeletedEntities(c.env.GAPMAP_DB, deletedEntities(changes));
  log.info("bas match", { count: changes.length, hits: result.hits.length });
  return c.json(result);
});

export default precheck;
