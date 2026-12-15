/**
 * Website research: governments the automatic sources could not settle, looked up on the web
 * by a research agent or a person (.claude/skills/website-research/SKILL.md).
 *
 * - researchQueue: active governments without a website, most populous first, with what was
 *   already tried; governments researched in the last RESEARCH_REPEAT_DAYS (a not found: the
 *   last NOT_FOUND_REPEAT_DAYS) are skipped, unless
 *   a research "none" of theirs was withdrawn since (withdrawResearchAbsences).
 * - recordResearch: one results file → stored raw in R2 and registered as an `ai_research`
 *   snapshot (.claude/rules/sources.md) → one `website_candidates` row per URL (source `ai` or
 *   `manual`, source_ref `snapshot:<id>`) → one flow_runs row per government. The cron then
 *   verifies the candidates like any other; acceptOnSource (website-verify.ts) says what the
 *   research proves when the page alone is inconclusive. A "none" (searched, no website) is
 *   also recorded as an absence from publisher `research` (website-absence.ts): one of the two
 *   independent voices that confirm a government has no website. A "not_found" (the standard
 *   search of standard-search.ts ran all five steps and found no official site) is a dated
 *   finding, not an absence: the raw file keeps its steps and queries, one flow run marks it, and
 *   the government leaves the queue for NOT_FOUND_REPEAT_DAYS. It is no voice for "no website".
 * @module
 */
import { sha256Hex } from "./sources.js";
import {
  MIN_TWO_QUERY_SEARCHES,
  NOT_FOUND_REPEAT_DAYS,
  SEARCHES_PER_GOVERNMENT,
  STANDARD_SEARCH_SOURCE,
  STANDARD_SEARCH_STEPS,
  TWO_QUERY_TIER_NOTE,
  type StandardSearchStep,
} from "./standard-search.js";
import {
  PRECHECK_SOURCE,
  PRECHECK_VERSION,
  parseAuditBlock,
  parsePrecheckRecord,
  precheckNote,
  type PrecheckRecord,
} from "./confirm-precheck.js";
import {
  RESEARCH_PUBLISHER,
  WITHDRAWN_PUBLISHER_PREFIX,
  absenceStatement,
  refreshNoneStatusStatement,
  WEBSITE_JOIN,
  WEBSITE_STATUS_SQL,
  type WebsiteStatus,
} from "./website-absence.js";
import {
  UNLOADABLE_REF,
  normalizeCandidateUrl,
  RESEARCH_SOURCES,
  REQUEUE_REASON_RE,
} from "./website-verify.js";

export const WEBSITE_RESEARCH_FLOW = "website_research";
/** source_snapshots.source of a stored results file; its source_url is the research session. */
export const RESEARCH_SNAPSHOT_SOURCE = "ai_research";
/** Items + none per request: one request stays well inside a Worker's limits. */
export const MAX_RESEARCH_ITEMS = 100;
/** A government researched more recently than this leaves the queue. */
export const RESEARCH_REPEAT_DAYS = 90;
/** Every status a website_research flow run can carry. */
export const RESEARCH_STATUSES = [
  "proposed",
  "duplicate",
  "none_found",
  "not_found",
  "unknown_government",
] as const;
export type ResearchStatus = (typeof RESEARCH_STATUSES)[number];

const MAX_NOTE = 500;
const MAX_EVIDENCE = 10;

export interface ResearchEvidence {
  url: string;
  note: string;
}
export interface ResearchItem {
  governmentId: string;
  url: string;
  evidence: ResearchEvidence[];
  note: string | null;
  /** The site cannot be loaded from here and research vouches for it (UNLOADABLE_REF). */
  unloadable: boolean;
}
export interface ResearchNone {
  governmentId: string;
  note: string;
  /** Present on a scripted none (source PRECHECK_SOURCE): everything the script checked. */
  precheck?: PrecheckRecord;
}
/** A standard search that ran all five steps and found no official site (ruling v2). */
export interface ResearchNotFound {
  governmentId: string;
  /** When the search ran (ISO time): a not found is a dated finding. */
  searchedAt: string;
  /** The standard-search version that ran (STANDARD_SEARCH_VERSION). */
  version: string;
  /** Step 4's queries as run (at least the four fixed ones). */
  queries: string[];
  /** Each step's result, as the search recorded it (kept whole in the raw file). */
  steps: Record<StandardSearchStep, unknown>;
  note: string | null;
}
/**
 * A government step 4 could not finish: a search failed, was refused or hit the search limit
 * before its four queries ran (standard-search v2). Kept in the raw file only: no flow run, so it
 * stays in the queue and is searched again; never a not found.
 */
export interface ResearchNotSearched {
  governmentId: string;
  note: string | null;
}
export interface ResearchInput {
  /** Where the research happened (the agent session's link); the snapshot's source_url. */
  session: string;
  source: string;
  items: ResearchItem[];
  none: ResearchNone[];
  /** Absent on a results file from before the standard search. */
  notFound?: ResearchNotFound[];
  /** Absent when every government's search finished. */
  notSearched?: ResearchNotSearched[];
}

type Parsed = { ok: true; value: ResearchInput } | { ok: false; error: string };

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const isHttpUrl = (v: unknown): v is string =>
  typeof v === "string" && v.length <= 2_000 && /^https?:\/\/[^\s]+$/i.test(v);
const isGovId = (v: unknown): v is string => typeof v === "string" && /^[0-9A-Za-z]{1,20}$/.test(v);
const note = (v: unknown): string | null =>
  typeof v === "string" && v.trim() !== "" ? v.trim().slice(0, MAX_NOTE) : null;

/** A URL's host, lowercased without `www.` (null for what is not a URL). */
function siteHost(url: string): string | null {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return null;
  }
}

/** The same URL written the other way: trailing slash added or removed. */
export function otherSpelling(url: string): string {
  return url.endsWith("/") ? url.slice(0, -1) : `${url}/`;
}

/** The same URL on the other scheme: http becomes https and the reverse. */
export function otherScheme(url: string): string {
  return url.startsWith("https://") ? `http://${url.slice(8)}` : `https://${url.slice(7)}`;
}

/** Validates a results file (the shape in the website-research skill). */

/** The steps the script records (scriptedStep's keys); web_search is the researcher's own. */
const SCRIPTED_STEPS = STANDARD_SEARCH_STEPS.filter((s) => s !== "web_search");

const isCount = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0;
const isStringList = (v: unknown): v is string[] =>
  Array.isArray(v) && v.every((x) => typeof x === "string");

/** A scripted step's record has the shape scriptedSteps emits and shows the step ran or why not. */
function scriptedStepRecorded(step: unknown): boolean {
  if (!isObject(step)) return false;
  const { checked, answered, naming, walls, gaps } = step;
  return (
    isCount(checked) &&
    isCount(answered) &&
    isStringList(naming) &&
    isStringList(walls) &&
    isStringList(gaps) &&
    (checked > 0 || gaps.length > 0)
  );
}

/** A not found's searched_at may be at most this many days before it is recorded. */
export const NOT_FOUND_MAX_AGE_DAYS = 30;

export function parseResearch(body: unknown, now: Date = new Date()): Parsed {
  if (!isObject(body)) return { ok: false, error: "body must be a JSON object" };
  const { session, items = [], none = [] } = body;
  const notFound = body["not_found"] ?? [];
  const notSearched = body["not_searched"] ?? [];
  const source = body["source"] ?? "ai";
  if (!isHttpUrl(session) || !session.startsWith("https://")) {
    return { ok: false, error: "session must be the https link of the research session" };
  }
  // standard_search: leads the standard search's script settled; the verifier judges the page
  // alone (it is not a research source, so nothing vouches for an inconclusive page).
  const fileSources = [...RESEARCH_SOURCES, STANDARD_SEARCH_SOURCE, PRECHECK_SOURCE];
  if (typeof source !== "string" || !fileSources.includes(source)) {
    return { ok: false, error: `source must be one of: ${fileSources.join(", ")}` };
  }
  if (
    !Array.isArray(items) ||
    !Array.isArray(none) ||
    !Array.isArray(notFound) ||
    !Array.isArray(notSearched)
  ) {
    return { ok: false, error: "items, none, not_found and not_searched must be arrays" };
  }
  if (
    source === STANDARD_SEARCH_SOURCE &&
    (none.length > 0 || notFound.length > 0 || notSearched.length > 0)
  ) {
    return { ok: false, error: "a standard_search file holds only the script's website leads" };
  }
  // script_precheck: the confirming pass's scripted nones (confirm-precheck.ts), nothing else.
  if (
    source === PRECHECK_SOURCE &&
    (items.length > 0 || notFound.length > 0 || notSearched.length > 0)
  ) {
    return { ok: false, error: "a script_precheck file holds only the script's scripted nones" };
  }
  if (source === PRECHECK_SOURCE && !parseAuditBlock(body["audit"])) {
    return {
      ok: false,
      error:
        "a script_precheck file needs the blind check's passing result (audit: {sample, " +
        "sites_found}); confirm-precheck.mjs release adds it",
    };
  }
  const total = items.length + none.length + notFound.length;
  if (total + notSearched.length === 0) return { ok: false, error: "nothing to record" };
  if (notSearched.length > MAX_RESEARCH_ITEMS) {
    return { ok: false, error: `at most ${MAX_RESEARCH_ITEMS} not_searched per request` };
  }
  if (total > MAX_RESEARCH_ITEMS) {
    return {
      ok: false,
      error: `at most ${MAX_RESEARCH_ITEMS} items + none + not_found per request`,
    };
  }
  const parsedItems: ResearchItem[] = [];
  for (const [i, raw] of (items as unknown[]).entries()) {
    const where = `items[${i}]`;
    if (!isObject(raw) || !isGovId(raw["government_id"])) {
      return { ok: false, error: `${where}: government_id is required` };
    }
    const url = isHttpUrl(raw["url"]) ? normalizeCandidateUrl(raw["url"]) : null;
    if (!url) return { ok: false, error: `${where}: url must be an http(s) URL` };
    const evidence = Array.isArray(raw["evidence"]) ? (raw["evidence"] as unknown[]) : [];
    const cited = evidence
      .filter((e): e is Record<string, unknown> => isObject(e) && isHttpUrl(e["url"]))
      .slice(0, MAX_EVIDENCE)
      .map((e) => ({ url: e["url"] as string, note: note(e["note"]) ?? "" }));
    if (cited.length === 0) {
      return { ok: false, error: `${where}: at least one evidence entry with a url is required` };
    }
    let unloadable = false;
    if (raw["unloadable"] !== undefined && raw["unloadable"] !== false) {
      // A site no path can load is accepted on research alone: the evidence must say why it is
      // this government's (website-verify.ts acceptUnloadable).
      const host = siteHost(url);
      const u = raw["unloadable"];
      const indexed = isObject(u) && Array.isArray(u["indexed_pages"]) ? u["indexed_pages"] : [];
      const onSite = indexed.filter((p): p is string => isHttpUrl(p) && siteHost(p) === host);
      const offSite = cited.filter((e) => siteHost(e.url) !== host && e.note !== "");
      if (offSite.length < 2 || onSite.length < 1) {
        return {
          ok: false,
          error:
            `${where}: unloadable needs at least 2 evidence entries on other sites, each with a ` +
            `note, and at least 1 indexed_pages url on ${host ?? "the site"}`,
        };
      }
      unloadable = true;
    }
    parsedItems.push({
      governmentId: raw["government_id"],
      url,
      evidence: cited,
      note: note(raw["note"]),
      unloadable,
    });
  }
  const parsedNone: ResearchNone[] = [];
  for (const [i, raw] of (none as unknown[]).entries()) {
    if (!isObject(raw) || !isGovId(raw["government_id"])) {
      return { ok: false, error: `none[${i}]: government_id is required` };
    }
    if (source === PRECHECK_SOURCE) {
      // The note is generated from the record, never taken from the file, so it says what was
      // checked and that no model did it.
      const precheck = parsePrecheckRecord(raw["precheck"]);
      if (!precheck) {
        return {
          ok: false,
          error: `none[${i}]: a script_precheck none needs a precheck record (${PRECHECK_VERSION})`,
        };
      }
      parsedNone.push({
        governmentId: raw["government_id"],
        note: precheckNote(precheck),
        precheck,
      });
      continue;
    }
    if (raw["precheck"] !== undefined) {
      return { ok: false, error: `none[${i}]: precheck belongs only in a script_precheck file` };
    }
    parsedNone.push({ governmentId: raw["government_id"], note: note(raw["note"]) ?? "" });
  }
  const parsedNotFound: ResearchNotFound[] = [];
  for (const [i, raw] of (notFound as unknown[]).entries()) {
    const where = `not_found[${i}]`;
    if (!isObject(raw) || !isGovId(raw["government_id"])) {
      return { ok: false, error: `${where}: government_id is required` };
    }
    const searchedAt = raw["searched_at"];
    if (typeof searchedAt !== "string" || Number.isNaN(Date.parse(searchedAt))) {
      return { ok: false, error: `${where}: searched_at must be an ISO time` };
    }
    // The 365-day repeat counts from when it is recorded, so record it soon after the search.
    const age = now.getTime() - Date.parse(searchedAt);
    if (age < -60 * 60 * 1000 || age > NOT_FOUND_MAX_AGE_DAYS * 24 * 60 * 60 * 1000) {
      return {
        ok: false,
        error: `${where}: searched_at must be within the last ${NOT_FOUND_MAX_AGE_DAYS} days`,
      };
    }
    const version = raw["version"];
    if (typeof version !== "string" || version.trim() === "" || version.length > 100) {
      return { ok: false, error: `${where}: version (the standard search's) is required` };
    }
    // Four searches is the default; a note saying "two-query tier" lowers the floor to two.
    const twoQueryTier =
      typeof raw["note"] === "string" && raw["note"].toLowerCase().includes(TWO_QUERY_TIER_NOTE);
    const minSearches = twoQueryTier ? MIN_TWO_QUERY_SEARCHES : SEARCHES_PER_GOVERNMENT;
    const queries = raw["queries"];
    if (
      !Array.isArray(queries) ||
      queries.length < minSearches ||
      queries.length > 20 ||
      !queries.every((q) => typeof q === "string" && q.trim() !== "" && q.length <= 300)
    ) {
      return {
        ok: false,
        error: `${where}: queries must list the ${minSearches} to 20 web searches run`,
      };
    }
    const steps = raw["steps"];
    const missing = STANDARD_SEARCH_STEPS.filter((s) => !isObject(steps) || !(s in steps));
    if (missing.length > 0) {
      return {
        ok: false,
        error: `${where}: steps must record every step of the standard search; missing ${missing.join(", ")}`,
      };
    }
    // An empty `{}` is not a record of a step: each scripted step carries what
    // directory-dossier.mjs --standard emits (scriptedSteps), and ran or says why it did not.
    const empty = SCRIPTED_STEPS.filter(
      (s) => !scriptedStepRecorded((steps as Record<string, unknown>)[s]),
    );
    if (empty.length > 0) {
      return {
        ok: false,
        error:
          `${where}: steps ${empty.join(", ")} must copy the standard search's record ` +
          `(checked, answered, naming, walls, gaps), not an empty object; a step with checked 0 ` +
          `must list why in gaps`,
      };
    }
    // A search cut short (a failed or refused search, the search limit) is not searched, never
    // not found: run 2b lost 44 governments' searches to WebSearch's limit (standard-search v2).
    const webSearch = isObject(steps) ? steps["web_search"] : undefined;
    const run = isObject(webSearch) ? webSearch["searches_run"] : undefined;
    if (
      !isObject(webSearch) ||
      webSearch["cut_short"] === true ||
      typeof run !== "number" ||
      !Number.isInteger(run) ||
      run < minSearches
    ) {
      return {
        ok: false,
        error:
          `${where}: steps.web_search.searches_run must count at least ` +
          `${minSearches} searches run; a search cut short goes under not_searched`,
      };
    }
    const answered = [...parsedItems, ...parsedNone].some(
      (x) => x.governmentId === raw["government_id"],
    );
    if (answered || parsedNotFound.some((x) => x.governmentId === raw["government_id"])) {
      return {
        ok: false,
        error: `${where}: ${raw["government_id"]} has another answer in this file; a not found is the only one`,
      };
    }
    parsedNotFound.push({
      governmentId: raw["government_id"],
      searchedAt: new Date(searchedAt).toISOString(),
      version: version.trim(),
      queries: queries as string[],
      steps: steps as Record<StandardSearchStep, unknown>,
      note: note(raw["note"]),
    });
  }
  const parsedNotSearched: ResearchNotSearched[] = [];
  const answeredIds = new Set(
    [...parsedItems, ...parsedNone, ...parsedNotFound].map((x) => x.governmentId),
  );
  for (const [i, raw] of (notSearched as unknown[]).entries()) {
    const where = `not_searched[${i}]`;
    if (!isObject(raw) || !isGovId(raw["government_id"])) {
      return { ok: false, error: `${where}: government_id is required` };
    }
    const id = raw["government_id"];
    if (answeredIds.has(id) || parsedNotSearched.some((x) => x.governmentId === id)) {
      return {
        ok: false,
        error: `${where}: ${id} has another answer in this file; a search cut short has none`,
      };
    }
    parsedNotSearched.push({ governmentId: id, note: note(raw["note"]) });
  }
  return {
    ok: true,
    value: {
      session,
      source,
      items: parsedItems,
      none: parsedNone,
      ...(parsedNotFound.length > 0 ? { notFound: parsedNotFound } : {}),
      ...(parsedNotSearched.length > 0 ? { notSearched: parsedNotSearched } : {}),
    },
  };
}

export interface ResearchResult {
  snapshotId: number;
  r2Key: string;
  /** True when this exact file was recorded before; nothing new was written. */
  duplicate: boolean;
  counts: Record<ResearchStatus, number>;
  candidateIds: number[];
  /** Governments whose search was cut short (kept in the raw file only; they stay in the queue). */
  notSearched: number;
}

/**
 * Records one results file. `raw` is the request body as received: it is what gets stored,
 * byte for byte, so the snapshot is exactly what the researcher sent.
 */
export async function recordResearch(
  db: D1Database,
  bucket: R2Bucket,
  input: ResearchInput,
  raw: string,
  now: Date = new Date(),
): Promise<ResearchResult> {
  const counts = Object.fromEntries(RESEARCH_STATUSES.map((s) => [s, 0])) as Record<
    ResearchStatus,
    number
  >;
  const bytes = new TextEncoder().encode(raw);
  const sha256 = await sha256Hex(bytes.buffer as ArrayBuffer);
  const seen = await db
    .prepare(`SELECT id, r2_key FROM source_snapshots WHERE source = ? AND sha256 = ?`)
    .bind(RESEARCH_SNAPSHOT_SOURCE, sha256)
    .first<{ id: number; r2_key: string }>();
  if (seen) {
    return {
      snapshotId: seen.id,
      r2Key: seen.r2_key,
      duplicate: true,
      counts,
      candidateIds: [],
      notSearched: 0,
    };
  }

  const at = now.toISOString();
  const r2Key = `sources/${RESEARCH_SNAPSHOT_SOURCE}/${at.slice(0, 10)}/${sha256.slice(0, 16)}.json`;
  await bucket.put(r2Key, bytes, {
    httpMetadata: { contentType: "application/json" },
    customMetadata: { sourceUrl: input.session, sha256, fetchedAt: at },
  });
  const snap = await db
    .prepare(
      `INSERT INTO source_snapshots (source, source_url, r2_key, sha256, bytes, fetched_at, row_count, note)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
    )
    .bind(
      RESEARCH_SNAPSHOT_SOURCE,
      input.session,
      r2Key,
      sha256,
      bytes.byteLength,
      at,
      input.items.length + input.none.length + (input.notFound?.length ?? 0),
      `website research (${input.source})`,
    )
    .first<{ id: number }>();
  const snapshotId = snap!.id;

  const notFound = input.notFound ?? [];
  const ids = [...new Set([...input.items, ...input.none, ...notFound].map((x) => x.governmentId))];
  // A file of searches cut short only (not_searched) is stored raw and writes nothing else.
  const { results: known } =
    ids.length === 0
      ? { results: [] as { id: string }[] }
      : await db
          .prepare(
            `SELECT id FROM governments WHERE is_active = 1 AND id IN (${ids.map(() => "?").join(",")})`,
          )
          .bind(...ids)
          .all<{ id: string }>();
  const active = new Set(known.map((g) => g.id));

  const proposals = input.items.filter((it) => active.has(it.governmentId));
  // One row per (government, url): when another source already lists exactly this URL, the
  // research is recorded on another spelling of it (trailing slash toggled, else the other
  // scheme; same page, same site key), so the finding keeps its own source and acceptOnSource can
  // apply to it. fordtownship.org was listed by census and wikidata under both slash spellings, so
  // a research proposal was swallowed as a duplicate and its evidence never reached the verifier
  // (2026-10-15). A research candidate already on exactly this URL stays as it is, except that
  // research now vouching for an unloadable site marks it (it counts as proposed again: it has
  // new evidence to verify).
  const inserted =
    proposals.length === 0
      ? []
      : await db.batch(
          proposals.map((it) =>
            db
              .prepare(
                `INSERT INTO website_candidates (government_id, url, source, source_ref, found_at)
                 SELECT ?,
                        CASE WHEN EXISTS (SELECT 1 FROM website_candidates
                                          WHERE government_id = ? AND url = ?
                                            AND source NOT IN (SELECT value FROM json_each(?)))
                             THEN CASE WHEN EXISTS (SELECT 1 FROM website_candidates
                                                    WHERE government_id = ? AND url = ?
                                                      AND source NOT IN (SELECT value FROM json_each(?)))
                                       THEN ? ELSE ? END
                             ELSE ? END, ?, ?, ?
                 WHERE true
                 ON CONFLICT (government_id, url) DO UPDATE
                   SET source_ref = website_candidates.source_ref || '${UNLOADABLE_REF}'
                   WHERE ? = 1 AND website_candidates.source IN (SELECT value FROM json_each(?))
                     AND website_candidates.source_ref NOT LIKE '%${UNLOADABLE_REF}'
                 RETURNING id`,
              )
              .bind(
                it.governmentId,
                it.governmentId,
                it.url,
                JSON.stringify(RESEARCH_SOURCES),
                it.governmentId,
                otherSpelling(it.url),
                JSON.stringify(RESEARCH_SOURCES),
                otherScheme(it.url),
                otherSpelling(it.url),
                it.url,
                input.source,
                `snapshot:${snapshotId}${it.unloadable ? UNLOADABLE_REF : ""}`,
                at,
                it.unloadable ? 1 : 0,
                JSON.stringify(RESEARCH_SOURCES),
              ),
          ),
        );
  const candidateIds: number[] = [];
  const log = (
    governmentId: string,
    status: ResearchStatus,
    noteText: string | null,
    detail: Record<string, unknown>,
  ) => {
    counts[status]++;
    return db
      .prepare(
        `INSERT INTO flow_runs (flow, subject_id, status, method, note, detail, ran_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        WEBSITE_RESEARCH_FLOW,
        governmentId,
        status,
        input.source,
        noteText,
        JSON.stringify({ snapshot_id: snapshotId, ...detail }),
        at,
      );
  };
  const runs: D1PreparedStatement[] = [];
  proposals.forEach((it, i) => {
    const id = (inserted[i]?.results as { id: number }[] | undefined)?.[0]?.id;
    if (id !== undefined) candidateIds.push(id);
    runs.push(
      log(it.governmentId, id === undefined ? "duplicate" : "proposed", it.url, {
        candidate_id: id ?? null,
        evidence: it.evidence.length,
        ...(it.note ? { note: it.note } : {}),
      }),
    );
  });
  for (const it of input.items) {
    if (!active.has(it.governmentId))
      runs.push(log(it.governmentId, "unknown_government", it.url, {}));
  }
  for (const n of input.none) {
    runs.push(
      log(
        n.governmentId,
        active.has(n.governmentId) ? "none_found" : "unknown_government",
        n.note,
        {},
      ),
    );
    if (active.has(n.governmentId)) {
      runs.push(
        absenceStatement(
          db,
          {
            governmentId: n.governmentId,
            source: input.source,
            publisher: RESEARCH_PUBLISHER,
            sourceRef: `snapshot:${snapshotId}`,
            note: n.note,
          },
          at,
        ),
      );
    }
  }
  // A not found is a dated finding, not a voice for "no website": a flow run only (the steps and
  // queries are in the snapshot), so it never confirms none and never touches government_websites.
  for (const n of notFound) {
    runs.push(
      log(n.governmentId, active.has(n.governmentId) ? "not_found" : "unknown_government", n.note, {
        searched_at: n.searchedAt,
        version: n.version,
        queries: n.queries.length,
      }),
    );
  }
  // Last, so it sees this request's absences and candidates: a "none" may confirm a government
  // has no website; a new candidate holds a confirmation back until it is checked.
  const touched = [...proposals, ...input.none]
    .map((x) => x.governmentId)
    .filter((id) => active.has(id));
  if (touched.length > 0) runs.push(refreshNoneStatusStatement(db, touched, at));
  if (runs.length > 0) await db.batch(runs);
  return {
    snapshotId,
    r2Key,
    duplicate: false,
    counts,
    candidateIds,
    notSearched: input.notSearched?.length ?? 0,
  };
}

export interface ResearchQueueItem {
  id: string;
  name: string;
  gov_type: string;
  state: string;
  county_name: string | null;
  population: number | null;
  /** Every candidate already tried, with its verdict and first reason. */
  candidates: { url: string; source: string; verdict: string; reason: string | null }[];
  /** Every publisher that already said "no website" (website_absences), withdrawn ones included. */
  absences: { publisher: string; note: string | null }[];
}

/**
 * What every queue row carries beside the government: its candidates and absences, as JSON.
 * `asOf` keeps only those recorded before that time (a bound parameter), for a replay.
 */
function queueRowExtras(asOf: boolean): string {
  // As of the cut-off, a candidate judged since then is still pending: its later verdict is the
  // round's outcome (and decides whether a wall can skip).
  const verdict = asOf
    ? `CASE WHEN c.verified_at >= ?1 THEN 'pending' ELSE c.verdict END`
    : "c.verdict";
  const reason = asOf
    ? `CASE WHEN c.verified_at >= ?1 THEN NULL ELSE json_extract(c.reasons, '$[0]') END`
    : "json_extract(c.reasons, '$[0]')";
  return `(SELECT json_group_array(json_object('url', c.url, 'source', c.source,
                        'verdict', ${verdict}, 'reason', ${reason}))
               FROM website_candidates c WHERE c.government_id = q.id
                 ${asOf ? "AND c.found_at < ?1" : ""}) candidates,
              (SELECT json_group_array(json_object('publisher', a.publisher, 'note', a.note))
               FROM (SELECT publisher, note FROM website_absences
                     WHERE government_id = q.id ${asOf ? "AND found_at < ?1" : ""}
                     ORDER BY id) a) absences`;
}

type QueueRow = Omit<ResearchQueueItem, "candidates" | "absences"> & {
  candidates: string | null;
  absences?: string | null;
};

function queueItem(r: QueueRow): ResearchQueueItem {
  return {
    ...r,
    candidates: r.candidates ? (JSON.parse(r.candidates) as ResearchQueueItem["candidates"]) : [],
    absences: r.absences ? (JSON.parse(r.absences) as ResearchQueueItem["absences"]) : [],
  };
}

/**
 * The next governments to research: no website, not researched lately (research since withdrawn
 * does not count), most populous first.
 */
export async function researchQueue(
  db: D1Database,
  opts: { limit: number; offset?: number; now?: Date },
): Promise<ResearchQueueItem[]> {
  const limit = Math.max(1, Math.min(Math.floor(opts.limit), MAX_RESEARCH_ITEMS));
  const offset = Math.max(0, Math.floor(opts.offset ?? 0));
  const nowMs = (opts.now ?? new Date()).getTime();
  const day = 24 * 60 * 60 * 1000;
  const since = new Date(nowMs - RESEARCH_REPEAT_DAYS * day).toISOString();
  // A not found is searched again after NOT_FOUND_REPEAT_DAYS (ruling v2, section 3).
  const notFoundSince = new Date(nowMs - NOT_FOUND_REPEAT_DAYS * day).toISOString();
  const { results } = await db
    .prepare(
      `SELECT q.*,
              ${queueRowExtras(false)}
       FROM (SELECT g.id, g.name, g.gov_type, g.state, g.county_name, g.population
             FROM governments g ${WEBSITE_JOIN}
             WHERE g.is_active = 1 AND ${WEBSITE_STATUS_SQL} IN ('unresolved', 'none_found')
               AND NOT EXISTS (SELECT 1 FROM flow_runs f
                               WHERE f.flow = ? AND f.subject_id = g.id
                                 AND (f.ran_at > ? OR (f.status = 'not_found' AND f.ran_at > ?))
                                 AND NOT EXISTS (SELECT 1 FROM flow_runs x
                                                 WHERE x.flow = '${ABSENCE_WITHDRAW_FLOW}'
                                                   AND x.subject_id = g.id
                                                   AND x.status = 'withdrawn'
                                                   AND x.ran_at >= f.ran_at))
             ORDER BY g.population DESC, g.id
             LIMIT ? OFFSET ?) q
       ORDER BY q.population DESC, q.id`,
    )
    .bind(WEBSITE_RESEARCH_FLOW, since, notFoundSince, limit, offset)
    .all<QueueRow>();
  return results.map(queueItem);
}

/**
 * Named governments in the queue's shape, whatever their queue state (researched lately, or with a
 * website since): the directory pre-pass replays an earlier round with it
 * (scripts/directory-dossier.mjs --ids). In the order asked, each once; unknown ids left out.
 * `before` (ISO time) hides candidates and absences recorded since, so a replay of a round does
 * not show the researcher that round's own answers.
 */
/** Most governments per replay request: with the cut-off, within D1's 100 bound parameters. */
export const MAX_REPLAY_IDS = 90;

export async function researchSubjects(
  db: D1Database,
  ids: readonly string[],
  opts: { before?: string } = {},
): Promise<ResearchQueueItem[]> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return [];
  if (unique.length > MAX_REPLAY_IDS) {
    throw new Error(`at most ${MAX_REPLAY_IDS} governments per request`);
  }
  const first = opts.before === undefined ? 1 : 2;
  const { results } = await db
    .prepare(
      `SELECT q.*,
              ${queueRowExtras(opts.before !== undefined)}
       FROM (SELECT g.id, g.name, g.gov_type, g.state, g.county_name, g.population
             FROM governments g
             WHERE g.id IN (${unique.map((_, i) => `?${i + first}`).join(", ")})) q`,
    )
    // ?1 is the cut-off only when there is one: D1 binds at most 100 parameters.
    .bind(...(opts.before === undefined ? unique : [opts.before, ...unique]))
    .all<QueueRow>();
  const byId = new Map(results.map((r) => [r.id, queueItem(r)]));
  return unique.flatMap((id) => byId.get(id) ?? []);
}

/** flow_runs.flow of a withdrawn research "none" (one row per absence withdrawn). */
export const ABSENCE_WITHDRAW_FLOW = "website_absence_withdraw";
/** Every status an ABSENCE_WITHDRAW_FLOW run can carry. */
export const ABSENCE_WITHDRAW_STATUSES = ["withdrawn"] as const;
/** Governments per withdraw request. */
export const MAX_ABSENCE_WITHDRAW = 200;

export interface AbsenceWithdrawInput {
  governmentIds: string[];
  /** Why, as a short slug (REQUEUE_REASON_RE): `wrong_none`, `site_found_by_hand`. */
  reason: string;
  /** Who withdrew it: a session link or a person's name. */
  by: string;
}

type WithdrawParsed = { ok: true; value: AbsenceWithdrawInput } | { ok: false; error: string };

/** Validates POST /admin/websites/research-absences/withdraw: {government_ids, reason, by}. */
export function parseAbsenceWithdraw(body: unknown): WithdrawParsed {
  if (!isObject(body)) return { ok: false, error: "body must be a JSON object" };
  const ids = body["government_ids"];
  const reason = body["reason"];
  const by = body["by"];
  if (
    !Array.isArray(ids) ||
    ids.length === 0 ||
    ids.length > MAX_ABSENCE_WITHDRAW ||
    !ids.every(isGovId)
  ) {
    return { ok: false, error: `government_ids must be 1..${MAX_ABSENCE_WITHDRAW} government ids` };
  }
  if (typeof reason !== "string" || !REQUEUE_REASON_RE.test(reason)) {
    return { ok: false, error: `reason must be a short slug matching ${REQUEUE_REASON_RE}` };
  }
  if (typeof by !== "string" || by.trim() === "" || by.trim().length > 200) {
    return { ok: false, error: "by (who withdraws it: a session link or a name) is required" };
  }
  return { ok: true, value: { governmentIds: [...new Set(ids)], reason, by: by.trim() } };
}

export interface AbsenceWithdrawSummary {
  /** Research absences withdrawn now. */
  withdrawn: number;
  /** Governments with no research "none" to withdraw (never recorded, or already withdrawn). */
  skipped: string[];
  /** Of the withdrawn governments, how many website statuses changed. */
  statusChanged: number;
  /** Each withdrawn government's website status afterwards. */
  statuses: Record<string, WebsiteStatus>;
}

/**
 * Withdraws research "none"s (publisher RESEARCH_PUBLISHER) found to be wrong, so a later
 * research run looks again. Withdrawn, not deleted: each absence is renamed
 * `withdrawn_research:<id>` with who and why appended to its note, and one flow_runs row
 * (ABSENCE_WITHDRAW_FLOW) records who, why and the absence as it stood. It stops counting
 * toward the government's status (re-derived here, so a confirmed_none it supported drops back),
 * the government re-enters the research queue even if researched within RESEARCH_REPEAT_DAYS,
 * and a new research "none" can be recorded. Never touches a website: government_websites
 * changes only through refreshNoneStatus, which leaves `found` governments alone. One batch: the
 * log, the rename and the status commit together or not at all.
 */
export async function withdrawResearchAbsences(
  db: D1Database,
  input: AbsenceWithdrawInput,
  now: Date = new Date(),
): Promise<AbsenceWithdrawSummary> {
  const at = now.toISOString();
  const { results: rows } = await db
    .prepare(
      `SELECT id, government_id, source, source_ref, found_at, note FROM website_absences
       WHERE publisher = ? AND government_id IN (SELECT value FROM json_each(?))`,
    )
    .bind(RESEARCH_PUBLISHER, JSON.stringify(input.governmentIds))
    .all<{
      id: number;
      government_id: string;
      source: string;
      source_ref: string;
      found_at: string;
      note: string | null;
    }>();
  if (rows.length === 0) {
    return { withdrawn: 0, skipped: input.governmentIds, statusChanged: 0, statuses: {} };
  }
  const stamp = `[withdrawn ${at} by ${input.by}: ${input.reason}]`;
  // One batch, so one transaction, run in order: for each absence the log row first, written only
  // while the row is still a research "none" (an overlapping request that withdrew it first
  // leaves nothing to log), then the rename under the same guard, then the re-derived status.
  const writes: D1PreparedStatement[] = [];
  for (const r of rows) {
    writes.push(
      db
        .prepare(
          `INSERT INTO flow_runs (flow, subject_id, status, method, note, detail, ran_at)
           SELECT ?, ?, 'withdrawn', ?, ?, ?, ?
           WHERE EXISTS (SELECT 1 FROM website_absences WHERE id = ? AND publisher = ?)`,
        )
        .bind(
          ABSENCE_WITHDRAW_FLOW,
          r.government_id,
          input.by.slice(0, 200),
          input.reason,
          JSON.stringify({
            by: input.by,
            absence_id: r.id,
            publisher: RESEARCH_PUBLISHER,
            source: r.source,
            source_ref: r.source_ref,
            found_at: r.found_at,
            note: r.note,
          }),
          at,
          r.id,
          RESEARCH_PUBLISHER,
        ),
      db
        .prepare(
          `UPDATE website_absences
           SET publisher = ? || id, note = substr(COALESCE(note || ' ', '') || ?, 1, 1000)
           WHERE id = ? AND publisher = ?`,
        )
        .bind(
          `${WITHDRAWN_PUBLISHER_PREFIX}${RESEARCH_PUBLISHER}:`,
          stamp,
          r.id,
          RESEARCH_PUBLISHER,
        ),
    );
  }
  writes.push(
    refreshNoneStatusStatement(
      db,
      rows.map((r) => r.government_id),
      at,
    ),
  );
  const out = await db.batch(writes);
  const renamed = rows.filter((_, i) => (out[2 * i]?.meta?.changes ?? 0) > 0);
  const done = new Set(renamed.map((r) => r.government_id));
  const skipped = input.governmentIds.filter((id) => !done.has(id));
  if (renamed.length === 0) return { withdrawn: 0, skipped, statusChanged: 0, statuses: {} };
  const statusChanged = out.at(-1)?.meta?.changes ?? 0;
  const { results: after } = await db
    .prepare(
      `SELECT g.id, ${WEBSITE_STATUS_SQL} AS status FROM governments g ${WEBSITE_JOIN}
       WHERE g.id IN (SELECT value FROM json_each(?))`,
    )
    .bind(JSON.stringify([...done]))
    .all<{ id: string; status: WebsiteStatus }>();
  return {
    withdrawn: renamed.length,
    skipped,
    statusChanged,
    statuses: Object.fromEntries(after.map((r) => [r.id, r.status])),
  };
}

/** Most governments per reopen request. */
export const MAX_NOT_FOUND_REOPEN = 50;
const MAX_REOPEN_EVIDENCE = 500;

export interface NotFoundReopenInput {
  governmentIds: string[];
  /** Why, as a short slug (REQUEUE_REASON_RE): `site_found_by_hand`, `township_city_rule`. */
  reason: string;
  /** What shows the not found was wrong: the URL and what it says (required, up to 500 chars). */
  evidence: string;
  /** Who reopened it: a session link or a person's name. */
  by: string;
}

type ReopenParsed = { ok: true; value: NotFoundReopenInput } | { ok: false; error: string };

/** Validates POST /admin/websites/research-not-found/reopen: {government_ids, reason, evidence, by}. */
export function parseNotFoundReopen(body: unknown): ReopenParsed {
  if (!isObject(body)) return { ok: false, error: "body must be a JSON object" };
  const ids = body["government_ids"];
  const { reason, evidence, by } = body;
  if (
    !Array.isArray(ids) ||
    ids.length === 0 ||
    ids.length > MAX_NOT_FOUND_REOPEN ||
    !ids.every(isGovId)
  ) {
    return { ok: false, error: `government_ids must be 1..${MAX_NOT_FOUND_REOPEN} government ids` };
  }
  if (typeof reason !== "string" || !REQUEUE_REASON_RE.test(reason)) {
    return { ok: false, error: `reason must be a short slug matching ${REQUEUE_REASON_RE}` };
  }
  if (
    typeof evidence !== "string" ||
    evidence.trim() === "" ||
    evidence.trim().length > MAX_REOPEN_EVIDENCE
  ) {
    return {
      ok: false,
      error: `evidence (the URL and what shows the not found was wrong) is required, up to ${MAX_REOPEN_EVIDENCE} characters`,
    };
  }
  if (typeof by !== "string" || by.trim() === "" || by.trim().length > 200) {
    return { ok: false, error: "by (who reopens it: a session link or a name) is required" };
  }
  return {
    ok: true,
    value: { governmentIds: [...new Set(ids)], reason, evidence: evidence.trim(), by: by.trim() },
  };
}

export interface NotFoundReopenSummary {
  /** Governments put back in the research queue now. */
  reopened: string[];
  /** Governments with no standing not_found to reopen (never recorded, found, or already reopened). */
  skipped: string[];
}

/**
 * Reopens governments the standard search recorded as `not_found` (a dated finding that holds
 * NOT_FOUND_REPEAT_DAYS) when that finding is wrong: one ABSENCE_WITHDRAW_FLOW run per government,
 * newer than the not_found run, which the research queue reads as "look again" (researchQueue).
 * The reason, the evidence and who reopened it are logged on that run; the not_found run itself is
 * kept. It writes no website and no candidate: the researcher finds the site and proposes it like
 * any other, and only a verified, accepted candidate sets government_websites.website_url. Only a
 * active government with a not_found run inside NOT_FOUND_REPEAT_DAYS (none reopened since) and
 * no website or confirmed none qualifies: the others are not held out of the queue by it.
 */
export async function reopenNotFound(
  db: D1Database,
  input: NotFoundReopenInput,
  now: Date = new Date(),
): Promise<NotFoundReopenSummary> {
  const at = now.toISOString();
  const ids = input.governmentIds;
  // Only a not_found still holding the government out of the queue is worth reopening.
  const notFoundSince = new Date(
    now.getTime() - NOT_FOUND_REPEAT_DAYS * 24 * 60 * 60 * 1000,
  ).toISOString();
  const writes = ids.map((id) =>
    db
      .prepare(
        `INSERT INTO flow_runs (flow, subject_id, status, method, note, detail, ran_at)
         SELECT ?1, g.id, 'withdrawn', ?2, ?3,
                json_object('kind', 'not_found_reopened', 'by', ?2, 'evidence', ?4,
                            'not_found_ran_at', nf.ran_at), ?5
         FROM governments g
         JOIN (SELECT MAX(ran_at) AS ran_at FROM flow_runs
               WHERE flow = ?6 AND subject_id = ?7 AND status = 'not_found' AND ran_at > ?8) nf
         WHERE g.id = ?7 AND g.is_active = 1 AND nf.ran_at IS NOT NULL
           AND COALESCE((SELECT status FROM government_websites WHERE government_id = g.id),
                        'unresolved') IN ('unresolved', 'none_found')
           AND NOT EXISTS (SELECT 1 FROM flow_runs x
                           WHERE x.flow = ?1 AND x.subject_id = g.id AND x.status = 'withdrawn'
                             AND x.ran_at >= nf.ran_at)`,
      )
      .bind(
        ABSENCE_WITHDRAW_FLOW,
        input.by.slice(0, 200),
        input.reason,
        input.evidence,
        at,
        WEBSITE_RESEARCH_FLOW,
        id,
        notFoundSince,
      ),
  );
  const out = await db.batch(writes);
  const reopened = ids.filter((_, i) => (out[i]?.meta?.changes ?? 0) > 0);
  return { reopened, skipped: ids.filter((id) => !reopened.includes(id)) };
}
