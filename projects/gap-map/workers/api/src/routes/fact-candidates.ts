// Daily fact video candidates (Desk task odw-daily-fact-video). Mounted under /admin by
// routes/admin.ts, so the admin key guards it. Read-only: runs core's fixed fact queries
// (core/src/fact-finder.ts FACT_QUERIES) with their guards and returns each fact with its SQL and
// source snapshots, plus the rejected candidates and why. No caller-supplied SQL; nothing is
// written. scripts/fact-video.mjs renders the facts into review videos.
import { Hono } from "hono";
import { FACT_KINDS, findFacts, isFactKind, type FactKind } from "@gap-map/core";
import { createLogger } from "@open-data-works/logger";
import type { Env } from "../index.js";

const log = createLogger({ service: "gap-map-api" });
const factCandidates = new Hono<{ Bindings: Env }>();

// GET /admin/fact-candidates?kinds=a,b&as_of=YYYY-MM-DD — kinds default to all (FACT_KINDS).
factCandidates.get("/", async (c) => {
  const kindsParam = c.req.query("kinds");
  let kinds: FactKind[] | undefined;
  if (kindsParam) {
    const asked = kindsParam.split(",").map((k) => k.trim());
    const unknown = asked.filter((k) => !isFactKind(k));
    if (unknown.length > 0) {
      return c.json(
        { error: `unknown kinds: ${unknown.join(", ")}; valid: ${FACT_KINDS.join(", ")}` },
        400,
      );
    }
    kinds = asked.filter(isFactKind);
  }
  const asOf = c.req.query("as_of");
  if (asOf !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(asOf)) {
    return c.json({ error: "as_of must be YYYY-MM-DD" }, 400);
  }
  const result = await findFacts(c.env.GAPMAP_DB, {
    ...(kinds ? { kinds } : {}),
    ...(asOf ? { asOf } : {}),
  });
  log.info("fact candidates", {
    count: result.facts.length,
    rejected: result.rejected.length,
    errors: result.errors.length,
    kinds: kinds?.join(",") ?? "all",
  });
  for (const e of result.errors) {
    log.warn("fact kind failed", { error_kind: "fact_kind_failed", kind: e.kind, error: e.error });
  }
  return c.json(result);
});

export default factCandidates;
