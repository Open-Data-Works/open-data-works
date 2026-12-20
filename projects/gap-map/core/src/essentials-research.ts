/**
 * Lane B, layer 2: research on the essentials a crawl could not find — the second publisher an
 * absence needs before it is proven (`confirmed_none`, refreshEssentials in essentials-crawl.ts).
 *
 * Why research and not a stricter crawl rule: a crawl miss is wrong too often to prove anything
 * on its own. On the hand-checked pilot (fixtures/essentials-pilot.json, current detector) 16 of
 * 58 crawl misses were real pages, and on sites with a sitemap of ≥ 20 URLs 10 of 19 were — the
 * "full sitemap, no link, no vendor fingerprint" evidence is exactly what a crawl absence already
 * is. Layer 1 settles the same question the same way (website-absence.ts): a researcher's "none"
 * plus another publisher.
 *
 * - essentialsResearchQueue: the (government, category) pairs a crawl found nothing for on the
 *   current website, with no research yet and no proposed page still open (pending or
 *   unreadable), grouped per government, most populous first.
 * - recordEssentialsResearch: one results file → stored raw in R2 and registered as an
 *   `essentials_research` snapshot (.claude/rules/sources.md) → per entry, either a `research`
 *   absence (the researcher searched the site and found no page) or a `pending` location with
 *   method `research` (it found one; verification judges it like any crawl guess) → one
 *   flow_runs row per entry → government_essentials re-derived.
 *
 * Layer rule (user, 2026-10-14): writes only essential_locations, essential_absences,
 * government_essentials, plus the shared source_snapshots and flow_runs; reads layer 1.
 * @module
 */
import { ESSENTIAL_CATEGORIES } from "./essentials-detect.js";
import {
  LIVE_LOCATION_VERDICTS,
  crawlScope,
  originBehind,
  refreshEssentials,
} from "./essentials-crawl.js";
import type { HostKind } from "./essentials-crawl.js";
import { isPrivateUrl, refusedUrl } from "./refused-urls.js";
import { sha256Hex } from "./sources.js";
import { VENDOR_FINGERPRINTS } from "./vendors.js";
import type { VendorCategory } from "./vendors.js";

export const ESSENTIALS_RESEARCH_FLOW = "essentials_research";
/** source_snapshots.source of a stored results file; its source_url is the research session. */
export const ESSENTIALS_RESEARCH_SNAPSHOT_SOURCE = "essentials_research";
/** essential_absences.publisher and essential_locations.method of research. */
export const ESSENTIALS_RESEARCH_PUBLISHER = "research";
/**
 * Who did the research (flow_runs.method, and the snapshot's note): `ai` an agent session that
 * searched and read pages, `manual` a person, `scan` a script that read a government's own pages
 * for links with no model (scripts/meetings-rediscover.mjs, core meetings-rediscover.ts).
 */
export const ESSENTIALS_RESEARCH_SOURCES = ["ai", "manual", "scan"] as const;
/**
 * Sources that may record a "none": a link scan reads a few pages, so it never proves that a
 * category is absent from a site.
 */
export const ESSENTIALS_RESEARCH_NONE_SOURCES: readonly EssentialsResearchSource[] = [
  "ai",
  "manual",
];
export type EssentialsResearchSource = (typeof ESSENTIALS_RESEARCH_SOURCES)[number];
/** Entries (items + none) per request. */
export const MAX_ESSENTIALS_RESEARCH = 100;
/** Governments per queue page. */
export const MAX_ESSENTIALS_RESEARCH_QUEUE = 100;

/** Every status an essentials_research flow run can carry. */
export const ESSENTIALS_RESEARCH_STATUSES = [
  "absent", // a research absence was recorded
  "proposed", // a page the crawl missed, recorded as a pending location
  "duplicate", // this research was already on record (same absence or same location)
  "off_site", // a "none" with no site: search of the whole current website: not recorded
  "page_scope", // a "none" for a website that is one page on another site: cannot be searched
  "stale", // the website changed since the queue was read: not recorded
  "unknown_government", // no active government with that id: not recorded
  "refused_url", // a sign-in page (refusedUrl): not recorded
] as const;
export type EssentialsResearchStatus = (typeof ESSENTIALS_RESEARCH_STATUSES)[number];

const MAX_NOTE = 500;
const MAX_EVIDENCE = 10;
const MAX_QUERIES = 10;
const MAX_QUERY = 300;

export interface EssentialsResearchEvidence {
  url: string;
  note: string;
}
/** The researcher found the category's page. */
export interface EssentialsResearchItem {
  governmentId: string;
  candidateId: number;
  category: VendorCategory;
  url: string;
  evidence: EssentialsResearchEvidence[];
  note: string | null;
}
/** The researcher searched the website for the category and found no page. */
export interface EssentialsResearchNone {
  governmentId: string;
  candidateId: number;
  category: VendorCategory;
  /** The searches run, e.g. `site:union.gov budget`; one must name the website's host. */
  queries: string[];
  note: string;
}
export interface EssentialsResearchInput {
  /** Where the research happened (the agent session's link); the snapshot's source_url. */
  session: string;
  source: EssentialsResearchSource;
  items: EssentialsResearchItem[];
  none: EssentialsResearchNone[];
}

type Parsed = { ok: true; value: EssentialsResearchInput } | { ok: false; error: string };

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const isHttpUrl = (v: unknown): v is string =>
  typeof v === "string" && v.length <= 2_000 && /^https?:\/\/[^\s]+$/i.test(v);
const isGovId = (v: unknown): v is string => typeof v === "string" && /^[0-9A-Za-z]{1,20}$/.test(v);
const isCategory = (v: unknown): v is VendorCategory =>
  typeof v === "string" && (ESSENTIAL_CATEGORIES as readonly string[]).includes(v);
const text = (v: unknown, max = MAX_NOTE): string | null =>
  typeof v === "string" && v.trim() !== "" ? v.trim().slice(0, max) : null;

const bareHost = (h: string) => h.toLowerCase().replace(/^www\./, "");

/** Parses one entry's (government, website, category) key. */
function entryKey(
  raw: unknown,
  where: string,
):
  | { ok: true; governmentId: string; candidateId: number; category: VendorCategory }
  | { ok: false; error: string } {
  if (!isObject(raw) || !isGovId(raw["government_id"]))
    return { ok: false, error: `${where}: government_id is required` };
  const cid = raw["website_candidate_id"];
  if (typeof cid !== "number" || !Number.isInteger(cid) || cid < 1)
    return { ok: false, error: `${where}: website_candidate_id (from the queue) is required` };
  if (!isCategory(raw["category"]))
    return {
      ok: false,
      error: `${where}: category must be one of ${ESSENTIAL_CATEGORIES.join(", ")}`,
    };
  return {
    ok: true,
    governmentId: raw["government_id"],
    candidateId: cid,
    category: raw["category"],
  };
}

/** Validates a results file (the shape in the civic-essentials skill, "Research"). */
export function parseEssentialsResearch(body: unknown): Parsed {
  if (!isObject(body)) return { ok: false, error: "body must be a JSON object" };
  const { session, items = [], none = [] } = body;
  const source = body["source"] ?? "ai";
  if (!isHttpUrl(session) || !session.startsWith("https://"))
    return { ok: false, error: "session must be the https link of the research session" };
  if (
    typeof source !== "string" ||
    !(ESSENTIALS_RESEARCH_SOURCES as readonly string[]).includes(source)
  )
    return { ok: false, error: `source must be one of: ${ESSENTIALS_RESEARCH_SOURCES.join(", ")}` };
  if (!Array.isArray(items) || !Array.isArray(none))
    return { ok: false, error: "items and none must be arrays" };
  if (items.length + none.length === 0) return { ok: false, error: "nothing to record" };
  if (none.length > 0 && !(ESSENTIALS_RESEARCH_NONE_SOURCES as readonly string[]).includes(source))
    return {
      ok: false,
      error: `source ${source} records found pages only; a "none" needs one of: ${ESSENTIALS_RESEARCH_NONE_SOURCES.join(", ")}`,
    };
  if (items.length + none.length > MAX_ESSENTIALS_RESEARCH)
    return { ok: false, error: `at most ${MAX_ESSENTIALS_RESEARCH} items + none per request` };

  const seen = new Map<string, string>();
  const claim = (key: string, where: string): string | null => {
    const before = seen.get(key);
    if (before) return `${where}: the same government and category as ${before}`;
    seen.set(key, where);
    return null;
  };

  const parsedItems: EssentialsResearchItem[] = [];
  for (const [i, raw] of (items as unknown[]).entries()) {
    const where = `items[${i}]`;
    const k = entryKey(raw, where);
    if (!k.ok) return k;
    const r = raw as Record<string, unknown>;
    if (!isHttpUrl(r["url"])) return { ok: false, error: `${where}: url must be an http(s) URL` };
    const evidence = Array.isArray(r["evidence"]) ? (r["evidence"] as unknown[]) : [];
    const cited = evidence
      .filter((e): e is Record<string, unknown> => isObject(e) && isHttpUrl(e["url"]))
      .slice(0, MAX_EVIDENCE)
      .map((e) => ({ url: e["url"] as string, note: text(e["note"]) ?? "" }));
    if (cited.length === 0)
      return { ok: false, error: `${where}: at least one evidence entry with a url is required` };
    // The file is stored raw (sources rule): an address carrying an email or a token must never
    // reach it, so the whole request is refused and the address is not echoed back.
    // Every evidence entry counts, before any is filtered or capped: the raw text is what is stored.
    const urls = [r["url"], ...evidence.map((e) => (isObject(e) ? e["url"] : undefined))];
    if (urls.some((u) => typeof u === "string" && isPrivateUrl(u)))
      return {
        ok: false,
        error: `${where}: a url carries an email address or a token; remove it (never record one)`,
      };
    // Items and none of one government and category may not disagree, so one key, one entry.
    const dup = claim(`${k.governmentId}|${k.category}`, where);
    if (dup) return { ok: false, error: dup };
    parsedItems.push({
      governmentId: k.governmentId,
      candidateId: k.candidateId,
      category: k.category,
      url: r["url"],
      evidence: cited,
      note: text(r["note"]),
    });
  }

  const parsedNone: EssentialsResearchNone[] = [];
  for (const [i, raw] of (none as unknown[]).entries()) {
    const where = `none[${i}]`;
    const k = entryKey(raw, where);
    if (!k.ok) return k;
    const r = raw as Record<string, unknown>;
    const queries = (Array.isArray(r["queries"]) ? (r["queries"] as unknown[]) : [])
      .map((q) => text(q, MAX_QUERY))
      .filter((q): q is string => q !== null)
      .slice(0, MAX_QUERIES);
    if (queries.length === 0)
      return {
        ok: false,
        error: `${where}: queries (the searches run, one naming the site, e.g. site:x.gov budget) are required`,
      };
    const note = text(r["note"]);
    if (!note) return { ok: false, error: `${where}: note (what was looked at) is required` };
    const dup = claim(`${k.governmentId}|${k.category}`, where);
    if (dup) return { ok: false, error: dup };
    parsedNone.push({
      governmentId: k.governmentId,
      candidateId: k.candidateId,
      category: k.category,
      queries,
      note,
    });
  }
  return {
    ok: true,
    value: {
      session,
      source: source as EssentialsResearchInput["source"],
      items: parsedItems,
      none: parsedNone,
    },
  };
}

/**
 * Whether one of the searches was a search of the website: a `site:` operator (not `-site:`)
 * on exactly its host, with or without `www.` and a path (`site:x.gov budget`,
 * `site:www.x.gov/clerk records`). A subdomain or a look-alike does not count, and a site under
 * a directory of a shared host (in.gov/counties/shelby/) needs that path. A website that is
 * one page on another government's site (crawlScope kind "page") cannot be searched this way:
 * a search of the host is a search of its owner's site, so no "none" is accepted for it.
 */
export function searchedSite(
  websiteUrl: string,
  queries: readonly string[],
  /** Where the website's homepage lands (its candidate's final_url): see originBehind. */
  landingUrl?: string | null,
): boolean {
  const scope = crawlScope(websiteUrl);
  if (!scope || scope.kind === "page") return false;
  // A real domain in front of a vendor origin: the origin, where the pages are, is the same site.
  const origin = originBehind(websiteUrl, landingUrl);
  const sites = [{ host: scope.host, prefix: scope.prefix }];
  if (origin) sites.push({ host: origin, prefix: "/" });
  // The whole website: its root, or for a site under a shared host's directory
  // (in.gov/counties/shelby/) that directory. A narrower folder (site:x.gov/parks) is not.
  const path = (m: RegExpMatchArray) => `${(m[4] ?? "/").replace(/\/+$/, "")}/`.toLowerCase();
  return sites.some(({ host, prefix }) => {
    const h = host.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = new RegExp(`(^|\\s)site:(https?://)?(www\\.)?${h}(/\\S*)?(?=$|\\s)`, "gi");
    return queries.some((q) => [...q.matchAll(re)].some((m) => path(m) === prefix));
  });
}

const VENDOR_RES = Object.values(VENDOR_FINGERPRINTS)
  .flat()
  .map((p) => ({ re: new RegExp(p.pattern, "i"), label: p.label }));

/** own_site on the website's host, vendor for a known platform, else another site. */
export function researchHostKind(
  websiteUrl: string,
  url: string,
  /** Where the website's homepage lands (its candidate's final_url): see originBehind. */
  landingUrl?: string | null,
): { hostKind: HostKind; vendor: string | null } {
  const scope = crawlScope(websiteUrl);
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return { hostKind: "other_site", vendor: null };
  }
  // A real domain in front of a vendor origin: a page on the origin is on the website's own site.
  const origin = originBehind(websiteUrl, landingUrl);
  if (origin && bareHost(u.hostname) === origin) return { hostKind: "own_site", vendor: null };
  // On a page-scoped website (a township's page on the county's site) the host's other pages are
  // the county's: only the page itself, or what lies under its path, is the government's own.
  if (
    scope &&
    bareHost(u.hostname) === scope.host &&
    (scope.kind === "page"
      ? u.pathname.toLowerCase() === scope.prefix
      : `${u.pathname.replace(/\/+$/, "")}/`.toLowerCase().startsWith(scope.prefix))
  )
    return { hostKind: "own_site", vendor: null };
  const vendor = VENDOR_RES.find((v) => v.re.test(url))?.label ?? null;
  return vendor ? { hostKind: "vendor", vendor } : { hostKind: "other_site", vendor: null };
}

export interface EssentialsResearchResult {
  snapshotId: number;
  r2Key: string;
  /** True when this exact file was recorded before; nothing new was written. */
  duplicate: boolean;
  counts: Record<EssentialsResearchStatus, number>;
}

interface Current {
  id: string;
  website_url: string;
  candidate_id: number;
  /** The website candidate's final_url: where its homepage lands (originBehind). */
  landing_url: string | null;
}

/**
 * Records one results file. `raw` is the request body as received: it is what gets stored,
 * byte for byte, so the snapshot is exactly what the researcher sent.
 */
export async function recordEssentialsResearch(
  db: D1Database,
  bucket: R2Bucket,
  input: EssentialsResearchInput,
  raw: string,
  now: Date = new Date(),
): Promise<EssentialsResearchResult> {
  const counts = Object.fromEntries(ESSENTIALS_RESEARCH_STATUSES.map((s) => [s, 0])) as Record<
    EssentialsResearchStatus,
    number
  >;
  const bytes = new TextEncoder().encode(raw);
  const sha256 = await sha256Hex(bytes.buffer as ArrayBuffer);
  // A file is done once its flow runs are logged (the last write). A snapshot without them is
  // a request that failed part-way: the same file sent again finishes it on that snapshot.
  const first = [...input.items, ...input.none][0]!.governmentId;
  const seen = await db
    .prepare(
      `SELECT s.id, s.r2_key,
              EXISTS (SELECT 1 FROM flow_runs f
                      WHERE f.flow = ? AND f.subject_id = ?
                        AND json_extract(f.detail, '$.snapshot_id') = s.id) done
       FROM source_snapshots s WHERE s.source = ? AND s.sha256 = ?`,
    )
    .bind(ESSENTIALS_RESEARCH_FLOW, first, ESSENTIALS_RESEARCH_SNAPSHOT_SOURCE, sha256)
    .first<{ id: number; r2_key: string; done: number }>();
  if (seen?.done) return { snapshotId: seen.id, r2Key: seen.r2_key, duplicate: true, counts };

  const at = now.toISOString();
  const r2Key =
    seen?.r2_key ??
    `sources/${ESSENTIALS_RESEARCH_SNAPSHOT_SOURCE}/${at.slice(0, 10)}/${sha256.slice(0, 16)}.json`;
  if (!seen)
    await bucket.put(r2Key, bytes, {
      httpMetadata: { contentType: "application/json" },
      customMetadata: { sourceUrl: input.session, sha256, fetchedAt: at },
    });
  const snap =
    seen ??
    (await db
      .prepare(
        `INSERT INTO source_snapshots (source, source_url, r2_key, sha256, bytes, fetched_at, row_count, note)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
      )
      .bind(
        ESSENTIALS_RESEARCH_SNAPSHOT_SOURCE,
        input.session,
        r2Key,
        sha256,
        bytes.byteLength,
        at,
        input.items.length + input.none.length,
        `essentials research (${input.source})`,
      )
      .first<{ id: number }>());
  const snapshotId = snap!.id;
  const ref = `snapshot:${snapshotId}`;

  // Layer 1, read only: the website lane A stands behind now, for every government named.
  const ids = [...new Set([...input.items, ...input.none].map((x) => x.governmentId))];
  const { results: known } = await db
    .prepare(
      `SELECT g.id, w.website_url, w.candidate_id, c.final_url AS landing_url
       FROM governments g JOIN government_websites w ON w.government_id = g.id
       LEFT JOIN website_candidates c ON c.id = w.candidate_id
       WHERE g.is_active = 1 AND w.status = 'found' AND w.website_url IS NOT NULL
         AND w.candidate_id IS NOT NULL AND g.id IN (${ids.map(() => "?").join(",")})`,
    )
    .bind(...ids)
    .all<Current>();
  const current = new Map(known.map((g) => [g.id, g]));
  const { results: activeRows } = await db
    .prepare(
      `SELECT id FROM governments WHERE is_active = 1 AND id IN (${ids.map(() => "?").join(",")})`,
    )
    .bind(...ids)
    .all<{ id: string }>();
  const active = new Set(activeRows.map((r) => r.id));

  /** Why an entry cannot be recorded against the current website, or null when it can. */
  const blocked = (e: { governmentId: string; candidateId: number }) =>
    !active.has(e.governmentId)
      ? ("unknown_government" as const)
      : current.get(e.governmentId)?.candidate_id !== e.candidateId
        ? ("stale" as const)
        : null;

  // Writes that may be no-ops (already on record) carry RETURNING, so each one's batch result
  // says whether it was new; flow runs are written after, with the right status.
  type Pending = {
    e: EssentialsResearchItem | EssentialsResearchNone;
    kind: "absent" | "proposed";
    detail: Record<string, unknown>;
    note: string | null;
  };
  const pending: Pending[] = [];
  const writes: D1PreparedStatement[] = [];
  const runs: {
    e: Pending["e"];
    status: EssentialsResearchStatus;
    note: string | null;
    detail: Record<string, unknown>;
  }[] = [];

  for (const it of input.items) {
    // A sign-in page is never recorded (addresses with an email or a token never get this far:
    // parseEssentialsResearch refuses the whole file).
    const refused = refusedUrl(it.url) ?? refusedUrl(it.evidence[0]!.url);
    if (refused !== null) {
      runs.push({ e: it, status: "refused_url", note: null, detail: { refused } });
      continue;
    }
    const why = blocked(it);
    if (why) {
      runs.push({ e: it, status: why, note: it.url, detail: {} });
      continue;
    }
    const site = current.get(it.governmentId)!;
    const { hostKind, vendor } = researchHostKind(site.website_url, it.url, site.landing_url);
    writes.push(
      db
        .prepare(
          `INSERT INTO essential_locations (government_id, website_candidate_id, category, url,
             host_kind, vendor, method, score, label, found_on_url, crawl_id, source_ref, verdict,
             found_at)
           VALUES (?, ?, ?, ?, ?, ?, '${ESSENTIALS_RESEARCH_PUBLISHER}', NULL, NULL, ?, NULL, ?,
             'pending', ?)
           ON CONFLICT (government_id, website_candidate_id, category, url) DO NOTHING
           RETURNING id`,
        )
        .bind(
          it.governmentId,
          it.candidateId,
          it.category,
          it.url,
          hostKind,
          vendor,
          it.evidence[0]!.url,
          ref,
          at,
        ),
    );
    pending.push({
      e: it,
      kind: "proposed",
      note: it.url,
      detail: {
        evidence: it.evidence.length,
        host_kind: hostKind,
        ...(it.note ? { note: it.note } : {}),
      },
    });
  }
  for (const n of input.none) {
    const why = blocked(n);
    if (why) {
      runs.push({ e: n, status: why, note: n.note, detail: {} });
      continue;
    }
    const { website_url: websiteUrl, landing_url: landingUrl } = current.get(n.governmentId)!;
    if (
      crawlScope(websiteUrl)?.kind === "page" ||
      !searchedSite(websiteUrl, n.queries, landingUrl)
    ) {
      const status = crawlScope(websiteUrl)?.kind === "page" ? "page_scope" : "off_site";
      runs.push({ e: n, status, note: n.note, detail: { queries: n.queries } });
      continue;
    }
    writes.push(
      db
        .prepare(
          `INSERT INTO essential_absences (government_id, website_candidate_id, category,
             publisher, source_ref, note, recorded_at)
           VALUES (?, ?, ?, '${ESSENTIALS_RESEARCH_PUBLISHER}', ?, ?, ?)
           ON CONFLICT (government_id, website_candidate_id, category, publisher) DO NOTHING
           RETURNING id`,
        )
        .bind(n.governmentId, n.candidateId, n.category, ref, n.note, at),
    );
    pending.push({ e: n, kind: "absent", note: n.note, detail: { queries: n.queries } });
  }

  const results = writes.length > 0 ? await db.batch(writes) : [];
  pending.forEach((p, i) => {
    const id = (results[i]?.results as { id: number }[] | undefined)?.[0]?.id;
    runs.push({
      e: p.e,
      status: id === undefined ? "duplicate" : p.kind,
      note: p.note,
      detail: { ...p.detail, ...(p.kind === "proposed" ? { location_id: id ?? null } : {}) },
    });
  });

  const log = runs.map((r) => {
    counts[r.status]++;
    return db
      .prepare(
        `INSERT INTO flow_runs (flow, subject_id, status, method, note, detail, ran_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        ESSENTIALS_RESEARCH_FLOW,
        r.e.governmentId,
        r.status,
        input.source,
        r.note,
        JSON.stringify({
          snapshot_id: snapshotId,
          category: r.e.category,
          website_candidate_id: r.e.candidateId,
          ...r.detail,
        }),
        at,
      );
  });
  // After this request's absences and locations: a "none" may prove an absence; a proposed page
  // holds the category open until verification judges it.
  const touched = new Map<string, number>();
  for (const p of pending) touched.set(p.e.governmentId, p.e.candidateId);
  for (const [gid, cid] of touched) await refreshEssentials(db, gid, cid, at);
  // Last: the flow runs mark the file as done (see `seen` above).
  if (log.length > 0) await db.batch(log);
  return { snapshotId, r2Key, duplicate: false, counts };
}

export interface EssentialsResearchQueueItem {
  id: string;
  name: string;
  gov_type: string;
  state: string;
  population: number | null;
  website_url: string;
  website_candidate_id: number;
  /** Categories the crawl found nothing for and nobody has researched yet. */
  categories: VendorCategory[];
  /** Pages the crawl proposed for those categories that verification rejected. */
  rejected: { category: string; url: string }[];
  /**
   * The website is one page on another government's site (crawlScope kind "page"): it cannot be
   * searched with site:, so only a page found counts; a "none" is logged page_scope.
   */
  page_scope: boolean;
}

/**
 * The (government, category) pairs research can settle: the current website was crawled and
 * the crawl recorded an absence (a later standard check that found nothing, `not_found`, keeps
 * the pair here: research can still prove the absence), no research "none" is on record for the category on this
 * website, and no proposed page is still open (pending or unreadable: those need verification,
 * not research). A page research proposed that verification rejected reopens the pair, and is
 * listed with the crawl's rejected guesses.
 */
const PAIRS_SQL = `
SELECT e.government_id gid, e.category
FROM government_essentials e
JOIN government_websites w ON w.government_id = e.government_id
  AND w.candidate_id = e.website_candidate_id AND w.status = 'found'
JOIN governments g ON g.id = e.government_id AND g.is_active = 1
WHERE e.status IN ('none_found', 'not_found')
  AND (?1 IS NULL OR g.state = ?1) AND (?2 IS NULL OR e.category = ?2)
  AND EXISTS (SELECT 1 FROM essential_absences a
              WHERE a.government_id = e.government_id
                AND a.website_candidate_id = e.website_candidate_id
                AND a.category = e.category AND a.publisher = 'crawl')
  AND NOT EXISTS (SELECT 1 FROM essential_absences a
                  WHERE a.government_id = e.government_id
                    AND a.website_candidate_id = e.website_candidate_id
                    AND a.category = e.category AND a.publisher = '${ESSENTIALS_RESEARCH_PUBLISHER}')
  AND NOT EXISTS (SELECT 1 FROM essential_locations l
                  WHERE l.government_id = e.government_id
                    AND l.website_candidate_id = e.website_candidate_id
                    AND l.category = e.category
                    AND l.verdict IN (${LIVE_LOCATION_VERDICTS.map((v) => `'${v}'`).join(", ")}))`;

/** The next governments to research, most populous first, each with its open categories. */
export async function essentialsResearchQueue(
  db: D1Database,
  opts: { limit?: number; offset?: number; state?: string | null; category?: string | null } = {},
): Promise<EssentialsResearchQueueItem[]> {
  const limit = Math.min(Math.max(Math.floor(opts.limit ?? 25), 1), MAX_ESSENTIALS_RESEARCH_QUEUE);
  const offset = Math.max(Math.floor(opts.offset ?? 0), 0);
  const { results } = await db
    .prepare(
      `WITH pairs AS (${PAIRS_SQL})
       SELECT g.id, g.name, g.gov_type, g.state, g.population, w.website_url,
              w.candidate_id AS website_candidate_id,
              (SELECT json_group_array(p.category) FROM pairs p WHERE p.gid = g.id) categories,
              (SELECT json_group_array(json_object('category', l.category, 'url', l.url))
               FROM essential_locations l
               WHERE l.government_id = g.id AND l.website_candidate_id = w.candidate_id
                 AND l.verdict = 'rejected'
                 AND l.category IN (SELECT p.category FROM pairs p WHERE p.gid = g.id)) rejected
       FROM governments g JOIN government_websites w ON w.government_id = g.id
       WHERE g.id IN (SELECT gid FROM pairs)
       ORDER BY g.population DESC, g.id
       LIMIT ?3 OFFSET ?4`,
    )
    .bind(opts.state ?? null, opts.category ?? null, limit, offset)
    .all<
      Omit<EssentialsResearchQueueItem, "categories" | "rejected" | "page_scope"> & {
        categories: string | null;
        rejected: string | null;
      }
    >();
  return results.map((r) => ({
    ...r,
    categories: r.categories ? (JSON.parse(r.categories) as VendorCategory[]) : [],
    rejected: r.rejected ? (JSON.parse(r.rejected) as EssentialsResearchQueueItem["rejected"]) : [],
    page_scope: crawlScope(r.website_url)?.kind === "page",
  }));
}
