/**
 * Name matching for scripts/county-pages.mjs, kept here so it is tested. The script reads a
 * county's website for the pages it devotes to each of the county's townships and municipalities.
 * @module
 */

/**
 * A page address whose directory is, by itself, the county's township section:
 * ottertailcounty.gov/township/deer-creek/. There a bare name can only be a township's.
 */
export const TOWNSHIP_PATH_RE = /(?:^|\/)townships?(?:\/|$)/i;

/**
 * Looks a bare name ("deer creek") up among a county's townships. A name shared by two townships
 * is no one's. A name a city or village of the county also bears is no township's in a section
 * that mixes governments, but it is the township's in a section that is only townships
 * (`townshipSection`): Otter Tail County, MN has a Bluffton Township, a Deer Creek Township and
 * a Parkers Prairie Township, and cities of the same names, each on its own page.
 */
export function bareTownshipLookup<G extends { gov_type: string }>(
  governments: readonly G[],
  namesOf: (g: G) => readonly string[],
  keyOf: (text: string) => string,
): (text: string, townshipSection?: boolean) => G | undefined {
  const townships = new Map<string, G | null>();
  const others = new Set<string>();
  for (const g of governments) {
    for (const n of namesOf(g)) {
      if (n.trim().length < 3) continue;
      const k = keyOf(n);
      if (g.gov_type !== "township") {
        others.add(k);
      } else {
        townships.set(k, townships.has(k) && townships.get(k) !== g ? null : g);
      }
    }
  }
  return (text, townshipSection = false) => {
    const k = keyOf(text);
    const g = townships.get(k);
    if (!g) return undefined;
    return others.has(k) && !townshipSection ? undefined : g;
  };
}

/** Child sitemaps that name a kind of government in their address. */
const GOVERNMENT_SITEMAP_RE =
  /township|municipal|cit(?:y|ies)|village|borough|\btowns?\b|communit|local/i;

/**
 * A sitemap index's children in the order to read them: the ones whose address names
 * townships, cities or the like first, because only a few are read. ottertailcounty.gov lists
 * 27 children and its township-sitemap.xml is the eleventh.
 */
export function prioritizeSitemaps(locations: readonly string[]): string[] {
  const named = (loc: string) => GOVERNMENT_SITEMAP_RE.test(loc.replace(/^[a-z]+:\/\/[^/]+/i, ""));
  return [...locations.filter(named), ...locations.filter((l) => !named(l))];
}

/**
 * The office words a county's page title or address may add after a government's name:
 * "Dassel Township Board", "Brunswick Township Information" (kanabeccounty.org), "Cedar Creek
 * Township Trustee". Takes a tidied name (lower case, letters and single spaces, a space at each
 * end) and drops them from the end, so the name compares equal to the government's own.
 */
export function dropOfficeWords(tidied: string): string {
  return tidied.replace(
    /(?: (?:trustees?|board|boards|office|offices|government|officials|information|info))+ $/,
    " ",
  );
}
