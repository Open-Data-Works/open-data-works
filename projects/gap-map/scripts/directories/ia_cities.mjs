// Iowa League of Cities, "Cities in Iowa": one table of all 947 cities with county, population
// and website (every Iowa municipality is a city).
export const sourceUrl = "https://iowaleague.org/cities-in-iowa/";

export async function fetchPages(get) {
  return [{ url: sourceUrl, body: await get(sourceUrl) }];
}

const text = (html) =>
  html
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&#0?39;|&rsquo;/g, "'")
    .replace(/\s+/g, " ")
    .trim();

export function parse(pages) {
  const rows = [];
  for (const p of pages) {
    for (const [, tr] of p.body.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)) {
      const cells = [...tr.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((m) => m[1]);
      if (cells.length < 5) continue;
      const href = /href="([^"]+)"/.exec(cells[4])?.[1] ?? "";
      rows.push({
        name: `City of ${text(cells[0])}`,
        county: text(cells[2]),
        // Some entries carry the scheme twice ("http://https://...").
        website: href.trim().replace(/^https?:\/\/(?=https?:\/\/)/i, ""),
      });
    }
  }
  return rows;
}
