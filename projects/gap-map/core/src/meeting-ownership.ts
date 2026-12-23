/**
 * Whose portal is it? A meeting source has one claimant in most cases, and nothing else says the
 * portal is really theirs: Charlotte County FL held `leecofl`, Lee County's CivicClerk, and a
 * township held its county's AgendaCenter because the township's website is a page on the county's
 * site (docs/audits/new-meetings-check-2026-12-22). These rules name the other government from
 * what the directory already knows, so refreshMeetingSources can hold such a source. Pure.
 *
 * Both rules abstain when in doubt: a held source shows none of its meetings, so a wrong hold
 * hides a government's real ones.
 * @module
 */
import { STATE_CODES } from "./essentials-detect.js";
import { norm, selfNames } from "./other-government.js";
import type { GovName } from "./other-government.js";

export const MEETING_HOLD_REASONS = ["subpage_of_other", "tenant_other", "tenant_state"] as const;
export type MeetingHoldReason = (typeof MEETING_HOLD_REASONS)[number];

/** Paths that are a site's homepage, not a page on it ("/", "/index.php", "/Home", "/1/Home"). */
const HOME_PATH = /^\/*(?:(?:\d+\/)?home(?:\.\w{2,5})?|(?:index|default)(?:\.\w{2,5})?)?\/*$/i;

/** Whether a website address is its host's homepage. A query (`/?page_id=7`) names a page. */
export function isHomePage(url: string): boolean {
  try {
    const u = new URL(url);
    return HOME_PATH.test(u.pathname) && u.search === "";
  } catch {
    return false;
  }
}

/** Government words a vendor tenant spells before a name, and whether they say county. */
const TENANT_PREFIXES: readonly [string, boolean][] = [
  ["countyof", true],
  ["cityof", false],
  ["townof", false],
  ["villageof", false],
  ["boroughof", false],
  ["townshipof", false],
];
/** The same after a name; `co` as in `leecofl`. */
const TENANT_SUFFIXES: readonly [string, boolean][] = [
  ["county", true],
  ["cnty", true],
  ["parish", true],
  ["co", true],
  ["city", false],
  ["town", false],
  ["village", false],
  ["borough", false],
  ["township", false],
  ["twp", false],
];

/** A bare name this short is as likely an acronym (`ada`): it counts only with a government word. */
const MIN_BARE_NAME = 5;

interface TenantReading {
  name: string;
  /** true: the tenant says county; false: says city, town, ...; null: says neither. */
  county: boolean | null;
}

/** Every name a tenant may spell: `leecofl` in FL reads leecofl, leeco, and lee (county). */
function tenantReadings(tenant: string, state: string): TenantReading[] {
  const st = state.toLowerCase();
  const whole = norm(tenant.replace(/^pub-/i, "")); // eScribe's `pub-hollister`
  const bases = new Set([whole]);
  for (const tail of [st, "gov", `${st}gov`, `gov${st}`])
    if (whole.endsWith(tail)) bases.add(whole.slice(0, -tail.length));
  const out: TenantReading[] = [];
  for (const b of bases) {
    out.push({ name: b, county: null });
    for (const [w, county] of TENANT_PREFIXES)
      if (b.startsWith(w)) out.push({ name: b.slice(w.length), county });
    for (const [w, county] of TENANT_SUFFIXES)
      // In Colorado a closing "co" is the state: `lakeco` does not say county.
      if (b.endsWith(w) && !(w === "co" && st === "co" && b === whole))
        out.push({ name: b.slice(0, -w.length), county });
  }
  return out.filter((r) => r.name.length >= (r.county === null ? MIN_BARE_NAME : 3));
}

const spells = (r: TenantReading, g: GovName): boolean =>
  (r.county === null || r.county === (g.govType === "county")) && selfNames(g).includes(r.name);

const TENANT_STATE_RE = new RegExp(`-(${STATE_CODES})$`, "i");

/**
 * Whether a tenant that ends in its state (Municode Meetings: `bristol-ri`) names another state than
 * the claimant's: Bristol, Indiana does not own `bristol-ri`. The platform names tenants
 * `<place>-<st>` (`waltoncounty-ga`), so `-co` is Colorado, never county.
 */
export function tenantOfOtherState(tenant: string, state: string): boolean {
  const named = TENANT_STATE_RE.exec(tenant)?.[1]?.toUpperCase();
  return named !== undefined && named !== state.toUpperCase();
}

/** Whether a vendor tenant spells this government's own name exactly (`seattle`, `polkcountyia`). */
export function tenantSpells(tenant: string, state: string, g: GovName): boolean {
  return tenantReadings(tenant, state).some((r) => spells(r, g));
}

/**
 * The government of the state a vendor tenant names in place of `g`, or null. The tenant, less its
 * state and government words, must BE the other's name (never merely contain it) and must not be
 * `g`'s own, nor a shortened form of it: `grossepointemi` is the City of Grosse Pointe Park's portal
 * although a City of Grosse Pointe exists. A tenant that says county is no short form of a city's
 * name, nor the reverse: `lakecountyil` is not the City of Lake Forest's.
 */
export function tenantOfOther(
  tenant: string,
  state: string,
  g: GovName,
  stateGovernments: Iterable<GovName>,
): GovName | null {
  const own = selfNames(g);
  // A name too short to find in an address: nothing to judge by.
  if (own.length === 0 || tenantSpells(tenant, state, g)) return null;
  const readings = tenantReadings(tenant, state).filter(
    (r) =>
      (r.county !== null && r.county !== (g.govType === "county")) ||
      !own.some((n) => n.includes(r.name)),
  );
  if (readings.length === 0) return null;
  for (const o of stateGovernments)
    if (o.id !== g.id && readings.some((r) => spells(r, o))) return o;
  return null;
}
