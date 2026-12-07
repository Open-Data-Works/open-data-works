/**
 * Indiana township pages on the state's own platform (in.gov): each township may have a page at
 * www.in.gov/townships/<name><county number>/ and a host <name>township<county number>.in.gov
 * that redirects to it. The county number is the county's place in alphabetical order, which is
 * (FIPS county code + 1) / 2 (Adams 1, Allen 2, ... Whitley 92). Used by
 * scripts/in-gov-townships.mjs; kept here so the naming is tested.
 * @module
 */

/** The name part of an in.gov township address: lower case letters only, no "civil" marker. */
export function inGovNameSlug(name: string): string {
  return name
    .toLowerCase()
    .replace(/^civil /, "")
    .replace(/ civil$/, "")
    .replace(/[^a-z]/g, "");
}

/** Indiana's county number for a 3-digit FIPS county code ("183" -> 92), or null if not Indiana's. */
export function inCountyNumber(fipsCounty: string): number | null {
  const code = Number(fipsCounty);
  if (!Number.isInteger(code) || code < 1 || code > 183 || code % 2 === 0) return null;
  return (code + 1) / 2;
}

export interface InGovAddresses {
  /** www.in.gov/townships/<slug>/ */
  pageUrl: string;
  /** Hosts to look up (a hyphenated variant for names of more than one word). */
  hosts: string[];
}

/** The addresses an Indiana township would have on the state platform, or null without a county number. */
export function inGovTownshipAddresses(name: string, fipsCounty: string): InGovAddresses | null {
  const num = inCountyNumber(fipsCounty);
  const base = inGovNameSlug(name);
  if (num === null || base === "") return null;
  const hosts = new Set([`${base}township${num}.in.gov`]);
  const words = name
    .toLowerCase()
    .replace(/^civil /, "")
    .replace(/ civil$/, "")
    .trim()
    .split(/\s+/);
  if (words.length > 1) hosts.add(`${words.join("-")}township${num}.in.gov`);
  return { pageUrl: `https://www.in.gov/townships/${base}${num}/`, hosts: [...hosts] };
}
