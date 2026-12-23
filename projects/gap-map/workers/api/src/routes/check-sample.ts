// The seeded draw of an accuracy check (core/src/check-harness.ts; Desk task odw-v-check-harness).
// Mounted under /admin by routes/admin.ts, so the admin key guards it. Read-only: runs one fixed
// frame query per check type with the check's seeded key; no caller-supplied SQL, at most
// MAX_CHECK_SAMPLE rows. scripts/check-harness.mjs draw calls it, so no session pastes D1 output.
import { Hono } from "hono";
import {
  CHECK_TYPE_SPECS,
  checkSampleProblems,
  checkSampleSql,
  seedKeyText,
  type CheckRow,
  type CheckSampleQuery,
} from "@gap-map/core";
import { createLogger } from "@open-data-works/logger";
import type { Env } from "../index.js";

const log = createLogger({ service: "gap-map-api" });
const checkSample = new Hono<{ Bindings: Env }>();

const intOrRaw = (v: string | undefined): unknown =>
  v === undefined ? undefined : /^\d{1,10}$/.test(v) ? Number(v) : v;

// GET /admin/check-sample?type=websites|essentials|agenda_items|packet_minutes&seed=YYYYMMDD&n=80
//     [&category=<essential category>] [&platform=legistar]
// GET /admin/check-sample?type=meeting_sources|meetings&seed=&n=&platform=<meeting platform>
//     &since=<ISO UTC time: sources first loaded since then>
checkSample.get("/", async (c) => {
  const q = {
    type: c.req.query("type"),
    seed: intOrRaw(c.req.query("seed")),
    n: intOrRaw(c.req.query("n")),
    category: c.req.query("category"),
    platform: c.req.query("platform"),
    since: c.req.query("since"),
  };
  const problems = checkSampleProblems(q);
  if (problems.length) return c.json({ error: problems.join("; ") }, 400);
  const query = q as CheckSampleQuery;
  const { sql, binds } = checkSampleSql(query);
  const rows = (
    await c.env.GAPMAP_DB.prepare(sql)
      .bind(...binds)
      .all<CheckRow>()
  ).results;
  const spec = CHECK_TYPE_SPECS[query.type];
  log.info("check sample drawn", {
    check_type: query.type,
    seed: query.seed,
    count: rows.length,
  });
  return c.json({
    type: query.type,
    seed: query.seed,
    n: query.n,
    ...(query.category ? { category: query.category } : {}),
    ...(query.platform ? { platform: query.platform } : {}),
    ...(query.since ? { since: query.since } : {}),
    key: seedKeyText(spec.key, spec.keyId, query.seed),
    frame: spec.frame,
    drawn_at: new Date().toISOString(),
    rows,
  });
});

export default checkSample;
