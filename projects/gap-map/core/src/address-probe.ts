/**
 * The address probe: the hostnames a government's website most likely uses, built from its
 * name, type and state ("TOWNSHIP OF WASHINGTON", OH → washingtontwp.org,
 * washington-township.com, washingtontownshipoh.gov, …). A script resolves them and fetches what
 * answers (scripts/probe-addresses.mjs): a page that names the government becomes a `guess`
 * candidate; when no likely address serves one, that is one voice saying the government has no
 * website (publisher `address_probe`, website-absence.ts).
 *
 * Each host carries the pattern that produced it, so calibration on governments whose website
 * is known (probe-addresses.mjs --calibrate) shows which patterns earn their lookups.
 * @module
 */
import { storeUploadedSnapshot } from "./directory.js";
import {
  PROBE_PUBLISHER,
  STRONG_PROBE_PUBLISHER,
  WIKIPEDIA_PUBLISHER_SUFFIX,
  absenceStatement,
  refreshNoneStatusStatement,
} from "./website-absence.js";
import { STATE_NAMES, nameForms, type GovernmentIdentity } from "./website-assess.js";
import { normalizeCandidateUrl } from "./website-verify.js";

export const PROBE_SOURCE = "guess";
/** source_ref prefix of a guess that no probe made: a page on another body's site named it. */
export const HOSTED_PAGE_REF = "hosted_page:";
export { PROBE_PUBLISHER } from "./website-absence.js";
/** source_snapshots.source of a stored probe results file. */
export const PROBE_SNAPSHOT_SOURCE = "address_probe";

export const PROBE_TLDS = ["org", "com", "gov", "net", "us"] as const;

/**
 * The patterns worth a lookup: on the 5,807 townships with a verified website (2026-10-10) the
 * full generator (141 hosts each) produced 79.6% of their addresses; the first 37 patterns make
 * 97.7% of those hits. On the 11,423 municipalities with one (2026-10-11) the full generator
 * produced 84.0%; the last six, which cities use and townships rarely do, bring the list to
 * 97.7% of those too. Re-run `probe-addresses.mjs --calibrate [--type T] --all-patterns` to revise.
 */
export const PROBE_PATTERNS: readonly string[] = [
  "name+type||org",
  "name|st|gov",
  "name+type||com",
  "typeofname|st|gov",
  "name+type|st|gov",
  "typeofname||com",
  "name|st|org",
  "name|-st|gov",
  "typeofname||org",
  "name||org",
  "typeofname||gov",
  "name+type||net",
  "name+type||gov",
  "name+type||us",
  "typeofname|st|com",
  "name|st|com",
  "name||gov",
  "name|statename|org",
  "name+type|st|org",
  "name+type|st|com",
  "name+type|-st|gov",
  "name|statename|gov",
  "name||com",
  "name|st|us",
  "name-type||org",
  "name|statename|com",
  "typeofname|st|org",
  "name-type||com",
  "name+type|statename|com",
  "typeofname||net",
  "name|-st|org",
  "name||net",
  "typeofname||us",
  "name+type|statename|gov",
  "short|st|gov",
  "typeofname|-st|gov",
  "name+type|statename|org",
  "name|-st|com",
  "name|st|net",
  "name||us",
  "name|statename|us",
  "name|statename|net",
  "typeofname|statename|com",
];

/**
 * "No likely address answers" is evidence of no website only where the probe is known to find
 * most websites: calibrated recall at least MIN_PROBE_RECALL over at least
 * MIN_CALIBRATION_SAMPLE governments of that state and type whose website is verified.
 */
export const MIN_PROBE_RECALL = 0.7;
export const MIN_CALIBRATION_SAMPLE = 30;

/**
 * Where a state has no directory, a probe miss and an empty Wikipedia infobox confirm "no
 * website" only if both are measured strong there (user decision 2026-10-11): the probe finds at
 * least MIN_STRONG_PROBE_RECALL of the state's known websites, and at most MAX_WIKIPEDIA_STALE
 * of its Wikipedia blanks (≥ MIN_WIKIPEDIA_SAMPLE of them) name a government whose website is
 * verified. Such misses are recorded under STRONG_PROBE_PUBLISHER.
 */
export const MIN_STRONG_PROBE_RECALL = 0.85;
export const MAX_WIKIPEDIA_STALE = 0.03;
export const MIN_WIKIPEDIA_SAMPLE = 30;

/** Type words as they appear in hostnames, per Census name prefix. */
const HOST_TYPE_WORDS: readonly [RegExp, readonly string[]][] = [
  [/^charter township of /, ["township", "twp", "chartertownship"]],
  [/^(?:civil |metro )?township of /, ["township", "twp"]],
  [/^town of /, ["town", "township"]],
  [/^city of /, ["city"]],
  [/^village of /, ["village"]],
  [/^borough of /, ["borough", "boro"]],
  [/^county of /, ["county", "co"]],
  [/^parish of /, ["parish"]],
];

export interface ProbeHost {
  host: string;
  /** e.g. "name+type|st|org": the label form, the state suffix and the TLD. */
  pattern: string;
}

const label = (s: string) => s.replace(/[^a-z0-9-]/g, "");

/**
 * Likely hostnames for one government, without duplicates. Bare names shorter than 5 letters
 * are only used with a type word or the state (adams.com is no township's site).
 */
export function probeHostnames(
  gov: GovernmentIdentity,
  opts: { allPatterns?: boolean } = {},
): ProbeHost[] {
  const lower = gov.name.toLowerCase().trim();
  const words = HOST_TYPE_WORDS.find(([re]) => re.test(lower))?.[1] ?? [];
  const st = gov.state.toLowerCase();
  const stateName = label((STATE_NAMES[gov.state] ?? "").toLowerCase());
  // The folded compact forms (st joseph → stjoseph, mount → mt) plus the unfolded spelling.
  const rest = lower.includes(" of ") ? lower.slice(lower.indexOf(" of ") + 4) : lower;
  const names = new Set(nameForms(gov).compacts);
  const unfolded = label(rest.replace(/[\s.'’]+/g, ""));
  if (unfolded.length >= 4) names.add(unfolded);

  const forms: [string, string][] = [];
  for (const n of names) {
    for (const w of words) {
      forms.push(
        [`${n}${w}`, "name+type"],
        [`${n}-${w}`, "name-type"],
        [`${w}of${n}`, "typeofname"],
      );
    }
    forms.push([n, n.length >= 5 ? "name" : "short"]);
  }
  const out = new Map<string, string>();
  for (const [base, form] of forms) {
    const suffixes: [string, string][] = [
      [`${base}${st}`, "st"],
      [`${base}-${st}`, "-st"],
      [`${base}${stateName}`, "statename"],
    ];
    if (form !== "short") suffixes.unshift([base, ""]);
    for (const [l, suffix] of suffixes) {
      if (l.length > 63) continue;
      for (const tld of PROBE_TLDS) {
        const host = `${l}.${tld}`;
        if (!out.has(host)) out.set(host, `${form}|${suffix}|${tld}`);
      }
    }
  }
  const keep = new Set(PROBE_PATTERNS);
  return [...out]
    .filter(([, pattern]) => opts.allPatterns === true || keep.has(pattern))
    .map(([host, pattern]) => ({ host, pattern }));
}

/** The registrable host of a website URL, for comparing with probe hosts. */
export function siteHost(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return "";
  }
}

/** Results per request: one request stays well inside a Worker's limits. */
export const MAX_PROBE_RESULTS = 100;
/** Every outcome one government's probe can have. */
export const PROBE_OUTCOMES = [
  "proposed",
  "duplicate",
  "absent",
  "undecided",
  "unknown_government",
] as const;
export type ProbeOutcome = (typeof PROBE_OUTCOMES)[number];

export interface ProbeResult {
  governmentId: string;
  /** Hostnames looked up. */
  tried: number;
  /** Lookups that gave no definite answer (timeouts, resolver errors): no absence then. */
  unknown: number;
  /** Pages that name this government (and its state or county), as fetched. */
  proposed: string[];
}

/** How well the probe finds the state's known websites, measured by the run itself. */
export interface ProbeCalibration {
  state: string;
  govType: string;
  /** Governments of that state and type with a verified website. */
  sample: number;
  /** Share of their websites the probe's hostnames include. */
  recall: number;
}

export interface ProbeInput {
  /** Where the probe ran (script and host), the snapshot's source_url. */
  ranBy: string;
  /**
   * The run's calibration. "Nothing answered" counts as evidence of no website only when it
   * meets MIN_PROBE_RECALL over MIN_CALIBRATION_SAMPLE; null → never.
   */
  calibration: ProbeCalibration | null;
  results: ProbeResult[];
}

/** Validates a probe report. */
export function parseProbe(
  raw: unknown,
): { ok: true; value: ProbeInput } | { ok: false; error: string } {
  if (typeof raw !== "object" || raw === null)
    return { ok: false, error: "body must be an object" };
  const o = raw as Record<string, unknown>;
  if (typeof o["ran_by"] !== "string" || !o["ran_by"]) {
    return { ok: false, error: "ran_by is required" };
  }
  if (!Array.isArray(o["results"]) || o["results"].length === 0) {
    return { ok: false, error: "results must be a non-empty array" };
  }
  if (o["results"].length > MAX_PROBE_RESULTS) {
    return { ok: false, error: `at most ${MAX_PROBE_RESULTS} results per request` };
  }
  const results: ProbeResult[] = [];
  for (const [i, r] of (o["results"] as unknown[]).entries()) {
    const x = (typeof r === "object" && r !== null ? r : {}) as Record<string, unknown>;
    const id = x["government_id"];
    const tried = x["tried"];
    const unknown = x["unknown"];
    const proposed = x["proposed"];
    if (
      typeof id !== "string" ||
      typeof tried !== "number" ||
      typeof unknown !== "number" ||
      !Array.isArray(proposed) ||
      !proposed.every((u) => typeof u === "string" && /^https?:\/\//i.test(u))
    ) {
      return {
        ok: false,
        error: `results[${i}]: government_id, tried, unknown and proposed (http URLs) are required`,
      };
    }
    results.push({
      governmentId: id,
      tried,
      unknown,
      proposed: (proposed as string[]).slice(0, 5),
    });
  }
  const c = o["calibration"];
  let calibration: ProbeCalibration | null = null;
  if (typeof c === "object" && c !== null) {
    const x = c as Record<string, unknown>;
    if (
      typeof x["state"] === "string" &&
      /^[A-Z]{2}$/.test(x["state"]) &&
      typeof x["gov_type"] === "string" &&
      typeof x["sample"] === "number" &&
      typeof x["recall"] === "number"
    ) {
      calibration = {
        state: x["state"],
        govType: x["gov_type"],
        sample: x["sample"],
        recall: x["recall"],
      };
    }
  }
  return { ok: true, value: { ranBy: o["ran_by"].slice(0, 300), calibration, results } };
}

export interface ProbeRecordResult {
  snapshotId: number;
  duplicate: boolean;
  /** Whether this report's misses count as evidence of no website, and how strongly. */
  evidence: "none" | "probe" | "strong";
  /** The state's Wikipedia stale-blank rate when it was measured for a strong decision. */
  wikipediaStale: number | null;
  counts: Record<ProbeOutcome, number>;
  statusChanged: number;
}

/**
 * Records one probe report: stored raw (source `address_probe`), each page proposed as a
 * `guess` candidate for the cron to verify, and — when the report counts as absence evidence
 * and every lookup for a government was answered with no page naming it — one absence from
 * publisher `address_probe`. Re-sending a report changes nothing.
 */
export async function recordProbe(
  db: D1Database,
  bucket: R2Bucket,
  input: ProbeInput,
  raw: string,
  now: Date = new Date(),
): Promise<ProbeRecordResult> {
  const counts = Object.fromEntries(PROBE_OUTCOMES.map((o) => [o, 0])) as Record<
    ProbeOutcome,
    number
  >;
  const snap = await storeUploadedSnapshot(
    db,
    bucket,
    {
      source: PROBE_SNAPSHOT_SOURCE,
      sourceUrl: input.ranBy,
      filename: `probe-${now.getTime()}.json`,
      contentType: "application/json",
    },
    new TextEncoder().encode(raw).buffer as ArrayBuffer,
    now,
  );
  if (snap.duplicate) {
    return {
      snapshotId: snap.snapshotId,
      duplicate: true,
      evidence: "none",
      wikipediaStale: null,
      counts,
      statusChanged: 0,
    };
  }
  // Decided here, not by the script: does this run's calibration make its misses evidence?
  const cal = input.calibration;
  const probeOk =
    cal !== null && cal.sample >= MIN_CALIBRATION_SAMPLE && cal.recall >= MIN_PROBE_RECALL;
  let wikipediaStale: number | null = null;
  let strong = false;
  if (probeOk && cal.recall >= MIN_STRONG_PROBE_RECALL) {
    const w = await db
      .prepare(
        `SELECT COUNT(*) n, SUM(w.status = 'found') found
         FROM website_absences a JOIN governments g ON g.id = a.government_id
         LEFT JOIN government_websites w ON w.government_id = g.id
         WHERE a.publisher = ? AND g.gov_type = ?`,
      )
      // Per type: a state's township articles and its city articles are kept up differently.
      .bind(`directory_${cal.state.toLowerCase()}${WIKIPEDIA_PUBLISHER_SUFFIX}`, cal.govType)
      .first<{ n: number; found: number | null }>();
    if (w && w.n >= MIN_WIKIPEDIA_SAMPLE) {
      wikipediaStale = (w.found ?? 0) / w.n;
      strong = wikipediaStale <= MAX_WIKIPEDIA_STALE;
    }
  }
  const evidence: ProbeRecordResult["evidence"] = strong ? "strong" : probeOk ? "probe" : "none";
  const at = now.toISOString();
  const ref = `snapshot:${snap.snapshotId}`;
  const ids = [...new Set(input.results.map((r) => r.governmentId))];
  const { results: known } = await db
    .prepare(
      `SELECT id FROM governments WHERE is_active = 1 AND id IN (SELECT value FROM json_each(?))`,
    )
    .bind(JSON.stringify(ids))
    .all<{ id: string }>();
  const active = new Set(known.map((g) => g.id));

  const stmts: { kind: "candidate" | "absence"; stmt: D1PreparedStatement }[] = [];
  for (const r of input.results) {
    if (!active.has(r.governmentId)) {
      counts.unknown_government++;
      continue;
    }
    if (r.proposed.length > 0) {
      for (const u of r.proposed) {
        const url = normalizeCandidateUrl(u);
        if (!url) continue;
        stmts.push({
          kind: "candidate",
          stmt: db
            .prepare(
              `INSERT INTO website_candidates (government_id, url, source, source_ref, found_at)
               VALUES (?, ?, ?, ?, ?) ON CONFLICT (government_id, url) DO NOTHING RETURNING id`,
            )
            .bind(r.governmentId, url, PROBE_SOURCE, ref, at),
        });
      }
    } else if (evidence !== "none" && r.unknown === 0 && r.tried > 0) {
      stmts.push({
        kind: "absence",
        stmt: absenceStatement(
          db,
          {
            governmentId: r.governmentId,
            source: PROBE_SOURCE,
            publisher: strong ? STRONG_PROBE_PUBLISHER : PROBE_PUBLISHER,
            sourceRef: ref,
            note:
              `none of ${r.tried} likely addresses serves a page naming it ` +
              `(recall ${cal ? cal.recall.toFixed(3) : "?"}` +
              `${wikipediaStale === null ? "" : `, Wikipedia stale ${wikipediaStale.toFixed(3)}`})`,
          },
          at,
        ),
      });
    } else {
      counts.undecided++;
    }
  }
  const touched = [...active];
  const written = await db.batch([
    ...stmts.map((s) => s.stmt),
    refreshNoneStatusStatement(db, touched, at),
  ]);
  stmts.forEach((s, i) => {
    const added = (written[i]?.results ?? []).length > 0;
    if (s.kind === "absence") counts[added ? "absent" : "duplicate"]++;
    else counts[added ? "proposed" : "duplicate"]++;
  });
  return {
    snapshotId: snap.snapshotId,
    duplicate: false,
    evidence,
    wikipediaStale,
    counts,
    statusChanged: written[stmts.length]?.meta?.changes ?? 0,
  };
}
