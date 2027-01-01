import { Hono, type Context } from "hono";
import { nightlyStatus, runNightlyStep } from "@gap-map/core/nightly-job";
import { RemoveBuildsError, removeNightlyBuilds } from "@gap-map/core/nightly-remove";
import {
  isSourceId,
  SOURCES,
  storeSourceSnapshot,
  markSnapshotLoaded,
  listSourceSnapshots,
  validateGovernment,
  upsertGovernments,
  SnapshotMismatchError,
  logPastMoves,
  verifyWebsiteCandidates,
  MAX_VERIFY_BATCH,
  loadSiteAnswers,
  MAX_NOTED_HOSTS,
  MAX_NOTES_PER_HOST,
  SITE_REFUSAL_STATUSES,
  noteUnnotedHosts,
  unnotedRefusingHosts,
  noteSiteAnswer,
  keepRefusalPage,
  isRefusalStatus,
  correctMisreadRefusal,
  MAX_REFUSAL_PAGE_CHARS,
  type MisreadRefusal,
  siteHostOf,
  markRefusedWorker,
  MAX_REFUSING_GOVERNMENTS,
  repairConfirmedDates,
  requeueCandidates,
  rejectCandidates,
  liftAuditRejections,
  MAX_REQUEUE,
  REQUEUE_REASON_RE,
  recordExternalPages,
  directoryStatus,
  TakedownInputError,
  addTakedown,
  liftTakedown,
  markTakedown,
  listTakedowns,
  takedownName,
  addRecordTakedown,
  liftRecordTakedown,
  listRecordTakedowns,
  parseTakedownRecord,
  permitInFile,
  EXTERNAL_WEEKLY_SCOPE,
  externalQueue,
  MAX_EXTERNAL_PAGES,
  ROBOTS_BLOCK_REASONS,
  type ExternalPage,
  type RobotsBlocked,
  type RobotsBlockReason,
  loadCisaSnapshot,
  CisaLoadError,
  CISA_SOURCE,
  loadWikidataSnapshot,
  WikidataLoadError,
  WIKIDATA_SOURCE,
  type GovernmentInput,
  parseResearch,
  recordResearch,
  researchQueue,
  researchSubjects,
  PRECHECK_SOURCE,
  confirmQueue,
  ineligibleForScriptedNone,
  MAX_REPLAY_IDS,
  MAX_RESEARCH_ITEMS,
  MAX_ABSENCE_WITHDRAW,
  parseAbsenceWithdraw,
  withdrawResearchAbsences,
  MAX_NOT_FOUND_REOPEN,
  parseNotFoundReopen,
  reopenNotFound,
  DIRECTORY_SLUG_RE,
  storeUploadedSnapshot,
  loadDirectoryRows,
  parseDirectoryRows,
  DirectoryLoadError,
  GOV_TYPES,
  WEBSITE_STATUSES,
  MAX_GOVERNMENT_LIST,
  listGovernments,
  parseProbe,
  recordProbe,
  parseDissolutions,
  recordDissolutions,
  MAX_DISSOLUTIONS,
  refreshStateNoneStatus,
  MAX_PROBE_RESULTS,
  MAX_STORED_PAGE_LIST,
  MAX_VENDOR_ORIGIN_LIST,
  listStoredPages,
  listGovBeside,
  MAX_GOV_BESIDE_LIST,
  MAX_GOV_SWITCHES,
  runGovSwitches,
  undoGovSwitches,
  readStoredPage,
  vendorOriginWebsites,
  MAX_SERVER_HOSTS,
  serversOf,
  busyServers,
  tickServers,
  RELEASE_PAGE_MAX,
  releaseExportPage,
  V1_PAGE_MAX,
  V1_SQL_TABLES,
  isV1SqlTable,
  v1ExportCount,
  v1ExportPage,
  nightlyFingerprint,
  V1ExportError,
} from "@gap-map/core";
import { createLogger } from "@open-data-works/logger";
import type { SiteNote, UnnotedHost } from "@gap-map/core";
import type { Env } from "../index.js";
import { storedPlants } from "../bundled-files.js";
import { adminAuth } from "../middleware/admin-auth.js";
import agendaItemsRoute from "./agenda-items.js";
import { adminReportsRoute } from "./reports.js";
import runMarkerRoute from "./run-marker.js";
import serverUseRoute from "./server-use.js";
import aiReadRoute from "./ai-read.js";
import whisperTestRoute from "./whisper-test.js";
import censusBpsRoute from "./census-bps.js";
import dissolutionPrecheckRoute from "./dissolution-precheck.js";
import censusEmploymentRoute from "./census-employment.js";
import censusFinanceRoute from "./census-finance.js";
import epaWaterRoute from "./epa-water.js";
import checkSampleRoute from "./check-sample.js";
import numbersCheckRoute from "./numbers-check.js";
import factCandidatesRoute from "./fact-candidates.js";
import essentialsRoute from "./essentials.js";
import meetingsRoute from "./meetings.js";
import officialsRoute from "./officials.js";
import opioidPaymentsRoute from "./opioid-payments.js";
import researchArchiveRoute from "./research-archive.js";

const log = createLogger({ service: "gap-map-api" });
const admin = new Hono<{ Bindings: Env }>();
admin.use("*", adminAuth);
admin.route("/essentials", essentialsRoute);
admin.route("/meetings", meetingsRoute);
admin.route("/census-bps", censusBpsRoute);
admin.route("/dissolution-precheck", dissolutionPrecheckRoute);
admin.route("/census-employment", censusEmploymentRoute);
admin.route("/census-finance", censusFinanceRoute);
admin.route("/epa-water", epaWaterRoute);
admin.route("/agenda-items", agendaItemsRoute);
admin.route("/whisper-test", whisperTestRoute);
admin.route("/ai-read", aiReadRoute);
admin.route("/research-archive", researchArchiveRoute);
admin.route("/officials", officialsRoute);
admin.route("/opioid-payments", opioidPaymentsRoute);
admin.route("/fact-candidates", factCandidatesRoute);
admin.route("/check-sample", checkSampleRoute);
admin.route("/numbers-check", numbersCheckRoute);
admin.route("/reports", adminReportsRoute);
admin.route("/run-marker", runMarkerRoute);
admin.route("/server-use", serverUseRoute);

/** Parses a JSON object body; anything else (bad JSON, arrays, primitives) becomes {}. */
async function readJson(req: Request): Promise<Record<string, unknown>> {
  try {
    const parsed: unknown = await req.json();
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

/** Max governments per upsert request: keeps one request well inside Worker limits. */
export const MAX_UPSERT_ROWS = 500;

// GET /admin/status — coverage, queue, recent activity by method, sources (scripts/status.mjs).
admin.get("/status", async (c) => c.json(await directoryStatus(c.env.GAPMAP_DB)));

// GET /admin/sources — stored source snapshots, newest first.
admin.get("/sources", async (c) => {
  const limit = parseInt(c.req.query("limit") ?? "50", 10) || 50;
  return c.json({
    sources: Object.keys(SOURCES),
    snapshots: await listSourceSnapshots(c.env.GAPMAP_DB, limit),
  });
});

// POST /admin/sources/:source/snapshot — download the source, store it raw in R2, register it.
admin.post("/sources/:source/snapshot", async (c) => {
  const source = c.req.param("source");
  if (!isSourceId(source)) {
    return c.json(
      { error: `unknown source "${source}"; known: ${Object.keys(SOURCES).join(", ")}` },
      400,
    );
  }
  try {
    const snap = await storeSourceSnapshot(c.env.GAPMAP_DB, c.env.SOURCES, source);
    log.info("source snapshot", {
      source,
      snapshot_id: snap.snapshotId,
      duplicate: snap.duplicate,
      bytes: snap.bytes,
    });
    return c.json(snap);
  } catch (err) {
    log.error("source snapshot failed", { source, error: err, error_kind: "source_fetch" });
    return c.json({ error: String(err) }, 502);
  }
});

// POST /admin/sources/snapshots/:id/loaded {row_count} — record how many rows were shaped.
admin.post("/sources/snapshots/:id/loaded", async (c) => {
  const id = Number(c.req.param("id"));
  const body = await readJson(c.req.raw);
  if (
    !Number.isInteger(id) ||
    typeof body.row_count !== "number" ||
    !Number.isInteger(body.row_count)
  ) {
    return c.json({ error: "snapshot id and integer row_count are required" }, 400);
  }
  const ok = await markSnapshotLoaded(c.env.GAPMAP_DB, id, body["row_count"]);
  return ok ? c.json({ ok: true }) : c.json({ error: `unknown snapshot ${id}` }, 404);
});

type Loader = (
  db: D1Database,
  bucket: R2Bucket,
  snapshotId: number,
  opts: { offset?: number; limit?: number },
) => Promise<{ processed: number; nextOffset: number | null }>;

/** Sources a Worker shapes itself from their stored snapshot (census_gus loads via a script). */
const WORKER_LOADERS: Readonly<Record<string, Loader>> = {
  [CISA_SOURCE]: loadCisaSnapshot,
  [WIKIDATA_SOURCE]: loadWikidataSnapshot,
};

// POST /admin/sources/:source/load {snapshot_id, offset?, limit?} — shape one slice of a stored
// snapshot and propose website candidates from it. Repeat with next_offset until it is null.
admin.post("/sources/:source/load", async (c) => {
  const source = c.req.param("source");
  const loader = WORKER_LOADERS[source];
  if (!loader) {
    return c.json(
      {
        error: `no Worker loader for "${source}"; loaders: ${Object.keys(WORKER_LOADERS).join(", ")}`,
      },
      400,
    );
  }
  const body = await readJson(c.req.raw);
  const snapshotId = body["snapshot_id"];
  const offset = body["offset"] ?? 0;
  const limit = body["limit"];
  if (
    typeof snapshotId !== "number" ||
    typeof offset !== "number" ||
    (limit !== undefined && typeof limit !== "number")
  ) {
    return c.json({ error: "snapshot_id (number) is required; offset and limit are numbers" }, 400);
  }
  try {
    const result = await loader(c.env.GAPMAP_DB, c.env.SOURCES, snapshotId, {
      offset,
      ...(typeof limit === "number" ? { limit } : {}),
    });
    log.info("source load", { source, ...result, count: result.processed });
    return c.json({ ...result, next_offset: result.nextOffset });
  } catch (err) {
    if (err instanceof CisaLoadError || err instanceof WikidataLoadError) {
      return c.json({ error: err.message }, 400);
    }
    throw err;
  }
});

// POST /admin/governments/upsert {snapshot_id, rows[]} — load governments shaped from a
// census_gus snapshot. Every row is validated before anything is written.
admin.post("/governments/upsert", async (c) => {
  const body = await readJson(c.req.raw);
  const snapshotId = body["snapshot_id"];
  const rawRows = body["rows"];
  if (typeof snapshotId !== "number" || !Array.isArray(rawRows)) {
    return c.json({ error: "snapshot_id (number) and rows (array) are required" }, 400);
  }
  if (rawRows.length > MAX_UPSERT_ROWS) {
    return c.json({ error: `at most ${MAX_UPSERT_ROWS} rows per request` }, 400);
  }
  const rows: GovernmentInput[] = [];
  for (const raw of rawRows as unknown[]) {
    const v = validateGovernment(raw);
    if (!v.ok) return c.json({ error: v.error }, 400);
    rows.push(v.value);
  }
  try {
    const result = await upsertGovernments(c.env.GAPMAP_DB, snapshotId, rows);
    return c.json({ ok: true, ...result });
  } catch (err) {
    if (err instanceof SnapshotMismatchError) return c.json({ error: err.message }, 400);
    throw err;
  }
});

// POST /admin/websites/verify {limit?, candidate_ids?} — run one verification batch now:
// the next `limit` pending candidates, or re-check specific candidates whatever their verdict.
admin.post("/websites/verify", async (c) => {
  const body = await readJson(c.req.raw);
  const rawIds = body["candidate_ids"];
  const limit = body["limit"] ?? 10;
  if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1) {
    return c.json({ error: `limit must be an integer 1..${MAX_VERIFY_BATCH}` }, 400);
  }
  let candidateIds: number[] | undefined;
  if (rawIds !== undefined) {
    if (!Array.isArray(rawIds) || !rawIds.every((id) => Number.isInteger(id))) {
      return c.json({ error: "candidate_ids must be an array of integers" }, 400);
    }
    candidateIds = rawIds as number[];
    if (candidateIds.length > MAX_VERIFY_BATCH) {
      return c.json({ error: `at most ${MAX_VERIFY_BATCH} candidate_ids per request` }, 400);
    }
  }
  const summary = await verifyWebsiteCandidates(c.env.GAPMAP_DB, c.env.SOURCES, {
    limit: Math.min(limit, MAX_VERIFY_BATCH),
    serverOf: tickServers().serverOf,
    busyServer: await busyServers(c.env.GAPMAP_DB),
    ...(candidateIds ? { candidateIds } : {}),
  });
  log.info("website verify (admin)", { ...summary, count: summary.checked });
  return c.json(summary);
});

// POST /admin/websites/moves {government_ids} — log the moves of websites that moved before the move
// log existed (website-moves.ts); the hourly job then proposes their links on the new host.
admin.post("/websites/moves", async (c) => {
  const ids = (await readJson(c.req.raw))["government_ids"];
  if (
    !Array.isArray(ids) ||
    ids.length === 0 ||
    ids.length > 100 ||
    !ids.every((id) => typeof id === "string" && /^\d{1,12}$/.test(id))
  ) {
    return c.json({ error: "government_ids must be 1 to 100 government ids (strings)" }, 400);
  }
  const moves = await logPastMoves(c.env.GAPMAP_DB, ids as string[]);
  const logged = moves.filter((m) => m.status === "logged").length;
  log.info("website moves logged (admin)", { count: logged });
  return c.json({ logged, moves });
});

// POST /admin/websites/repair-dates {apply?} — current websites dated by a check that confirmed
// nothing get the date of the last check that did, from the log. A dry run unless `apply` is true;
// both return the rows with their old dates.
admin.post("/websites/repair-dates", async (c) => {
  const { apply = false } = await readJson(c.req.raw);
  if (typeof apply !== "boolean") return c.json({ error: "apply must be true or false" }, 400);
  const rows = await repairConfirmedDates(c.env.GAPMAP_DB, apply);
  log.info("website dates repaired (admin)", { apply, count: rows.length });
  return c.json({ applied: apply, count: rows.length, rows });
});

// POST /admin/websites/refusal-marks {apply?} — current websites the outside checker read after the
// site had refused the Worker (core markRefusedWorker): marked, so their label says the site blocks
// automated visits. A dry run unless `apply` is true.
admin.post("/websites/refusal-marks", async (c) => {
  const { apply = false } = await readJson(c.req.raw);
  if (typeof apply !== "boolean") return c.json({ error: "apply must be true or false" }, 400);
  const rows = await markRefusedWorker(c.env.GAPMAP_DB, apply);
  log.info("refused websites marked (admin)", { apply, count: rows.length });
  return c.json({ applied: apply, count: rows.length, rows });
});

// POST /admin/sites/servers {hosts} — which server each host is on, as the Worker sees it, and how long
// the look-ups took (core serversOf). Asks DNS only, never a site; no database, writes nothing.
const HOST_NAME = /^(?=.{1,253}$)[a-z0-9-]+(\.[a-z0-9-]+)+$/;
admin.post("/sites/servers", async (c) => {
  const { hosts } = await readJson(c.req.raw);
  if (
    !Array.isArray(hosts) ||
    hosts.length === 0 ||
    hosts.length > MAX_SERVER_HOSTS ||
    !hosts.every((h): h is string => typeof h === "string" && HOST_NAME.test(h))
  )
    return c.json({ error: `hosts must be 1 to ${MAX_SERVER_HOSTS} host names` }, 400);
  const started = Date.now();
  const { servers, fromCache, failed, times } = await serversOf(hosts, { budgetMs: 5_000 });
  const durationMs = Date.now() - started;
  log.info("servers looked up (admin)", { count: servers.size, failed, fromCache, durationMs });
  return c.json({ servers: Object.fromEntries(servers), fromCache, failed, durationMs, times });
});

// GET /admin/sites/unnoted-refusing — hosts that refused a reader before refusals were noted by host
// (core unnotedRefusingHosts). Writes nothing; reads the whole check log, so for a script, not a loop.
admin.get("/sites/unnoted-refusing", async (c) => {
  const hosts = await unnotedRefusingHosts(c.env.GAPMAP_DB);
  log.info("unnoted refusing hosts listed (admin)", { count: hosts.length });
  return c.json({ count: hosts.length, hosts });
});

// POST /admin/sites/note-refusing {hosts} — notes some of them, as that route gave them. Safe to
// repeat. Sent in small steps by scripts/note-refusing-hosts.mjs.
const siteNote = (n: unknown): n is SiteNote => {
  if (n === null || typeof n !== "object") return false;
  const { reader, status, at } = n as Record<string, unknown>;
  return (
    (reader === "worker" || reader === "outside") &&
    SITE_REFUSAL_STATUSES.some((s) => s === status) &&
    typeof at === "string" &&
    /^\d{4}-\d\d-\d\d(T[\d:.]+Z)?$/.test(at) &&
    !Number.isNaN(Date.parse(at))
  );
};
const unnotedHost = (h: unknown): h is UnnotedHost => {
  if (h === null || typeof h !== "object") return false;
  const { host, notes } = h as Record<string, unknown>;
  return (
    typeof host === "string" &&
    host !== "" &&
    host.length <= 300 &&
    Array.isArray(notes) &&
    notes.length <= MAX_NOTES_PER_HOST &&
    notes.every(siteNote)
  );
};
admin.post("/sites/note-refusing", async (c) => {
  const { hosts } = await readJson(c.req.raw);
  if (!Array.isArray(hosts) || hosts.length > MAX_NOTED_HOSTS || !hosts.every(unnotedHost))
    return c.json(
      {
        error: `hosts must be 0..${MAX_NOTED_HOSTS} rows of GET /admin/sites/unnoted-refusing`,
      },
      400,
    );
  const written = await noteUnnotedHosts(c.env.GAPMAP_DB, hosts);
  log.info("refusing hosts noted (admin)", { count: hosts.length, written });
  return c.json({ hosts: hosts.length, written });
});

// POST /admin/sites/refusing {government_ids} — the sites a session may not ask now: those that
// refused one of our readers (core site-refusals.ts), among these governments' and every website on
// record. For scripts whose addresses come from no queue (scripts/lib/refusing-sites.mjs).
admin.post("/sites/refusing", async (c) => {
  const { government_ids: ids } = await readJson(c.req.raw);
  if (
    !Array.isArray(ids) ||
    ids.length > MAX_REFUSING_GOVERNMENTS ||
    !ids.every((id) => typeof id === "string" && /^[0-9A-Za-z_-]{1,40}$/.test(id))
  )
    return c.json({ error: `government_ids must be 0..${MAX_REFUSING_GOVERNMENTS} ids` }, 400);
  const answers = await loadSiteAnswers(c.env.GAPMAP_DB, ids as string[], { everywhere: true });
  return c.json({ sites: answers.refusing("outside", new Date()) });
});

// POST /admin/sites/refused {url, status?, body?, challenge_header?} — a script met a refusal at this address: its host
// is closed to every reader of ours (core noteSiteAnswer). A page that came with a status that is no
// refusal by itself is kept, to be able to show it was one; `challenge_header`: a firewall's header
// said so, whatever the page shows. Sent by scripts/lib/refusing-sites.mjs.
admin.post("/sites/refused", async (c) => {
  const { url, status, body, challenge_header: byHeader = false } = await readJson(c.req.raw);
  if (typeof url !== "string" || !/^https?:\/\//i.test(url) || siteHostOf(url) === null)
    return c.json({ error: "url must be the http(s) address that refused us" }, 400);
  if (status !== undefined && !isHttpStatus(status))
    return c.json({ error: "status must be the HTTP status it answered with" }, 400);
  if (body !== undefined && (typeof body !== "string" || body.length > MAX_REFUSAL_PAGE_CHARS))
    return c.json({ error: `body must be a page of at most ${MAX_REFUSAL_PAGE_CHARS} chars` }, 400);
  if (typeof byHeader !== "boolean")
    return c.json({ error: "challenge_header must be true or false" }, 400);
  const at = new Date().toISOString();
  const wallKey =
    !byHeader && status !== undefined && body !== undefined && !isRefusalStatus(status)
      ? await keepRefusalPage(c.env.SOURCES, { url, status, at, body }).catch((error: unknown) => {
          log.error("refused page not kept", { error, error_kind: "r2" });
          return null; // the refusal itself is still written down
        })
      : null;
  const answer = { url, reader: "outside", refused: true, at, status, wallKey, byHeader } as const;
  await noteSiteAnswer(c.env.GAPMAP_DB, answer);
  return c.json({ recorded: true });
});
const isHttpStatus = (s: unknown): s is number =>
  Number.isInteger(s) && (s as number) >= 100 && (s as number) <= 999; // some walls answer 999

// POST /admin/sites/misread-refusal {host, reader, reason, page?: {url, status, at, body},
// government_ids?, apply?} —
// one refusal on record was our own misreading of a page the site served with status 200: notes that
// the site answered then, with the page kept as proof (core correctMisreadRefusal). Never lifts a
// 401, 403, 429 or 451, never deletes. A dry run unless `apply` is true.
admin.post("/sites/misread-refusal", async (c) => {
  const {
    host,
    reader,
    reason,
    page,
    government_ids: ids = [],
    apply = false,
  } = await readJson(c.req.raw);
  if (typeof host !== "string" || host === "" || siteHostOf(host) !== host)
    return c.json({ error: "host must be one host, without www." }, 400);
  if (reader !== "worker" && reader !== "outside")
    return c.json({ error: "reader must be worker or outside: whose refusal it is" }, 400);
  if (typeof reason !== "string" || !REQUEUE_REASON_RE.test(reason))
    return c.json({ error: `reason must be a short slug matching ${REQUEUE_REASON_RE}` }, 400);
  if (typeof apply !== "boolean") return c.json({ error: "apply must be true or false" }, 400);
  if (page !== undefined && !isPageRead(page))
    return c.json({ error: "page must be {url, status, at, body} as it was read" }, 400);
  if (!Array.isArray(ids) || ids.length > 20 || !ids.every((id) => typeof id === "string"))
    return c.json({ error: "government_ids must be 0..20 ids" }, 400);
  const out = await correctMisreadRefusal(c.env.GAPMAP_DB, c.env.SOURCES, {
    ...{ host, reader, reason, apply, governmentIds: ids },
    ...(page === undefined ? {} : { page }),
  });
  if (!out.ok) return c.json({ error: out.error }, 409);
  log.info("misread refusal (admin)", { host, reader, reason, applied: out.applied });
  return c.json(out);
});
const isPageRead = (p: unknown): p is NonNullable<MisreadRefusal["page"]> => {
  if (p === null || typeof p !== "object") return false;
  const { url, status, at, body } = p as Record<string, unknown>;
  return (
    typeof url === "string" &&
    isHttpStatus(status) &&
    typeof at === "string" &&
    !Number.isNaN(Date.parse(at)) &&
    typeof body === "string"
  );
};

// POST /admin/websites/requeue {candidate_ids, reason} — send accepted candidates back to be
// checked again (a rule change, or evidence found to be bad): each goes to `pending`, the
// website it gave is withdrawn until a check accepts it again, and every step is logged.
admin.post("/websites/requeue", async (c) => {
  const body = await readJson(c.req.raw);
  const rawIds = body["candidate_ids"];
  const reason = body["reason"];
  if (
    !Array.isArray(rawIds) ||
    rawIds.length === 0 ||
    rawIds.length > MAX_REQUEUE ||
    !rawIds.every((id) => Number.isInteger(id))
  ) {
    return c.json({ error: `candidate_ids must be 1..${MAX_REQUEUE} integers` }, 400);
  }
  if (typeof reason !== "string" || !REQUEUE_REASON_RE.test(reason)) {
    return c.json({ error: `reason must be a short slug matching ${REQUEUE_REASON_RE}` }, 400);
  }
  const summary = await requeueCandidates(c.env.GAPMAP_DB, rawIds as number[], reason);
  log.info("website requeue (admin)", {
    reason,
    count: summary.requeued,
    withdrawn: summary.websitesWithdrawn,
    promoted: summary.websitesPromoted,
    skipped: summary.skipped.length,
  });
  return c.json(summary);
});

// POST /admin/websites/reject {candidate_ids, reason} — an audit verdict: these candidates are not
// their governments' websites (a person or a stronger model read the page). Each is rejected with
// the reason `audit:<reason>`, the website it gave is withdrawn (or goes to the best remaining
// accepted candidate), and the step is logged; no later
// check overturns it. The golden path for what the rules cannot see (a contact card, a page of
// the township for a village); requeue is for re-running accepted candidates under new rules.
// `scope: "host"` limits the audit to each candidate's exact host (www. and the bare host apart,
// AUDIT_HOST_ONLY): for a www. host serving another site than the bare one. Default: every spelling.
admin.post("/websites/reject", async (c) => {
  const body = await readJson(c.req.raw);
  const rawIds = body["candidate_ids"];
  const reason = body["reason"];
  if (
    !Array.isArray(rawIds) ||
    rawIds.length === 0 ||
    rawIds.length > MAX_REQUEUE ||
    !rawIds.every((id) => Number.isInteger(id))
  ) {
    return c.json({ error: `candidate_ids must be 1..${MAX_REQUEUE} integers` }, 400);
  }
  if (typeof reason !== "string" || !REQUEUE_REASON_RE.test(reason)) {
    return c.json({ error: `reason must be a short slug matching ${REQUEUE_REASON_RE}` }, 400);
  }
  const scope = body["scope"];
  if (scope !== undefined && scope !== "host" && scope !== "site") {
    return c.json({ error: `scope must be "host" (exact host only) or "site" (default)` }, 400);
  }
  const summary = await rejectCandidates(c.env.GAPMAP_DB, rawIds as number[], reason, undefined, {
    hostOnly: scope === "host",
  });
  log.info("website audit reject (admin)", {
    reason,
    scope: scope ?? "site",
    count: summary.rejected,
    withdrawn: summary.websitesWithdrawn,
    promoted: summary.websitesPromoted,
    skipped: summary.skipped.length,
  });
  return c.json(summary);
});

// POST /admin/websites/lift-audit {candidate_ids, reason} — undo wrong audit verdicts: each
// listed audit-rejected candidate (and any candidate rejected only as its copy,
// `audit:same_site_as:<id>`) goes back to `pending` with the reason `lifted:<reason>`, and the
// step is logged. Verification then judges it again; websites are not touched here.
admin.post("/websites/lift-audit", async (c) => {
  const body = await readJson(c.req.raw);
  const rawIds = body["candidate_ids"];
  const reason = body["reason"];
  if (
    !Array.isArray(rawIds) ||
    rawIds.length === 0 ||
    rawIds.length > MAX_REQUEUE ||
    !rawIds.every((id) => Number.isInteger(id))
  ) {
    return c.json({ error: `candidate_ids must be 1..${MAX_REQUEUE} integers` }, 400);
  }
  if (typeof reason !== "string" || !REQUEUE_REASON_RE.test(reason)) {
    return c.json({ error: `reason must be a short slug matching ${REQUEUE_REASON_RE}` }, 400);
  }
  const summary = await liftAuditRejections(c.env.GAPMAP_DB, rawIds as number[], reason);
  log.info("website audit lift (admin)", {
    reason,
    count: summary.lifted,
    copies: summary.copiesLifted,
    skipped: summary.skipped.length,
  });
  return c.json(summary);
});

// GET /admin/websites/external-queue?after=<id>&limit=<n>[&scope=weekly] — candidates the external
// checker (scripts/verify-external.mjs) should fetch: blocked or unreachable from Cloudflare's
// network. `scope` narrows it to the weekly check's part and is echoed, so a caller can tell.
admin.get("/websites/external-queue", async (c) => {
  const after = Number.parseInt(c.req.query("after") ?? "0", 10) || 0;
  const limit = Number.parseInt(c.req.query("limit") ?? "200", 10) || 200;
  const scope = c.req.query("scope");
  if (scope !== undefined && scope !== EXTERNAL_WEEKLY_SCOPE)
    return c.json({ error: `scope must be ${EXTERNAL_WEEKLY_SCOPE}` }, 400);
  const items = await externalQueue(c.env.GAPMAP_DB, after, limit, undefined, scope);
  return c.json({
    items,
    next_after: items.length > 0 ? items[items.length - 1]!.id : null,
    ...(scope ? { scope } : {}),
  });
});

/** Bytes of each externally fetched page kept: the assessor reads the first 300 KB. */
const EXTERNAL_BODY_CHARS = 400_000;

/** Parses `blocked_by_robots` of POST /admin/websites/external; null when malformed. */
function parseRobotsBlocked(raw: unknown): RobotsBlocked[] | null {
  if (!Array.isArray(raw) || raw.length > 200) return null;
  const out: RobotsBlocked[] = [];
  for (const item of raw as unknown[]) {
    if (typeof item !== "object" || item === null) return null;
    const b = item as Record<string, unknown>;
    const id = b["candidate_id"];
    const reason = b["reason"];
    const blockedUrl = b["blocked_url"] ?? null;
    if (
      typeof id !== "number" ||
      !Number.isInteger(id) ||
      typeof reason !== "string" ||
      !(ROBOTS_BLOCK_REASONS as readonly string[]).includes(reason) ||
      (blockedUrl !== null &&
        (typeof blockedUrl !== "string" ||
          blockedUrl.length > 2_000 ||
          !/^https?:\/\//i.test(blockedUrl)))
    ) {
      return null;
    }
    out.push({ candidateId: id, reason: reason as RobotsBlockReason, blockedUrl });
  }
  return out;
}

// POST /admin/websites/external {via, pages: [{candidate_id, status, final_url, content_type,
// body, twin?}], no_answer?: [candidate_id], blocked_by_robots?: [{candidate_id, reason, blocked_url?}]}
// — judge pages fetched outside Cloudflare with the cron's rules and writes; log the attempts that
// got no answer and the pages robots.txt did not allow (verdicts untouched).
admin.post("/websites/external", async (c) => {
  const body = await readJson(c.req.raw);
  const via = body["via"];
  const raw = body["pages"];
  const rawNoAnswer = body["no_answer"] ?? [];
  if (
    !Array.isArray(rawNoAnswer) ||
    rawNoAnswer.length > 200 ||
    !rawNoAnswer.every((id) => Number.isInteger(id))
  ) {
    return c.json({ error: "no_answer must be an array of at most 200 candidate ids" }, 400);
  }
  const robotsBlocked = parseRobotsBlocked(body["blocked_by_robots"] ?? []);
  if (robotsBlocked === null) {
    return c.json(
      {
        error:
          "blocked_by_robots must be at most 200 entries of {candidate_id, reason, blocked_url?}",
        reasons: ROBOTS_BLOCK_REASONS,
      },
      400,
    );
  }
  if (typeof via !== "string" || !/^[a-z0-9_-]{1,32}$/.test(via) || !Array.isArray(raw)) {
    return c.json({ error: "via (short slug) and pages (array) are required" }, 400);
  }
  if (raw.length > MAX_EXTERNAL_PAGES) {
    return c.json({ error: `at most ${MAX_EXTERNAL_PAGES} pages per request` }, 400);
  }
  const pages: ExternalPage[] = [];
  for (const item of raw as unknown[]) {
    const p = (typeof item === "object" && item !== null ? item : {}) as Record<string, unknown>;
    const id = p["candidate_id"];
    const status = p["status"];
    const finalUrl = p["final_url"];
    const html = p["body"];
    if (
      typeof id !== "number" ||
      !Number.isInteger(id) ||
      typeof status !== "number" ||
      !Number.isInteger(status) ||
      typeof finalUrl !== "string" ||
      !/^https?:\/\//i.test(finalUrl) ||
      typeof html !== "string"
    ) {
      return c.json(
        { error: "each page needs candidate_id, status (HTTP), final_url (http/https) and body" },
        400,
      );
    }
    const contentType = p["content_type"];
    pages.push({
      candidateId: id,
      twin: p["twin"] === true,
      page: {
        status,
        finalUrl,
        contentType: typeof contentType === "string" ? contentType : null,
        body: html.slice(0, EXTERNAL_BODY_CHARS),
      },
    });
  }
  const summary = await recordExternalPages(
    c.env.GAPMAP_DB,
    c.env.SOURCES,
    pages,
    via,
    undefined,
    rawNoAnswer as number[],
    robotsBlocked,
  );
  log.info("website verify (external)", { via, ...summary, count: summary.checked });
  return c.json(summary);
});

// GET /admin/governments?state=OH&gov_type=township&status=unresolved,none_found&unprobed=1&limit=&offset=
// — active governments, most populous first (≤ MAX_GOVERNMENT_LIST per page): the worklist for
// bulk jobs such as the address probe, and known websites for calibrating them.
admin.get("/governments", async (c) => {
  const unprobed = c.req.query("unprobed") === "1";
  const state = (c.req.query("state") ?? "").toUpperCase();
  const govType = c.req.query("gov_type") ?? "";
  const statuses = (c.req.query("status") ?? "").split(",").filter(Boolean);
  if (state && !/^[A-Z]{2}$/.test(state)) {
    return c.json({ error: "state must be a two-letter USPS code" }, 400);
  }
  if (govType && !(GOV_TYPES as readonly string[]).includes(govType)) {
    return c.json({ error: `gov_type must be one of: ${GOV_TYPES.join(", ")}` }, 400);
  }
  const unknown = statuses.filter((s) => !(WEBSITE_STATUSES as readonly string[]).includes(s));
  if (unknown.length > 0) {
    return c.json({ error: `status must be among: ${WEBSITE_STATUSES.join(", ")}` }, 400);
  }
  const limit = Number.parseInt(c.req.query("limit") ?? "100", 10) || 100;
  const offset = Number.parseInt(c.req.query("offset") ?? "0", 10) || 0;
  const governments = await listGovernments(c.env.GAPMAP_DB, {
    ...(state ? { state } : {}),
    ...(govType ? { govType } : {}),
    statuses,
    unprobed,
    limit,
    offset,
  });
  return c.json({ governments, max_limit: MAX_GOVERNMENT_LIST });
});

// GET /admin/export/page?after=<government id>&limit=1000 — one page of the release export
// (scripts/export-release.mjs): every government, by id, with its website and where each civic
// essential lives. Reads only. Start with after empty; page on with after = next_after until it
// is null.
admin.get("/export/page", async (c) => {
  const after = c.req.query("after") ?? "";
  const raw = c.req.query("limit") ?? String(RELEASE_PAGE_MAX);
  const limit = /^\d+$/.test(raw) ? Number(raw) : NaN;
  if (!(limit >= 1 && limit <= RELEASE_PAGE_MAX)) {
    return c.json({ error: `limit must be an integer from 1 to ${RELEASE_PAGE_MAX}` }, 400);
  }
  const page = await releaseExportPage(c.env.GAPMAP_DB, after, limit);
  return c.json({ ...page, max_limit: RELEASE_PAGE_MAX });
});

// GET /admin/export-v1/page?table=<meetings|agenda_items|agenda_item_votes>&after=<id>&limit=1000
// — one keyset page of a v1 meetings-index file (scripts/export-v1.mjs), only rows that pass the
// api's own gates (core/src/release-v1.ts). Reads only. Start with after=0; page on with
// after = next_after until it is null. Self-hosted meetings page through GET
// /admin/meetings/extractions?with_links=1 instead; the directory through /admin/export/page.
admin.get("/export-v1/page", async (c) => {
  const table = c.req.query("table");
  if (!isV1SqlTable(table)) {
    return c.json(
      { error: `table must be one of ${V1_SQL_TABLES.map((t) => t.name).join(", ")}` },
      400,
    );
  }
  const after = c.req.query("after") ?? "0";
  const raw = c.req.query("limit") ?? String(V1_PAGE_MAX);
  const limit = /^\d+$/.test(raw) ? Number(raw) : NaN;
  if (!/^\d{1,12}$/.test(after) || !(limit >= 1 && limit <= V1_PAGE_MAX)) {
    return c.json(
      { error: `after must be a non-negative integer, limit an integer from 1 to ${V1_PAGE_MAX}` },
      400,
    );
  }
  try {
    const page = await v1ExportPage(c.env.GAPMAP_DB, table, Number(after), limit);
    return c.json({ ...page, max_limit: V1_PAGE_MAX });
  } catch (err) {
    // A stored row that may not be exported (a non-http URL, a bad id): name it, do not retry.
    if (err instanceof V1ExportError) {
      log.warn("v1 export row refused", { error: err, error_kind: "integrity" });
      return c.json({ error: err.message }, 422);
    }
    throw err;
  }
});

// GET /admin/export-v1/count?table=<meetings|agenda_items|agenda_item_votes> — the export's dry
// run: rows and governments that pass the gate, plus the first rows as a size sample. Reads only.
admin.get("/export-v1/count", async (c) => {
  const table = c.req.query("table");
  if (!isV1SqlTable(table)) {
    return c.json(
      { error: `table must be one of ${V1_SQL_TABLES.map((t) => t.name).join(", ")}` },
      400,
    );
  }
  try {
    return c.json(await v1ExportCount(c.env.GAPMAP_DB, table));
  } catch (err) {
    if (err instanceof V1ExportError) {
      log.warn("v1 export row refused", { error: err, error_kind: "integrity" });
      return c.json({ error: err.message }, 422);
    }
    throw err;
  }
});

// The takedown list (core/src/takedowns.ts): a private person asked us to remove their name.
//   GET  /admin/takedowns                                 meeting ids, dates, counts; never the words
//   POST /admin/takedowns {item_id, words: ["Jane Roe"]}  remove the words from all that item's
//                                                         meeting shows (or give meeting_id)
//   POST /admin/takedowns {meeting_id, lift: true}        show the meeting as published again
//   Own-website rows: extraction_id or government_id in place of item_id or meeting_id; the words
//   go from all rows of that government's website.
// A name in a built file (the sewage plants card): list the record, not the name.
//   POST /admin/takedowns {kind: "permit", key: "WI0000001"}   mask that permit's plant and holder
//   POST /admin/takedowns {kind, key, lift: true}              show it as published again
// Answers and logs carry ids and counts, never a word.
admin.get("/takedowns", async (c) =>
  c.json({
    takedowns: await listTakedowns(c.env.GAPMAP_DB),
    records: await listRecordTakedowns(c.env.GAPMAP_DB),
  }),
);

/** Null once no page kept before now can be shown (core/src/takedown-mark.ts), else the answer. */
async function marked(c: Context<{ Bindings: Env }>): Promise<Response | null> {
  try {
    if (!c.env.EXPORTS) throw new Error("the civic-exports bucket is not bound");
    await markTakedown(c.env.EXPORTS, new Date());
    return null;
  } catch (err) {
    log.error("takedown not made: its time could not be stored", {
      error: err,
      error_kind: "takedown_mark",
    });
    return c.json({ error: "nothing was removed: storing the time failed. Send it again" }, 503);
  }
}

admin.post("/takedowns", async (c) => {
  const b: unknown = await c.req.json().catch(() => null);
  if (typeof b !== "object" || b === null || Array.isArray(b))
    return c.json({ error: "send a JSON object" }, 400);
  const { words, lift, kind, key, ...ids } = b as Record<string, unknown>;
  const target = {
    meetingId: ids["meeting_id"],
    itemId: ids["item_id"],
    extractionId: ids["extraction_id"],
    governmentId: ids["government_id"],
  };
  if (lift !== undefined && (lift !== true || words !== undefined))
    return c.json({ error: "send words, or lift: true, not both" }, 400);
  try {
    if (kind !== undefined || key !== undefined) {
      if ([...Object.values(target), words].some((x) => x !== undefined))
        return c.json({ error: "send kind and key alone, or a meeting with words" }, 400);
      const record = parseTakedownRecord(kind, key);
      if (lift) {
        const out = await liftRecordTakedown(c.env.GAPMAP_DB, record.kind, record.key);
        log.info("takedown list changed", { ...record, lifted: true });
        return c.json(out);
      }
      // With no file to look in the request is still kept: the file may come back later.
      const file = await storedPlants(c.env);
      const inFile = file ? permitInFile(file, record.key) : null;
      if (inFile && !inFile.found)
        return c.json({ error: `no ${record.kind} ${record.key} in the file` }, 400);
      const failed = await marked(c);
      if (failed) return failed;
      const out = await addRecordTakedown(c.env.GAPMAP_DB, record.kind, record.key);
      log.info("takedown list changed", { ...record, lifted: false });
      return c.json({ ...out, other_permits: inFile?.other_permits ?? null });
    }
    const failed = lift ? null : await marked(c);
    if (failed) return failed;
    const out = lift
      ? await liftTakedown(c.env.GAPMAP_DB, target)
      : await addTakedown(c.env.GAPMAP_DB, { ...target, words });
    log.info("takedown list changed", {
      place: takedownName(out),
      lifted: lift === true,
    });
    return c.json(out);
  } catch (err) {
    if (err instanceof TakedownInputError) return c.json({ error: err.message }, 400);
    throw err;
  }
});

/**
 * An error from the nightly routes, named in the 500 (these routes need the admin key): a bare
 * "Internal server error" hid why the change check failed after the 2026-12-15 deploy.
 */
function nightlyFailure(c: Context, step: string, err: unknown): Response {
  const name = err instanceof Error ? err.name : typeof err;
  const message = (err instanceof Error ? err.message : String(err)).slice(0, 500);
  log.error("nightly export admin route failed", { error: err, error_kind: "nightly_admin", step });
  return c.json({ error: `${name}: ${message}`, step }, 500);
}

// GET /admin/export-nightly/fingerprint — the nightly public files' change check
// (scripts/nightly-export.mjs): per pack, each source table's row count and latest timestamp
// (core/src/nightly-fingerprint.ts). Aggregates only; reads only. The script compares it with the
// fingerprint of the last build and stops when nothing moved.
admin.get("/export-nightly/fingerprint", async (c) => {
  try {
    return c.json(await nightlyFingerprint(c.env.GAPMAP_DB));
  } catch (err) {
    return nightlyFailure(c, "fingerprint", err);
  }
});

// GET /admin/export-nightly/status — the nightly run in R2 (stage, per-table rows collected, files
// packed, lease) and the latest publication. Reads only (core/src/nightly-job.ts).
admin.get("/export-nightly/status", async (c) => {
  if (!c.env.EXPORTS) return c.json({ error: "the civic-exports bucket is not bound" }, 503);
  return c.json(await nightlyStatus(c.env.EXPORTS));
});

// POST /admin/export-nightly/run?start=1&force=1 — advance the nightly run by one bounded step, the
// same step the cron takes each minute (it answers `busy` while another step holds the lease).
// start=1 begins a run when none is active and the change check says something moved; force=1
// begins one regardless and publishes even if the data is identical. Call it again until it
// answers `published`, `unchanged` or `refused`.
admin.post("/export-nightly/run", async (c) => {
  if (!c.env.EXPORTS) return c.json({ error: "the civic-exports bucket is not bound" }, 503);
  try {
    const out = await runNightlyStep(
      { db: c.env.GAPMAP_DB, bucket: c.env.EXPORTS },
      { start: c.req.query("start") === "1", force: c.req.query("force") === "1" },
    );
    return c.json(out);
  } catch (err) {
    return nightlyFailure(c, "run", err);
  }
});

// POST /admin/export-nightly/remove {dates: ["2026-12-16"]} — lists the public files of these older
// builds with their sizes and changes nothing; with apply: true it deletes them and takes the dates
// out of index.json (core/src/nightly-remove.ts). The published build is always refused.
admin.post("/export-nightly/remove", async (c) => {
  if (!c.env.EXPORTS) return c.json({ error: "the civic-exports bucket is not bound" }, 503);
  const b: unknown = await c.req.json().catch(() => null);
  if (typeof b !== "object" || b === null || Array.isArray(b))
    return c.json({ error: "send a JSON object" }, 400);
  const unknown = Object.keys(b).filter((k) => k !== "dates" && k !== "apply");
  if (unknown.length > 0) return c.json({ error: `unknown field: ${unknown.join(", ")}` }, 400);
  try {
    const out = await removeNightlyBuilds(c.env.EXPORTS, b);
    log.info("older public builds removed", {
      applied: out.applied,
      dates: out.builds.map((x) => x.date).join(", "),
      count: out.builds.reduce((n, x) => n + x.files.length, 0),
    });
    return c.json(out);
  } catch (err) {
    if (err instanceof RemoveBuildsError) return c.json({ error: err.message }, 400);
    return nightlyFailure(c, "remove", err);
  }
});

// GET /admin/websites/stored-pages?after=<candidate id>&limit=1000 — the pages behind the found
// websites and the audit-rejected ones, by candidate id, for scripts/website-rules-replay.mjs
// (re-judges them when the website rules change). Reads only. Page on until next_after is null.
admin.get("/websites/stored-pages", async (c) => {
  const after = c.req.query("after") ?? "0";
  const limit = c.req.query("limit") ?? String(MAX_STORED_PAGE_LIST);
  if (![after, limit].every((x) => /^\d{1,12}$/.test(x)) || Number(limit) < 1)
    return c.json(
      { error: "after and limit must be non-negative integers, limit at least 1" },
      400,
    );
  const page = await listStoredPages(c.env.GAPMAP_DB, Number(after), Number(limit));
  return c.json({ ...page, max_limit: MAX_STORED_PAGE_LIST });
});

// GET /admin/websites/gov-beside?after=<government id>:<candidate id>&limit=500 — governments with an
// accepted .gov address beside a website that is none (core/src/gov-beside.ts). Reads only. Page on
// until next_after is null.
admin.get("/websites/gov-beside", async (c) => {
  const after = /^(\d{1,12}):(\d{1,12})$/.exec(c.req.query("after") ?? "0:0");
  const limit = c.req.query("limit") ?? String(MAX_GOV_BESIDE_LIST);
  if (!after || !/^[1-9]\d{0,5}$/.test(limit))
    return c.json({ error: "after must be <government id>:<candidate id>, limit at least 1" }, 400);
  const from = { governmentId: after[1]!, candidateId: Number(after[2]) };
  return c.json(await listGovBeside(c.env.GAPMAP_DB, from, Number(limit)));
});

// POST /admin/websites/gov-switches {candidate_ids, apply?} — which of these .gov candidates are the
// same site as the website we show (core/src/gov-switch.ts), from their stored pages; with
// apply: true, the .gov becomes the website. {undo: [government ids]} puts the old ones back.
admin.post("/websites/gov-switches", async (c) => {
  const b = await readJson(c.req.raw);
  const unknown = Object.keys(b).filter((k) => !["candidate_ids", "apply", "undo"].includes(k));
  if (unknown.length > 0) return c.json({ error: `unknown field: ${unknown.join(", ")}` }, 400);
  const { candidate_ids: ids, apply = false, undo } = b;
  const few = (v: unknown): v is unknown[] =>
    Array.isArray(v) && v.length > 0 && v.length <= MAX_GOV_SWITCHES;
  if (undo !== undefined) {
    if (ids !== undefined || b["apply"] !== undefined)
      return c.json({ error: "undo goes alone" }, 400);
    if (!few(undo) || !undo.every((id) => typeof id === "string" && /^\d{1,12}$/.test(id)))
      return c.json({ error: `undo must be 1 to ${MAX_GOV_SWITCHES} government ids` }, 400);
    const undone = await undoGovSwitches(c.env.GAPMAP_DB, undo as string[]);
    log.info("website .gov switches undone", { count: undone.filter((u) => u.undone).length });
    return c.json({ undone });
  }
  if (!few(ids) || !ids.every((id) => Number.isInteger(id)))
    return c.json({ error: `candidate_ids must be 1 to ${MAX_GOV_SWITCHES} integers` }, 400);
  if (typeof apply !== "boolean") return c.json({ error: "apply must be true or false" }, 400);
  const items = await runGovSwitches(c.env.GAPMAP_DB, c.env.SOURCES, {
    candidateIds: ids as number[],
    apply,
  });
  const count = items.filter((i) => i.switched).length;
  if (apply) log.info("websites switched to their .gov", { count });
  return c.json({ applied: apply, items });
});

// GET /admin/websites/stored-pages/<candidate id> — that page as stored (JSON: {id, body}), also of
// an accepted candidate that is not the website.
admin.get("/websites/stored-pages/:id", async (c) => {
  const id = c.req.param("id");
  if (!/^\d{1,12}$/.test(id)) return c.json({ error: "id must be a candidate id" }, 400);
  const body = await readStoredPage(c.env.GAPMAP_DB, c.env.SOURCES, Number(id));
  if (body === null) return c.json({ error: "no stored page for this candidate" }, 404);
  return c.json({ id: Number(id), body });
});

// GET /admin/websites/vendor-origins?state=KY&limit=500&offset=0 — governments whose found website
// sits on a hosting vendor's origin (*.civicplus.com, *.wpenginepowered.com, …), most populous
// first (≤ MAX_VENDOR_ORIGIN_LIST SQL rows per page), each with its accepted and pending candidates: the
// worklist for re-verifying them under the origin-aware ranking (scripts/vendor-origins.mjs).
// Reads only. Page on with offset += limit until `done`.
admin.get("/websites/vendor-origins", async (c) => {
  const state = c.req.query("state")?.toUpperCase() ?? null;
  if (state !== null && !/^[A-Z]{2}$/.test(state)) {
    return c.json({ error: "state must be a two-letter USPS code" }, 400);
  }
  const limit = Number.parseInt(c.req.query("limit") ?? "500", 10) || 500;
  const offset = Number.parseInt(c.req.query("offset") ?? "0", 10) || 0;
  const page = await vendorOriginWebsites(c.env.GAPMAP_DB, {
    state,
    limit: Math.min(limit, MAX_VENDOR_ORIGIN_LIST),
    offset,
  });
  return c.json({ ...page, max_limit: MAX_VENDOR_ORIGIN_LIST });
});

// POST /admin/websites/probe {ran_by, results: [{government_id, tried, unknown, proposed[]}]} —
// an address-probe report (scripts/probe-addresses.mjs): stored raw, each proposed page a `guess`
// candidate, and an `address_probe` absence where every lookup was answered and none served a
// page naming the government.
admin.post("/websites/probe", async (c) => {
  const raw = await c.req.text();
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return c.json({ error: "body must be JSON" }, 400);
  }
  const parsed = parseProbe(body);
  if (!parsed.ok) return c.json({ error: parsed.error, max_results: MAX_PROBE_RESULTS }, 400);
  const result = await recordProbe(c.env.GAPMAP_DB, c.env.SOURCES, parsed.value, raw);
  log.info("address probe recorded", {
    snapshot_id: result.snapshotId,
    evidence: result.evidence,
    wikipedia_stale: result.wikipediaStale,
    counts: result.counts,
    status_changed: result.statusChanged,
    count: parsed.value.results.length,
  });
  return c.json(result);
});

// POST /admin/governments/dissolve {ran_by, items: [{government_id, successor_name, successor_id?,
// effective_date, source_url, note?}]} — governments that no longer exist (core/dissolutions.ts):
// stored raw, recorded once each, set inactive.
admin.post("/governments/dissolve", async (c) => {
  const raw = await c.req.text();
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return c.json({ error: "body must be JSON" }, 400);
  }
  const parsed = parseDissolutions(body);
  if (!parsed.ok) return c.json({ error: parsed.error, max_items: MAX_DISSOLUTIONS }, 400);
  const result = await recordDissolutions(c.env.GAPMAP_DB, c.env.SOURCES, parsed.value, raw);
  log.info("dissolutions recorded", {
    snapshot_id: result.snapshotId,
    duplicate: result.duplicate,
    counts: result.counts,
    count: parsed.value.items.length,
  });
  return c.json(result);
});

// POST /admin/websites/refresh-status?state=PA — re-derives the "no website" status of every
// government of the state without an accepted website, from its absences and candidates: run it
// after the rule changes (core/src/website-absence.ts), which no new evidence would trigger.
admin.post("/websites/refresh-status", async (c) => {
  const state = (c.req.query("state") ?? "").toUpperCase();
  if (!/^[A-Z]{2}$/.test(state)) {
    return c.json({ error: "state must be a two-letter USPS code" }, 400);
  }
  const changed = await refreshStateNoneStatus(c.env.GAPMAP_DB, state);
  log.info("website status refreshed", { state, status_changed: changed });
  return c.json({ state, statusChanged: changed });
});

// GET /admin/websites/research-queue?limit=<n>&offset=<n> — governments to research next
// (.claude/skills/website-research): no website, not researched lately, most populous first.
// ?ids=<id>,<id>[&before=<ISO time>] instead lists those governments in the same shape whatever
// their queue state, hiding candidates and absences recorded since `before`: the directory
// pre-pass replays an earlier round with it (scripts/directory-dossier.mjs --ids --before).
admin.get("/websites/research-queue", async (c) => {
  const idsParam = c.req.query("ids");
  if (idsParam !== undefined) {
    const ids = idsParam.split(",").filter(Boolean);
    const before = c.req.query("before");
    if (
      ids.length === 0 ||
      ids.length > MAX_REPLAY_IDS ||
      !ids.every((id) => /^\d{1,12}$/.test(id)) ||
      (before !== undefined && Number.isNaN(Date.parse(before)))
    ) {
      return c.json(
        {
          error: "ids must be 1 to max_items numeric government ids; before an ISO time",
          max_items: MAX_REPLAY_IDS,
        },
        400,
      );
    }
    return c.json({
      items: await researchSubjects(c.env.GAPMAP_DB, ids, {
        ...(before === undefined ? {} : { before: new Date(before).toISOString() }),
      }),
    });
  }
  const limit = Number.parseInt(c.req.query("limit") ?? "25", 10) || 25;
  const offset = Number.parseInt(c.req.query("offset") ?? "0", 10) || 0;
  return c.json({ items: await researchQueue(c.env.GAPMAP_DB, { limit, offset }) });
});

// GET /admin/websites/confirm-queue?limit=<n>&offset=<n> — the confirming pass's queue, each with
// its stored-checks verdict (clearly_none | needs_model, core/confirm-precheck.ts). Read-only.
admin.get("/websites/confirm-queue", async (c) => {
  const limit = Math.min(Math.max(Number.parseInt(c.req.query("limit") ?? "50", 10) || 50, 1), 200);
  const offset = Math.max(Number.parseInt(c.req.query("offset") ?? "0", 10) || 0, 0);
  return c.json({ items: await confirmQueue(c.env.GAPMAP_DB, { limit, offset }) });
});

// POST /admin/websites/research {session, source?, items: [{government_id, url, evidence[],
// note?}], none?: [{government_id, note}]} — store the results file raw as an ai_research
// snapshot, propose each URL as a candidate for the cron to verify, and log every government.
admin.post("/websites/research", async (c) => {
  const raw = await c.req.text();
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return c.json({ error: "body must be JSON" }, 400);
  }
  const parsed = parseResearch(body);
  if (!parsed.ok) {
    return c.json({ error: parsed.error, max_items: MAX_RESEARCH_ITEMS }, 400);
  }
  // A scripted none is stored only for governments that still pass every stored check now and
  // whose record passes the fresh ones (core/confirm-precheck.ts): a hand-written file cannot
  // skip a check.
  if (parsed.value.source === PRECHECK_SOURCE) {
    const bad = await ineligibleForScriptedNone(
      c.env.GAPMAP_DB,
      parsed.value.none.flatMap((n) =>
        n.precheck ? [{ governmentId: n.governmentId, precheck: n.precheck }] : [],
      ),
    );
    if (bad.length > 0) {
      return c.json({ error: "some governments need a model", ineligible: bad }, 409);
    }
  }
  const result = await recordResearch(c.env.GAPMAP_DB, c.env.SOURCES, parsed.value, raw);
  log.info("website research recorded", {
    snapshot_id: result.snapshotId,
    duplicate: result.duplicate,
    counts: result.counts,
    count: result.candidateIds.length,
  });
  return c.json(result);
});

// POST /admin/websites/research-absences/withdraw {government_ids, reason, by} — withdraw research
// "none"s found to be wrong (core withdrawResearchAbsences): each is kept as history with who and
// why, stops counting as evidence, the status is re-derived, and the government is researched
// again. Never writes a website: government_websites changes only by re-derived none status.
admin.post("/websites/research-absences/withdraw", async (c) => {
  const parsed = parseAbsenceWithdraw(await readJson(c.req.raw));
  if (!parsed.ok) return c.json({ error: parsed.error, max_items: MAX_ABSENCE_WITHDRAW }, 400);
  const summary = await withdrawResearchAbsences(c.env.GAPMAP_DB, parsed.value);
  log.info("research absences withdrawn (admin)", {
    reason: parsed.value.reason,
    by: parsed.value.by,
    count: summary.withdrawn,
    skipped: summary.skipped.length,
    status_changed: summary.statusChanged,
  });
  return c.json(summary);
});

// POST /admin/websites/research-not-found/reopen {government_ids, reason, evidence, by} — reopen
// governments recorded `not_found` that were wrong (core reopenNotFound): one logged flow run
// with reason, evidence and who, then the government is back in the research queue. Never writes
// a website or a candidate; a researcher proposes the site and verification accepts it.
admin.post("/websites/research-not-found/reopen", async (c) => {
  const parsed = parseNotFoundReopen(await readJson(c.req.raw));
  if (!parsed.ok) return c.json({ error: parsed.error, max_items: MAX_NOT_FOUND_REOPEN }, 400);
  const summary = await reopenNotFound(c.env.GAPMAP_DB, parsed.value);
  log.info("not found reopened (admin)", {
    reason: parsed.value.reason,
    by: parsed.value.by,
    count: summary.reopened.length,
    skipped: summary.skipped.length,
  });
  return c.json(summary);
});

/** Largest raw file a script may upload (a whole state directory, as fetched). */
const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;

// POST /admin/sources/upload?source=directory_<slug>&source_url=<url>&filename=<name> — store a
// file a script downloaded (a state directory the Worker cannot page through) raw in R2 and
// register it. The body is the file, byte for byte.
admin.post("/sources/upload", async (c) => {
  const source = c.req.query("source") ?? "";
  const sourceUrl = c.req.query("source_url") ?? "";
  const filename = c.req.query("filename") ?? "";
  const slug = source.startsWith("directory_") ? source.slice("directory_".length) : "";
  if (!DIRECTORY_SLUG_RE.test(slug)) {
    return c.json(
      { error: "source must be directory_<state>_<name>, e.g. directory_mi_townships" },
      400,
    );
  }
  if (!/^https?:\/\//.test(sourceUrl) || !/^[A-Za-z0-9._-]{1,100}$/.test(filename)) {
    return c.json(
      { error: "source_url (http/https) and filename ([A-Za-z0-9._-]) are required" },
      400,
    );
  }
  const data = await c.req.arrayBuffer();
  if (data.byteLength === 0 || data.byteLength > MAX_UPLOAD_BYTES) {
    return c.json({ error: `body must be 1..${MAX_UPLOAD_BYTES} bytes` }, 400);
  }
  const snap = await storeUploadedSnapshot(
    c.env.GAPMAP_DB,
    c.env.SOURCES,
    {
      source,
      sourceUrl,
      filename,
      contentType: c.req.header("content-type") ?? "application/octet-stream",
    },
    data,
  );
  log.info("source upload", {
    source,
    snapshot_id: snap.snapshotId,
    duplicate: snap.duplicate,
    bytes: snap.bytes,
  });
  return c.json(snap);
});

// POST /admin/directories/load {snapshot_id, rows: [{name, county, website, ref?}]} — match parsed
// directory rows to the snapshot's state and propose each matched website as a candidate; a row
// with an empty website records that the directory lists the government without one.
admin.post("/directories/load", async (c) => {
  const body = await readJson(c.req.raw);
  const snapshotId = body["snapshot_id"];
  if (typeof snapshotId !== "number" || !Number.isInteger(snapshotId)) {
    return c.json({ error: "snapshot_id (integer) is required" }, 400);
  }
  const parsed = parseDirectoryRows(body["rows"]);
  if (!parsed.ok) return c.json({ error: parsed.error }, 400);
  try {
    const result = await loadDirectoryRows(c.env.GAPMAP_DB, snapshotId, parsed.rows);
    log.info("directory load", {
      snapshot_id: snapshotId,
      counts: result.counts,
      contradicted: result.contradicted,
      status_changed: result.statusChanged,
      count: parsed.rows.length,
    });
    return c.json(result);
  } catch (err) {
    if (err instanceof DirectoryLoadError) return c.json({ error: err.message }, 400);
    throw err;
  }
});

export default admin;
