// Tennessee cities from the UT Municipal Technical Advisory Service (MTAS) city directory. Its
// search endpoint lists all 345 cities in one response (JSON whose Results is card HTML carrying
// each city's profile link and county or counties); each profile's contact rail carries the
// website. One request per profile, sequential and paced. The bundle keeps the listing whole and,
// per profile, the <h1> and the contact rail verbatim (the rest of each page is navigation).
export const sourceUrl =
  "https://www.mtas.tennessee.edu/rocket_search/city?pageindex=0&pagesize=400";
const ORIGIN = "https://www.mtas.tennessee.edu";

const pause = (ms) => new Promise((r) => setTimeout(r, ms));

export async function fetchPages(get) {
  const list = await get(sourceUrl);
  const cards = JSON.parse(list).Results;
  const slugs = [
    ...new Set([...cards.matchAll(/href="\/directories\/cities\/([a-z0-9-]+)"/g)].map((m) => m[1])),
  ];
  const pages = [{ url: sourceUrl, body: list }];
  for (const [i, slug] of slugs.entries()) {
    const url = `${ORIGIN}/directories/cities/${slug}`;
    try {
      const html = await get(url);
      const title = /<h1[^>]*>([\s\S]*?)<\/h1>/.exec(html)?.[1] ?? "";
      const rail = /<section class="widget rail-contact[\s\S]*?<\/section>/.exec(html)?.[0] ?? "";
      pages.push({ url, body: `<h1>${title}</h1>${rail}` });
    } catch (err) {
      if (err.name === "RobotsRefused") throw err; // the directory is closed to us: not an empty one
      pages.push({ url, body: "", error: String(err) });
    }
    if (i % 100 === 99) process.stdout.write(`  profiles ${i + 1}/${slugs.length}\n`);
    await pause(150);
  }
  return pages;
}

const text = (html) =>
  html
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&#0?39;|&rsquo;/g, "'")
    .replace(/\s+/g, " ")
    .trim();

export function parse(pages) {
  // County (or counties) per profile slug, from the listing cards.
  const counties = new Map();
  for (const card of JSON.parse(pages[0].body).Results.split('<div class="card-municipality">')) {
    const slug = /href="\/directories\/cities\/([a-z0-9-]+)"/.exec(card)?.[1];
    if (!slug) continue;
    const list = [...card.matchAll(/card-municipality__county">([^<]*)</g)].map((m) => text(m[1]));
    counties.set(slug, list.join(", "));
  }
  const rows = [];
  for (const p of pages.slice(1)) {
    const slug = p.url.split("/").pop();
    const name = text(/<h1>([\s\S]*?)<\/h1>/.exec(p.body)?.[1] ?? "");
    const item = /rail-contact__item--website">([\s\S]*?)<\/li>/.exec(p.body)?.[1] ?? "";
    const website = /<a href="([^"]+)"/.exec(item)?.[1] ?? "";
    if (!name) continue;
    rows.push({ name, county: counties.get(slug) ?? "", website, ref: slug });
  }
  return rows;
}
