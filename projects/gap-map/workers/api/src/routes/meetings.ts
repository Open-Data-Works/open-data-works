// Meetings index v1 (lane B): meeting sources and the raw listing responses the loader posts.
// Mounted under /admin by routes/admin.ts, so the admin key guards every route here. Writes only
// meeting_sources, meetings and migration 0021's meeting_details / meeting_documents /
// meeting_checks / page_meeting_extractions
// (core/src/meetings.ts) plus the shared snapshot and run logs. GET /status is read-only.
import { Hono } from "hono";
import {
  parseSubpageRead,
  recordSubpageRead,
  parsePlatformRefusal,
  parsePlatformReopen,
  loadClientRefusals,
  parseClientRefusal,
  recordClientRefusal,
  recordPlatformRefusal,
  releaseClients,
  reopenPlatform,
  AGENDA_BUSY_MINUTES,
  AGENDA_ITEMS_FLOW,
  MAX_DUE_SOURCES_PAGE,
  MEETINGS_LOAD_FLOW,
  countLateMeetingSources,
  lastAgendaWrite,
  listDueMeetingSources,
  MAX_MEETING_SOURCES_PAGE,
  MEETING_PLATFORMS,
  MEETING_REFRESH_PAGE,
  MeetingCheckError,
  MeetingInputError,
  isMeetingPlatform,
  isMeetingReshapeField,
  isStateCode,
  listMeetingSources,
  meetingsIndexStatus,
  parseMeetingComplete,
  extractStateMeetingPages,
  MAX_EXTRACTION_LINK_IDS,
  extractionLinks,
  listPageExtractions,
  listUndatedPages,
  parseLinkChecks,
  parseMeetingChecks,
  parsePageExtract,
  rereadWork,
  uncheckedLinks,
  recordLinkChecks,
  withPublishDecisions,
  parseMeetingPost,
  recordMeetingChecks,
  recordMeetingListingComplete,
  recordMeetingFetchFailure,
  recordMeetingSnapshot,
  refreshMeetingSources,
  reshapeMeetings,
  MAX_MEETING_RESHAPE_PAGE,
  MEETING_RESHAPE_FIELDS,
  DocTextError,
  MAX_MEETING_DOCUMENT_BYTES,
  MeetingDocumentError,
  parseDocTexts,
  recordDocTexts,
  storeMeetingDocument,
  PacketMinutesError,
  listPacketMinutesRead,
  recordPacketMinutes,
  GOVERNING_STALE_DAYS,
  MAX_GOVERNING_STALE_DAYS,
  MAX_GOVERNING_STALE_PAGE,
  MAX_REDISCOVERY_QUEUE,
  MAX_STALE_REDISCOVERY_QUEUE,
  REDISCOVERY_SCOPES,
  discoveryTargets,
  isRefreshSince,
  parseDiscoveryCursor,
  MIN_GOVERNING_STALE_DAYS,
  governingStaleness,
  rediscoveryTargets,
} from "@gap-map/core";
import { createLogger } from "@open-data-works/logger";
import type { Env } from "../index.js";

const log = createLogger({ service: "gap-map-api" });
const meetings = new Hono<{ Bindings: Env }>();

async function readBody(req: { json: () => Promise<unknown> }): Promise<unknown> {
  try {
    return await req.json();
  } catch {
    return null;
  }
}

// POST /admin/meetings/sources/refresh {after_id?, limit?, since?} — turn meetings locations
// (layer 2) on supported platforms into meeting sources. Paged: repeat with the returned
// nextAfterId until null. `since` (ISO time) reads only locations confirmed at or after it.
meetings.post("/sources/refresh", async (c) => {
  const raw = await readBody(c.req);
  const b = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
  const afterId = b["after_id"] ?? 0;
  const limit = b["limit"] ?? MEETING_REFRESH_PAGE;
  if (!Number.isInteger(afterId) || !Number.isInteger(limit))
    return c.json({ error: "after_id and limit must be integers" }, 400);
  const since = b["since"];
  if (since !== undefined && !isRefreshSince(since))
    return c.json({ error: "since must be an ISO timestamp (YYYY-MM-DDTHH:MM:SSZ)" }, 400);
  const out = await refreshMeetingSources(c.env.GAPMAP_DB, {
    afterId: afterId as number,
    limit: limit as number,
    ...(since === undefined ? {} : { since }),
  });
  log.info("meeting sources refreshed", { ...out, count: out.changed });
  return c.json(out);
});

// GET /admin/meetings/sources?platform=legistar&state=CO&limit=100&offset=0 — sources to load,
// least recently fetched first (≤ MAX_MEETING_SOURCES_PAGE a page). Page on with offset =
// next_offset until it is null; the order moves as sources load, so read every page first.
meetings.get("/sources", async (c) => {
  const platform = c.req.query("platform") ?? null;
  if (platform !== null && !isMeetingPlatform(platform))
    return c.json({ error: `platform must be one of ${MEETING_PLATFORMS.join(", ")}` }, 400);
  const state = c.req.query("state")?.toUpperCase() ?? null;
  if (state !== null && !isStateCode(state))
    return c.json({ error: "state must be a two-letter USPS code" }, 400);
  const rawOffset = c.req.query("offset") ?? "0";
  if (!/^\d{1,7}$/.test(rawOffset))
    return c.json({ error: "offset must be a non-negative integer" }, 400);
  const offset = Number(rawOffset);
  const limit = Math.min(
    Math.max(Number.parseInt(c.req.query("limit") ?? "100", 10) || 100, 1),
    MAX_MEETING_SOURCES_PAGE,
  );
  const items = await listMeetingSources(c.env.GAPMAP_DB, { platform, state, limit, offset });
  return c.json({ items, next_offset: items.length === limit ? offset + limit : null });
});

// GET /admin/meetings/due[?platform=legistar][&after_id=0] — the sources the daily reload lists
// today, and from which day (core listDueMeetingSources), in id order: page on with after_id =
// next_after_id until it is null, and read every page before loading any.
meetings.get("/due", async (c) => {
  const platform = c.req.query("platform") ?? null;
  if (platform !== null && !isMeetingPlatform(platform))
    return c.json({ error: `platform must be one of ${MEETING_PLATFORMS.join(", ")}` }, 400);
  const after = c.req.query("after_id") ?? "0";
  if (!/^\d{1,10}$/.test(after))
    return c.json({ error: "after_id must be a non-negative integer" }, 400);
  const items = await listDueMeetingSources(c.env.GAPMAP_DB, {
    now: new Date(),
    platform,
    afterId: Number(after),
  });
  const next = items.length === MAX_DUE_SOURCES_PAGE ? items.at(-1)!.id : null;
  return c.json({ items, next_after_id: next });
});

// GET /admin/meetings/late[?platform=legistar] — how many sources are read at all, and how many
// were last read whole RELOAD_LATE_DAYS or more ago, failing ones included.
// `held`: sources that never let us in, in neither number.
meetings.get("/late", async (c) => {
  const platform = c.req.query("platform") ?? null;
  if (platform !== null && !isMeetingPlatform(platform))
    return c.json({ error: `platform must be one of ${MEETING_PLATFORMS.join(", ")}` }, 400);
  return c.json(await countLateMeetingSources(c.env.GAPMAP_DB, { now: new Date(), platform }));
});

// GET /admin/meetings/busy — has a meetings or agenda load written in the last AGENDA_BUSY_MINUTES?
// The daily reload (scripts/meetings-reload.mjs) does not start when one has.
meetings.get("/busy", async (c) => {
  const since = new Date(Date.now() - AGENDA_BUSY_MINUTES * 60_000).toISOString();
  const last = await lastAgendaWrite(c.env.GAPMAP_DB, since, [
    MEETINGS_LOAD_FLOW,
    AGENDA_ITEMS_FLOW,
  ]);
  return c.json({ busy: last !== null, last, minutes: AGENDA_BUSY_MINUTES });
});

// POST /admin/meetings/responses {meeting_source_id, url, content_type, body} — one raw listing
// response: stored in R2 + source_snapshots, then parsed into meetings rows. Or
// {meeting_source_id, url, failure} for a fetch the loader could not make (scripts/meetings-load.mjs).
meetings.post("/responses", async (c) => {
  const parsed = parseMeetingPost(await readBody(c.req));
  if (!parsed.ok) return c.json({ error: parsed.error }, 400);
  try {
    if (parsed.kind === "failure") {
      await recordMeetingFetchFailure(c.env.GAPMAP_DB, parsed.input);
      log.warn("meetings fetch failed", {
        meeting_source_id: parsed.input.meetingSourceId,
        error_kind: "meetings_fetch",
        reason: parsed.input.reason,
      });
      return c.json({ outcome: "fetch_failed" });
    }
    const out = await recordMeetingSnapshot(c.env.GAPMAP_DB, c.env.SOURCES, parsed.input);
    log.info("meetings response recorded", {
      meeting_source_id: parsed.input.meetingSourceId,
      outcome: out.outcome,
      snapshotId: out.snapshotId,
      count: out.inserted + out.updated,
    });
    return c.json(out);
  } catch (err) {
    if (err instanceof MeetingInputError) return c.json({ error: err.message }, 400);
    throw err;
  }
});

// GET /admin/meetings/client-refusals — who may not be asked now on the platform with one host for all
// its clients (core client-refusals.ts): {closed: [{platform, until}], clients: [{platform, client,
// until}], again: [{platform, client}]: open again, refused last time}. Read-only; every loader asks before its first request.
meetings.get("/client-refusals", async (c) =>
  c.json(await loadClientRefusals(c.env.GAPMAP_DB, new Date())),
);

// POST /admin/meetings/client-refusal {platform, client, reason: wall_403, script[, at]} — one of its
// clients refused us: closed to every reader for CLIENT_REFUSAL_DAYS. `at` for one found in the log.
meetings.post("/client-refusal", async (c) => {
  const now = new Date();
  const input = parseClientRefusal(await readBody(c.req), now);
  if ("error" in input) return c.json(input, 400);
  await recordClientRefusal(c.env.GAPMAP_DB, input, now);
  log.warn("a client of a platform refused us", {
    error_kind: "client_refused",
    platform: input.platform,
    tenant: input.client,
    reason: input.reason,
  });
  return c.json({ recorded: true });
});

// POST /admin/meetings/platform-refusal {platform, script, refusals: [{tenant, reason}][,
// passed_on: [tenant]]} — a run
// stopped asking a platform that refused us: one flow_runs row (platform_refusal), no source touched.
meetings.post("/platform-refusal", async (c) => {
  const input = parsePlatformRefusal(await readBody(c.req));
  if ("error" in input) return c.json(input, 400);
  const now = new Date();
  await recordPlatformRefusal(c.env.GAPMAP_DB, input, now);
  await releaseClients(c.env.GAPMAP_DB, input, now);
  log.warn("a platform refused us", {
    error_kind: "platform_refused",
    platform: input.platform,
    count: input.refusals.length,
  });
  return c.json({ recorded: true });
});

// POST /admin/meetings/platform-reopen {platform: legistar, reason} — ends the shared host's closing
// before its date (core reopenPlatform). Only when the principal has decided it, never to retry.
meetings.post("/platform-reopen", async (c) => {
  const input = parsePlatformReopen(await readBody(c.req));
  if ("error" in input) return c.json(input, 400);
  const reopened = await reopenPlatform(c.env.GAPMAP_DB, input, new Date());
  if (reopened) log.warn("a closed platform was reopened", { platform: input.platform });
  return c.json({ reopened });
});

// POST /admin/meetings/complete {meeting_source_id, since, until, loaded_from, loaded_through,
// listed_ids, snapshot_id} — the loader read a source's whole listing: recorded as a complete load
// (flow_runs meetings_complete), and meetings in the window that are not in listed_ids are marked
// withdrawn (meeting_details.withdrawn_at; rows are kept). Legistar, CivicClerk, eScribe only.
// Too many of them are held (the 25% rule). With can_look_up a held CivicClerk or Legistar source answers
// `needs_lookup` and the ids to ask the platform for; posted again with `lookup`, the answers, those
// that answered 404 are marked (core meetings-lookup.ts checks and stores the answers).
meetings.post("/complete", async (c) => {
  const parsed = parseMeetingComplete(await readBody(c.req));
  if (!parsed.ok) return c.json({ error: parsed.error }, 400);
  try {
    const out = await recordMeetingListingComplete(
      c.env.GAPMAP_DB,
      parsed.input,
      new Date(),
      c.env.SOURCES,
    );
    log.info("meetings listing complete", {
      meeting_source_id: parsed.input.meetingSourceId,
      outcome: out.outcome,
      reason: out.reason,
      count: out.withdrawn,
      ...(out.lookedUp === undefined
        ? {}
        : { looked_up: out.lookedUp, open: out.open, kept: out.kept, refused: out.refused }),
    });
    return c.json(out);
  } catch (err) {
    if (err instanceof MeetingInputError) return c.json({ error: err.message }, 400);
    throw err;
  }
});

// POST /admin/meetings/checks {sample, checked_by?, checks: [{meeting_id | extraction_id,
// checked_url, evidence_snapshot_id?, date_ok, time_ok, body_ok, agenda_ok, verdict, note?,
// checked_by?, checked_at?}]} — hand checks of the index against official pages (ADR 0026), ≤
// MAX_MEETING_CHECKS_POST per post. Every target must exist; a target the sample already checked
// is skipped (a retried post is safe). Writes meeting_checks only.
meetings.post("/checks", async (c) => {
  const parsed = parseMeetingChecks(await readBody(c.req));
  if (!parsed.ok) return c.json({ error: parsed.error }, 400);
  try {
    const out = await recordMeetingChecks(c.env.GAPMAP_DB, parsed.input);
    log.info("meeting checks recorded", { ...out, count: out.inserted });
    return c.json(out);
  } catch (err) {
    if (err instanceof MeetingCheckError) return c.json({ error: err.message }, 400);
    throw err;
  }
});

// POST /admin/meetings/extract {state, after_id?, limit?, dry_run?} — the self-hosted extractor
// (ADR 0026 Trial B): one page (≤ MAX_PAGE_EXTRACT_BATCH) of a state's confirmed own-site meetings
// locations, in id order; each page layer-2 verification stored in R2 is registered as a snapshot
// and read into page_meeting_extractions (unpublished). No fetch. Repeat with after_id =
// nextAfterId until null (scripts/meetings-extract.mjs). {location_ids} reads those instead and
// answers each one's new_links. dry_run returns the rows, writes nothing.
meetings.post("/extract", async (c) => {
  const parsed = parsePageExtract(await readBody(c.req));
  if (!parsed.ok) return c.json({ error: parsed.error }, 400);
  const out = await extractStateMeetingPages(c.env.GAPMAP_DB, c.env.SOURCES, parsed.input);
  log.info("meeting pages extracted", {
    state: out.state,
    dry_run: out.dryRun,
    scanned: out.scanned,
    ...out.byOutcome,
    rows: out.rows,
    count: out.inserted,
  });
  return c.json(out);
});

// GET /admin/meetings/extractions?state=CO&after_id=0&limit=500[&version=page-v1][&with_links=1]
// — read-only: a state's self-hosted extraction rows (each location's latest stored copy), in id
// order, for hand checks. Page on with after_id = the last id until fewer than limit come back.
// with_links=1 adds each row's publish decision: its links' latest checks and whether the date +
// links record may be published (core/src/meetings-links.ts publishableMeeting).
meetings.get("/extractions", async (c) => {
  const state = c.req.query("state")?.toUpperCase() ?? null;
  if (!isStateCode(state)) return c.json({ error: "state must be a two-letter USPS code" }, 400);
  const afterId = c.req.query("after_id") ?? "0";
  const limit = c.req.query("limit") ?? "100";
  if (!/^\d{1,10}$/.test(afterId) || !/^\d{1,4}$/.test(limit))
    return c.json({ error: "after_id and limit must be non-negative integers" }, 400);
  const version = c.req.query("version");
  if (version !== undefined && !/^[a-z0-9.-]{1,40}$/.test(version))
    return c.json({ error: "version must look like page-v1" }, 400);
  const withLinks = c.req.query("with_links");
  if (withLinks !== undefined && withLinks !== "1" && withLinks !== "0")
    return c.json({ error: "with_links must be 1 or 0" }, 400);
  const items = await listPageExtractions(c.env.GAPMAP_DB, {
    state,
    version,
    afterId: Number(afterId),
    limit: Number(limit),
  });
  if (withLinks === "1") {
    return c.json({ items: await withPublishDecisions(c.env.GAPMAP_DB, items) });
  }
  return c.json({ items });
});

// GET /admin/meetings/reread — read-only: the own-site meetings pages to send back to verification
// now and those whose new copy is not read yet (scripts/meetings-page-reread.mjs).
meetings.get("/reread", async (c) => c.json(await rereadWork(c.env.GAPMAP_DB)));

// GET /admin/meetings/unchecked-links?gov=&id=0 — read-only: the links that keep current rows from
// showing because no check of them is recorded, or only an old one, government after government. Page
// on with gov and id = next until it is null (scripts/meetings-page-reread.mjs).
meetings.get("/unchecked-links", async (c) => {
  const gov = c.req.query("gov") ?? "";
  const id = c.req.query("id") ?? "0";
  if (!/^[0-9A-Za-z_-]{0,40}$/.test(gov) || !/^\d{1,10}$/.test(id))
    return c.json({ error: "gov and id must be those of the last page's next" }, 400);
  return c.json(await uncheckedLinks(c.env.GAPMAP_DB, { gov, id: Number(id) }));
});

// GET /admin/meetings/undated-pages?state=CO&after_id=0&limit=500 — read-only: own-site meetings
// pages the current extractor found no dated meeting on (scripts/meetings-subpages.mjs reads one
// step below them). Page on with after_id = the last location_id until fewer than limit come back.
meetings.get("/undated-pages", async (c) => {
  const state = c.req.query("state")?.toUpperCase() ?? null;
  if (!isStateCode(state)) return c.json({ error: "state must be a two-letter USPS code" }, 400);
  const afterId = c.req.query("after_id") ?? "0";
  const limit = c.req.query("limit") ?? "100";
  if (!/^\d{1,10}$/.test(afterId) || !/^\d{1,4}$/.test(limit))
    return c.json({ error: "after_id and limit must be non-negative integers" }, 400);
  const items = await listUndatedPages(c.env.GAPMAP_DB, {
    state,
    afterId: Number(afterId),
    limit: Number(limit),
  });
  return c.json({ items });
});

// POST /admin/meetings/subpages {location_id, fetched_at, pages: [{url, html}]} — one location's
// meetings page and the pages one step below it, from one visit (scripts/meetings-subpages.mjs
// --post): stored raw as one snapshot and read into page_meeting_extractions.
meetings.post("/subpages", async (c) => {
  const parsed = parseSubpageRead(await readBody(c.req));
  if (!parsed.ok) return c.json({ error: parsed.error }, 400);
  const out = await recordSubpageRead(c.env.GAPMAP_DB, c.env.SOURCES, parsed.input);
  log.info("meeting subpages recorded", {
    location_id: parsed.input.location_id,
    status: out.status,
    rows: out.rows,
    count: out.inserted,
  });
  return c.json(out);
});

// GET /admin/meetings/extraction-links?ids=1,2,3 — read-only: every link of these extraction rows
// with its latest check's time,
// ≤ MAX_EXTRACTION_LINK_IDS ids, by primary key (scripts/meetings-link-recheck.mjs).
meetings.get("/extraction-links", async (c) => {
  const ids = (c.req.query("ids") ?? "").split(",");
  if (ids.length > MAX_EXTRACTION_LINK_IDS || !ids.every((id) => /^[1-9]\d{0,9}$/.test(id)))
    return c.json({ error: `ids must be 1 to ${MAX_EXTRACTION_LINK_IDS} row ids` }, 400);
  return c.json({ items: await extractionLinks(c.env.GAPMAP_DB, ids.map(Number)) });
});

// POST /admin/meetings/link-checks {checks: [{url, status, reason, http_status?, final_url?,
// content_type?, checked_at?}]} — the dead-link sweep's answers (scripts/meetings-link-sweep.mjs),
// ≤ MAX_LINK_CHECKS_POST per post, each appended to flow_runs (flow meetings_link_check, subject =
// the URL). The publish gate reads the latest per URL (GET /extractions?with_links=1).
meetings.post("/link-checks", async (c) => {
  const parsed = parseLinkChecks(await readBody(c.req));
  if (!parsed.ok) return c.json({ error: parsed.error }, 400);
  const out = await recordLinkChecks(c.env.GAPMAP_DB, parsed.checks);
  log.info("meeting link checks recorded", { ...out.byStatus, count: out.inserted });
  return c.json(out);
});

// PUT /admin/meetings/documents?url=<document URL> (body: the PDF's or Word file's bytes) — the document-text
// check (scripts/meetings-doc-text.mjs) stores each agenda or minutes PDF it read, byte for byte,
// in R2 civic-sources + source_snapshots (source meeting_pdfs; an identical file is not stored
// twice). 400: not a PDF or over 10 MB. 507: the source's storage budget is spent (the run stops).
meetings.put("/documents", async (c) => {
  // Refuse an oversize body before reading it.
  const declared = Number(c.req.header("content-length") ?? "0");
  if (declared > MAX_MEETING_DOCUMENT_BYTES) {
    return c.json({ error: `body must be 1..${MAX_MEETING_DOCUMENT_BYTES} bytes` }, 400);
  }
  try {
    const snap = await storeMeetingDocument(
      c.env.GAPMAP_DB,
      c.env.SOURCES,
      c.req.query("url") ?? "",
      await c.req.arrayBuffer(),
    );
    log.info("meeting document stored", {
      snapshotId: snap.snapshotId,
      duplicate: snap.duplicate,
      bytes: snap.bytes,
    });
    return c.json(snap);
  } catch (err) {
    if (err instanceof MeetingDocumentError) {
      if (err.status === 507)
        log.warn("meeting documents budget reached", { error_kind: "budget" });
      return c.json({ error: err.message }, err.status);
    }
    throw err;
  }
});

// POST /admin/meetings/doc-texts {texts: [{url, status, reason, snapshot_id?, pages?, text?,
// checked_at?}]} — the document-text check's answers (≤ MAX_DOC_TEXTS_POST), each appended to
// flow_runs (flow meetings_doc_text, subject = the URL, detail = snapshot + page-1 text). The
// publish gate judges the text against each row (GET /extractions?with_links=1).
meetings.post("/doc-texts", async (c) => {
  const parsed = parseDocTexts(await readBody(c.req));
  if (!parsed.ok) return c.json({ error: parsed.error }, 400);
  try {
    const out = await recordDocTexts(c.env.GAPMAP_DB, parsed.texts);
    log.info("meeting doc texts recorded", { ...out.byStatus, count: out.inserted });
    return c.json(out);
  } catch (err) {
    if (err instanceof DocTextError) return c.json({ error: err.message }, 400);
    throw err;
  }
});

// GET /admin/meetings/packet-minutes?after_id=&limit= — the meetings whose later packet was already
// read for their minutes (core packet-minutes.ts); repeat with nextAfterId until null.
meetings.get("/packet-minutes", async (c) => {
  const [after, limit] = [c.req.query("after_id"), c.req.query("limit")];
  if ([after, limit].some((v) => v !== undefined && !/^[1-9]\d{0,9}$/.test(v)))
    return c.json({ error: "after_id and limit must be positive integers" }, 400);
  return c.json(
    await listPacketMinutesRead(c.env.GAPMAP_DB, {
      ...(after ? { afterId: Number(after) } : {}),
      ...(limit ? { limit: Number(limit) } : {}),
    }),
  );
});

// POST /admin/meetings/packet-minutes {rules, checked_at, results: [{meeting_id, status,
// packet_meeting_id, packet_url, page?, evidence_snapshot_id?}]} — one batch of the packet reader's
// results, stored as sent, then a meeting_documents link per find and a run per meeting. Store each
// find's proof page first (PUT /documents?url=<packet>#page=N) and send its snapshot id.
meetings.post("/packet-minutes", async (c) => {
  try {
    const out = await recordPacketMinutes(c.env.GAPMAP_DB, c.env.SOURCES, await c.req.text());
    log.info("packet minutes recorded", { ...out, count: out.added });
    return c.json(out);
  } catch (err) {
    if (err instanceof PacketMinutesError) return c.json({ error: err.message }, 400);
    throw err;
  }
});

// POST /admin/meetings/reshape {platform, field?, after_id?, limit?, dry_run?} — re-shapes one
// platform's meetings' body and title (field "text", the default) or cancelled flag (field
// "cancelled", core meeting-flags.ts) from the stored listing answer each row was written from, with today's
// parser (core reshapeMeetings): no request to the platform, same snapshot. dry_run defaults to
// true: counts and sample rows, writes nothing. ≤ MAX_MEETING_RESHAPE_PAGE meetings a call, in id
// order: repeat with after_id = nextAfterId until null (scripts/meetings-reshape.mjs).
meetings.post("/reshape", async (c) => {
  const raw = await readBody(c.req);
  const b =
    typeof raw === "object" && raw !== null && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};
  const platform = b["platform"];
  const afterId = b["after_id"] ?? 0;
  const limit = b["limit"] ?? MAX_MEETING_RESHAPE_PAGE;
  const dryRun = b["dry_run"] ?? true;
  const field = b["field"] ?? "text";
  if (!isMeetingPlatform(platform))
    return c.json({ error: `platform must be one of ${MEETING_PLATFORMS.join(", ")}` }, 400);
  if (
    !Number.isInteger(afterId) ||
    (afterId as number) < 0 ||
    !Number.isInteger(limit) ||
    (limit as number) < 1
  )
    return c.json({ error: "after_id ≥ 0 and limit ≥ 1 must be integers" }, 400);
  if (typeof dryRun !== "boolean") return c.json({ error: "dry_run must be a boolean" }, 400);
  if (!isMeetingReshapeField(field))
    return c.json({ error: `field must be one of ${MEETING_RESHAPE_FIELDS.join(", ")}` }, 400);
  const out = await reshapeMeetings(c.env.GAPMAP_DB, c.env.SOURCES, {
    platform,
    afterId: afterId as number,
    limit: limit as number,
    dryRun,
    field,
  });
  log.info("meetings reshape", {
    platform,
    field,
    dry_run: dryRun,
    scanned: out.scanned,
    unreadable: out.unreadable,
    changed: out.changed,
    count: out.written,
  });
  return c.json(out);
});

/** `?days=` (default GOVERNING_STALE_DAYS), or an error message. */
function staleDays(raw: string | undefined): number | string {
  if (raw === undefined) return GOVERNING_STALE_DAYS;
  const n = /^\d{1,5}$/.test(raw) ? Number(raw) : NaN;
  return Number.isInteger(n) && n >= MIN_GOVERNING_STALE_DAYS && n <= MAX_GOVERNING_STALE_DAYS
    ? n
    : `days must be an integer from ${MIN_GOVERNING_STALE_DAYS} to ${MAX_GOVERNING_STALE_DAYS}`;
}

/** `?limit=&offset=` within `max`, or an error message. */
function page(c: { req: { query: (k: string) => string | undefined } }, max: number) {
  const rawOffset = c.req.query("offset") ?? "0";
  if (!/^\d{1,7}$/.test(rawOffset)) return "offset must be a non-negative integer";
  const limit = Math.min(
    Math.max(Number.parseInt(c.req.query("limit") ?? "100", 10) || 100, 1),
    max,
  );
  return { limit, offset: Number(rawOffset) };
}

// GET /admin/meetings/stale?days=90&all=1&limit=100&offset=0 — governments whose governing body's
// latest meeting (by name: governing-body-names.ts) is older than `days` while a source still
// loads or another body is current (core meetings-stale.ts). Counts cover every government with a
// loadable source; `items` lists the flagged ones (all=1: every government), most populous first.
// Read-only; the same rule as ops query 70-meetings-governing-stale.
meetings.get("/stale", async (c) => {
  const days = staleDays(c.req.query("days"));
  if (typeof days === "string") return c.json({ error: days }, 400);
  const p = page(c, MAX_GOVERNING_STALE_PAGE);
  if (typeof p === "string") return c.json({ error: p }, 400);
  const report = await governingStaleness(c.env.GAPMAP_DB, { days });
  const listed = c.req.query("all") === "1" ? report.items : report.items.filter((i) => i.flagged);
  const items = listed.slice(p.offset, p.offset + p.limit);
  return c.json({
    as_of: report.as_of,
    stale_days: report.stale_days,
    counts: report.counts,
    reasons: report.reasons,
    total: listed.length,
    items,
    next_offset: p.offset + items.length < listed.length ? p.offset + items.length : null,
  });
});

// GET /admin/meetings/rediscover-queue?scope=stale&days=90&limit=100&offset=0 — the governments
// re-discovery reads (scripts/meetings-rediscover.mjs) with its current website and candidate id,
// existing sources, own-site meetings pages. scope=stale (default): the flagged governments of
// /stale, paged by offset; every read recomputes the list, so ask for all of it at once (limit up to
// MAX_STALE_REDISCOVERY_QUEUE). scope=no_source&after=<next_cursor>: every government with a found
// website and no meeting source, most populous first, paged by keyset (`days` and `offset` do not
// apply). Read-only.
meetings.get("/rediscover-queue", async (c) => {
  const scope = c.req.query("scope") ?? "stale";
  if (!(REDISCOVERY_SCOPES as readonly string[]).includes(scope)) {
    return c.json({ error: `scope must be one of: ${REDISCOVERY_SCOPES.join(", ")}` }, 400);
  }
  const p = page(c, scope === "stale" ? MAX_STALE_REDISCOVERY_QUEUE : MAX_REDISCOVERY_QUEUE);
  if (typeof p === "string") return c.json({ error: p }, 400);
  if (scope === "no_source") {
    if (c.req.query("days") !== undefined || c.req.query("offset") !== undefined) {
      return c.json({ error: "days and offset apply only to scope=stale (use after)" }, 400);
    }
    const rawAfter = c.req.query("after");
    const after = rawAfter === undefined ? undefined : parseDiscoveryCursor(rawAfter);
    if (after === null) {
      return c.json({ error: "after must be a next_cursor from the previous page" }, 400);
    }
    const out = await discoveryTargets(c.env.GAPMAP_DB, {
      ...(after ? { after } : {}),
      limit: p.limit,
    });
    return c.json({ scope, as_of: new Date().toISOString().slice(0, 10), ...out });
  }
  if (c.req.query("after") !== undefined) {
    return c.json({ error: "after applies only to scope=no_source" }, 400);
  }
  const days = staleDays(c.req.query("days"));
  if (typeof days === "string") return c.json({ error: days }, 400);
  const report = await governingStaleness(c.env.GAPMAP_DB, { days });
  const flagged = report.items.filter((i) => i.flagged);
  const slice = flagged.slice(p.offset, p.offset + p.limit);
  const items = await rediscoveryTargets(c.env.GAPMAP_DB, slice);
  return c.json({
    scope,
    as_of: report.as_of,
    stale_days: report.stale_days,
    total: flagged.length,
    items,
    next_offset: p.offset + slice.length < flagged.length ? p.offset + slice.length : null,
  });
});

// GET /admin/meetings/status — read-only counts of the meetings index (sources by platform and
// status, meetings and their links, details, withdrawn, documents by kind, recent loads,
// self-hosted extractions, hand checks), so the depth trial (ADR 0026) is measured without D1.
meetings.get("/status", async (c) => c.json(await meetingsIndexStatus(c.env.GAPMAP_DB)));

export default meetings;
