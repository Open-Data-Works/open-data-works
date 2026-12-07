// New York State "Counties, Cities, Towns and Villages with Websites" (data.ny.gov 55k6-h6qq,
// NYS ITS): the cities, villages and counties (towns are loaded from ny_towns).
// The website column is often simply not filled in: 37–46% of its blanks name a government
// whose website we verified, so a blank here is no evidence of "no website".
export const blanksAreEvidence = false;
export const sourceUrl = "https://data.ny.gov/resource/55k6-h6qq.json";

export async function fetchPages(get) {
  const url = `${sourceUrl}?$limit=5000&$where=type in('City','Village','County')&$order=swis_code`;
  return [{ url, body: await get(url) }];
}

export function parse(pages) {
  return pages.flatMap((p) =>
    JSON.parse(p.body).map((r) => ({
      name:
        r.type === "County"
          ? `County of ${r.county}`
          : `${r.type} of ${r.type === "Village" ? r.village_name : r.city_name}`,
      county: r.county,
      website: r.website?.url ?? "",
      ref: r.swis_code,
    })),
  );
}
