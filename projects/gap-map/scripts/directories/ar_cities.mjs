// Arkansas Municipal League member directory: a wpDataTables table whose JSON endpoint the
// public page itself calls (with the nonce embedded in the page). One row per official, city
// fields repeated; the parser keeps one row per city and reads only city, county and website.
import { politeFetcher } from "../lib/polite-request.mjs";

export const sourceUrl = "https://www.armunileague.org/member-directory/";
const AJAX = "https://www.armunileague.org/wp-admin/admin-ajax.php?action=get_wdtable&table_id=10";
const USER_AGENT = "CivicDirectory/1.0 (+https://github.com/Open-Data-Works/open-data-works)";
const { politeFetch } = politeFetcher(USER_AGENT);
const WINDOW = 300;

export async function fetchPages() {
  const cookies = new Map();
  const call = async (url, init = {}) => {
    const res = await politeFetch(url, {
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
    if (!res.ok) throw new Error(`${init.method ?? "GET"} ${url} → HTTP ${res.status}`);
    return res.text();
  };
  const page = await call(sourceUrl);
  const nonce = /wdtNonceFrontendServerSide_10"[^>]*value="([^"]+)"/.exec(page)?.[1];
  if (!nonce) throw new Error("table nonce not found");
  const pages = [];
  for (let start = 0, total = Infinity; start < total; start += WINDOW) {
    const body = await call(AJAX, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        draw: String(start / WINDOW + 1),
        start: String(start),
        length: String(WINDOW),
        wdtNonce: nonce,
      }).toString(),
    });
    total = Number(JSON.parse(body).recordsTotal);
    pages.push({ url: `${AJAX} (start=${start})`, body });
    await new Promise((r) => setTimeout(r, 300));
  }
  return pages;
}

const title = (s) => s.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase());

export function parse(pages) {
  // Columns: 0 city, 3 county ("Perry County", several comma-separated), 16 website (anchor).
  const byCity = new Map();
  for (const p of pages) {
    for (const r of JSON.parse(p.body).data) {
      const city = String(r[0] ?? "").trim();
      if (!city) continue;
      const website = /href="([^"]+)"/.exec(String(r[16] ?? ""))?.[1] ?? String(r[16] ?? "").trim();
      const prev = byCity.get(city);
      if (!prev || (!prev.website && website))
        byCity.set(city, { name: title(city), county: String(r[3] ?? "").trim(), website });
    }
  }
  return [...byCity.values()];
}
