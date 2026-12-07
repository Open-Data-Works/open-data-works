#!/usr/bin/env node
// Read-only detector: confirmed budget and ordinance locations that probably belong to ANOTHER
// government, the biggest failure pattern of the 2026-12 accuracy audit (a county page credited to
// a city, the town's code given to the same-named village, a neighbour's vendor tenant). It reads
// the release export (GET /admin/export/page, or a saved JSON array of its rows) and writes nothing
// to the directory. Fixes go through the normal reject path (essentials-requeue.mjs --reject) after
// a person reads the page; this script only finds candidates.
//
//   ADMIN_SECRET=proxy-injected node projects/gap-map/scripts/wrong-government-scan.mjs \
//     [--rows export.json] [--out hits.json] [--categories budget_finance,ordinances_code]
//
// Strong signals (a hit with any of them is "flagged"):
//   tenant_other     a vendor tenant (municode/amlegal/codepublishing slug, OpenGov or ClearGov
//                    subdomain, ...) names another government of the state and not this one
//   tenant_county    a municipality's or township's tenant is a county's (mcduffie_county)
//   county_site      a municipality's or township's page sits on a county's own site and the
//                    address does not name it
//   muni_for_county  a county's page is a municipality's: its tenant or off-site host names one,
//                    or its own site is shared with a same-named municipality and never says county
//   path_other       the address names another government: "town-of-avon" for the Village of Avon
//                    (when a Town of Avon exists), "sioux-county-auditor" on a city's site
//   shared_named     the same address is credited to several governments and names another of them
//   shared_namesake  the same address is credited to two same-named governments of different types
//                    (Town and Village of Avon): at most one of them owns it
// Weak signals (listed, not flagged): shared_url, shared_tenant.
//
// Limits: names are matched on the address only (no page is fetched); coded vendor ids
// (ecode360.com/AV1136) name nobody, so they are caught only when shared.
import { readFileSync, writeFileSync } from "node:fs";
import { adminClient, option } from "./lib/admin.mjs";
import {
  COUNTY_MARK,
  NameIndex,
  VENDOR_HOST,
  coreName,
  hostOf,
  safeDecode,
  statePortal,
  typeWord as coreTypeWord,
  vendorTenant,
} from "../core/dist/index.js";

const args = process.argv.slice(2);
const cats = option(args, "categories", "budget_finance,ordinances_code").split(",");
const rowsFile = option(args, "rows", undefined);
const out = option(args, "out", undefined);

export const STRONG = [
  "tenant_other",
  "tenant_county",
  "county_site",
  "muni_for_county",
  "path_other",
  "shared_named",
  "shared_namesake",
];

// The name logic is shared with the verification guard (core/src/other-government.ts).
/** The guard's view of an export row. */
const gn = (g) => ({ id: g.government_id, name: g.name, govType: g.gov_type });
const host = hostOf;
const pathOf = (u) => {
  try {
    return decodeURIComponent(new URL(u).pathname).toLowerCase();
  } catch {
    return "";
  }
};
const normUrl = (u) =>
  u
    .toLowerCase()
    .replace(/^https?:\/\/(www\.)?/, "")
    .replace(/#.*$/, "")
    .replace(/\/+$/, "");
const tenant = vendorTenant;

/** Government types an address spells out ("townof", "/village/", "ci.", "co.", "twp"). */
function saysType(text) {
  const t = text.toLowerCase();
  const s = new Set();
  if (/town(?!ship)/.test(t)) s.add("town");
  if (/village|(^|[^a-z])vil([^a-z]|$)/.test(t)) s.add("village");
  if (/city|(^|[^a-z])ci\./.test(t)) s.add("city");
  if (/township|twp/.test(t)) s.add("township");
  if (/borough|boro/.test(t)) s.add("borough");
  if (/county|parish|(^|[^a-z])co\./.test(t)) s.add("county");
  return s;
}

const rows = await loadRows();
const t0 = Date.now();
const summary = scan(rows);
if (out) writeFileSync(out, JSON.stringify(summary, null, 1));
const { hits: _hits, ...brief } = summary;
process.stdout.write(`${JSON.stringify({ ...brief, ms: Date.now() - t0 })}\n`);

async function loadRows() {
  if (rowsFile) return JSON.parse(readFileSync(rowsFile, "utf8"));
  const call = adminClient(args);
  const all = [];
  for (let after = ""; ; ) {
    const p = await call("GET", `/admin/export/page?after=${encodeURIComponent(after)}&limit=1000`);
    all.push(...p.rows);
    if (!p.next_after) return all;
    after = p.next_after;
  }
}

function scan(rows) {
  // Per state: the shared name index, to say WHICH other government an address names.
  const govsByState = new Map();
  for (const g of rows) {
    const list = govsByState.get(g.state) ?? govsByState.set(g.state, []).get(g.state);
    list.push(gn(g));
  }
  const indexes = new Map([...govsByState].map(([st, gs]) => [st, new NameIndex(gs)]));
  const byId = new Map(rows.map((g) => [g.government_id, g]));
  const ix = (g) => indexes.get(g.state);
  const namesSelf = (text, g) => ix(g).namesSelf(text, gn(g));
  /** Other governments of the state the text names, as export rows (longest name first). */
  const namesOther = (text, g) =>
    ix(g)
      .namesOther(text, gn(g))
      .map((o) => byId.get(o.id));
  const typeWord = (g) => coreTypeWord(gn(g));
  const namesake = (g, word) => {
    const o = ix(g).namesake(gn(g), word);
    return o ? byId.get(o.id) : undefined;
  };

  const byUrl = new Map();
  const byTenant = new Map();
  const byWebHost = new Map();
  for (const g of rows) {
    if (g.website_url) {
      const wh = host(g.website_url);
      (byWebHost.get(wh) ?? byWebHost.set(wh, []).get(wh)).push(g);
    }
    for (const c of cats) {
      const u = g[`${c}_url`];
      if (!u) continue;
      const k = normUrl(u);
      (byUrl.get(k) ?? byUrl.set(k, []).get(k)).push(g);
      const t = tenant(u);
      if (t) {
        const tk = `${t.v}|${t.t.toLowerCase()}`;
        (byTenant.get(tk) ?? byTenant.set(tk, new Set()).get(tk)).add(g.government_id);
      }
    }
  }

  const hits = [];
  let total = 0;
  for (const g of rows) {
    const isCounty = g.gov_type === "county";
    const wh = host(g.website_url ?? "");
    for (const c of cats) {
      const u = g[`${c}_url`];
      if (!u) continue;
      total++;
      const sig = [];
      const h = host(u);
      const path = pathOf(u);
      const t = tenant(u);
      if (t) {
        const slug = safeDecode(t.t).toLowerCase();
        const other = namesSelf(slug, g) ? [] : namesOther(slug, g);
        if (other.length) sig.push(`tenant_other:${slug}→${other[0].name}`);
        if (!isCounty && COUNTY_MARK.test(slug) && !namesSelf(slug.replace(/county.*$/, ""), g))
          sig.push(`tenant_county:${slug}`);
        if (isCounty && !COUNTY_MARK.test(slug) && !namesSelf(slug, g) && other.length)
          sig.push(`muni_for_county:tenant ${slug}`);
        const n = byTenant.get(`${t.v}|${t.t.toLowerCase()}`).size;
        if (n > 1) sig.push(`shared_tenant:${n}`);
      } else if (h && h !== wh && !VENDOR_HOST.test(h) && !statePortal(h)) {
        const selfNamed = namesSelf(h, g) || namesSelf(path, g);
        if (!isCounty && COUNTY_MARK.test(h) && !selfNamed) sig.push(`county_site:${h}`);
        if (isCounty && !COUNTY_MARK.test(h) && !namesSelf(h, g) && namesOther(h, g).length)
          sig.push(`muni_for_county:host ${h}`);
      } else if (h && h === wh && isCounty && !COUNTY_MARK.test(wh) && !statePortal(wh)) {
        // a county's own website shared with a same-named municipality and never saying county
        const sib = (byWebHost.get(wh) ?? []).find(
          (o) => o.gov_type !== "county" && coreName(o.name) === coreName(g.name),
        );
        if (sib) sig.push(`muni_for_county:site shared with ${sib.name}`);
      }
      // The address names another government by type: "town-of-avon" for the village.
      for (const m of path.matchAll(
        /(?:^|[^a-z])(town|city|village|borough)[-_ ]of[-_ ]([a-z][a-z-_ ]{2,40})/g,
      )) {
        const [said, place] = [m[1], m[2]];
        if (!namesSelf(place, g)) {
          if (namesOther(place, g).length) sig.push(`path_other:${said} of ${place.slice(0, 30)}`);
        } else if (said !== typeWord(g) && namesake(g, said)) {
          sig.push(`path_other:${said} of ${place.slice(0, 30)} (a ${said} of that name exists)`);
        }
      }
      if (!isCounty) {
        const m =
          /(?:^|[^a-z])([a-z]+(?:[-_ ][a-z]+)?)[-_ ]county[-_ ]?(auditor|treasurer|budget|finance|code|ordinance)/.exec(
            path,
          );
        if (m && !namesSelf(m[1], g)) sig.push(`path_other:${m[0].replace(/^[^a-z]/, "")}`);
      }
      const shared = byUrl.get(normUrl(u));
      if (shared.length > 1) {
        const text = t ? t.t : `${h} ${path}`;
        const named = shared.filter((o) => namesSelf(text, o));
        const sake = shared.find(
          (o) => o !== g && coreName(o.name) === coreName(g.name) && typeWord(o) !== typeWord(g),
        );
        if (named.length >= 1 && !named.includes(g)) sig.push(`shared_named:${named[0].name}`);
        else if (sake) {
          // The address (or our link's host) may say whose it is: "townofwoodstock.org" is the
          // town's, "ci.sauk-rapids" the city's. Then only the other side is flagged.
          const says = saysType(`${h} ${path} ${t ? t.t : ""}`);
          if (says.has(typeWord(g)) && !says.has(typeWord(sake)))
            sig.push(`shared_url:${shared.length}`);
          else sig.push(`shared_namesake:${sake.name}`);
        } else sig.push(`shared_url:${shared.length}`);
      }
      if (sig.length)
        hits.push({
          government_id: g.government_id,
          name: g.name,
          state: g.state,
          county: g.county_name,
          category: c,
          url: u,
          website: g.website_url,
          flagged: sig.some((s) => STRONG.includes(s.split(":")[0])),
          signals: sig,
        });
    }
  }
  const flagged = hits.filter((x) => x.flagged);
  const signals = {};
  for (const x of hits)
    for (const s of x.signals) signals[s.split(":")[0]] = (signals[s.split(":")[0]] ?? 0) + 1;
  return {
    locations: total,
    hits: hits.length,
    flagged: flagged.length,
    flagged_governments: new Set(flagged.map((x) => x.government_id)).size,
    by_category: Object.fromEntries(
      cats.map((c) => [c, flagged.filter((x) => x.category === c).length]),
    ),
    signals,
    hits,
  };
}
