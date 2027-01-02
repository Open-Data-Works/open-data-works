// The nightly public data files, built inside the api Worker's cron (replaces the GitHub schedule
// of scripts/nightly-export.mjs, which stays as a manual fallback). Same files, same manifest,
// same change check, same upload-skip rule and retention (nightly-fingerprint.ts); what differs is
// that no step may hold a table in memory or run past a Worker invocation.
//
// A run is a state machine kept in R2 (`work/state.json`), advanced a bounded step at a time:
//
//   collect  page every table with the same core reads the admin routes use (release-v1.ts,
//            release-export.ts, meetings-page.ts) into parts under `work/parts/<table>/`, at most
//            COLLECT_BUDGET_UNITS of D1 / R2 calls per step, the cursor saved after every part.
//   pack     one zip per step (every pack × csv/parquet): parts are streamed, CSV is deflated, Parquet
//            is written row group by row group, and the zip goes into an R2 multipart upload
//            while its sha256 and every member's sha256 are computed on the way.
//            A pack of NIGHTLY_ALONE_PACKS that fails twice is given up; the others go on.
//   publish  manifest last, then latest.json / state.json / index.json, retention, clean-up.
//
// Exactly one invocation advances a run at a time: the step takes a lease with a conditional R2
// write (`etagMatches`), so overlapping cron ticks and the admin route cannot both work. A step
// that dies leaves its lease to expire (LEASE_MS) and the next tick resumes from the saved state.
import type { NightlyResult } from "./site-events.js";
import { createHash, type Hash } from "node:crypto";
import { Zip, ZipDeflate, ZipPassThrough } from "fflate";
import { ByteWriter, ParquetWriter, schemaFromColumnData } from "hyparquet-writer";
import { isD1Exporting } from "./d1-overload.js";
import { withPublishDecisions } from "./meetings-links.js";
import { listPageExtractionsByGovernment } from "./meetings-page.js";
import { nameScreenStatus } from "./name-screen-run.js";
import { NAME_SCREEN_VERSION } from "./public-title.js";
import {
  NIGHTLY_ALONE_PACKS,
  NIGHTLY_FINGERPRINT_SOURCES,
  REMOVAL_KEYS,
  readRemovals,
  type FingerprintEntry,
  NIGHTLY_FILE_NAMES,
  NIGHTLY_FORMATS,
  NIGHTLY_MANIFEST,
  NIGHTLY_PACKS,
  NightlyError,
  buildNightlyManifest,
  changedPacks,
  isNightlyDate,
  nightlyDatesToPrune,
  nightlyFingerprint,
  nightlyVersionText,
  nightlyZipName,
  sameNightlyContent,
  type NightlyFileInfo,
  type NightlyFingerprint,
  type NightlyFormat,
  type NightlyManifest,
  type NightlyNotRebuilt,
  type NightlyPackId,
  type NightlyTableInfo,
} from "./nightly-fingerprint.js";
import { dataDictionary } from "./data-dictionary.js";
import { countPassed, passedShareNote, type PassedCounts } from "./agenda-outcome.js";
import { emptyAnswerCounts, type AnswerCounts, type DirectoryAnswer } from "./directory-answers.js";
import {
  RELEASE_COLUMNS,
  RELEASE_PAGE_MAX,
  checkReleaseRow,
  releaseExportPage,
  toReleaseCsv,
  type ReleaseRow,
} from "./release-export.js";
import {
  V1_DIRECTORY,
  V1_PAGE_MAX,
  V1_TABLES,
  V1ExportError,
  isV1SqlTable,
  refuseOwnPageMasks,
  shapeMeetingPageRows,
  v1CsvHeader,
  v1CsvLines,
  v1ExportPage,
  v1ParquetColumns,
  type V1Row,
  type V1Table,
} from "./release-v1.js";

type Row = V1Row | ReleaseRow;

/** A step stops starting new pages past this many D1 / R2 calls (a Worker allows 1,000 subrequests). */
export const COLLECT_BUDGET_UNITS = 600;
/** … or past this much wall time (a cron invocation may run 15 minutes). */
export const STEP_BUDGET_MS = 8 * 60 * 1000;
/** A lease no step outlives; a crashed step's lease lapses after this. */
export const LEASE_MS = 12 * 60 * 1000;
/** A run older than this is dropped (its unpublished files deleted) and started over. */
export const RUN_MAX_AGE_MS = 20 * 60 * 60 * 1000;
/** A run whose steps keep starting without one finishing (errors, killed isolates) is dropped after this many. */
export const MAX_STEP_ATTEMPTS = 4;
/** A pack that may fail alone (NIGHTLY_ALONE_PACKS) is given up after this many. */
export const ALONE_PACK_ATTEMPTS = 2;
/** Pages per part object in R2. */
export const PAGES_PER_PART = 5;
/** Rows per Parquet write and per CSV chunk while packing. */
export const PACK_CHUNK_ROWS = 10_000;
/** The directory has ~60 columns a row, so its chunks are smaller. */
export const DIRECTORY_CHUNK_ROWS = 1_000;
/** R2 multipart: every part but the last must be the same size, at least 5 MiB. */
export const UPLOAD_PART_BYTES = 8 * 1024 * 1024;
/** Zip bookkeeping stamp: 1980-01-01 00:00 UTC keeps a zip byte-identical per input. */
const ZIP_EPOCH = Date.UTC(1980, 0, 1);

export const NIGHTLY_WORK_STATE_KEY = "work/state.json";
const PARTS_PREFIX = "work/parts/";

// ---------------------------------------------------------------------------------------------
// Tables: where each comes from and how its columns are typed.

interface TableSource {
  table: V1Table;
  /** D1 / R2 calls one page costs, for the step budget. */
  unitsPerPage: number;
}

/**
 * The most D1 calls one page of EXTRACTIONS_PAGE own-website rows makes: the rows, then their link
 * checks (asked again for links with a new cache tag), document texts and governments
 * (nightly-lookups.test.ts counts them).
 */
export const MEETING_PAGES_UNITS = 11;

/** The directory first, then the v1 tables in file order. */
const SOURCES: readonly TableSource[] = [
  { table: V1_DIRECTORY, unitsPerPage: 4 },
  ...V1_TABLES.map((table) => ({
    table,
    unitsPerPage: table.name === "meeting_pages" ? MEETING_PAGES_UNITS : 1,
  })),
];
const packOf = (table: string): NightlyPackId =>
  NIGHTLY_PACKS.find((p) => p.tables.some((t) => t === table))!.id;
const isFailed = (state: NightlyRunState, pack: NightlyPackId): boolean =>
  (state.failed ?? []).some((f) => f.pack === pack);

/** Notes which pack is being worked on; its attempts count from here. */
async function workOn(
  state: NightlyRunState,
  pack: NightlyPackId,
  checkpoint: () => Promise<void>,
): Promise<boolean> {
  if (state.working === pack) return false;
  state.working = pack;
  state.attempts = 1;
  await checkpoint();
  return true;
}

const sourceOf = (name: string): TableSource => {
  const s = SOURCES.find((x) => x.table.name === name);
  if (!s) throw new NightlyError(`${name}: not a nightly table`);
  return s;
};

type Cursor = { after: number } | { after: string } | { gov: string; after: number };

interface Page {
  rows: Row[];
  next: Cursor | null;
}

/** The reads behind each table; a test replaces them. */
export interface NightlyReads {
  fingerprint(db: D1Database): Promise<NightlyFingerprint>;
  nameScreenPending(db: D1Database): Promise<number>;
  page(db: D1Database, table: V1Table, cursor: Cursor | null): Promise<Page>;
  /** The checks of names removed on request, as they are now. */
  removals(db: D1Database): Promise<Record<string, FingerprintEntry>>;
}

export const EXTRACTIONS_PAGE = 500;

export const defaultReads: NightlyReads = {
  fingerprint: nightlyFingerprint,
  removals: readRemovals,
  nameScreenPending: async (db) => (await nameScreenStatus(db)).pending,
  async page(db, table, cursor) {
    if (table.name === V1_DIRECTORY.name) {
      const after = cursor && typeof cursor.after === "string" ? cursor.after : "";
      const page = await releaseExportPage(db, after, RELEASE_PAGE_MAX);
      if (page.next_after !== null && page.next_after <= after)
        throw new NightlyError("governments: page cursor did not advance");
      return {
        rows: page.rows,
        next: page.next_after === null ? null : { after: page.next_after },
      };
    }
    if (table.name === "meeting_pages") {
      // A cursor of the state-by-state order (before 2026-12-26) cannot be read on from.
      if (cursor && !("gov" in cursor)) throw new NightlyError("meeting_pages: an older cursor");
      const { gov, after } = cursor ?? { gov: "", after: 0 };
      const { items, more } = await listPageExtractionsByGovernment(
        db,
        { gov, id: after },
        EXTRACTIONS_PAGE,
      );
      const decided = await withPublishDecisions(db, items);
      const rows = shapeMeetingPageRows(decided, `after ${gov}`);
      refuseOwnPageMasks(items, rows);
      const last = items.at(-1);
      const next = more && last ? { gov: last.government_id, after: last.id } : null;
      if (next && !(next.gov > gov || (next.gov === gov && next.after > after)))
        throw new NightlyError(`meeting_pages after ${gov}: page cursor did not advance`);
      return { rows, next };
    }
    const name: string = table.name;
    if (!isV1SqlTable(name)) throw new NightlyError("no page reader for " + String(name));
    const after = cursor && typeof cursor.after === "number" ? cursor.after : 0;
    const page = await v1ExportPage(db, name, after, V1_PAGE_MAX);
    if (page.next_after !== null && page.next_after <= after)
      throw new V1ExportError(`${table.name}: page cursor did not advance`);
    return { rows: page.rows, next: page.next_after === null ? null : { after: page.next_after } };
  },
};

// ---------------------------------------------------------------------------------------------
// The run state.

interface TableProgress {
  cursor: Cursor | null;
  parts: number;
  rows: number;
  done: boolean;
}

export interface NightlyRunState {
  version: 1;
  /** UTC build date, the dated folder. */
  date: string;
  built_at: string;
  fingerprint: NightlyFingerprint;
  force: boolean;
  /** The private-name rules its rows are read under; a run from before a rule change is dropped. */
  name_screen?: string;
  stage: "collect" | "pack" | "publish";
  tables: Record<string, TableProgress>;
  /** Counted as the directory's rows are read; absent in a run started before it was counted. */
  answers?: AnswerCounts;
  /** The same of the agenda items. */
  passed?: PassedCounts;
  files: NightlyFileInfo[];
  /** Packs whose data changed (for the log). */
  changed: NightlyPackId[];
  lease_until: string;
  steps: number;
  /** Steps started since one last finished; reset to 0 by every finished step. */
  attempts?: number;
  /** The pack being collected or packed: what a step that never finished was working on. */
  working?: NightlyPackId;
  /** What the last step threw, for `failed`. */
  last_error?: string;
  /** Packs given up on in this run, and why; the others are published without them. */
  failed?: { pack: NightlyPackId; reason: string }[];
}

export interface NightlyDeps {
  db: D1Database;
  bucket: R2Bucket;
  now?: () => Date;
  reads?: NightlyReads;
}

export type NightlyOutcome =
  | { status: "idle" }
  | { status: "unchanged"; changed: [] }
  | { status: "busy" }
  | { status: "refused"; reason: string }
  | { status: "abandoned"; date: string; reason: string }
  | { status: "step"; stage: string; detail: string; done: boolean }
  | {
      status: "published";
      date: string;
      files: number;
      skipped: boolean;
      pruned: string[];
      /** Packs that failed alone, with the reason; absent when none did. */
      failed?: { pack: NightlyPackId; reason: string }[];
    };

const json = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;

async function getJson<T>(bucket: R2Bucket, key: string): Promise<T | null> {
  const obj = await bucket.get(key);
  return obj ? await obj.json() : null;
}

interface Held {
  state: NightlyRunState;
  etag: string;
}

async function readWork(bucket: R2Bucket): Promise<Held | null> {
  const obj = await bucket.get(NIGHTLY_WORK_STATE_KEY);
  if (!obj) return null;
  return { state: await obj.json(), etag: obj.etag };
}

/** Writes the state only if nobody changed it since `etag`; returns the new etag or null. */
async function saveWork(
  bucket: R2Bucket,
  state: NightlyRunState,
  etag: string | null,
): Promise<string | null> {
  const put = await bucket.put(NIGHTLY_WORK_STATE_KEY, json(state), {
    // A first write has nothing to match: starts are made by the daily tick (or the admin route)
    // and a second start in the same instant would write the same fresh state.
    ...(etag === null ? {} : { onlyIf: { etagMatches: etag } }),
    httpMetadata: { contentType: "application/json" },
  });
  return put ? put.etag : null;
}

const partKey = (table: string, n: number): string =>
  `${PARTS_PREFIX}${table}/${String(n).padStart(5, "0")}.jsonl`;

async function deleteAll(bucket: R2Bucket, prefix: string): Promise<void> {
  for (;;) {
    const list = await bucket.list({ prefix, limit: 1000 });
    if (list.objects.length === 0) return;
    await bucket.delete(list.objects.map((o) => o.key));
    if (!list.truncated) return;
  }
}

/** Removes a dropped or finished run's parts (and, when `dateFiles`, its dated files). */
async function cleanUp(
  bucket: R2Bucket,
  state: NightlyRunState,
  dateFiles: boolean,
): Promise<void> {
  await deleteAll(bucket, PARTS_PREFIX);
  if (dateFiles) await bucket.delete(NIGHTLY_FILE_NAMES.map((n) => `${state.date}/${n}`));
  await bucket.delete(NIGHTLY_WORK_STATE_KEY);
}

// ---------------------------------------------------------------------------------------------
// One step.

export interface StepOptions {
  /** Start a new run when none is active (the daily tick, or the admin route). */
  start?: boolean;
  /** Start even if the fingerprint says nothing changed, and publish even if the data is identical. */
  force?: boolean;
  /**
   * The cron's daily start: begin a run only if today has not been checked yet (state.json's
   * checked_at), so a missed or failed 04:45 tick is retried later in the window without
   * re-reading the fingerprint every minute.
   */
  daily?: boolean;
}

/**
 * Advances the nightly run by one bounded step. Safe to call every minute: it returns `idle`
 * without work when there is no run and `start` is not set, and `busy` while another step holds
 * the lease. Throws only on a failure the next step would repeat (the state is kept).
 */
/** True when the dated folder is part of the publication (listed, or what latest.json names). */
async function isPublished(bucket: R2Bucket, date: string): Promise<boolean> {
  const index = (await getJson<{ dates: string[] }>(bucket, "index.json"))?.dates ?? [];
  if (index.includes(date)) return true;
  return (await getJson<{ date: string }>(bucket, "latest.json"))?.date === date;
}

export async function runNightlyStep(
  deps: NightlyDeps,
  opts: StepOptions = {},
): Promise<NightlyOutcome> {
  const now = deps.now?.() ?? new Date();
  const reads = deps.reads ?? defaultReads;
  const { bucket } = deps;

  let held = await readWork(bucket);
  if (held && Date.parse(held.state.lease_until) > now.getTime()) return { status: "busy" };
  const tooOld = held && now.getTime() - Date.parse(held.state.built_at) > RUN_MAX_AGE_MS;
  const attempts = held?.state.attempts ?? 0;
  // Only while collecting or packing: a publish that fails concerns every pack.
  const alone =
    held?.state.working !== undefined &&
    held.state.stage !== "publish" &&
    NIGHTLY_ALONE_PACKS.includes(held.state.working);
  const tooManyAttempts = held && !alone && attempts >= MAX_STEP_ATTEMPTS;
  const oldRules = held && held.state.name_screen !== NAME_SCREEN_VERSION;
  if (held && (tooOld || tooManyAttempts || oldRules)) {
    // Drop the run; its dated files go too unless that date is already the publication.
    await cleanUp(bucket, held.state, !(await isPublished(bucket, held.state.date)));
    const date = held.state.date;
    held = null;
    if (!opts.start)
      return {
        status: "abandoned",
        date,
        reason: tooOld
          ? "older than a day"
          : oldRules
            ? "started under older private-name rules"
            : `${MAX_STEP_ATTEMPTS} steps started without one finishing`,
      };
  }

  if (!held) {
    if (!opts.start) return { status: "idle" };
    return startRun(deps, reads, now, opts);
  }

  // Take the lease: the conditional write fails if another step got there first.
  const state: NightlyRunState = {
    ...held.state,
    steps: held.state.steps + 1,
    attempts: (held.state.attempts ?? 0) + 1,
    lease_until: new Date(now.getTime() + LEASE_MS).toISOString(),
  };
  if (alone && attempts >= ALONE_PACK_ATTEMPTS) {
    // This pack fails alone: go on with what is left.
    const reason = state.last_error ?? "its steps never finished";
    state.failed = [...(state.failed ?? []), { pack: state.working!, reason }];
    delete state.working;
    state.attempts = 1;
  }
  let etag = await saveWork(bucket, state, held.etag);
  if (etag === null) return { status: "busy" };

  const started = Date.now();
  const release = async (finished = false): Promise<void> => {
    if (finished) {
      state.attempts = 0;
      delete state.last_error;
    }
    state.lease_until = new Date(0).toISOString();
    const next = await saveWork(bucket, state, etag);
    if (next !== null) etag = next;
  };
  const checkpoint = async (): Promise<void> => {
    const next = await saveWork(bucket, state, etag);
    if (next === null) throw new NightlyError("the run state changed under this step: stopping");
    etag = next;
  };

  // A deploy can add a table while a run is under way: collect it before packing goes on.
  for (const { table } of SOURCES)
    if (!state.tables[table.name]) {
      state.tables[table.name] = { cursor: null, parts: 0, rows: 0, done: false };
      state.stage = "collect";
    }

  try {
    if (state.stage === "collect") {
      const detail = await collectStep(deps, reads, state, started, checkpoint);
      if (
        SOURCES.every(
          (s) => state.tables[s.table.name]?.done || isFailed(state, packOf(s.table.name)),
        )
      )
        state.stage = "pack";
      await release(true);
      return { status: "step", stage: "collect", detail, done: false };
    }
    if (state.stage === "pack") {
      const detail = await packStep(deps, state, checkpoint);
      if (nextZip(state) === null) state.stage = "publish";
      await release(true);
      return { status: "step", stage: "pack", detail, done: false };
    }
    const again = await recollectRemovals(deps, state).catch((err: unknown) => {
      // The files are ready and only this list is missing: ask again every minute, and do not drop
      // the run after a few tries. The daily report says it waits.
      state.attempts = 0;
      throw err;
    });
    if (again.length > 0) {
      await release(true);
      const detail = `a name was removed since the start: ${again.join(", ")} again`;
      return { status: "step", stage: "publish", detail, done: false };
    }
    const out = await publishRun(deps, state);
    await cleanUp(bucket, state, false);
    return out;
  } catch (err) {
    state.last_error = String(err).slice(0, 500);
    // The daily backup: D1 answers nobody for some minutes. Waiting for it is no failed try.
    if (isD1Exporting(err)) state.attempts = Math.max(0, (state.attempts ?? 0) - 1);
    await release().catch(() => undefined);
    throw err;
  }
}

async function startRun(
  deps: NightlyDeps,
  reads: NightlyReads,
  now: Date,
  opts: StepOptions,
): Promise<NightlyOutcome> {
  const { bucket, db } = deps;
  const force = opts.force === true;
  const today = now.toISOString().slice(0, 10);
  const checked = await getJson<{ checked_at?: string }>(bucket, "state.json");
  if (opts.daily && checked?.checked_at?.slice(0, 10) === today) return { status: "idle" };
  // A dated folder is one day's snapshot, and the site serves it as soon as its manifest exists:
  // a second run on a published date would replace live zips one by one.
  if (await isPublished(bucket, today))
    return opts.daily
      ? { status: "idle" }
      : {
          status: "refused",
          reason: `${today} is already published; a dated folder is one day's snapshot, so the next run is tomorrow's`,
        };
  const pending = await reads.nameScreenPending(db);
  if (pending > 0)
    return {
      status: "refused",
      reason: `${pending} agenda items are not screened for private names: run the name screen first`,
    };
  const builtAt = now.toISOString();
  if (!isNightlyDate(builtAt.slice(0, 10))) throw new NightlyError(`not a timestamp: ${builtAt}`);
  const lastPointer = await getJson<{ date: string }>(bucket, "latest.json");
  const lastManifest = lastPointer
    ? await getJson<NightlyManifest>(bucket, `${lastPointer.date}/${NIGHTLY_MANIFEST}`)
    : null;
  if (lastPointer && !lastManifest)
    throw new NightlyError(`latest.json points at ${lastPointer.date} but its manifest is missing`);
  const published = await getJson<{ fingerprint: NightlyFingerprint }>(bucket, "state.json");
  const fingerprint = await reads.fingerprint(db);
  const changed = changedPacks(published?.fingerprint ?? lastManifest?.fingerprint, fingerprint);
  if (changed.length === 0 && !force) {
    // Remember today's check (the cron's daily start reads it); the fingerprint is unchanged.
    await bucket.put("state.json", json({ fingerprint, checked_at: now.toISOString() }));
    return { status: "unchanged", changed: [] };
  }
  const state: NightlyRunState = {
    version: 1,
    date: builtAt.slice(0, 10),
    built_at: builtAt,
    fingerprint,
    force,
    name_screen: NAME_SCREEN_VERSION,
    stage: "collect",
    tables: Object.fromEntries(
      SOURCES.map((s) => [s.table.name, { cursor: null, parts: 0, rows: 0, done: false }]),
    ),
    files: [],
    changed,
    lease_until: new Date(0).toISOString(),
    steps: 0,
    attempts: 0,
  };
  const etag = await saveWork(bucket, state, null);
  if (etag === null) return { status: "busy" };
  return {
    status: "step",
    stage: "start",
    detail: `changed: ${changed.join(", ") || "(forced)"}`,
    done: false,
  };
}

// ---------------------------------------------------------------------------------------------
// Collect.

/**
 * `answers` with these rows added, or null when they cannot be counted. A count is never a reason to
 * stop the build: from then on this run has none, and its manifest says nothing about answers.
 */
function countAnswers(answers: AnswerCounts, rows: Row[]): AnswerCounts | null {
  try {
    for (const r of rows) {
      const answer = r["directory_status"] as DirectoryAnswer;
      answers.governments[answer]++;
      answers.population[answer] += Number(r["population"] ?? 0);
    }
    // An answer this code does not know, or a population that is no number, leaves a NaN.
    const all = [...Object.values(answers.governments), ...Object.values(answers.population)];
    return all.every(Number.isFinite) ? answers : null;
  } catch {
    return null;
  }
}

async function collectStep(
  deps: NightlyDeps,
  reads: NightlyReads,
  state: NightlyRunState,
  started: number,
  checkpoint: () => Promise<void>,
): Promise<string> {
  let units = 0;
  let pages = 0;
  const outOfBudget = (next: number): boolean =>
    units + next > COLLECT_BUDGET_UNITS || Date.now() - started > STEP_BUDGET_MS;
  for (const source of SOURCES) {
    const progress = state.tables[source.table.name]!;
    const pack = packOf(source.table.name);
    if (progress.done || isFailed(state, pack)) continue;
    if (await workOn(state, pack, checkpoint)) units += 1;
    while (!progress.done) {
      if (outOfBudget(source.unitsPerPage * PAGES_PER_PART + 2)) {
        return `${pages} pages; budget used at ${source.table.name} (${progress.rows} rows)`;
      }
      const lines: string[] = [];
      let rows = 0;
      let cursor = progress.cursor;
      let done = false;
      // Kept with the cursor below, like the rows: a table read again from its start, or a part
      // read again after an error, is counted once.
      const isDirectory = source.table.name === V1_DIRECTORY.name;
      let answers: AnswerCounts | null = !isDirectory
        ? null
        : cursor === null
          ? emptyAnswerCounts()
          : structuredClone(state.answers ?? null);
      const isItems = source.table.name === "agenda_items";
      let passed: PassedCounts | undefined = !isItems
        ? undefined
        : cursor === null
          ? { passed: 0, not_approved: 0 }
          : state.passed;
      for (let p = 0; p < PAGES_PER_PART && !done; p++) {
        const page = await reads.page(deps.db, source.table, cursor);
        units += source.unitsPerPage;
        pages++;
        for (const r of page.rows) lines.push(`${JSON.stringify(r)}\n`);
        if (answers) answers = countAnswers(answers, page.rows);
        if (passed) passed = countPassed(passed, page.rows);
        rows += page.rows.length;
        cursor = page.next;
        done = page.next === null;
      }
      if (lines.length > 0) {
        await deps.bucket.put(partKey(source.table.name, progress.parts), lines.join(""));
        units += 1;
        progress.parts++;
      }
      progress.cursor = cursor;
      progress.rows += rows;
      progress.done = done;
      if (answers) state.answers = answers;
      else if (isDirectory) delete state.answers;
      if (passed) state.passed = passed;
      await checkpoint();
      units += 1;
    }
  }
  return `${pages} pages; all tables collected`;
}

/** The rows of one table, in order, in chunks, read back from its parts. */
async function* readRows(
  bucket: R2Bucket,
  table: string,
  parts: number,
  chunkRows: number,
): AsyncGenerator<Row[]> {
  let chunk: Row[] = [];
  for (let n = 0; n < parts; n++) {
    const obj = await bucket.get(partKey(table, n));
    if (!obj) throw new NightlyError(`${partKey(table, n)} is missing`);
    for (const line of (await obj.text()).split("\n")) {
      if (line === "") continue;
      chunk.push(JSON.parse(line) as Row);
      if (chunk.length >= chunkRows) {
        yield chunk;
        chunk = [];
      }
    }
  }
  if (chunk.length > 0) yield chunk;
}

// ---------------------------------------------------------------------------------------------
// Pack: one zip, streamed.

const enc = new TextEncoder();

/** Collects bytes and hands out exact `size` slices (R2 multipart wants equal parts). */
class PartBuffer {
  private chunks: Uint8Array[] = [];
  private length = 0;
  push(chunk: Uint8Array): void {
    if (chunk.length === 0) return;
    this.chunks.push(chunk);
    this.length += chunk.length;
  }
  get size(): number {
    return this.length;
  }
  /** Removes and returns the first `size` bytes (or everything, when `size` is larger). */
  take(size: number): Uint8Array {
    const n = Math.min(size, this.length);
    const out = new Uint8Array(n);
    let at = 0;
    while (at < n) {
      const head = this.chunks[0]!;
      const want = n - at;
      if (head.length <= want) {
        out.set(head, at);
        at += head.length;
        this.chunks.shift();
      } else {
        out.set(head.subarray(0, want), at);
        this.chunks[0] = head.subarray(want);
        at += want;
      }
    }
    this.length -= n;
    return out;
  }
}

/** CSV text of one table, header first; rows arrive in chunks. */
function csvHeaderOf(table: V1Table): string {
  return table.name === V1_DIRECTORY.name ? `${RELEASE_COLUMNS.join(",")}\r\n` : v1CsvHeader(table);
}
function csvBodyOf(table: V1Table, rows: readonly Row[]): string {
  if (table.name !== V1_DIRECTORY.name) return v1CsvLines(table, rows);
  return toReleaseCsv(rows).slice(csvHeaderOf(table).length);
}

/**
 * The directory's rows, each checked, and refused unless government ids strictly increase: the
 * page reads are keyset-ordered by id, so a repeat or a step back means a page was read twice or
 * out of order (mergeReleaseRows' check, without holding every wide row in memory at once).
 */
async function* directoryChunks(bucket: R2Bucket, parts: number): AsyncGenerator<Row[]> {
  let last = "";
  let n = 0;
  for await (const chunk of readRows(bucket, V1_DIRECTORY.name, parts, DIRECTORY_CHUNK_ROWS)) {
    for (const raw of chunk) {
      const row = checkReleaseRow(raw, `governments row ${++n}`);
      const id = row["government_id"] as string;
      if (id <= last) throw new NightlyError(`government ${id} appears twice or out of order`);
      last = id;
    }
    yield chunk;
  }
}

interface MemberResult {
  table: string;
  rows: number;
  governments: number;
  name: string;
  sha256: string;
}

/**
 * Builds <pack>-<format>.zip into `key` and returns its manifest entry. Members in pack order,
 * then the data dictionary, then VERSION.txt (the order packZip uses).
 */
export async function buildZip(
  deps: Pick<NightlyDeps, "bucket">,
  state: Pick<NightlyRunState, "date" | "tables">,
  pack: (typeof NIGHTLY_PACKS)[number],
  format: NightlyFormat,
  key: string,
): Promise<NightlyFileInfo> {
  const { bucket } = deps;
  const upload = await bucket.createMultipartUpload(key, {
    httpMetadata: { contentType: "application/zip" },
  });
  const uploaded: R2UploadedPart[] = [];
  const buffer = new PartBuffer();
  const zipHash: Hash = createHash("sha256");
  let zipBytes = 0;
  let failure: unknown = null;
  const zip = new Zip((err, chunk) => {
    if (err) {
      failure = err;
      return;
    }
    zipHash.update(chunk);
    zipBytes += chunk.length;
    buffer.push(chunk);
  });
  const flushParts = async (final: boolean): Promise<void> => {
    if (failure) throw failure instanceof Error ? failure : new NightlyError("zip stream failed");
    while (buffer.size >= UPLOAD_PART_BYTES || (final && buffer.size > 0)) {
      uploaded.push(await upload.uploadPart(uploaded.length + 1, buffer.take(UPLOAD_PART_BYTES)));
    }
  };
  const content = createHash("sha256");
  const members: MemberResult[] = [];
  try {
    for (const tableName of pack.tables) {
      const table = sourceOf(tableName).table;
      const progress = state.tables[tableName]!;
      const name = `${table.file}.${format}`;
      const file =
        format === "csv"
          ? Object.assign(new ZipDeflate(name, { level: 6 }), { mtime: ZIP_EPOCH })
          : Object.assign(new ZipPassThrough(name), { mtime: ZIP_EPOCH });
      zip.add(file);
      const memberHash = createHash("sha256");
      const push = (bytes: Uint8Array, final: boolean): void => {
        memberHash.update(bytes);
        file.push(bytes, final);
      };
      const governments = new Set<string>();
      let rows = 0;
      const chunks: AsyncIterable<Row[]> =
        table.name === V1_DIRECTORY.name
          ? directoryChunks(bucket, progress.parts)
          : readRows(bucket, table.name, progress.parts, PACK_CHUNK_ROWS);

      let writer: ParquetWriter | null = null;
      const sink = new ParquetSink((bytes) => {
        memberHash.update(bytes);
        file.push(bytes, false);
      });
      if (format === "csv") push(enc.encode(csvHeaderOf(table)), false);
      for await (const chunk of chunks) {
        rows += chunk.length;
        for (const r of chunk) {
          const g = r["government_id"];
          if (typeof g === "string") governments.add(g);
        }
        if (format === "csv") {
          push(enc.encode(csvBodyOf(table, chunk)), false);
        } else {
          const columnData = v1ParquetColumns(table, chunk);
          writer ??= new ParquetWriter({
            writer: sink,
            schema: schemaFromColumnData({ columnData }),
          });
          await writer.write({ columnData });
        }
        await flushParts(false);
      }
      if (rows !== progress.rows)
        throw new NightlyError(
          `${table.name}: parts hold ${rows} rows, the run counted ${progress.rows}`,
        );
      if (format === "csv") {
        file.push(new Uint8Array(0), true);
      } else {
        if (!writer) {
          const columnData = v1ParquetColumns(table, []);
          writer = new ParquetWriter({
            writer: sink,
            schema: schemaFromColumnData({ columnData }),
          });
        }
        await writer.finish();
        file.push(new Uint8Array(0), true);
      }
      const sha = memberHash.digest("hex");
      content.update(`${name}\0${sha}\n`);
      members.push({ table: tableName, rows, governments: governments.size, name, sha256: sha });
      await flushParts(false);
    }
    // The dictionary and VERSION.txt are part of the zip, not of the data hash.
    const level = format === "csv" ? 6 : 0;
    for (const [name, text] of [
      ["DATA-DICTIONARY.md", dataDictionary()],
      ["VERSION.txt", nightlyVersionText(state.date, pack.id, format)],
    ] as const) {
      const file =
        level > 0
          ? Object.assign(new ZipDeflate(name, { level: 6 }), { mtime: ZIP_EPOCH })
          : Object.assign(new ZipPassThrough(name), { mtime: ZIP_EPOCH });
      zip.add(file);
      file.push(enc.encode(text), true);
    }
    zip.end();
    await flushParts(true);
    await upload.complete(uploaded);
  } catch (err) {
    await upload.abort().catch(() => undefined);
    throw err;
  }
  if (zipBytes === 0) throw new NightlyError(`${key}: empty file`);
  const tables: NightlyTableInfo[] = members.map((m) => ({
    table: m.table,
    rows: m.rows,
    governments: m.governments,
  }));
  return {
    name: nightlyZipName(pack.id, format),
    pack: pack.id,
    format,
    rows: tables.reduce((n, t) => n + t.rows, 0),
    tables,
    bytes: zipBytes,
    sha256: zipHash.digest("hex"),
    content_sha256: content.digest("hex"),
  };
}

/** A Parquet byte sink: the writer's buffer is drained into `emit` as it grows. */
class ParquetSink extends ByteWriter {
  constructor(private readonly emit: (bytes: Uint8Array) => void) {
    super(1 << 20);
    const drain = (): void => {
      if (this.index > 0) {
        this.emit(new Uint8Array(this.buffer.slice(0, this.index)));
        this.index = 0;
      }
    };
    const ensure = this.ensure.bind(this);
    this.ensure = (size: number): void => {
      if (this.index > 1 << 20) drain();
      ensure(size);
    };
    this.finish = drain;
    (this as unknown as { flush: () => void }).flush = drain;
  }
  override getBuffer(): ArrayBuffer {
    throw new Error("getBuffer is not supported by ParquetSink");
  }
  override getBytes(): Uint8Array<ArrayBuffer> {
    throw new Error("getBytes is not supported by ParquetSink");
  }
}

/** The next zip to build, or null when every pack that did not fail has both. */
function nextZip(
  state: NightlyRunState,
): { pack: (typeof NIGHTLY_PACKS)[number]; format: NightlyFormat } | null {
  const have = new Set(state.files.map((f) => f.name));
  for (const pack of NIGHTLY_PACKS)
    for (const format of NIGHTLY_FORMATS)
      if (!isFailed(state, pack.id) && !have.has(nightlyZipName(pack.id, format)))
        return { pack, format };
  return null;
}

async function packStep(
  deps: NightlyDeps,
  state: NightlyRunState,
  checkpoint: () => Promise<void>,
): Promise<string> {
  const next = nextZip(state);
  if (!next) return "nothing left to pack";
  await workOn(state, next.pack.id, checkpoint);
  const name = nightlyZipName(next.pack.id, next.format);
  const info = await buildZip(deps, state, next.pack, next.format, `${state.date}/${name}`);
  state.files.push(info);
  return `${name}: ${info.tables.map((t) => `${t.table} ${t.rows}`).join(", ")}; ${info.bytes} bytes`;
}

// ---------------------------------------------------------------------------------------------
// Publish.

const sameEntry = (a: FingerprintEntry | undefined, b: FingerprintEntry | undefined): boolean =>
  a?.rows === b?.rows && a?.latest === b?.latest;

/**
 * Names removed on request (or put back) since this run read its checks: the packs that show such
 * text are collected and packed again, so no file is published with a name removed before it. Throws
 * when the list cannot be read: the step is tried again, and nothing is published unchecked.
 */
async function recollectRemovals(
  deps: NightlyDeps,
  state: NightlyRunState,
): Promise<NightlyPackId[]> {
  // Already the publication (an earlier try got that far): its live files are not replaced one by
  // one, and the next build sees the change.
  if ((await getJson<{ date: string }>(deps.bucket, "latest.json"))?.date === state.date) return [];
  const now = await (deps.reads ?? defaultReads).removals(deps.db);
  const again: NightlyPackId[] = [];
  for (const pack of NIGHTLY_PACKS) {
    const checks = { ...state.fingerprint[pack.id] };
    const moved = NIGHTLY_FINGERPRINT_SOURCES[pack.id].filter(
      ({ key }) => now[key] && !sameEntry(checks[key], now[key]),
    );
    if (moved.length === 0) continue;
    for (const { key } of moved) checks[key] = now[key]!;
    state.fingerprint = { ...state.fingerprint, [pack.id]: checks };
    // One given up on has no new files; publishRun sees to its old ones.
    if (isFailed(state, pack.id)) continue;
    for (const t of pack.tables) state.tables[t] = { cursor: null, parts: 0, rows: 0, done: false };
    state.files = state.files.filter((f) => f.pack !== pack.id);
    again.push(pack.id);
  }
  if (again.length > 0) {
    state.stage = "collect";
    // An earlier try at publishing may have written the manifest, which makes the folder readable,
    // or removed the zips of a build that said nothing new.
    await deps.bucket.delete(`${state.date}/${NIGHTLY_MANIFEST}`);
    const there = await Promise.all(
      state.files.map((f) => deps.bucket.head(`${state.date}/${f.name}`)),
    );
    state.files = state.files.filter((_, i) => there[i]);
  }
  return again;
}

/**
 * Whether a name was removed on request (or one put back) since the last build. A pack that shows
 * such names then has no files until it is built again: a removal must not wait for that. Compared
 * with the meetings pack's checks, which are in every manifest, also after a night this pack
 * failed; this run's own were read again just now (recollectRemovals).
 */
function removalSince(
  last: NightlyManifest | null,
  now: NightlyFingerprint,
  pack: NightlyPackId,
): boolean {
  return NIGHTLY_FINGERPRINT_SOURCES[pack].some(({ key }) => {
    if (!REMOVAL_KEYS.includes(key)) return false;
    const before = last?.fingerprint.meetings?.[key];
    return !before || !sameEntry(before, now.meetings[key]);
  });
}

/**
 * Copies the last build's files of a pack this run could not make into its folder. Any trouble
 * means the pack has no files in this build: it must not stop the others.
 */
async function keepLastFiles(
  bucket: R2Bucket,
  date: string,
  last: NightlyManifest | null,
  pack: NightlyPackId,
): Promise<{ files: NightlyFileInfo[]; from: string | null }> {
  const files = (last?.files ?? []).filter((f) => f.pack === pack);
  const names = NIGHTLY_FORMATS.map((format) => nightlyZipName(pack, format));
  try {
    if (last && files.length === NIGHTLY_FORMATS.length) {
      if (last.build_date !== date)
        for (const f of files) {
          const old = await bucket.get(`${last.build_date}/${f.name}`);
          if (!old || old.size !== f.bytes) throw new NightlyError(`${f.name}: not as published`);
          await bucket.put(`${date}/${f.name}`, old.body, {
            httpMetadata: { contentType: "application/zip" },
          });
        }
      const from = last.not_rebuilt?.find((n) => n.pack === pack)?.files_from ?? last.build_date;
      return { files, from };
    }
  } catch {
    // Fall through: no files.
  }
  await bucket.delete(names.map((n) => `${date}/${n}`));
  return { files: [], from: null };
}

async function publishRun(deps: NightlyDeps, state: NightlyRunState): Promise<NightlyOutcome> {
  const { bucket } = deps;
  const lastPointer = await getJson<{ date: string }>(bucket, "latest.json");
  const lastManifest = lastPointer
    ? await getJson<NightlyManifest>(bucket, `${lastPointer.date}/${NIGHTLY_MANIFEST}`)
    : null;
  const failed = state.failed ?? [];
  const files = state.files.filter((f) => !isFailed(state, f.pack));
  const fingerprint = { ...state.fingerprint };
  const notRebuilt: NightlyNotRebuilt[] = [];
  for (const { pack } of failed) {
    // Its old files, unless they may show a removed name, and no fingerprint: the next night sees a
    // change and builds it again.
    const old = removalSince(lastManifest, state.fingerprint, pack) ? null : lastManifest;
    const kept = await keepLastFiles(bucket, state.date, old, pack);
    files.push(...kept.files);
    notRebuilt.push({ pack, files_from: kept.from });
    fingerprint[pack] = {};
  }
  const manifest = buildNightlyManifest({
    builtAt: state.built_at,
    files,
    fingerprint,
    notRebuilt,
    directoryAnswers: state.answers,
    agendaPassed: state.passed,
  });
  const alsoFailed = failed.length > 0 ? { failed } : {};
  const index = (await getJson<{ dates: string[] }>(bucket, "index.json")) ?? { dates: [] };
  // latest.json already naming this date means an earlier try of this very publish got that far
  // (index.json is written after it): the folder is live, so never delete it or skip the pointers.
  const alreadyLive = lastPointer?.date === state.date;
  const wasPublished = index.dates.includes(state.date) || alreadyLive;

  // Identical data: drop this build's zips (unless the date was already published), refresh only
  // the check state so tomorrow's change check starts from today's fingerprint.
  if (!state.force && !alreadyLive && sameNightlyContent(lastManifest, manifest)) {
    if (!wasPublished) {
      await bucket.delete(NIGHTLY_FILE_NAMES.map((n) => `${state.date}/${n}`));
    }
    await bucket.put("state.json", json({ fingerprint, checked_at: state.built_at }));
    return {
      status: "published",
      date: state.date,
      files: 0,
      skipped: true,
      pruned: [],
      ...alsoFailed,
    };
  }

  await bucket.put(`${state.date}/${NIGHTLY_MANIFEST}`, json(manifest), {
    httpMetadata: { contentType: "application/json" },
  });
  const back = await getJson<NightlyManifest>(bucket, `${state.date}/${NIGHTLY_MANIFEST}`);
  if (!back || back.built_at !== state.built_at)
    throw new NightlyError(`${state.date}/${NIGHTLY_MANIFEST} did not read back as written`);
  for (const f of manifest.files) {
    const head = await bucket.head(`${state.date}/${f.name}`);
    if (!head || head.size !== f.bytes)
      throw new NightlyError(
        `${state.date}/${f.name}: stored ${head?.size ?? "nothing"}, expected ${f.bytes} bytes`,
      );
  }
  const finished = (deps.now?.() ?? new Date()).toISOString();
  await bucket.put(
    "latest.json",
    json({ date: state.date, built_at: state.built_at, finished_at: finished }),
    { httpMetadata: { contentType: "application/json" } },
  );
  await bucket.put("state.json", json({ fingerprint, checked_at: state.built_at }));
  // The last build may have gone live without reaching the index: listed now, it is pruned in time.
  const live = lastPointer ? [lastPointer.date] : [];
  const dates = [...new Set([...index.dates, ...live, state.date])].sort();
  const prune = nightlyDatesToPrune(dates);
  for (const d of prune) await bucket.delete(NIGHTLY_FILE_NAMES.map((n) => `${d}/${n}`));
  await bucket.put("index.json", json({ dates: dates.filter((d) => !prune.includes(d)) }), {
    httpMetadata: { contentType: "application/json" },
  });
  return {
    status: "published",
    date: state.date,
    files: manifest.files.length,
    skipped: false,
    pruned: prune,
    ...alsoFailed,
  };
}

// ---------------------------------------------------------------------------------------------
// Status, for GET /admin/export-nightly/status.

export interface NightlyStatus {
  run: null | {
    date: string;
    stage: string;
    steps: number;
    changed: string[];
    started_at: string;
    leased_until: string;
    tables: Record<string, { rows: number; parts: number; done: boolean }>;
    files_packed: number;
  };
  /** built_at is when the build started; finished_at is absent on builds before 2026-12-26. */
  latest: { date: string; built_at: string; finished_at?: string } | null;
  manifest_files: number | null;
}

/** Today's file job for the daily report, read from the bucket: a run that stopped wrote no row. */
export async function nightlyResult(bucket: R2Bucket, now: Date): Promise<NightlyResult> {
  const day = now.toISOString().slice(0, 10);
  const latest = await getJson<{ date: string; built_at: string }>(bucket, "latest.json");
  const last = latest ? `the files of ${latest.date} are up` : "no files are up";
  if (latest?.date === day) {
    const m = await getJson<NightlyManifest>(bucket, `${day}/${NIGHTLY_MANIFEST}`);
    const old = (m?.not_rebuilt ?? []).map(
      (p) => `${p.pack}: ${p.files_from ? `files of ${p.files_from}` : "no files"}`,
    );
    const moved = m?.agenda_passed ? passedShareNote(m.agenda_passed) : null;
    if (old.length === 0)
      return {
        status: "published",
        note: moved ? `${day}; ${moved}` : day,
        problem: moved !== null,
      };
    const note = [...old, ...(moved ? [moved] : [])].join(", ");
    return { status: "published, with packs not rebuilt", note, problem: true };
  }
  const held = await readWork(bucket);
  if (held) {
    const { stage, last_error: error } = held.state;
    const why = error ? `, last error: ${error.slice(0, 200)}` : "";
    return { status: "NOT FINISHED", note: `at ${stage}${why}; ${last}`, problem: true };
  }
  const checked = (await getJson<{ checked_at?: string }>(bucket, "state.json"))?.checked_at;
  if (checked?.slice(0, 10) === day)
    return { status: "nothing changed", note: last, problem: false };
  return { status: "NOT BUILT TODAY", note: `see the logs; ${last}`, problem: true };
}

/** What the last build's manifest says each public table holds; null before the first build. */
export interface NightlyCounts {
  /** UTC build date. */
  date: string;
  /** Null for a build that did not count them. */
  answers: AnswerCounts | null;
  tables: (NightlyTableInfo & {
    label: string;
    /** The older build this pack's files came from, when the last one could not make them. */
    filesFrom: string | null;
  })[];
}

export async function nightlyCounts(bucket: R2Bucket): Promise<NightlyCounts | null> {
  const latest = await getJson<{ date: string }>(bucket, "latest.json");
  const m = latest
    ? await getJson<NightlyManifest>(bucket, `${latest.date}/${NIGHTLY_MANIFEST}`)
    : null;
  if (!m) return null;
  return {
    date: m.build_date,
    answers: m.directory_answers ?? null,
    // Every pack is there once per format, with the same rows.
    tables: m.files
      .filter((f) => f.format === NIGHTLY_FORMATS[0])
      .flatMap((f) =>
        f.tables.map((t) => ({
          ...t,
          label: NIGHTLY_PACKS.find((p) => p.id === f.pack)?.label ?? f.pack,
          filesFrom: m.not_rebuilt?.find((p) => p.pack === f.pack)?.files_from ?? null,
        })),
      ),
  };
}

export async function nightlyStatus(bucket: R2Bucket): Promise<NightlyStatus> {
  const held = await readWork(bucket);
  const latest = await getJson<NonNullable<NightlyStatus["latest"]>>(bucket, "latest.json");
  const manifest = latest
    ? await getJson<NightlyManifest>(bucket, `${latest.date}/${NIGHTLY_MANIFEST}`)
    : null;
  return {
    run: held
      ? {
          date: held.state.date,
          stage: held.state.stage,
          steps: held.state.steps,
          changed: held.state.changed,
          started_at: held.state.built_at,
          leased_until: held.state.lease_until,
          tables: Object.fromEntries(
            Object.entries(held.state.tables).map(([k, v]) => [
              k,
              { rows: v.rows, parts: v.parts, done: v.done },
            ]),
          ),
          files_packed: held.state.files.length,
        }
      : null,
    latest,
    manifest_files: manifest ? manifest.files.length : null,
  };
}
