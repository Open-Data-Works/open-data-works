// New York State Towns Hierarchy with Websites (data.ny.gov hnrk-kcnd, NYS ITS): every town
// with its county and website. Open data, served as JSON by the Socrata API.
// The website column is often simply not filled in: 37–46% of its blanks name a government
// whose website we verified, so a blank here is no evidence of "no website".
export const blanksAreEvidence = false;
export const sourceUrl = "https://data.ny.gov/resource/hnrk-kcnd.json";

export async function fetchPages(get) {
  const url = `${sourceUrl}?$limit=5000&$order=swis_code`;
  return [{ url, body: await get(url) }];
}

export function parse(pages) {
  return pages.flatMap((p) =>
    JSON.parse(p.body).map((r) => ({
      name: `Town of ${r.town_name}`,
      county: r.county,
      website: r.website?.url ?? "",
      ref: r.swis_code,
    })),
  );
}
