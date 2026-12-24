// DO NOT RUN. Kept as the record of how this research was done. It asks other people's sites
// without today's rules (one polite reader, no site that refused us).
throw new Error("Do not run: kept as a record. Use projects/gap-map/scripts/check-fetch.mjs");

// Looks for each drawn meeting's minutes in the next three packets of the same board.
//
//   node docs/research/minutes-in-packets/find.mjs SAMPLE.json OUT_DIR [--seconds 540] [--packets 3]
//        [--stop-at-gb 10]
//
// Resumable: run it again with the same OUT_DIR until it prints "left 0". SAMPLE.json comes from
// draw.py. Writes OUT_DIR/results.json (one row per meeting), stopped.json (hosts that refused us:
// never asked again), robots.json, and pages/<meeting_id>.pdf (the page found and the next one, so a
// checker needs no fetch). Packets are read and deleted. No Legistar or Granicus address is asked.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPoliteFetcher } from "../../../projects/gap-map/scripts/lib/polite-fetch.mjs";
import {
  findMinutesPage,
  scannedPages,
} from "../../../projects/gap-map/scripts/lib/minutes-text.mjs";

const [sampleFile, out] = process.argv.slice(2);
const flag = (name, fallback) => {
  const i = process.argv.indexOf(name);
  return i > 0 ? Number(process.argv[i + 1]) : fallback;
};
/** How many later packets to read, and the bytes after which no further meeting is started. */
const PACKETS = flag("--packets", 3);
const STOP_AT = 1e9 * flag("--stop-at-gb", 10);
let read = 0;
const until = Date.now() + 1000 * flag("--seconds", 540);
if (!sampleFile || !out) {
  console.error("usage: find.mjs SAMPLE.json OUT_DIR [--seconds N]");
  process.exit(2);
}
mkdirSync(join(out, "pages"), { recursive: true });
// One run at a time on this machine, whatever its OUT_DIR: two would ask the same hosts at twice
// the pace (it happened on 2026-12-23, when a stopped run's shell loop started it again).
const lock = join(tmpdir(), "odw-minutes-in-packets.lock");
if (existsSync(lock)) {
  const pid = Number(readFileSync(lock, "utf8"));
  let alive = false;
  try {
    alive = pid !== process.pid && process.kill(pid, 0);
  } catch {
    /* that run is gone */
  }
  if (alive) {
    console.error(`another run is going (process ${pid}); not starting`);
    process.exit(3);
  }
  rmSync(lock);
}
writeFileSync(lock, String(process.pid), { flag: "wx" });
process.on("exit", () => rmSync(lock, { force: true }));
const load = (f, d) =>
  existsSync(join(out, f)) ? JSON.parse(readFileSync(join(out, f), "utf8")) : d;
const save = (f, v) => writeFileSync(join(out, f), JSON.stringify(v, null, 1));
const { rows } = JSON.parse(readFileSync(sampleFile, "utf8"));
const results = load("results.json", {});
const NEVER = /(^|\.)(legistar1?|granicus)\.com$/i;
/** Every CivicClerk tenant is one service: a refusal by one ends them all. */
const service = (host) =>
  /(^|\.)civicclerk\.com$/i.test(host) ? "civicclerk.com" : host.replace(/^www\./, "");
const { politeFetch, stoppedHosts, robotsLog } = createPoliteFetcher({
  serviceOf: service,
  neverAsk: (host) => NEVER.test(host),
  maxBytes: 100_000_000,
  minDelayMs: 2000,
  stopOnRefusal: true,
  stopped: load("stopped.json", {}),
});
const robots = load("robots.json", {});

async function get(url, cost) {
  const r = await politeFetch(url);
  if (!["host_stopped", "never_asked", "robots", "robots_crawl_delay"].includes(r.outcome))
    cost.fetches++;
  const got = r.body?.length ?? r.bytes ?? 0;
  cost.bytes += got;
  read += got;
  save("stopped.json", stoppedHosts());
  save("robots.json", Object.assign(robots, robotsLog()));
  return r;
}

/** Text of each page of a PDF; [] when it is not one. Leaves the file at `path`. */
function pdfPages(body, path) {
  if (!body.subarray(0, 1024).includes("%PDF")) return [];
  writeFileSync(path, body);
  try {
    const t = execFileSync("pdftotext", ["-layout", path, "-"], {
      maxBuffer: 400_000_000,
      timeout: 120_000,
      stdio: ["ignore", "pipe", "ignore"],
    }).toString("utf8");
    return t.split("\f").slice(0, -1);
  } catch {
    return [];
  }
}

/** The packet's address: CivicClerk lists its files; AgendaCenter serves it at ?packet=true. */
async function packetUrls(row, next, cost) {
  if (row.platform === "agendacenter")
    return /\/ViewFile\/Agenda\//i.test(next.agenda_url)
      ? [next.agenda_url.replace(/\?.*$/, "") + "?packet=true", next.agenda_url]
      : [next.agenda_url];
  const m = /\/\/([^.]+)\.portal\.civicclerk\.com\/event\/(\d+)/.exec(next.detail_url ?? "");
  if (!m) return [next.agenda_url];
  const r = await get(`https://${m[1]}.api.civicclerk.com/v1/Events/${m[2]}`, cost);
  if (r.outcome !== "fetched") return [];
  const files = JSON.parse(r.body.toString("utf8")).publishedFiles ?? [];
  const of = (t) => files.find((f) => f.type === t);
  const f = of("Agenda Packet") ?? of("Agenda");
  return f
    ? [
        `https://${m[1]}.api.civicclerk.com/v1/Meetings/GetMeetingFileStream(fileId=${f.fileId},plainText=false)`,
      ]
    : [];
}

async function one(row) {
  const cost = { fetches: 0, bytes: 0 };
  const looked = [];
  const tmp = join(out, `packet-${row.meeting_id}.pdf`);
  for (const next of row.next.slice(0, PACKETS)) {
    const seen = { meeting_id: next.meeting_id, date: next.date };
    looked.push(seen);
    let done = false;
    let cut = false;
    for (const url of await packetUrls(row, next, cost)) {
      const r = await get(url, cost);
      Object.assign(seen, { url, outcome: r.outcome });
      if (["too_large", "no_answer"].includes(r.outcome)) cut = true;
      if (r.outcome !== "fetched") continue;
      const pages = pdfPages(r.body, tmp);
      Object.assign(seen, { mb: +(r.body.length / 1e6).toFixed(1), pages: pages.length });
      if (pages.length === 0) {
        // Some sites answer ?packet=true with a web page; the plain agenda is the next address.
        seen.outcome = "not_pdf_text";
        continue;
      }
      seen.scanned = scannedPages(pages);
      const hit = findMinutesPage(pages, row.date, next.date, `${row.board} ${row.name}`);
      if (hit) {
        const last = Math.min(pages.length, hit.page + 1);
        try {
          execFileSync(
            "pdfseparate",
            ["-f", String(hit.page), "-l", String(last), tmp, `${tmp}-%d`],
            { stdio: "ignore" },
          );
          const parts = [];
          for (let p = hit.page; p <= last; p++) parts.push(`${tmp}-${p}`);
          execFileSync("pdfunite", [...parts, join(out, "pages", `${row.meeting_id}.pdf`)], {
            stdio: "ignore",
          });
          for (const p of parts) rmSync(p, { force: true });
        } catch {
          seen.page_not_saved = true;
        }
        rmSync(tmp, { force: true });
        return {
          status: "found",
          url,
          ...hit,
          in_meeting: next.meeting_id,
          in_date: next.date,
          looked,
          ...cost,
        };
      }
      done = !cut;
      break;
    }
    rmSync(tmp, { force: true });
    seen.read = done;
  }
  const unread = looked.filter((l) => !l.read).length;
  const status = !looked.length
    ? "no_later_agenda"
    : unread === looked.length
      ? "nothing_readable"
      : unread || looked.some((l) => l.scanned)
        ? "not_found_some_unread"
        : "not_found";
  return { status, looked, ...cost };
}

const queues = new Map();
for (const row of rows) {
  if (results[row.meeting_id]) continue;
  const key = row.next.length ? service(new URL(row.next[0].agenda_url).host) : "none";
  queues.set(key, [...(queues.get(key) ?? []), row]);
}
const waiting = [...queues.values()].sort((a, b) => b.length - a.length);
async function worker() {
  for (let q; (q = waiting.shift()); )
    for (const row of q) {
      if (Date.now() > until || read > STOP_AT) return;
      results[row.meeting_id] = await one(row);
      save("results.json", results);
    }
}
await Promise.all(Array.from({ length: 6 }, worker));
const tally = {};
for (const r of Object.values(results)) tally[r.status] = (tally[r.status] ?? 0) + 1;
console.log(JSON.stringify(tally), "left", rows.filter((r) => !results[r.meeting_id]).length);
process.exit(0);
