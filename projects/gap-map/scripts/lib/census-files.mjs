// The Census files the loaders join on, and a reader for CSVs too large to hold.
import { createHash } from "node:crypto";
import { createReadStream, readFileSync } from "node:fs";
import { pipeline } from "node:stream/promises";
import { CsvRecordReader, columnIndex } from "../../core/dist/index.js";

export async function sha256File(path) {
  const h = createHash("sha256");
  await pipeline(createReadStream(path), h);
  return h.digest("hex");
}

/** Calls fn(get) for every data record of a CSV (a path or a stream); `get(column)` reads it. */
export async function eachRecord(from, columns, fn) {
  const reader = new CsvRecordReader();
  let read;
  const take = (records) => {
    for (const r of records) {
      if (!read) read = columnIndex(r, columns);
      else fn((column) => read(r, column));
    }
  };
  let first = true;
  for await (const chunk of typeof from === "string"
    ? createReadStream(from, "utf8")
    : from.setEncoding("utf8")) {
    take(reader.push(first ? chunk.replace(/^\uFEFF/, "") : chunk));
    first = false;
  }
  take(reader.end());
}

/** Rows of Census's national_place_by_county2020.txt: [state code, state FIPS, county FIPS, , place FIPS]. */
function placeRows(path) {
  const [head, ...lines] = readFileSync(path, "latin1").split(/\r?\n/);
  if (!head.startsWith("STATE|STATEFP|"))
    throw new Error(`${path} is not Census's place-by-county list`);
  return lines.filter(Boolean).map((l) => l.split("|"));
}

/** State code to FIPS. */
export const stateFips = (path) => new Map(placeRows(path).map((r) => [r[0], r[1]]));

/**
 * Active governments of the Census "General Purpose" sheet. The state comes from its FIPS code: the
 * sheet's STATE column is the mailing address.
 */
export async function readGovernments(path, statesPath) {
  const states = new Map(placeRows(statesPath).map((r) => [r[1], r[0]]));
  const types = { 1: "county", 2: "municipal", 3: "township" };
  const govs = [];
  await eachRecord(
    path,
    ["CENSUS_ID_PID6", "UNIT_NAME", "UNIT_TYPE", "FIPS_STATE", "FIPS_COUNTY", "IS_ACTIVE"],
    (get) => {
      if (get("IS_ACTIVE") !== "Y") return;
      const state = states.get(get("FIPS_STATE"));
      if (!state) throw new Error(`no state code for FIPS ${get("FIPS_STATE")}`);
      govs.push({
        id: get("CENSUS_ID_PID6").padStart(6, "0"),
        name: get("UNIT_NAME"),
        gov_type: types[get("UNIT_TYPE")[0]],
        state,
        fips_state: get("FIPS_STATE"),
        fips_county: get("FIPS_COUNTY"),
        population: null,
      });
    },
  );
  return govs;
}

/** Per government id: the city in its mailing address, upper case. */
export async function mailCities(path) {
  const cities = new Map();
  await eachRecord(path, ["CENSUS_ID_PID6", "CITY"], (get) =>
    cities.set(get("CENSUS_ID_PID6").padStart(6, "0"), get("CITY").toUpperCase()),
  );
  return cities;
}

/** Per government id: its place or county subdivision code, and its population. */
export async function placesAndPeople(path) {
  const all = new Map();
  await eachRecord(path, ["CENSUS_ID_PID6", "FIPS_PLACE", "POPULATION"], (get) =>
    all.set(get("CENSUS_ID_PID6").padStart(6, "0"), {
      fips_place: get("FIPS_PLACE"),
      population: Number(get("POPULATION")) || null,
    }),
  );
  return all;
}

/** Per government id: the other counties (state + county FIPS) its city extends into. */
export async function cityReaches(path, statesPath) {
  const counties = new Map();
  for (const [, state, county, , place] of placeRows(statesPath))
    counties.set(state + place, [...(counties.get(state + place) ?? []), state + county]);
  const reaches = new Map();
  await eachRecord(
    path,
    ["CENSUS_ID_PID6", "UNIT_TYPE", "FIPS_STATE", "FIPS_COUNTY", "FIPS_PLACE", "IS_ACTIVE"],
    (get) => {
      if (get("IS_ACTIVE") !== "Y" || !get("UNIT_TYPE").startsWith("2")) return;
      const home = get("FIPS_STATE") + get("FIPS_COUNTY");
      const more = (counties.get(get("FIPS_STATE") + get("FIPS_PLACE")) ?? []).filter(
        (c) => c !== home,
      );
      if (more.length) reaches.set(get("CENSUS_ID_PID6").padStart(6, "0"), more);
    },
  );
  return reaches;
}
