// Lane B (layer 2): where each civic essential lives on each found website. Mounted under
// /admin by routes/admin.ts, so the admin key guards every route here. Writes only lane B's
// tables (core/src/essentials-crawl.ts); reads layer 1.
import { Hono } from "hono";
import {
  ESSENTIAL_CATEGORIES,
  MAX_BLOCKED_LIST,
  essentialsBlocked,
  essentialsQueue,
  essentialsResearchQueue,
  essentialsStatus,
  heldLocations,
  locationsOnHost,
  parseHostQuery,
  MAX_ESSENTIALS_QUEUE,
  MAX_ESSENTIALS_RESEARCH,
  MAX_ESSENTIALS_RESEARCH_QUEUE,
  MAX_STANDARD_QUEUE,
  MAX_STANDARD_REPORTS,
  parseStandardChecks,
  recordStandardChecks,
  standardCheckQueue,
  parseEssentialsResearch,
  recordEssentialsResearch,
  MAX_VERIFY_QUEUE,
  parseCrawlReports,
  parseRecrawl,
  parseRequeue,
  parseStaleSweep,
  parseVerifyReports,
  proposeCountyElections,
  MAX_REDETECT_GOVERNMENTS,
  redetectRejected,
  requestRecrawl,
  requeueLocations,
  supersedeStaleEssentials,
  readStoredLocation,
  recordCrawls,
  recordVerifications,
  MAX_REJUDGE_LOCATIONS,
  rejudgeWalledVendorLocations,
  ownerPortalLocations,
  rejectLocations,
  releaseHeldLocations,
  verifyQueue,
} from "@gap-map/core";
import { createLogger } from "@open-data-works/logger";
import type { Env } from "../index.js";

const log = createLogger({ service: "gap-map-api" });
const essentials = new Hono<{ Bindings: Env }>();

const STATE_RE = /^[A-Z]{2}$/;

// GET /admin/essentials/status — layer 2's scoreboard: per state and category, how many governments
// with a found website are found / pending / unreadable / rejected / blocked / not crawled yet,
// by count and population (scripts/essentials-status.mjs).
essentials.get("/status", async (c) => c.json(await essentialsStatus(c.env.GAPMAP_DB)));

// GET /admin/essentials/queue?limit=50&offset=0&state=OH&order=random&retry=partial|recrawl — found websites not yet
// crawled for their current candidate, most populous first (≤ MAX_ESSENTIALS_QUEUE per page);
// retry=partial: sites whose crawls were all partial/unreachable; retry=recrawl: sites an admin
// asked to crawl again (POST /recrawl).
essentials.get("/queue", async (c) => {
  const state = c.req.query("state")?.toUpperCase() ?? null;
  if (state !== null && !STATE_RE.test(state))
    return c.json({ error: "state must be a USPS code" }, 400);
  const limit = Number.parseInt(c.req.query("limit") ?? "50", 10) || 50;
  const offset = Number.parseInt(c.req.query("offset") ?? "0", 10) || 0;
  const items = await essentialsQueue(c.env.GAPMAP_DB, {
    limit: Math.min(limit, MAX_ESSENTIALS_QUEUE),
    offset,
    state,
    random: c.req.query("order") === "random",
    retryPartial: c.req.query("retry") === "partial",
    recrawl: c.req.query("retry") === "recrawl",
  });
  return c.json({ items });
});

// POST /admin/essentials/crawls {via, reports: [{government_id, website_candidate_id,
// site_access, crawled_at, pages: [{url, final_url, status, body}], sitemap_urls}]} — store the
// pages raw in R2 and record pending locations and crawl absences (scripts/essentials-crawl.mjs).
essentials.post("/crawls", async (c) => {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    body = null;
  }
  const parsed = parseCrawlReports(body);
  if (!parsed.ok) return c.json({ error: parsed.error }, 400);
  const summary = await recordCrawls(c.env.GAPMAP_DB, c.env.SOURCES, parsed.reports, parsed.via);
  log.info("essentials crawls recorded", { via: parsed.via, ...summary, count: summary.crawls });
  return c.json(summary);
});

// GET /admin/essentials/verify-queue?limit=100&state=OH&category=meetings — pending locations of
// the websites lane A currently stands behind, most populous first (≤ MAX_VERIFY_QUEUE).
// slow_sites=1: only the pages essentials-verify.mjs --slow-sites opens.
essentials.get("/verify-queue", async (c) => {
  const state = c.req.query("state")?.toUpperCase() ?? null;
  if (state !== null && !STATE_RE.test(state))
    return c.json({ error: "state must be a USPS code" }, 400);
  const category = c.req.query("category") ?? null;
  if (category !== null && !(ESSENTIAL_CATEGORIES as readonly string[]).includes(category))
    return c.json({ error: `category must be one of ${ESSENTIAL_CATEGORIES.join(", ")}` }, 400);
  const limit = Number.parseInt(c.req.query("limit") ?? "100", 10) || 100;
  const items = await verifyQueue(c.env.GAPMAP_DB, {
    limit: Math.min(limit, MAX_VERIFY_QUEUE),
    slowSites: c.req.query("slow_sites") === "1",
    state,
    category,
  });
  return c.json({ items });
});

// GET /admin/essentials/locations?host=legistar.com&verdict=confirmed&after_id=0&limit=500 —
// read-only: the locations on a host or its subdomains, in id order, for an audit after a rule
// change (≤ MAX_HOST_LOCATIONS per page; repeat with after_id = next until next is null).
essentials.get("/locations", async (c) => {
  const parsed = parseHostQuery(c.req.query());
  if (!parsed.ok) return c.json({ error: parsed.error }, 400);
  return c.json(await locationsOnHost(c.env.GAPMAP_DB, parsed));
});

// POST /admin/essentials/verify {via, reports: [{location_id, access, fetched_at, status,
// final_url, content_type, body}]} — store each target page raw in R2, check its content against
// the category and record confirmed / rejected / unreadable (scripts/essentials-verify.mjs).
essentials.post("/verify", async (c) => {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    body = null;
  }
  const parsed = parseVerifyReports(body);
  if (!parsed.ok) return c.json({ error: parsed.error }, 400);
  const summary = await recordVerifications(
    c.env.GAPMAP_DB,
    c.env.SOURCES,
    parsed.reports,
    parsed.via,
  );
  log.info("essentials verified", { via: parsed.via, ...summary, count: summary.checked });
  return c.json(summary);
});

// GET /admin/essentials/stored-pages/<location id> — one civic page as its last checks stored it:
// the page its verdict rests on and the last page a check called a block (each cut to
// MAX_VERIFY_PAGE_CHARS, null when none is kept). Reads only; page text is never logged.
essentials.get("/stored-pages/:id", async (c) => {
  const id = c.req.param("id");
  if (!/^\d{1,12}$/.test(id)) return c.json({ error: "id must be a location id" }, 400);
  const found = await readStoredLocation(c.env.GAPMAP_DB, c.env.SOURCES, Number(id));
  if (found === null) return c.json({ error: "no such location" }, 404);
  return c.json(found);
});

// POST /admin/essentials/requeue {reason, location_ids} — send judged locations back to pending so
// the next verification re-judges them (rules changed); logged, never hand-written SQL.
essentials.post("/requeue", async (c) => {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    body = null;
  }
  const parsed = parseRequeue(body);
  if (!parsed.ok) return c.json({ error: parsed.error }, 400);
  const summary = await requeueLocations(c.env.GAPMAP_DB, parsed.locationIds, parsed.reason);
  log.info("essentials requeued", { reason: parsed.reason, ...summary, count: summary.requeued });
  return c.json(summary);
});

// POST /admin/essentials/recrawl {reason, government_ids} — put already-crawled websites back in
// the crawl queue (GET /queue?retry=recrawl) after a crawl-scope or crawler fix; their earlier crawl
// absences are superseded (kept, renamed, no longer counted). Logged as flow essentials_recrawl
// (scripts/essentials-recrawl.mjs).
essentials.post("/recrawl", async (c) => {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    body = null;
  }
  const parsed = parseRecrawl(body);
  if (!parsed.ok) return c.json({ error: parsed.error }, 400);
  const summary = await requestRecrawl(c.env.GAPMAP_DB, parsed.governmentIds, parsed.reason);
  log.info("essentials recrawl requested", {
    reason: parsed.reason,
    ...summary,
    count: summary.requested,
  });
  return c.json(summary);
});

// POST /admin/essentials/stale {reason, limit?} — rows keyed to a website lane A has withdrawn or
// replaced are set `stale` (kept, logged as flow essentials_stale, counted nowhere); stale rows
// whose website is current again are re-derived. Paged: repeat while `more`
// (scripts/essentials-stale.mjs; essentials-wave.mjs runs it first).
essentials.post("/stale", async (c) => {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    body = null;
  }
  const parsed = parseStaleSweep(body);
  if (!parsed.ok) return c.json({ error: parsed.error }, 400);
  const summary = await supersedeStaleEssentials(c.env.GAPMAP_DB, parsed);
  log.info("essentials stale sweep", {
    reason: parsed.reason,
    ...summary,
    count: summary.stale_cells,
  });
  return c.json(summary);
});

// POST /admin/essentials/reject {reason, location_ids} — an audit found a judged location wrong:
// set it rejected (kept, logged as flow essentials_reject) so it stops counting.
essentials.post("/reject", async (c) => {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    body = null;
  }
  const parsed = parseRequeue(body);
  if (!parsed.ok) return c.json({ error: parsed.error }, 400);
  const summary = await rejectLocations(c.env.GAPMAP_DB, parsed.locationIds, parsed.reason);
  log.info("essentials rejected", { reason: parsed.reason, ...summary, count: summary.rejected });
  return c.json(summary);
});

// GET /admin/essentials/held?after_id=0&limit=200 — read-only: locations the wrong-government
// guard held (unreadable, other_government) for a person to review, with the guard's signal
// (scripts/essentials-requeue.mjs --list-held). Repeat with after_id = next until next is null.
essentials.get("/held", async (c) => {
  const afterId = Number(c.req.query("after_id") ?? "0");
  const limit = Number(c.req.query("limit") ?? "200");
  if (!Number.isInteger(afterId) || afterId < 0 || !Number.isInteger(limit) || limit < 1)
    return c.json({ error: "after_id and limit must be non-negative integers" }, 400);
  return c.json(await heldLocations(c.env.GAPMAP_DB, { afterId, limit }));
});

// GET /admin/essentials/owner-portals?after=ID — read-only: confirmed links on a town's page that are
// the portal of the government whose site holds it (core/src/essentials-owner-portal.ts), for
// scripts/essentials-requeue.mjs --list-owner-portals. Repeat with after = next until next is null.
essentials.get("/owner-portals", async (c) => {
  const after = c.req.query("after") ?? "";
  if (!/^\d*$/.test(after)) return c.json({ error: "after must be a government id" }, 400);
  return c.json(await ownerPortalLocations(c.env.GAPMAP_DB, c.env.SOURCES, after));
});

// POST /admin/essentials/release {reason, location_ids} — a person read a held page and found it
// the government's own: confirm it (logged as flow essentials_review, never held again).
essentials.post("/release", async (c) => {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    body = null;
  }
  const parsed = parseRequeue(body);
  if (!parsed.ok) return c.json({ error: parsed.error }, 400);
  const summary = await releaseHeldLocations(c.env.GAPMAP_DB, parsed.locationIds, parsed.reason);
  log.info("essentials held released", {
    reason: parsed.reason,
    ...summary,
    count: summary.released,
  });
  return c.json(summary);
});

// POST /admin/essentials/rejudge-walled {reason, after_id?, limit?, dry_run?} — confirm the locations
// stuck unreadable behind a code/records vendor's wall when the government's own site links to a portal
// that names it, on a page our crawl stored (core/src/essentials-verify.ts). Paged: repeat with the returned `next` until null.
essentials.post("/rejudge-walled", async (c) => {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    body = null;
  }
  const b = typeof body === "object" && body !== null ? (body as Record<string, unknown>) : {};
  const reason = b["reason"];
  const afterId = b["after_id"] ?? 0;
  const limit = b["limit"] ?? MAX_REJUDGE_LOCATIONS;
  if (typeof reason !== "string" || !/^[a-z0-9][a-z0-9_:.-]{0,79}$/.test(reason))
    return c.json({ error: "reason (short slug) is required" }, 400);
  if (!Number.isInteger(afterId) || !Number.isInteger(limit))
    return c.json({ error: "after_id and limit must be integers" }, 400);
  const out = await rejudgeWalledVendorLocations(c.env.GAPMAP_DB, c.env.SOURCES, {
    afterId: afterId as number,
    limit: limit as number,
    reason,
    dryRun: b["dry_run"] === true,
  });
  log.info("essentials rejudged (walled vendors)", { reason, ...out, count: out.confirmed });
  return c.json(out);
});

// GET /admin/essentials/blocked?category=meetings&state=OH&limit=100&offset=0 — governments whose
// crawl met a bot wall or robots.txt and have nothing found for the category, most populous first
// (≤ MAX_BLOCKED_LIST per page), each with the website_candidate_id research entries quote: the
// worklist for off-wall research (scripts/essentials-research.mjs blocked). Reads only.
essentials.get("/blocked", async (c) => {
  const state = c.req.query("state")?.toUpperCase() ?? null;
  if (state !== null && !STATE_RE.test(state))
    return c.json({ error: "state must be a USPS code" }, 400);
  const category = c.req.query("category") ?? "";
  if (!(ESSENTIAL_CATEGORIES as readonly string[]).includes(category))
    return c.json({ error: `category must be one of ${ESSENTIAL_CATEGORIES.join(", ")}` }, 400);
  const limit = Number.parseInt(c.req.query("limit") ?? "100", 10) || 100;
  const offset = Number.parseInt(c.req.query("offset") ?? "0", 10) || 0;
  const items = await essentialsBlocked(c.env.GAPMAP_DB, {
    category,
    state,
    limit: Math.min(limit, MAX_BLOCKED_LIST),
    offset,
  });
  return c.json({ items });
});

// GET /admin/essentials/research-queue?limit=25&offset=0&state=OH&category=budget_finance — the
// governments whose crawl found nothing for a category and nobody has researched it yet, most
// populous first, each with its open categories (≤ MAX_ESSENTIALS_RESEARCH_QUEUE per page;
// scripts/essentials-research.mjs).
essentials.get("/research-queue", async (c) => {
  const state = c.req.query("state")?.toUpperCase() ?? null;
  if (state !== null && !STATE_RE.test(state))
    return c.json({ error: "state must be a USPS code" }, 400);
  const category = c.req.query("category") ?? null;
  if (category !== null && !(ESSENTIAL_CATEGORIES as readonly string[]).includes(category))
    return c.json({ error: `category must be one of ${ESSENTIAL_CATEGORIES.join(", ")}` }, 400);
  const limit = Number.parseInt(c.req.query("limit") ?? "25", 10) || 25;
  const offset = Number.parseInt(c.req.query("offset") ?? "0", 10) || 0;
  const items = await essentialsResearchQueue(c.env.GAPMAP_DB, {
    limit: Math.min(limit, MAX_ESSENTIALS_RESEARCH_QUEUE),
    offset,
    state,
    category,
  });
  return c.json({ items });
});

// POST /admin/essentials/research {session, source?, items: [{government_id,
// website_candidate_id, category, url, evidence[], note?}], none: [{government_id,
// website_candidate_id, category, queries[], note}]} — store the results file raw as an
// essentials_research snapshot; a "none" becomes a research absence (with the crawl's, a proven
// absence), a found page a pending location for verification; every entry is logged.
essentials.post("/research", async (c) => {
  const raw = await c.req.text();
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return c.json({ error: "body must be JSON" }, 400);
  }
  const parsed = parseEssentialsResearch(body);
  if (!parsed.ok) return c.json({ error: parsed.error, max_items: MAX_ESSENTIALS_RESEARCH }, 400);
  const result = await recordEssentialsResearch(c.env.GAPMAP_DB, c.env.SOURCES, parsed.value, raw);
  log.info("essentials research recorded", {
    snapshot_id: result.snapshotId,
    duplicate_file: result.duplicate,
    ...result.counts,
    count: parsed.value.items.length + parsed.value.none.length,
  });
  return c.json(result);
});

// GET /admin/essentials/standard-queue?state=OH&after=<government id>&limit=50 — the governments
// with a pair the standard check is for (core/src/essentials-standard.ts), by government id after
// the cursor (≤ MAX_STANDARD_QUEUE per page), each with its open categories and the URLs
// verification already rejected (scripts/essentials-standard-check.mjs).
essentials.get("/standard-queue", async (c) => {
  const state = c.req.query("state")?.toUpperCase() ?? null;
  if (state !== null && !STATE_RE.test(state))
    return c.json({ error: "state must be a USPS code" }, 400);
  const after = c.req.query("after") ?? null;
  if (after !== null && !/^[0-9A-Za-z]{1,20}$/.test(after))
    return c.json({ error: "after must be a government id" }, 400);
  const limit = Number.parseInt(c.req.query("limit") ?? "50", 10) || 50;
  const items = await standardCheckQueue(c.env.GAPMAP_DB, {
    state,
    after,
    limit: Math.min(limit, MAX_STANDARD_QUEUE),
  });
  return c.json({ items, next: items.length > 0 ? items[items.length - 1]!.id : null });
});

// POST /admin/essentials/standard-check {version, via, reports: [{government_id,
// website_candidate_id, checked_at, outcome, categories: [{category, find, steps}]}]} — store the
// report file raw as an essentials_standard_check snapshot; a find becomes a pending location for
// verification, a complete check with no find a standard_check absence (the pair is then
// not_found); every pair is logged.
essentials.post("/standard-check", async (c) => {
  const raw = await c.req.text();
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return c.json({ error: "body must be JSON" }, 400);
  }
  const parsed = parseStandardChecks(body);
  if (!parsed.ok) return c.json({ error: parsed.error, max_reports: MAX_STANDARD_REPORTS }, 400);
  const result = await recordStandardChecks(c.env.GAPMAP_DB, c.env.SOURCES, parsed.value, raw);
  log.info("essentials standard check recorded", {
    snapshot_id: result.snapshotId,
    duplicate_file: result.duplicate,
    ...result.counts,
    count: parsed.value.reports.length,
  });
  return c.json(result);
});

// POST /admin/essentials/county-elections {reason, after_id?, limit?} — propose a county's confirmed
// elections office page for the towns in it whose own site, read in full, offers none, in states where
// counties run elections (core/src/essentials-county.ts). Proposals are pending: verify judges them.
// Paged by government id: repeat with the returned `next` until null.
essentials.post("/county-elections", async (c) => {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    body = null;
  }
  const b = typeof body === "object" && body !== null ? (body as Record<string, unknown>) : {};
  const reason = b["reason"];
  const afterId = b["after_id"] ?? "";
  const limit = b["limit"] ?? 50;
  if (typeof reason !== "string" || !/^[a-z0-9][a-z0-9_:.-]{0,79}$/.test(reason))
    return c.json({ error: "reason (short slug) is required" }, 400);
  if (typeof afterId !== "string" || afterId.length > 32 || !Number.isInteger(limit))
    return c.json({ error: "after_id must be a government id string and limit an integer" }, 400);
  const out = await proposeCountyElections(c.env.GAPMAP_DB, {
    afterId,
    limit: limit as number,
    reason,
  });
  log.info("essentials county elections proposed", { reason, ...out, count: out.proposed });
  return c.json(out);
});

// POST /admin/essentials/redetect {reason, after_id?, limit?, dry_run?} — for categories whose every
// proposal on the current website was rejected, re-read the crawl's stored pages (R2, no fetch) and
// propose the next-best page (core/src/essentials-redetect.ts). Proposals are pending: verify judges
// them. dry_run returns what it would propose and writes nothing. Paged by government id: repeat
// with the returned `next` until null.
essentials.post("/redetect", async (c) => {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    body = null;
  }
  const b = typeof body === "object" && body !== null ? (body as Record<string, unknown>) : {};
  const reason = b["reason"];
  const afterId = b["after_id"] ?? "";
  const limit = b["limit"] ?? MAX_REDETECT_GOVERNMENTS;
  const dryRun = b["dry_run"] ?? false;
  if (typeof reason !== "string" || !/^[a-z0-9][a-z0-9_:.-]{0,79}$/.test(reason))
    return c.json({ error: "reason (short slug) is required" }, 400);
  if (
    typeof afterId !== "string" ||
    afterId.length > 32 ||
    !Number.isInteger(limit) ||
    typeof dryRun !== "boolean"
  )
    return c.json(
      {
        error: "after_id must be a government id string, limit an integer, dry_run a boolean",
        max_limit: MAX_REDETECT_GOVERNMENTS,
      },
      400,
    );
  const out = await redetectRejected(c.env.GAPMAP_DB, c.env.SOURCES, {
    afterId,
    limit: limit as number,
    reason,
    dryRun,
  });
  log.info("essentials redetect", {
    reason,
    dry_run: dryRun,
    checked: out.checked,
    proposed: out.proposed,
    exhausted: out.exhausted,
    no_pages: out.no_pages,
    count: out.proposed,
  });
  return c.json(out);
});

export default essentials;
