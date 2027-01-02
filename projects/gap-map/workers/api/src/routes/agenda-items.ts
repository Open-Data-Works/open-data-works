// Agenda items (lane B, migration 0024): what meetings take up and decide, read from Legistar,
// CivicClerk, eScribe and AgendaCenter (agenda PDFs) by scripts/agenda-items-load.mjs. Mounted under /admin by routes/admin.ts,
// so the admin key guards every route. Writes only agenda_items, agenda_item_votes and
// agenda_item_attachments (core/src/agenda-items.ts) plus the shared snapshot and run logs.
// GET /meetings, GET /rollcalls, GET /crosscheck, GET /snapshot and GET /status are read-only. POST
// /votes-attribution changes only the two attribution columns of agenda_item_votes. POST /reshape
// re-shapes Legistar or CivicClerk items from their stored answers (no request to the platform)
// and writes only with a judged gate (POST /reshape/gate, stored in R2). POST /crosscheck
// stores a CivicClerk agenda PDF and records whether the meeting's item tree matches it
// (core/src/agenda-crosscheck.ts); it changes no item.
import { Hono } from "hono";
import {
  AGENDA_BUSY_MINUTES,
  AGENDA_ITEM_PLATFORMS,
  AgendaInputError,
  MAX_AGENDA_MEETINGS_PAGE,
  MAX_ROLLCALLS_PAGE,
  agendaPlatformStatus,
  agendaStatusLoads,
  agendaStatusTags,
  agendaStatusTotals,
  isAgendaItemPlatform,
  isStateCode,
  MEETINGS_LOAD_FLOW,
  AGENDA_ITEMS_FLOW,
  lastAgendaWrite,
  listAgendaMeetings,
  listPendingRollcalls,
  parseAgendaPost,
  recordAgendaFetchFailure,
  recordAgendaResponse,
  MAX_BACKFILL_PAGE,
  MAX_NAME_SCREEN_PAGE,
  NameScreenInputError,
  nameScreenStatus,
  screenAgendaTitles,
  backfillAgendaItems,
  MAX_REATTRIBUTE_PAGE,
  reattributeLegistarVotes,
  MAX_RESHAPE_PAGE,
  reshapeAgendaItems,
  isReshapePlatform,
  RESHAPE_PLATFORMS,
  loadReshapeGate,
  MAX_RESHAPE_IDS,
  reshapeIds,
  storeReshapeGate,
  readAgendaSnapshot,
  MAX_AGENDA_SNAPSHOT_BYTES,
  AGENDA_CROSSCHECK_VERDICTS,
  CrosscheckInputError,
  MAX_CROSSCHECK_PAGE,
  agendaCrosscheckStatus,
  listCrosscheckMeetings,
  parseCrosscheckPost,
  recordAgendaCrosscheck,
  recordAgendaCrosscheckFailure,
} from "@gap-map/core";
import { createLogger } from "@open-data-works/logger";
import type { AgendaCrosscheckVerdict, ReshapePlatform, ReshapeResult } from "@gap-map/core";
import type { Env } from "../index.js";

const log = createLogger({ service: "gap-map-api" });
const agendaItems = new Hono<{ Bindings: Env }>();

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

// GET /admin/agenda-items/meetings?since=YYYY-MM-DD&until=YYYY-MM-DD[&platform=legistar]
//   [&state=CO][&pending=1][&after_id=0][&limit=100] — meetings whose items the loader should
// read, in id order (≤ MAX_AGENDA_MEETINGS_PAGE a page): page on with after_id = next_after_id
// until it is null. pending=1 leaves out meetings whose items were already loaded.
//   [&backoff=1] — also leave out a meeting whose reads keep failing until its gap has passed
//   [&parser=agenda-pdf/<version>] — with pending=1: also leave out AgendaCenter PDFs already read,
//   or already refused by this parser (AgendaMeetingsQuery.pdfParser)
//   [&max_population=9999] [&without_items=1] — only governments this small; with no agenda item yet
//   [&never_asked=1] — only meetings with an agenda link that no run has asked about yet
//   [&span=50000] — look at this many meeting ids at most: a page can be empty with a next_after_id
agendaItems.get("/meetings", async (c) => {
  const since = c.req.query("since") ?? "";
  const until = c.req.query("until") ?? "";
  if (!DATE_RE.test(since) || !DATE_RE.test(until) || since > until)
    return c.json({ error: "since and until must be YYYY-MM-DD, since ≤ until" }, 400);
  const platform = c.req.query("platform") ?? null;
  if (platform !== null && !isAgendaItemPlatform(platform))
    return c.json({ error: `platform must be one of ${AGENDA_ITEM_PLATFORMS.join(", ")}` }, 400);
  const state = c.req.query("state")?.toUpperCase() ?? null;
  if (state !== null && !isStateCode(state))
    return c.json({ error: "state must be a two-letter USPS code" }, 400);
  const pending = c.req.query("pending") ?? "0";
  if (pending !== "0" && pending !== "1") return c.json({ error: "pending must be 1 or 0" }, 400);
  const afterId = c.req.query("after_id") ?? "0";
  if (!/^\d{1,10}$/.test(afterId))
    return c.json({ error: "after_id must be a non-negative integer" }, 400);
  const limit = Math.min(
    Math.max(Number.parseInt(c.req.query("limit") ?? "100", 10) || 100, 1),
    MAX_AGENDA_MEETINGS_PAGE,
  );
  const backoff = c.req.query("backoff") ?? "0";
  if (backoff !== "0" && backoff !== "1") return c.json({ error: "backoff must be 1 or 0" }, 400);
  const parser = c.req.query("parser");
  if (parser !== undefined && !/^agenda-pdf\/[\w.-]{1,60}$/.test(parser))
    return c.json({ error: "parser must be an agenda-pdf/<version>" }, 400);
  if (parser !== undefined && pending !== "1")
    return c.json({ error: "parser goes with pending=1" }, 400);
  const maxPopulation = c.req.query("max_population");
  if (maxPopulation !== undefined && !/^[1-9]\d{0,8}$/.test(maxPopulation))
    return c.json({ error: "max_population must be a positive integer" }, 400);
  const withoutItems = c.req.query("without_items") ?? "0";
  if (withoutItems !== "0" && withoutItems !== "1")
    return c.json({ error: "without_items must be 1 or 0" }, 400);
  const neverAsked = c.req.query("never_asked") ?? "0";
  if (neverAsked !== "0" && neverAsked !== "1")
    return c.json({ error: "never_asked must be 1 or 0" }, 400);
  const span = c.req.query("span");
  if (span !== undefined && !/^[1-9]\d{0,6}$/.test(span))
    return c.json({ error: "span must be a positive integer" }, 400);
  const throughId = span === undefined ? undefined : Number(afterId) + Number(span);
  const items = await listAgendaMeetings(c.env.GAPMAP_DB, {
    platform,
    state,
    since,
    until,
    pendingOnly: pending === "1",
    afterId: Number(afterId),
    limit,
    ...(backoff === "1" ? { retryOn: new Date().toISOString().slice(0, 10) } : {}),
    ...(parser === undefined ? {} : { pdfParser: { version: parser, now: new Date() } }),
    ...(maxPopulation === undefined ? {} : { maxPopulation: Number(maxPopulation) }),
    ...(withoutItems === "1" ? { withoutItems: true } : {}),
    ...(neverAsked === "1" ? { neverAsked: true } : {}),
    ...(throughId === undefined ? {} : { throughId }),
  });
  let next = items.length === limit ? items[items.length - 1]!.meetingId : null;
  if (next === null && throughId !== undefined) {
    const last = await c.env.GAPMAP_DB.prepare(`SELECT MAX(id) id FROM meetings`).first<{
      id: number | null;
    }>();
    if (last?.id && last.id > throughId) next = throughId;
  }
  return c.json({ items, next_after_id: next });
});

// GET /admin/agenda-items/busy — has an agenda load, reshape or meetings load written in the last
// AGENDA_BUSY_MINUTES? The daily re-read (scripts/agenda-reread.mjs) does not start when it has.
agendaItems.get("/busy", async (c) => {
  const since = new Date(Date.now() - AGENDA_BUSY_MINUTES * 60_000).toISOString();
  const last = await lastAgendaWrite(c.env.GAPMAP_DB, since, [
    AGENDA_ITEMS_FLOW,
    MEETINGS_LOAD_FLOW, // the same platforms, each script on its own 2 s clock
  ]);
  return c.json({ busy: last !== null, last, minutes: AGENDA_BUSY_MINUTES });
});

// GET /admin/agenda-items/rollcalls[?state=CO][&since=YYYY-MM-DD][&until=YYYY-MM-DD][&after_id=0]
//   [&limit=100] — Legistar items with a recorded result whose roll call is still to read
// (scripts/agenda-rollcalls.mjs), in item id order (≤ MAX_ROLLCALLS_PAGE a page): page on with
// after_id = next_after_id until it is null. The list itself is the pass's cursor: what was read
// leaves it, so a stopped pass restarts from after_id=0.
agendaItems.get("/rollcalls", async (c) => {
  const since = c.req.query("since") ?? null;
  const until = c.req.query("until") ?? null;
  if ((since !== null && !DATE_RE.test(since)) || (until !== null && !DATE_RE.test(until)))
    return c.json({ error: "since and until must be YYYY-MM-DD" }, 400);
  if (since !== null && until !== null && since > until)
    return c.json({ error: "since must be ≤ until" }, 400);
  const state = c.req.query("state")?.toUpperCase() ?? null;
  if (state !== null && !isStateCode(state))
    return c.json({ error: "state must be a two-letter USPS code" }, 400);
  const afterId = c.req.query("after_id") ?? "0";
  if (!/^\d{1,10}$/.test(afterId))
    return c.json({ error: "after_id must be a non-negative integer" }, 400);
  const asked = Number.parseInt(c.req.query("limit") ?? "100", 10);
  const limit = Math.min(Math.max(Number.isNaN(asked) ? 100 : asked, 1), MAX_ROLLCALLS_PAGE);
  const items = await listPendingRollcalls(c.env.GAPMAP_DB, {
    state,
    since,
    until,
    afterId: Number(afterId),
    limit,
  });
  return c.json({
    items,
    next_after_id: items.length === limit ? items[items.length - 1]!.agendaItemId : null,
  });
});

// POST /admin/agenda-items/responses {meeting_id, kind: items|votes, url, content_type, body,
// vendor_item_id?} — one raw response: stored in R2 + source_snapshots, then shaped into agenda
// items (or one Legistar item's roll call). Or {meeting_id, kind, url, failure} for a fetch the
// loader could not make.
agendaItems.post("/responses", async (c) => {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    raw = null;
  }
  const parsed = parseAgendaPost(raw);
  if (!parsed.ok) return c.json({ error: parsed.error }, 400);
  try {
    if (parsed.kind === "failure") {
      await recordAgendaFetchFailure(c.env.GAPMAP_DB, parsed.input);
      log.warn("agenda items fetch failed", {
        meeting_id: parsed.input.meetingId,
        kind: parsed.input.kind,
        error_kind: "agenda_items_fetch",
        reason: parsed.input.reason,
      });
      return c.json({ outcome: "fetch_failed" });
    }
    const out = await recordAgendaResponse(c.env.GAPMAP_DB, c.env.SOURCES, parsed.input);
    log.info("agenda items response recorded", {
      meeting_id: parsed.input.meetingId,
      kind: parsed.input.kind,
      outcome: out.outcome,
      snapshotId: out.snapshotId,
      count: out.items + out.votes,
    });
    return c.json(out);
  } catch (err) {
    if (err instanceof AgendaInputError) return c.json({ error: err.message }, 400);
    throw err;
  }
});

// POST /admin/agenda-items/backfill {after_id?, limit?, dry_run?} — applies today's rules to stored
// rows without refetching: Legistar outcomes from stored action text, and empty section headings
// marked superseded (`empty_heading`; never deleted). ≤ MAX_BACKFILL_PAGE rows a call, in id order:
// repeat with after_id = nextAfterId until null. dry_run counts and gives examples, writes nothing.
agendaItems.post("/backfill", async (c) => {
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
  const afterId = b["after_id"] ?? 0;
  const limit = b["limit"] ?? MAX_BACKFILL_PAGE;
  const dryRun = b["dry_run"] ?? false;
  if (!Number.isInteger(afterId) || (afterId as number) < 0 || !Number.isInteger(limit))
    return c.json({ error: "after_id and limit must be non-negative integers" }, 400);
  if (typeof dryRun !== "boolean") return c.json({ error: "dry_run must be a boolean" }, 400);
  const out = await backfillAgendaItems(c.env.GAPMAP_DB, {
    afterId: afterId as number,
    limit: limit as number,
    dryRun,
  });
  log.info("agenda items backfill", {
    dry_run: dryRun,
    scanned: out.scanned,
    outcomes: out.outcomes,
    headings: out.headings,
    count: out.outcomes + out.headings,
  });
  return c.json(out);
});

// POST /admin/agenda-items/name-screen {after_id?, limit?, dry_run?} — the private-name screen
// (core/src/name-screen.ts, migration 0035): screens stored titles whose screen is missing or not
// the current rules version and writes title_public (the masked title) and name_screen; `title`
// is never changed. In "full" mode (core/src/screen-mode.ts) there is nothing to screen. Idempotent: a second pass screens nothing. ≤ MAX_NAME_SCREEN_PAGE rows a call,
// in id order: repeat with after_id = nextAfterId until null. dry_run counts, writes nothing.
// Responses carry counts, never titles. GET returns how many items are screened / pending.
agendaItems.post("/name-screen", async (c) => {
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
  const dryRun = b["dry_run"] ?? false;
  if (typeof dryRun !== "boolean") return c.json({ error: "dry_run must be a boolean" }, 400);
  try {
    const out = await screenAgendaTitles(c.env.GAPMAP_DB, {
      afterId: (b["after_id"] ?? 0) as number,
      limit: (b["limit"] ?? MAX_NAME_SCREEN_PAGE) as number,
      dryRun,
    });
    log.info("agenda title name screen", {
      dry_run: dryRun,
      count: out.screened,
      flagged: out.flagged,
      skipped: out.skipped,
    });
    return c.json(out);
  } catch (err) {
    if (err instanceof NameScreenInputError) return c.json({ error: err.message }, 400);
    throw err;
  }
});

agendaItems.get("/name-screen", async (c) => c.json(await nameScreenStatus(c.env.GAPMAP_DB)));

// POST /admin/agenda-items/votes-attribution {after_id?, limit?, dry_run?} — re-classes stored
// Legistar votes by the item their roll call was really taken on (VoteEventItemId: direct,
// inherited, misattributed; migration 0026), from each vote's raw answer in R2: no refetch, no
// deletion, only source_vendor_item_id and attribution change. dry_run defaults to true: counts by
// class and examples, writes nothing. ≤ MAX_REATTRIBUTE_PAGE items a call, in id order: repeat
// with after_id = nextAfterId until null.
agendaItems.post("/votes-attribution", async (c) => {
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
  const afterId = b["after_id"] ?? 0;
  const limit = b["limit"] ?? MAX_REATTRIBUTE_PAGE;
  const dryRun = b["dry_run"] ?? true;
  if (!Number.isInteger(afterId) || (afterId as number) < 0 || !Number.isInteger(limit))
    return c.json({ error: "after_id and limit must be non-negative integers" }, 400);
  if (typeof dryRun !== "boolean") return c.json({ error: "dry_run must be a boolean" }, 400);
  const out = await reattributeLegistarVotes(c.env.GAPMAP_DB, c.env.SOURCES, {
    afterId: afterId as number,
    limit: limit as number,
    dryRun,
  });
  log.info("legistar votes attribution", {
    dry_run: dryRun,
    scanned: out.scanned,
    direct: out.byClass.direct,
    inherited: out.byClass.inherited,
    misattributed: out.byClass.misattributed,
    unreadable: out.unreadable,
    count: out.changed,
  });
  return c.json(out);
});

// GET /admin/agenda-items/snapshot/:id — one stored agenda answer (AGENDA_SNAPSHOT_SOURCES:
// agenda_items_<platform> or agenda_votes_legistar) read back from R2 byte for byte, so a parser change can be measured on
// what was already fetched, with no new request to the platform. 404 for any other snapshot or a
// missing object; 413 over MAX_AGENDA_SNAPSHOT_BYTES.
agendaItems.get("/snapshot/:id", async (c) => {
  const id = c.req.param("id");
  if (!/^\d{1,10}$/.test(id)) return c.json({ error: "id must be a snapshot id" }, 400);
  const snap = await readAgendaSnapshot(c.env.GAPMAP_DB, c.env.SOURCES, Number(id));
  if (snap === "not_found") return c.json({ error: `no stored agenda answer ${id}` }, 404);
  if (snap === "too_large")
    return c.json({ error: `stored answer ${id} is over ${MAX_AGENDA_SNAPSHOT_BYTES} bytes` }, 413);
  return c.json({
    snapshot_id: snap.snapshotId,
    source: snap.source,
    source_url: snap.sourceUrl,
    fetched_at: snap.fetchedAt,
    body: snap.body,
  });
});

/** The platform, mode and meetings a reshape and its gate must share, or the 400 to answer with. */
function reshapeRun(
  b: Record<string, unknown>,
):
  | { platform: ReshapePlatform; keepDropped: boolean; meetingIds: number[] | null }
  | { error: string } {
  const keepDropped = b["keep_dropped"] ?? false;
  if (typeof keepDropped !== "boolean") return { error: "keep_dropped must be a boolean" };
  const platform = b["platform"] ?? "legistar";
  if (!isReshapePlatform(platform))
    return { error: `platform must be one of ${RESHAPE_PLATFORMS.join(", ")}` };
  const given = b["meeting_ids"] ?? null;
  const meetingIds = given === null ? null : reshapeIds(given);
  if (given !== null && meetingIds === null)
    return { error: `meeting_ids must be 1 to ${MAX_RESHAPE_IDS} meeting ids` };
  return { platform, keepDropped, meetingIds };
}

// POST /admin/agenda-items/reshape/gate {gate, platform?, keep_dropped?, meeting_ids?} — a full dry run's
// changes with its seeded sample judged (core/src/reshape-gate.ts). Refused (422) unless the
// sample is the one the seed draws, every row of it has a verdict and each kind (lost, moved,
// gained) is right often enough. Stored in R2 under its sha256, which is the gate_id an apply
// names. Writes no table.
agendaItems.post("/reshape/gate", async (c) => {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    raw = null;
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw))
    return c.json({ error: "the body must be {gate, platform, keep_dropped}" }, 400);
  const b = raw as Record<string, unknown>;
  const run = reshapeRun(b);
  if ("error" in run) return c.json(run, 400);
  const out = await storeReshapeGate(c.env.SOURCES, b["gate"], run);
  if ("problem" in out) return c.json({ error: out.problem }, 422);
  log.info("agenda items reshape gate stored", {
    platform: run.platform,
    keepDropped: run.keepDropped,
    limited_to: run.meetingIds?.length,
    gate_id: out.id,
  });
  return c.json({ gate_id: out.id });
});

// POST /admin/agenda-items/reshape {platform?, after_id?, limit?, dry_run?, keep_dropped?,
// meeting_ids?, gate_id?} — re-shapes one platform's meetings' items (RESHAPE_PLATFORMS; legistar by default)
// from their latest stored items answer with today's parser (core reshapeAgendaItems): no request
// to the platform, same snapshot. Only meetings whose answer is final (read 14+ days after the
// meeting); the rest are the loader's. dry_run defaults to true: counts, sample rows and
// sectionChanges (every row whose section is lost, moved or gained, or that is dropped or
// listed), writes nothing. dry_run false needs gate_id, a gate stored by POST /reshape/gate for
// the same platform, keep_dropped and meeting_ids (400 without one), and answers 409 at the first meeting
// whose changes are not the gate's: that meeting and those after it are not written.
// keep_dropped (default false): rows the new parse no longer lists stay live and are named in
// keptIds. meeting_ids: only those meetings are read or written (limitedTo says how many). ≤ MAX_RESHAPE_PAGE meetings a call, in id order: repeat with after_id = nextAfterId.
agendaItems.post("/reshape", async (c) => {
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
  const afterId = b["after_id"] ?? 0;
  const limit = b["limit"] ?? MAX_RESHAPE_PAGE;
  const dryRun = b["dry_run"] ?? true;
  if (
    !Number.isInteger(afterId) ||
    (afterId as number) < 0 ||
    !Number.isInteger(limit) ||
    (limit as number) < 1
  )
    return c.json({ error: "after_id ≥ 0 and limit ≥ 1 must be integers" }, 400);
  if (typeof dryRun !== "boolean") return c.json({ error: "dry_run must be a boolean" }, 400);
  const run = reshapeRun(b);
  if ("error" in run) return c.json(run, 400);
  const { platform, keepDropped, meetingIds } = run;
  const page = {
    afterId: afterId as number,
    limit: limit as number,
    platform,
    keepDropped,
    meetingIds,
  };
  let out: ReshapeResult;
  if (dryRun) {
    out = await reshapeAgendaItems(c.env.GAPMAP_DB, c.env.SOURCES, { ...page, dryRun });
  } else {
    const gateId = b["gate_id"];
    if (typeof gateId !== "string")
      return c.json(
        { error: "dry_run false needs gate_id: a judged gate stored by POST /reshape/gate" },
        400,
      );
    const gate = await loadReshapeGate(c.env.SOURCES, gateId, run);
    if ("problem" in gate) return c.json({ error: `gate_id: ${gate.problem}` }, 400);
    out = await reshapeAgendaItems(c.env.GAPMAP_DB, c.env.SOURCES, { ...page, dryRun, gate });
  }
  log.info("agenda items reshape", {
    platform,
    dry_run: dryRun,
    keep_dropped: keepDropped,
    limited_to: out.limitedTo,
    scanned: out.scanned,
    not_final: out.notFinal,
    unreadable: out.unreadable,
    meetings_changed: out.meetingsChanged,
    sections_changed: out.sectionChanges.length,
    refused_meeting: out.refused?.meetingId,
    count: out.rowsChanged + out.rowsDropped + out.rowsListed,
  });
  if (out.refused)
    return c.json(
      {
        error: `meeting ${out.refused.meetingId} has ${out.refused.rows.length} changes the gate's dry run did not list: dry-run and judge again`,
        meetings_written: out.meetingsChanged,
        next_after_id: out.nextAfterId,
      },
      409,
    );
  return c.json(out);
});

// GET /admin/agenda-items/crosscheck[?pending=1][&tenant=amarillotx][&verdict=mismatch][&after_id=0][&limit=100] —
// CivicClerk meetings with live items and a published agenda, already held, in id order (≤
// MAX_CROSSCHECK_PAGE a page; page on with after_id = next_after_id until null). pending=1 (the
// default) leaves out meetings whose current tree has a verdict or whose fetch failed this week;
// verdict= keeps only meetings whose latest verdict is that one (with pending=0: re-read after a
// matcher change).
agendaItems.get("/crosscheck", async (c) => {
  const pending = c.req.query("pending") ?? "1";
  if (pending !== "0" && pending !== "1") return c.json({ error: "pending must be 1 or 0" }, 400);
  const tenant = c.req.query("tenant") ?? null;
  if (tenant !== null && !/^[a-z0-9-]{1,63}$/i.test(tenant))
    return c.json({ error: "tenant must be a CivicClerk tenant name" }, 400);
  const afterId = c.req.query("after_id") ?? "0";
  if (!/^\d{1,10}$/.test(afterId))
    return c.json({ error: "after_id must be a non-negative integer" }, 400);
  const verdict = c.req.query("verdict") ?? null;
  if (verdict !== null && !(AGENDA_CROSSCHECK_VERDICTS as readonly string[]).includes(verdict))
    return c.json(
      { error: `verdict must be one of ${AGENDA_CROSSCHECK_VERDICTS.join(", ")}` },
      400,
    );
  const asked = Number.parseInt(c.req.query("limit") ?? "100", 10);
  const limit = Math.min(Math.max(Number.isNaN(asked) ? 100 : asked, 1), MAX_CROSSCHECK_PAGE);
  const items = await listCrosscheckMeetings(c.env.GAPMAP_DB, {
    afterId: Number(afterId),
    limit,
    pendingOnly: pending === "1",
    tenant,
    verdict: verdict as AgendaCrosscheckVerdict | null,
  });
  return c.json({
    items,
    next_after_id: items.length === limit ? items[items.length - 1]!.meetingId : null,
  });
});

// POST /admin/agenda-items/crosscheck {meeting_id, url, content_type, pdf_base64, text} — the
// meeting's published agenda PDF (url must be meetings.agenda_url) and its pdftotext text: the PDF
// is stored raw in R2 + source_snapshots, then the meeting's live items are judged against the
// text (flow_runs agenda_crosscheck: match | mismatch | template | unreadable). Or {meeting_id, url, failure}
// for a PDF the script could not fetch or read.
agendaItems.post("/crosscheck", async (c) => {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    raw = null;
  }
  const parsed = parseCrosscheckPost(raw);
  if (!parsed.ok) return c.json({ error: parsed.error }, 400);
  try {
    if (parsed.kind === "failure") {
      await recordAgendaCrosscheckFailure(c.env.GAPMAP_DB, parsed.input);
      log.warn("agenda crosscheck fetch failed", {
        meeting_id: parsed.input.meetingId,
        error_kind: "agenda_crosscheck_fetch",
        reason: parsed.input.reason,
      });
      return c.json({ outcome: "fetch_failed" });
    }
    const out = await recordAgendaCrosscheck(c.env.GAPMAP_DB, c.env.SOURCES, parsed.input);
    log.info("agenda crosscheck recorded", {
      meeting_id: parsed.input.meetingId,
      verdict: out.verdict,
      snapshotId: out.snapshotId,
      count: out.items,
      found: out.found,
    });
    return c.json(out);
  } catch (err) {
    if (err instanceof CrosscheckInputError) return c.json({ error: err.message }, 400);
    throw err;
  }
});

// GET /admin/agenda-items/status[?part=…] — read-only counts, one part a request. Asked whole
// (10 + 3 statements, ~13 s of D1 time at 576k items) it answered HTTP 500 in production and left
// D1 busy for the next requests (tasks/odw-agenda-status-500), so it is served in parts:
//   (bare)                            the list of part URLs; touches no data
//   ?part=platform&platform=<p>       one platform's live items: meetings, governments,
//                                     matter-linked, outcomes, votes, attachments
//   ?part=totals                      totals across platforms, votes by attribution
//   ?part=tags                        live items by type and topic
//   ?part=loads                       the last week's loads, meetings loaded vs on platforms
//   ?part=crosscheck                  CivicClerk meetings by latest verdict for the current tree,
//                                     fetch failures, and live items the publishing gate
//                                     (agendaItemPublishableSql) lets through, by platform
const STATUS_PARTS = ["platform", "totals", "tags", "loads", "crosscheck"] as const;
const statusUrl = (q: string) => `/admin/agenda-items/status?${q}`;

agendaItems.get("/status", async (c) => {
  const part = c.req.query("part") ?? null;
  const db = c.env.GAPMAP_DB;
  switch (part) {
    case null:
      return c.json({
        parts: [
          ...AGENDA_ITEM_PLATFORMS.map((p) => statusUrl(`part=platform&platform=${p}`)),
          ...STATUS_PARTS.filter((p) => p !== "platform").map((p) => statusUrl(`part=${p}`)),
        ],
      });
    case "platform": {
      const platform = c.req.query("platform") ?? null;
      if (!isAgendaItemPlatform(platform))
        return c.json(
          { error: `platform must be one of ${AGENDA_ITEM_PLATFORMS.join(", ")}` },
          400,
        );
      return c.json({ part, platform: await agendaPlatformStatus(db, platform) });
    }
    case "totals":
      return c.json({ part, ...(await agendaStatusTotals(db)) });
    case "tags":
      return c.json({ part, ...(await agendaStatusTags(db)) });
    case "loads":
      return c.json({ part, ...(await agendaStatusLoads(db)) });
    case "crosscheck":
      return c.json({ part, crosscheck: await agendaCrosscheckStatus(db) });
    default:
      return c.json({ error: `part must be one of ${STATUS_PARTS.join(", ")}` }, 400);
  }
});

export default agendaItems;
