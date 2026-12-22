/**
 * The standard search for a government's website (Desk rulings/directory-not-found v2, principal
 * 2026-12-09): the same five steps for every government, so each search has a known cost and a
 * clear stopping point.
 *
 * 1. registries — earlier candidates (CISA .gov, Wikidata, state directories, municipal leagues and
 *    township associations, census) re-fetched, and the Wikipedia infobox;
 * 2. parent pages — the county's verified site, its sitemap and its other official hosts;
 * 3. address probes — every calibrated likely address (address-probe.ts), resolved first;
 * 4. web search — four fixed queries, the top 10 results of each read (the only model step);
 * 5. hosting platforms — fixed addresses on the small-government site builders.
 *
 * Steps 1, 2, 3 and 5 are scripted (scripts/directory-dossier.mjs --standard, reusing the pre-pass
 * in directory-dossier.ts). `settle` is what the script decides with no model: a page that
 * verification's own homepage rules accept for this government (a website lead), or a wall (a
 * skip). It never says none or not found: those need step 4. Every government ends as a website
 * (a candidate the verifier checks), none (a source says so) or not found (all five steps ran and
 * found no official site), the last recorded with its date, steps and queries
 * (website-research.ts, `not_found`).
 * @module
 */
import { PROBE_TLDS, probeHostnames, type ProbeHost } from "./address-probe.js";
import {
  COUNTY_WORD,
  autoHandle,
  bareName,
  type Dossier,
  type DossierFetch,
  type DossierLead,
  type DossierRole,
  type DossierSubject,
} from "./directory-dossier.js";
import { STATE_NAMES } from "./website-assess.js";

/**
 * Recorded on every standard-search file and not_found record. v2 (2026-12-10, runs 2a/2b): a
 * lapsed listed domain widens the search, a department-branded site on the government's own
 * domain can be its website, and a search cut short is not searched, never not found.
 */
export const STANDARD_SEARCH_VERSION = "standard-search-v2";

/**
 * website_candidates.source of a lead the script settled with no model (chief's decision
 * 2026-12-09). Not a research source: the verifier takes the page's own verdict, nobody vouches.
 */
export const STANDARD_SEARCH_SOURCE = "standard_search";

/** The five steps, in order (the ruling's section 2). */
export const STANDARD_SEARCH_STEPS = [
  "registries",
  "parent_pages",
  "address_probes",
  "web_search",
  "hosting_platforms",
] as const;
export type StandardSearchStep = (typeof STANDARD_SEARCH_STEPS)[number];

/**
 * WebSearch's limit: about 200 searches per turn, shared by every agent running in it (run 2b: six
 * researchers at once ran out after about 200 and left 44 governments half searched).
 */
export const WEB_SEARCH_TURN_LIMIT = 200;
/** The share of the limit one wave may plan for, leaving room for a retried search. */
export const WEB_SEARCH_WAVE_SHARE = 0.8;
/** Step-4 researchers started together. */
export const RESEARCHERS_PER_WAVE = 3;
/** Each government's step 4 runs its four fixed queries (standardQueries). */
export const SEARCHES_PER_GOVERNMENT = 4;

/**
 * The two-query tier (chief's ruling 2026-12-13): a government with no escalation reason and no
 * earlier candidate may be searched with the first two queries only. Its not_found records at
 * least MIN_TWO_QUERY_SEARCHES searches and its note must say TWO_QUERY_TIER_NOTE, so the tier
 * is visible on every stored finding. The default stays SEARCHES_PER_GOVERNMENT.
 */
export const MIN_TWO_QUERY_SEARCHES = 2;
export const TWO_QUERY_TIER_NOTE = "two-query tier";
/** Governments per researcher: a wave's searches stay within its share of the limit (13 → 156). */
export const GOVERNMENTS_PER_RESEARCHER = Math.floor(
  (WEB_SEARCH_TURN_LIMIT * WEB_SEARCH_WAVE_SHARE) /
    (RESEARCHERS_PER_WAVE * SEARCHES_PER_GOVERNMENT),
);

/**
 * Step 4 paced to the search limit: waves of at most RESEARCHERS_PER_WAVE researchers, each with
 * at most GOVERNMENTS_PER_RESEARCHER governments, in the order given. A wave starts only when the
 * one before it has finished. Each id once; an empty list makes no waves.
 */
export function stepFourWaves(ids: readonly string[]): string[][][] {
  const unique = [...new Set(ids)];
  const researchers: string[][] = [];
  for (let i = 0; i < unique.length; i += GOVERNMENTS_PER_RESEARCHER)
    researchers.push(unique.slice(i, i + GOVERNMENTS_PER_RESEARCHER));
  const waves: string[][][] = [];
  for (let i = 0; i < researchers.length; i += RESEARCHERS_PER_WAVE)
    waves.push(researchers.slice(i, i + RESEARCHERS_PER_WAVE));
  return waves;
}

/**
 * The rules every step-4 researcher reads first (written at the top of step4.md; the
 * website-research skill repeats them). From runs 2a and 2b (2026-12-10).
 */
export const STEP_FOUR_RULES: readonly string[] = [
  "Run all four queries for every government, even when a listed address answers. A listed or " +
    "registry address that now serves spam, a parking page, a blog or other unrelated content, " +
    "with no government content, is not its site and does not end the search (Desk " +
    "rulings/lapsed-domains; LAPSED lines below). Look for where the government went (a .com " +
    "for a lapsed .org, a site shared with the chamber). If nothing else turns up it is " +
    "not_found, with the lapsed address in the note. Only a live government site with injected " +
    "spam is left open as hacked (rulings/hacked-official-sites).",
  "A site on the government's own domain (its name in the address) titled for one department or " +
    'utility, such as "Village of Humboldt Water Department", is its website when it carries the ' +
    "government's own business: its code or ordinances, its board or council meetings, or its " +
    "officials. A utility, library or police site that carries none of these is a department, " +
    "not its website.",
  `Count your searches. When a search fails, is refused or the search limit is reached before all ` +
    `four of a government's queries ran, list it under not_searched with what ran; never ` +
    `not_found. Every not_found records steps.web_search.searches_run (at least ` +
    `${SEARCHES_PER_GOVERNMENT}).`,
];

/** The three answers a finished search can give (ruling section 1). */
export const SEARCH_OUTCOMES = ["website", "none", "not_found"] as const;
export type SearchOutcome = (typeof SEARCH_OUTCOMES)[number];

/** A not found is a dated finding: searched again after this many days (ruling section 3). */
export const NOT_FOUND_REPEAT_DAYS = 365;

/** Which step each dossier fetch belongs to. Step 4 has no fetches: it is the model's. */
export const ROLE_STEP: Readonly<Record<DossierRole, StandardSearchStep>> = {
  candidate: "registries",
  wikipedia_article: "registries",
  wikipedia_site: "registries",
  county_site: "parent_pages",
  county_host: "parent_pages",
  county_page: "parent_pages",
  probe: "address_probes",
  platform: "hosting_platforms",
};

const titleCase = (s: string) =>
  s
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .map((w, i) => (i > 0 && (w === "of" || w === "and") ? w : w[0]!.toUpperCase() + w.slice(1)))
    .join(" ");

/** The type word a government uses for itself: Township, Town, City, Village, Borough, County. */
export function searchTypeWord(gov: Pick<DossierSubject, "name" | "gov_type" | "state">): string {
  const lower = gov.name.toLowerCase().trim();
  if (gov.gov_type === "county") return COUNTY_WORD[gov.state] ?? "County";
  const prefix = /^(charter township|township|city|town|village|borough|municipality) of /.exec(
    lower,
  );
  if (prefix) return titleCase(prefix[1]!);
  const suffix = / (charter township|township|city|town|village|borough)$/.exec(lower);
  if (suffix) return titleCase(suffix[1]!);
  return gov.gov_type === "township" ? "Township" : "City";
}

const SAINT_RE = /\b(?:saint|st\.?)(?=\s)/i;

/**
 * The name as listed and in its common forms (ruling section 2): "Town of X", "X Town", with
 * Township as "Twp", and Saint as "St." and back. Distinct, the listed name first.
 */
export function nameVariants(gov: Pick<DossierSubject, "name" | "gov_type" | "state">): string[] {
  const name = bareName(gov);
  const type = searchTypeWord(gov);
  const bases = [name];
  if (SAINT_RE.test(name)) {
    const isSaint = /\bsaint\b/i.test(name);
    bases.push(name.replace(SAINT_RE, isSaint ? "St." : "Saint"));
  }
  const out = new Set<string>([titleCase(gov.name.trim())]);
  for (const b of bases) {
    out.add(`${type} of ${b}`);
    out.add(`${b} ${type}`);
    if (type === "Township" || type === "Charter Township") out.add(`${b} Twp`);
    out.add(b);
  }
  return [...out];
}

/** The governing body a meeting-minutes search names. */
function bodyWord(gov: Pick<DossierSubject, "gov_type">): string {
  if (gov.gov_type === "county") return "commission";
  if (gov.gov_type === "township") return "board";
  return "council";
}

/**
 * Step 4's four fixed queries (ruling section 2), always in this order. The model runs exactly
 * these and reads the top 10 results of each; they are recorded with every not found.
 */
export function standardQueries(
  gov: Pick<DossierSubject, "name" | "gov_type" | "state" | "county_name">,
): string[] {
  const name = bareName(gov);
  const type = searchTypeWord(gov);
  const state = titleCase(STATE_NAMES[gov.state] ?? gov.state);
  const county = gov.county_name
    ? titleCase(gov.county_name.replace(/ (?:county|parish|borough)$/i, ""))
    : null;
  const countyWord = COUNTY_WORD[gov.state] ?? "County";
  const where =
    gov.gov_type === "county" || county === null
      ? `${name} ${type} ${state}`
      : `${name} ${type} ${county} ${countyWord} ${state}`;
  return [
    `${name} ${type} ${state}`,
    `${where} official website`,
    `${name} ${state} ${bodyWord(gov)} meeting minutes`,
    `${name} ${type} ${state} clerk`,
  ];
}

/**
 * Step 5: the small-government site builders whose free sites live at an address made from the
 * site's own name. `{l}` is a hostname label (address-probe.ts forms). Builders whose addresses
 * cannot be derived from the name (a CivicPlus or Revize site on the town's own domain) are found
 * by step 3 or step 4 instead.
 */
//
// Kept: the builders that answered with a page at least once in the first 40 measured governments
// (chief, 2026-12-09). Cut: Wix ({l}.wixsite.com/{l}), Squarespace ({l}.squarespace.com) and
// Webs ({l}.webs.com), which answered none of 80 addresses each (404 or no answer).
export const HOSTING_PLATFORMS: readonly { id: string; pattern: string }[] = [
  { id: "govoffice", pattern: "https://{l}.govoffice.com/" },
  { id: "google_sites", pattern: "https://sites.google.com/view/{l}/" },
  { id: "weebly", pattern: "https://{l}.weebly.com/" },
  { id: "wordpress", pattern: "https://{l}.wordpress.com/" },
];

/**
 * Step 3's hosts: the calibrated probe's, or — for a name too short for it ("Coe": the probe
 * makes no host for a name under four letters, so Coe Township, MI had none while its census
 * address was coetownship.com) — the name joined to its type word, with and without the state.
 */
export function standardProbeHosts(
  gov: Pick<DossierSubject, "name" | "gov_type" | "state">,
  opts: { allPatterns?: boolean } = {},
): ProbeHost[] {
  const hosts = probeHostnames(gov, opts);
  if (hosts.length > 0) return hosts;
  const n = bareName(gov)
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
  if (n === "") return [];
  const type = searchTypeWord(gov)
    .toLowerCase()
    .replace(/[^a-z]/g, "");
  const st = gov.state.toLowerCase();
  const labels: [string, string][] = [
    [`${n}${type}`, "name+type|"],
    [`${type}of${n}`, "typeofname|"],
    [`${n}${type}${st}`, "name+type|st"],
    [`${n}${st}`, "short|st"],
  ];
  return labels.flatMap(([l, form]) =>
    PROBE_TLDS.map((tld) => ({ host: `${l}.${tld}`, pattern: `${form}|${tld}` })),
  );
}

/** Hostname labels tried on each platform, per government. */
export const PLATFORM_LABELS = 2;

/** Step 5's addresses for one government: each platform with the likeliest name labels. */
export function platformLeads(gov: DossierSubject, labels = PLATFORM_LABELS): DossierLead[] {
  const seen = new Set<string>();
  const picked: string[] = [];
  for (const p of standardProbeHosts(gov, { allPatterns: true })) {
    const label = p.host.slice(0, p.host.lastIndexOf("."));
    // A bare short name (adams) is any place's: only labels with a type word or the state.
    if (p.pattern.startsWith("short") || seen.has(label)) continue;
    seen.add(label);
    picked.push(label);
    if (picked.length >= labels) break;
  }
  return picked.flatMap((l) =>
    HOSTING_PLATFORMS.map((p) => ({
      url: p.pattern.replace(/\{l\}/g, l),
      role: "platform" as const,
      why: `hosting platform ${p.id} (${l})`,
    })),
  );
}

/** Outcomes after which an earlier candidate is tried on its other host spelling. */
export const RETRY_SPELLING_OUTCOMES = ["no_answer", "robots_unreachable"] as const;

/**
 * The same address on its other host spelling, https: "www." added or dropped. Panhandle, TX's
 * registries list www.panhandletx.govoffice2.com, which does not answer; the bare host serves the
 * city's site (fresh-20 measurement, 2026-12-09). Null for what is not an http(s) URL.
 */
export function otherHostSpelling(url: string): string | null {
  try {
    const u = new URL(url);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    u.protocol = "https:";
    u.hostname = u.hostname.startsWith("www.") ? u.hostname.slice(4) : `www.${u.hostname}`;
    return u.toString();
  } catch {
    return null;
  }
}

/**
 * assessHomepage reasons that mean a page carries no government content: a domain that lapsed
 * and was taken over (or parked). spam_content alone can also be a live government site with
 * injected spam (rulings/hacked-official-sites), so it is flagged for the researcher to judge.
 */
export const LAPSED_REASONS = [
  "parked_domain",
  "content_farm",
  "content_site",
  "spam_content",
  "unofficial_site",
  "foreign_language_site",
] as const;

/** A listed address that no longer serves the government (rulings/lapsed-domains). */
export interface LapsedListing {
  url: string;
  /**
   * The assess reason; "no_government_content" for a page that names the place but carries no
   * government evidence and no civic word; "unrelated" for a rejected page that does not name it.
   */
  reason: string;
  /** What the researcher reads beside it. */
  hint: string;
}

const NOT_ITS_SITE = "not its site";
const LAPSED_HINTS: Readonly<Record<string, string>> = {
  spam_content:
    "lapsed unless the page carries the government's own content (then a hacked site, left open)",
  no_government_content:
    "names the place but no government content: lapsed unless it carries the government's own business",
};

/**
 * A registry or listed address (an earlier candidate not from a guess) that answered with a page that no longer serves the government: one the homepage rules
 * reject as parked, spam, a content farm or blog, or as not naming the government; or one they
 * leave inconclusive for want of any government evidence with not one civic word (North Bend NE:
 * registries list northbendne.org, now an unrelated blog read so; the city is on northbendne.com).
 * It is not the government's site and does not end the search. Null for every other fetch
 * (Humboldt IL's own site is inconclusive too, but carries civic words: not flagged).
 */
export function lapsedListing(f: DossierFetch): LapsedListing | null {
  // Not the Wikipedia infobox site: the article title is guessed and can be a same-named place's
  // (Town of Franklin WI → the City of Franklin), whose page would be recorded as this lapsed.
  const listed = f.role === "candidate" && f.source !== "guess";
  if (!listed || f.outcome !== "fetched" || !f.read) return null;
  const url = f.finalUrl ?? f.url;
  const reasons = f.read.reasons ?? [];
  const found = (reason: string): LapsedListing => ({
    url,
    reason,
    hint: LAPSED_HINTS[reason] ?? NOT_ITS_SITE,
  });
  if (f.read.verdict === "inconclusive") {
    const civic = reasons.some((r) => r === "civic_word" || r === "civic_words");
    return reasons.includes("no_government_evidence") && !civic
      ? found("no_government_content")
      : null;
  }
  if (f.read.verdict !== "rejected") return null;
  const reason = (LAPSED_REASONS as readonly string[]).find((r) => reasons.includes(r));
  if (reason) return found(reason);
  if (!f.read.namesGovernment) return found("unrelated");
  return null;
}

/** What the script decides for one government without a model. */
export type Settlement =
  | { action: "website"; url: string; via: string; evidence: string }
  | { action: "skip"; note: string }
  | { action: "model"; why: string };

/** Addresses a script guessed (or a guessed Wikipedia title named): a same-named place's site. */
const GUESSED_ROLES: readonly DossierRole[] = ["wikipedia_site", "probe", "platform"];

/**
 * A page verification's own homepage rules accept as this government's, naming its state. An
 * address a registry lists for this government (an earlier candidate not from a guess) needs no
 * more. A guessed address (a probe, a platform, the infobox of a guessed article title, a `guess`
 * candidate) must also name the government's county: Wisconsin has two Towns of Auburn, Ohio
 * many Adams Townships, each with the state on its page. A county is its own county. A
 * township's page that carries its same-named city's marks and never names the township
 * (placeSite) is the city's: Hendricks and Red Lake Falls Townships MN, run 4a (2026-12-12).
 */
function acceptedPage(gov: DossierSubject, f: DossierFetch, uniqueName = false): boolean {
  const registry = f.role === "candidate" && f.source !== "guess";
  const guessed = GUESSED_ROLES.includes(f.role) || (f.role === "candidate" && !registry);
  if (!registry && !guessed) return false;
  return (
    f.outcome === "fetched" &&
    f.priorVerdict !== "rejected" &&
    f.read?.verdict === "accepted" &&
    f.read.namesGovernment &&
    f.read.namesState &&
    (registry ||
      gov.gov_type === "county" ||
      f.read.namesCounty === true ||
      // v3: no other government of this name in the state, so the county test has nothing to tell
      // apart (the page already names the state, checked above).
      uniqueName) &&
    !f.read.placeSite &&
    !f.read.stale
  );
}

/**
 * v3 options. `uniqueNames`: ids of governments whose name no other government in their state
 * shares (Census data, `uniqueNameIds`); for these a guessed page need not name the county.
 * Absent: today's rule, the county test for every guessed page.
 */
export interface SettleOptions {
  uniqueNames?: ReadonlySet<string>;
}

/**
 * The scripted decision (steps 1-3 and 5 done): a website lead when one fetched page passes the
 * verifier's homepage rules for this government and names its state; a skip for a wall (the
 * pre-pass's autoHandle); otherwise step 4. Never none, never not found.
 */
export function settle(d: Dossier, opts: SettleOptions = {}): Settlement {
  const unique = opts.uniqueNames?.has(d.subject.id) === true;
  const accepted = d.fetches.filter((f) => acceptedPage(d.subject, f, unique));
  if (accepted.length > 0) {
    const best = accepted.reduce((a, b) => ((b.read?.score ?? 0) > (a.read?.score ?? 0) ? b : a));
    return {
      action: "website",
      url: best.finalUrl ?? best.url,
      via: best.role,
      evidence: `${best.why}: "${best.read?.title ?? ""}" names it and its state; homepage rules accept it (score ${(best.read?.score ?? 0).toFixed(2)})`,
    };
  }
  const auto = autoHandle(d);
  if (auto.action === "skip") return auto;
  return { action: "model", why: auto.why };
}

const siteKey = (url: string) => {
  try {
    const u = new URL(url);
    return `${u.hostname.toLowerCase().replace(/^www\./, "")}${u.pathname.replace(/\/+$/, "")}`;
  } catch {
    return url;
  }
};

/**
 * Settles a run. A site settled for two governments is neither's (a same-named place, a county
 * page): both go to step 4, as in the address probe.
 */
export function settleAll(dossiers: readonly Dossier[], opts: SettleOptions = {}): Settlement[] {
  const out = dossiers.map((d) => settle(d, opts));
  const count = new Map<string, number>();
  for (const s of out)
    if (s.action === "website") count.set(siteKey(s.url), (count.get(siteKey(s.url)) ?? 0) + 1);
  return out.map((s) =>
    s.action === "website" && (count.get(siteKey(s.url)) ?? 0) > 1
      ? { action: "model", why: `${s.url} was settled for more than one government` }
      : s,
  );
}

/** One step's result in a not found record. */
export interface StepResult {
  /** Addresses or pages looked at (fetches; for step 4, queries run). */
  checked: number;
  /** How many answered with a page. */
  answered: number;
  /** Pages that name the government (not its site, or the search would not be not found). */
  naming: string[];
  /** Walls met (403/406/robots): a wall is recorded, never worked around. */
  walls: string[];
  /** What the step could not look at. */
  gaps: string[];
  /** Listed addresses that lapsed (lapsedListing): not the site, recorded with a not found. */
  lapsed?: string[];
  /** Guessed platform addresses the platform itself says do not exist (guessedPlatformAnswer). */
  absent?: string[];
}

const WALL_RE = /^(?:wall_|http_40[36]$|robots$)/;

/**
 * What a hosting platform's redirect says about an address we guessed (step 5), judged by where it
 * ended. Measured on made-up names, 2026-12-22 (docs/benchmarks/confirm-precheck-replay.md):
 *
 * - `absent`: WordPress.com sends `<label>.wordpress.com` to `wordpress.com/typo/?subdomain=<label>`
 *   when no such site exists. The typo page is disallowed by robots.txt, so it is never fetched and
 *   the outcome reads `robots`, but the redirect is the answer. A real site that keeps crawlers out
 *   is disallowed on its own host, with no redirect: that stays a wall.
 * - `unknown`: Google Sites sends a made-up name to Google's sign-in page, which says nothing about
 *   whether a restricted site is behind it. Never read as absent, nor as a page that answered.
 *
 * Null for everything else, and for any address not guessed (a listed address is not judged here).
 */
export function guessedPlatformAnswer(
  f: Pick<DossierFetch, "role" | "url" | "finalUrl">,
): "absent" | "unknown" | null {
  if (f.role !== "platform" || !f.finalUrl) return null;
  let asked: URL;
  let final: URL;
  try {
    asked = new URL(f.url);
    final = new URL(f.finalUrl);
  } catch {
    return null;
  }
  const label = /^([a-z0-9-]+)\.wordpress\.com$/.exec(asked.hostname)?.[1];
  if (
    label !== undefined &&
    final.hostname === "wordpress.com" &&
    /^\/typo\/?$/.test(final.pathname) &&
    final.searchParams.get("subdomain") === label
  )
    return "absent";
  if (asked.hostname === "sites.google.com" && final.hostname === "accounts.google.com")
    return "unknown";
  return null;
}

/** Steps 1, 2, 3 and 5 of a dossier, as recorded with a not found. */
export function scriptedSteps(
  d: Dossier,
): Record<Exclude<StandardSearchStep, "web_search">, StepResult> {
  const steps = {
    registries: { checked: 0, answered: 0, naming: [], walls: [], gaps: [] },
    parent_pages: { checked: 0, answered: 0, naming: [], walls: [], gaps: [] },
    address_probes: { checked: 0, answered: 0, naming: [], walls: [], gaps: [] },
    hosting_platforms: { checked: 0, answered: 0, naming: [], walls: [], gaps: [] },
  } as Record<Exclude<StandardSearchStep, "web_search">, StepResult>;
  for (const f of d.fetches) {
    const step = ROLE_STEP[f.role];
    if (step === "web_search") continue;
    const s = steps[step];
    s.checked++;
    const guessed = guessedPlatformAnswer(f);
    if (guessed === "absent") {
      (s.absent ??= []).push(f.url);
      continue;
    }
    if (guessed === "unknown") {
      s.gaps.push(`hosting platform: ${f.url} asks for sign-in (missing or private: cannot tell)`);
      continue;
    }
    if (f.outcome === "fetched") s.answered++;
    if (WALL_RE.test(f.outcome)) s.walls.push(f.url);
    if (f.outcome === "fetched" && (f.read?.namesGovernment || f.role === "county_page"))
      s.naming.push(f.finalUrl ?? f.url);
    const lapsed = lapsedListing(f);
    if (lapsed) (s.lapsed ??= []).push(`${lapsed.url} (${lapsed.reason})`);
  }
  for (const gap of d.notChecked) {
    // Wikipedia first: its gap names the article title, which holds "County".
    if (/^wikipedia/i.test(gap)) steps.registries.gaps.push(gap);
    else if (/county|sitemap/i.test(gap)) steps.parent_pages.gaps.push(gap);
    else if (/address probe/i.test(gap)) steps.address_probes.gaps.push(gap);
    else if (/platform/i.test(gap)) steps.hosting_platforms.gaps.push(gap);
  }
  return steps;
}

/** The brief a step-4 researcher reads for one government (website-research skill). */
export function stepFourBrief(d: Dossier, dossierLines: string): string {
  const q = standardQueries(d.subject);
  const lapsed = d.fetches.flatMap((f) => {
    const l = lapsedListing(f);
    return l
      ? [`LAPSED: ${l.url} (${l.reason}): ${l.hint}; search on (rulings/lapsed-domains)`]
      : [];
  });
  return [
    dossierLines,
    ...lapsed,
    `names: ${nameVariants(d.subject).join(" | ")}`,
    "step 4 queries (run each once, read the top 10 results):",
    ...q.map((x, i) => `  ${i + 1}. ${x}`),
  ].join("\n");
}
