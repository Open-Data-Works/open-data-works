#!/usr/bin/env node
// Writes the v1 meetings-index files (release/v1/DATA-DICTIONARY.md describes them): for each
// table, <file>.csv and <file>.parquet with only the rows that pass the api's own gates
// (core/src/release-v1.ts), plus manifest-v1.json (rows, governments, bytes, sha256). The
// directory file (odw-governments) is written by export-release.mjs.
//
// Read-only and local: it pages the api's admin reads and writes files to a local folder. It
// creates no bucket, uploads nothing and makes nothing public; releasing is a human step
// (docs/release-checklist.md).
//
//   ADMIN_SECRET=proxy-injected node projects/gap-map/scripts/export-v1.mjs \
//     [--dry-run] [--out export/v1] [--tables meetings,meeting_pages,agenda_items,agenda_item_votes]
//     [--api URL]
//
// Sources:   meetings, agenda_items, agenda_item_votes  GET /admin/export-v1/page (and /count)
//            meeting_pages                              GET /admin/meetings/extractions?with_links=1
//                                                       (each state, publishable rows only)
//
// Resumable: each table's rows go to <out>/<file>.jsonl.part in batches, and after every batch
// <out>/<file>.state.json records the cursor and the part file's length. Run the same command
// again after a stop: the part file is cut back to the recorded length (a half-written batch is
// dropped) and the export goes on from the cursor. A finished table is not exported again; delete
// its state file to redo it.
//
// --dry-run: writes nothing. Reports, per table, the rows and governments that pass the gate and
// the estimated CSV and Parquet sizes (from a sample of rows, scaled).
// Requires core's build (pnpm turbo build --filter=@gap-map/core).
import { createHash } from "node:crypto";
import {
  closeSync,
  existsSync,
  fstatSync,
  ftruncateSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";
import { parquetReadObjects } from "hyparquet";
import { parquetWriteBuffer } from "hyparquet-writer";
import {
  USPS_CODES,
  V1_PAGE_MAX,
  V1_SAMPLE_ROWS,
  V1_TABLES,
  V1ExportError,
  estimateCsvBytes,
  refuseOwnMasks,
  shapeMeetingPageRows,
  v1CsvHeader,
  v1CsvLines,
} from "../core/dist/index.js";
import { adminClient, option } from "./lib/admin.mjs";
import { withRetry } from "./lib/retry.mjs";

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const out = option(args, "out", "export/v1");
const wanted = option(args, "tables", V1_TABLES.map((t) => t.name).join(",")).split(",");
const tables = wanted.map((name) => {
  const t = V1_TABLES.find((x) => x.name === name);
  if (!t) {
    process.stderr.write(
      `unknown table ${name}; one of ${V1_TABLES.map((x) => x.name).join(", ")}\n` +
        "(the directory file is written by export-release.mjs)\n",
    );
    process.exit(2);
  }
  return t;
});

/** Extraction rows the api lists per call (MAX_PAGE_EXTRACTIONS_LIST). */
const EXTRACTIONS_PAGE = 500;

const call = adminClient(args);
const get = (label, path) => withRetry(label, () => call("GET", path));
const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");

const INT32_MAX = 2 ** 31 - 1;

function parquetOf(table, rows) {
  for (const c of table.columns)
    if (c.type === "integer")
      for (const r of rows)
        if (r[c.name] !== null && r[c.name] !== undefined && Math.abs(r[c.name]) > INT32_MAX)
          throw new V1ExportError(`${table.name}: ${c.name} ${r[c.name]} does not fit INT32`);
  return Buffer.from(
    parquetWriteBuffer({
      columnData: table.columns.map((c) => ({
        name: c.name,
        data: rows.map((r) => r[c.name] ?? null),
        type: c.type === "integer" ? "INT32" : "STRING",
      })),
    }),
  );
}

/** Parquet bytes from a sample, scaled to `rows` (a column store compresses, so this is rough). */
function estimateParquetBytes(table, sample, rows) {
  if (sample.length === 0) return 0;
  const small = parquetOf(table, sample.slice(0, Math.ceil(sample.length / 2))).length;
  const full = parquetOf(table, sample).length;
  const perRow = (full - small) / (sample.length - Math.ceil(sample.length / 2) || 1);
  return Math.max(full, Math.round(full + perRow * (rows - sample.length)));
}

/**
 * Pages one table from the start or from its saved cursor, handing each batch of shaped rows to
 * `onRows`, which returns false to stop early. Cursor: { after } for SQL tables, { state, after }
 * for meeting_pages.
 */
async function walk(table, cursor, onRows) {
  if (table.name !== "meeting_pages") {
    for (let after = cursor.after ?? 0; ; ) {
      const q = new URLSearchParams({
        table: table.name,
        after: String(after),
        limit: String(V1_PAGE_MAX),
      });
      const page = await get(`${table.name} after ${after}`, `/admin/export-v1/page?${q}`);
      if (page.next_after !== null && page.next_after <= after)
        throw new V1ExportError(`${table.name}: page cursor did not advance`);
      const next = page.next_after === null ? null : { after: page.next_after };
      if ((await onRows(page.rows, next)) === false || next === null) return;
      after = page.next_after;
    }
  }
  const start = cursor.state ? USPS_CODES.indexOf(cursor.state) : 0;
  for (let s = Math.max(start, 0); s < USPS_CODES.length; s++) {
    const state = USPS_CODES[s];
    let after = s === start ? (cursor.after ?? 0) : 0;
    for (;;) {
      const q = new URLSearchParams({
        state,
        after_id: String(after),
        limit: String(EXTRACTIONS_PAGE),
        with_links: "1",
      });
      const page = await get(
        `extractions ${state} after ${after}`,
        `/admin/meetings/extractions?${q}`,
      );
      const items = page.items ?? [];
      const rows = shapeMeetingPageRows(items, state);
      const last = items.at(-1)?.id;
      const more = items.length === EXTRACTIONS_PAGE;
      if (more && !(last > after)) throw new V1ExportError(`${state}: page cursor did not advance`);
      const next = more
        ? { state, after: last }
        : s + 1 < USPS_CODES.length
          ? { state: USPS_CODES[s + 1], after: 0 }
          : null;
      if ((await onRows(rows, next)) === false) return;
      if (!more) break;
      after = last;
    }
  }
}

async function dry(table) {
  if (table.name !== "meeting_pages") {
    let c;
    try {
      c = await get(`${table.name} count`, `/admin/export-v1/count?table=${table.name}`);
    } catch (err) {
      return { table: table.name, error: err instanceof Error ? err.message : String(err) };
    }
    return {
      table: table.name,
      file: table.file,
      rows: c.rows,
      governments: c.governments,
      est_csv_bytes: estimateCsvBytes(table, c.sample, c.rows).csvBytes,
      est_parquet_bytes: estimateParquetBytes(table, c.sample, c.rows),
      sample_rows: c.sample.length,
    };
  }
  // No count endpoint: walk every state through the same gate the export uses.
  let rows = 0;
  const governments = new Set();
  const sample = [];
  await walk(table, {}, (batch) => {
    rows += batch.length;
    for (const r of batch) governments.add(r.government_id);
    for (const r of batch) if (sample.length < V1_SAMPLE_ROWS) sample.push(r);
    return true;
  });
  return {
    table: table.name,
    file: table.file,
    rows,
    governments: governments.size,
    est_csv_bytes: estimateCsvBytes(table, sample, rows).csvBytes,
    est_parquet_bytes: estimateParquetBytes(table, sample, rows),
    sample_rows: sample.length,
  };
}

async function exportTable(table) {
  const part = join(out, `${table.file}.jsonl.part`);
  const statePath = join(out, `${table.file}.state.json`);
  let state = existsSync(statePath)
    ? JSON.parse(readFileSync(statePath, "utf8"))
    : { cursor: {}, rows: 0, bytes: 0, done: false };
  if (!state.done) {
    const fd = openSync(part, existsSync(part) ? "r+" : "w");
    try {
      // Drop anything written after the last recorded batch (a stop mid-write). A part file
      // shorter than the state says was lost or cut: refuse rather than pad it with zeros.
      const have = fstatSync(fd).size;
      if (have < state.bytes)
        throw new V1ExportError(
          `${part} holds ${have} bytes, ${statePath} recorded ${state.bytes}: delete both to start over`,
        );
      ftruncateSync(fd, state.bytes);
      let pos = state.bytes;
      await walk(table, state.cursor, (rows, next) => {
        const text = rows.map((r) => `${JSON.stringify(r)}\n`).join("");
        pos += writeSync(fd, text, pos);
        state = {
          cursor: next ?? state.cursor,
          rows: state.rows + rows.length,
          bytes: pos,
          done: next === null,
        };
        // Write then rename, so a stop mid-write never leaves half a state file.
        writeFileSync(`${statePath}.tmp`, `${JSON.stringify(state)}\n`);
        renameSync(`${statePath}.tmp`, statePath);
        process.stderr.write(`${table.name}: ${state.rows} rows\n`);
        return true;
      });
    } finally {
      closeSync(fd);
    }
  }
  if (!state.done) throw new V1ExportError(`${table.name}: walk ended before the last page`);

  const rows = readFileSync(part, "utf8")
    .split("\n")
    .filter((l) => l !== "")
    .map((l) => JSON.parse(l));
  if (rows.length !== state.rows)
    throw new V1ExportError(
      `${table.name}: part file holds ${rows.length} rows, state says ${state.rows}`,
    );
  const unique = table.unique ?? [table.columns[0].name];
  const ids = new Set(rows.map((r) => unique.map((c) => r[c]).join("\u0000")));
  if (ids.size !== rows.length)
    throw new V1ExportError(`${table.name}: duplicate ${unique.join("+")}`);
  refuseOwnMasks(table.name, table.columns[0].name, rows);

  const csv = Buffer.from(v1CsvHeader(table) + v1CsvLines(table, rows), "utf8");
  const parquet = parquetOf(table, rows);
  const back = await parquetReadObjects({
    file: parquet.buffer.slice(parquet.byteOffset, parquet.byteOffset + parquet.byteLength),
  });
  if (back.length !== rows.length)
    throw new V1ExportError(
      `${table.name}: parquet read back ${back.length} rows of ${rows.length}`,
    );
  back.forEach((b, i) => {
    for (const c of table.columns) {
      const v = b[c.name] ?? null;
      const want = rows[i][c.name] ?? null;
      if (v !== want)
        throw new V1ExportError(`${table.name}: parquet row ${i + 1} ${c.name} did not round-trip`);
    }
  });
  const files = [
    { name: `${table.file}.csv`, buf: csv },
    { name: `${table.file}.parquet`, buf: parquet },
  ];
  for (const f of files) {
    writeFileSync(join(out, `${f.name}.tmp`), f.buf);
    renameSync(join(out, `${f.name}.tmp`), join(out, f.name));
  }
  return {
    table: table.name,
    rows: rows.length,
    governments: new Set(rows.map((r) => r.government_id)).size,
    files: files.map((f) => ({
      name: f.name,
      bytes: statSync(join(out, f.name)).size,
      sha256: sha256(readFileSync(join(out, f.name))),
    })),
  };
}

/**
 * Agenda item titles are shown screened for private names (core/src/name-screen.ts); an item not
 * yet screened would ship as "[title under review]". Refuse to export agenda items (or the votes
 * that join them) while any item is pending: run agenda-name-screen.mjs --apply first.
 */
async function requireNameScreenComplete() {
  if (!tables.some((t) => t.name === "agenda_items" || t.name === "agenda_item_votes")) return;
  const status = await get("name-screen status", "/admin/agenda-items/name-screen");
  if (status.pending > 0) {
    const msg = `${status.pending} agenda items are not screened for private names (rules ${status.version}): run agenda-name-screen.mjs --apply, then export again`;
    if (dryRun) process.stderr.write(`WARNING: ${msg}\n`);
    else throw new Error(msg);
  }
}

try {
  await requireNameScreenComplete();
  if (dryRun) {
    const report = [];
    for (const t of tables) {
      const r = await dry(t);
      process.stderr.write(`${JSON.stringify(r)}\n`);
      report.push(r);
    }
    process.stdout.write(`${JSON.stringify({ dry_run: true, tables: report }, null, 2)}\n`);
  } else {
    mkdirSync(out, { recursive: true });
    const done = [];
    for (const t of tables) done.push(await exportTable(t));
    const manifest = { generated_at: new Date().toISOString(), release: "v1", tables: done };
    writeFileSync(join(out, "manifest-v1.json"), `${JSON.stringify(manifest, null, 2)}\n`);
    process.stdout.write(`${JSON.stringify(manifest)}\n`);
  }
} catch (err) {
  process.stderr.write(`export failed: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
}
