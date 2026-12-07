// Ohio Township Association, "Ohio Townships Map": all 1,308 townships by county, about half
// linked to the township's website (one HTML page, one accordion per county).
export const sourceUrl = "https://www.ohiotownships.org/ohio-townships-map";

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
    const sections = p.body.split(/<div id="[^"]+" class="anchor-top-offset"><\/div>/).slice(1);
    for (const section of sections) {
      const title = /class="panel-title">([\s\S]*?)<\/h4>/.exec(section)?.[1];
      if (!title) continue;
      const county = text(title);
      for (const [, li] of section.matchAll(/<li>([\s\S]*?)<\/li>/g)) {
        const href = /href="([^"]+)"/.exec(li)?.[1] ?? "";
        const name = text(li);
        if (!name) continue;
        rows.push({ name: `${name} Township`, county, website: href.trim() });
      }
    }
  }
  return rows;
}
