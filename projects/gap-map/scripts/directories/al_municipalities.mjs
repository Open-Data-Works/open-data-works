// Alabama League of Municipalities directory (iMIS): all 456 member municipalities with
// website, 20 per page, paged by posting the grid's own "Next Page" button back. No county in
// the rows: names are matched state-wide, unique only.
import { politeFetcher } from "../lib/polite-request.mjs";

export const sourceUrl = "https://alm.imiscloud.com/ALALM/ALALM/About/ALM-Municipal-Directory.aspx";
const USER_AGENT = "CivicDirectory/1.0 (+https://github.com/Open-Data-Works/open-data-works)";
const { politeFetch } = politeFetcher(USER_AGENT);

const unescape = (s) =>
  s
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");

export async function fetchPages() {
  const cookies = new Map();
  const call = async (init = {}) => {
    const res = await politeFetch(sourceUrl, {
      ...init,
      headers: {
        Cookie: [...cookies].map(([k, v]) => `${k}=${v}`).join("; "),
        ...(init.headers ?? {}),
      },
      timeoutMs: 60_000,
    });
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(";");
      const i = pair.indexOf("=");
      cookies.set(pair.slice(0, i), pair.slice(i + 1));
    }
    if (!res.ok) throw new Error(`${init.method ?? "GET"} ${sourceUrl} → HTTP ${res.status}`);
    return res.text();
  };
  const pages = [];
  let html = await call();
  for (let n = 1; n <= 60; n++) {
    pages.push({ url: `${sourceUrl} (page ${n})`, body: html });
    const next = /<input type="submit" name="([^"]+)"[^>]*title="Next Page"[^>]*>/.exec(html);
    if (!next || next[0].includes('onclick="return false;"')) break;
    const form = new URLSearchParams();
    for (const m of html.matchAll(
      /<input type="hidden" name="([^"]+)" id="[^"]*" value="([^"]*)"/g,
    ))
      form.append(m[1], unescape(m[2]));
    form.append(next[1], " ");
    await new Promise((r) => setTimeout(r, 300));
    html = await call({
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: form.toString(),
    });
  }
  return pages;
}

export function parse(pages) {
  const byName = new Map();
  for (const p of pages) {
    for (const [, tr] of p.body.matchAll(
      /<tr[^>]*class="rg(?:Alt)?Row[^"]*"[^>]*>([\s\S]*?)<\/tr>/g,
    )) {
      const name = /<a title="([^"]+)" href="javascript:ShowDialog/.exec(tr)?.[1];
      if (!name) continue;
      const website = /<a href=["']?([^"' >]+)["']?\s+target="_blank">/.exec(tr)?.[1] ?? "";
      byName.set(name, { name: unescape(name), county: "", website });
    }
  }
  return [...byName.values()];
}
