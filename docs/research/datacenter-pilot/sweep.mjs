// DO NOT RUN. Kept as the record of how this research was done. It asks other people's sites
// without today's rules (one polite reader, no site that refused us).
throw new Error("Do not run: kept as a record. Use projects/gap-map/scripts/check-fetch.mjs");

// Data-center pilot sweep. Read-only. Real UA, robots honoured (checked by hand: Legistar
// webapi has no robots.txt; CivicClerk allows * with search=yes, ai-train=no), >= 2 s per host.
import fs from "node:fs";

const UA = "CivicLedger/1.0 opendataworks.org";
const SINCE = "2024-12-01";
const sources = JSON.parse(fs.readFileSync("sources.json", "utf8"));
const out = fs.createWriteStream("hits.jsonl", { flags: "a" });
const log = fs.createWriteStream("sweep.log", { flags: "a" });
const done = new Set(
  fs.existsSync("done.txt") ? fs.readFileSync("done.txt", "utf8").split("\n").filter(Boolean) : [],
);
const doneOut = fs.createWriteStream("done.txt", { flags: "a" });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const lastHit = new Map();
async function get(url) {
  const host = new URL(url).host;
  const wait = (lastHit.get(host) ?? 0) + 2000 - Date.now();
  if (wait > 0) await sleep(wait);
  lastHit.set(host, Date.now());
  for (let i = 0; i < 2; i++) {
    try {
      const r = await fetch(url, {
        headers: { "User-Agent": UA, Accept: "application/json" },
        signal: AbortSignal.timeout(45000),
      });
      if (!r.ok) return { status: r.status };
      return { status: r.status, json: await r.json() };
    } catch (e) {
      if (i === 1) return { status: 0, error: String(e) };
      await sleep(3000);
    }
  }
}

const s = (f, t) => `substringof('${t}',${f})`;
const any = (f, ts) => "(" + ts.map((t) => s(f, t)).join(" or ") + ")";
const DC = ["data center", "data centre", "datacenter", "data-center", "hyperscale", "hyper-scale"];
const LEG_QUERIES = {
  dc: any("MatterTitle", DC),
  nda: any("MatterTitle", ["nondisclosure", "non-disclosure", "confidentiality agreement"]),
  power: any("MatterTitle", ["large load", "substation", "transmission line easement"]),
  project:
    s("MatterTitle", "Project ") +
    " and " +
    any("MatterTitle", [
      "abatement",
      "PILOT",
      "payment in lieu",
      "development agreement",
      "economic development agreement",
      "incentive",
      "Chapter 380",
      "industrial revenue",
    ]),
  closed:
    any("MatterTitle", ["executive session", "closed session"]) +
    " and " +
    any("MatterTitle", ["economic development", "prospect", "trade secret"]),
};

async function legistar(src) {
  for (const [kind, filt] of Object.entries(LEG_QUERIES)) {
    const q = new URLSearchParams({
      $filter: `${filt} and MatterIntroDate ge datetime'${SINCE}'`,
      $select:
        "MatterId,MatterFile,MatterTitle,MatterName,MatterIntroDate,MatterAgendaDate,MatterPassedDate,MatterStatusName,MatterTypeName,MatterBodyName",
      $top: "500",
    });
    const url = `https://webapi.legistar.com/v1/${encodeURIComponent(src.tenant)}/matters?${q}`;
    const r = await get(url);
    if (!r.json) {
      log.write(JSON.stringify({ src: src.tenant, kind, status: r.status, error: r.error }) + "\n");
      if (r.status === 400 || r.status === 500 || r.status === 403) break;
      continue;
    }
    for (const m of r.json)
      out.write(JSON.stringify({ platform: "legistar", kind, src, url, m }) + "\n");
    log.write(JSON.stringify({ src: src.tenant, kind, n: r.json.length }) + "\n");
  }
}

const CC_TERMS = {
  dc: ['"data center"', '"data centre"', "datacenter", "hyperscale"],
  nda: ['"nondisclosure agreement"', '"non-disclosure agreement"', '"confidentiality agreement"'],
  power: ['"large load"'],
};
const strip = (x) => (x ?? "").replace(/<[^>]+>/g, "");
const RE = {
  dc: /data[\s-]?cent(er|re)s?|hyper-?scale/i,
  nda: /non-?disclosure|confidentiality agreement/i,
  power: /large[\s-]load/i,
};

async function civicclerk(src) {
  for (const [kind, terms] of Object.entries(CC_TERMS)) {
    for (const term of terms) {
      let skip = 0;
      for (let page = 0; page < 4; page++) {
        const url = `https://${src.tenant}.api.civicclerk.com/v1/Search?search=${encodeURIComponent(term)}&$top=50&$skip=${skip}`;
        const r = await get(url);
        if (!r.json) {
          log.write(
            JSON.stringify({ src: src.tenant, term, status: r.status, error: r.error }) + "\n",
          );
          return;
        }
        const vals = r.json.value ?? [];
        let kept = 0;
        for (const v of vals) {
          const ev = v.event ?? {};
          if (!ev.meetingDate || ev.meetingDate.slice(0, 10) < SINCE) continue;
          const snippets = [];
          for (const it of v.items ?? [])
            snippets.push({ t: "item", name: it.name, text: (it.fileContent ?? []).map(strip) });
          for (const f of v.agendaFiles ?? [])
            snippets.push({
              t: "agendafile",
              name: f.name,
              text: (f.fileContent ?? []).map(strip),
            });
          for (const a of v.attachments ?? [])
            snippets.push({
              t: "attachment",
              name: a.name,
              text: (a.fileContent ?? []).map(strip),
            });
          const matched = [];
          for (const sn of snippets) {
            if (RE[kind].test(strip(sn.name))) matched.push({ ...sn, text: [] });
            for (const tx of sn.text)
              if (RE[kind].test(tx)) matched.push({ t: sn.t, name: sn.name, text: [tx] });
          }
          if (RE[kind].test(strip(ev.name)))
            matched.push({ t: "event", name: strip(ev.name), text: [] });
          if (!matched.length) continue;
          kept++;
          out.write(
            JSON.stringify({
              platform: "civicclerk",
              kind,
              term,
              src,
              url,
              event: {
                id: ev.id,
                resourceId: ev.resourceLink?.resourceId,
                name: strip(ev.name),
                date: ev.meetingDate,
                category: ev.categoryName,
                files: (ev.publishedFiles ?? []).map((f) => ({ type: f.type, fileId: f.fileId })),
              },
              matched,
            }) + "\n",
          );
        }
        log.write(JSON.stringify({ src: src.tenant, term, page, n: vals.length, kept }) + "\n");
        if (vals.length < 50) break;
        skip += 50;
      }
    }
  }
}

const todo = sources.filter(
  (x) => x.platform !== "escribe" && !done.has(x.platform + ":" + x.tenant),
);
// Dedupe shared tenants (one tenant serving several governments): query once, keep all govs.
const byKey = new Map();
for (const x of todo) {
  const k = x.platform + ":" + x.tenant;
  if (!byKey.has(k)) byKey.set(k, { ...x, govs: [] });
  byKey.get(k).govs.push({ gid: x.gid, name: x.name, state: x.state, population: x.population });
}
const queue = [...byKey.values()];
const leg = queue.filter((x) => x.platform === "legistar");
const cc = queue.filter((x) => x.platform === "civicclerk");

async function worker(list) {
  while (list.length) {
    const src = list.shift();
    try {
      if (src.platform === "legistar") await legistar(src);
      else await civicclerk(src);
    } catch (e) {
      log.write(JSON.stringify({ src: src.tenant, fatal: String(e) }) + "\n");
    }
    doneOut.write(src.platform + ":" + src.tenant + "\n");
  }
}
// Legistar is one host: one worker. CivicClerk: one host per tenant: 6 workers (~3 req/s across the vendor).
await Promise.all([worker(leg), ...Array.from({ length: 6 }, () => worker(cc))]);
log.write("ALL DONE\n");
