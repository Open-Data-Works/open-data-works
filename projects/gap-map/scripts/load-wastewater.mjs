#!/usr/bin/env node
// Sewage plants and their pollution record from EPA (core/src/epa-wastewater.ts). EPA refreshes the
// file weekly; run this a few times a year, after a federal quarter has settled:
//
//   node projects/gap-map/scripts/load-wastewater.mjs download --dir DIR
//       fetches EPA's ICIS-NPDES zip (about 360 MB, public domain, no key) and writes
//       DIR/npdes_downloads.zip and DIR/fetched.json.
//   node projects/gap-map/scripts/load-wastewater.mjs build --dir DIR --governments CSV --states TXT
//       [--pin FILE] [--joins FILE]
//       matches permit holders and writes DIR/wastewater.json. It names private permit holders, so it
//       never goes into git: the page reads it from R2 (core/src/stored-files.ts). Only its key,
//       sha256 and counts do, in workers/api/src/data/wastewater-file.json. Nothing is posted. --governments is the Census GUS "General Purpose" sheet saved as
//       CSV. --states is Census's national_place_by_county2020.txt. --joins lists every permit with
//       the government it was matched to, or why not.
//   ADMIN_SECRET=proxy-injected node projects/gap-map/scripts/load-wastewater.mjs store --dir DIR
//       stores the zip byte for byte in R2 and registers it in source_snapshots (source epa_npdes).
//       Then stores DIR/wastewater.json (source epa_npdes_built) with that snapshot's id. It must be
//       the file pinned in this checkout. The api must already be deployed with both sources. On a
//       refresh run it from the pin's branch before the merge, so the card never disappears
//       (.claude/rules/sources.md, "Built files with names").
//
// Needs the `unzip` command and the built core (pnpm turbo build --filter=@gap-map/core).
import { spawn, spawnSync } from "node:child_process";
import { createWriteStream, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { option } from "./lib/admin.mjs";
import { archiveFile } from "./lib/archive-upload.mjs";
import {
  cityReaches,
  eachRecord,
  mailCities,
  readGovernments,
  sha256File,
  stateFips,
} from "./lib/census-files.mjs";
import { politeFetcher } from "./lib/polite-request.mjs";
import {
  WASTEWATER_BUILD,
  WASTEWATER_BUILT_SOURCE,
  WASTEWATER_FILES,
  WASTEWATER_SOURCE,
  WASTEWATER_URL,
  WastewaterRecords,
  wastewaterQuarters,
} from "../core/dist/index.js";

const USER_AGENT = "CivicDirectory/1.0 (+https://github.com/open-data-works/open-data-works)";
const PIN = fileURLToPath(new URL("../workers/api/src/data/wastewater-file.json", import.meta.url));

const args = process.argv.slice(2);
const mode = args[0];
const dir = option(args, "dir", undefined);
const out = (line) => process.stdout.write(`${line}\n`);
const fail = (message) => {
  process.stderr.write(`${message}\n`);
  process.exit(2);
};
if (!["download", "build", "store"].includes(mode) || !dir)
  fail("usage: load-wastewater.mjs download|build|store --dir DIR (see the file's header)");
const zip = join(dir, "npdes_downloads.zip");
const built = join(dir, "wastewater.json");
const pinPath = option(args, "pin", PIN);
const fetchedAt = () => JSON.parse(readFileSync(join(dir, "fetched.json"), "utf8")).fetched_at;

if (mode === "download") {
  mkdirSync(dir, { recursive: true });
  const fetched_at = new Date().toISOString().replace(/\.\d+Z$/, "Z");
  const { politeFetch } = politeFetcher(USER_AGENT);
  const res = await politeFetch(WASTEWATER_URL, { timeoutMs: 1_800_000 });
  if (!res.ok || !res.body) fail(`echo.epa.gov answered ${res.status}`);
  await pipeline(Readable.fromWeb(res.body), createWriteStream(zip));
  writeFileSync(join(dir, "fetched.json"), `${JSON.stringify({ fetched_at })}\n`);
  out(`wrote ${zip}: ${statSync(zip).size} bytes`);
}

if (mode === "store") {
  const pin = JSON.parse(readFileSync(pinPath, "utf8"));
  if ((await sha256File(built)) !== pin.sha256)
    fail(
      `${built} is not the file pinned in ${pinPath}: run build, or check out the branch that has its pin`,
    );
  const stored = await archiveFile(args, zip, {
    source: WASTEWATER_SOURCE,
    source_url: WASTEWATER_URL,
    filename: "npdes_downloads.zip",
    sha256: await sha256File(zip),
    bytes: statSync(zip).size,
    fetched_at: fetchedAt(),
    content_type: "application/zip",
  });
  out(
    `${stored.duplicate ? "already stored" : "stored"}: snapshot ${stored.snapshotId} ${stored.r2Key}`,
  );
  const { fetched_at, build, sha256 } = JSON.parse(readFileSync(built, "utf8"));
  if (sha256 !== (await sha256File(zip))) fail(`${built} was not built from ${zip}`);
  const file = await archiveFile(args, built, {
    source: WASTEWATER_BUILT_SOURCE,
    source_url: WASTEWATER_URL,
    filename: basename(pin.r2_key),
    sha256: pin.sha256,
    bytes: pin.bytes,
    fetched_at,
    content_type: "application/json",
    built_from: stored.snapshotId,
    build,
  });
  if (file.r2Key !== pin.r2_key) fail(`stored at ${file.r2Key}, but the pin says ${pin.r2_key}`);
  out(`${file.duplicate ? "already stored" : "stored"}: snapshot ${file.snapshotId} ${file.r2Key}`);
}

/** Reads one file of the zip without unpacking it to disk. */
async function eachOf(file, fn) {
  const child = spawn("unzip", ["-p", zip, file.name], { stdio: ["ignore", "pipe", "inherit"] });
  const ended = new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("close", resolve);
  });
  let n = 0;
  await eachRecord(child.stdout, file.columns, (get) => {
    n++;
    fn(get);
  });
  if ((await ended) !== 0 || !n) fail(`could not read ${file.name} from ${zip}`);
}

if (mode === "build") {
  const govCsv = option(args, "governments", undefined);
  const statesPath = option(args, "states", undefined);
  if (!govCsv || !statesPath) fail("build needs --governments CSV and --states TXT");
  const list = spawnSync("unzip", ["-Zs", "-T", zip], { encoding: "utf8" });
  if (list.status !== 0) fail(`unzip failed (is it installed?): ${list.error ?? list.stderr}`);
  const days = [...list.stdout.matchAll(/ (\d{4})(\d{2})(\d{2})\.\d{6} /g)].map(
    (m) => `${m[1]}-${m[2]}-${m[3]}`,
  );
  const file_date = days.sort().at(-1) ?? fail("the zip has no dated file");
  const quarters = wastewaterQuarters(file_date);
  const records = new WastewaterRecords(quarters);
  const fips = stateFips(statesPath);
  await eachOf(WASTEWATER_FILES.sics, (get) => records.sic(get));
  await eachOf(WASTEWATER_FILES.permits, (get) => records.permit(get));
  await eachOf(WASTEWATER_FILES.facilities, (get) => records.facility(get, fips));
  await eachOf(WASTEWATER_FILES.history, (get) => records.history(get));
  const mail = await mailCities(govCsv);
  const governmentList = (await readGovernments(govCsv, statesPath)).map((g) => ({
    ...g,
    mail_city: mail.get(g.id),
  }));
  const { governments, others, joins, unusedHolders } = records.build(
    governmentList,
    await cityReaches(govCsv, statesPath),
  );
  const meta = {
    source: WASTEWATER_SOURCE,
    source_url: WASTEWATER_URL,
    file_date,
    fetched_at: fetchedAt(),
    sha256: await sha256File(zip),
    build: WASTEWATER_BUILD,
    quarters,
  };
  // One government per line, so a refresh reads as a diff of the governments that changed.
  const lines = (o) =>
    Object.entries(o)
      .map(([id, rows]) => `"${id}":${JSON.stringify(rows)}`)
      .join(",\n");
  writeFileSync(
    built,
    `${JSON.stringify(meta).slice(0, -1)},\n"governments":{\n${lines(governments)}\n},\n"others":{\n${lines(others)}\n}}\n`,
  );
  const sha256 = await sha256File(built);
  const plants = Object.values(governments).flat();
  const unmatched = Object.values(others).flat();
  const over = (rows) => rows.filter((p) => p[3] > 0).length;
  const pin = {
    r2_key: `sources/${WASTEWATER_BUILT_SOURCE}/${meta.fetched_at.slice(0, 10)}/wastewater-${sha256.slice(0, 12)}.json`,
    sha256,
    bytes: statSync(built).size,
    build: WASTEWATER_BUILD,
    source_sha256: meta.sha256,
    counts: {
      governments: Object.keys(governments).length,
      plants: plants.length,
      plants_over_limit: over(plants),
      counties_with_unmatched_permits: Object.keys(others).length,
      unmatched_permits: unmatched.length,
    },
  };
  writeFileSync(pinPath, `${JSON.stringify(pin, null, 2)}\n`);
  const joinsPath = option(args, "joins", undefined);
  if (joinsPath) writeFileSync(joinsPath, joins.map((j) => `${JSON.stringify(j)}\n`).join(""));
  const tally = {};
  for (const { match } of joins) {
    const k = match.how ?? match.reason;
    tally[k] = (tally[k] ?? 0) + 1;
  }
  out(`${joins.length} active sewage permits: ${JSON.stringify(tally)}`);
  out(
    `${Object.keys(governments).length} governments, ${plants.length} plants, ${over(plants)} over a limit at least once, ${quarters[0]} to ${quarters.at(-1)}`,
  );
  out(
    `${Object.keys(others).length} counties with ${unmatched.length} permits not matched to a government`,
  );
  if (unusedHolders.length)
    out(`hand-checked holders that matched nothing: ${unusedHolders.join("; ")}`);
}
