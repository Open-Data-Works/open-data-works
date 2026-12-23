#!/usr/bin/env node
// Finds minutes a platform does not label, inside the next packet of the same board
// (core/src/packet-minutes.ts; rules and accuracy: docs/research/minutes-in-packets).
//
//   ADMIN_SECRET=proxy-injected GAPMAP_API_URL=… node projects/gap-map/scripts/packet-minutes.mjs
//       [--max-minutes 100] [--gb 10] [--limit N] [--state DIR] [--count]
//
// 1. Reads which meetings are due from the public meetings file and the api (already read ones are
//    left out). --count prints how many and stops.
// 2. Reads one packet per meeting, politely (lib/polite-fetch.mjs): robots.txt first, one request at
//    a time per host, a host is not asked again after its first refusal (lib/stop-list.mjs), and
//    Legistar and Granicus never are. A packet is deleted once read; only a found page is kept.
//    It ends at --max-minutes, or at --gb downloaded in one UTC day.
// 3. Only then takes the run marker and sends the results. When another run has the marker it exits
//    with 3 and keeps the results in --state: the same command later sends them first.
//
// The last line is the report; it starts with PROBLEM (exit 1) when someone has to look.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { adminClient, adminSecret, apiBase, option } from "./lib/admin.mjs";
import { findMinutesPage, scannedPages } from "./lib/minutes-text.mjs";
import { packetMinutesDue } from "./lib/packet-minutes-due.mjs";
import { createPoliteFetcher } from "./lib/polite-fetch.mjs";
import { logUncaught, withRetry } from "./lib/retry.mjs";
import { holdRunMarker } from "./lib/run-marker.mjs";
import { serviceOf, stopList } from "./lib/stop-list.mjs";
import { inCrosscheckQuietHours, isGoverningBodyName } from "../core/dist/index.js";

const run = promisify(execFile);
const DATA = "https://opendataworks.org/data/latest";
const NEVER = /(^|\.)(legistar1?|granicus)\.com$/i;
const MAX_PACKET_BYTES = 100_000_000;
const WORKERS = 6;
const BATCH = 25;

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
const stateFile = join(dir, "state.json");
const state = existsSync(stateFile)
  ? JSON.parse(readFileSync(stateFile, "utf8"))
  : { bytes: {}, unsent: [] };
const save = () => {
  writeFileSync(`${stateFile}.part`, JSON.stringify(state));
  renameSync(`${stateFile}.part`, stateFile);
};

// ── 1. What is due ──────────────────────────────────────────────────────────────────────────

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

const read = new Set(state.unsent.map((r) => r.meeting_id));
for (let after = null; ; ) {
  const page = await api(
    "GET",
    `/admin/meetings/packet-minutes${after ? `?after_id=${after}` : ""}`,
  );
  for (const r of page.items) read.add(r.meetingId);
  after = page.nextAfterId;
  if (!after) break;
}
const due = packetMinutesDue(await publicMeetings(), {
  today,
  read,
  isMainBoard: isGoverningBodyName,
});
if (args.includes("--count")) {
  process.stdout.write(`due ${due.length}\n`);
  process.exit(0);
}

// ── 2. Reading ──────────────────────────────────────────────────────────────────────────────

const refusals = stopList(option(args, "stops", undefined));
const { politeFetch } = createPoliteFetcher({
  serviceOf,
  neverAsk: (host) => NEVER.test(host),
  maxBytes: MAX_PACKET_BYTES,
  stopOnRefusal: true,
  stopList: refusals,
});
const totals = { read: 0, notAsked: 0, noAnswer: 0, errors: 0, bytes: 0 };
let stopped = null;

async function get(url) {
  const r = await politeFetch(url);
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
  const files = JSON.parse(r.body.toString("utf8")).publishedFiles ?? [];
  const f = files.find((x) => x.type === "Agenda Packet") ?? files.find((x) => x.type === "Agenda");
  return {
    urls: f ? [`${base}/Meetings/GetMeetingFileStream(fileId=${f.fileId},plainText=false)`] : [],
  };
}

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
    return [];
  }
}

/** One meeting's result, or null when nothing can be said yet (no answer, or a host not asked). */
async function look({ meeting, next }) {
  const id = Number(meeting.meeting_id);
  const result = { meeting_id: id, packet_meeting_id: Number(next.meeting_id), packet_url: null };
  const packet = join(dir, `packet-${id}.pdf`);
  const listed = await packetUrls(next);
  const outcomes = listed.outcome ? [listed.outcome] : [];
  try {
    for (const url of listed.urls) {
      const r = await get(url);
      outcomes.push(r.outcome);
      if (r.outcome !== "fetched") continue;
      const pages = await pagesOf(r.body, packet);
      if (pages.length === 0) continue; // a web page instead of a PDF: the next address
      result.packet_url = url;
      const board = `${meeting.body} ${meeting.government ?? ""}`;
      const hit = findMinutesPage(pages, meeting.meeting_date, next.meeting_date, board);
      if (hit) {
        const page = String(hit.page);
        const file = join(dir, "pages", `${id}.pdf`);
        await run("pdfseparate", ["-f", page, "-l", page, packet, file]);
        return { ...result, status: "found", page: hit.page };
      }
      const whole = scannedPages(pages) === 0 && !outcomes.includes("too_large");
      return { ...result, status: whole ? "not_found" : "not_found_some_unread" };
    }
  } finally {
    rmSync(packet, { force: true });
  }
  if (outcomes.some((o) => o === "host_stopped" || o === "never_asked")) {
    totals.notAsked++;
    return null;
  }
  if (outcomes.some((o) => /^(no_answer|robots_unreachable|http_5\d\d)$/.test(o))) {
    totals.noAnswer++;
    return null;
  }
  return { ...result, status: "nothing_readable" };
}

const queues = new Map();
for (const d of due.slice(0, limit)) {
  let host;
  try {
    host = serviceOf(new URL(d.next.agenda_url).host);
  } catch {
    continue;
  }
  queues.set(host, [...(queues.get(host) ?? []), d]);
}
// The longest queues first, so one slow host does not outlast the rest.
const waiting = [...queues.values()].sort((a, b) => b.length - a.length);
async function worker() {
  for (let queue; !stopped && (queue = waiting.shift()); )
    for (const d of queue) {
      if (Date.now() - started > maxMinutes * 60_000) stopped = "max_minutes";
      else if ((state.bytes[today] ?? 0) >= maxBytes) stopped = "gb";
      if (stopped) return;
      try {
        const result = await look(d);
        if (result) {
          totals.read++;
          state.unsent.push({ ...result, checked_at: new Date().toISOString(), rules });
        }
      } catch (err) {
        totals.errors++;
        process.stderr.write(`meeting ${d.meeting.meeting_id}: ${err.message}\n`);
      }
      save();
    }
}
await Promise.all(Array.from({ length: WORKERS }, worker));
process.stderr.write(refusals.summary());

// ── 3. Sending ──────────────────────────────────────────────────────────────────────────────

const sent = { found: 0, not_found: 0, not_found_some_unread: 0, nothing_readable: 0 };
let [added, skipped] = [0, 0];
const finish = (more = []) => {
  const problems = [
    ...more,
    ...(refusals.get("civicclerk.com") ? ["CivicClerk refused us"] : []),
    ...(totals.errors ? [`${totals.errors} meetings failed in our own code or api`] : []),
  ];
  process.stdout.write(
    `${problems.length ? `PROBLEM ${problems.join("; ")}. ` : ""}` +
      `packet minutes ${new Date(started).toISOString().slice(0, 16)}Z, ` +
      `${Math.round((Date.now() - started) / 60_000)} min: ${totals.read} of ${due.length} due read, ` +
      `${(totals.bytes / 1e9).toFixed(1)} GB; sent: found ${sent.found} (${added} links added, ` +
      `${skipped} not needed), not found ${sent.not_found}, not found with unread pages ` +
      `${sent.not_found_some_unread}, nothing readable ${sent.nothing_readable}; not read: ` +
      `no answer ${totals.noAnswer}, host refused earlier ${totals.notAsked}` +
      `${stopped ? `; stopped at ${stopped}, the rest is due next time` : ""}` +
      `${state.unsent.length ? `; ${state.unsent.length} not sent, run it again` : ""}\n`,
  );
  if (problems.length) process.exitCode = 1;
};

if (state.unsent.length && inCrosscheckQuietHours(new Date())) {
  finish(["results not sent: the quiet hours had begun"]);
  process.exit();
}
if (state.unsent.length) await holdRunMarker(args);

/** Stores the proof page and returns its snapshot id. */
const storePage = (r) =>
  withRetry("PUT documents", async () => {
    const url = encodeURIComponent(`${r.packet_url}#page=${r.page}`);
    const res = await fetch(`${apiBase(args)}/admin/meetings/documents?url=${url}`, {
      method: "PUT",
      headers: { Authorization: `Bearer ${adminSecret(args)}` },
      body: readFileSync(join(dir, "pages", `${r.meeting_id}.pdf`)),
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
  for (const r of rows) {
    sent[r.status]++;
    rmSync(join(dir, "pages", `${r.meeting_id}.pdf`), { force: true });
  }
  const done = new Set(rows.map((r) => r.meeting_id));
  state.unsent = state.unsent.filter((r) => !done.has(r.meeting_id));
  save();
}

const byRules = new Map();
for (const r of state.unsent) {
  try {
    if (r.status === "found") r.evidence_snapshot_id ??= await storePage(r);
    byRules.set(r.rules, [...(byRules.get(r.rules) ?? []), r]);
  } catch (err) {
    totals.errors++;
    process.stderr.write(`meeting ${r.meeting_id}: ${err.message}\n`);
  }
}
save();
for (const rows of byRules.values())
  for (let i = 0; i < rows.length; i += BATCH) {
    const batch = rows.slice(i, i + BATCH);
    try {
      await send(batch);
    } catch {
      // The api refuses a file whole: one by one, so that one bad row does not hold the others.
      for (const r of batch)
        try {
          await send([r]);
        } catch (err) {
          totals.errors++;
          process.stderr.write(`meeting ${r.meeting_id}: ${err.message}\n`);
        }
    }
  }
finish();
