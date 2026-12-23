#!/usr/bin/env node
// Voter registration and turnout from the EAC's election survey (core/src/voter-turnout.ts). The
// survey comes every two years, about eight months after a federal general election:
//
//   node projects/gap-map/scripts/load-turnout.mjs download --dir DIR
//       fetches the 2024 survey and the two before it (public domain, no key, 2 MB each) and writes
//       DIR/*.zip and DIR/fetched.json.
//   node projects/gap-map/scripts/load-turnout.mjs build --dir DIR --governments CSV --states TXT
//       [--out FILE] [--joins FILE]
//       matches the rows to governments, holds back counts that do not fit the place, and writes
//       workers/api/src/data/voter-turnout.json (the page reads it; no D1 table). Nothing is posted.
//       --governments is the Census GUS "General Purpose" sheet saved as CSV. --states is Census's
//       national_place_by_county2020.txt. --joins lists every row with its government, or why not.
//   ADMIN_SECRET=proxy-injected node projects/gap-map/scripts/load-turnout.mjs store --dir DIR
//       stores the zips byte for byte in R2 and registers them in source_snapshots (source
//       eac_eavs). The api must already be deployed with that source.
//
// For a new survey, change TURNOUT_FILES and TURNOUT_ELECTION, and empty MISPLACED_ROWS: read the
// --joins list of held rows first, because a state's rows can be out of line again.
//
// Needs the `unzip` command and the built core (pnpm turbo build --filter=@gap-map/core).
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import {
  TURNOUT_COLUMNS,
  TURNOUT_EARLIER_COLUMNS,
  TURNOUT_ELECTION,
  TURNOUT_FILES,
  TURNOUT_SOURCE,
  buildTurnout,
  parseEarlierRow,
  parseTurnoutRow,
} from "../core/dist/index.js";
import { option } from "./lib/admin.mjs";
import { archiveFile } from "./lib/archive-upload.mjs";
import { eachRecord, placesAndPeople, readGovernments, sha256File } from "./lib/census-files.mjs";
import { politeFetcher } from "./lib/polite-request.mjs";

const USER_AGENT = "CivicDirectory/1.0 (+https://github.com/open-data-works/open-data-works)";
const BUNDLE = fileURLToPath(
  new URL("../workers/api/src/data/voter-turnout.json", import.meta.url),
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
  fail("usage: load-turnout.mjs download|build|store --dir DIR (see the file's header)");

const files = Object.entries(TURNOUT_FILES).map(([year, f]) => ({
  year,
  ...f,
  filename: basename(f.url),
  path: join(dir, basename(f.url)),
}));
const fetchedAt = () => JSON.parse(readFileSync(join(dir, "fetched.json"), "utf8")).fetched_at;

if (mode === "download") {
  mkdirSync(dir, { recursive: true });
  const fetched_at = new Date().toISOString().replace(/\.\d+Z$/, "Z");
  const { politeFetch } = politeFetcher(USER_AGENT);
  await files.reduce(
    (done, f) =>
      done.then(async () => {
        const res = await politeFetch(f.url, { timeoutMs: 300_000 });
        if (!res.ok) fail(`www.eac.gov answered ${res.status} for ${f.filename}`);
        writeFileSync(f.path, Buffer.from(await res.arrayBuffer()));
        out(`wrote ${f.path}: ${statSync(f.path).size} bytes`);
      }),
    Promise.resolve(),
  );
  writeFileSync(join(dir, "fetched.json"), `${JSON.stringify({ fetched_at })}\n`);
}

if (mode === "store")
  await files.reduce(
    (done, f) =>
      done.then(async () => {
        const stored = await archiveFile(args, f.path, {
          source: TURNOUT_SOURCE,
          source_url: f.url,
          filename: f.filename,
          sha256: await sha256File(f.path),
          bytes: statSync(f.path).size,
          fetched_at: fetchedAt(),
          content_type: "application/zip",
        });
        out(
          `${stored.duplicate ? "already stored" : "stored"}: snapshot ${stored.snapshotId} ${stored.r2Key}`,
        );
      }),
    Promise.resolve(),
  );

async function readRows(f) {
  const csv = spawnSync("unzip", ["-p", f.path, f.member], { maxBuffer: 1024 ** 3 });
  if (csv.status !== 0)
    fail(`could not read ${f.member} from ${f.path}: ${csv.error ?? csv.stderr}`);
  const rows = [];
  const [columns, parse] =
    f.year === "2024"
      ? [TURNOUT_COLUMNS, parseTurnoutRow]
      : [TURNOUT_EARLIER_COLUMNS, parseEarlierRow];
  await eachRecord(Readable.from([csv.stdout.toString("utf8")]), columns, (get) =>
    rows.push(parse(get)),
  );
  return rows;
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
  const rows = Object.fromEntries(
    await Promise.all(files.map(async (f) => [f.year, await readRows(f)])),
  );
  const built = buildTurnout(rows["2024"], rows, governments);
  const meta = {
    source: TURNOUT_SOURCE,
    source_url: TURNOUT_FILES["2024"].url,
    election: TURNOUT_ELECTION,
    fetched_at: fetchedAt(),
    files: await Promise.all(
      files.map(async (f) => ({ filename: f.filename, sha256: await sha256File(f.path) })),
    ),
  };
  // One government per line, so a refresh reads as a diff of the governments that changed.
  const lines = Object.entries(built.governments).map(([id, t]) => `"${id}":${JSON.stringify(t)}`);
  writeFileSync(
    option(args, "out", BUNDLE),
    `${JSON.stringify(meta).slice(0, -1)},\n"combined":${JSON.stringify(built.combined)},\n"notes":${JSON.stringify(built.notes)},\n"merged":${JSON.stringify(built.merged)},\n"inside":${JSON.stringify(built.inside)},\n"held":${JSON.stringify(built.held)},\n"governments":{\n${lines.join(",\n")}\n}}\n`,
  );
  const joinsPath = option(args, "joins", undefined);
  if (joinsPath)
    writeFileSync(joinsPath, built.joins.map((j) => `${JSON.stringify(j)}\n`).join(""));
  const missed = built.joins.filter((j) => !j.match.government_id);
  out(`${built.joins.length - missed.length} of ${built.joins.length} rows matched`);
  out(
    `${lines.length} governments, ${Object.keys(built.held).length} with a count held back; ` +
      `not matched: ${JSON.stringify(
        missed.reduce((n, j) => ({ ...n, [j.match.reason]: (n[j.match.reason] ?? 0) + 1 }), {}),
      )}`,
  );
}
