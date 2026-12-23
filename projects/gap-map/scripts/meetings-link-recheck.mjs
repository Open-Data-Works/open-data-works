#!/usr/bin/env node
// Weekly: check again the links of published meeting pages whose last check is LINK_RECHECK_AGE_DAYS
// old, so that none reaches the gate's 30 days (LINK_CHECK_MAX_AGE_DAYS). The choice is by age, so
// a link one run could not reach comes first in the next, and a missed week does no harm. The
// published rows come from the public nightly file and their links by row id: no scan of D1.
//
//   ADMIN_SECRET=proxy-injected node projects/gap-map/scripts/meetings-link-recheck.mjs
//       [--labelled [--day YYYY-MM-DD]] [--plan FILE] [--public URL] [--concurrency 10]
//
// Without --labelled, only rows whose document was read (`reading` = document_read). The labelled
// rows say when their links were checked and may be older (LABELLED_LINK_MAX_AGE_DAYS): --labelled,
// run every day, checks one slice of them (inRecheckSlice). --day runs a missed day's slice.
//
// Takes the run marker (exit 3: another run has it; run it again later).
// --plan writes the links to FILE and fetches and records nothing. A row already withheld is not in
// the public file: meetings-link-sweep.mjs --state brings it back. The checks themselves, their
// etiquette and their recording are meetings-link-sweep.mjs --urls. Needs the `unzip` command and
// the built core.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { MAX_EXTRACTION_LINK_IDS, inRecheckSlice, linksDue, parseCsv } from "../core/dist/index.js";
import { API_TIMEOUT_MS, adminClient, option } from "./lib/admin.mjs";
import { logUncaught, withRetry } from "./lib/retry.mjs";
import { holdRunMarker } from "./lib/run-marker.mjs";

logUncaught();
const args = process.argv.slice(2);
const planFile = option(args, "plan", undefined);
const site = option(args, "public", "https://opendataworks.org").replace(/\/$/, "");
const labelled = args.includes("--labelled");
const day = option(args, "day", new Date().toISOString().slice(0, 10));
if (labelled) inRecheckSlice("", "", day); // a mistyped day fails before anything is fetched
const concurrency = option(args, "concurrency", "10");
const call = adminClient(args, { timeoutMs: API_TIMEOUT_MS });
const FILE = "odw-meetings-csv.zip";

async function download(name) {
  const res = await fetch(`${site}/data/latest/${name}`, { signal: AbortSignal.timeout(300_000) });
  if (!res.ok) throw new Error(`${name} answered ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

// For the whole run: two link sweeps at once would each keep their own pace with the same website.
if (!planFile) await holdRunMarker(args);
const dir = mkdtempSync(join(tmpdir(), "link-recheck-"));
let code = 1;
try {
  const manifest = JSON.parse((await download("manifest.json")).toString("utf8"));
  const zip = await download(FILE);
  const want = manifest.files.find((f) => f.name === FILE)?.sha256;
  if (createHash("sha256").update(zip).digest("hex") !== want)
    throw new Error(`${FILE} does not match the manifest: published a moment ago? Run it again`);
  writeFileSync(join(dir, FILE), zip);
  const csv = spawnSync("unzip", ["-p", join(dir, FILE), "odw-meeting-pages.csv"], {
    maxBuffer: 256 * 1024 * 1024,
  });
  if (csv.status !== 0) throw new Error(`unzip failed: ${csv.error?.message ?? csv.stderr}`);
  const [header, ...rows] = parseCsv(csv.stdout.toString("utf8"));
  const idAt = header.indexOf("extraction_id");
  if (idAt < 0) throw new Error("the meeting pages file has no extraction_id column");
  const govAt = header.indexOf("government_id");
  const dateAt = header.indexOf("meeting_date");
  // A file from before the column holds only rows whose document was read.
  const readingAt = header.indexOf("reading");
  const wanted = (r) => {
    const read = readingAt < 0 || r[readingAt] === "document_read";
    return labelled ? !read && inRecheckSlice(r[govAt], r[dateAt], day) : read;
  };
  const ids = rows
    .filter((r) => r.length === header.length)
    .filter(wanted)
    .map((r) => r[idAt]);
  const found = [];
  for (let i = 0; i < ids.length; i += MAX_EXTRACTION_LINK_IDS) {
    const part = ids.slice(i, i + MAX_EXTRACTION_LINK_IDS).join(",");
    const { items } = await withRetry("GET /admin/meetings/extraction-links", () =>
      call("GET", `/admin/meetings/extraction-links?ids=${part}`),
    );
    found.push(...items);
  }
  const urls = linksDue(found, new Date());
  const all = new Set(found.flatMap((r) => r.links.map((l) => l.url))).size;
  process.stdout.write(
    `public file of ${manifest.build_date}: ${ids.length} rows, ${urls.length} of ${all} links due\n`,
  );
  const plan = planFile ?? join(dir, "urls.json");
  writeFileSync(plan, JSON.stringify(urls));
  if (planFile || urls.length === 0) code = 0;
  else {
    const passed = ["api", "secret-file"].flatMap((n) => {
      const v = option(args, n, undefined);
      return v ? [`--${n}`, v] : [];
    });
    const sweep = join(dirname(fileURLToPath(import.meta.url)), "meetings-link-sweep.mjs");
    code =
      spawnSync(
        process.execPath,
        [sweep, "--urls", plan, "--concurrency", concurrency, ...passed],
        { stdio: "inherit" },
      ).status ?? 1;
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
process.exitCode = code;
