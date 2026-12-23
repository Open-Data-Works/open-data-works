// The nightly public files (https://opendataworks.org/data) as the trackers' input. Searching the
// published download instead of the database costs no database reads, sees only items that pass
// the publication gate, and carries titles whose private names are already masked.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"; // prettier-ignore
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { readCsv } from "./trackers.mjs";

const PACKS = {
  "odw-meetings-csv.zip": ["odw-agenda-items.csv", "odw-meetings.csv"],
  "odw-directory-csv.zip": ["odw-governments.csv"],
};
export const EXPORT_FILES = Object.values(PACKS).flat();

async function sha256Of(file) {
  const h = createHash("sha256");
  for await (const b of createReadStream(file)) h.update(b);
  return h.digest("hex");
}

/** Downloads one day's files into dir, checks each zip against the manifest and unpacks it. */
export async function fetchExport(
  dir,
  { day = "latest", base = "https://opendataworks.org" } = {},
) {
  mkdirSync(dir, { recursive: true });
  const get = async (name) => {
    const res = await fetch(`${base}/data/${day}/${name}`);
    if (!res.ok || !res.body) throw new Error(`${name}: HTTP ${res.status}`);
    return res;
  };
  const manifest = await (await get("manifest.json")).json();
  await Promise.all(
    Object.entries(PACKS).map(async ([zip, members]) => {
      const want = manifest.files.find((f) => f.name === zip)?.sha256;
      if (!want) throw new Error(`the manifest has no ${zip}`);
      const file = join(dir, zip);
      if (!existsSync(file) || (await sha256Of(file)) !== want)
        await pipeline(Readable.fromWeb((await get(zip)).body), createWriteStream(file));
      if ((await sha256Of(file)) !== want) throw new Error(`${zip}: sha256 is not the manifest's`);
      execFileSync("unzip", ["-o", "-q", file, ...members, "-d", dir]);
    }),
  );
  writeFileSync(join(dir, "manifest.json"), JSON.stringify(manifest));
  return manifest;
}

const csv = (file) => readCsv(createReadStream(file, { encoding: "utf8", highWaterMark: 1 << 20 }));

/**
 * The published items `want(item)` picks, each with its meeting and government, and what was
 * searched. Throws when an item's meeting or government is not in the files.
 */
export async function readExport(dir, want) {
  const manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8"));
  const picked = [];
  const searched = { items: 0, governments: new Set() };
  for await (const r of csv(join(dir, "odw-agenda-items.csv"))) {
    searched.items++;
    searched.governments.add(r.government_id);
    if (want(r)) picked.push(r);
  }
  const meetings = new Map(picked.map((r) => [r.meeting_id, null]));
  let first = null;
  let last = null;
  const governments = new Map();
  await Promise.all([
    (async () => {
      for await (const m of csv(join(dir, "odw-meetings.csv")))
        if (meetings.has(m.meeting_id)) meetings.set(m.meeting_id, m);
    })(),
    (async () => {
      for await (const g of csv(join(dir, "odw-governments.csv")))
        if (searched.governments.has(g.government_id)) governments.set(g.government_id, g);
    })(),
  ]);
  const items = picked.map((r) => {
    const meeting = meetings.get(r.meeting_id);
    const government = governments.get(r.government_id);
    if (!meeting || !government) throw new Error(`item ${r.item_id}: no meeting or government`);
    if (first === null || meeting.meeting_date < first) first = meeting.meeting_date;
    if (last === null || meeting.meeting_date > last) last = meeting.meeting_date;
    return { ...r, meeting, government };
  });
  const govs = [...governments.values()];
  return {
    items,
    searched: {
      build_date: manifest.build_date,
      items: searched.items,
      governments: searched.governments.size,
      states: new Set(govs.map((g) => g.state)).size,
      population: govs.reduce((a, g) => a + Number(g.population || 0), 0),
    },
  };
}
