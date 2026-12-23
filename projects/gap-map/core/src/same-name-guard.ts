/**
 * The "same name, same county, different type" guard. New York alone has hundreds of villages that
 * share a name and a county with the town around them (the Village of Southampton lies in the Town
 * of Southampton), and Illinois and Michigan have cities inside a township of the same name. A
 * federal file that says only "Southampton", or gives the place code of one while naming the type
 * of the other, can put one government's bridges or money on the other's page.
 *
 * Every join that uses a name, or a place code whose source also states the government's type,
 * asks this guard. It answers with one government or with nothing, never with a best guess.
 */
import { parseGovernmentName, type GovernmentKind } from "./epa-water.js";

export interface GuardGovernment {
  id: string;
  /** Census unit name, such as TOWN OF SOUTHAMPTON. */
  name: string;
  gov_type: string;
  /** Two-digit state and three-digit county FIPS codes. */
  fips_state: string;
  fips_county: string;
}

interface Entry<G> {
  gov: G;
  kind: GovernmentKind;
}

export interface SameNameIndex<G extends GuardGovernment = GuardGovernment> {
  byPlace: Map<string, Entry<G>[]>;
}

const placeKey = (state: string, county: string, base: string) => `${state}|${county}|${base}`;

export function buildSameNameIndex<G extends GuardGovernment>(
  govs: readonly G[],
): SameNameIndex<G> {
  const byPlace = new Map<string, Entry<G>[]>();
  for (const gov of govs) {
    const { kind, base } = parseGovernmentName(gov.name);
    const key = placeKey(gov.fips_state, gov.fips_county, base);
    const list = byPlace.get(key);
    if (list) list.push({ gov, kind });
    else byPlace.set(key, [{ gov, kind }]);
  }
  return { byPlace };
}

/**
 * The town or city governments that share this one's name and county but are of the other type
 * (municipal against township). A county never counts: Census names it apart, and no source
 * confuses the two by code.
 */
export function sameNameOtherType<G extends GuardGovernment>(
  index: SameNameIndex<G>,
  gov: GuardGovernment,
): G[] {
  if (gov.gov_type === "county") return [];
  const { base } = parseGovernmentName(gov.name);
  return (index.byPlace.get(placeKey(gov.fips_state, gov.fips_county, base)) ?? [])
    .map((e) => e.gov)
    .filter((g) => g.gov_type !== "county" && g.gov_type !== gov.gov_type);
}

/** What a source said about a government, already split into its type word and its place name. */
export interface NamedGovernment {
  fips_state: string;
  fips_county: string;
  /** The type word the source used, or null when it gave a bare name. */
  kind: GovernmentKind | null;
  /** The place name as `parseGovernmentName` returns it (upper case, abbreviations spelled out). */
  base: string;
}

export type SameNameResult<G> =
  | { ok: true; gov: G }
  /** `none`: no government of that name and type in the county. `unclear`: more than one. */
  | { ok: false; reason: "none" | "unclear" };

/** The government types a type word can name. A city, village or borough is never a township. */
function typeFits(kind: GovernmentKind | null, govType: string): boolean {
  switch (kind) {
    case "COUNTY":
    case "PARISH":
      return govType === "county";
    case "TOWNSHIP":
    case "PLANTATION":
      return govType === "township";
    case "CITY":
    case "VILLAGE":
    case "BOROUGH":
      return govType === "municipal";
    default:
      // TOWN is a township in New England, New York and Wisconsin and a municipality elsewhere.
      return govType === "municipal" || govType === "township";
  }
}

/**
 * The one government a name and type word mean in a county. When a government there carries the
 * very same type word, only those are candidates ("Town of Southampton" is the town, not the
 * village); otherwise every type the word can name is. Anything but exactly one is refused.
 */
export function pickSameName<G extends GuardGovernment>(
  index: SameNameIndex<G>,
  named: NamedGovernment,
): SameNameResult<G> {
  const fits = (
    index.byPlace.get(placeKey(named.fips_state, named.fips_county, named.base)) ?? []
  ).filter(
    // Alaska's boroughs are counties to Census: only the very same word may name one.
    (e) =>
      typeFits(named.kind, e.gov.gov_type) || (named.kind === "BOROUGH" && e.kind === "BOROUGH"),
  );
  const exact = fits.filter((e) => e.kind === named.kind);
  const found = exact.length ? exact : fits;
  if (found.length === 1) return { ok: true, gov: found[0]!.gov };
  return { ok: false, reason: found.length ? "unclear" : "none" };
}
