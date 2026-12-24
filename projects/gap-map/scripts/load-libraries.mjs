#!/usr/bin/env node
// Public libraries run by a city, town or county, from the Public Libraries Survey
// (core/src/libraries.ts). A new year comes about once a year, in summer:
//
//   node projects/gap-map/scripts/load-libraries.mjs download --dir DIR
//       fetches the survey's CSV files (public domain, no key, 20 MB) and writes DIR/*.zip and
//       DIR/fetched.json.
//   node projects/gap-map/scripts/load-libraries.mjs build --dir DIR --governments CSV --states TXT
//       [--out FILE] [--joins FILE]
//       matches the libraries to governments and writes workers/api/src/data/libraries.json (the
//       page reads it; no D1 table). Nothing is posted. --governments is the Census GUS "General
//       Purpose" sheet saved as CSV. --states is Census's national_place_by_county2020.txt. --joins
//       lists every library with its government, or why it has none.
//   ADMIN_SECRET=proxy-injected node projects/gap-map/scripts/load-libraries.mjs store --dir DIR
//       stores the zip byte for byte in R2 and registers it in source_snapshots (source imls_pls).
//       The api must already be deployed with that source.
//
// For a new year, change LIBRARY_FILE and LIBRARY_YEAR. Use the first file of a year that has the
// imputation flags (its name ends in "i"): without the flags an estimate looks like a report.
//
// Needs the `unzip` command and the built core (pnpm turbo build --filter=@gap-map/core).
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import {
  LIBRARY_COLUMNS,
  LIBRARY_FILE,
  LIBRARY_SOURCE,
  LIBRARY_YEAR,
  buildLibraries,
  parseLibraryRow,
} from "../core/dist/index.js";
import { option } from "./lib/admin.mjs";
import { archiveFile } from "./lib/archive-upload.mjs";
import { eachRecord, placesAndPeople, readGovernments, sha256File } from "./lib/census-files.mjs";
import { politeFetcher } from "./lib/polite-request.mjs";

const BUNDLE = fileURLToPath(new URL("../workers/api/src/data/libraries.json", import.meta.url));

const args = process.argv.slice(2);
const mode = args[0];
const dir = option(args, "dir", undefined);
const out = (line) => process.stdout.write(`${line}\n`);
const fail = (message) => {
  process.stderr.write(`${message}\n`);
  process.exit(2);
};
if (!["download", "build", "store"].includes(mode) || !dir)
  fail("usage: load-libraries.mjs download|build|store --dir DIR (see the file's header)");

const filename = basename(LIBRARY_FILE.url);
const path = join(dir, filename);
const fetchedAt = () => JSON.parse(readFileSync(join(dir, "fetched.json"), "utf8")).fetched_at;

if (mode === "download") {
  mkdirSync(dir, { recursive: true });
  const fetched_at = new Date().toISOString().replace(/\.\d+Z$/, "Z");
  const { politeFetch } = politeFetcher();
  const res = await politeFetch(LIBRARY_FILE.url, { timeoutMs: 300_000 });
  if (!res.ok) fail(`www.imls.gov answered ${res.status} for ${filename}`);
  writeFileSync(path, Buffer.from(await res.arrayBuffer()));
  out(`wrote ${path}: ${statSync(path).size} bytes`);
  writeFileSync(join(dir, "fetched.json"), `${JSON.stringify({ fetched_at })}\n`);
}

if (mode === "store") {
  const stored = await archiveFile(args, path, {
    source: LIBRARY_SOURCE,
    source_url: LIBRARY_FILE.url,
    filename,
    sha256: await sha256File(path),
    bytes: statSync(path).size,
    fetched_at: fetchedAt(),
    content_type: "application/zip",
  });
  out(
    `${stored.duplicate ? "already stored" : "stored"}: snapshot ${stored.snapshotId} ${stored.r2Key}`,
  );
}

if (mode === "build") {
  const govCsv = option(args, "governments", undefined);
  const statesPath = option(args, "states", undefined);
  if (!govCsv || !statesPath) fail("build needs --governments CSV and --states TXT");
  const more = await placesAndPeople(govCsv);
  const counties = new Map();
  await eachRecord(govCsv, ["CENSUS_ID_PID6", "COUNTY_AREA_NAME"], (get) =>
    counties.set(get("CENSUS_ID_PID6").padStart(6, "0"), get("COUNTY_AREA_NAME")),
  );
  const governments = (await readGovernments(govCsv, statesPath)).map((g) => ({
    ...g,
    ...more.get(g.id),
    county: counties.get(g.id) ?? "",
  }));
  const csv = spawnSync("unzip", ["-p", path, LIBRARY_FILE.member], { maxBuffer: 1024 ** 3 });
  if (csv.status !== 0)
    fail(`could not read ${LIBRARY_FILE.member} from ${path}: ${csv.error ?? csv.stderr}`);
  const rows = [];
  // The file is in the Windows alphabet, not UTF-8: "CAÑON CITY".
  const text = new TextDecoder("windows-1252").decode(csv.stdout);
  await eachRecord(Readable.from([text]), LIBRARY_COLUMNS, (get) =>
    rows.push(parseLibraryRow(get)),
  );
  const built = buildLibraries(rows, governments);
  const meta = {
    source: LIBRARY_SOURCE,
    source_url: LIBRARY_FILE.url,
    year: LIBRARY_YEAR,
    fetched_at: fetchedAt(),
    files: [{ filename, sha256: await sha256File(path) }],
  };
  // One government per line, so a refresh reads as a diff of the governments that changed.
  const lines = Object.entries(built.governments).map(([id, l]) => `"${id}":${JSON.stringify(l)}`);
  writeFileSync(
    option(args, "out", BUNDLE),
    `${JSON.stringify(meta).slice(0, -1)},\n"governments":{\n${lines.join(",\n")}\n}}\n`,
  );
  const joinsPath = option(args, "joins", undefined);
  if (joinsPath)
    writeFileSync(joinsPath, built.joins.map((j) => `${JSON.stringify(j)}\n`).join(""));
  const missed = built.joins.filter((j) => !j.match.government_id);
  out(`${built.joins.length - missed.length} of ${built.joins.length} libraries matched`);
  out(
    `${lines.length} governments; not matched: ${JSON.stringify(
      missed.reduce((n, j) => ({ ...n, [j.match.reason]: (n[j.match.reason] ?? 0) + 1 }), {}),
    )}`,
  );
}
