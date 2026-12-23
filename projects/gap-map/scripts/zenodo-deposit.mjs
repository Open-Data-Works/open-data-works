#!/usr/bin/env node
// The monthly Zenodo deposit (.github/workflows/zenodo.yml): publishes the latest nightly files as
// a new version of ONE Zenodo concept record (the concept DOI always resolves to the latest
// version), only when the data differs from the last deposit.
//
//   ZENODO_TOKEN=... node projects/gap-map/scripts/zenodo-deposit.mjs \
//     [--bucket civic-exports | --store-dir DIR] [--zenodo-api https://sandbox.zenodo.org/api]
//     [--force] [--dry-run] [--today YYYY-MM-DD] [--build-date YYYY-MM-DD]
//     [--privacy-checks FILE]
//
// A deposit is permanent, so it is refused (exit 1, nothing sent, --force or not) unless a passing
// privacy check of the exact build is recorded in projects/gap-map/privacy-checks.json (PrivacyCheck
// in core/src/zenodo.ts). The refusal prints the build_hash to record. --build-date deposits a
// checked dated build instead of the newest one.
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
  ZENODO_FILES,
  isNightlyDate,
  zenodoContentHash,
  zenodoDecision,
  zenodoMetadata,
  zenodoPrivacyGate,
} from "../core/dist/index.js";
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
const checksFile = option(
  args,
  "privacy-checks",
  new URL("../privacy-checks.json", import.meta.url).pathname,
);

// A rehearsal may bring its own record; the real host takes only the committed one.
if (args.includes("--privacy-checks") && /^https:\/\/zenodo\.org(?:\/|$)/.test(zenodo)) {
  process.stderr.write("--privacy-checks is for rehearsals: it cannot be used with zenodo.org\n");
  process.exit(2);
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
  let checks;
  try {
    checks = JSON.parse(readFileSync(checksFile, "utf8"));
  } catch (err) {
    throw new ZenodoFailure(
      `REFUSED: the privacy check record is unreadable (${err instanceof Error ? err.message : String(err)}); nothing was sent`,
    );
  }
  const gate = await zenodoPrivacyGate(checks, manifest);
  if (!gate.ok) throw new ZenodoFailure(`REFUSED: ${gate.reason}; nothing was sent`);
  log(`privacy check: ${gate.report}`);
  log(`depositing the ${manifest.build_date} build: ${decision.reason}`);
  if (dryRun) {
    log(
      `dry run: would ${state ? `add a version to record ${state.latest_id}` : "create the record"} with ${ZENODO_FILES.length} files; nothing sent`,
    );
    process.exit(0);
  }

  // Fetch every file first: a missing one must stop the run before any Zenodo draft exists.
  const dir = mkdtempSync(join(tmpdir(), "odw-zenodo-"));
  try {
    const paths = [];
    for (const name of ZENODO_FILES) {
      const buf = await store.get(`${pointer.date}/${name}`);
      if (!buf) throw new ZenodoFailure(`${pointer.date}/${name} is missing from the store`);
      // The check covers the files the manifest names, so the bytes sent must be those files.
      const listed = manifest.files.find((f) => f.name === name)?.sha256;
      if (name !== NIGHTLY_MANIFEST && createHash("sha256").update(buf).digest("hex") !== listed)
        throw new ZenodoFailure(`${pointer.date}/${name} is not the file its manifest lists`);
      if (name === NIGHTLY_MANIFEST && !buf.equals(manifestBuf))
        throw new ZenodoFailure(`${pointer.date}/${name} changed since the privacy check was read`);
      const path = join(dir, name);
      writeFileSync(path, buf);
      paths.push([name, path]);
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
