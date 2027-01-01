#!/usr/bin/env node
// Transit that a city, town or county runs (National Transit Database, Federal Transit
// Administration) → the file the api ships for the "Public transit" card.
//
//   node scripts/load-transit.mjs download --dir DIR
//   node scripts/load-transit.mjs build --dir DIR --governments General_Purpose.csv \
//        --states national_place_by_county2020.txt [--joins joins.jsonl] [--out FILE]
//   ADMIN_SECRET=... node scripts/load-transit.mjs store --dir DIR     (raw files → R2, two rows)
//
// download: two CSV files from data.transportation.gov (public domain, no key), robots.txt read
// first. The site is often busy (503): run it again later. store: after the api is deployed with this
// source. For a new year change TRANSIT_YEAR and TRANSIT_YEARS (core/src/city-transit.ts) and read the
// joins file: every agency with the government it was given, or why it got none.
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  TRANSIT_COLUMNS,
  TRANSIT_FILES,
  TRANSIT_SOURCE,
  TRANSIT_YEAR,
  buildTransit,
  parseTransit,
} from "../core/dist/index.js";
import { option } from "./lib/admin.mjs";
import { archiveFile } from "./lib/archive-upload.mjs";
import { cityReaches, eachRecord, readGovernments, sha256File } from "./lib/census-files.mjs";
import { politeFetcher } from "./lib/polite-request.mjs";

const BUNDLE = fileURLToPath(new URL("../workers/api/src/data/city-transit.json", import.meta.url));
const args = process.argv.slice(2);
const mode = args[0];
const dir = option(args, "dir", undefined);
const out = (line) => process.stdout.write(`${line}\n`);
const fail = (message) => {
  process.stderr.write(`${message}\n`);
  process.exit(2);
};
if (!["download", "build", "store"].includes(mode) || !dir)
  fail("usage: load-transit.mjs download|build|store --dir DIR (see the file's header)");

const files = Object.entries(TRANSIT_FILES).map(([filename, url]) => ({
  filename,
  url,
  path: join(dir, filename),
}));
const fetchedAt = () => JSON.parse(readFileSync(join(dir, "fetched.json"), "utf8")).fetched_at;

if (mode === "download") {
  mkdirSync(dir, { recursive: true });
  const fetched_at = new Date().toISOString().replace(/\.\d+Z$/, "Z");
  const { politeFetch } = politeFetcher();
  for (const f of files) {
    const res = await politeFetch(f.url, { timeoutMs: 300_000 });
    if (!res.ok) fail(`data.transportation.gov answered ${res.status} for ${f.filename}`);
    writeFileSync(f.path, Buffer.from(await res.arrayBuffer()));
    out(`wrote ${f.path}: ${statSync(f.path).size} bytes`);
  }
  writeFileSync(join(dir, "fetched.json"), `${JSON.stringify({ fetched_at })}\n`);
}

if (mode === "store")
  for (const f of files) {
    const stored = await archiveFile(args, f.path, {
      source: TRANSIT_SOURCE,
      source_url: f.url,
      filename: f.filename,
      sha256: await sha256File(f.path),
      bytes: statSync(f.path).size,
      fetched_at: fetchedAt(),
      content_type: "text/csv",
    });
    out(
      `${stored.duplicate ? "already stored" : "stored"}: snapshot ${stored.snapshotId} ${stored.r2Key}`,
    );
  }

async function rows({ path, url, filename }, columns) {
  const all = [];
  await eachRecord(path, columns, (get) =>
    all.push(Object.fromEntries(columns.map((c) => [c, get(c)]))),
  );
  if (all.length >= Number(new URL(url).searchParams.get("$limit")))
    fail(`${filename} is cut at its row limit: raise it in TRANSIT_FILES`);
  return all;
}

if (mode === "build") {
  const govCsv = option(args, "governments", undefined);
  const statesPath = option(args, "states", undefined);
  if (!govCsv || !statesPath) fail("build needs --governments CSV and --states TXT");
  // The county a government is listed in, and the others its city reaches into, by name.
  const listed = await readGovernments(govCsv, statesPath);
  const [home, names] = [new Map(), new Map()];
  await eachRecord(govCsv, ["CENSUS_ID_PID6", "COUNTY_AREA_NAME"], (get) =>
    home.set(get("CENSUS_ID_PID6").padStart(6, "0"), get("COUNTY_AREA_NAME")),
  );
  for (const g of listed) names.set(g.fips_state + g.fips_county, home.get(g.id));
  const reaches = await cityReaches(govCsv, statesPath);
  const governments = listed.map((g) => ({
    ...g,
    counties: [home.get(g.id), ...(reaches.get(g.id) ?? []).map((c) => names.get(c))].filter(
      Boolean,
    ),
  }));
  const agencies = parseTransit(
    await rows(files[0], TRANSIT_COLUMNS.metrics),
    await rows(files[1], TRANSIT_COLUMNS.totals),
  );
  const built = buildTransit(agencies, governments);
  const meta = {
    source: TRANSIT_SOURCE,
    year: TRANSIT_YEAR,
    fetched_at: fetchedAt(),
    files: await Promise.all(
      files.map(async (f) => ({
        filename: f.filename,
        source_url: f.url,
        sha256: await sha256File(f.path),
      })),
    ),
  };
  // One government per line, so a refresh reads as a diff of the governments that changed.
  const lines = Object.entries(built.governments).map(([id, t]) => `"${id}":${JSON.stringify(t)}`);
  writeFileSync(
    option(args, "out", BUNDLE),
    `${JSON.stringify(meta).slice(0, -1)},\n"governments":{\n${lines.join(",\n")}\n}}\n`,
  );
  const joinsPath = option(args, "joins", undefined);
  if (joinsPath)
    writeFileSync(joinsPath, built.joins.map((j) => `${JSON.stringify(j)}\n`).join(""));
  const missed = built.joins.filter((j) => !j.match.government_id);
  out(`${built.joins.length - missed.length} of ${built.joins.length} agencies matched`);
  out(
    `${lines.length} governments; not matched: ${JSON.stringify(
      missed.reduce((n, j) => ({ ...n, [j.match.reason]: (n[j.match.reason] ?? 0) + 1 }), {}),
    )}`,
  );
}
