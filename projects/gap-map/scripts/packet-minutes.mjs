#!/usr/bin/env node
// Finds minutes a platform does not label, inside the next packet of the same board
// (core/src/packet-minutes.ts; rules and accuracy: docs/research/minutes-in-packets).
//
//   ADMIN_SECRET=proxy-injected GAPMAP_API_URL=… node projects/gap-map/scripts/packet-minutes.mjs
//       [--max-minutes 100] [--gb 10] [--limit N] [--state DIR] [--count]
//
// 1. Results kept by an earlier run are sent, and nothing else is done: run it again to read on.
// 2. Reads which meetings are due from the public meetings file and the api: meetings already read
//    are left out, and a host that refused us or gave no answer waits PACKET_MINUTES_RETRY_DAYS.
//    --count prints how many and stops.
// 3. Reads one packet per meeting, politely (lib/polite-fetch.mjs): robots.txt first, one request at
//    a time per host with a pause between them, nothing more after a host's first refusal, and
//    Legistar and Granicus never. A packet is deleted once read; only a found page is kept. It ends
//    at --max-minutes, at --gb downloaded in one UTC day (packets being read are finished), or
//    before the hours of the backup and the nightly files.
// 4. Only then takes the run marker and sends the results. When another run has the marker it exits
//    with 3 and keeps them in --state.
//
// The last line is always the report; it starts with PROBLEM (exit 1) when someone has to look.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { adminClient, adminSecret, apiBase, option } from "./lib/admin.mjs";
import { clientRefusals } from "./lib/platform-refusal.mjs";
import { findMinutesPage, scannedPages } from "./lib/minutes-text.mjs";
import { packetMinutesDue } from "./lib/packet-minutes-due.mjs";
import { createPoliteFetcher } from "./lib/polite-fetch.mjs";
import { MIN_DELAY_MS, sleep } from "./lib/polite.mjs";
import { isTransient, logUncaught, withRetry } from "./lib/retry.mjs";
import { holdRunMarker } from "./lib/run-marker.mjs";
import { serviceOf, stopList } from "./lib/stop-list.mjs";
import {
  MAX_MEETING_DOCUMENT_BYTES,
  PACKET_MINUTES_RETRY_DAYS,
  inCrosscheckQuietHours,
  isCrosscheckRefusal,
  isGoverningBodyName,
} from "../core/dist/index.js";

const run = promisify(execFile);
const DATA = "https://opendataworks.org/data/latest";
const NEVER = /(^|\.)(legistar1?|granicus)\.com$/i;
const MAX_PACKET_BYTES = 100_000_000;
const WORKERS = 6;
const BATCH = 25;
/** This many meetings in a row without an answer: the host is down, leave the rest for later. */
const DOWN_TO_STOP = 5;
/** Reading ends this long before the quiet hours, so the results can still be sent. */
const SEND_MINUTES = 20;
/** After the time is up, packets still being read get this long; then they are left. */
const GRACE_MINUTES = 5;
/** More rows than this refused by the api in one run is no longer a stray changed meeting. */
const REFUSED_ROWS_OK = 5;

logUncaught();
const args = process.argv.slice(2);
const fail = (msg) => {
  process.stderr.write(`${msg}\n`);
  process.exit(2);
};
const number = (name, fallback) => {
  const v = Number(option(args, name, fallback));
  if (!(v > 0)) fail(`--${name} must be a positive number`);
  return v;
};
const maxMinutes = number("max-minutes", "100");
const maxBytes = number("gb", "10") * 1e9;
const limit = number("limit", "100000");
const dir = option(args, "state", join(tmpdir(), "odw-packet-minutes"));
const started = Date.now();
const today = new Date(started).toISOString().slice(0, 10);
if (inCrosscheckQuietHours(new Date()))
  fail("not started: the backup and the nightly files have the database at this hour");
for (const [tool, from] of [
  ["pdftotext", "poppler-utils"],
  ["unzip", "unzip"],
])
  await run(tool, ["-v"]).catch((err) => {
    if (err.code === "ENOENT") fail(`not started: ${tool} (${from}) is not installed`);
  });

const admin = adminClient(args);
const api = (method, path, body) => withRetry(`${method} ${path}`, () => admin(method, path, body));
const rules = createHash("sha256")
  .update(readFileSync(new URL("./lib/minutes-text.mjs", import.meta.url)))
  .digest("hex");

/** Results read but not yet sent, and the bytes downloaded per UTC day. */
mkdirSync(join(dir, "pages"), { recursive: true });
const lock = join(dir, "lock");
try {
  writeFileSync(lock, String(process.pid), { flag: "wx" });
} catch {
  // Two readers would ask hosts at twice the pace and overwrite each other's results.
  const pid = Number(readFileSync(lock, "utf8"));
  let alive = false;
  try {
    alive = pid !== process.pid && process.kill(pid, 0);
  } catch {
    /* that run is gone */
  }
  if (alive) fail(`not started: process ${pid} is already reading`);
  writeFileSync(lock, String(process.pid));
}
process.on("exit", () => rmSync(lock, { force: true }));
const stateFile = join(dir, "state.json");
const state = existsSync(stateFile)
  ? JSON.parse(readFileSync(stateFile, "utf8"))
  : { bytes: {}, unsent: [] };
const save = () => {
  writeFileSync(`${stateFile}.part`, JSON.stringify(state));
  renameSync(`${stateFile}.part`, stateFile);
};

// ── The report, printed however the run ends ────────────────────────────────────────────────

const totals = { due: 0, read: 0, notAsked: 0, errors: 0, bytes: 0, rowsRefused: 0 };
const sent = {
  found: 0,
  not_found: 0,
  not_found_some_unread: 0,
  nothing_readable: 0,
  refused: 0,
  no_answer: 0,
};
let [added, skipped] = [0, 0];
let stopped = null;
const problems = [];
let ended = false;
process.on("exit", (code) => {
  if (code === 2) return;
  if (!ended && code !== 3) problems.push("the run broke off, see the error above");
  if (totals.errors) problems.push(`${totals.errors} meetings failed in our own code`);
  if (totals.rowsRefused > REFUSED_ROWS_OK)
    problems.push(`the api refused ${totals.rowsRefused} results`);
  process.stdout.write(
    `${problems.length ? `PROBLEM ${problems.join("; ")}. ` : ""}` +
      `packet minutes ${new Date(started).toISOString().slice(0, 16)}Z, ` +
      `${Math.round((Date.now() - started) / 60_000)} min: ${totals.read} of ${totals.due} due read, ` +
      `${(totals.bytes / 1e9).toFixed(1)} GB; sent: found ${sent.found} (${added} links added, ` +
      `${skipped} not needed), not found ${sent.not_found}, not found with unread pages ` +
      `${sent.not_found_some_unread}, nothing readable ${sent.nothing_readable}, refused us ` +
      `${sent.refused}, no answer ${sent.no_answer}; behind a refusal ${totals.notAsked}` +
      `${totals.rowsRefused ? `; ${totals.rowsRefused} refused by the api and dropped` : ""}` +
      `${stopped ? `; stopped at ${stopped}, the rest is due next time` : ""}` +
      `${code === 3 ? "; another long job is on" : ""}` +
      `${state.unsent.length ? `; ${state.unsent.length} kept, run it again to send them` : ""}\n`,
  );
  if (problems.length && !code) process.exitCode = 1;
});

// ── Sending ─────────────────────────────────────────────────────────────────────────────────

/** Stores the proof page and returns its snapshot id. */
const storePage = (r) =>
  withRetry("PUT documents", async () => {
    const file = readFileSync(join(dir, "pages", `${r.meeting_id}.pdf`));
    const url = encodeURIComponent(`${r.packet_url}#page=${r.page}`);
    const res = await fetch(`${apiBase(args)}/admin/meetings/documents?url=${url}`, {
      method: "PUT",
      headers: { Authorization: `Bearer ${adminSecret(args)}` },
      body: file,
      signal: AbortSignal.timeout(120_000),
    });
    const json = await res.json();
    if (!res.ok) throw new Error(`PUT documents → ${res.status} ${JSON.stringify(json)}`);
    return json.snapshotId;
  });

async function send(rows) {
  const out = await api("POST", "/admin/meetings/packet-minutes", {
    rules: rows[0].rules,
    checked_at: rows
      .map((r) => r.checked_at)
      .sort()
      .at(-1),
    results: rows.map(({ checked_at: _at, rules: _rules, ...r }) => r),
  });
  added += out.added;
  skipped += out.skipped;
  for (const r of rows) sent[r.status]++;
  forget(rows);
}

function forget(rows) {
  for (const r of rows) rmSync(join(dir, "pages", `${r.meeting_id}.pdf`), { force: true });
  state.unsent = state.unsent.filter((r) => !rows.includes(r));
  save();
}

const drop = (r, err) => {
  // The api's no is final: the public file was a day behind, or the row is wrong. Dropped, so it
  // never holds up the others; the meeting is due again if the next public file still lists it.
  totals.rowsRefused++;
  process.stderr.write(`meeting ${r.meeting_id} dropped: ${err.message}\n`);
  forget([r]);
};

/** Sends what is kept. Stops, keeping the rest, at the quiet hours or when the api is in trouble. */
async function sendAll() {
  if (state.unsent.length === 0) return;
  if (inCrosscheckQuietHours(new Date())) return void problems.push("not sent: quiet hours");
  await holdRunMarker(args);
  const quiet = () => {
    if (!inCrosscheckQuietHours(new Date())) return false;
    problems.push("not all sent: the quiet hours began");
    return true;
  };
  try {
    while (state.unsent.length > 0) {
      if (quiet()) return;
      const { rules: version } = state.unsent[0];
      const batch = state.unsent.filter((r) => r.rules === version).slice(0, BATCH);
      for (const r of batch) {
        if (r.status !== "found" || r.evidence_snapshot_id) continue;
        if (quiet()) return;
        try {
          r.evidence_snapshot_id = await storePage(r);
          save();
        } catch (err) {
          if (isTransient(err)) throw err;
          drop(r, err);
        }
      }
      const rows = batch.filter((r) => state.unsent.includes(r));
      if (rows.length === 0) continue;
      try {
        await send(rows);
      } catch (err) {
        if (isTransient(err)) throw err;
        // The api refuses a file whole: one by one, to find the row it means.
        for (const r of rows) {
          if (quiet()) return;
          try {
            await send([r]);
          } catch (one) {
            if (isTransient(one)) throw one;
            drop(r, one);
          }
        }
      }
    }
  } catch (err) {
    problems.push(`the api did not take the results (${err.message.slice(0, 120)})`);
  }
}

if (state.unsent.length > 0 && !args.includes("--count")) {
  await sendAll();
  stopped = "the results kept by the last run";
  ended = true;
  process.exit();
}

// ── What is due ─────────────────────────────────────────────────────────────────────────────

async function publicMeetings() {
  const file = option(args, "rows", undefined); // the tests' stand-in for the public file
  if (file) return JSON.parse(readFileSync(file, "utf8"));
  const { parquetReadObjects } = await import("hyparquet");
  /** One table of a public pack (odw-<pack>-parquet.zip). */
  const table = async (pack, name, columns) => {
    const zip = join(dir, `${pack}.zip`);
    await withRetry(pack, async () => {
      const res = await fetch(`${DATA}/odw-${pack}-parquet.zip`);
      if (!res.ok) throw new Error(`${pack} → ${res.status}`);
      writeFileSync(zip, Buffer.from(await res.arrayBuffer()));
    });
    const { stdout } = await run("unzip", ["-p", zip, `*odw-${name}.parquet`], {
      encoding: "buffer",
      maxBuffer: 500_000_000,
    });
    rmSync(zip);
    const file = stdout.buffer.slice(stdout.byteOffset, stdout.byteOffset + stdout.length);
    return parquetReadObjects({ file, columns });
  };
  const names = new Map(
    (await table("directory", "governments", ["government_id", "name"])).map((g) => [
      g.government_id,
      g.name,
    ]),
  );
  const rows = await table("meetings", "meetings", [
    "meeting_id",
    "government_id",
    "platform",
    "body",
    "title",
    "meeting_date",
    "cancelled",
    "agenda_url",
    "minutes_url",
    "detail_url",
  ]);
  for (const m of rows) m.government = names.get(m.government_id) ?? "";
  return rows;
}

/** Final answers, and recent refusals and silences; the latter's hosts are left alone too. */
const read = new Set();
const resting = new Set();
const retryFrom = new Date(started - PACKET_MINUTES_RETRY_DAYS * 86_400_000).toISOString();
for (let after = null; ; ) {
  const page = await api(
    "GET",
    `/admin/meetings/packet-minutes${after ? `?after_id=${after}` : ""}`,
  );
  for (const r of page.items) {
    const again = r.status === "refused" || r.status === "no_answer";
    if (again && r.at < retryFrom) continue;
    read.add(r.meetingId);
    if (r.status === "refused" && r.packetUrl) resting.add(serviceOf(new URL(r.packetUrl).host));
  }
  after = page.nextAfterId;
  if (!after) break;
}
const meetings = await publicMeetings();
if (meetings.length === 0) throw new Error("the public meetings file is empty");
const due = packetMinutesDue(meetings, { today, read, isMainBoard: isGoverningBodyName });
totals.due = due.length;
if (args.includes("--count")) {
  ended = true;
  process.exit(0);
}

// ── Reading ─────────────────────────────────────────────────────────────────────────────────

const refusals = stopList(option(args, "stops", undefined));
const { politeFetch } = createPoliteFetcher({
  serviceOf,
  neverAsk: (host) => NEVER.test(host),
  maxBytes: MAX_PACKET_BYTES,
  stopOnRefusal: true,
  stopList: refusals,
  shared: clientRefusals(args),
});
/** When each service was last asked: CivicClerk's tenants are many hosts but one vendor. */
const lastAsked = new Map();

async function get(url) {
  const service = serviceOf(new URL(url).host);
  await sleep(Math.max(0, (lastAsked.get(service) ?? 0) + MIN_DELAY_MS - Date.now()));
  const r = await politeFetch(url);
  lastAsked.set(service, Date.now());
  const n = r.body?.length ?? r.bytes ?? 0;
  totals.bytes += n;
  state.bytes = { [today]: (state.bytes[today] ?? 0) + n };
  return r;
}

/** The packet's addresses, best first: CivicClerk lists its files, AgendaCenter has ?packet=true. */
async function packetUrls(next) {
  if (next.platform === "agendacenter")
    return /\/ViewFile\/Agenda\//i.test(next.agenda_url)
      ? { urls: [`${next.agenda_url.replace(/\?.*$/, "")}?packet=true`, next.agenda_url] }
      : { urls: [next.agenda_url] };
  const m = /\/\/([^./]+)\.portal\.civicclerk\.com\/event\/(\d+)/.exec(next.detail_url ?? "");
  if (!m) return { urls: [next.agenda_url] };
  const base = `https://${m[1]}.api.civicclerk.com/v1`;
  const r = await get(`${base}/Events/${m[2]}`);
  if (r.outcome !== "fetched") return { urls: [], outcome: r.outcome };
  let files;
  try {
    files = JSON.parse(r.body.toString("utf8")).publishedFiles ?? [];
  } catch {
    return { urls: [], outcome: "no_answer" };
  }
  const f = files.find((x) => x.type === "Agenda Packet") ?? files.find((x) => x.type === "Agenda");
  return {
    urls: f ? [`${base}/Meetings/GetMeetingFileStream(fileId=${f.fileId},plainText=false)`] : [],
  };
}

/** The text of each page; null for a PDF we cannot read, [] for no PDF at all. */
async function pagesOf(body, path) {
  if (!body.subarray(0, 1024).includes("%PDF")) return [];
  writeFileSync(path, body);
  try {
    const { stdout } = await run("pdftotext", ["-layout", path, "-"], {
      maxBuffer: 400_000_000,
      timeout: 120_000,
    });
    return stdout.split("\f").slice(0, -1);
  } catch {
    return null;
  }
}

/** Copies one page into `file`, small enough for the api. False when that cannot be done. */
async function keepPage(packet, page, file) {
  const n = String(page);
  const fits = () => existsSync(file) && statSync(file).size <= MAX_MEETING_DOCUMENT_BYTES;
  await run("pdfseparate", ["-f", n, "-l", n, packet, file]).catch(() => {});
  if (fits()) return true;
  // pdfseparate copies everything the packet's pages share; this draws the page anew without it.
  await run("pdftocairo", ["-pdf", "-f", n, "-l", n, packet, file]).catch(() => {});
  if (fits()) return true;
  rmSync(file, { force: true });
  return false;
}

const isSilence = (outcome) => /^(no_answer|robots_unreachable|http_5\d\d)$/.test(outcome);
/** What a fetch that gave no document says about the host, or null: try the next address. */
const verdictOf = (outcome) =>
  outcome === "host_stopped" || outcome === "never_asked" || isCrosscheckRefusal(outcome)
    ? "refused"
    : isSilence(outcome)
      ? "no_answer"
      : null;

/** One meeting's result. */
async function look({ meeting, next }) {
  const id = Number(meeting.meeting_id);
  const result = {
    meeting_id: id,
    packet_meeting_id: Number(next.meeting_id),
    packet_url: next.agenda_url,
  };
  const packet = join(dir, `packet-${id}.pdf`);
  const listed = await packetUrls(next);
  const early = listed.outcome && verdictOf(listed.outcome);
  if (early) return { ...result, status: early };
  // Some of the packet could not be read, so a "not found" is not the whole answer.
  let unread = false;
  try {
    for (const url of listed.urls) {
      const r = await get(url);
      const verdict = verdictOf(r.outcome);
      if (verdict) return { ...result, status: verdict };
      if (r.outcome === "too_large") unread = true;
      if (r.outcome !== "fetched") continue;
      const pages = await pagesOf(r.body, packet);
      if (pages === null) unread = true;
      if (!pages?.length) continue; // a web page instead of a PDF: the next address
      result.packet_url = url;
      const board = `${meeting.body} ${meeting.government ?? ""}`;
      const hit = findMinutesPage(pages, meeting.meeting_date, next.meeting_date, board);
      if (hit && (await keepPage(packet, hit.page, join(dir, "pages", `${id}.pdf`))))
        return { ...result, status: "found", page: hit.page };
      if (hit || scannedPages(pages) > 0) unread = true;
      return { ...result, status: unread ? "not_found_some_unread" : "not_found" };
    }
  } finally {
    rmSync(packet, { force: true });
  }
  return { ...result, status: unread ? "not_found_some_unread" : "nothing_readable" };
}

const queues = new Map();
for (const d of due.slice(0, limit)) {
  let host;
  try {
    host = serviceOf(new URL(d.next.agenda_url).host);
  } catch {
    continue;
  }
  if (resting.has(host)) totals.notAsked++;
  else queues.set(host, [...(queues.get(host) ?? []), d]);
}
// The longest queues first, so one slow host does not outlast the rest.
const waiting = [...queues.values()].sort((a, b) => b.length - a.length);
let closed = false;
const minutesOn = (n) => new Date(Date.now() + n * 60_000);

/** Reads one host's meetings in turn. */
async function readQueue(queue) {
  let silent = 0;
  for (const [i, d] of queue.entries()) {
    if (Date.now() - started > maxMinutes * 60_000) stopped = "max_minutes";
    else if ((state.bytes[today] ?? 0) >= maxBytes) stopped = "gb";
    else if (inCrosscheckQuietHours(minutesOn(SEND_MINUTES))) stopped = "quiet_hours";
    if (stopped) return;
    let result;
    try {
      result = await look(d);
    } catch (err) {
      // Kept as "no answer", so one odd site is not tried, and reported, every day.
      totals.errors++;
      process.stderr.write(`meeting ${d.meeting.meeting_id}: ${err.stack}\n`);
      result = {
        meeting_id: Number(d.meeting.meeting_id),
        packet_meeting_id: Number(d.next.meeting_id),
        packet_url: d.next.agenda_url,
        status: "no_answer",
      };
    }
    if (closed) return;
    if (!["refused", "no_answer"].includes(result.status)) totals.read++;
    state.unsent.push({ ...result, checked_at: new Date().toISOString(), rules });
    save();
    silent = result.status === "no_answer" ? silent + 1 : 0;
    if (result.status === "refused" || silent >= DOWN_TO_STOP) {
      totals.notAsked += queue.length - i - 1;
      return;
    }
  }
}
async function worker() {
  for (let queue; !stopped && (queue = waiting.shift()); ) await readQueue(queue);
}
// A site that sends a few bytes at a time can hold one fetch for hours: the rest does not wait.
let timer;
const late = new Promise((r) => {
  timer = setTimeout(r, (maxMinutes + GRACE_MINUTES) * 60_000 - (Date.now() - started));
});
await Promise.race([Promise.all(Array.from({ length: WORKERS }, worker)), late]);
clearTimeout(timer);
closed = true;
process.stderr.write(refusals.summary());

await sendAll();
if (totals.read === 0 && sent.no_answer >= DOWN_TO_STOP) problems.push("no site answered");
if (refusals.get("civicclerk.com")) problems.push("CivicClerk refused us");
ended = true;
process.exit();
