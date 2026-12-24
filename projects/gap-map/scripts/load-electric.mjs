#!/usr/bin/env node
// City-owned electric utilities (form EIA-861, U.S. Energy Information Administration) → the file the
// api ships for the "Electric utility" card.
//
//   node scripts/load-electric.mjs download --dir DIR
//   node scripts/load-electric.mjs build --dir DIR --governments General_Purpose.csv \
//        --states national_place_by_county2020.txt [--joins joins.jsonl] [--out FILE]
//   ADMIN_SECRET=... node scripts/load-electric.mjs store --dir DIR     (raw zip → R2, one row)
//
// download: one zip, no key, robots.txt read first. build: reads four sheets from it. store: after the
// api is deployed with this source. For a new year change ELECTRIC_YEAR (core/src/city-electric.ts) and
// read the joins file: every utility with the government it was given, or why it got none.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  ELECTRIC_FILE_URL,
  ELECTRIC_SOURCE,
  ELECTRIC_YEAR,
  XLSX_MEMBERS,
  buildElectric,
  parseElectric,
  readXlsxSheet,
  xlsxSheetMembers,
} from "../core/dist/index.js";
import { option } from "./lib/admin.mjs";
import { archiveFile } from "./lib/archive-upload.mjs";
import { cityReaches, eachRecord, readGovernments, sha256File } from "./lib/census-files.mjs";
import { politeFetcher } from "./lib/polite-request.mjs";

const BUNDLE = fileURLToPath(
  new URL("../workers/api/src/data/city-electric.json", import.meta.url),
);
const args = process.argv.slice(2);
const mode = args[0];
const dir = option(args, "dir", undefined);
const out = (line) => process.stdout.write(`${line}\n`);
const fail = (message) => {
  process.stderr.write(`${message}\n`);
  process.exit(2);
};
if (!["download", "build", "store"].includes(mode) || !dir)
  fail("usage: load-electric.mjs download|build|store --dir DIR (see the file's header)");

const filename = basename(ELECTRIC_FILE_URL);
const path = join(dir, filename);
const fetchedAt = () => JSON.parse(readFileSync(join(dir, "fetched.json"), "utf8")).fetched_at;

if (mode === "download") {
  mkdirSync(dir, { recursive: true });
  const fetched_at = new Date().toISOString().replace(/\.\d+Z$/, "Z");
  const { politeFetch } = politeFetcher();
  const res = await politeFetch(ELECTRIC_FILE_URL, { timeoutMs: 300_000 });
  if (!res.ok) fail(`www.eia.gov answered ${res.status} for ${filename}`);
  writeFileSync(path, Buffer.from(await res.arrayBuffer()));
  out(`wrote ${path}: ${statSync(path).size} bytes`);
  writeFileSync(join(dir, "fetched.json"), `${JSON.stringify({ fetched_at })}\n`);
}

if (mode === "store") {
  const stored = await archiveFile(args, path, {
    source: ELECTRIC_SOURCE,
    source_url: ELECTRIC_FILE_URL,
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

const unzip = (file, member) => {
  const r = spawnSync("unzip", ["-p", file, member], { maxBuffer: 256 * 1024 ** 2 });
  if (r.status !== 0) fail(`could not read ${member} from ${file}: ${r.error ?? r.stderr}`);
  return r.stdout;
};

/** The first `count` sheets of one workbook in the zip, as rows of plain values. */
function sheets(tmp, book, count = 1) {
  const file = join(tmp, book);
  writeFileSync(file, unzip(path, book));
  const part = (name) => unzip(file, name).toString("utf8");
  const [strings, styles] = [part(XLSX_MEMBERS.sharedStrings), part(XLSX_MEMBERS.styles)];
  return xlsxSheetMembers(part(XLSX_MEMBERS.workbook), part(XLSX_MEMBERS.rels))
    .slice(0, count)
    .map((s) =>
      Array.from(readXlsxSheet(s.name, part(s.member), strings, styles).rows, (r) =>
        Array.from(r ?? [], (cell) => cell?.value ?? null),
      ),
    );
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
  const tmp = mkdtempSync(join(tmpdir(), "eia861-"));
  const read = (name, count) => sheets(tmp, `${name}_${ELECTRIC_YEAR}.xlsx`, count);
  const utilities = parseElectric({
    sales: read("Sales_Ult_Cust")[0],
    short: read("Short_Form")[0],
    counties: read("Service_Territory")[0],
    reliability: read("Reliability")[0],
  });
  rmSync(tmp, { recursive: true });
  const built = buildElectric(utilities, governments);
  const meta = {
    source: ELECTRIC_SOURCE,
    source_url: ELECTRIC_FILE_URL,
    year: ELECTRIC_YEAR,
    fetched_at: fetchedAt(),
    sha256: await sha256File(path),
  };
  // One government per line, so a refresh reads as a diff of the governments that changed.
  const lines = Object.entries(built.governments).map(([id, u]) => `"${id}":${JSON.stringify(u)}`);
  writeFileSync(
    option(args, "out", BUNDLE),
    `${JSON.stringify(meta).slice(0, -1)},\n"governments":{\n${lines.join(",\n")}\n}}\n`,
  );
  const joinsPath = option(args, "joins", undefined);
  if (joinsPath)
    writeFileSync(joinsPath, built.joins.map((j) => `${JSON.stringify(j)}\n`).join(""));
  const missed = built.joins.filter((j) => !j.match.government_id);
  out(`${built.joins.length - missed.length} of ${built.joins.length} utilities matched`);
  out(
    `${lines.length} governments; not matched: ${JSON.stringify(
      missed.reduce((n, j) => ({ ...n, [j.match.reason]: (n[j.match.reason] ?? 0) + 1 }), {}),
    )}`,
  );
}
