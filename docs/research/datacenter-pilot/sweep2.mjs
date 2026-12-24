// DO NOT RUN. Kept as the record of how this research was done. It asks other people's sites
// without today's rules (one polite reader, no site that refused us).
throw new Error("Do not run: kept as a record. Use projects/gap-map/scripts/check-fetch.mjs");

// Company-name sweep (follow-up to sweep.mjs). Read-only. Real UA; robots.txt read per host and
// obeyed with the repo's parser (projects/gap-map/scripts/lib/polite.mjs); >= 2 s per host or
// its Crawl-delay; walls (401/403/429) recorded, never worked around.
// Usage: node sweep2.mjs POLITE_MJS sources.json names.json OUTDIR
import fs from "node:fs";
const [politePath, srcPath, namesPath, outDir] = process.argv.slice(2);
const { parseRobots, allowed, USER_AGENT, MAX_CRAWL_DELAY_MS } = await import(politePath);
const SINCE = "2024-12-01";
const sources = JSON.parse(fs.readFileSync(srcPath, "utf8"));
const names = JSON.parse(fs.readFileSync(namesPath, "utf8")); // [{name, group, re?}]
fs.mkdirSync(outDir, { recursive: true });
const out = fs.createWriteStream(`${outDir}/hits.jsonl`, { flags: "a" });
const log = fs.createWriteStream(`${outDir}/sweep.log`, { flags: "a" });
const doneFile = `${outDir}/done.txt`;
const done = new Set(
  fs.existsSync(doneFile) ? fs.readFileSync(doneFile, "utf8").split("\n").filter(Boolean) : [],
);
const doneOut = fs.createWriteStream(doneFile, { flags: "a" });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
for (const n of names)
  n.rx = new RegExp(n.re ?? `\\b${esc(n.name).replace(/\\ /g, "[\\s-]+")}\\b`, "i");

const robots = new Map();
const lastHit = new Map();
async function robotsFor(origin) {
  if (robots.has(origin)) return robots.get(origin);
  let r;
  try {
    const res = await fetch(origin + "/robots.txt", {
      headers: { "User-Agent": USER_AGENT },
      signal: AbortSignal.timeout(20000),
    });
    const body = await res.text();
    if (res.status >= 400 && res.status < 500 && ![401, 403, 429].includes(res.status))
      r = parseRobots("");
    else if (res.ok && !/<html|<!doctype/i.test(body.slice(0, 500))) r = parseRobots(body);
    else if (res.ok) r = parseRobots("");
    else r = { blocked: `robots_${res.status}` };
  } catch (e) {
    r = { blocked: "robots_unreachable" };
  }
  if (!r.blocked && r.delayMs > MAX_CRAWL_DELAY_MS) r = { blocked: "robots_crawl_delay" };
  robots.set(origin, r);
  log.write(JSON.stringify({ origin, robots: r.blocked ?? "ok" }) + "\n");
  return r;
}
async function get(url) {
  const u = new URL(url);
  const rb = await robotsFor(u.origin);
  if (rb.blocked) return { status: 0, error: rb.blocked };
  if (!allowed(rb, url)) return { status: 0, error: "robots_disallow" };
  const wait = (lastHit.get(u.host) ?? 0) + rb.delayMs - Date.now();
  if (wait > 0) await sleep(wait);
  lastHit.set(u.host, Date.now());
  for (let i = 0; i < 2; i++) {
    try {
      const r = await fetch(url, {
        redirect: "manual",
        headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
        signal: AbortSignal.timeout(45000),
      });
      if (!r.ok)
        return { status: r.status, error: [401, 403, 429].includes(r.status) ? "wall" : "http" };
      return { status: r.status, json: await r.json() };
    } catch (e) {
      if (i === 1) return { status: 0, error: String(e) };
      await sleep(3000);
    }
  }
}
const chunk = (a, n) =>
  Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n));
const groups = Object.values(names.reduce((m, n) => ((m[n.group] ??= []).push(n), m), {}));
const legBatches = groups.flatMap((g) => chunk(g, 12));
const ccBatches = groups.flatMap((g) => chunk(g, 10));
const matchNames = (t) => names.filter((n) => n.rx.test(t)).map((n) => n.name);

async function legistar(src) {
  for (const b of legBatches) {
    const filt =
      "(" +
      b.map((n) => `substringof('${n.name.replace(/'/g, "''")}',MatterTitle)`).join(" or ") +
      ")";
    const q = new URLSearchParams({
      $filter: `${filt} and MatterIntroDate ge datetime'${SINCE}'`,
      $select:
        "MatterId,MatterFile,MatterTitle,MatterName,MatterIntroDate,MatterAgendaDate,MatterPassedDate,MatterStatusName,MatterTypeName,MatterBodyName",
      $top: "500",
    });
    const url = `https://webapi.legistar.com/v1/${encodeURIComponent(src.tenant)}/matters?${q}`;
    const r = await get(url);
    if (!r.json) {
      log.write(JSON.stringify({ src: src.tenant, status: r.status, error: r.error }) + "\n");
      if ([400, 403, 500].includes(r.status) || r.status === 0) break;
      continue;
    }
    for (const m of r.json) {
      const hit = matchNames(`${m.MatterTitle ?? ""} ${m.MatterName ?? ""}`);
      if (hit.length)
        out.write(JSON.stringify({ platform: "legistar", names: hit, src, m }) + "\n");
    }
    log.write(JSON.stringify({ src: src.tenant, n: r.json.length }) + "\n");
  }
}
const strip = (x) => (x ?? "").replace(/<[^>]+>/g, "");
async function civicclerk(src) {
  for (const b of ccBatches) {
    const search = b.map((n) => (/\s/.test(n.name) ? `"${n.name}"` : n.name)).join(" | ");
    let skip = 0;
    for (let page = 0; page < 4; page++) {
      const url = `https://${src.tenant}.api.civicclerk.com/v1/Search?search=${encodeURIComponent(search)}&$top=50&$skip=${skip}`;
      const r = await get(url);
      if (!r.json) {
        log.write(JSON.stringify({ src: src.tenant, status: r.status, error: r.error }) + "\n");
        return;
      }
      const vals = r.json.value ?? [];
      let kept = 0;
      for (const v of vals) {
        const ev = v.event ?? {};
        if (!ev.meetingDate || ev.meetingDate.slice(0, 10) < SINCE) continue;
        const matched = [];
        const parts = [
          ...(v.items ?? []).map((x) => ["item", x]),
          ...(v.agendaFiles ?? []).map((x) => ["agendafile", x]),
          ...(v.attachments ?? []).map((x) => ["attachment", x]),
        ];
        for (const [t, x] of parts) {
          const nm = strip(x.name);
          if (matchNames(nm).length) matched.push({ t, name: nm, text: [], names: matchNames(nm) });
          for (const tx of (x.fileContent ?? []).map(strip)) {
            const h = matchNames(tx);
            if (h.length) matched.push({ t, name: nm, text: [tx], names: h });
          }
        }
        if (matchNames(strip(ev.name)).length)
          matched.push({
            t: "event",
            name: strip(ev.name),
            text: [],
            names: matchNames(strip(ev.name)),
          });
        if (!matched.length) continue;
        kept++;
        out.write(
          JSON.stringify({
            platform: "civicclerk",
            names: [...new Set(matched.flatMap((x) => x.names))],
            src,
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
      log.write(
        JSON.stringify({
          src: src.tenant,
          search: search.slice(0, 60),
          page,
          n: vals.length,
          kept,
        }) + "\n",
      );
      if (vals.length < 50) break;
      skip += 50;
    }
  }
}
const byKey = new Map();
for (const x of sources) {
  if (x.platform === "escribe" || done.has(x.platform + ":" + x.tenant)) continue;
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
await Promise.all([worker(leg), ...Array.from({ length: 6 }, () => worker(cc))]);
log.write("ALL DONE\n");
