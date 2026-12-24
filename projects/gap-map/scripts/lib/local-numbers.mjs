// The api's two /admin/numbers-check routes, answered on this machine by the same core functions,
// for a card whose data ships as a file with the api: it can be checked before it is deployed.
// Datasets read from D1 tables are refused; their check goes through the api.
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import {
  CsvRecordReader,
  NUMBER_CHECKS,
  NUMBER_DATASETS,
  NUMBER_DRAFTS,
  numbersDrawRows,
  numbersDrawSql,
  shownNumbers,
} from "../../core/dist/index.js";
import { localD1 } from "./local-d1.mjs";

const API_SRC = new URL("../../workers/api/src/", import.meta.url);
const TYPES = { 1: "county", 2: "municipal", 3: "township" };

/** The files the api ships, from its own list, so a new one is picked up here too. */
export function bundledFileNames(source) {
  return Object.fromEntries(
    [...source.matchAll(/(\w+) \?\?= import\("\.\/(data\/[^"]+)"\)/g)].map((m) => [m[1], m[2]]),
  );
}

function readBundles() {
  const names = bundledFileNames(readFileSync(new URL("bundled-files.ts", API_SRC), "utf8"));
  const files = {};
  for (const [key, name] of Object.entries(names))
    files[key] = JSON.parse(readFileSync(new URL(name, API_SRC), "utf8"));
  return files;
}

/** NAME=PATH,...: files the api reads from R2, each checked against its pin in the repository. */
export function readStored(stored) {
  const files = {};
  for (const [name, path] of (stored || "")
    .split(",")
    .filter(Boolean)
    .map((x) => x.split("="))) {
    const pin = JSON.parse(readFileSync(new URL(`data/${name}-file.json`, API_SRC), "utf8"));
    const data = readFileSync(path);
    if (createHash("sha256").update(data).digest("hex") !== pin.sha256)
      throw new Error(`${path} is not the file pinned in data/${name}-file.json`);
    files[name] = JSON.parse(data.toString("utf8"));
  }
  return files;
}

/** Every government of the Census file, inactive ones too, as the draw and the cards read them. */
function loadGovernments(sqlite, csv, statesPath) {
  const [head, ...places] = readFileSync(statesPath, "latin1").split(/\r?\n/);
  if (!head.startsWith("STATE|STATEFP|"))
    throw new Error(`${statesPath} is not Census's place-by-county list`);
  const states = new Map(places.filter(Boolean).map((l) => [l.split("|")[1], l.split("|")[0]]));
  const reader = new CsvRecordReader();
  const text = readFileSync(csv, "utf8").replace(/^\uFEFF/, "");
  const [columns, ...rows] = [...reader.push(text), ...reader.end()];
  const at = (row, column) => {
    const i = columns.indexOf(column);
    if (i < 0) throw new Error(`${csv} has no ${column} column`);
    return row[i];
  };
  sqlite.exec(
    `INSERT INTO source_snapshots (id, source, source_url, r2_key, sha256, bytes, fetched_at)
     VALUES (1, 'census_gus', 'local', 'local', 'local', 1, '2000-01-01')`,
  );
  const insert = sqlite.prepare(
    `INSERT INTO governments (id, name, gov_type, state, county_name, fips_state, fips_county,
       population, snapshot_id, updated_at, is_active) VALUES (?,?,?,?,?,?,?,?,1,'2000-01-01',?)`,
  );
  sqlite.exec("BEGIN");
  for (const r of rows)
    insert.run(
      at(r, "CENSUS_ID_PID6").padStart(6, "0"),
      at(r, "UNIT_NAME"),
      TYPES[at(r, "UNIT_TYPE")[0]],
      states.get(at(r, "FIPS_STATE")),
      at(r, "COUNTY_AREA_NAME") || null,
      at(r, "FIPS_STATE"),
      at(r, "FIPS_COUNTY"),
      Number(at(r, "POPULATION")) || 0,
      at(r, "IS_ACTIVE") === "Y" ? 1 : 0,
    );
  sqlite.exec("COMMIT");
}

/** Same call shape as adminClient's: (method, path) => the route's answer. */
export function localNumbersCheck({ governments, states, stored }) {
  for (const p of [governments, states])
    if (!p || !existsSync(p)) throw new Error("--local needs --governments CSV and --states TXT");
  const files = { ...readBundles(), ...readStored(stored) };
  const { db, sqlite } = localD1();
  loadGovernments(sqlite, governments, states);
  return async (_method, path) => {
    const url = new URL(path, "http://local");
    const id = url.searchParams.get("dataset");
    const dataset = [...NUMBER_DATASETS, ...NUMBER_DRAFTS].find((d) => d.id === id);
    const check = NUMBER_CHECKS[id];
    if (dataset?.storedFile && !files[dataset.storedFile])
      throw new Error(`${id} reads a stored file: add --stored ${dataset.storedFile}=PATH`);
    if (!dataset || !check?.frameInput)
      throw new Error(`${id} is not shipped with the api as a file: draw it without --local`);
    if (url.pathname.endsWith("/shown")) {
      const ids = url.searchParams.get("ids").split(",");
      return { shown: await shownNumbers(db, dataset, ids, files) };
    }
    const seed = Number(url.searchParams.get("seed"));
    const { results } = await db
      .prepare(numbersDrawSql(check, seed))
      .bind(check.frameInput(files))
      .all();
    return { rows: numbersDrawRows(check, seed, results), rows_read: 0 };
  };
}
