/**
 * CISA's .gov registry (cisagov/dotgov-data current-full.csv) as a source of website
 * candidates. Every .gov domain is registered to a named organization in a state; a city or
 * county registration whose organization name is exactly a government's name ("City of
 * Aberdeen", "Harris County") is a strong lead for that government's website.
 *
 * Matching is deliberately strict: same state, the whole organization name equal to one of the
 * government's names, and exactly one government with that name. Departments ("Abbeville City
 * Marshal's Office"), election offices and ambiguous names (two Washington Townships in one
 * state) are not matched. Every match is still only a candidate: verification decides.
 * @module
 */
import {
  STATE_NAMES,
  nameForms,
  normalizeText,
  type GovernmentIdentity,
} from "./website-assess.js";
import { parseCsv } from "./csv.js";

export const CISA_SOURCE = "cisa_dotgov";

/** Registry domain types that belong to general-purpose local governments. */
export const CISA_LOCAL_TYPES = ["City", "County"] as const;

export interface CisaRow {
  domain: string;
  domain_type: string;
  organization: string;
  suborganization: string | null;
  city: string | null;
  state: string | null;
}

const blankToNull = (s: string | undefined) => {
  const t = (s ?? "").trim();
  return t === "" || t === "(blank)" ? null : t;
};

/**
 * Parses the registry file. Columns are looked up by header name; the security-contact
 * column is never read (it holds people's email addresses, which we do not keep).
 */
export function parseCisaCsv(text: string): CisaRow[] {
  const [header, ...rows] = parseCsv(text.replace(/^\uFEFF/, ""));
  if (!header) return [];
  const col = (name: string) => header.findIndex((h) => h.trim().toLowerCase() === name);
  const iDomain = col("domain name");
  const iType = col("domain type");
  const iOrg = col("organization name");
  const iSub = col("suborganization name");
  const iCity = col("city");
  const iState = col("state");
  if (iDomain < 0 || iType < 0 || iOrg < 0 || iState < 0) {
    throw new Error(`unexpected CISA header: ${header.join(",")}`);
  }
  const out: CisaRow[] = [];
  for (const r of rows) {
    const domain = blankToNull(r[iDomain])?.toLowerCase();
    if (!domain) continue;
    out.push({
      domain,
      domain_type: (r[iType] ?? "").trim(),
      organization: (r[iOrg] ?? "").trim(),
      suborganization: iSub >= 0 ? blankToNull(r[iSub]) : null,
      city: iCity >= 0 ? blankToNull(r[iCity]) : null,
      state: blankToNull(r[iState])?.toUpperCase() ?? null,
    });
  }
  return out;
}

export interface IndexedGovernment extends GovernmentIdentity {
  id: string;
  /** County name, as Census spells it; lets a registration that names its county be told apart. */
  county_name?: string | null;
}

const MUNICIPAL_WORDS = ["city", "town", "village", "borough"] as const;

/** state → normalized full name ("city of aberdeen", "harris county") → government ids. */
export type GovernmentNameIndex = Map<string, Map<string, string[]>>;

/** Indexes governments by every type-qualified form of their name. */
export function indexGovernmentNames(govs: readonly IndexedGovernment[]): GovernmentNameIndex {
  const index: GovernmentNameIndex = new Map();
  for (const g of govs) {
    let byName = index.get(g.state);
    if (!byName) index.set(g.state, (byName = new Map<string, string[]>()));
    const keys = new Set(nameForms(g).phrases.map((p) => p.trim()));
    keys.add(normalizeText(g.name).trim()); // the Census name itself
    const names = nameForms(g).names.map((n) => n.trim());
    // Bare name ("oxnard"), for registrations without a type word; city rows only.
    if (g.gov_type !== "county") for (const n of names) keys.add(`bare:${n}`);
    // Census and the registrant often disagree on city/town/village ("Town of Flower Mound" is
    // Census's CITY OF FLOWER MOUND). These looser keys are tried only when no exact key
    // matches, so Wisconsin's Village of X and Town of X never collide.
    if (g.gov_type === "municipal") {
      for (const n of names) {
        for (const w of MUNICIPAL_WORDS) keys.add(`loose:${w} of ${n}`).add(`loose:${n} ${w}`);
      }
    }
    // Registrants often add the county ("Henderson Twp, Jefferson Co, Pennsylvania"; "Liberty
    // Township in Centre County"), which tells apart the Washington Townships of a state:
    // `county:<county>|<name>`, tried only after the plain keys fail or are ambiguous.
    const county = g.county_name ? normalizeText(g.county_name).trim() : "";
    if (county && g.gov_type !== "county") {
      for (const k of [...keys]) if (!k.includes(":")) keys.add(`county:${county}|${k}`);
    }
    // Spacing differs too ("DeForest" / "DE FOREST"): every key also without spaces.
    for (const k of [...keys]) keys.add(`c:${k.replace(/ /g, "")}`);
    for (const k of keys) {
      const ids = byName.get(k);
      if (!ids) byName.set(k, [g.id]);
      else if (!ids.includes(g.id)) ids.push(g.id);
    }
  }
  return index;
}

export type CisaMatch =
  | { kind: "matched"; governmentId: string }
  | { kind: "ambiguous"; governmentIds: string[] }
  | { kind: "unmatched" }
  | { kind: "skipped" };

/** Words registrants append to a government's name: "Alpine City Corporation". */
const TRAILING_FILLER =
  /(?: (?:government|corporation|corp|official website|city hall|town hall|ind))+$/;

/**
 * The organization name reduced to the government's name: no leading "the", no trailing
 * state ("City of Advance Missouri", "Town of Auburn NH", "City of O'Fallon, Illinois"),
 * no filler ("DeKalb County Government").
 */
export function organizationKey(organization: string, state: string): string {
  const stateName = STATE_NAMES[state] ?? "";
  let key = normalizeText(organization)
    .trim()
    .replace(/^the /, "")
    .replace(/^incorporated /, "");
  for (let i = 0; i < 2; i++) {
    key = key.replace(TRAILING_FILLER, "");
    if (stateName && key.endsWith(` ${stateName}`)) key = key.slice(0, -stateName.length - 1);
    if (key.endsWith(` ${state.toLowerCase()}`)) key = key.slice(0, -3);
  }
  return key.trim();
}

/** Matches one registry row to the single government it names, if any. */
export function matchCisaRow(row: CisaRow, index: GovernmentNameIndex): CisaMatch {
  if (!(CISA_LOCAL_TYPES as readonly string[]).includes(row.domain_type) || !row.state) {
    return { kind: "skipped" };
  }
  const byName = index.get(row.state);
  if (!byName) return { kind: "unmatched" };
  const key = organizationKey(row.organization, row.state);
  const base = row.domain_type === "City" ? [key, `bare:${key}`] : [key];
  const exact = [...base, ...base.map((k) => `c:${k.replace(/ /g, "")}`)];
  const loose = [`loose:${key}`, `c:loose:${key}`.replace(/ /g, "")];
  const tries = row.domain_type === "City" ? [...exact, ...loose] : exact;
  let ambiguous: string[] | null = null;
  for (const t of tries) {
    const ids = byName.get(t);
    if (ids?.length === 1) return { kind: "matched", governmentId: ids[0]! };
    if (ids && ids.length > 1 && !ambiguous) ambiguous = ids;
  }
  // A registration that names its county: the name and the county together.
  const named = nameAndCounty(row.organization, row.state);
  if (named) {
    const ids = byName.get(`county:${named.county}|${named.name}`);
    if (ids?.length === 1) return { kind: "matched", governmentId: ids[0]! };
  }
  return ambiguous ? { kind: "ambiguous", governmentIds: ambiguous } : { kind: "unmatched" };
}

const TYPE_WORDS = new Set(["township", "twp", "borough", "boro", "city", "town", "village"]);

/**
 * Splits "Warren Township Belmont County Ohio", "Henderson Twp, Jefferson Co, Pennsylvania",
 * "Liberty Township in Centre County" into the government's name ("warren township") and its
 * county ("belmont"); null when the registration names no county. Each is in the form the
 * index keys use.
 */
export function nameAndCounty(
  organization: string,
  state: string,
): { name: string; county: string } | null {
  const words = normalizeText(organization).trim().split(" ");
  const t = words.findIndex((w, i) => i > 0 && TYPE_WORDS.has(w));
  if (t < 0) return null;
  const name = words.slice(0, t + 1).join(" ");
  const stateName = (STATE_NAMES[state] ?? "").split(" ");
  const rest = words
    .slice(t + 1)
    .filter((w) => w !== "in" && w !== "of" && w !== "the" && w !== "and");
  const end = rest.findIndex((w) => w === "county" || w === "co");
  if (end <= 0) return null;
  const county = rest
    .slice(0, end)
    .filter((w) => !stateName.includes(w))
    .join(" ");
  return county ? { name: ` ${name} `.trim(), county } : null;
}

/**
 * Words that mark a department, program or campaign domain rather than the government's own
 * site: what is left of the domain once the government's name is removed. Registrations do
 * not separate these (CISA's suborganization column is always empty): "Navajo County" holds
 * both navajocountyaz.gov and navajocountysheriff.gov. Emergency management (webercountyem.gov,
 * traviscountyemergency.gov, somersetmeema.gov), child support, an education service agency
 * (yavapaicoesa.gov), fire (amsterdamnyfd.gov), a fair or a recreation program
 * (novatogymnastics.gov) and an archived site (retired.austintexas.gov) were accepted as
 * counties' and cities' websites until 2026-11-26.
 */
const DEPARTMENT_RE =
  /sheriff|police|pd$|^pd|court|clerk|elect|vote|fire|ems$|911|211|311|librar|water|utilit|health|hhs|park|golf|airport|transit|jobs|careers|join|buys|pay$|tax|assessor|treasurer|auditor|recorder|probate|motorvehicle|eoc|oem|ready|recovery|disaster|coronavirus|covid|bond|project|conversation|condado|ciudad|tourism|visit|museum|housing|jail|attorney|alert|green|rescue|so$|emergency|^em$|ema$|^es$|esa$|childsupport|sanitation|sewer|waste|fair$|gymnastic|senior|fd$|retired|archive/;

/** The part of a domain's label left when the government's name is taken out of it. */
export function domainRemainder(domain: string, gov: GovernmentIdentity): string {
  return splitDomain(domain, gov).remainder;
}

/**
 * A domain's label (subdomains included, top-level domain and `www.` dropped) split into whether
 * the government's name appears in it and what is left once the name is taken out.
 */
function splitDomain(
  domain: string,
  gov: GovernmentIdentity,
): { named: boolean; remainder: string } {
  let label = domain
    .toLowerCase()
    .replace(/^www\./, "")
    .replace(/\.(?:gov|us|com|org|net|info|edu)$/, "")
    .replace(/[^a-z0-9]/g, "");
  let named = false;
  // The name as written ("fortrecovery") and as normalized ("ftrecovery", "stpaul").
  const lower = gov.name.toLowerCase();
  const asWritten = lower.includes(" of ") ? lower.slice(lower.indexOf(" of ") + 4) : lower;
  const compacts = [asWritten, ...nameForms(gov).names]
    .map((n) => n.replace(/[^a-z0-9]/g, ""))
    .filter((c) => c.length >= 3)
    .sort((a, b) => b.length - a.length);
  for (const c of compacts) {
    if (label.includes(c)) {
      label = label.replace(c, "");
      named = true;
      break;
    }
  }
  const remainder = label
    .replace(/township|county|city|town|village|borough|twp|parish|of|the/g, "")
    .replace(new RegExp(`${gov.state.toLowerCase()}$`), "");
  return { named, remainder };
}

/** True when a matched domain is a department's or a campaign's, not the government's site. */
export function isDepartmentDomain(domain: string, gov: GovernmentIdentity): boolean {
  const rest = domainRemainder(domain, gov);
  // Also with a leading state code taken off: bedfordcountyvaes.gov leaves "vaes" (emergency
  // services). Tested as a second form so a department word starting with one ("covid" in
  // Colorado) still matches.
  const st = gov.state.toLowerCase();
  return (
    DEPARTMENT_RE.test(rest) || (rest.startsWith(st) && DEPARTMENT_RE.test(rest.slice(st.length)))
  );
}

/**
 * How strongly a URL's host reads as this government's own site, used to choose among several
 * accepted candidates (a county registers many .gov domains): 2 when the host carries the
 * government's name and no department word (greenvillecountysc.gov), 1 when it does not carry
 * the name (ggsc.gov, the sanitation district registered under the same county; sa.gov), 0 for
 * a department's, program's or archive's host (webercountyem.gov, oem.traviscountytx.gov). A
 * hosting vendor's origin (isVendorOriginHost) is at most 1, whatever name it carries.
 */
export function websiteHostRank(url: string, gov: GovernmentIdentity): 0 | 1 | 2 {
  let host: string;
  try {
    host = new URL(url).hostname;
  } catch {
    return 1;
  }
  if (isDepartmentDomain(host, gov)) return 0;
  // A vendor's origin host carries the name too (dorchestermd.civicplus.com) but is not the
  // address the government publishes: it ranks below a named custom domain, so the real domain
  // wins a tie instead of an audit having to break it (2026-11-30).
  if (isVendorOriginHost(host)) return 1;
  return splitDomain(host, gov).named ? 2 : 1;
}

/**
 * Hosting vendors' and platforms' own domains, under which they serve a customer's site at a
 * machine or tenant name (bisgreengovprd.wpenginepowered.com, ky-independence.civicplus.com,
 * nevadacityca.webflow.io). A government's site that landed on one of these usually has a real
 * domain in front of it: 21 found websites were *.civicplus.com origins, others WP Engine,
 * GoDaddy's myftpupload.com, Squarespace and Webflow (2026-11-30).
 */
export const VENDOR_ORIGIN_DOMAINS: readonly string[] = [
  "civicplus.com",
  "wpenginepowered.com",
  "wpengine.com",
  "myftpupload.com",
  "webflow.io",
  "squarespace.com",
  "azurewebsites.net",
  "herokuapp.com",
  "netlify.app",
  "vercel.app",
  "pantheonsite.io",
  "cloudfront.net",
  "godaddysites.com",
  "wixsite.com",
  "weebly.com",
  "wordpress.com",
  "homestead.com",
  "govoffice.com",
  "govoffice2.com",
  "govoffice3.com",
];

/** True for a host on a hosting vendor's own domain (VENDOR_ORIGIN_DOMAINS), subdomains included. */
export function isVendorOriginHost(host: string): boolean {
  const h = host.toLowerCase().replace(/\.$/, "");
  return VENDOR_ORIGIN_DOMAINS.some((d) => h === d || h.endsWith(`.${d}`));
}

/**
 * Path words that mark a department's, program's or visitor page on the government's own host.
 * lehifibernetwork.gov redirects to lehi-ut.gov/departments/lehi-fiber/, novatoseniors.gov into
 * novato.gov/government/parks-recreation-community-services/margaret-todd-senior-center/, and
 * Caroline County VA's website was co.caroline.va.us/149/Visitors (2026-11-27).
 */
const DEPARTMENT_PATH_RE =
  /(?:^|[/_-])(?:departments?|dept|divisions?|visitors?|visit|tourism|seniors?|recreation|parks?|police|sheriff|fire|library|utilities|utility|water|fiber|broadband|courts?|elections?|jobs|careers)(?=$|[/_.-])/i;

/**
 * How strongly a URL reads as this government's own website, to choose among its accepted
 * candidates: the host rank (websiteHostRank) first, then any page over a department's page on
 * the same host. Only department paths lose: a plain section of a shared host
 * (bowmannd.com/county/ for Bowman County, huntington.in.us/city/ for the city) is that
 * government's page and must not lose to the host's homepage, which is another government's.
 */
export function websiteRank(url: string, gov: GovernmentIdentity): number {
  let path: string;
  try {
    path = decodeURIComponent(new URL(url).pathname);
  } catch {
    path = "/";
  }
  return websiteHostRank(url, gov) * 2 + (DEPARTMENT_PATH_RE.test(path) ? 0 : 1);
}

/** The candidate URL for a registered domain. */
export const cisaCandidateUrl = (domain: string) => `https://${domain}/`;

const D1_MAX_PARAMS = 100;
const SRC_COLUMNS = 7;
const CANDIDATE_COLUMNS = 5;
/** Registry rows per load call: keeps one call well inside a Worker's query budget. */
export const CISA_LOAD_SLICE = 3000;

function chunk<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

export class CisaLoadError extends Error {}

export interface CisaLoadResult {
  snapshotId: number;
  /** City and county registrations in the file (the rows shaped into src_cisa_dotgov). */
  total: number;
  processed: number;
  /** Pass back as `offset` to continue; null when the file is done. */
  nextOffset: number | null;
  matched: number;
  /** Matched, but a department's or campaign's domain (sheriff, elections, 311, ...). */
  departments: number;
  ambiguous: number;
  unmatched: number;
  /** New website_candidates rows (a URL already proposed for a government is not repeated). */
  candidatesAdded: number;
  /** A few unmatched organizations, for tuning the matcher. */
  unmatchedSample: string[];
}

/**
 * Shapes one slice of a stored cisa_dotgov snapshot into src_cisa_dotgov and proposes each
 * matched domain as a website candidate. Resumable: call again with `nextOffset` until null.
 */
export async function loadCisaSnapshot(
  db: D1Database,
  bucket: R2Bucket,
  snapshotId: number,
  opts: { offset?: number; limit?: number; now?: string } = {},
): Promise<CisaLoadResult> {
  const snap = await db
    .prepare(`SELECT source, r2_key FROM source_snapshots WHERE id = ?`)
    .bind(snapshotId)
    .first<{ source: string; r2_key: string }>();
  if (!snap) throw new CisaLoadError(`unknown snapshot ${snapshotId}`);
  if (snap.source !== CISA_SOURCE) {
    throw new CisaLoadError(`snapshot ${snapshotId} is ${snap.source}, not ${CISA_SOURCE}`);
  }
  const obj = await bucket.get(snap.r2_key);
  if (!obj) throw new CisaLoadError(`R2 object ${snap.r2_key} is missing`);
  const local = parseCisaCsv(await obj.text()).filter((r) =>
    (CISA_LOCAL_TYPES as readonly string[]).includes(r.domain_type),
  );
  const offset = Math.max(0, opts.offset ?? 0);
  const limit = Math.max(1, Math.min(opts.limit ?? CISA_LOAD_SLICE, CISA_LOAD_SLICE));
  const slice = local.slice(offset, offset + limit);
  const now = opts.now ?? new Date().toISOString();

  const { results: govs } = await db
    .prepare(`SELECT id, name, gov_type, state, county_name FROM governments`)
    .all<IndexedGovernment>();
  const index = indexGovernmentNames(govs);
  const byId = new Map(govs.map((g) => [g.id, g]));

  const result: CisaLoadResult = {
    snapshotId,
    total: local.length,
    processed: slice.length,
    nextOffset: offset + slice.length < local.length ? offset + slice.length : null,
    matched: 0,
    departments: 0,
    ambiguous: 0,
    unmatched: 0,
    candidatesAdded: 0,
    unmatchedSample: [],
  };
  const candidates: { governmentId: string; url: string }[] = [];
  for (const row of slice) {
    const m = matchCisaRow(row, index);
    if (m.kind === "matched") {
      const gov = byId.get(m.governmentId);
      if (gov && isDepartmentDomain(row.domain, gov)) {
        result.departments++;
        continue;
      }
      result.matched++;
      candidates.push({ governmentId: m.governmentId, url: cisaCandidateUrl(row.domain) });
    } else if (m.kind === "ambiguous") result.ambiguous++;
    else if (m.kind === "unmatched") {
      result.unmatched++;
      if (result.unmatchedSample.length < 15) {
        result.unmatchedSample.push(`${row.state ?? "?"} ${row.organization} (${row.domain})`);
      }
    }
  }

  const stmts: D1PreparedStatement[] = [];
  for (const c of chunk(slice, Math.floor(D1_MAX_PARAMS / SRC_COLUMNS))) {
    stmts.push(
      db
        .prepare(
          `INSERT OR REPLACE INTO src_cisa_dotgov
             (snapshot_id, domain, domain_type, organization, suborganization, city, state)
           VALUES ${c.map(() => "(?,?,?,?,?,?,?)").join(",")}`,
        )
        .bind(
          ...c.flatMap((r) => [
            snapshotId,
            r.domain,
            r.domain_type,
            r.organization,
            r.suborganization,
            r.city,
            r.state,
          ]),
        ),
    );
  }
  const candidateStart = stmts.length;
  for (const c of chunk(candidates, Math.floor(D1_MAX_PARAMS / CANDIDATE_COLUMNS))) {
    stmts.push(
      db
        .prepare(
          `INSERT INTO website_candidates (government_id, url, source, source_ref, found_at)
           VALUES ${c.map(() => "(?,?,?,?,?)").join(",")}
           ON CONFLICT (government_id, url) DO NOTHING`,
        )
        .bind(
          ...c.flatMap((x) => [x.governmentId, x.url, CISA_SOURCE, `snapshot:${snapshotId}`, now]),
        ),
    );
  }
  if (stmts.length > 0) {
    const written = await db.batch(stmts);
    for (let i = candidateStart; i < written.length; i++) {
      result.candidatesAdded += written[i]?.meta?.changes ?? 0;
    }
  }
  if (result.nextOffset === null) {
    await db
      .prepare(`UPDATE source_snapshots SET row_count = ? WHERE id = ?`)
      .bind(local.length, snapshotId)
      .run();
  }
  return result;
}
