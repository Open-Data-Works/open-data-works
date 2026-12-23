// CLOSED since 2026-12-23: robots.txt disallows /w/, where the API is, so a new load stops with that
// rule (docs/CRAWL-POLICY.md). Kept for the stored bundles (--bundle).
//
// Wikipedia's township (or, with --type municipal, city/town/village/borough) articles for one
// state, as a directory: every article in a "Townships in <County> County, <State>" category (or
// "Cities in …", "Villages in …", …), with the "website" field of its infobox. Loaded as slug
// `<st>_wikipedia` (publisher `directory_<st>_wikipedia` for both types: one article per
// government, and the strong probe measures the stale rate per type, address-probe.ts). A listed site becomes
// a candidate to verify (Wikipedia listed every township site the address probe and the state
// directory both missed, 2026-10-10); an infobox with an empty website field is one voice saying
// the township has none — the third one confirmed_none needs beside a directory blank and an
// address-probe miss (core/src/website-absence.ts). An article without an infobox, or whose
// field is a template we cannot resolve ({{Official URL}} reads Wikidata), contributes nothing.
//
// The bundle keeps every MediaWiki API response verbatim (category listings and wikitext), so
// each row can be traced to the revision it was read from. Requests are paced and back off on
// HTTP 429: the egress IP is shared.
import { STATE_NAMES } from "../../core/dist/index.js";
import { option } from "../lib/admin.mjs";
import { politeFetcher } from "../lib/polite-request.mjs";

const API = "https://en.wikipedia.org/w/api.php";
const USER_AGENT =
  "CivicDirectory/1.0 (https://github.com/Open-Data-Works/open-data-works; directory of official local government websites)";
const { politeFetch } = politeFetcher(USER_AGENT);

/** Category words per government type: "Townships in …", "Cities in …". */
const KINDS = {
  township: ["Townships"],
  municipal: ["Cities", "Towns", "Villages", "Boroughs"],
};
// A county-level category: "Cities in Cook County, Illinois", "… Parish, Louisiana",
// "… Borough, Alaska".
const COUNTY_CATEGORY = /^Category:(\w+) in (.+?) (?:County|Parish|Borough|Census Area), /;

/**
 * States whose Wikipedia blanks are not sent (load-directory.mjs blanksAreEvidence): there they
 * mean "not filled in" — about half name a government whose website is verified (2026-10-11:
 * New York 51%, as unreliable as its open-data directories; Utah 49%). Elsewhere 0–32%.
 */
const NO_BLANKS = new Set(["NY", "UT"]);

let state = "";
let govType = "township";
export let blanksAreEvidence = true;
export function configure(args, st) {
  state = st.toUpperCase();
  if (!STATE_NAMES[state]) throw new Error(`unknown state ${st}`);
  blanksAreEvidence = !NO_BLANKS.has(state);
  govType = option(args, "type", "township");
  if (!KINDS[govType]) throw new Error(`--type must be one of ${Object.keys(KINDS).join(", ")}`);
}
const stateName = () => STATE_NAMES[state].replace(/\b\w/g, (c) => c.toUpperCase());
/** The state-level category's spelling: "Cities in Georgia (U.S. state)" (Georgia is a country). */
const TOP_NAMES = { GA: "Georgia (U.S. state)", NY: "New York (state)", WA: "Washington (state)" };
const topName = () => TOP_NAMES[state] ?? stateName();
export const sourceUrlFor = () =>
  `https://en.wikipedia.org/wiki/Category:${KINDS[govType][0]}_in_${topName().replace(/ /g, "_")}`;
/** The two types' bundles are separate files. */
export const fileStemFor = (slug) => (govType === "township" ? slug : `${slug}-${govType}`);

const pause = (ms) => new Promise((r) => setTimeout(r, ms));

async function api(params) {
  const url = `${API}?${new URLSearchParams({ format: "json", formatversion: "2", maxlag: "5", ...params })}`;
  for (let attempt = 0; attempt < 6; attempt++) {
    await pause(1100);
    const res = await politeFetch(url, {
      headers: { "Api-User-Agent": USER_AGENT },
      timeoutMs: 30_000,
    });
    const body = await res.text();
    if (res.status === 429 || res.status === 503 || body.includes('"code":"maxlag"')) {
      await pause(5000 * (attempt + 1));
      continue;
    }
    if (!res.ok) throw new Error(`GET ${url} → HTTP ${res.status}`);
    return { url, body };
  }
  throw new Error(`GET ${url}: still rate-limited after retries`);
}

/** Every member of a category, following continuation; the raw responses are kept. */
async function members(title, type, pages) {
  const out = [];
  let cont = {};
  for (;;) {
    const r = await api({
      action: "query",
      list: "categorymembers",
      cmtitle: title,
      cmtype: type,
      cmlimit: "500",
      ...cont,
    });
    pages.push(r);
    const j = JSON.parse(r.body);
    out.push(...(j.query?.categorymembers ?? []).map((m) => m.title));
    if (!j.continue) return out;
    cont = j.continue;
  }
}

export async function fetchPages() {
  const pages = [];
  const subcats = [];
  for (const word of KINDS[govType]) {
    // County categories sit under the state's category, or under its "… by county" (parish,
    // borough) child.
    // A state without, say, boroughs has an empty or missing category: no members.
    const top = await members(`Category:${word} in ${topName()}`, "subcat", pages);
    subcats.push(...top);
    for (const b of top.filter((t) => / by (?:county|parish|borough)$/.test(t)))
      subcats.push(...(await members(b, "subcat", pages)));
  }
  const counties = [
    ...new Set(subcats.filter((t) => KINDS[govType].includes(COUNTY_CATEGORY.exec(t)?.[1] ?? ""))),
  ];
  process.stdout.write(`  ${counties.length} county categories\n`);
  const titles = [];
  for (const c of counties) titles.push(...(await members(c, "page", pages)));
  const unique = [...new Set(titles)];
  for (let i = 0; i < unique.length; i += 50) {
    pages.push(
      await api({
        action: "query",
        prop: "revisions",
        rvprop: "content|ids",
        rvslots: "main",
        // The lead section holds the infobox; whole city articles overflow the 20 MB upload.
        rvsection: "0",
        titles: unique.slice(i, i + 50).join("|"),
      }),
    );
    if (i % 500 === 0) process.stdout.write(`  wikitext ${i + 50}/${unique.length}\n`);
  }
  return pages;
}

/**
 * The top-level parameters of the template that starts at `start` ("{{Infobox …"), by name.
 * Nesting is tracked: a parameter's value may hold templates ({{maplink … }} over many lines,
 * whose closing "}}" starts a line) and links ([[a|b]]) with pipes of their own. Reading line by
 * line and stopping at the first "}}" lost every field after Chicago's map (2026-10-11).
 */
export function templateParams(text, start) {
  const params = new Map();
  let depth = 0;
  let links = 0;
  let part = null; // text of the current top-level parameter
  const flush = () => {
    if (part === null) return;
    const eq = part.indexOf("=");
    if (eq > 0) params.set(part.slice(0, eq).trim().toLowerCase(), part.slice(eq + 1));
  };
  for (let i = start; i < text.length; i++) {
    const two = text.slice(i, i + 2);
    if (two === "{{") {
      depth++;
      if (depth > 1) part = part === null ? null : part + two;
      i++;
    } else if (two === "}}") {
      depth--;
      if (depth === 0) {
        flush();
        return params;
      }
      if (part !== null) part += two;
      i++;
    } else if (two === "[[") {
      links++;
      if (part !== null) part += two;
      i++;
    } else if (two === "]]") {
      links = Math.max(0, links - 1);
      if (part !== null) part += two;
      i++;
    } else if (text[i] === "|" && depth === 1 && links === 0) {
      flush();
      part = "";
    } else if (part !== null) {
      part += text[i];
    }
  }
  return null; // never closed: unreadable
}

/** The infobox's website value as a URL; "" when the field is empty; null when unknown. */
export function infoboxWebsite(wikitext) {
  const start = wikitext.search(/\{\{\s*Infobox[ _](?:settlement|U\.?S\.? township|township)/i);
  if (start < 0) return null; // no infobox: no evidence
  const params = templateParams(wikitext, start);
  if (params === null) return null;
  const value = params.get("website");
  if (value === undefined) return ""; // the infobox has no website field: it gives none
  const v = value.replace(/<!--[\s\S]*?-->/g, "").trim();
  if (v === "") return "";
  const tpl = /\{\{\s*URL\s*\|\s*([^|}]+)/i.exec(v);
  const ext = /\[\s*(https?:\/\/[^\s\]]+)/i.exec(v);
  const bare = /(https?:\/\/[^\s|\]}<]+)/i.exec(v);
  const domain = /^([a-z0-9-]+(?:\.[a-z0-9-]+)+(?:\/[^\s|}]*)?)$/i.exec(v);
  const raw = tpl?.[1] ?? ext?.[1] ?? bare?.[1] ?? domain?.[1] ?? null;
  if (!raw) return null; // {{Official URL}} and the like: cannot tell here
  const url = raw.trim();
  return /^https?:\/\//i.test(url) ? url : `http://${url}`;
}

/** "Cities" → "city": the type word a row's name carries for matching ("Albion village"). */
const singular = (word) => word.toLowerCase().replace(/ies$/, "y").replace(/s$/, "");

export function parse(pages) {
  // An article is in one category per county it spans (and per type word, rarely).
  const listed = new Map(); // title → { word, counties }
  for (const p of pages) {
    const j = JSON.parse(p.body);
    const params = new URL(p.url).searchParams;
    if (params.get("list") === "categorymembers" && params.get("cmtype") === "page") {
      const m = COUNTY_CATEGORY.exec(params.get("cmtitle") ?? "");
      if (!m) continue;
      for (const page of j.query?.categorymembers ?? []) {
        const e = listed.get(page.title) ?? { word: m[1], counties: [] };
        if (!e.counties.includes(m[2])) e.counties.push(m[2]);
        listed.set(page.title, e);
      }
    }
  }
  const rows = [];
  for (const p of pages) {
    const j = JSON.parse(p.body);
    if (new URL(p.url).searchParams.get("prop") !== "revisions") continue;
    for (const page of j.query?.pages ?? []) {
      const text = page.revisions?.[0]?.slots?.main?.content ?? "";
      const entry = listed.get(page.title);
      if (!entry || !text || /^#REDIRECT/i.test(text)) continue;
      const website = infoboxWebsite(text);
      if (website === null) continue;
      // "Albion (village), New York" → "Albion".
      const base = page.title
        .split(",")[0]
        .replace(/\s*\([^)]*\)\s*/g, " ")
        .trim();
      let name;
      if (govType === "township") {
        if (!/ township$/i.test(base)) continue;
        name = base;
      } else {
        const word = singular(entry.word);
        // "Lake Bluff" → "Lake Bluff village"; a title already ending in its type word stays.
        name = new RegExp(` ${word}$`, "i").test(base) ? base : `${base} ${word}`;
      }
      rows.push({
        name,
        county: entry.counties.join(", "),
        website,
        ref: `rev:${page.revisions[0].revid}`,
      });
    }
  }
  return rows;
}
