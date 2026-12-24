// Officials roster (lane B, migration 0027; docs/research/officials-roster/README.md). Mounted under
// /admin by routes/admin.ts, so the admin key guards every route. POST /load links stored roll-call
// names to officials (core/src/officials.ts): it reads only stored votes and their raw answers, never
// a platform, and writes only officials, official_vendor_ids and official_vote_names.
//
// Step 3 (core/src/official-terms.ts): GET /legistar-clients lists the clients to read; POST
// /roster-answer stores one Legistar /bodies or /officerecords answer page raw (R2 +
// source_snapshots) and accepts only the URL legistarRosterUrl builds, whose $select names no
// contact field, refusing any answer row with another field; POST /terms shapes official_terms
// for one client from its stored pages (dry run by default). scripts/officials-terms.mjs drives
// them.
//
// Roster pages (core/src/roster-pages.ts): POST /roster-page stores a government's reviewed council
// page raw (only the URL in core ROSTER_PAGES, on its accepted website); POST /roster-terms shapes
// roster_page terms for the officials the stored page names (dry run by default).
// scripts/officials-roster-pages.mjs drives them.
//
// POST /verify (core/src/official-verify.ts) marks an official verified only where a stated
// governing term covers every one of their vote dates; reads D1 only, dry run by default.
import { Hono } from "hono";
import {
  MAX_OFFICIALS_LOAD_PAGE,
  MAX_OFFICIALS_VERIFY_PAGE,
  OFFICIALS_LOAD_PHASES,
  RosterInputError,
  RosterPageInputError,
  isOfficialsLoadPhase,
  legistarRosterClients,
  loadOfficials,
  parseRosterAnswerPost,
  parseRosterPagePost,
  shapeLegistarTerms,
  shapeRosterPageTerms,
  storeRosterAnswer,
  storeRosterPage,
  verifyOfficials,
} from "@gap-map/core";
import { createLogger } from "@open-data-works/logger";
import type { Env } from "../index.js";

const log = createLogger({ service: "gap-map-api" });
const officials = new Hono<{ Bindings: Env }>();

// POST /admin/officials/load {phase, after_id?, limit?, dry_run?} — one page of the load (core
// loadOfficials). phase is one of OFFICIALS_LOAD_PHASES; each has its own cursor: repeat with
// after_id = nextAfterId until it is null. ≤ MAX_OFFICIALS_LOAD_PAGE units a call. dry_run
// defaults to true: counts and review examples, writes nothing. Re-running a page changes nothing;
// run each Legistar phase twice (reviewAwaitingId: surname-only names a later page can link).
officials.post("/load", async (c) => {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    raw = {};
  }
  const b =
    typeof raw === "object" && raw !== null && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};
  const phase = b["phase"];
  if (!isOfficialsLoadPhase(phase))
    return c.json({ error: `phase must be one of ${OFFICIALS_LOAD_PHASES.join(", ")}` }, 400);
  const afterId = b["after_id"] ?? 0;
  const limit = b["limit"] ?? MAX_OFFICIALS_LOAD_PAGE;
  const dryRun = b["dry_run"] ?? true;
  if (
    !Number.isSafeInteger(afterId) ||
    (afterId as number) < 0 ||
    !Number.isSafeInteger(limit) ||
    (limit as number) < 1
  )
    return c.json({ error: "after_id ≥ 0 and limit ≥ 1 must be integers" }, 400);
  if (typeof dryRun !== "boolean") return c.json({ error: "dry_run must be a boolean" }, 400);
  const out = await loadOfficials(c.env.GAPMAP_DB, c.env.SOURCES, {
    phase,
    afterId: afterId as number,
    limit: limit as number,
    dryRun,
  });
  log.info("officials load", {
    phase,
    dry_run: dryRun,
    scanned: out.scanned,
    names: out.names,
    officials_created: out.officialsCreated,
    vendor_ids_added: out.vendorIdsAdded,
    review: out.byRule.review,
    unreadable: out.unreadable,
    count: out.voteNamesWritten,
  });
  return c.json(out);
});

// GET /admin/officials/legistar-clients — every Legistar client the meetings index reads, with the
// governments it serves. ?open=1 leaves out those that may not be asked now. Read-only.
officials.get("/legistar-clients", async (c) => {
  const clients = await legistarRosterClients(
    c.env.GAPMAP_DB,
    c.req.query("open") === "1" ? { openAt: new Date() } : {},
  );
  return c.json({ clients });
});

// POST /admin/officials/roster-answer {client, kind: bodies|officerecords, skip, url, content_type,
// body} — one raw answer page, stored byte for byte. url must equal core legistarRosterUrl(client,
// kind, skip) exactly (its fixed $select names no email, phone, address, fax or URL field); a row
// with any field outside that $select is refused and nothing is stored.
officials.post("/roster-answer", async (c) => {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    raw = null;
  }
  try {
    const input = parseRosterAnswerPost(raw);
    const out = await storeRosterAnswer(c.env.GAPMAP_DB, c.env.SOURCES, input);
    log.info("roster answer stored", {
      tenant: input.client,
      kind: input.kind,
      snapshotId: out.snapshotId,
      duplicate: out.duplicate,
      count: out.rows,
    });
    return c.json(out);
  } catch (err) {
    if (err instanceof RosterInputError) {
      log.warn("roster answer refused", { reason: err.message, error_kind: "roster_refused" });
      return c.json({ error: err.message }, err.status);
    }
    throw err;
  }
});

// POST /admin/officials/terms {client, dry_run?} — official_terms for one client from its latest
// stored pages (core shapeLegistarTerms): no request to Legistar. dry_run defaults to true.
officials.post("/terms", async (c) => {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    raw = {};
  }
  const b =
    typeof raw === "object" && raw !== null && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};
  const client = b["client"];
  const dryRun = b["dry_run"] ?? true;
  if (typeof client !== "string") return c.json({ error: "client is required" }, 400);
  if (typeof dryRun !== "boolean") return c.json({ error: "dry_run must be a boolean" }, 400);
  try {
    const out = await shapeLegistarTerms(c.env.GAPMAP_DB, c.env.SOURCES, { client, dryRun });
    log.info("official terms shaped", {
      tenant: client,
      dry_run: dryRun,
      status: out.status,
      records: out.records,
      linked: out.linked,
      officials_created: out.officialsCreated,
      count: out.termsInserted + out.termsUpdated,
    });
    // A reviewed governing body (core governing-bodies.ts) its stored answer no longer supports.
    if (out.reviewedMismatches.length > 0) {
      log.warn("reviewed governing body not applied", {
        tenant: client,
        error_kind: "integrity",
        count: out.reviewedMismatches.length,
        mismatches: out.reviewedMismatches,
      });
    }
    return c.json(out);
  } catch (err) {
    if (err instanceof RosterInputError) return c.json({ error: err.message }, err.status);
    throw err;
  }
});

// POST /admin/officials/roster-page {government_id, url, content_type, body} — one council page,
// stored byte for byte. url must equal the government's core ROSTER_PAGES url (a reviewed page)
// and lie on its accepted website; nothing is shaped here.
officials.post("/roster-page", async (c) => {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    raw = null;
  }
  try {
    const input = parseRosterPagePost(raw);
    const out = await storeRosterPage(c.env.GAPMAP_DB, c.env.SOURCES, input);
    log.info("roster page stored", {
      gov_unit_id: input.governmentId,
      snapshotId: out.snapshotId,
      duplicate: out.duplicate,
      bytes: out.bytes,
    });
    return c.json(out);
  } catch (err) {
    if (err instanceof RosterPageInputError) {
      log.warn("roster page refused", { reason: err.message, error_kind: "roster_refused" });
      return c.json({ error: err.message }, err.status);
    }
    throw err;
  }
});

// POST /admin/officials/roster-terms {government_id, dry_run?} — roster_page terms from the
// government's latest stored page (core shapeRosterPageTerms): no request to the site, never a new
// official. dry_run defaults to true.
officials.post("/roster-terms", async (c) => {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    raw = {};
  }
  const b =
    typeof raw === "object" && raw !== null && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};
  const governmentId = b["government_id"];
  const dryRun = b["dry_run"] ?? true;
  if (typeof governmentId !== "string") return c.json({ error: "government_id is required" }, 400);
  if (typeof dryRun !== "boolean") return c.json({ error: "dry_run must be a boolean" }, 400);
  try {
    const out = await shapeRosterPageTerms(c.env.GAPMAP_DB, c.env.SOURCES, governmentId, {
      dryRun,
    });
    log.info("roster page terms shaped", {
      gov_unit_id: governmentId,
      dry_run: dryRun,
      status: out.status,
      listed: out.listed,
      count: out.termsInserted + out.termsUpdated,
    });
    return c.json(out);
  } catch (err) {
    if (err instanceof RosterPageInputError) return c.json({ error: err.message }, err.status);
    throw err;
  }
});

// POST /admin/officials/verify {after_government_id?, limit?, dry_run?} — one page of governments
// (core verifyOfficials): officials.status observed ↔ verified and official_terms.verified_at, from
// stored terms and votes only. Repeat with after_government_id = nextAfterGovernmentId until it is
// null. ≤ MAX_OFFICIALS_VERIFY_PAGE governments a call. dry_run defaults to true.
officials.post("/verify", async (c) => {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    raw = {};
  }
  const b =
    typeof raw === "object" && raw !== null && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};
  const after = b["after_government_id"] ?? "";
  const limit = b["limit"] ?? MAX_OFFICIALS_VERIFY_PAGE;
  const dryRun = b["dry_run"] ?? true;
  if (typeof after !== "string" || after.length > 64)
    return c.json({ error: "after_government_id must be a government id" }, 400);
  if (
    !Number.isSafeInteger(limit) ||
    (limit as number) < 1 ||
    (limit as number) > MAX_OFFICIALS_VERIFY_PAGE
  )
    return c.json(
      { error: `limit must be an integer from 1 to ${MAX_OFFICIALS_VERIFY_PAGE}` },
      400,
    );
  if (typeof dryRun !== "boolean") return c.json({ error: "dry_run must be a boolean" }, 400);
  const out = await verifyOfficials(c.env.GAPMAP_DB, {
    afterGovernmentId: after,
    limit: limit as number,
    dryRun,
  });
  log.info("officials verified", {
    dry_run: dryRun,
    governments: out.governments,
    verified: out.byOutcome.verified,
    newly_verified: out.newlyVerified,
    unverified: out.unverified,
    count: out.officials,
  });
  return c.json(out);
});

export default officials;
