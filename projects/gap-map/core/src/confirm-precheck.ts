/**
 * The confirming pass without a model (chief's brief tasks/odw-build-cheap-confirm, rulings/
 * odw-maintenance-cap-10pct). A government whose standard search ended `not_found` and whose
 * state or county directory also lists it without a website needs one more voice before it counts
 * as `confirmed_none` (website-absence.ts). On 2026-12-14 a stronger model supplied that voice for
 * 429 governments at about $0.30 each. Most of those records had nothing a model could add: the
 * stored search, the directories and a fresh scripted re-check already agreed.
 *
 * This module sorts the pass's queue in two, with no model:
 *
 * - `clearly_none`: every check below holds. The record is `none` from publisher `research` with
 *   source `script_precheck`, carrying exactly what was checked (`PrecheckRecord`), so
 *   website-absence.ts derives the status as it does for any research none. Nothing here writes
 *   government_websites.
 * - `needs_model`: anything unusual (a candidate that moved or is unchecked, a lapsed address, a
 *   wall, a gap, a page naming the government, a two-query search). Only these go to an agent.
 *
 * Stage 1 (stored): D1 facts, `ConfirmFacts`, read by CONFIRM_FACTS_SQL. Stage 2 (fresh): the
 * standard search's scripted steps 1, 2, 3 and 5 re-run now (scripts/directory-dossier.mjs
 * --standard, polite fetching, walls honored), `FreshSteps`. The api re-runs stage 1 against D1
 * and the record's claims about it, and re-applies stage 2's rules to the record's fresh results
 * before it stores a scripted none. It cannot see the fetches themselves: the fresh results are
 * the script's own, stored raw with the snapshot.
 * @module
 */
import { LIVE_LEAD_VERDICTS } from "./website-absence.js";

/**
 * Recorded on every scripted none. Bump with any change to the checks below. v2 (2026-12-22): a
 * guessed WordPress.com address that does not exist is absent, not a wall; a guessed Google Sites
 * address that asks for sign-in, or a platform page that answered but was not read, is a gap
 * (directory-dossier.ts, guessedPlatformAnswer).
 */
export const PRECHECK_VERSION = "confirm-precheck-v2";
/** website_absences.source / flow run method of a scripted none (publisher stays `research`). */
export const PRECHECK_SOURCE = "script_precheck";

/** Only a not found from this search version or later counts: v1 predates the four-search floor. */
export const PRECHECK_MIN_SEARCH_VERSION = "standard-search-v2";
/** A not found older than this is searched again, not confirmed (the ruling's 365-day repeat). */
export const PRECHECK_MAX_NOT_FOUND_AGE_DAYS = 365;
/** The fresh scripted re-check must be this recent when the scripted none is recorded. */
export const PRECHECK_MAX_FRESH_AGE_HOURS = 72;
/** Standard search step 4 runs at least this many queries (not the two-query tier). */
export const PRECHECK_MIN_QUERIES = 4;
/** Fraction of clearly-none records a stronger model re-checks blind, as the standing quality check. */
export const PRECHECK_AUDIT_SHARE = 0.1;
export const PRECHECK_AUDIT_MIN = 10;

/** What a researcher's note can say that a script must not paper over. */
export const RED_FLAG_WORDS: readonly { re: RegExp; flag: string }[] = [
  { re: /\blapsed\b/i, flag: "lapsed address" },
  {
    re: /\b(?:403|406|503)\b|\bwall(?:s|ed)?\b|\bfirewall|\bblocked\b|\brobots\b|\bchallenge\b|\bcaptcha\b/i,
    flag: "wall or blocked page",
  },
  { re: /\bparked\b|\bexpired\b|\bfor sale\b/i, flag: "parked or expired domain" },
  { re: /\bhack(?:ed)?\b/i, flag: "possibly hacked site" },
  {
    re: /\bdissol|\bmerged? into\b|\bconsolidat|\bincorporated as\b/i,
    flag: "may no longer exist",
  },
  { re: /\bnear[- ]miss\b/i, flag: "near miss" },
  { re: /\bunloadable\b|\btimed? out\b|\bno dns\b/i, flag: "site that does not answer" },
  { re: /\btwo[- ]quer(?:y|ies)\b/i, flag: "two-query tier" },
  { re: /\bdepartment site\b|\bchamber of commerce\b/i, flag: "department or chamber site" },
];

/** Directory-like publishers that say "no website" (a source naming it, not a guess of ours). */
const HINT_ONLY = new Set(["directory_pa_oor"]);
const isIndependentVoice = (publisher: string): boolean =>
  publisher !== "research" &&
  !HINT_ONLY.has(publisher) &&
  !publisher.startsWith("withdrawn_") &&
  (publisher.startsWith("directory_") || publisher === "address_probe");

/** Stage 1 input: one government's stored facts (CONFIRM_FACTS_SQL columns, parsed). */
export interface ConfirmFacts {
  governmentId: string;
  active: boolean;
  /** government_websites.status, `unresolved` when there is no row. */
  status: string;
  /** Distinct non-research, non-withdrawn absence publishers. */
  absencePublishers: string[];
  /** Candidate counts by verdict. */
  candidates: Record<string, number>;
  /** Latest `not_found` flow run, or null. */
  notFound: { ranAt: string; version: string; queries: number; note: string | null } | null;
  /** A research absence is already on record (the pass has nothing to add). */
  hasResearchAbsence: boolean;
  /**
   * An earlier none or not_found of this government was withdrawn or reopened as wrong (a
   * website_absence_withdraw run, or a withdrawn_* absence): someone found a reason to doubt the
   * stored evidence, so a model looks again and a script never re-records it.
   */
  wasWithdrawn: boolean;
}

/** One fresh scripted step, as scriptedSteps (standard-search.ts) emits it. */
export interface FreshStep {
  checked: number;
  answered: number;
  naming: string[];
  walls: string[];
  gaps: string[];
  lapsed?: string[];
  /** Guessed platform addresses that do not exist: no evidence of a site, so never a reason. */
  absent?: string[];
}
export const FRESH_STEP_NAMES = [
  "registries",
  "parent_pages",
  "address_probes",
  "hosting_platforms",
] as const;
export type FreshStepName = (typeof FRESH_STEP_NAMES)[number];
export interface FreshSteps {
  /** When the script ran. */
  checkedAt: string;
  steps: Record<FreshStepName, FreshStep>;
  /** The standard search's own settlement of that run (`model` or `skip` never confirm). */
  settlement: "model" | "website" | "skip";
}

export type ConfirmOutcome = "clearly_none" | "needs_model";
export interface ConfirmVerdict {
  outcome: ConfirmOutcome;
  /** Why it needs a model (empty for clearly_none), each a short stable phrase. */
  reasons: string[];
}

/** The N of `standard-search-vN…`; 0 for anything else. */
const searchVersionNumber = (version: string): number =>
  Number(/^standard-search-v(\d+)/.exec(version)?.[1] ?? 0);

const wordCount = (n: number, w: string) => `${n} ${w}`;

/** Stage 1: the stored facts alone. Used for the queue and for the replay. */
export function classifyStored(f: ConfirmFacts, now: Date = new Date()): ConfirmVerdict {
  const reasons: string[] = [];
  if (!f.active) reasons.push("government is not active");
  if (f.status === "found") reasons.push("already has a website");
  if (f.status === "confirmed_none") reasons.push("already confirmed none");
  if (f.hasResearchAbsence) reasons.push("a research none is already on record");
  if (f.wasWithdrawn) reasons.push("an earlier none or not_found was withdrawn or reopened");
  if (!f.notFound) reasons.push("no not_found record: the standard search has not run");
  else {
    if (searchVersionNumber(f.notFound.version) < searchVersionNumber(PRECHECK_MIN_SEARCH_VERSION))
      reasons.push(`not_found from ${f.notFound.version || "an unknown version"}`);
    if (f.notFound.queries < PRECHECK_MIN_QUERIES)
      reasons.push(wordCount(f.notFound.queries, "queries ran (needs 4)"));
    const age = now.getTime() - Date.parse(f.notFound.ranAt);
    if (!(age <= PRECHECK_MAX_NOT_FOUND_AGE_DAYS * 86_400_000))
      reasons.push("not_found is older than 365 days");
    if (!f.notFound.note || f.notFound.note.trim() === "")
      reasons.push("not_found has no note saying what was seen");
    for (const { re, flag } of RED_FLAG_WORDS)
      if (f.notFound.note && re.test(f.notFound.note)) reasons.push(`not_found note: ${flag}`);
  }
  if (!f.absencePublishers.some(isIndependentVoice))
    reasons.push("no directory or probe independently lists it without a website");
  for (const v of LIVE_LEAD_VERDICTS)
    if ((f.candidates[v] ?? 0) > 0) reasons.push(`a candidate is ${v}`);
  if ((f.candidates["unreachable"] ?? 0) > 0)
    reasons.push("a candidate was unreachable (the site may have moved)");
  return { outcome: reasons.length === 0 ? "clearly_none" : "needs_model", reasons };
}

/** Stage 2: the fresh scripted re-check of steps 1, 2, 3 and 5. */
export function classifyFresh(fresh: FreshSteps | null, now: Date = new Date()): ConfirmVerdict {
  if (!fresh) return { outcome: "needs_model", reasons: ["no fresh scripted re-check"] };
  const reasons: string[] = [];
  const age = now.getTime() - Date.parse(fresh.checkedAt);
  if (!(age >= -3_600_000 && age <= PRECHECK_MAX_FRESH_AGE_HOURS * 3_600_000))
    reasons.push("fresh re-check is not from the last 72 hours");
  if (fresh.settlement !== "model") reasons.push(`the script settled it as ${fresh.settlement}`);
  for (const name of FRESH_STEP_NAMES) {
    const s = fresh.steps[name] as FreshStep | undefined;
    if (!s) {
      reasons.push(`${name}: not recorded`);
      continue;
    }
    if (s.checked === 0) reasons.push(`${name}: nothing was checked`);
    if (s.naming.length > 0) reasons.push(`${name}: a page names the government`);
    if (s.walls.length > 0) reasons.push(`${name}: a wall was met`);
    if (s.gaps.length > 0) reasons.push(`${name}: a gap (${s.gaps[0]})`);
    if ((s.lapsed?.length ?? 0) > 0) reasons.push(`${name}: a listed address lapsed`);
  }
  return { outcome: reasons.length === 0 ? "clearly_none" : "needs_model", reasons };
}

/** Both stages: clearly none only when both agree. */
export function classifyConfirm(
  facts: ConfirmFacts,
  fresh: FreshSteps | null,
  now: Date = new Date(),
): ConfirmVerdict {
  const reasons = [...classifyStored(facts, now).reasons, ...classifyFresh(fresh, now).reasons];
  return { outcome: reasons.length === 0 ? "clearly_none" : "needs_model", reasons };
}

/** What a scripted none records: exactly what was checked, in the results file and its snapshot. */
export interface PrecheckRecord {
  version: typeof PRECHECK_VERSION;
  stored: {
    not_found_at: string;
    not_found_version: string;
    queries: number;
    voices: string[];
    candidates: Record<string, number>;
  };
  fresh: FreshSteps;
}

export function buildPrecheckRecord(facts: ConfirmFacts, fresh: FreshSteps): PrecheckRecord {
  return {
    version: PRECHECK_VERSION,
    stored: {
      not_found_at: facts.notFound?.ranAt ?? "",
      not_found_version: facts.notFound?.version ?? "",
      queries: facts.notFound?.queries ?? 0,
      voices: [...facts.absencePublishers].sort(),
      candidates: facts.candidates,
    },
    fresh,
  };
}

/** The absence note: short, and says it was a script, never a model or a person. */
export function precheckNote(r: PrecheckRecord): string {
  const checked = FRESH_STEP_NAMES.map((n) => `${n} ${r.fresh.steps[n].checked}`).join(", ");
  const note =
    `${PRECHECK_VERSION}, scripted (no model): not_found ${r.stored.not_found_at.slice(0, 10)} ` +
    `(${r.stored.not_found_version}, ${r.stored.queries} queries); listed without a website by ` +
    `${r.stored.voices.join(", ")}; re-checked ${r.fresh.checkedAt.slice(0, 10)}: ${checked} ` +
    `fetched, none named it, no wall, gap or lapsed address.`;
  return note.slice(0, 500);
}

/** Parses an untrusted precheck block from a results file; null when it is not one. */
export function parsePrecheckRecord(raw: unknown): PrecheckRecord | null {
  const isObj = (v: unknown): v is Record<string, unknown> =>
    typeof v === "object" && v !== null && !Array.isArray(v);
  const strs = (v: unknown): v is string[] =>
    Array.isArray(v) && v.every((x) => typeof x === "string" && x.length <= 500);
  const count = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0;
  if (!isObj(raw) || raw["version"] !== PRECHECK_VERSION) return null;
  const { stored, fresh } = raw;
  if (!isObj(stored) || !isObj(fresh)) return null;
  const candidates = stored["candidates"];
  if (
    typeof stored["not_found_at"] !== "string" ||
    typeof stored["not_found_version"] !== "string" ||
    !count(stored["queries"]) ||
    !strs(stored["voices"]) ||
    !isObj(candidates) ||
    !Object.values(candidates).every(count)
  )
    return null;
  const steps = fresh["steps"];
  if (
    typeof fresh["checkedAt"] !== "string" ||
    Number.isNaN(Date.parse(fresh["checkedAt"])) ||
    !["model", "website", "skip"].includes(String(fresh["settlement"])) ||
    !isObj(steps)
  )
    return null;
  const out = {} as Record<FreshStepName, FreshStep>;
  for (const name of FRESH_STEP_NAMES) {
    const s = steps[name];
    if (
      !isObj(s) ||
      !count(s["checked"]) ||
      !count(s["answered"]) ||
      !strs(s["naming"]) ||
      !strs(s["walls"]) ||
      !strs(s["gaps"]) ||
      (s["lapsed"] !== undefined && !strs(s["lapsed"])) ||
      (s["absent"] !== undefined && !strs(s["absent"]))
    )
      return null;
    out[name] = {
      checked: s["checked"],
      answered: s["answered"],
      naming: s["naming"],
      walls: s["walls"],
      gaps: s["gaps"],
      ...(s["lapsed"] !== undefined ? { lapsed: s["lapsed"] } : {}),
      ...(s["absent"] !== undefined ? { absent: s["absent"] } : {}),
    };
  }
  return {
    version: PRECHECK_VERSION,
    stored: {
      not_found_at: stored["not_found_at"],
      not_found_version: stored["not_found_version"],
      queries: stored["queries"],
      voices: stored["voices"],
      candidates: candidates as Record<string, number>,
    },
    fresh: {
      checkedAt: new Date(fresh["checkedAt"]).toISOString(),
      settlement: fresh["settlement"] as FreshSteps["settlement"],
      steps: out,
    },
  };
}

/**
 * Stored facts for governments, one row each (`?` = a JSON array of ids). The columns map onto
 * ConfirmFacts through `factsFromRow`. Ops query 60 is a LIKE-based approximation for counts
 * only; this text and classifyStored are the authority.
 */
export const CONFIRM_FACTS_SQL = `
SELECT g.id AS id,
       g.is_active AS active,
       COALESCE(w.status, 'unresolved') AS status,
       (SELECT json_group_array(p) FROM (
          SELECT DISTINCT a.publisher AS p FROM website_absences a
          WHERE a.government_id = g.id AND a.publisher <> 'research'
            AND a.publisher NOT LIKE 'withdrawn\\_%' ESCAPE '\\'
          ORDER BY 1)) AS publishers,
       (SELECT json_group_object(verdict, n) FROM (
          SELECT k.verdict AS verdict, count(*) AS n FROM website_candidates k
          WHERE k.government_id = g.id GROUP BY k.verdict)) AS candidates,
       EXISTS (SELECT 1 FROM website_absences a
               WHERE a.government_id = g.id AND a.publisher = 'research') AS has_research,
       (EXISTS (SELECT 1 FROM website_absences a
                WHERE a.government_id = g.id AND a.publisher LIKE 'withdrawn\\_%' ESCAPE '\\')
        OR EXISTS (SELECT 1 FROM flow_runs x
                   WHERE x.flow = 'website_absence_withdraw' AND x.subject_id = g.id
                     AND x.status = 'withdrawn')) AS was_withdrawn,
       nf.ran_at AS nf_ran_at,
       json_extract(nf.detail, '$.version') AS nf_version,
       json_extract(nf.detail, '$.queries') AS nf_queries,
       nf.note AS nf_note
FROM governments g
LEFT JOIN government_websites w ON w.government_id = g.id
LEFT JOIN flow_runs nf ON nf.id = (
  SELECT MAX(r.id) FROM flow_runs r
  WHERE r.flow = 'website_research' AND r.status = 'not_found' AND r.subject_id = g.id)
WHERE g.id IN (SELECT value FROM json_each(?1))`;

/** One CONFIRM_FACTS_SQL row, as D1 returns it. */
export interface ConfirmFactsRow {
  id: string;
  active: number;
  status: string;
  publishers: string | null;
  candidates: string | null;
  has_research: number;
  was_withdrawn: number;
  nf_ran_at: string | null;
  nf_version: string | null;
  nf_queries: number | null;
  nf_note: string | null;
}

export function factsFromRow(row: ConfirmFactsRow): ConfirmFacts {
  const list = (s: string | null): string[] => {
    try {
      const v: unknown = s ? JSON.parse(s) : [];
      return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
    } catch {
      return [];
    }
  };
  let candidates: Record<string, number> = {};
  try {
    const v: unknown = row.candidates ? JSON.parse(row.candidates) : {};
    if (typeof v === "object" && v !== null) candidates = v as Record<string, number>;
  } catch {
    candidates = {};
  }
  return {
    governmentId: row.id,
    active: row.active === 1,
    status: row.status,
    absencePublishers: list(row.publishers),
    candidates,
    hasResearchAbsence: row.has_research === 1,
    wasWithdrawn: row.was_withdrawn === 1,
    notFound:
      row.nf_ran_at === null
        ? null
        : {
            ranAt: row.nf_ran_at,
            version: row.nf_version ?? "",
            queries: row.nf_queries ?? 0,
            note: row.nf_note,
          },
  };
}

export async function loadConfirmFacts(
  db: D1Database,
  ids: readonly string[],
): Promise<ConfirmFacts[]> {
  if (ids.length === 0) return [];
  const { results } = await db
    .prepare(CONFIRM_FACTS_SQL)
    .bind(JSON.stringify([...new Set(ids)]))
    .all<ConfirmFactsRow>();
  return results.map(factsFromRow);
}

/**
 * The governments a scripted-none request may record: each must pass stage 1 against D1 now and
 * stage 2 on its record. Returns the ones that do not, with why (the api answers 409).
 */
export function storedClaimMismatches(f: ConfirmFacts, r: PrecheckRecord): string[] {
  const out: string[] = [];
  if (!f.notFound) return out;
  if (r.stored.not_found_at !== f.notFound.ranAt)
    out.push("record's not_found time differs from D1");
  if (r.stored.not_found_version !== f.notFound.version)
    out.push("record's not_found version differs from D1");
  if (r.stored.queries !== f.notFound.queries) out.push("record's query count differs from D1");
  const held = new Set(f.absencePublishers);
  if (r.stored.voices.some((v) => !held.has(v))) out.push("record names a voice D1 does not hold");
  return out;
}

export async function ineligibleForScriptedNone(
  db: D1Database,
  items: readonly { governmentId: string; precheck: PrecheckRecord }[],
  now: Date = new Date(),
): Promise<{ governmentId: string; reasons: string[] }[]> {
  const facts = new Map(
    (
      await loadConfirmFacts(
        db,
        items.map((i) => i.governmentId),
      )
    ).map((f) => [f.governmentId, f]),
  );
  const bad: { governmentId: string; reasons: string[] }[] = [];
  for (const item of items) {
    const f = facts.get(item.governmentId);
    const reasons = f
      ? [
          ...classifyConfirm(f, item.precheck.fresh, now).reasons,
          ...storedClaimMismatches(f, item.precheck),
        ]
      : ["unknown government"];
    if (reasons.length > 0) bad.push({ governmentId: item.governmentId, reasons });
  }
  return bad;
}

/**
 * The blind-check sample: a seeded draw of PRECHECK_AUDIT_SHARE of the clearly-none ids (at least
 * PRECHECK_AUDIT_MIN, or all of them when fewer). A stronger model re-searches these with no
 * access to the scripted answer; two or more sites found fails the batch (rulings/
 * directory-not-found section 3), and the scripted none is not recorded for it.
 */
export function auditSample(ids: readonly string[], seed: number): string[] {
  const n = Math.min(
    ids.length,
    Math.max(PRECHECK_AUDIT_MIN, Math.ceil(ids.length * PRECHECK_AUDIT_SHARE)),
  );
  let s = seed >>> 0 || 1;
  const rand = () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
  const pool = [...ids];
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [pool[i], pool[j]] = [pool[j]!, pool[i]!];
  }
  return pool.slice(0, n);
}

export interface ConfirmQueueItem {
  id: string;
  name: string;
  gov_type: string;
  state: string;
  population: number | null;
  facts: ConfirmFacts;
  stored: ConfirmVerdict;
}

/**
 * The confirming pass's queue: active governments whose status is `none_found`, with a not_found
 * on record and no research none yet, most populous first. Each carries its stage-1 verdict, so a
 * run starts the fresh re-check only for `clearly_none` and sends the rest straight to an agent.
 */
export async function confirmQueue(
  db: D1Database,
  opts: { limit: number; offset: number },
  now: Date = new Date(),
): Promise<ConfirmQueueItem[]> {
  const { results: ids } = await db
    .prepare(
      `SELECT g.id AS id, g.name AS name, g.gov_type AS gov_type, g.state AS state,
              g.population AS population
       FROM governments g JOIN government_websites w ON w.government_id = g.id
       WHERE g.is_active = 1 AND w.status = 'none_found'
         AND EXISTS (SELECT 1 FROM flow_runs r WHERE r.flow = 'website_research'
                     AND r.status = 'not_found' AND r.subject_id = g.id)
         AND NOT EXISTS (SELECT 1 FROM website_absences a
                         WHERE a.government_id = g.id AND a.publisher = 'research')
       ORDER BY g.population DESC NULLS LAST, g.id
       LIMIT ?1 OFFSET ?2`,
    )
    .bind(opts.limit, opts.offset)
    .all<Omit<ConfirmQueueItem, "facts" | "stored">>();
  const facts = new Map(
    (
      await loadConfirmFacts(
        db,
        ids.map((r) => r.id),
      )
    ).map((f) => [f.governmentId, f]),
  );
  return ids.flatMap((r) => {
    const f = facts.get(r.id);
    return f ? [{ ...r, facts: f, stored: classifyStored(f, now) }] : [];
  });
}

/** A standard.json (scripts/directory-dossier.mjs --standard), the parts read. */
export interface StandardFile {
  /** When the script wrote it: the time its fetches ran. */
  createdAt: string;
  governments: StandardRow[];
}
export interface StandardRow {
  government_id: string;
  settlement: { action: "model" | "website" | "skip" };
  steps: Record<FreshStepName, FreshStep>;
}

export interface PrecheckRun {
  /** The results file for `research.mjs propose` (source script_precheck); null when empty. */
  noneFile: {
    source: typeof PRECHECK_SOURCE;
    none: { government_id: string; precheck: PrecheckRecord }[];
  } | null;
  /** Governments an agent still confirms, with why. Stage-1 failures and fresh failures alike. */
  needsModel: { government_id: string; reasons: string[] }[];
  /** Clearly-none governments held back for the blind stronger-model check. */
  audit: string[];
  counts: {
    queue: number;
    clearly_none: number;
    needs_model: number;
    audit: number;
    recorded: number;
  };
}

/**
 * Shapes one run of the pass: stage 1 on the queue, stage 2 on the fresh standard.json rows of
 * the stage-1 survivors, stamped with when the file's fetches ran. The audit sample is drawn from
 * the clearly-none and held out of the none file; the file is proposable only after `auditRefusal`
 * accepts the blind check's result for that sample (the script's --audit-result).
 */
export function shapePrecheckRun(
  queue: readonly { id: string; facts: ConfirmFacts; stored: ConfirmVerdict }[],
  standard: StandardFile,
  now: Date,
  seed: number,
): PrecheckRun {
  const rows = new Map(standard.governments.map((r) => [r.government_id, r]));
  const needsModel: PrecheckRun["needsModel"] = [];
  const none: { government_id: string; precheck: PrecheckRecord }[] = [];
  for (const item of queue) {
    if (item.stored.outcome === "needs_model") {
      needsModel.push({ government_id: item.id, reasons: item.stored.reasons });
      continue;
    }
    const row = rows.get(item.id);
    const fresh: FreshSteps | null = row
      ? { checkedAt: standard.createdAt, settlement: row.settlement.action, steps: row.steps }
      : null;
    const verdict = classifyConfirm(item.facts, fresh, now);
    if (verdict.outcome === "needs_model" || !fresh) {
      needsModel.push({ government_id: item.id, reasons: verdict.reasons });
    } else {
      none.push({ government_id: item.id, precheck: buildPrecheckRecord(item.facts, fresh) });
    }
  }
  const audit = new Set(
    auditSample(
      none.map((n) => n.government_id),
      seed,
    ),
  );
  const recorded = none.filter((n) => !audit.has(n.government_id));
  return {
    noneFile: recorded.length > 0 ? { source: PRECHECK_SOURCE, none: recorded } : null,
    needsModel,
    audit: [...audit],
    counts: {
      queue: queue.length,
      clearly_none: none.length,
      needs_model: needsModel.length,
      audit: audit.size,
      recorded: recorded.length,
    },
  };
}

/** What the blind check reports: the sample it searched and how many sites it found. */
export interface AuditResult {
  sample: string[];
  sites_found: number;
}
/** Two or more sites in the sample fails the batch (rulings/directory-not-found, section 3). */
export const AUDIT_FAIL_SITES = 2;

/**
 * The none file may be proposed only for the sample it was drawn with, and when the blind check
 * found fewer than AUDIT_FAIL_SITES sites. Returns why not, or null.
 */
export function auditRefusal(audit: readonly string[], result: AuditResult): string | null {
  const want = [...audit].sort().join(",");
  const got = [...result.sample].sort().join(",");
  if (audit.length === 0 || result.sample.length === 0)
    return "the run drew no audit sample: nothing was blind-checked";
  if (want !== got) return "the audit result is for a different sample than this run's";
  if (!Number.isInteger(result.sites_found) || result.sites_found < 0)
    return "sites_found must be a count";
  if (result.sites_found >= AUDIT_FAIL_SITES)
    return `the blind check found ${result.sites_found} sites: the batch fails, record none of it`;
  return null;
}

/**
 * The blind check's result as a released none file carries it (`audit`). The api refuses a
 * script_precheck file without one that passes, so the pending file cannot be proposed by mistake.
 * It records that a check was reported, not that the api saw it: the file is stored raw.
 */
export function parseAuditBlock(raw: unknown): AuditResult | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  const sample = o["sample"];
  const sites = o["sites_found"];
  if (
    !Array.isArray(sample) ||
    sample.length === 0 ||
    !sample.every((x) => typeof x === "string") ||
    typeof sites !== "number" ||
    !Number.isInteger(sites) ||
    sites < 0 ||
    sites >= AUDIT_FAIL_SITES
  )
    return null;
  return { sample: sample, sites_found: sites };
}
