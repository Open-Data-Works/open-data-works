/**
 * The directory pre-pass (principal's ruling 2026-12-09, needs/odw-directory-script-prepass: A):
 * before a model researches a government's website, a script gathers what can be gathered without
 * one — every earlier candidate re-fetched, the Wikipedia article and its infobox website, the
 * likeliest addresses, the county's site, its clerk and election hosts and any page on them naming
 * the government — and writes it down as a dossier the researcher reads instead of fetching.
 *
 * Three layers:
 * 1. the dossier (scripts/directory-dossier.mjs fetches; this module decides what and reads it);
 * 2. `autoHandle`: the only call made without a model is a **skip** for a wall (a 403 or 406, or
 *    robots.txt) on an earlier candidate's own host with nothing else naming the government — the standing ruling
 *    that walls stay skipped. It can never say "none" and never propose a site: those need a
 *    model's search and judgement (website-research skill);
 * 3. the model reads the dossier, searches, and decides.
 *
 * A dossier also says what it did NOT check (web search, JavaScript menus, a county without a
 * verified site), so a reader never takes a silent gap for a negative.
 */
import { extractOutboundLinksWithText } from "./html.js";
import { probeHostnames } from "./address-probe.js";
import {
  STATE_NAMES,
  assessHomepage,
  nameForms,
  normalizeText,
  pageTitles,
  placeSiteMark,
  visibleText,
} from "./website-assess.js";

/** Recorded on every dossier file, so readings from different rules can be told apart. */
// v2 (2026-12-12): PageRead.placeSite, and settle refuses a township page that carries it.
export const DOSSIER_VERSION = "dossier-v2";

/** Why a URL is in a dossier. */
export const DOSSIER_ROLES = [
  "candidate", // an earlier candidate (census, CISA, Wikidata, directory, guess, ai)
  "wikipedia_article", // the government's Wikipedia article
  "wikipedia_site", // the website its infobox names
  "probe", // a likely address (address-probe.ts)
  "county_site", // the county's verified website (homepage or sitemap)
  "county_host", // another official county host it links: clerk, auditor, elections
  "county_page", // a page on a county host that names this government
  "platform", // a likely address on a small-government site builder (standard-search.ts, step 5)
] as const;
export type DossierRole = (typeof DOSSIER_ROLES)[number];

/**
 * check-fetch outcomes that are a wall under the standing ruling (walls stay skipped): a 403 or
 * 406, or robots.txt disallowing us. A 429 (rate limit) or a challenge page served with 200 is not
 * here: those may pass on another day and the model looks at them.
 */
export const WALL_OUTCOMES = ["wall_403", "http_403", "wall_406", "http_406", "robots"] as const;

/** The only answers autoHandle can give. Never "none", never a site. */
export const AUTO_ACTIONS = ["skip", "model"] as const;
export type AutoHandling = { action: "skip"; note: string } | { action: "model"; why: string };

/** A newest agenda or minutes older than this many years makes a site stale (ruling). */
export const STALE_YEARS = 3;

export interface DossierCandidate {
  url: string;
  source: string;
  verdict: string;
  reason: string | null;
}

/** A government as the research queue gives it, plus the absences already recorded for it. */
export interface DossierSubject {
  id: string;
  name: string;
  gov_type: string;
  state: string;
  county_name: string | null;
  population: number | null;
  candidates: DossierCandidate[];
  /** Publishers that already said "no website" (website_absences); absent on an older api. */
  absences?: { publisher: string; note: string | null }[];
}

export interface DossierLead {
  url: string;
  role: DossierRole;
  why: string;
  /** For an earlier candidate: its recorded verdict and its source (census, guess, ai, …). */
  priorVerdict?: string;
  source?: string;
}

export interface PageRead {
  title: string | null;
  namesGovernment: boolean;
  namesState: boolean;
  /** Whether the page names the government's county ("Chippewa County"); absent on older reads. */
  namesCounty?: boolean;
  /**
   * For a township: the same-named city's or village's mark on a page that does not name the
   * township itself (placeSiteMark, "city of hendricks"), else null; absent on older reads.
   */
  placeSite?: string | null;
  /** assessHomepage's identity score, 0..1. */
  score: number;
  /** assessHomepage's verdict on the page as a homepage (accepted, rejected, inconclusive, …). */
  verdict?: string;
  /** assessHomepage's reason codes (parked_domain, spam_content, …); absent on older reads. */
  reasons?: string[];
  newestMeetingYear: number | null;
  stale: boolean;
}

export interface DossierFetch extends DossierLead {
  /** The status of the refusal that ended the host, with outcome `host_stopped`. */
  stoppedBy?: number;
  /** check-fetch's outcome: fetched | robots | wall_<status> | http_<status> | no_answer | … */
  outcome: string;
  finalUrl?: string;
  /** The saved body, relative to the dossier's directory. */
  file?: string;
  read?: PageRead;
}

export interface Dossier {
  subject: DossierSubject;
  fetches: DossierFetch[];
  /** What this dossier did not look at: a gap, never a negative. */
  notChecked: string[];
  /** Notes of earlier rounds that skipped it (skips are not stored in D1). */
  priorSkips: string[];
  auto?: AutoHandling;
}

const titleCase = (s: string) =>
  s
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .map((w, i) => (i > 0 && (w === "of" || w === "and") ? w : w[0]!.toUpperCase() + w.slice(1)))
    .join(" ");

const TYPE_PREFIX_RE =
  /^(?:charter township|township|city|town|village|borough|county|parish|municipality) of /;
const TYPE_SUFFIX_RE =
  / (?:charter township|township|city|town|village|borough|county|parish|municipality)$/;

/** The government's bare name as the Census spells it, type words dropped: "St Clair". */
export function bareName(gov: { name: string }): string {
  let s = gov.name.toLowerCase().replace(/\s+/g, " ").trim();
  // One type word only: "VILLAGE OF RISING CITY" is Rising City, "CLYDE PARK TOWN" Clyde Park.
  if (TYPE_PREFIX_RE.test(s)) s = s.replace(TYPE_PREFIX_RE, "");
  else s = s.replace(TYPE_SUFFIX_RE, "");
  return titleCase(s);
}

/** What a state calls its counties, where not "County". */
export const COUNTY_WORD: Readonly<Record<string, string>> = { LA: "Parish", AK: "Borough" };

/**
 * The Wikipedia article a government most likely has, by the en.wikipedia naming convention:
 * "X Township, Y County, State", "X, State", "X County, State". A miss is reported as not found,
 * never as an empty infobox.
 */
export function wikipediaArticleUrl(gov: DossierSubject): string | null {
  const stateName = STATE_NAMES[gov.state];
  if (!stateName) return null;
  const state = titleCase(stateName);
  const word = COUNTY_WORD[gov.state] ?? "County";
  const name = bareName(gov);
  let title: string;
  if (gov.gov_type === "county") title = `${name} ${word}, ${state}`;
  // A "TOWN OF" the Census types as a township (Wisconsin, New York, New England) has a place
  // article: "Little Grant, Wisconsin".
  else if (gov.gov_type === "township" && !/^town of /i.test(gov.name.trim())) {
    const county = gov.county_name
      ? titleCase(gov.county_name.replace(/ (?:county|parish|borough)$/i, ""))
      : "";
    title = county ? `${name} Township, ${county} ${word}, ${state}` : `${name} Township, ${state}`;
  } else title = `${name}, ${state}`;
  return `https://en.wikipedia.org/wiki/${encodeURIComponent(title.replace(/ /g, "_")).replace(/%2C/g, ",")}`;
}

/**
 * Only a trailing slash does not make a different address. Scheme, port and "www." do: http on
 * a bare domain can wall or fail where https on www. serves the site, and merging them would
 * drop the lead that names the government.
 */
function addressKey(url: string): string {
  try {
    const u = new URL(url);
    return `${u.protocol}//${u.host.toLowerCase()}${u.pathname.replace(/\/+$/, "")}${u.search}`;
  } catch {
    return url;
  }
}

/** The URLs a dossier fetches for one government before the county's (each once). */
export function dossierLeads(gov: DossierSubject, opts: { probeLimit: number }): DossierLead[] {
  const leads: DossierLead[] = [];
  const seen = new Set<string>();
  const add = (lead: DossierLead) => {
    const key = addressKey(lead.url);
    if (seen.has(key)) return;
    seen.add(key);
    leads.push(lead);
  };
  for (const c of gov.candidates) {
    if (!/^https?:\/\//i.test(c.url)) continue;
    add({
      url: c.url,
      role: "candidate",
      why: `${c.source} candidate (${c.verdict}${c.reason ? `: ${c.reason}` : ""})`,
      priorVerdict: c.verdict,
      source: c.source,
    });
  }
  const article = wikipediaArticleUrl(gov);
  if (article) add({ url: article, role: "wikipedia_article", why: "Wikipedia article" });
  for (const p of probeHostnames(gov).slice(0, Math.max(0, opts.probeLimit))) {
    add({ url: `https://${p.host}/`, role: "probe", why: `likely address (${p.pattern})` });
  }
  return leads;
}

const AGENDA_RE = /agenda|minutes/i;
const YEAR_RE = /(?<!\d)(20\d{2})(?!\d)/g;

/** The newest year on a link to an agenda or minutes, null when none is dated. */
export function newestMeetingYear(html: string, baseUrl: string, now: Date): number | null {
  const max = now.getUTCFullYear() + 1; // next year's schedule is published in December
  let newest: number | null = null;
  for (const l of extractOutboundLinksWithText(html, baseUrl)) {
    const text = `${l.text} ${l.url}`;
    if (!AGENDA_RE.test(text)) continue;
    for (const m of text.matchAll(YEAR_RE)) {
      const y = Number(m[1]);
      if (y <= max && (newest === null || y > newest)) newest = y;
    }
  }
  return newest;
}

/** What one fetched page says: its title, whether it names the government and state, freshness. */
export function readPage(
  gov: DossierSubject,
  page: { url: string; finalUrl: string; status: number; body: string; contentType: string },
  now: Date,
): PageRead {
  const titles = pageTitles(page.body);
  const title = titles[0] ?? null;
  const forms = nameForms(gov);
  const titleText = normalizeText(titles.join(" "));
  const text = normalizeText(visibleText(page.body, 100_000));
  const namesGovernment =
    forms.phrases.some((p) => titleText.includes(p) || text.includes(p)) ||
    (!forms.generic && forms.names.some((n) => titleText.includes(n)));
  const stateName = STATE_NAMES[gov.state] ?? "";
  const namesState =
    (stateName !== "" &&
      (titleText.includes(` ${stateName} `) || text.includes(` ${stateName} `))) ||
    titleText.includes(` ${gov.state.toLowerCase()} `);
  const county = normalizeText(
    (gov.county_name ?? "").replace(/ (?:county|parish|borough)$/i, ""),
  ).trim();
  const countyWord = (COUNTY_WORD[gov.state] ?? "County").toLowerCase();
  const namesCounty =
    county !== "" &&
    [` ${county} ${countyWord} `, ` ${county} county `].some(
      (p) => titleText.includes(p) || text.includes(p),
    );
  const assessed = assessHomepage(gov, {
    status: page.status,
    finalUrl: page.finalUrl,
    contentType: page.contentType,
    body: page.body,
  });
  const newest = newestMeetingYear(page.body, page.finalUrl, now);
  return {
    title,
    namesGovernment,
    namesState,
    namesCounty,
    placeSite: placeSiteMark(gov, page.body, page.finalUrl),
    score: assessed.score,
    verdict: assessed.verdict,
    reasons: assessed.reasons,
    newestMeetingYear: newest,
    stale: newest !== null && newest < now.getUTCFullYear() - STALE_YEARS,
  };
}

/** The website row of a Wikipedia article's infobox, or null. */
export function infoboxWebsite(html: string): string | null {
  const at = html.search(/<th[^>]*>\s*Website\s*<\/th>/i);
  if (at < 0) return null;
  const row = html.slice(at, at + 2_000);
  const end = row.search(/<\/tr>/i);
  const cell = end > 0 ? row.slice(0, end) : row;
  const href = /<a\b[^>]*href="(https?:\/\/[^"]+)"/i.exec(cell)?.[1];
  return href ? href.replace(/&amp;/g, "&") : null;
}

/** Links on a page whose text names the government ("Bryant Township"). */
export function linksNaming(
  gov: DossierSubject,
  html: string,
  baseUrl: string,
): { url: string; text: string }[] {
  const forms = nameForms(gov);
  const out: { url: string; text: string }[] = [];
  for (const l of extractOutboundLinksWithText(html, baseUrl)) {
    if (!l.text || l.text.length > 80 || !/^https?:/i.test(l.url)) continue;
    const t = normalizeText(l.text);
    if (forms.phrases.some((p) => t.includes(p)))
      out.push({ url: l.url.replace(/#.*$/, ""), text: l.text });
  }
  return out;
}

const COUNTY_OFFICE_RE =
  /clerk|auditor|election|\bvot(?:e|er|ing)\b|treasur|recorder|register of deeds|appraiser/i;
const SOCIAL_RE = /facebook|twitter|x\.com|instagram|youtube|linkedin|nextdoor/i;
/**
 * Hosts a county links that are not the county's: election-results vendors and the state's own
 * sites (the secretary of state's, countyelectionresults.nebraska.gov), seen in the first live run.
 */
const NOT_COUNTY_HOST_RE =
  /clarityelections|electionstats|sos\.gov$|\bsos\.|\.state\.[a-z]{2}\.us$/i;

/**
 * The county's other official hosts its homepage links (clerk, auditor, elections), at most 3.
 * `state` (USPS code) and `countyName` drop the state's own sites.
 */
export function countyHostsToRead(
  html: string,
  countyUrl: string,
  state: string,
  countyName: string | null,
): { url: string; text: string }[] {
  const home = new URL(countyUrl).hostname.replace(/^www\./, "");
  const stateCompact = (STATE_NAMES[state] ?? "").replace(/[^a-z]/g, "");
  const st = state.toLowerCase();
  const county = (countyName ?? "")
    .toLowerCase()
    .replace(/ (?:county|parish|borough)$/, "")
    .replace(/[^a-z]/g, "");
  // The state's own domain (myvote.wi.gov) serves counties too (co.grant.wi.gov): a host there
  // is the county's only when it names the county.
  const onStateDomain = (host: string) =>
    host === `${st}.gov` || host.endsWith(`.${st}.gov`) || host.endsWith(`.${st}.us`);
  const out: { url: string; text: string }[] = [];
  const hosts = new Set<string>();
  for (const l of extractOutboundLinksWithText(html, countyUrl)) {
    let host: string;
    try {
      host = new URL(l.url).hostname.replace(/^www\./, "");
    } catch {
      continue;
    }
    if (host === home || hosts.has(host) || SOCIAL_RE.test(host)) continue;
    if (NOT_COUNTY_HOST_RE.test(host) || (stateCompact && host.includes(stateCompact))) continue;
    if (onStateDomain(host) && (county === "" || !host.includes(county))) continue;
    if (!COUNTY_OFFICE_RE.test(l.text) && !COUNTY_OFFICE_RE.test(host)) continue;
    hosts.add(host);
    out.push({ url: l.url, text: l.text });
    if (out.length >= 3) break;
  }
  return out;
}

/** Sections whose pages are about something other than a government (county-pages.mjs). */
const OTHER_SUBJECT_RE =
  /voter|precinct|election|polling|ballot|maps?\b|gis|assess|tax|road|highway|fire|police|sheriff|court|cemeter|school|library/i;

/** Pages in a county sitemap whose address names the government, at most 5. */
export function sitemapPagesNaming(gov: DossierSubject, xml: string): string[] {
  const phrases = new Set(nameForms(gov).phrases);
  const out: string[] = [];
  for (const m of xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)) {
    let url: URL;
    try {
      url = new URL(m[1]!.replace(/&amp;/g, "&"));
    } catch {
      continue;
    }
    const segs = url.pathname.split("/").filter(Boolean);
    for (let i = 0; i < segs.length; i++) {
      if (OTHER_SUBJECT_RE.test(segs.slice(0, i).join("/"))) break;
      let seg = segs[i]!;
      try {
        seg = decodeURIComponent(seg);
      } catch {
        // a malformed escape: compare it as written
      }
      const name = normalizeText(
        seg.replace(/\.(?:php|aspx?|html?)$/i, "").replace(/[-_+]+/g, " "),
      );
      if (!phrases.has(name)) continue;
      const page = `${url.origin}/${segs.slice(0, i + 1).join("/")}`;
      if (!out.includes(page)) out.push(page);
      break;
    }
    if (out.length >= 5) break;
  }
  return out;
}

function sameHost(a: string, b: string): boolean {
  try {
    const h = (u: string) => new URL(u).hostname.replace(/^www\./, "").toLowerCase();
    return h(a) === h(b);
  } catch {
    return false;
  }
}

const isWall = (outcome: string) => (WALL_OUTCOMES as readonly string[]).includes(outcome);

/**
 * The pre-pass's only decision. Skip (stay in the queue, with the wall in the note) when a direct
 * lead — an earlier candidate not already rejected, or the Wikipedia infobox's site — answers with
 * a wall, or was not asked because its host had refused us within the day (it must never go on to a
 * "not found"), and no answering page names the government. Everything else goes to the model.
 */
export function autoHandle(d: Dossier): AutoHandling {
  const naming = d.fetches.find(
    (f) =>
      f.outcome === "fetched" &&
      (f.role === "county_page" ||
        ((f.role === "candidate" ||
          f.role === "wikipedia_site" ||
          f.role === "probe" ||
          f.role === "platform") &&
          f.read?.namesGovernment === true)),
  );
  if (naming) return { action: "model", why: `${naming.url} names it` };
  // Only a wall on a host the government's own records name: an earlier candidate from a source
  // that names its site (not a guessed address, not one already rejected), walled on that same
  // host (a stale domain that now redirects to a parking service or a social site is not its
  // wall). The Wikipedia infobox site never counts: a guessed article title can be a same-named
  // place's (Town of Franklin WI → the City of Franklin's article).
  const walled = d.fetches.filter(
    (f) =>
      f.role === "candidate" &&
      f.priorVerdict !== "rejected" &&
      f.source !== "guess" &&
      (isWall(f.outcome) || f.outcome === "host_stopped") &&
      (f.finalUrl === undefined || sameHost(f.url, f.finalUrl)),
  );
  if (walled.length === 0) return { action: "model", why: "no wall on a direct lead" };
  const list = walled
    .map((f) =>
      f.outcome === "host_stopped"
        ? `${f.url} (${f.why}) was not asked: its host had refused us (${f.stoppedBy ?? "a wall page"})`
        : `${f.url} (${f.why}) answered ${f.outcome}`,
    )
    .join("; ");
  return {
    action: "skip",
    note: `wall: ${list}; nothing else found names it (ruling: walls stay skipped; ${DOSSIER_VERSION})`,
  };
}

/**
 * What a hosting platform says about an address we guessed (standard search step 5), judged by
 * where the fetch ended. Measured on made-up names, 2026-12-22
 * (docs/benchmarks/confirm-precheck-replay.md):
 *
 * - `absent`: WordPress.com sends `<label>.wordpress.com` to `wordpress.com/typo/?subdomain=<label>`
 *   when no such site exists. The typo page is disallowed by robots.txt, so it is never fetched and
 *   the outcome reads `robots`, but the redirect is the answer. A real site that keeps crawlers out
 *   is disallowed on its own host, with no redirect: that stays a wall. GovOffice answers a name it
 *   does not host with its 404 page, served as a 200.
 * - `unknown`: Google Sites sends a made-up name to Google's sign-in page, which says nothing about
 *   whether a restricted site is behind it. Never read as absent, nor as a page that answered.
 *
 * Null for everything else, and for any address not guessed (a listed address is not judged here).
 */
export function guessedPlatformAnswer(
  f: Pick<DossierFetch, "role" | "url" | "outcome" | "finalUrl">,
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
  if (
    /^[a-z0-9-]+\.govoffice\.com$/.test(asked.hostname) &&
    final.hostname === asked.hostname &&
    final.pathname === "/404.htm" &&
    // Only a 404 page that was served: a firewall or a server error there is not an answer.
    (f.outcome === "fetched" || f.outcome === "http_404")
  )
    return "absent";
  if (asked.hostname === "sites.google.com" && final.hostname === "accounts.google.com")
    return "unknown";
  return null;
}

/** The dossier as the few lines a researcher reads. */
export function dossierText(d: Dossier): string {
  const g = d.subject;
  const lines = [
    `## ${g.id} ${g.name} (${g.gov_type}, ${(g.county_name ?? "?").replace(/ (?:county|parish|borough)$/i, "")} County, ${g.state}; pop ${g.population ?? "?"})`,
  ];
  if (d.auto)
    lines.push(`auto: ${d.auto.action} — ${d.auto.action === "skip" ? d.auto.note : d.auto.why}`);
  for (const s of d.priorSkips) lines.push(`prior skip: ${s}`);
  if (g.absences === undefined) lines.push("absences: not read (older api)");
  else if (g.absences.length === 0) lines.push("absences: none recorded");
  else
    for (const a of g.absences)
      lines.push(`absence: ${a.publisher}${a.note ? ` — ${a.note}` : ""}`);
  for (const f of d.fetches) {
    let line = `- [${f.role}] ${f.url} → ${f.outcome}`;
    const guessed = guessedPlatformAnswer(f);
    // Said plainly: a researcher's note that calls these "robots" or a wall sends the precheck back
    // to a model (RED_FLAG_WORDS, confirm-precheck.ts).
    if (guessed === "absent") line = `- [${f.role}] ${f.url} → no such site on the platform`;
    else if (guessed === "unknown")
      line = `- [${f.role}] ${f.url} → sign-in page (missing or private: cannot tell)`;
    else if (f.finalUrl && f.finalUrl !== f.url) line += ` (→ ${f.finalUrl})`;
    if (f.read) {
      line += ` | "${f.read.title ?? ""}" names it: ${f.read.namesGovernment ? "yes" : "no"}`;
      line += `, state: ${f.read.namesState ? "yes" : "no"}, score ${f.read.score.toFixed(2)}`;
      if (f.read.newestMeetingYear !== null)
        line += `, newest agenda/minutes ${f.read.newestMeetingYear}${f.read.stale ? " (STALE)" : ""}`;
    }
    if (f.file) line += ` [${f.file}]`;
    line += ` — ${f.why}`;
    lines.push(line);
  }
  lines.push(`NOT CHECKED: ${d.notChecked.join("; ") || "(nothing listed)"}`);
  return lines.join("\n");
}
