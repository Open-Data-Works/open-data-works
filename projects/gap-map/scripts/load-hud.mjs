#!/usr/bin/env node
// HUD's community grants set aside by formula (core/src/hud-allocations.ts), once a year:
//
//   node projects/gap-map/scripts/load-hud.mjs download --dir DIR
//       fetches the year's file (public domain, no key, 120 KB) and writes DIR/fetched.json.
//   node projects/gap-map/scripts/load-hud.mjs build --dir DIR --governments CSV --states TXT
//       [--out FILE] [--joins FILE]
//       matches the grantees to governments and writes workers/api/src/data/hud-allocations.json (the
//       page reads it; no D1 table). Nothing is posted. --governments is the Census GUS "General
//       Purpose" sheet saved as CSV. --states is Census's national_place_by_county2020.txt. --joins
//       lists every grantee with its government, or why not: read the unmatched ones before a release.
//   ADMIN_SECRET=proxy-injected node projects/gap-map/scripts/load-hud.mjs store --dir DIR
//       stores the file byte for byte in R2 and registers it in source_snapshots (source
//       hud_cpd_formula). The api must already be deployed with that source.
//
// For a new year, change HUD_YEAR, HUD_FILE_URL and HUD_PAGE_URL.
// Needs the `unzip` command and the built core (pnpm turbo build --filter=@gap-map/core).
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  HUD_FILE_URL,
  HUD_SOURCE,
  HUD_YEAR,
  XLSX_MEMBERS,
  buildHud,
  parseHudRows,
  readXlsxSheet,
  xlsxSheetMembers,
} from "../core/dist/index.js";
import { option } from "./lib/admin.mjs";
import { archiveFile } from "./lib/archive-upload.mjs";
import { placesAndPeople, readGovernments, sha256File } from "./lib/census-files.mjs";
import { politeFetcher } from "./lib/polite-request.mjs";

const BUNDLE = fileURLToPath(
  new URL("../workers/api/src/data/hud-allocations.json", import.meta.url),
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
  fail("usage: load-hud.mjs download|build|store --dir DIR (see the file's header)");

const filename = basename(HUD_FILE_URL);
const path = join(dir, filename);
const fetchedAt = () => JSON.parse(readFileSync(join(dir, "fetched.json"), "utf8")).fetched_at;

if (mode === "download") {
  mkdirSync(dir, { recursive: true });
  const fetched_at = new Date().toISOString().replace(/\.\d+Z$/, "Z");
  const { politeFetch } = politeFetcher();
  const res = await politeFetch(HUD_FILE_URL, { timeoutMs: 120_000 });
  if (!res.ok) fail(`www.hud.gov answered ${res.status} for ${filename}`);
  writeFileSync(path, Buffer.from(await res.arrayBuffer()));
  out(`wrote ${path}: ${statSync(path).size} bytes`);
  writeFileSync(join(dir, "fetched.json"), `${JSON.stringify({ fetched_at })}\n`);
}

if (mode === "store") {
  const stored = await archiveFile(args, path, {
    source: HUD_SOURCE,
    source_url: HUD_FILE_URL,
    filename,
    sha256: await sha256File(path),
    bytes: statSync(path).size,
    fetched_at: fetchedAt(),
    content_type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
  out(
    `${stored.duplicate ? "already stored" : "stored"}: snapshot ${stored.snapshotId} ${stored.r2Key}`,
  );
}

function readRows() {
  const member = (name) => {
    const r = spawnSync("unzip", ["-p", path, name], { maxBuffer: 64 * 1024 ** 2 });
    if (r.status !== 0) fail(`could not read ${name} from ${path}: ${r.error ?? r.stderr}`);
    return r.stdout.toString("utf8");
  };
  const sheets = xlsxSheetMembers(member(XLSX_MEMBERS.workbook), member(XLSX_MEMBERS.rels));
  if (sheets.length !== 1) fail(`the file has ${sheets.length} sheets, not one`);
  const sheet = readXlsxSheet(
    sheets[0].name,
    member(sheets[0].member),
    member(XLSX_MEMBERS.sharedStrings),
    member(XLSX_MEMBERS.styles),
  );
  return parseHudRows(
    Array.from(sheet.rows, (r) => Array.from(r ?? [], (cell) => cell?.value ?? null)),
  );
}

if (mode === "build") {
  const govCsv = option(args, "governments", undefined);
  const statesPath = option(args, "states", undefined);
  if (!govCsv || !statesPath) fail("build needs --governments CSV and --states TXT");
  const more = await placesAndPeople(govCsv);
  const governments = (await readGovernments(govCsv, statesPath)).map((g) => ({
    ...g,
    ...more.get(g.id),
  }));
  const built = buildHud(readRows(), governments);
  const meta = {
    source: HUD_SOURCE,
    source_url: HUD_FILE_URL,
    fiscal_year: HUD_YEAR,
    fetched_at: fetchedAt(),
    sha256: await sha256File(path),
  };
  // One government per line, so a refresh reads as a diff of the governments that changed.
  const lines = Object.entries(built.governments).map(([id, h]) => `"${id}":${JSON.stringify(h)}`);
  writeFileSync(
    option(args, "out", BUNDLE),
    `${JSON.stringify(meta).slice(0, -1)},\n"governments":{\n${lines.join(",\n")}\n}}\n`,
  );
  const joinsPath = option(args, "joins", undefined);
  if (joinsPath)
    writeFileSync(joinsPath, built.joins.map((j) => `${JSON.stringify(j)}\n`).join(""));
  const missed = built.joins.filter((j) => !j.match.government_id);
  out(`${built.joins.length - missed.length} of ${built.joins.length} grantees matched`);
  out(
    `${lines.length} governments; not matched: ${JSON.stringify(
      missed.reduce((n, j) => ({ ...n, [j.match.reason]: (n[j.match.reason] ?? 0) + 1 }), {}),
    )}`,
  );
}
