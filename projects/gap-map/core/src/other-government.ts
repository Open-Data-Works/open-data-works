/**
 * Wrong-government guard. The 2026-12 accuracy audit's biggest failure was a confirmed budget or
 * code location that belongs to ANOTHER government: a county's page credited to a town on its
 * site, the town's code given to the same-named village, a neighbour's vendor tenant
 * (docs/audits/2026-12-wrong-government.md). This module names the other government an address or
 * a page's own title points to, from the governments of the same state. Pure.
 *
 * Used twice: verification holds a would-be confirmed location that trips it
 * (`essentials-verify.ts`, reason `other_government`), and the read-only audit scan
 * (`scripts/wrong-government-scan.mjs`) reuses the same name logic over the release export.
 *
 * Signals (each returns a short `kind:detail` string):
 *   tenant_other     a vendor tenant (municode slug, OpenGov subdomain, ...) names another
 *                    government of the state and not this one
 *   tenant_county    a municipality's or township's tenant is a county's (rusk_county)
 *   county_site      a municipality's or township's page on a county's host whose address and
 *                    title never name it
 *   muni_for_county  a county's page is a municipality's: its tenant or off-site host names one,
 *                    or its title calls itself "City of <the county's name>" and never says county
 *   path_other       the address names another government ("town-of-avon" for the Village of Avon
 *                    when a Town of Avon exists, "sioux-county-auditor" on a city's site)
 *   host_namesake    the host is a same-named government's of another type: townofwoodstock.org
 *                    for the Village of Woodstock, co.pepin.wi.us for the Village of Pepin
 *   path_namesake    the address says a government type ("/town-code", "/village/ordinances",
 *                    "/county/departments/auditor") that is not this one's, and a same-named
 *                    government of that type exists (the Village of Sherman's "/town-code")
 *   title_other      the page's title or top headings, or our link's label, name another
 *                    government of the state ("Rusk County", "Village of Canton Code" for the
 *                    town) and never this one
 * Vendor hosts and state portals name nobody; a government's site on a vendor origin is never
 * treated as another government's.
 * @module
 */

/** A government as the guard sees it (Census name, e.g. "TOWN OF AVON" or "Union Township"). */
export interface GovName {
  id: string;
  name: string;
  /** governments.gov_type: county | municipal | township. */
  govType: string;
}

export const OTHER_GOVERNMENT_SIGNALS = [
  "tenant_other",
  "tenant_county",
  "county_site",
  "muni_for_county",
  "path_other",
  "host_namesake",
  "path_namesake",
  "title_other",
] as const;
export type OtherGovernmentSignal = (typeof OTHER_GOVERNMENT_SIGNALS)[number];

export const norm = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]/g, "");

const TYPE_WORD =
  /\b(CITY|TOWN|VILLAGE|BOROUGH|COUNTY|PARISH|TOWNSHIP|PLANTATION|CHARTER|METRO|AND)\b/gi;

/** "COUNTY OF FAYETTE" → "fayette"; "CHARTER TOWNSHIP OF X" → "x"; "Union Township" → "union". */
export function coreName(name: string): string {
  const m = /\bOF\s+(.+)$/i.exec(name);
  const place = m?.[1] ?? name;
  // "TOWN OF PARISH" is named Parish: keep the type word when it is the whole name.
  return norm(place.replace(TYPE_WORD, " ")) || norm(place);
}

/**
 * Every name a government goes by in an address: its core name and short forms, plus each part
 * of a joint name ("HARTSVILLE-TROUSDALE COUNTY" also goes by hartsville and trousdale).
 */
export function selfNames(g: GovName): string[] {
  const place = /\bOF\s+(.+)$/i.exec(g.name)?.[1] ?? g.name;
  const parts = place.includes("-") || place.includes("/") ? place.split(/[-/]/) : [];
  const out = altNames(coreName(g.name));
  // "ST. CLOUD" also goes by Saint Cloud, "MT. VERNON" by Mount Vernon, "FT. MYERS" by Fort Myers.
  const long = { st: "saint", mt: "mount", ft: "fort" } as const;
  const abbr = /^\s*(ST|MT|FT)\.?\s/i.exec(place)?.[1]?.toLowerCase() as
    | keyof typeof long
    | undefined;
  if (abbr) out.push(long[abbr] + coreName(g.name).slice(abbr.length));
  for (const p of parts) {
    const c = norm(p.replace(TYPE_WORD, " "));
    if (c.length >= MIN_SUBSTRING_NAME && !out.includes(c)) out.push(c);
  }
  return out;
}

/** The core name and its common short forms (saint → st, mount → mt, fort → ft). */
export function altNames(core: string): string[] {
  return [
    core,
    core.replace(/^saint/, "st"),
    core.replace(/^mount/, "mt"),
    core.replace(/^fort/, "ft"),
  ].filter((x, i, a) => x.length >= 3 && a.indexOf(x) === i);
}

/** "town", "village", "city", "borough", "township", "county" or "municipal": what it calls itself. */
export function typeWord(g: GovName): string {
  if (g.govType === "county") return "county";
  const n = g.name.toUpperCase().trim();
  const t =
    /^(?:CHARTER |METRO )?(CITY|TOWN|VILLAGE|BOROUGH|TOWNSHIP)\b/.exec(n)?.[1] ??
    /\b(CITY|TOWN|VILLAGE|BOROUGH|TOWNSHIP)$/.exec(n)?.[1];
  if (t) return t.toLowerCase();
  return g.govType === "township" ? "township" : "municipal";
}

/** decodeURIComponent, or the text as is when it holds a malformed escape ("big%_bend"). */
export function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

export function hostOf(u: string): string {
  try {
    return new URL(u).hostname.toLowerCase().replace(/^www\d?\./, "");
  } catch {
    return "";
  }
}

function pathOf(u: string): string {
  try {
    return decodeURIComponent(new URL(u).pathname).toLowerCase();
  } catch {
    return "";
  }
}

const TENANT_SUBDOMAIN_VENDORS = [
  "municipalcodeonline.com",
  "frontdeskgworks.com",
  "citycode.net",
  "codemgmt.net",
  "qcode.us",
  "municipalimpact.com",
];

/** The part of a vendor address that names its customer, or null (coded ids name nobody). */
export function vendorTenant(u: string): { v: string; t: string } | null {
  let x: URL;
  try {
    x = new URL(u);
  } catch {
    return null;
  }
  const h = x.hostname.toLowerCase();
  const p = x.pathname.split("/").filter(Boolean);
  const sub = h.split(".")[0] ?? "";
  const p0 = p[0] ?? "";
  const p1 = p[1];
  if (h === "library.municode.com")
    return p1 && /^[a-z]{2}$/i.test(p0) ? { v: "municode", t: p1 } : null;
  if (h.endsWith("amlegal.com")) return p0 === "codes" && p1 ? { v: "amlegal", t: p1 } : null;
  if (h.endsWith("codepublishing.com")) return p1 ? { v: "codepublishing", t: p1 } : null;
  if (h === "procurement.opengov.com") return p1 ? { v: "opengov", t: p1 } : null;
  if (h === "stories.opengov.com") return p0 ? { v: "opengov", t: p0 } : null;
  if (h.endsWith(".opengov.com") && sub !== "www") return { v: "opengov", t: sub };
  if (h.endsWith(".cleargov.com") && sub !== "www") return { v: "cleargov", t: sub };
  if (h.endsWith("cleargov.com")) return p[2] ? { v: "cleargov", t: p[2] } : null;
  for (const v of TENANT_SUBDOMAIN_VENDORS)
    if (h.endsWith(`.${v}`) && sub !== "www") return { v, t: sub };
  return null;
}

/** Hosting and document vendors: their host names no government. */
export const VENDOR_HOST =
  /(municode|amlegal|codepublishing|opengov|cleargov|ecode360|generalcode|gworks|citycode|codemgmt|qcode|franklinlegal|civicplus|granicus|socrata|tyler|egov|revize|govoffice|wixsite|sharepoint|google|amazonaws|cloudfront|dropbox|box\.com|squarespace|weebly|wordpress|azureedge|windows\.net|municipalimpact|municipalcodeonline|cichosting|cudasvc|proofpoint|mygovcenter)/;

const STATES =
  "alabama alaska arizona arkansas california colorado connecticut delaware florida georgia hawaii idaho illinois indiana iowa kansas kentucky louisiana maine maryland massachusetts michigan minnesota mississippi missouri montana nebraska nevada newhampshire newjersey newmexico newyork northcarolina northdakota ohio oklahoma oregon pennsylvania rhodeisland southcarolina southdakota tennessee texas utah vermont virginia washington westvirginia wisconsin wyoming".split(
    " ",
  );

/** A state's own portal (in.gov, nebraska.gov, mn.gov, *.state.xx.us, *.ny.gov): no local name. */
export function statePortal(h: string): boolean {
  return (
    /(^|\.)[a-z]{2}\.gov$/.test(h) ||
    /\.state\.[a-z]{2}\.us$/.test(h) ||
    STATES.some((s) => h === `${s}.gov` || h.endsWith(`.${s}.gov`))
  );
}

/** A host or tenant slug that says county (co.marquette.wi.us, ruskcounty.org, rusk_county). */
export const COUNTY_MARK =
  /county|parish|cnty|(^|\.)co\.(?![a-z]{2}$)|co\.[a-z]+\.(gov|us)$|[a-z]co\.(gov|org|us|com|net)$/;

/** Names shorter than this are not matched inside slugs and hosts (avon, erie, troy). */
const MIN_SUBSTRING_NAME = 5;

/** Typed government mentions in a title: "Town of Ludlow", "Rusk County", "DeTour Township". */
const TYPES = "city|town|village|borough|township|county|parish";
/** Where a place name in a title ends: punctuation, the end, a state code, or a topic word. */
const PLACE_END = String.raw`(?=\s*(?:$|[,|:;()&\-–—/])|\s+[a-z]{2}(?:$|[^a-z])|\s+(?:and|ordinances?|code|codes|budgets?|finance|financial|website|official|home|board|council|municipal|government|general|zoning|local|clerk|treasurer|auditor|offices?|department|annual|adopted|proposed)\b)`;
/** "Town of Ludlow", and both of "Village & Town of Somers". */
const TYPED_OF = new RegExp(
  String.raw`\b(${TYPES})(?:\s*(?:&|and)\s*(${TYPES}))?\s+of\s+(?:the\s+)?([a-z][a-z.'\- ]{1,40}?)${PLACE_END}`,
  "gi",
);
/** "Rusk County", "Marquette County Treasurer", "DeTour Township". */
const TYPED_SUFFIX = new RegExp(
  String.raw`\b(?:([a-z][a-z.']{1,30})\s+)?([a-z][a-z.']{2,30})\s+(county|parish|township)\b`,
  "gi",
);
const SUFFIX_NOISE = /^(the|of|and|for|our|your|this|all|a|an|county|city|town|village)$/;

/** One state's governments, indexed by core name. */
export class NameIndex {
  private readonly byCore = new Map<string, GovName[]>();

  constructor(govs: Iterable<GovName>) {
    for (const g of govs) {
      const c = coreName(g.name);
      if (c.length < 3) continue;
      const list = this.byCore.get(c);
      if (list) list.push(g);
      else this.byCore.set(c, [g]);
    }
  }

  /** Governments of that exact core name. */
  withCore(core: string): readonly GovName[] {
    return this.byCore.get(core) ?? [];
  }

  /** Whether the text names g (its core name or a short form, anywhere in the normalized text). */
  namesSelf(text: string, g: GovName): boolean {
    const t = norm(text);
    return selfNames(g).some((c) => t.includes(c));
  }

  /** Other governments of the state the text names (longest name first), never g's namesakes. */
  namesOther(text: string, g: GovName): GovName[] {
    const t = norm(text);
    const self = selfNames(g);
    const found: GovName[] = [];
    for (const [c, gs] of this.byCore)
      if (
        c.length >= MIN_SUBSTRING_NAME &&
        t.includes(c) &&
        !self.some((s) => c.includes(s) || s.includes(c))
      )
        found.push(...gs);
    // Prefer a county when the text says county (vernon_county → County of Vernon).
    const saysCounty = /county|cnty|parish/.test(text.toLowerCase());
    return found.sort(
      (a, b) =>
        coreName(b.name).length - coreName(a.name).length ||
        (saysCounty ? Number(b.govType === "county") - Number(a.govType === "county") : 0),
    );
  }

  /** The same-named government of another type ("town" for the Village of Avon), if any. */
  namesake(g: GovName, word: string): GovName | undefined {
    return this.withCore(coreName(g.name)).find((o) => o.id !== g.id && typeWord(o) === word);
  }
}

/** Typed mentions of governments in a page's title and top headings. */
function typedMentions(lead: string): { type: string; core: string }[] {
  const text = lead.toLowerCase().replace(/&amp;/g, "&");
  const out: { type: string; core: string }[] = [];
  const kind = (t: string | undefined): string => (t === "parish" ? "county" : (t ?? ""));
  for (const m of text.matchAll(TYPED_OF)) {
    const core = coreName(m[3] ?? "");
    if (core.length < 3) continue;
    out.push({ type: kind(m[1]), core });
    if (m[2]) out.push({ type: kind(m[2]), core });
  }
  for (const m of text.matchAll(TYPED_SUFFIX)) {
    const last = m[2] ?? "";
    if (SUFFIX_NOISE.test(last)) continue;
    // "Pay Property Tax Marquette County": try the last word and the last two.
    out.push({ type: kind(m[3]), core: norm(last) });
    if (m[1] && !SUFFIX_NOISE.test(m[1])) out.push({ type: kind(m[3]), core: norm(m[1] + last) });
  }
  return out.filter((x) => x.core.length >= 3);
}

/** What the page's lead says: whether it names this government, and which other one it names. */
function titleSays(
  lead: string,
  g: GovName,
  index: NameIndex,
): { self: boolean; other: GovName | null } {
  const mine = typeWord(g);
  let self = false;
  let other: GovName | null = null;
  for (const m of typedMentions(lead)) {
    const sameName = selfNames(g).includes(m.core);
    // "Town of Ludlow" for the Town; "Union Township" for a township called Union.
    if (sameName && (m.type === mine || (mine === "municipal" && m.type !== "county"))) {
      self = true;
      continue;
    }
    if (sameName) {
      // The same name with another type: another government only when one of that type exists.
      other ??= index.namesake(g, m.type) ?? null;
      continue;
    }
    const cands = index.withCore(m.core).filter((o) => o.id !== g.id);
    other ??= cands.find((o) => typeWord(o) === m.type) ?? null;
  }
  return { self, other };
}

const PATH_TYPES = ["town", "village", "city", "township", "borough", "county"] as const;
/** A type word glued to a topic in one path word: "townordinances", "villagecode" (not "townhall"). */
const PATH_TOPIC = /^(ordinances?|code|codes|budgets?|clerk|finance|laws?|board)$/;

/** Government types an address's path says, word by word ("/town/town-clerk" → town). */
function pathTypes(path: string): Set<string> {
  const out = new Set<string>();
  for (const w of path.split(/[^a-z]+/).filter(Boolean)) {
    if (w === "twp") out.add("township");
    for (const t of PATH_TYPES)
      if (w === t || (w.startsWith(t) && PATH_TOPIC.test(w.slice(t.length)))) out.add(t);
  }
  return out;
}

/**
 * Whether the host is the county of that name's own ("co.pepin.wi.us", "pepincounty.org",
 * "countyofpepin.gov") and not a township's that mentions it ("clintontownshipfultoncounty.com").
 */
function countyHostOf(host: string, core: string): boolean {
  const h = host.replace(/-/g, "");
  return (
    new RegExp(`(^|\\.)co\\.${core}\\.|(^|\\.)${core}(county|parish|co\\.)|countyof${core}`).test(
      h,
    ) && !new RegExp(`${core}(township|twp|town|village|city|borough)`).test(h)
  );
}

export interface OtherGovernmentInput {
  gov: GovName;
  /** The location's address. */
  url: string;
  /** The government's current website (its homepage), if any. */
  websiteUrl: string | null;
  /** The page's title and top headings joined (empty when the page could not be read). */
  lead: string;
  /** The anchor text our link to it carried (essential_locations.label), if any. */
  label?: string | null | undefined;
  /** The governments of the government's state (it may include the government itself). */
  index: NameIndex;
}

/**
 * The first sign that the location belongs to another government, as `kind:detail`, or null.
 * Built for budget and code pages (a county's election page legitimately serves a town).
 */
export function otherGovernment(input: OtherGovernmentInput): string | null {
  const { gov: g, url, lead, index } = input;
  // A name too short to find in an address (Census "TOWN OF X"): nothing to judge by.
  if (selfNames(g).length === 0) return null;
  const isCounty = g.govType === "county";
  const h = hostOf(url);
  const path = pathOf(url);
  const wh = hostOf(input.websiteUrl ?? "");
  const t = vendorTenant(url);
  const said = [lead, input.label ?? ""].filter((x) => x.trim() !== "").join(" | ");
  const says = said === "" ? null : titleSays(said, g, index);
  const leadNamesSelf = says?.self === true || (said !== "" && index.namesSelf(said, g));

  const urlNamesSelf = index.namesSelf(t ? t.t : `${h} ${path}`, g);
  if (t) {
    const slug = safeDecode(t.t).toLowerCase();
    const other = index.namesSelf(slug, g) ? [] : index.namesOther(slug, g);
    if (!isCounty && COUNTY_MARK.test(slug) && !index.namesSelf(slug.replace(/county.*$/, ""), g))
      return `tenant_county:${slug}`;
    if (isCounty && !COUNTY_MARK.test(slug) && other[0]) return `muni_for_county:tenant ${slug}`;
    if (other[0]) return `tenant_other:${slug}→${other[0].name}`;
  } else if (h && !VENDOR_HOST.test(h) && !statePortal(h)) {
    // A town's page on a county's host (its own website may be a county page too: ruskcounty.org).
    if (!isCounty && COUNTY_MARK.test(h) && !urlNamesSelf && !leadNamesSelf)
      return `county_site:${h}`;
    if (isCounty && h !== wh && !COUNTY_MARK.test(h) && !index.namesSelf(h, g)) {
      const other = index.namesOther(h, g)[0];
      if (other) return `muni_for_county:host ${h}`;
    }
  }
  // A county's page that calls itself the same-named city or town and never says county
  // (fayetteal.org: "City of Fayette" for the County of Fayette).
  if (isCounty && says?.other && coreName(says.other.name) === coreName(g.name) && !says.self)
    return `muni_for_county:title ${says.other.name}`;

  // The address names another government by type: "town-of-avon" for the village.
  for (const m of path.matchAll(
    /(?:^|[^a-z])(town|city|village|borough)[-_ ]of[-_ ]([a-z][a-z\-_ ]{2,40})/g,
  )) {
    const said = m[1] ?? "";
    const place = m[2] ?? "";
    if (!index.namesSelf(place, g)) {
      if (index.namesOther(place, g).length) return `path_other:${said} of ${place.slice(0, 30)}`;
    } else if (said !== typeWord(g) && index.namesake(g, said)) {
      return `path_other:${said} of ${place.slice(0, 30)} (a ${said} of that name exists)`;
    }
  }
  if (!isCounty) {
    const m =
      /(?:^|[^a-z])([a-z]+(?:[-_ ][a-z]+)?)[-_ ]county[-_ ]?(auditor|treasurer|budget|finance|code|ordinance)/.exec(
        path,
      );
    if (m && !index.namesSelf(m[1] ?? "", g)) return `path_other:${m[0].replace(/^[^a-z]/, "")}`;
  }
  // The host is a same-named government's of another type ("townofwoodstock" for the village,
  // "co.pepin" for the village of Pepin), unless the page says it is this one.
  const mine = typeWord(g);
  const nh = norm(h);
  const hostSelf = selfNames(g).some((c) => nh.includes(`${mine}of${c}`));
  if (h && !t && !VENDOR_HOST.test(h) && !hostSelf && says?.self !== true) {
    for (const t of PATH_TYPES) {
      if (t === mine) continue;
      const sake = index.namesake(g, t);
      if (!sake) continue;
      const byName = selfNames(g).some((c) => nh.includes(`${t}of${c}`));
      const countyHost = t === "county" && selfNames(g).some((c) => countyHostOf(h, c));
      if (byName || countyHost) return `host_namesake:${sake.name}`;
    }
  }
  // The path says another type of government, one that shares this one's name; unless the host
  // or the page says this one's type and name (villageofoxfordwi.com/town-budget). A county's
  // page about its townships' zoning is its own.
  const types = pathTypes(path);
  if (!types.has(mine) && !leadNamesSelf && !hostSelf)
    for (const t of types)
      if (
        t !== mine &&
        !(isCounty && t === "township") &&
        // A city's own page about the county's levy (icgov.org/finance/county-tax-levy.pdf).
        !(t === "county" && h !== "" && h === wh) &&
        index.namesake(g, t)
      )
        return `path_namesake:${t}`;
  // A title naming another government: unless the address names this one and the other is not a
  // namesake (a township's page on the county's site, titled with the county's banner).
  if (
    says?.other &&
    !says.self &&
    !(urlNamesSelf && coreName(says.other.name) !== coreName(g.name))
  )
    return `title_other:${says.other.name}`;
  return null;
}

/** The folder a website lives in: "/villages/x/index.php" → "/villages/x/", "/351/Town" → "/351/town/". */
export function folderOf(u: string): string {
  const path = pathOf(u).replace(/\/[^/]*\.[a-z0-9]{2,5}$/, "/");
  return path.endsWith("/") ? path : `${path}/`;
}

/**
 * Whether a municipality's or township's meetings page is the county's own: on the county website,
 * outside the town's folder there, with neither the address nor the page's text naming the town
 * (the Village of Esperance's was the Schoharie County board's minutes, 2026-12-23). A county page
 * that lists the town's meetings names it and is left alone; so are a county and town that share
 * one website, and a county whose own site is a folder of a state's.
 */
export function countyMeetingsPage(input: {
  gov: GovName;
  url: string;
  websiteUrl: string | null;
  /** The county's own website. */
  countyUrl: string;
  /** The page's title, headings and text, without its menus. */
  text: string;
}): boolean {
  const { gov, url, websiteUrl, countyUrl } = input;
  const host = hostOf(url);
  const county = hostOf(countyUrl);
  if (gov.govType === "county" || !host || !county || folderOf(countyUrl) !== "/") return false;
  if (host !== county && !host.endsWith(`.${county}`)) return false;
  if (websiteUrl !== null && hostOf(websiteUrl) === host) {
    const own = folderOf(websiteUrl);
    if (own === "/" || `${pathOf(url)}/`.startsWith(own)) return false;
  }
  const names = selfNames(gov);
  if (names.length === 0) return false;
  return !saysName(pathOf(url), names) && !saysName(input.text, names);
}

/**
 * Whether whole words of `text` spell one of the names ("Sugar Grove" for sugargrove). A place named
 * like its county is named only where "County" does not follow.
 */
function saysName(text: string, names: readonly string[]): boolean {
  const words = text
    .toLowerCase()
    .replace(/['’.]/g, "")
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  const longest = Math.max(...names.map((n) => n.length));
  for (let i = 0; i < words.length; i++) {
    let run = "";
    for (let j = i; j < words.length && run.length < longest; j++) {
      run += words[j]!;
      if (names.includes(run) && !/^(county|parish|co)$/.test(words[j + 1] ?? "")) return true;
    }
  }
  return false;
}
