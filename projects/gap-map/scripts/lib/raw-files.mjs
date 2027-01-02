// Files downloaded once a year for a card (load-state-files.mjs, load-census-pensions.mjs): fetched
// politely into one folder with a manifest (address, time, sha256), read back only when unchanged, and
// stored in R2 beside the every-column file built from each.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { extname, join } from "node:path";
import { archiveFile } from "./archive-upload.mjs";
import { createPoliteFetcher } from "./polite-fetch.mjs";
import { XLSX_MEMBERS, parseCsv, readXlsxSheet, xlsxSheetMembers } from "../../core/dist/index.js";

const CONTENT_TYPES = {
  ".csv": "text/csv",
  ".dsv": "text/plain",
  ".txt": "text/plain",
  ".pdf": "application/pdf",
  ".zip": "application/zip",
  ".xls": "application/vnd.ms-excel",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
};

export const out = (line) => process.stdout.write(`${line}\n`);
export const fail = (message) => {
  process.stderr.write(`${message}\n`);
  process.exit(2);
};
const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");

/** `files`: {file, url}; `looksRight(name, bytes)`: whether a download is that kind of file. */
export function rawFiles({ args, raw, files, maxBytes, looksRight }) {
  const manifestPath = join(raw, "files.json");
  const manifest = existsSync(manifestPath) ? JSON.parse(readFileSync(manifestPath, "utf8")) : {};

  /** A file's bytes, checked against what was downloaded. */
  function read({ file }) {
    const had = manifest[file];
    if (!had) fail(`${file} is not in ${manifestPath}: run download first`);
    const buf = readFileSync(join(raw, file));
    if (sha256(buf) !== had.sha256) fail(`${file} is not the file that was downloaded`);
    return buf;
  }

  async function download() {
    mkdirSync(raw, { recursive: true });
    // A host that refused us stays refused on the next run too.
    const stopsPath = join(raw, "stopped-hosts.json");
    const { politeFetch, stoppedHosts } = createPoliteFetcher({
      maxBytes,
      stopOnRefusal: true,
      stopped: existsSync(stopsPath) ? JSON.parse(readFileSync(stopsPath, "utf8")) : {},
    });
    let missing = 0;
    for (const { file, url } of files) {
      if (manifest[file] && existsSync(join(raw, file))) continue;
      const r = await politeFetch(url);
      writeFileSync(stopsPath, `${JSON.stringify(stoppedHosts(), null, 2)}\n`);
      const outcome =
        r.outcome === "fetched" && !looksRight(file, r.body) ? "not that file" : r.outcome;
      if (outcome !== "fetched") {
        missing++;
        out(`${file}: not fetched (${outcome})`);
        continue;
      }
      writeFileSync(join(raw, file), r.body);
      manifest[file] = {
        source_url: url,
        fetched_at: r.fetchedAt.replace(/\.\d+Z$/, "Z"),
        sha256: sha256(r.body),
      };
      writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
      out(`${file}: ${r.body.length} bytes`);
    }
    if (missing) fail(`${missing} files missing; a build needs every one`);
  }

  /** Each raw file byte for byte, then the every-column file built from it (none for a document). */
  async function store({ source, rowsSource, build, rowsDir, rowsFile }) {
    for (const f of files) {
      const bytes = read(f).length;
      const stored = await archiveFile(args, join(raw, f.file), {
        source,
        ...manifest[f.file],
        filename: f.file,
        bytes,
        content_type: CONTENT_TYPES[extname(f.file)],
      });
      out(
        `${f.file}: ${stored.duplicate ? "already stored" : "stored"}, snapshot ${stored.snapshotId}`,
      );
      const name = rowsFile(f);
      if (!name) continue;
      const path = join(rowsDir, name);
      const built = readFileSync(path);
      const about = JSON.parse(built.subarray(0, built.indexOf(10)).toString("utf8"));
      if (about.raw.sha256 !== manifest[f.file].sha256)
        fail(`${path} was not built from ${f.file}`);
      const rows = await archiveFile(args, path, {
        source: rowsSource,
        source_url: manifest[f.file].source_url,
        fetched_at: manifest[f.file].fetched_at,
        filename: name,
        sha256: sha256(built),
        bytes: built.length,
        content_type: "application/jsonl",
        built_from: stored.snapshotId,
        build,
      });
      out(
        `  every column: ${rows.duplicate ? "already stored" : "stored"}, snapshot ${rows.snapshotId}`,
      );
    }
  }
  return { manifest, read, download, store };
}

/** One member of a zip as text; no name: the only one it holds. Throws when it is not there. */
export const unzip = (path, name) =>
  execFileSync("unzip", ["-p", path, ...(name ? [name] : [])], {
    encoding: "utf8",
    maxBuffer: 512 * 1024 * 1024,
    stdio: ["ignore", "pipe", "ignore"],
  });

/** Every sheet of a workbook as plain values, by name. */
export function sheetsOf(path) {
  // A workbook without styles or shared texts has no such member.
  const member = (name) => {
    try {
      return unzip(path, name);
    } catch {
      return "";
    }
  };
  const [shared, styles] = [member(XLSX_MEMBERS.sharedStrings), member(XLSX_MEMBERS.styles)];
  return new Map(
    xlsxSheetMembers(member(XLSX_MEMBERS.workbook), member(XLSX_MEMBERS.rels)).map((s) => [
      s.name,
      Array.from(readXlsxSheet(s.name, member(s.member), shared, styles).rows, (r) =>
        Array.from(r ?? [], (c) => c?.value ?? null),
      ),
    ]),
  );
}

/** Census's list of active counties, cities, towns and townships (the GUS sheet saved as CSV). */
export function readGovernments(path) {
  const types = { 1: "county", 2: "municipal", 3: "township" };
  const [head, ...rows] = parseCsv(readFileSync(path, "utf8").replace(/^\uFEFF/, ""));
  const at = (name) => {
    const i = head.indexOf(name);
    if (i < 0) fail(`${path} has no ${name} column`);
    return i;
  };
  const unit = head.indexOf("CENSUS_ID_GIDID"); // only the Census pension files need it
  const [id, name, type, fs, fc, fp, county, active] = [
    "CENSUS_ID_PID6",
    "UNIT_NAME",
    "UNIT_TYPE",
    "FIPS_STATE",
    "FIPS_COUNTY",
    "FIPS_PLACE",
    "COUNTY_AREA_NAME",
    "IS_ACTIVE",
  ].map(at);
  return rows
    .filter((r) => r[active] === "Y" && types[r[type]?.[0]])
    .map((r) => ({
      id: r[id].padStart(6, "0"),
      /** The first 9 digits of Census's 14-digit id: state, type, county and unit. */
      unit_id: r[unit]?.slice(0, 9),
      name: r[name],
      gov_type: types[r[type][0]],
      fips_state: r[fs],
      fips_county: r[fc],
      fips_place: r[fp],
      county_name: r[county],
    }));
}
