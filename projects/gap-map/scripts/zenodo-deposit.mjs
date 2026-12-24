#!/usr/bin/env node
// The monthly Zenodo deposit (.github/workflows/zenodo.yml): publishes the latest nightly files as
// a new version of ONE Zenodo concept record (the concept DOI always resolves to the latest
// version), only when the data differs from the last deposit.
//
//   ZENODO_TOKEN=... node projects/gap-map/scripts/zenodo-deposit.mjs \
//     [--bucket civic-exports | --store-dir DIR] [--zenodo-api https://sandbox.zenodo.org/api]
//     [--force] [--dry-run] [--today YYYY-MM-DD] [--build-date YYYY-MM-DD]
//     [--record FILE]
//
// A deposit is permanent, so it is refused (exit 1, nothing sent, --force or not) unless the build
// equals the published record (zenodoRecordGate in core/src/zenodo.ts): every file is the one its
// manifest lists, a seeded sample of its agenda items says exactly what the stored record says, and
// no name was removed on request since it was built. The stored record is read from D1 with the
// Cloudflare token; --record FILE ({items, takedowns}) stands in for it in rehearsals.
// --build-date deposits a dated build instead of the newest one.
//
// Without ZENODO_TOKEN it logs one clear line and exits 0, sending nothing: the workflow is safe
// to merge before the principal has an account. Use the sandbox (--zenodo-api) to rehearse.
//
// Reads from the same store as the nightly script (latest.json, <date>/<files>) and keeps
// zenodo.json there: the concept DOI, the newest version's id and DOI, and the content hash the
// next run compares with (the Data page shows the concept DOI from it). Every failure exits
// non-zero with the step that failed; a draft left behind by a failed run must be deleted on
// Zenodo before the next run (the error names it).
import { createHash } from "node:crypto";
import {
  createReadStream,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import "./lib/proxy-relaunch.mjs";
import {
  NIGHTLY_MANIFEST,
  SCREEN_MODE,
  SITE_TAKEDOWN_FLOW,
  TAKEDOWN_FLOW,
  ZENODO_FILES,
  ZENODO_RECORD_SAMPLE,
  isNightlyDate,
  nightlyZipName,
  zenodoBuildHash,
  zenodoContentHash,
  zenodoDecision,
  zenodoMetadata,
  zenodoRecordGate,
} from "../core/dist/index.js";
import { sampleBuiltItems } from "../core/dist/zenodo-record.js";
import { option } from "./lib/admin.mjs";
import { localStore, r2Store } from "./lib/nightly-store.mjs";

const args = process.argv.slice(2);
const log = (msg) => process.stdout.write(`${msg}\n`);
const token = (process.env.ZENODO_TOKEN ?? "").trim();
if (!token) {
  log(
    "ZENODO_TOKEN is not set: skipping the Zenodo deposit, nothing was sent. " +
      "Add the repository secret ZENODO_TOKEN (a Zenodo personal access token with the " +
      "deposit:write and deposit:actions scopes) to enable the monthly deposit.",
  );
  process.exit(0);
}

const force = args.includes("--force");
const dryRun = args.includes("--dry-run");
const zenodo = option(
  args,
  "zenodo-api",
  process.env.ZENODO_API_URL ?? "https://zenodo.org/api",
).replace(/\/+$/, "");
const storeDir = option(args, "store-dir", undefined);
const store = storeDir ? localStore(storeDir) : r2Store(option(args, "bucket", "civic-exports"));
const today = option(args, "today", new Date().toISOString().slice(0, 10));

const buildDate = option(args, "build-date", undefined);
const recordFile = option(args, "record", undefined);

// A rehearsal may bring its own record; the real host takes only the stored one.
const realZenodo = /^(?:www\.)?zenodo\.org$/.test(new URL(zenodo).hostname);
if (recordFile && realZenodo) {
  process.stderr.write("--record is for rehearsals: it cannot be used with zenodo.org\n");
  process.exit(2);
}

// A deposit is for good and a name in it cannot be removed on request. The maintainer has yet to
// decide whether the permanent copy may hold names (2026-12-23); until then set this to null only
// on that decision. The sandbox still works.
const HOLD =
  "agenda text now shows names as published, and whether a permanent copy may hold them is not decided";
if (HOLD && realZenodo) {
  process.stderr.write(`REFUSED: ${HOLD}. Nothing was sent, with or without --force.\n`);
  process.exit(1);
}

class ZenodoFailure extends Error {}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** One Zenodo call; 429 and 5xx are retried with a pause, everything else throws with the body. */
async function zen(label, method, url, { json, file, retry = true } = {}) {
  const tries = retry ? 4 : 1;
  for (let attempt = 1; ; attempt++) {
    const headers = { Authorization: `Bearer ${token}` };
    let body;
    if (json !== undefined) {
      headers["Content-Type"] = "application/json";
      body = JSON.stringify(json);
    } else if (file) {
      headers["Content-Type"] = "application/octet-stream";
      headers["Content-Length"] = String(statSync(file).size);
      body = Readable.toWeb(createReadStream(file));
    }
    let res;
    try {
      res = await fetch(url, { method, headers, body, ...(file ? { duplex: "half" } : {}) });
    } catch (err) {
      if (attempt < tries) {
        await sleep(attempt * 5000);
        continue;
      }
      throw new ZenodoFailure(`${label}: ${err instanceof Error ? err.message : String(err)}`);
    }
    if ((res.status === 429 || res.status >= 500) && attempt < tries) {
      await sleep(attempt * 5000);
      continue;
    }
    const text = await res.text();
    if (!res.ok)
      throw new ZenodoFailure(`${label}: ${method} ${url} → ${res.status} ${text.slice(0, 500)}`);
    return text ? JSON.parse(text) : null;
  }
}

/** Runs one read on the live database and returns its rows. */
async function d1(sql, params = []) {
  const { CLOUDFLARE_API_TOKEN: cf, CLOUDFLARE_ACCOUNT_ID: account } = process.env;
  if (!cf || !account)
    throw new ZenodoFailure("CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID are needed");
  const api = `https://api.cloudflare.com/client/v4/accounts/${account}/d1/database`;
  const call = async (url, init = {}) => {
    const res = await fetch(url, {
      ...init,
      headers: { Authorization: `Bearer ${cf}`, "Content-Type": "application/json" },
    });
    const body = await res.json().catch(() => null);
    if (!res.ok || body?.success !== true)
      throw new ZenodoFailure(`reading the stored record failed (HTTP ${res.status})`);
    return body.result;
  };
  d1.id ??= (await call(`${api}?name=civic-directory`)).find(
    (d) => d.name === "civic-directory",
  )?.uuid;
  if (!d1.id) throw new ZenodoFailure("the civic-directory database was not found");
  const [out] = await call(`${api}/${d1.id}/query`, {
    method: "POST",
    body: JSON.stringify({ sql, params }),
  });
  return out.results;
}

/** Active takedowns, and the stored words of the items asked for. */
const storedRecord = recordFile
  ? {
      takedowns: async () => JSON.parse(readFileSync(recordFile, "utf8")).takedowns,
      items: async () => JSON.parse(readFileSync(recordFile, "utf8")).items,
    }
  : {
      takedowns: async () =>
        (
          await d1(
            `SELECT flow, subject_id, detail, ran_at FROM flow_runs
             WHERE flow IN (?1, ?2) AND status = 'active'`,
            [TAKEDOWN_FLOW, SITE_TAKEDOWN_FLOW],
          )
        ).map((r) => ({
          // An own-website one is kept under a government id, which could equal some meeting's.
          meeting_id: r.flow === TAKEDOWN_FLOW ? Number(r.subject_id) : null,
          since: r.ran_at,
          words: JSON.parse(r.detail).words,
        })),
      items: async (ids) =>
        d1(
          `SELECT id item_id, meeting_id, title, section, matter_file, action, updated_at FROM agenda_items
           WHERE id IN (SELECT value FROM json_each(?1))`,
          [JSON.stringify(ids)],
        ),
    };

try {
  const pointer = buildDate
    ? { date: buildDate }
    : JSON.parse((await store.get("latest.json"))?.toString("utf8") ?? "null");
  if (pointer && !isNightlyDate(pointer.date))
    throw new ZenodoFailure(`${buildDate ? "--build-date" : "latest.json"} has a bad date`);
  const manifestBuf = pointer ? await store.get(`${pointer.date}/${NIGHTLY_MANIFEST}`) : null;
  const manifest = manifestBuf ? JSON.parse(manifestBuf.toString("utf8")) : null;
  const state = JSON.parse((await store.get("zenodo.json"))?.toString("utf8") ?? "null");

  const decision = await zenodoDecision(state, manifest);
  if (!decision.deposit && !force) {
    log(`no deposit this month: ${decision.reason}`);
    process.exit(0);
  }
  if (!manifest)
    throw new ZenodoFailure("nothing to deposit: no nightly build has been published yet");
  // Masked text is not the published record (core/src/screen-mode.ts).
  if (SCREEN_MODE !== "full")
    throw new ZenodoFailure("REFUSED: names are masked in this setting; nothing was sent");
  log(`depositing the ${manifest.build_date} build: ${decision.reason}`);
  // Fetch every file first: a missing one must stop the run before any Zenodo draft exists.
  const dir = mkdtempSync(join(tmpdir(), "odw-zenodo-"));
  try {
    const paths = [];
    for (const name of ZENODO_FILES) {
      const buf = await store.get(`${pointer.date}/${name}`);
      if (!buf) throw new ZenodoFailure(`${pointer.date}/${name} is missing from the store`);
      const listed = manifest.files.find((f) => f.name === name)?.sha256;
      if (name !== NIGHTLY_MANIFEST && createHash("sha256").update(buf).digest("hex") !== listed)
        throw new ZenodoFailure(`${pointer.date}/${name} is not the file its manifest lists`);
      if (name === NIGHTLY_MANIFEST && !buf.equals(manifestBuf))
        throw new ZenodoFailure(`${pointer.date}/${name} changed while it was read`);
      const path = join(dir, name);
      writeFileSync(path, buf);
      paths.push([name, path]);
    }

    // What the build says against what the governments published, as stored.
    const takedowns = await storedRecord.takedowns();
    const built = sampleBuiltItems(
      readFileSync(join(dir, nightlyZipName("meetings", "csv"))),
      await zenodoBuildHash(manifest),
      ZENODO_RECORD_SAMPLE,
      new Set(takedowns.map((t) => t.meeting_id)),
    );
    const items = await storedRecord.items(built.map((r) => r.item_id));
    const gate = zenodoRecordGate(built, items, takedowns, manifest.built_at);
    if (!gate.ok) throw new ZenodoFailure(`REFUSED: ${gate.reason}; nothing was sent`);
    log(
      `record check: ${gate.compared} agenda items equal the stored record (${gate.changed} re-read since the build)`,
    );
    if (dryRun) {
      log(
        `dry run: would ${state ? `add a version to record ${state.latest_id}` : "create the record"} with ${ZENODO_FILES.length} files; nothing sent`,
      );
      rmSync(dir, { recursive: true, force: true });
      process.exit(0);
    }

    // A draft: a new version (creating calls are never retried: a lost answer would leave a second draft)
    //  of the record, or the first record.
    let draft;
    if (state) {
      const nv = await zen(
        "new version",
        "POST",
        `${zenodo}/deposit/depositions/${state.latest_id}/actions/newversion`,
      );
      draft = await zen("read draft", "GET", nv.links.latest_draft);
      for (const f of draft.files ?? [])
        await zen(`remove old ${f.filename}`, "DELETE", f.links.self);
    } else {
      draft = await zen("create record", "POST", `${zenodo}/deposit/depositions`, {
        json: {},
        retry: false,
      });
    }
    const where = `draft ${draft.id}: delete it on Zenodo before running again`;
    try {
      for (const [name, path] of paths) {
        await zen(`upload ${name}`, "PUT", `${draft.links.bucket}/${name}`, { file: path });
        log(`uploaded ${name}`);
      }
      await zen("set metadata", "PUT", draft.links.self, {
        json: { metadata: zenodoMetadata(manifest, today) },
      });
      const done = await zen("publish", "POST", draft.links.publish);
      const next = {
        concept_doi: done.conceptdoi,
        version_doi: done.doi,
        latest_id: done.id,
        record_url:
          done.links?.html ??
          done.links?.record_html ??
          `${zenodo.replace(/\/api$/, "")}/records/${done.id}`,
        deposited_at: new Date().toISOString(),
        build_date: manifest.build_date,
        content_hash: await zenodoContentHash(manifest),
      };
      if (!next.concept_doi || !next.version_doi)
        throw new ZenodoFailure(
          `published, but the answer has no DOI: ${JSON.stringify(done).slice(0, 300)}`,
        );
      try {
        await store.put(
          "zenodo.json",
          Buffer.from(`${JSON.stringify(next, null, 2)}\n`),
          "application/json",
        );
      } catch (err) {
        throw new ZenodoFailure(
          `PUBLISHED but zenodo.json was not saved (${err instanceof Error ? err.message : String(err)}). ` +
            `Save this as zenodo.json in the bucket by hand: ${JSON.stringify(next)}`,
        );
      }
      log(`published ${next.version_doi}; concept DOI ${next.concept_doi} (${next.record_url})`);
    } catch (err) {
      if (err instanceof ZenodoFailure && /PUBLISHED/.test(err.message)) throw err;
      throw new ZenodoFailure(`${err instanceof Error ? err.message : String(err)} (${where})`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
} catch (err) {
  process.stderr.write(
    `zenodo deposit failed: ${err instanceof Error ? err.message : String(err)}\n`,
  );
  process.exit(1);
}
