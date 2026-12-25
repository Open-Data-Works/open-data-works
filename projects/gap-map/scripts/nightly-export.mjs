#!/usr/bin/env node
// The nightly public data files (docs: .github/workflows/nightly-export.yml, the Data page).
//
//   ADMIN_SECRET=... GAPMAP_API_URL=... node projects/gap-map/scripts/nightly-export.mjs \
//     [--bucket civic-exports | --store-dir DIR] [--out export/nightly] [--force] [--build-only]
//     [--raw-dir DIR] [--now ISO]
//
// 1. Change check: GET /admin/export-nightly/fingerprint (row counts + latest timestamps of every
//    table a published row reads) against the last build's. Unchanged → say so and exit 0.
// 2. Build: run export-release.mjs (directory) and export-v1.mjs (meetings, links, finance, officials) into
//    <out>/raw, then pack each pack × {csv, parquet} into zips (each with VERSION.txt and the
//    data dictionary) and write manifest.json. --raw-dir uses files already there (tests).
// 3. Skip the upload when every file's data hash equals the latest build's; only the check
//    state is refreshed, so the next night's change check starts from today's fingerprint.
// 4. Upload <date>/<files>, manifest last, then latest.json (what /data/latest/* serves), then
//    index.json, then delete dated folders past the newest 30.
//
// Every failure exits non-zero with the reason: nothing is swallowed, and latest.json moves only
// after every file of the new build is stored.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  NIGHTLY_FORMATS,
  NIGHTLY_MANIFEST,
  NIGHTLY_PACKS,
  NightlyError,
  V1_DIRECTORY,
  V1_TABLES,
  buildNightlyManifest,
  changedPacks,
  isNightlyDate,
  nightlyDatesToPrune,
  nightlyZipName,
  NIGHTLY_FILE_NAMES,
  sameNightlyContent,
} from "../core/dist/index.js";
import { packZip } from "../core/dist/nightly-pack.js";
import { adminClient, option } from "./lib/admin.mjs";
import { localStore, r2Store } from "./lib/nightly-store.mjs";
import { withRetry } from "./lib/retry.mjs";

const args = process.argv.slice(2);
const force = args.includes("--force");
const buildOnly = args.includes("--build-only");
const out = option(args, "out", "export/nightly");
const rawDir = option(args, "raw-dir", join(out, "raw"));
const useExistingRaw = args.includes("--raw-dir");
const storeDir = option(args, "store-dir", undefined);
const store = storeDir ? localStore(storeDir) : r2Store(option(args, "bucket", "civic-exports"));
const api = option(args, "api", undefined);
const apiArgs = api ? ["--api", api] : [];
const builtAt = option(args, "now", new Date().toISOString());

const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");
const log = (msg) => process.stdout.write(`${msg}\n`);
const json = async (key) => {
  const buf = await store.get(key);
  return buf ? JSON.parse(buf.toString("utf8")) : null;
};
const putJson = (key, value) =>
  store.put(key, Buffer.from(`${JSON.stringify(value, null, 2)}\n`), "application/json");

/** Runs a sibling export script, inheriting the environment; its stdout is its JSON summary. */
function runScript(name, scriptArgs) {
  const r = spawnSync(
    process.execPath,
    [new URL(`./${name}`, import.meta.url).pathname, ...scriptArgs],
    {
      stdio: ["ignore", "inherit", "inherit"],
      env: process.env,
      maxBuffer: 1 << 30,
    },
  );
  if (r.status !== 0) throw new NightlyError(`${name} failed with exit ${r.status}`);
}

try {
  if (!isNightlyDate(builtAt.slice(0, 10)))
    throw new NightlyError(`--now is not a timestamp: ${builtAt}`);
  const buildDate = builtAt.slice(0, 10);

  // 1. Change check.
  const lastPointer = await json("latest.json");
  const lastManifest = lastPointer ? await json(`${lastPointer.date}/${NIGHTLY_MANIFEST}`) : null;
  if (lastPointer && !lastManifest)
    throw new NightlyError(`latest.json points at ${lastPointer.date} but its manifest is missing`);
  const state = await json("state.json");
  const call = adminClient(args);
  const fingerprint = await withRetry("fingerprint", () =>
    call("GET", "/admin/export-nightly/fingerprint"),
  );
  const changed = changedPacks(state?.fingerprint ?? lastManifest?.fingerprint, fingerprint);
  if (changed.length === 0 && !force) {
    log(
      `unchanged since ${lastManifest?.build_date ?? "the last check"}: nothing to build (${store.describe})`,
    );
    process.exit(0);
  }
  log(`changed: ${changed.join(", ") || "(forced)"}`);

  // 2. Build.
  if (!useExistingRaw) {
    // Every build is a complete snapshot: export-v1 resumes from state files it finds, so a
    // leftover folder would hand back yesterday's rows.
    rmSync(rawDir, { recursive: true, force: true });
    mkdirSync(rawDir, { recursive: true });
    runScript("export-v1.mjs", ["--out", rawDir, ...apiArgs]);
    runScript("export-release.mjs", ["--version", buildDate, "--out", rawDir, ...apiArgs]);
  }
  const v1 = JSON.parse(readFileSync(join(rawDir, "manifest-v1.json"), "utf8"));
  const tableInfo = new Map(v1.tables.map((t) => [t.table, t]));
  const dictionary = readFileSync(
    option(
      args,
      "dictionary",
      new URL("../../../release/v1/DATA-DICTIONARY.md", import.meta.url).pathname,
    ),
  );
  const fileOf = (table) =>
    (table === V1_DIRECTORY.name ? V1_DIRECTORY : V1_TABLES.find((t) => t.name === table)).file;

  mkdirSync(out, { recursive: true });
  const zips = new Map();
  const files = [];
  for (const pack of NIGHTLY_PACKS) {
    const infos = pack.tables.map((table) => {
      const t = tableInfo.get(table);
      if (!t) throw new NightlyError(`${table}: missing from ${join(rawDir, "manifest-v1.json")}`);
      return { table, rows: t.rows, governments: t.governments };
    });
    for (const format of NIGHTLY_FORMATS) {
      const members = pack.tables.map((table) => {
        const name = `${fileOf(table)}.${format}`;
        const path = join(rawDir, name);
        if (!existsSync(path)) throw new NightlyError(`${name} was not produced`);
        return { name, data: readFileSync(path) };
      });
      const content = createHash("sha256");
      for (const m of members) content.update(`${m.name}\0${sha256(m.data)}\n`);
      const name = nightlyZipName(pack.id, format);
      const zip = Buffer.from(
        packZip(buildDate, pack.id, format, [
          ...members,
          { name: "DATA-DICTIONARY.md", data: dictionary },
        ]),
      );
      zips.set(name, zip);
      files.push({
        name,
        pack: pack.id,
        format,
        rows: infos.reduce((n, t) => n + t.rows, 0),
        tables: infos,
        bytes: zip.length,
        sha256: sha256(zip),
        content_sha256: content.digest("hex"),
      });
      log(`${name}: ${infos.map((t) => `${t.table} ${t.rows}`).join(", ")}; ${zip.length} bytes`);
    }
  }
  const manifest = buildNightlyManifest({ builtAt, files, fingerprint });
  for (const [name, buf] of zips) writeFileSync(join(out, name), buf);
  writeFileSync(join(out, NIGHTLY_MANIFEST), `${JSON.stringify(manifest, null, 2)}\n`);
  if (buildOnly) {
    log(`built ${files.length} files in ${out}; not uploaded (--build-only)`);
    process.exit(0);
  }

  // 3. Skip an identical upload.
  if (!force && sameNightlyContent(lastManifest, manifest)) {
    await putJson("state.json", { fingerprint, checked_at: builtAt });
    log(`data identical to ${lastManifest.build_date}: upload skipped, check state refreshed`);
    process.exit(0);
  }

  // 4. Upload, manifest last, then the pointers, then retention. A date that was not published
  // before and fails midway is deleted again, so no half-written folder is left behind.
  const index = (await json("index.json")) ?? { dates: [] };
  const wasPublished = index.dates.includes(buildDate);
  try {
    for (const [name, buf] of zips) {
      await store.put(`${buildDate}/${name}`, buf, "application/zip");
      log(`stored ${buildDate}/${name}`);
    }
    await putJson(`${buildDate}/${NIGHTLY_MANIFEST}`, manifest);
    const back = await store.get(`${buildDate}/${NIGHTLY_MANIFEST}`);
    if (!back || JSON.parse(back.toString("utf8")).built_at !== builtAt)
      throw new NightlyError(`${buildDate}/${NIGHTLY_MANIFEST} did not read back as written`);
  } catch (err) {
    if (!wasPublished) {
      for (const name of NIGHTLY_FILE_NAMES) {
        try {
          await store.delete(`${buildDate}/${name}`);
        } catch (cleanup) {
          process.stderr.write(
            `could not remove ${buildDate}/${name} after the failure: ${cleanup instanceof Error ? cleanup.message : String(cleanup)}\n`,
          );
        }
      }
    }
    throw err;
  }
  await putJson("latest.json", {
    date: buildDate,
    built_at: builtAt,
    finished_at: new Date().toISOString(),
  });
  await putJson("state.json", { fingerprint, checked_at: builtAt });
  const dates = [...new Set([...index.dates, buildDate])].sort();
  const prune = nightlyDatesToPrune(dates);
  for (const d of prune) for (const name of NIGHTLY_FILE_NAMES) await store.delete(`${d}/${name}`);
  await putJson("index.json", { dates: dates.filter((d) => !prune.includes(d)) });
  log(
    `published ${buildDate} (${files.length} files)${prune.length ? `; pruned ${prune.join(", ")}` : ""}`,
  );
} catch (err) {
  process.stderr.write(
    `nightly export failed: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}\n`,
  );
  process.exit(1);
}
