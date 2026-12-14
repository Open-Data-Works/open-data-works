#!/usr/bin/env node
// Writes the release files: one row per government with its website and where each civic
// essential lives on it, as CSV and Parquet, plus manifest.json (columns, counts, warnings, and
// each file's bytes and sha256) and README-DIRECTORY.md (what each directory_status means, the
// standard search, and counts by status on the site's headline base and rule). Read-only: it pages GET /admin/export/page and writes files to
// a local folder. It publishes nothing; releasing is a separate, human step
// (docs/release-checklist.md).
//
//   ADMIN_SECRET=proxy-injected node projects/gap-map/scripts/export-release.mjs \
//     --version 2026.12-preview [--out export/release] [--expect N] [--api URL]
//
// --expect N: fail unless the export holds exactly N governments (SELECT COUNT(*) FROM
// governments), a guard against a page loop that stopped early.
// Requires core's build (pnpm turbo build --filter=@gap-map/core).
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parquetReadObjects } from "hyparquet";
import { parquetWriteBuffer } from "hyparquet-writer";
import {
  RELEASE_COLUMNS,
  RELEASE_PAGE_MAX,
  ReleaseExportError,
  buildReleaseManifest,
  emptyWarnings,
  mergeReleaseRows,
  releaseColumnType,
  renderDirectoryReadme,
  toReleaseCsv,
} from "../core/dist/index.js";
import { adminClient, option } from "./lib/admin.mjs";
import { withRetry } from "./lib/retry.mjs";

const args = process.argv.slice(2);
const version = option(args, "version", "");
const out = option(args, "out", "export/release");
const expectArg = option(args, "expect", undefined);
const expect = expectArg === undefined ? undefined : Number(expectArg);
if (!/^[0-9A-Za-z][0-9A-Za-z.\-]*$/.test(version) || (expect !== undefined && !(expect >= 1))) {
  process.stderr.write(
    "usage: export-release.mjs --version VERSION [--out DIR] [--expect N] [--api URL]\n",
  );
  process.exit(2);
}

const BASE = "odw-governments";
const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");

try {
  const call = adminClient(args);
  const pages = [];
  const warnings = emptyWarnings();
  for (let after = ""; ; ) {
    const q = new URLSearchParams({ after, limit: String(RELEASE_PAGE_MAX) });
    const page = await withRetry(`export page after "${after}"`, () =>
      call("GET", `/admin/export/page?${q}`),
    );
    pages.push(page.rows);
    warnings.found_not_accepted.push(...page.warnings.found_not_accepted);
    warnings.essential_found_without_location.push(
      ...page.warnings.essential_found_without_location,
    );
    process.stderr.write(`page ${pages.length}: ${page.rows.length} rows\n`);
    if (page.next_after === null) break;
    if (page.next_after <= after) throw new ReleaseExportError("page cursor did not advance");
    after = page.next_after;
  }
  const rows = mergeReleaseRows(pages);
  if (expect !== undefined && rows.length !== expect)
    throw new ReleaseExportError(`expected ${expect} governments, the export holds ${rows.length}`);

  const csv = Buffer.from(toReleaseCsv(rows), "utf8");
  const parquet = Buffer.from(
    parquetWriteBuffer({
      columnData: RELEASE_COLUMNS.map((name) => ({
        name,
        data: rows.map((r) => r[name]),
        type: releaseColumnType(name) === "integer" ? "INT32" : "STRING",
      })),
    }),
  );
  // Read the Parquet back: same row count and the same values as the CSV's source rows.
  const back = await parquetReadObjects({
    file: parquet.buffer.slice(parquet.byteOffset, parquet.byteOffset + parquet.byteLength),
  });
  if (back.length !== rows.length)
    throw new ReleaseExportError(`parquet read back ${back.length} rows, wrote ${rows.length}`);
  back.forEach((b, i) => {
    for (const c of RELEASE_COLUMNS)
      if ((b[c] ?? null) !== rows[i][c])
        throw new ReleaseExportError(`parquet row ${i + 1} column ${c} did not round-trip`);
  });

  mkdirSync(out, { recursive: true });
  const files = [
    { name: `${BASE}.csv`, buf: csv },
    { name: `${BASE}.parquet`, buf: parquet },
  ];
  for (const f of files) writeFileSync(join(out, f.name), f.buf);
  const manifest = buildReleaseManifest({
    version,
    generatedAt: new Date().toISOString(),
    rows,
    files: files.map((f) => ({
      name: f.name,
      bytes: f.buf.length,
      // Hash what is on disk, not the buffer, so the manifest vouches for the written file.
      sha256: sha256(readFileSync(join(out, f.name))),
    })),
    warnings,
  });
  writeFileSync(join(out, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  // The readme every release carries (rulings/directory-not-found v2, section 6). No blind check
  // is cited until one is recorded; the readme says so.
  writeFileSync(
    join(out, "README-DIRECTORY.md"),
    renderDirectoryReadme({
      version,
      generatedAt: manifest.generated_at,
      counts: manifest.counts,
      coverage: manifest.coverage,
    }),
  );
  // Add the directory to the v1 manifest next to the meetings-index tables, when export-v1.mjs
  // wrote one into the same folder (it rewrites that file, so run this after it).
  const v1Path = join(out, "manifest-v1.json");
  if (existsSync(v1Path)) {
    const v1 = JSON.parse(readFileSync(v1Path, "utf8"));
    const entry = {
      table: "governments",
      rows: rows.length,
      governments: rows.length,
      generated_at: manifest.generated_at,
      coverage: manifest.coverage,
      files: manifest.files.map(({ name, bytes, sha256 }) => ({ name, bytes, sha256 })),
    };
    v1.tables = [...v1.tables.filter((t) => t.table !== "governments"), entry];
    writeFileSync(v1Path, `${JSON.stringify(v1, null, 2)}\n`);
  } else {
    process.stderr.write(
      `note: ${v1Path} not found, so the directory was not added to it; run export-v1.mjs into ${out} first\n`,
    );
  }
  for (const [k, ids] of Object.entries(warnings))
    if (ids.length)
      process.stderr.write(
        `warning: ${ids.length} ${k}: ${ids.slice(0, 20).join(", ")}${ids.length > 20 ? ", …" : ""}\n`,
      );
  process.stdout.write(
    `${JSON.stringify({ out, version, pages: pages.length, ...manifest.counts, files: manifest.files })}\n`,
  );
} catch (err) {
  process.stderr.write(`export failed: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
}
