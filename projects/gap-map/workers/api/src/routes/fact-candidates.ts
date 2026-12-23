// Daily fact video candidates (Desk task odw-daily-fact-video). Mounted under /admin by
// routes/admin.ts, so the admin key guards it. Read-only: runs core's fixed fact queries
// (core/src/fact-finder.ts FACT_QUERIES) with their guards and returns each fact with its SQL and
// source snapshots, plus the rejected candidates and why. No caller-supplied SQL; only its own run
// marker is written: findFacts keeps to a quarter of D1's time, which holds for one run at a time.
// scripts/fact-video.mjs renders the facts into review videos.
import { Hono } from "hono";
import {
  FACT_KINDS,
  RUN_MARKER_REFRESH_MINUTES,
  endRunMarker,
  findFacts,
  holdRunMarker,
  isFactKind,
  type FactKind,
} from "@gap-map/core";
import { createLogger } from "@open-data-works/logger";
import type { Env } from "../index.js";

const log = createLogger({ service: "gap-map-api" });
const wait = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
const factCandidates = new Hono<{ Bindings: Env }>();

/** The run goes on, or its answer goes out: the marker is then refreshed next time, or expires. */
const notMarked = (error: unknown) =>
  log.warn("fact run marker not written", { error_kind: "db", error });

// GET /admin/fact-candidates?kinds=a,b&as_of=YYYY-MM-DD — kinds default to all (FACT_KINDS).
// 409 while another run is on: one that was cut off frees itself after RUN_MARKER_EXPIRY_MINUTES.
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
  const db = c.env.GAPMAP_DB;
  const run = { runId: crypto.randomUUID(), script: "fact-candidates" };
  const { held, holder, expiryMinutes } = await holdRunMarker(db, run, new Date(), "facts");
  if (!held) {
    return c.json(
      {
        error:
          `another fact run is on since ${holder.since}, last seen ${holder.lastSeen}: wait for it ` +
          `(one that was cut off frees itself ${expiryMinutes} minutes after it was last seen)`,
      },
      409,
    );
  }
  let seen = Date.now();
  const result = await findFacts(db, {
    ...(kinds ? { kinds } : {}),
    ...(asOf ? { asOf } : {}),
    sleep: async (ms) => {
      await wait(ms);
      if (Date.now() - seen < RUN_MARKER_REFRESH_MINUTES * 60_000) return;
      seen = Date.now();
      await holdRunMarker(db, run, new Date(), "facts").catch(notMarked);
    },
  }).finally(() => endRunMarker(db, run.runId, new Date(), "facts").catch(notMarked));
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
