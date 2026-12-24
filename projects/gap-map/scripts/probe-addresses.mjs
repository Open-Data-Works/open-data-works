#!/usr/bin/env node
// The address probe (core/src/address-probe.ts): tries the hostnames a government's website most
// likely uses. Needs core built: pnpm turbo build --filter=@gap-map/core
//
//   node projects/gap-map/scripts/probe-addresses.mjs --run --states MI,PA [--type township]
//       [--limit N] [--dry-run [--absent-file FILE]] [--only ID,ID]
//
// --only probes just those governments (of the given state) and prints each one's outcome: the
// regression check after a change. Hand-checked Michigan set (2026-10-10): 167038 Easton and
// 167340 Antioch have websites (must never be "absent"); 166871 Castleton, 167004 Cambria,
// 193499 Mount Forest, 167010 Wheatland, 167005 Fayette and 128545 Hazelton have none.
//   node projects/gap-map/scripts/probe-addresses.mjs --calibrate [--type township]
//       [--states OH,PA,MI] [--keep 0.95] [--all-patterns]
//
// --run, per state: calibrates on that state's governments with a verified website (does the
// probe find their addresses?), then probes every unsettled government of that state and type
// (no website, not probed before). Each likely host is resolved; a host that resolves is
// fetched, and a page counts only if it names the government ("Washington Township") and its
// state or county. A page found for two governments in the run is no one's. Reports go to
// POST /admin/websites/probe in batches of 100 with the calibration in them: pages become
// `guess` candidates; "nothing answered" becomes an absence only where the calibration met
// MIN_PROBE_RECALL over MIN_CALIBRATION_SAMPLE governments and every lookup was answered.
//
// --calibrate reads governments whose website is verified and reports how many of those
// websites the generator would have produced (recall), per state and per pattern, and the
// smallest set of patterns that keeps --keep of the hits (the patterns worth a DNS lookup).
// Reads only; writes nothing.
import { promises as dns } from "node:dns";
import { writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { adminClient, option } from "./lib/admin.mjs";
import { refusingSites } from "./lib/refusing-sites.mjs";
import {
  MAX_GOVERNMENT_LIST,
  MAX_PROBE_RESULTS,
  MIN_CALIBRATION_SAMPLE,
  MIN_PROBE_RECALL,
  STATE_NAMES,
  nameForms,
  normalizeText,
  probeHostnames,
  siteHost,
} from "../core/dist/index.js";
import { RobotsRefused, SiteRefusedBefore, politeFetcher } from "./lib/polite-request.mjs";

const args = process.argv.slice(2);
const call = adminClient(args);
const govType = option(args, "type", "township");
const states = option(args, "states", "")
  .split(",")
  .map((s) => s.trim().toUpperCase())
  .filter(Boolean);

async function governments(state, status, extra = {}) {
  const out = [];
  for (let offset = 0; ; offset += MAX_GOVERNMENT_LIST) {
    const qs = new URLSearchParams({
      gov_type: govType,
      status,
      limit: String(MAX_GOVERNMENT_LIST),
      offset: String(offset),
      ...(state ? { state } : {}),
      ...extra,
    });
    const { governments: page } = await call("GET", `/admin/governments?${qs}`);
    out.push(...page);
    if (page.length < MAX_GOVERNMENT_LIST) return out;
  }
}

if (args.includes("--calibrate")) {
  const keep = Number(option(args, "keep", "0.95"));
  const found = [];
  for (const st of states.length > 0 ? states : [""])
    found.push(...(await governments(st, "found")));
  const patternHits = new Map();
  const byState = new Map();
  let hits = 0;
  let generated = 0;
  const allPatterns = args.includes("--all-patterns");
  for (const g of found) {
    const list = probeHostnames(g, { allPatterns });
    generated += list.length;
    const host = siteHost(g.website_url ?? "");
    const hit = list.find((h) => h.host === host);
    const s = byState.get(g.state) ?? { n: 0, hits: 0 };
    s.n++;
    if (hit) {
      hits++;
      s.hits++;
      patternHits.set(hit.pattern, (patternHits.get(hit.pattern) ?? 0) + 1);
    }
    byState.set(g.state, s);
  }
  const pct = (a, b) => (b === 0 ? "0" : ((100 * a) / b).toFixed(1));
  const out = [
    `${govType} with a verified website: ${found.length}; the generator produces ${hits} of their ` +
      `addresses (recall ${pct(hits, found.length)}%), ${(generated / found.length).toFixed(0)} hosts each`,
    "",
    "by state:",
    ...[...byState]
      .sort((a, b) => b[1].n - a[1].n)
      .map(([st, s]) => `  ${st} ${String(s.n).padStart(5)}  recall ${pct(s.hits, s.n)}%`),
    "",
    "patterns (form|state suffix|tld), by hits:",
  ];
  const ranked = [...patternHits].sort((a, b) => b[1] - a[1]);
  let cum = 0;
  const kept = [];
  for (const [p, n] of ranked) {
    cum += n;
    if (cum - n < keep * hits) kept.push(p);
    out.push(`  ${p.padEnd(28)} ${String(n).padStart(5)}  cumulative ${pct(cum, hits)}%`);
  }
  out.push(
    "",
    `keeping ${(keep * 100).toFixed(0)}% of hits needs ${kept.length} patterns ` +
      `(recall ${pct(Math.ceil(keep * hits), found.length)}%):`,
    `  ${JSON.stringify(kept)}`,
  );
  process.stdout.write(`${out.join("\n")}\n`);
  process.exit(0);
}

if (!args.includes("--run") || states.length === 0) {
  process.stderr.write(
    "usage: probe-addresses.mjs --run --states A,B [--type T] [--limit N] [--dry-run]\n" +
      "       probe-addresses.mjs --calibrate [--type T] [--states A,B]\n",
  );
  process.exit(2);
}

// The governments probed have no website: what is known of a guessed host is what it answered as
// some government's website.
const { politeFetch } = politeFetcher({ refusedBefore: await refusingSites(args) });
const limit = Number(option(args, "limit", "0")) || Infinity;
const dryRun = args.includes("--dry-run");
const only = new Set(
  option(args, "only", "")
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean),
);

/**
 * "resolves" | "no" | "unknown" — only NXDOMAIN, no data and a dead delegation are a definite
 * no. A timeout or resolver error is retried once before it counts as unknown.
 */
async function lookup(host) {
  const first = await lookupOnce(host);
  if (first !== "unknown") return first;
  await new Promise((r) => setTimeout(r, 500));
  return lookupOnce(host);
}

async function lookupOnce(host) {
  try {
    await dns.resolve4(host);
    return "resolves";
  } catch (err) {
    if (["ENOTFOUND", "ENODATA", "ESERVFAIL"].includes(err.code)) return "no";
    try {
      await dns.resolve6(host);
      return "resolves";
    } catch (e6) {
      return ["ENOTFOUND", "ENODATA", "ESERVFAIL"].includes(e6.code) ? "no" : "unknown";
    }
  }
}

/**
 * The page at host's root: the first scheme that serves one (status < 400), else the last error
 * page, else null. Both schemes are always tried before giving up: behind the agent proxy an
 * HTTPS failure (a bad certificate) comes back as HTTP 503, not as an exception, and the site
 * may answer fine over plain HTTP (eastontownship.org, 2026-10-10).
 */
async function fetchRoot(host) {
  let errorPage = null;
  let closed = null;
  for (const scheme of ["https", "http"]) {
    try {
      const res = await politeFetch(`${scheme}://${host}/`, {
        headers: { Accept: "text/html,*/*" },
        timeoutMs: 12_000,
      });
      const body = (await res.text()).slice(0, 400_000);
      const page = { url: res.url, status: res.status, body };
      if (res.status < 400) return page;
      errorPage = page;
    } catch (err) {
      // Closed by robots.txt: there may be a site, as behind a wall.
      // Nor is a site that refused us before asked again; that is no miss either.
      if (err instanceof SiteRefusedBefore)
        return { url: `${scheme}://${host}/`, status: 403, body: "" };
      if (err instanceof RobotsRefused) closed = { url: err.url, status: 403, body: "" };
      // else try the next scheme
    }
  }
  return closed ?? errorPage;
}

/**
 * Does the page name this government? → "yes" (propose it), "no" (a miss: a real page that does
 * not name it), or "ambiguous" (no evidence either way). Only "no" can count toward "no website":
 * - a page naming another state and not ours or our county → no (cambriatwp.com is Cambria
 *   Township, PA; the probe was looking for Cambria Township, MI — even when, as there, the
 *   only readable text is the title);
 * - a page with almost no visible text (a site built in JavaScript, a splash image) → ambiguous;
 * - no typed form of the name ("Antioch Township") in the text or title → no; except that a
 *   municipality's site may use its bare name alone ("Welcome to Arcola, IL"), so for one whose
 *   bare name is distinctive that name stands in for the typed form;
 * - the name plus its county → yes;
 * - the name plus its state (spelled out, or "MI 49663" in an address) → yes, unless another
 *   government of the state shares the name (Michigan's Grant Townships) → ambiguous;
 * - the name alone (antiochtownship.org names no state or county, 2026-10-10) → ambiguous.
 */
function namesGovernment(g, html, nameShared, bareHost = false) {
  const visible = html
    .replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ");
  const text = normalizeText(visible);
  // "Manton, MI 49663" or "Ebensburg, PA": the state codes an address names.
  const codes = new Set(
    [
      ...visible.matchAll(/\b([A-Z]{2})\.?\s+\d{5}\b/g),
      ...visible.matchAll(/\b[A-Z][a-z]+,\s+([A-Z]{2})\b(?![a-z])/g),
    ]
      .map((m) => m[1])
      .filter((c) => c in STATE_NAMES),
  );
  // "Scott County", not the bare word: Scott City, MO is in a Scott County too, and the
  // KS city Census calls CITY OF SCOTT took its page for its own (2026-10-11).
  const county = normalizeText(g.county_name ?? "").trim();
  const hasCounty =
    county.length > 2 &&
    [" county ", " parish ", " borough "].some((w) => text.includes(` ${county}${w}`));
  const state = normalizeText(STATE_NAMES[g.state] ?? "");
  const hasState = (state.trim().length > 2 && text.includes(state)) || codes.has(g.state);
  const otherState =
    Object.entries(STATE_NAMES).some(
      ([st, name]) => st !== g.state && text.includes(normalizeText(name)),
    ) || [...codes].some((c) => c !== g.state);
  // Another state's government, by its own words (even a page that is only a title).
  if (otherState && !hasState && !hasCounty) return "no";
  // A near-empty page: a script-built site still names itself in its title, so on a city's
  // bare-name host (bingham.org, mcclure.com: parked) a short page without the name is a miss.
  if (text.trim().length < 200) {
    const named = nameForms(g).names.some((n) => text.includes(n));
    return bareHost && g.gov_type === "municipal" && !named ? "no" : "ambiguous";
  }
  const forms = nameForms(g);
  const typed = forms.phrases.some((p) => text.includes(p));
  const bare = g.gov_type === "municipal" && forms.names.some((n) => text.includes(n));
  if (!typed && !bare) return "no";
  // The bare name alone is weaker than the typed name (us.norton.com names Norton, KS's name):
  // it proposes only with both the county and the state.
  // Neither county nor state on a page that only shares the bare word (anchor.com, mcclure.com):
  // someone else's.
  if (!typed) {
    if (!hasCounty && !hasState) return "no";
    return !forms.generic && hasCounty && hasState && !nameShared ? "yes" : "ambiguous";
  }
  if (hasCounty) return "yes";
  if (hasState) return nameShared ? "ambiguous" : "yes";
  return "ambiguous";
}

async function pool(items, size, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(size, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i], i);
      }
    }),
  );
  return out;
}

/**
 * A bare name on a commercial TLD (castleton.com, winsor.net) is nearly always someone else's
 * domain — a business, a parked or for-sale page that answers 503/403. Its error page is no hint
 * of a hidden township site, so it counts as a miss; a typed host (castletontownship.org) or any
 * .gov stays "unknown" on an error, since a real site behind a challenge looks the same.
 *
 * Townships only: for cities the bare name is the second most common real address (calibration,
 * 2026-10-11), and northnewton.org — North Newton, KS — answers with a bot challenge (403).
 */
const bareName = (h, probes) =>
  probes.some((p) => p.host === h && /^(?:name|short)\|\|/.test(p.pattern) && !h.endsWith(".gov"));
const bareCommercial = (p, g) =>
  g.gov_type === "township" && /^(?:name|short)\|\|/.test(p.pattern) && !p.host.endsWith(".gov");

async function probeGovernment(g, ctx) {
  const probes = probeHostnames(g);
  const hosts = probes.map((h) => h.host);
  const bare = new Set(probes.filter((p) => bareCommercial(p, g)).map((p) => p.host));
  const answers = await pool(hosts, 10, (h) => lookup(h));
  let unknown = answers.filter((a) => a === "unknown").length;
  hosts.forEach((h, i) => answers[i] === "unknown" && ctx.why?.push(`${g.id} ${h} dns unknown`));
  // Another government's verified website is never this one's.
  const live = hosts.filter((h, i) => answers[i] === "resolves" && !ctx.taken.has(h));
  const proposed = [];
  for (const h of live) {
    const page = await fetchRoot(h);
    // Resolves but serves no page (no answer, or only an error status from either scheme): there
    // may well be a site there that we cannot see. Never a miss — only a page that loads and does
    // not name the government is.
    if (!page || page.status >= 400) {
      // A city's bare-name host that is gone (404/410) or serves nothing over either scheme is
      // no hidden site; a challenge (403/503) may be one (northnewton.org).
      const gone = page === null || page.status === 404 || page.status === 410;
      if (!bare.has(h) && !(g.gov_type === "municipal" && bareName(h, probes) && gone)) {
        unknown++;
        ctx.why?.push(`${g.id} ${h} ${page ? page.status : "no answer"}`);
      }
      continue;
    }
    const u = new URL(page.url);
    if (ctx.taken.has(u.hostname.replace(/^www\./, ""))) continue;
    const named = namesGovernment(
      g,
      page.body,
      ctx.sharedNames.has(nameKey(g)),
      bareName(h, probes),
    );
    if (named === "yes") proposed.push(`${u.protocol}//${u.host}/`);
    // No evidence either way (a same-named government's site, a page we cannot read) — except
    // on a bare commercial host, where anything short of naming this government is someone
    // else's domain.
    else if (named === "ambiguous" && !bare.has(h)) {
      unknown++;
      ctx.why?.push(`${g.id} ${h} ambiguous`);
    }
  }
  return { government_id: g.id, tried: hosts.length, unknown, proposed: [...new Set(proposed)] };
}

const nameKey = (g) => nameForms(g).compacts.join("|");
const totals = { governments: 0, proposed: 0, absent: 0, undecided: 0 };
/** Dry run: governments that would be recorded absent, for a hand spot-check before writing. */
const wouldBeAbsent = [];
for (const state of states) {
  // Calibration for this state: does the probe find the websites we already know?
  const found = await governments(state, "found");
  let hits = 0;
  for (const g of found) {
    const host = siteHost(g.website_url ?? "");
    if (probeHostnames(g).some((h) => h.host === host)) hits++;
  }
  const recall = found.length === 0 ? 0 : hits / found.length;
  const absenceEvidence = found.length >= MIN_CALIBRATION_SAMPLE && recall >= MIN_PROBE_RECALL;
  const work =
    only.size > 0
      ? (await governments(state, "unresolved,none_found,confirmed_none")).filter((g) =>
          only.has(g.id),
        )
      : (await governments(state, "unresolved,none_found", { unprobed: "1" })).slice(0, limit);
  process.stdout.write(
    `${state} ${govType}: calibration ${hits}/${found.length} (recall ${(100 * recall).toFixed(1)}%), ` +
      `absence evidence ${absenceEvidence ? "yes" : "no"}; probing ${work.length}\n`,
  );
  // Every government of this state and type we know of (website found, or still open).
  const everyone = [
    ...found,
    ...(await governments(state, "unresolved,none_found,confirmed_none")),
  ];
  const nameCount = new Map();
  for (const g of everyone) nameCount.set(nameKey(g), (nameCount.get(nameKey(g)) ?? 0) + 1);
  // Every verified website in the state, of any type: a township's site is never its
  // namesake village's.
  const foundAnyType = await governments(state, "found", { gov_type: "" });
  const ctx = {
    sharedNames: new Set([...nameCount].filter(([, n]) => n > 1).map(([k]) => k)),
    taken: new Set(foundAnyType.map((g) => siteHost(g.website_url ?? "")).filter(Boolean)),
    // With --only, why each undecided government stayed undecided.
    why: only.size > 0 ? [] : undefined,
  };
  const results = await pool(work, 8, (g) => probeGovernment(g, ctx));
  // A page found for two governments of this run is no one's own site.
  const owners = new Map();
  for (const r of results)
    for (const u of r.proposed) owners.set(siteHost(u), (owners.get(siteHost(u)) ?? 0) + 1);
  for (const r of results) {
    const shared = r.proposed.filter((u) => owners.get(siteHost(u)) > 1);
    if (shared.length > 0) {
      r.proposed = r.proposed.filter((u) => owners.get(siteHost(u)) === 1);
      if (r.proposed.length === 0) r.unknown++;
    }
  }
  for (const w of ctx.why ?? []) process.stdout.write(`  why: ${w}\n`);
  const calibration = { state, gov_type: govType, sample: found.length, hits, recall };
  for (let i = 0; i < results.length; i += MAX_PROBE_RESULTS) {
    const batch = results.slice(i, i + MAX_PROBE_RESULTS);
    if (dryRun) {
      for (const r of only.size > 0 ? batch : batch.filter((x) => x.proposed.length).slice(0, 10)) {
        const outcome = r.proposed.length
          ? `propose ${r.proposed.join(" ")}`
          : absenceEvidence && r.unknown === 0
            ? "absent"
            : `undecided (${r.unknown} unknown)`;
        process.stdout.write(`  ${r.government_id}: ${outcome}\n`);
      }
      for (const r of batch) {
        totals.governments++;
        if (r.proposed.length) totals.proposed++;
        else if (absenceEvidence && r.unknown === 0) {
          totals.absent++;
          wouldBeAbsent.push(r.government_id);
        } else totals.undecided++;
      }
      continue;
    }
    const res = await call("POST", "/admin/websites/probe", {
      ran_by: `probe-addresses.mjs ${state} ${govType} on ${hostname()}`,
      absence_evidence: absenceEvidence,
      calibration,
      results: batch,
    });
    totals.governments += batch.length;
    totals.proposed += res.counts.proposed;
    totals.absent += res.counts.absent;
    totals.undecided += res.counts.undecided;
  }
  process.stdout.write(`  so far ${JSON.stringify(totals)}\n`);
}
process.stdout.write(
  `done ${JSON.stringify(totals)}${dryRun ? " (dry run: nothing written)" : ""}\n`,
);
if (dryRun && wouldBeAbsent.length > 0) {
  const sample = [...wouldBeAbsent].sort(() => Math.random() - 0.5).slice(0, 10);
  process.stdout.write(`spot-check before a real run (would be absent): ${sample.join(",")}\n`);
  // --absent-file: every would-be miss, to pick the ones that would be confirmed (with SQL).
  const file = option(args, "absent-file", "");
  if (file) writeFileSync(file, JSON.stringify(wouldBeAbsent));
}
