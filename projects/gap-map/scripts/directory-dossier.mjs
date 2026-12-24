#!/usr/bin/env node
// The directory pre-pass (core/src/directory-dossier.ts; principal's ruling 2026-12-09): before a
// model researches a government's website, gather what a script can — every earlier candidate
// re-fetched, the Wikipedia article and its infobox website, the likeliest addresses, the county's
// verified site, its clerk/election hosts and any page on them naming the government — into a
// dossier the researcher reads instead of fetching. Needs core built:
// pnpm turbo build --filter=@gap-map/core
//
//   node projects/gap-map/scripts/directory-dossier.mjs --out DIR [--limit 45] [--offset 0]
//       [--skips FILE,FILE]   earlier results files whose `skipped` notes to show (skips are
//                             not stored in D1: the Desk round results name the files)
//       [--probe-limit 6]     likely addresses tried per government (address-probe.ts order)
//       [--wikipedia-origin URL]  where Wikipedia articles are read (tests point it at a stub)
//       [--standard]          the standard search (core/src/standard-search.ts; Desk
//                             rulings/directory-not-found v2): steps 1, 2, 3 and 5 scripted —
//                             every calibrated likely address resolved and the ones that resolve
//                             fetched (at most --probe-fetch-limit, default 12), and the
//                             small-government site builders' addresses (--platform-labels name
//                             forms each, default 2) — then settled without a
//                             model where the rules allow (a site the homepage rules accept, a
//                             wall); the rest get a step-4 brief (the four fixed web searches)
//       [--concurrency N]     governments worked at once (default 8 with --standard, else 1); the fetcher still makes one
//                             request at a time per host, 2 s apart
//       [--stops DIR]        the shared list of hosts that refused us (lib/stop-list.mjs)
//       [--resolve-file FILE] [--stub-origin URL]  tests only: a JSON {host: true|false} in
//                             place of DNS, and a stub serving the probe and platform addresses
//   node projects/gap-map/scripts/directory-dossier.mjs --out DIR --ids 123,456 | --ids FILE
//       [--before ISO]        a replay: those governments whatever their queue state (one id per
//                             line in FILE), hiding candidates and absences recorded since
//                             --before (the round's start), so the replay never sees its answers
//
// --standard also writes DIR/standard.json (per government: the settlement, each step's result,
// the queries, run time), DIR/step4.md (the step-4 rules, then the briefs of the governments left
// for step 4), DIR/step4-waves.json (those governments split into researchers and waves that stay
// inside WebSearch's per-turn limit: start a wave only when the one before it has finished) and
// DIR/settled.json (the script's website leads, source standard_search, and wall skips: a results
// file `research.mjs propose` records; this script proposes nothing).
//
// Writes DIR/dossiers.json (every fetch, its outcome and reading), DIR/dossiers.md (the lines a
// researcher reads), DIR/auto-skips.json (a results file holding only `skipped`: walls under the
// standing ruling), DIR/fetch.json and DIR/pages/<n>.<ext> (each answer as fetched).
//
// Reads only: it never proposes, rejects or writes anything (the api ignores `skipped`). Every URL
// is fetched at most once per run, with check-fetch's etiquette (lib/polite-fetch.mjs): robots.txt
// first on every hop, our real User-Agent, at least 2 s per host, walls recorded, never worked
// around. No web search: that, and the judgement, stay with the model (website-research skill).
import { promises as dns } from "node:dns";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { adminClient, option } from "./lib/admin.mjs";
import { refusingSites } from "./lib/refusing-sites.mjs";
import { defaultConcurrency } from "./lib/dossier-pace.mjs";
import { createPoliteFetcher, extensionOf } from "./lib/polite-fetch.mjs";
import { serviceOf, stopList } from "./lib/stop-list.mjs";
import {
  DOSSIER_VERSION,
  MAX_GOVERNMENT_LIST,
  MAX_REPLAY_IDS,
  autoHandle,
  countyHostsToRead,
  dossierLeads,
  dossierText,
  infoboxWebsite,
  linksNaming,
  readPage,
  sitemapPagesNaming,
  PLATFORM_LABELS,
  RETRY_SPELLING_OUTCOMES,
  STANDARD_SEARCH_SOURCE,
  STANDARD_SEARCH_VERSION,
  STEP_FOUR_RULES,
  GOVERNMENTS_PER_RESEARCHER,
  RESEARCHERS_PER_WAVE,
  WEB_SEARCH_TURN_LIMIT,
  otherHostSpelling,
  platformLeads,
  scriptedSteps,
  settleAll,
  standardProbeHosts,
  standardQueries,
  stepFourBrief,
  stepFourWaves,
  STANDARD_SEARCH_V3_VERSION,
  STEP_FOUR_MODEL,
  routeStepFour,
  uniqueNameIds,
  v3Leads,
} from "../core/dist/index.js";

const args = process.argv.slice(2);
const outDir = option(args, "out", undefined);
if (!outDir) {
  process.stderr.write(
    "usage: directory-dossier.mjs --out DIR [--limit N] [--offset N] [--ids LIST|FILE] " +
      "[--skips FILE,FILE] [--probe-limit N]\n",
  );
  process.exit(2);
}
const standard = args.includes("--standard");
// --v3 (with --standard): standard-search-v3 (core/src/standard-search-v3.ts): new step 3 addresses,
// the county test dropped for a name unique in its state, and step 4 routed to Haiku (step4-routes.json).
const v3 = standard && args.includes("--v3");
const probeLimit = Number(option(args, "probe-limit", "6"));
const probeFetchLimit = Number(option(args, "probe-fetch-limit", "12"));
const concurrency = Number(option(args, "concurrency", String(defaultConcurrency(standard))));
const platformLabels = Number(option(args, "platform-labels", String(PLATFORM_LABELS)));
const limit = Number(option(args, "limit", "45"));
const offset = Number(option(args, "offset", "0"));
if (
  ![probeLimit, probeFetchLimit, platformLabels, concurrency, limit, offset].every(
    (n) => Number.isInteger(n) && n >= 0,
  )
) {
  process.stderr.write(
    "--probe-limit, --probe-fetch-limit, --platform-labels, --concurrency, --limit and --offset must be " +
      "non-negative integers\n",
  );
  process.exit(2);
}
/** At most this many county pages naming one government are fetched. */
const MAX_COUNTY_PAGES = 5;
const now = new Date();
const wikipediaOrigin = option(args, "wikipedia-origin", "https://en.wikipedia.org").replace(
  /\/+$/,
  "",
);
const call = adminClient(args);
// A host that refuses once is not asked again, by this run or another command within a day.
const stopsDir = option(args, "stops", undefined);
const refusals = stopList(stopsDir);
const { politeFetch } = createPoliteFetcher({
  maxBytes: 5_000_000,
  stopOnRefusal: true,
  serviceOf,
  stopList: refusals,
  refusedBefore: (host) => refusedBefore(host),
});
/** Known once the governments are (below), before the first page is asked for. */
let refusedBefore = () => true;
mkdirSync(join(outDir, "pages"), { recursive: true });

// --- the governments ------------------------------------------------------------------------
async function subjects() {
  const idsArg = option(args, "ids", undefined);
  const beforeArg = option(args, "before", undefined);
  if (idsArg !== undefined && beforeArg === undefined) {
    process.stderr.write(
      "--ids needs --before <round start ISO time> (or --before now): without it a replay " +
        "shows the round's own answers\n",
    );
    process.exit(2);
  }
  if (idsArg === undefined && beforeArg !== undefined) {
    process.stderr.write("--before applies only to --ids\n");
    process.exit(2);
  }
  if (idsArg === undefined) {
    const qs = new URLSearchParams({ limit: String(limit), offset: String(offset) });
    return (await call("GET", `/admin/websites/research-queue?${qs}`)).items;
  }
  const ids = (existsSync(idsArg) ? readFileSync(idsArg, "utf8") : idsArg)
    .split(/[\s,]+/)
    .filter(Boolean);
  const out = [];
  const before = beforeArg === "now" ? undefined : beforeArg;
  for (let i = 0; i < ids.length; i += MAX_REPLAY_IDS) {
    const qs = new URLSearchParams({ ids: ids.slice(i, i + MAX_REPLAY_IDS).join(",") });
    if (before) qs.set("before", before);
    out.push(...(await call("GET", `/admin/websites/research-queue?${qs}`)).items);
  }
  return out;
}

/** government id → earlier skip notes, from results files (`skipped: [{government_id, note}]`). */
function priorSkips() {
  const byId = new Map();
  for (const file of option(args, "skips", "").split(",").filter(Boolean)) {
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    for (const s of Array.isArray(parsed) ? parsed : (parsed.skipped ?? [])) {
      if (!s?.government_id) continue;
      const id = String(s.government_id);
      if (!byId.has(id)) byId.set(id, []);
      byId.get(id).push(`${file}: ${s.note ?? "(no note)"}`);
    }
  }
  return byId;
}

/** "ST|COUNTY NAME" → the county's verified website, per state asked. */
const countySites = new Map();
async function loadCounties(state) {
  for (let off = 0; ; off += MAX_GOVERNMENT_LIST) {
    const qs = new URLSearchParams({
      state,
      gov_type: "county",
      status: "found",
      limit: String(MAX_GOVERNMENT_LIST),
      offset: String(off),
    });
    const { governments } = await call("GET", `/admin/governments?${qs}`);
    for (const c of governments)
      if (c.website_url) countySites.set(`${state}|${c.county_name ?? ""}`, c.website_url);
    if (governments.length < MAX_GOVERNMENT_LIST) return;
  }
}

// --- fetching, each URL once ------------------------------------------------------------------
// Keyed by address (a trailing slash ignored; scheme, port and "www." kept, as in core's
// dossierLeads) and by where a redirect landed, so one page is requested once.
const addressKey = (url) => {
  try {
    const u = new URL(url);
    return `${u.protocol}//${u.host.toLowerCase()}${u.pathname.replace(/\/+$/, "")}${u.search}`;
  } catch {
    return url;
  }
};
const fetched = new Map(); // address key → {outcome, finalUrl?, file?, contentType?, text?}
const fetchLog = [];
function cached(url) {
  return fetched.get(addressKey(url));
}
// A URL another government's dossier is fetching right now is awaited, not fetched again.
const inFlight = new Map(); // address key → Promise<entry>
async function once(url) {
  if (fetched.has(addressKey(url))) return fetched.get(addressKey(url));
  if (inFlight.has(addressKey(url))) return inFlight.get(addressKey(url));
  const p = fetchOnce(url);
  inFlight.set(addressKey(url), p);
  try {
    return await p;
  } finally {
    inFlight.delete(addressKey(url));
  }
}
async function fetchOnce(url) {
  const r = await politeFetch(url);
  const entry = { outcome: r.outcome };
  if (r.stoppedBy) entry.stoppedBy = r.stoppedBy;
  if (r.finalUrl) entry.finalUrl = r.finalUrl;
  if (r.body) {
    const n = fetchLog.length;
    entry.contentType = r.contentType;
    entry.file = `pages/${n}.${extensionOf(r.contentType, r.finalUrl)}`;
    writeFileSync(join(outDir, entry.file), r.body);
    if (/html|text\/plain|xml/i.test(r.contentType) || r.contentType === "")
      entry.text = r.body.toString("utf8");
  }
  fetched.set(addressKey(url), entry);
  if (entry.outcome === "fetched" && entry.finalUrl && !fetched.has(addressKey(entry.finalUrl)))
    fetched.set(addressKey(entry.finalUrl), entry);
  fetchLog.push({ url, outcome: entry.outcome, finalUrl: entry.finalUrl, file: entry.file });
  process.stderr.write(`  ${entry.outcome}\t${url}\n`);
  return entry;
}

// v3 also reads the step 5 platform pages and the new step 3 addresses (role "platform"): until v3
// they were fetched but never read, so settle never saw them.
const READ_ROLES = new Set(["candidate", "wikipedia_site", "probe", "county_page"]);
if (v3) READ_ROLES.add("platform");
async function fetchLead(subject, lead) {
  const e = await once(lead.url);
  const f = { ...lead, outcome: e.outcome };
  if (e.stoppedBy) f.stoppedBy = e.stoppedBy;
  if (e.finalUrl) f.finalUrl = e.finalUrl;
  if (e.file) f.file = e.file;
  if (e.text && READ_ROLES.has(lead.role) && /html|text/i.test(e.contentType ?? "html"))
    f.read = readPage(
      subject,
      {
        url: lead.url,
        finalUrl: e.finalUrl,
        status: 200,
        body: e.text,
        contentType: e.contentType ?? "",
      },
      now,
    );
  return { f, e };
}

// --- the standard search's address probe: resolve first, fetch what resolves -----------------
const DNS_TIMEOUT_MS = 5_000;
const resolved = new Map(); // host → true | false | "error"
const resolveFile = option(args, "resolve-file", undefined);
if (resolveFile)
  for (const [h, v] of Object.entries(JSON.parse(readFileSync(resolveFile, "utf8"))))
    resolved.set(h, v === true);
const stubOrigin = option(args, "stub-origin", undefined)?.replace(/\/+$/, "");
const stubbed = (lead) =>
  stubOrigin
    ? { ...lead, url: `${stubOrigin}/${lead.role}/${encodeURIComponent(lead.url)}` }
    : lead;
async function resolves(host) {
  if (resolved.has(host)) return resolved.get(host);
  if (resolveFile) return false;
  let answer;
  try {
    let timer;
    try {
      await Promise.race([
        dns.lookup(host),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error("timeout")), DNS_TIMEOUT_MS);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
    answer = true;
  } catch (err) {
    answer = err?.code === "ENOTFOUND" || err?.code === "ENODATA" ? false : "error";
  }
  resolved.set(host, answer);
  return answer;
}

// --- one government -----------------------------------------------------------------------------
async function dossierFor(subject, skips) {
  const fetches = [];
  const notChecked = [
    "web search (scripts cannot search)",
    "pages behind JavaScript menus, search boxes or forms",
  ];
  const seen = new Set();
  const run = async (lead) => {
    if (seen.has(addressKey(lead.url))) return undefined;
    seen.add(addressKey(lead.url));
    const r = await fetchLead(subject, lead);
    fetches.push(r.f);
    return r;
  };
  const leads = dossierLeads(subject, { probeLimit: standard ? 0 : probeLimit }).map((l) =>
    l.role === "wikipedia_article"
      ? { ...l, url: l.url.replace("https://en.wikipedia.org", wikipediaOrigin) }
      : l,
  );
  for (const lead of leads) {
    const r = await run(lead);
    if (lead.role !== "wikipedia_article" || !r) continue;
    if (r.e.outcome !== "fetched" || !r.e.text) {
      notChecked.push(
        `Wikipedia: no article at ${lead.url} (${r.e.outcome}); another title may exist`,
      );
      continue;
    }
    const site = infoboxWebsite(r.e.text);
    if (site) await run({ url: site, role: "wikipedia_site", why: "Wikipedia infobox website" });
    else r.f.why = "Wikipedia article (its infobox lists no website)";
  }
  if (!standard) notChecked.push(`address probe: only the first ${probeLimit} likely hosts`);
  else {
    // Step 1: an earlier candidate that did not answer, on its other host spelling.
    for (const f of [...fetches]) {
      if (f.role !== "candidate" || !RETRY_SPELLING_OUTCOMES.includes(f.outcome)) continue;
      const alt = otherHostSpelling(f.url);
      if (alt)
        await run({
          url: alt,
          role: "candidate",
          why: `${f.why}, on its other host spelling`,
          priorVerdict: f.priorVerdict,
          source: f.source,
        });
    }
    // Step 3: every calibrated likely address; only hosts that resolve are fetched.
    const hosts = standardProbeHosts(subject);
    const live = [];
    let unresolved = 0;
    for (const p of hosts) {
      const r = await resolves(p.host);
      if (r === true) live.push(p);
      else if (r === "error") unresolved++;
    }
    for (const p of live.slice(0, probeFetchLimit))
      await run(
        stubbed({ url: `https://${p.host}/`, role: "probe", why: `likely address (${p.pattern})` }),
      );
    if (live.length > probeFetchLimit)
      notChecked.push(
        `address probe: ${live.length} of ${hosts.length} likely hosts resolve; only the first ${probeFetchLimit} fetched`,
      );
    // No host resolved: record the DNS result as the gap, so step 3 shows it ran (checked 0 with
    // no gap reads as a step that never ran, and the api refuses it).
    if (live.length === 0 && unresolved === 0)
      notChecked.push(`address probe: 0 of ${hosts.length} likely hosts resolve (DNS)`);
    if (unresolved > 0)
      notChecked.push(
        `address probe: ${unresolved} likely hosts could not be looked up (DNS error)`,
      );
    if (!v3)
      notChecked.push(
        "state pages: not scripted (Indiana townships' in.gov pages are earlier candidates); step 4 searches cover them",
      );
    // Step 5: the small-government site builders.
    for (const lead of platformLeads(subject, platformLabels)) await run(stubbed(lead));
    // v3: state .gov subdomains, state platform paths, vendor subdomains (resolved first).
    if (v3)
      for (const lead of v3Leads(subject)) {
        const host = new URL(lead.url).hostname;
        if ((await resolves(host)) === true) await run(stubbed(lead));
      }
  }

  if (subject.gov_type !== "county") {
    const countyUrl = countySites.get(`${subject.state}|${subject.county_name ?? ""}`);
    if (!countyUrl) {
      notChecked.push(`county site: ${subject.county_name ?? "?"} County has no verified website`);
    } else {
      const pages = new Set();
      const home = await run({
        url: countyUrl,
        role: "county_site",
        why: "the county's verified website",
      });
      const homeText = home?.e.text ?? cached(countyUrl)?.text;
      if (!homeText) {
        notChecked.push(`county site ${countyUrl} answered ${cached(countyUrl)?.outcome}`);
      } else {
        const base = cached(countyUrl).finalUrl ?? countyUrl;
        for (const l of linksNaming(subject, homeText, base)) pages.add(l.url);
        const sitemapUrl = `${new URL(base).origin}/sitemap.xml`;
        await run({ url: sitemapUrl, role: "county_site", why: "the county site's sitemap" });
        const sm = cached(sitemapUrl);
        if (sm?.text && /<urlset\b/i.test(sm.text))
          for (const p of sitemapPagesNaming(subject, sm.text)) pages.add(p);
        else if (sm?.text && /<sitemapindex\b/i.test(sm.text))
          notChecked.push(`county sitemap ${sitemapUrl} is an index; its parts were not read`);
        else notChecked.push(`county sitemap ${sitemapUrl}: ${sm?.outcome ?? "not read"}`);
        const hosts = countyHostsToRead(homeText, base, subject.state, subject.county_name);
        if (hosts.length === 0)
          notChecked.push("county clerk/election hosts: none linked from its homepage");
        for (const h of hosts) {
          await run({ url: h.url, role: "county_host", why: `county host linked as "${h.text}"` });
          const t = cached(h.url);
          if (t?.text)
            for (const l of linksNaming(subject, t.text, t.finalUrl ?? h.url)) pages.add(l.url);
          else notChecked.push(`county host ${h.url} answered ${t?.outcome}`);
        }
      }
      for (const p of [...pages].slice(0, MAX_COUNTY_PAGES))
        await run({
          url: p,
          role: "county_page",
          why: "a county page whose link or address names it",
        });
      if (pages.size === 0) notChecked.push("no county page names it (menus only one level deep)");
    }
  }
  const d = { subject, fetches, notChecked, priorSkips: skips.get(subject.id) ?? [] };
  d.auto = autoHandle(d);
  return d;
}

// --- run ----------------------------------------------------------------------------------------
const govs = await subjects();
const skips = priorSkips();
for (const st of new Set(govs.filter((g) => g.gov_type !== "county").map((g) => g.state)))
  await loadCounties(st);
refusedBefore = await refusingSites(args, {
  governmentIds: govs.map((g) => g.government_id ?? g.id),
});
// Governments run --concurrency at a time; the fetcher keeps one request per host at a time.
const runStarted = Date.now();
const dossiers = new Array(govs.length);
let next = 0;
async function worker() {
  while (next < govs.length) {
    const i = next++;
    const g = govs[i];
    process.stderr.write(`[${i + 1}/${govs.length}] ${g.id} ${g.name}, ${g.state}\n`);
    const started = Date.now();
    const d = await dossierFor(g, skips);
    d.ms = Date.now() - started;
    dossiers[i] = d;
  }
}
await Promise.all(Array.from({ length: Math.max(1, concurrency) }, worker));
const wallMs = Date.now() - runStarted;
const skipped = dossiers
  .filter((d) => d.auto.action === "skip")
  .map((d) => ({ government_id: d.subject.id, note: d.auto.note }));
writeFileSync(
  join(outDir, "dossiers.json"),
  JSON.stringify({ version: DOSSIER_VERSION, createdAt: now.toISOString(), dossiers }, null, 1),
);
writeFileSync(
  join(outDir, "dossiers.md"),
  `# Directory dossiers (${DOSSIER_VERSION}, ${now.toISOString()})\n\n` +
    "Each line is one fetch the pre-pass made. NOT CHECKED lists what it did not look at: a gap, " +
    "never evidence of no website. Search before any none.\n\n" +
    dossiers.map(dossierText).join("\n\n") +
    "\n",
);
writeFileSync(
  join(outDir, "auto-skips.json"),
  JSON.stringify({ items: [], none: [], skipped }, null, 1),
);
writeFileSync(join(outDir, "fetch.json"), JSON.stringify(fetchLog, null, 1));
const settled = { website: 0, skip: 0, model: 0 };
if (standard) {
  let uniqueNames;
  if (v3) {
    // Every government of the searched states, every type: a name is unique only if no other
    // government of the state (a township, a city) carries it.
    const all = [];
    for (const state of new Set(dossiers.map((d) => d.subject.state)))
      for (let off = 0; ; off += MAX_GOVERNMENT_LIST) {
        const qs = new URLSearchParams({
          state,
          limit: String(MAX_GOVERNMENT_LIST),
          offset: String(off),
        });
        const { governments } = await call("GET", `/admin/governments?${qs}`);
        all.push(...governments);
        if (governments.length < MAX_GOVERNMENT_LIST) break;
      }
    uniqueNames = uniqueNameIds(all);
  }
  const settlements = settleAll(dossiers, { uniqueNames });
  if (v3)
    writeFileSync(
      join(outDir, "step4-routes.json"),
      JSON.stringify(
        {
          version: STANDARD_SEARCH_V3_VERSION,
          model: STEP_FOUR_MODEL,
          routes: dossiers.map((d, i) => ({
            government_id: d.subject.id,
            unique_name: uniqueNames.has(d.subject.id),
            ...routeStepFour(d, settlements[i]),
          })),
        },
        null,
        1,
      ),
    );
  const rows = dossiers.map((d, i) => ({
    government_id: d.subject.id,
    name: d.subject.name,
    state: d.subject.state,
    settlement: settlements[i],
    steps: scriptedSteps(d),
    queries: standardQueries(d.subject),
    ms: d.ms,
    fetches: d.fetches.length,
  }));
  for (const r of rows) settled[r.settlement.action]++;
  writeFileSync(
    join(outDir, "standard.json"),
    JSON.stringify(
      { version: STANDARD_SEARCH_VERSION, createdAt: now.toISOString(), governments: rows },
      null,
      1,
    ),
  );
  const toModel = dossiers.filter((_, i) => settlements[i].action === "model");
  writeFileSync(
    join(outDir, "step4.md"),
    `# Standard search, step 4 (${STANDARD_SEARCH_VERSION}, ${now.toISOString()})\n\n` +
      "Steps 1, 2, 3 and 5 ran; each government below still needs step 4: run its four queries " +
      "once each, read the top 10 results of each, and judge (website-research skill).\n\n" +
      STEP_FOUR_RULES.map((r, i) => `${i + 1}. ${r}`).join("\n") +
      "\n\n" +
      toModel.map((d) => stepFourBrief(d, dossierText(d))).join("\n\n") +
      "\n",
  );
  writeFileSync(
    join(outDir, "step4-waves.json"),
    JSON.stringify(
      {
        version: STANDARD_SEARCH_VERSION,
        search_limit_per_turn: WEB_SEARCH_TURN_LIMIT,
        researchers_per_wave: RESEARCHERS_PER_WAVE,
        governments_per_researcher: GOVERNMENTS_PER_RESEARCHER,
        waves: stepFourWaves(toModel.map((d) => d.subject.id)),
      },
      null,
      1,
    ),
  );
  // The script's leads as a results file under source standard_search (chief, 2026-12-09):
  // `research.mjs propose` records them so, and the verifier judges each page on its own.
  writeFileSync(
    join(outDir, "settled.json"),
    JSON.stringify(
      {
        source: STANDARD_SEARCH_SOURCE,
        version: STANDARD_SEARCH_VERSION,
        items: rows
          .filter((r) => r.settlement.action === "website")
          .map((r) => ({
            government_id: r.government_id,
            url: r.settlement.url,
            evidence: [{ url: r.settlement.url, note: r.settlement.evidence }],
            note: `${STANDARD_SEARCH_VERSION}: settled by script (${r.settlement.via})`,
          })),
        skipped: rows
          .filter((r) => r.settlement.action === "skip")
          .map((r) => ({ government_id: r.government_id, note: r.settlement.note })),
      },
      null,
      1,
    ),
  );
}
const outcomes = {};
for (const f of fetchLog) outcomes[f.outcome] = (outcomes[f.outcome] ?? 0) + 1;
process.stdout.write(
  `${JSON.stringify({ governments: dossiers.length, auto_skip: skipped.length, to_model: dossiers.length - skipped.length, fetches: fetchLog.length, wall_ms: wallMs, outcomes, ...(standard ? { settled } : {}) })}\n`,
);
process.stderr.write(refusals.summary());
