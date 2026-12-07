// Wisconsin Towns Association, "Town Websites": one table of towns with county and website.
export const sourceUrl = "https://www.wisctowns.com/resources/town-websites/";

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
      const cell = (title) =>
        new RegExp(`data-title="${title}"[^>]*>([\\s\\S]*?)</td>`).exec(tr)?.[1] ?? null;
      const name = cell("Town Name");
      const county = cell("County");
      const href = /href="([^"]*)"/.exec(cell("Website URL") ?? "")?.[1];
      if (!name || !county || !href) continue;
      // Villages share the table as "Vil Of <name>".
      const label = text(name);
      const village = /^vil\.? of /i.exec(label);
      rows.push({
        name: village ? `Village of ${label.slice(village[0].length)}` : `Town of ${label}`,
        county: text(county),
        website: href.trim().replace(/^\/\//, ""),
      });
    }
  }
  return rows;
}
