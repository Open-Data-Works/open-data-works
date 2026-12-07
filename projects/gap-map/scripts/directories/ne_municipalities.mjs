// League of Nebraska Municipalities, "Municipal Members": each member city or village's name
// links to its website (377 members, no county; names are matched state-wide, unique only).
export const sourceUrl = "https://www.lonm.org/about/municipal-members/";

export async function fetchPages(get) {
  return [{ url: sourceUrl, body: await get(sourceUrl) }];
}

export function parse(pages) {
  const rows = [];
  for (const p of pages) {
    const links = [...p.body.matchAll(/<a[^>]*href="([^"]+)"[^>]*>\s*([^<]{2,60}?)\s*<\/a>/g)];
    const start = links.findIndex((m) => m[2].trim() === "View Member Benefits");
    if (start < 0) throw new Error("member list not found");
    for (const [, href, name] of links.slice(start + 1)) {
      // The list ends where the page's own links resume.
      if (href.includes("lonm.org") || href.startsWith("/") || href.startsWith("#")) break;
      rows.push({ name: name.trim().replace(/&amp;/g, "&"), county: "", website: href.trim() });
    }
  }
  return rows;
}
