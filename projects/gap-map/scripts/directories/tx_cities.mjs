// Texas Municipal League directory: an empty city search lists all 1,226 Texas cities with a
// profile link; each profile's <dl> carries county (one or several) and website. One request per
// profile, sequential and paced. The bundle keeps the list page whole and, per profile, the
// <dl>…</dl> block verbatim (the rest of each page is site navigation, ~60 KB each).
export const sourceUrl = "https://directory.tml.org/results?search[type]=city&search[city]=";
const ORIGIN = "https://directory.tml.org";

const pause = (ms) => new Promise((r) => setTimeout(r, ms));

export async function fetchPages(get) {
  const list = await get(sourceUrl);
  const ids = [...new Set([...list.matchAll(/href="\/profile\/city\/(\d+)"/g)].map((m) => m[1]))];
  const pages = [{ url: sourceUrl, body: list }];
  for (const [i, id] of ids.entries()) {
    const url = `${ORIGIN}/profile/city/${id}`;
    try {
      const html = await get(url);
      const dl = /<dl[^>]*>[\s\S]*?<\/dl>/.exec(html)?.[0] ?? "";
      const title = /<h1[^>]*>([\s\S]*?)<\/h1>/.exec(html)?.[1] ?? "";
      pages.push({ url, body: `<h1>${title}</h1>${dl}` });
    } catch (err) {
      if (err.name === "RobotsRefused") throw err; // the directory is closed to us: not an empty one
      pages.push({ url, body: "", error: String(err) });
    }
    if (i % 100 === 99) process.stdout.write(`  profiles ${i + 1}/${ids.length}\n`);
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
  const rows = [];
  for (const p of pages.slice(1)) {
    const fields = Object.fromEntries(
      [...p.body.matchAll(/<dt>([^<]*)<\/dt>\s*<dd>([\s\S]*?)<\/dd>/g)].map((m) => [
        text(m[1]).replace(/:$/, ""),
        m[2],
      ]),
    );
    const name = text(/<h1>([\s\S]*?)<\/h1>/.exec(p.body)?.[1] ?? "");
    const website = /href="([^"]+)"/.exec(fields["Website"] ?? "")?.[1] ?? "";
    if (!name || !fields["County"]) continue;
    rows.push({ name, county: text(fields["County"]), website, ref: p.url.split("/").pop() });
  }
  return rows;
}
