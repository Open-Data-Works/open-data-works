// The nightly job inside the Worker (core/src/nightly-job.ts) against an in-memory R2 bucket and
// scripted page reads: the whole run (start, collect, pack, publish), the files it writes, and
// the ways it must not misbehave (a second step while one holds the lease, a stale run, an
// unscreened title, an unchanged database, identical data).
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { parquetReadObjects } from "hyparquet";
import { unzipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { dataDictionary } from "../data-dictionary.js";
import {
  NIGHTLY_FILE_NAMES,
  NIGHTLY_KEEP,
  NIGHTLY_ALONE_PACKS,
  NIGHTLY_PACKS,
  NIGHTLY_FINGERPRINT_SOURCES,
  type NightlyFingerprint,
  type NightlyManifest,
} from "../nightly-fingerprint.js";
import {
  ALONE_PACK_ATTEMPTS,
  COLLECT_BUDGET_UNITS,
  MAX_STEP_ATTEMPTS,
  LEASE_MS,
  PAGES_PER_PART,
  RUN_MAX_AGE_MS,
  nightlyCounts,
  nightlyResult,
  nightlyStatus,
  runNightlyStep,
  type NightlyOutcome,
  type NightlyReads,
  NIGHTLY_WORK_STATE_KEY,
  type NightlyRunState,
} from "../nightly-job.js";
import type { AnswerCounts } from "../directory-answers.js";
import {
  V1_DIRECTORY,
  V1_TABLES,
  v1CsvHeader,
  v1CsvLines,
  type V1Row,
  type V1Table,
} from "../release-v1.js";
import { RELEASE_COLUMNS, shapeReleaseRows, toReleaseCsv } from "../release-export.js";

// ---- an in-memory R2 ---------------------------------------------------------------------

function memoryBucket() {
  const objects = new Map<string, { body: Uint8Array; etag: string }>();
  let n = 0;
  const toBytes = (v: unknown): Uint8Array =>
    typeof v === "string" ? new TextEncoder().encode(v) : (v as Uint8Array);
  const object = (key: string) => {
    const o = objects.get(key);
    if (!o) return null;
    return {
      key,
      etag: o.etag,
      size: o.body.length,
      body: o.body,
      text: async () => new TextDecoder().decode(o.body),
      json: async () => JSON.parse(new TextDecoder().decode(o.body)) as unknown,
      arrayBuffer: async () =>
        o.body.buffer.slice(o.body.byteOffset, o.body.byteOffset + o.body.length),
    };
  };
  const bucket = {
    get: async (key: string) => object(key),
    head: async (key: string) => object(key),
    put: async (key: string, body: unknown, opts?: { onlyIf?: { etagMatches?: string } }) => {
      const have = objects.get(key);
      if (opts?.onlyIf?.etagMatches !== undefined && have?.etag !== opts.onlyIf.etagMatches)
        return null;
      objects.set(key, { body: toBytes(body), etag: `e${++n}` });
      return object(key);
    },
    delete: async (keys: string | string[]) => {
      for (const k of Array.isArray(keys) ? keys : [keys]) objects.delete(k);
    },
    list: async (opts?: { prefix?: string; limit?: number }) => ({
      objects: [...objects.keys()]
        .filter((k) => k.startsWith(opts?.prefix ?? ""))
        .sort()
        .slice(0, opts?.limit ?? 1000)
        .map((key) => ({ key })),
      truncated: false,
    }),
    createMultipartUpload: async (key: string) => {
      const parts: Uint8Array[] = [];
      return {
        uploadPart: async (partNumber: number, data: Uint8Array) => {
          parts[partNumber - 1] = data;
          return { partNumber, etag: `p${partNumber}` };
        },
        complete: async () => {
          const size = parts.reduce((s, p) => s + p.length, 0);
          const out = new Uint8Array(size);
          let at = 0;
          for (const p of parts) {
            out.set(p, at);
            at += p.length;
          }
          objects.set(key, { body: out, etag: `e${++n}` });
          return object(key);
        },
        abort: async () => {},
      };
    },
  } as unknown as R2Bucket;
  return { bucket, objects };
}

// ---- scripted reads ----------------------------------------------------------------------

const rowFor = (table: V1Table, n: number): V1Row => {
  const row: V1Row = {};
  for (const c of table.columns) {
    if (c.name === "government_id") row[c.name] = `${1000 + (n % 7)}`;
    else if (c.type !== "string") row[c.name] = c.name === table.columns[0]!.name ? n : n % 5;
    else if (/url/.test(c.name)) row[c.name] = `https://example.gov/${table.name}/${n}`;
    else row[c.name] = `${c.name} "${n}", café`;
  }
  return row;
};

const directoryRow = (n: number) =>
  shapeReleaseRows(
    [
      {
        government_id: String(100000 + n)
          .slice(1)
          .padStart(6, "0"),
        census_gid: "39001",
        name: `Town ${n}, "quoted"`,
        gov_type: "township",
        state: "OH",
        county_name: "ADAMS",
        fips_state: "39",
        fips_county: "001",
        fips_place: null,
        population: 6000 + n,
        is_active: 1,
        website_status: "unresolved",
        website_url: null,
        candidate_source: null,
        candidate_verdict: null,
        candidate_verified_at: null,
        candidate_reasons: null,
        candidate_http_status: null,
        not_found_run_id: null,
        not_found_searched_at: null,
      },
    ],
    [],
  )[0]!;

/** How many rows each table has; a table pages 1 row per page when `pagesOf` says so. */
function scripted(rowsOf: Record<string, number>, over: Partial<NightlyReads> = {}) {
  const calls = { pages: 0 };
  const reads: NightlyReads = {
    fingerprint: async () => fingerprintOf(1),
    nameScreenPending: async () => 0,
    removals: async () => ({}),
    page: async (_db, table, cursor) => {
      calls.pages++;
      const total = rowsOf[table.name] ?? 0;
      const per = table.name === "meeting_pages" || total > 3000 ? 1 : 1000;
      const after = cursor && typeof cursor.after === "number" ? cursor.after : 0;
      const rows: V1Row[] = [];
      for (let k = after + 1; k <= Math.min(after + per, total); k++)
        rows.push(table.name === V1_DIRECTORY.name ? directoryRow(k) : rowFor(table, k));
      const next = after + per < total ? { after: after + per } : null;
      return { rows, next };
    },
    ...over,
  };
  return { reads, calls };
}

const fingerprintOf = (n: number): NightlyFingerprint =>
  Object.fromEntries(
    NIGHTLY_PACKS.map((p) => [
      p.id,
      Object.fromEntries(
        NIGHTLY_FINGERPRINT_SOURCES[p.id].map((s) => [s.key, { rows: n, latest: "2026-12-01" }]),
      ),
    ]),
  ) as NightlyFingerprint;

const db = {} as D1Database;
const ROWS = {
  governments: 25,
  meetings: 12,
  meeting_pages: 7,
  agenda_items: 40,
  agenda_item_votes: 33,
  meeting_documents: 21,
  agenda_item_attachments: 17,
  census_finance: 5,
  officials: 4,
  official_terms: 9,
  census_employment: 9,
  census_building_permits: 8,
  epa_water_systems: 6,
  opioid_payments: 4,
};

/** Steps until the run ends (published, unchanged, refused, idle), at most `max` steps. */
async function drive(
  bucket: R2Bucket,
  reads: NightlyReads,
  at: Date,
  opts: { start?: boolean; force?: boolean } = { start: true },
  max = 40,
): Promise<NightlyOutcome[]> {
  const out: NightlyOutcome[] = [];
  for (let i = 0; i < max; i++) {
    // Each step is a later minute, past any lease the previous one left.
    const now = new Date(at.getTime() + i * 60_000);
    const o = await runNightlyStep({ db, bucket, now: () => now, reads }, { ...opts, start: true });
    out.push(o);
    if (o.status !== "step") break;
  }
  return out;
}

const sha = (b: Uint8Array | string) => createHash("sha256").update(b).digest("hex");
const read = async (bucket: R2Bucket, key: string): Promise<Uint8Array> => {
  const o = await bucket.get(key);
  if (!o) throw new Error(`missing ${key}`);
  return new Uint8Array(await o.arrayBuffer());
};
const text = async (bucket: R2Bucket, key: string) =>
  new TextDecoder().decode(await read(bucket, key));

const T0 = new Date("2026-12-16T04:45:00Z");

describe("the dictionary the job carries", () => {
  it("is exactly release/v1/DATA-DICTIONARY.md (regenerate: node projects/gap-map/scripts/release-v1-docs.mjs)", () => {
    const file = new URL("../../../../../release/v1/DATA-DICTIONARY.md", import.meta.url);
    expect(dataDictionary()).toBe(readFileSync(file.pathname, "utf8"));
  });
});

describe("a full run", { timeout: 30_000 }, () => {
  it.each([
    ["by the code from before they were counted", undefined],
    ["with a count that cannot be added to", {} as AnswerCounts],
  ])("publishes without the directory's answers when a run was left %s", async (_, left) => {
    const { bucket } = memoryBucket();
    const inner = scripted(ROWS).reads;
    let failures = 1;
    const reads: NightlyReads = {
      ...inner,
      page: async (d, table, cursor) => {
        if (table.name !== V1_DIRECTORY.name) return inner.page(d, table, cursor);
        const n = cursor && typeof cursor.after === "number" ? cursor.after : 0;
        if (n === 7 && failures-- > 0) throw new Error("D1 went away");
        return {
          rows: [directoryRow(n + 1)],
          next: n + 1 < ROWS.governments ? { after: n + 1 } : null,
        };
      },
    };
    await expect(drive(bucket, reads, T0)).rejects.toThrow("D1 went away");
    const state = JSON.parse(await text(bucket, NIGHTLY_WORK_STATE_KEY)) as NightlyRunState;
    expect(state.tables[V1_DIRECTORY.name]!.rows).toBe(5);
    if (left) state.answers = left;
    else delete state.answers;
    await bucket.put(NIGHTLY_WORK_STATE_KEY, JSON.stringify(state));
    const later = new Date(T0.getTime() + 60 * 60_000);
    expect((await drive(bucket, reads, later)).at(-1)).toMatchObject({ status: "published" });
    expect((await nightlyCounts(bucket))!.answers).toBeNull();
  });

  it("counts passed items their motion did not approve, and says so when the share moves", async () => {
    const { bucket } = memoryBucket();
    const inner = scripted(ROWS).reads;
    // Every fourth item is `passed` with a motion against it; a page fails once and is read again.
    let failures = 1;
    const reads: NightlyReads = {
      ...inner,
      page: async (d, table, cursor) => {
        const page = await inner.page(d, table, cursor);
        if (table.name !== "agenda_items") return page;
        if (failures-- > 0) throw new Error("D1 went away");
        const rows = page.rows.map((r, i) => ({
          ...r,
          ...{ outcome: "passed", outcome_reading: i % 4 === 0 ? "against" : "subsidiary" },
        }));
        return { ...page, rows };
      },
    };
    await expect(drive(bucket, reads, T0)).rejects.toThrow("D1 went away");
    await drive(bucket, reads, new Date(T0.getTime() + 60 * 60_000));
    const m = JSON.parse(await text(bucket, "2026-12-16/manifest.json")) as NightlyManifest;
    expect(m.agenda_passed).toEqual({ passed: ROWS.agenda_items, not_approved: 10 });
    const result = await nightlyResult(bucket, T0);
    expect(result).toMatchObject({ status: "published", problem: true });
    expect(result.note).toMatch(
      /^2026-12-16; 25\.0% of the agenda items marked passed .*\(10 of 40; 1\.9%/,
    );
  });

  it("counts the directory's answers once each, over a failed page and a second reading", async () => {
    const { bucket } = memoryBucket();
    const inner = scripted(ROWS).reads;
    // The directory a row a page, so a part holds several pages; one page fails once, mid-part.
    let failures = 1;
    let read = 0;
    const key = NIGHTLY_FINGERPRINT_SOURCES.directory[0]!.key;
    const reads: NightlyReads = {
      ...inner,
      removals: async () => ({ [key]: { rows: 2, latest: "2026-12-02" } }), // reads it all again
      page: async (d, table, cursor) => {
        if (table.name !== V1_DIRECTORY.name) return inner.page(d, table, cursor);
        const n = cursor && typeof cursor.after === "number" ? cursor.after : 0;
        if (n === 7 && failures-- > 0) throw new Error("D1 went away");
        read++;
        return {
          rows: [directoryRow(n + 1)],
          next: n + 1 < ROWS.governments ? { after: n + 1 } : null,
        };
      },
    };
    await expect(drive(bucket, reads, T0)).rejects.toThrow("D1 went away");
    const later = new Date(T0.getTime() + 60 * 60_000);
    expect((await drive(bucket, reads, later)).at(-1)).toMatchObject({ status: "published" });
    expect(read).toBeGreaterThan(2 * ROWS.governments);
    const { answers, tables, date } = (await nightlyCounts(bucket))!;
    expect(date).toBe("2026-12-16");
    expect(answers).toEqual({
      governments: { website: 0, none: 0, not_found: 0, not_searched: 25, dissolved: 0 },
      population: { website: 0, none: 0, not_found: 0, not_searched: 150_325, dissolved: 0 },
    });
    expect(tables.filter((t) => t.table === "agenda_items")).toMatchObject([
      { rows: ROWS.agenda_items, filesFrom: null },
    ]);
  });

  it("collects, packs every zip, and publishes the same layout the script does", async () => {
    const { bucket, objects } = memoryBucket();
    const { reads } = scripted(ROWS);
    const outcomes = await drive(bucket, reads, T0);
    const last = outcomes.at(-1)!;
    expect(last).toMatchObject({
      status: "published",
      date: "2026-12-16",
      files: NIGHTLY_FILE_NAMES.length - 1,
      skipped: false,
    });

    // The published set: the zips + manifest, the pointers, and nothing left over from the run.
    const keys = [...objects.keys()].sort();
    expect(keys).toEqual(
      [
        ...NIGHTLY_FILE_NAMES.map((n) => `2026-12-16/${n}`),
        "index.json",
        "latest.json",
        "state.json",
      ].sort(),
    );
    expect(JSON.parse(await text(bucket, "latest.json"))).toEqual({
      date: "2026-12-16",
      built_at: T0.toISOString(),
      finished_at: expect.any(String) as string,
    });
    expect(JSON.parse(await text(bucket, "index.json"))).toEqual({ dates: ["2026-12-16"] });
    const manifest = JSON.parse(await text(bucket, "2026-12-16/manifest.json")) as NightlyManifest;
    expect(manifest.build_date).toBe("2026-12-16");
    expect(manifest.files.map((f) => f.name).sort()).toEqual(
      NIGHTLY_FILE_NAMES.filter((n) => n !== "manifest.json").sort(),
    );

    for (const f of manifest.files) {
      const zip = await read(bucket, `2026-12-16/${f.name}`);
      expect(zip.length).toBe(f.bytes);
      expect(sha(zip)).toBe(f.sha256);
      const members = unzipSync(zip);
      const pack = NIGHTLY_PACKS.find((p) => p.id === f.pack)!;
      expect(Object.keys(members).sort()).toEqual(
        [
          ...pack.tables.map(
            (t) => `${[V1_DIRECTORY, ...V1_TABLES].find((x) => x.name === t)!.file}.${f.format}`,
          ),
          "DATA-DICTIONARY.md",
          "VERSION.txt",
        ].sort(),
      );
      expect(new TextDecoder().decode(members["DATA-DICTIONARY.md"])).toBe(dataDictionary());
      expect(new TextDecoder().decode(members["VERSION.txt"])).toContain(`build_date: 2026-12-16`);
      // content_sha256 is the hash over the data members, in pack order, as the script computes it.
      const content = createHash("sha256");
      for (const t of pack.tables) {
        const name = `${[V1_DIRECTORY, ...V1_TABLES].find((x) => x.name === t)!.file}.${f.format}`;
        content.update(`${name}\0${sha(members[name]!)}\n`);
      }
      expect(content.digest("hex")).toBe(f.content_sha256);
      for (const t of f.tables) expect(t.rows).toBe(ROWS[t.table as keyof typeof ROWS]);
    }
  });

  it("writes CSV that equals the script's text and Parquet that reads back to the same rows", async () => {
    const { bucket } = memoryBucket();
    const { reads } = scripted(ROWS);
    await drive(bucket, reads, T0);

    const csvZip = unzipSync(await read(bucket, "2026-12-16/odw-meetings-csv.zip"));
    const parquetZip = unzipSync(await read(bucket, "2026-12-16/odw-meetings-parquet.zip"));
    for (const table of V1_TABLES.filter((t) =>
      NIGHTLY_PACKS[1].tables.some((n) => n === t.name),
    )) {
      const rows = Array.from({ length: ROWS[table.name as keyof typeof ROWS] }, (_, i) =>
        rowFor(table, i + 1),
      );
      const csv = new TextDecoder().decode(csvZip[`${table.file}.csv`]);
      expect(csv).toBe(v1CsvHeader(table) + v1CsvLines(table, rows));
      const bytes = parquetZip[`${table.file}.parquet`]!;
      const back = await parquetReadObjects({
        file: bytes.buffer.slice(
          bytes.byteOffset,
          bytes.byteOffset + bytes.byteLength,
        ) as ArrayBuffer,
      });
      expect(back.length).toBe(rows.length);
      back.forEach((b, i) => {
        for (const c of table.columns) expect(b[c.name] ?? null).toBe(rows[i]![c.name] ?? null);
      });
    }

    // The directory: sorted by government id, CSV equal to toReleaseCsv.
    const dirCsv = new TextDecoder().decode(
      unzipSync(await read(bucket, "2026-12-16/odw-directory-csv.zip"))["odw-governments.csv"],
    );
    const all = Array.from({ length: ROWS.governments }, (_, i) => directoryRow(i + 1)).sort(
      (a, b) => ((a.government_id as string) < (b.government_id as string) ? -1 : 1),
    );
    expect(dirCsv).toBe(toReleaseCsv(all));
    expect(dirCsv.split("\r\n")[0]).toBe(RELEASE_COLUMNS.join(","));
  });

  it("spreads collection over several steps when the budget runs out, and finishes the same", async () => {
    const { bucket, objects } = memoryBucket();
    // 1 row per page => 700 pages for the votes alone, more than one step's call budget.
    const big = { ...ROWS, agenda_item_votes: 3200 };
    const { reads, calls } = scripted(big);
    const outcomes = await drive(bucket, reads, T0, { start: true }, 60);
    expect(outcomes.at(-1)).toMatchObject({ status: "published" });
    const collectSteps = outcomes.filter((o) => o.status === "step" && o.stage === "collect");
    expect(collectSteps.length).toBeGreaterThan(1);
    // No step went past the call budget: pages per step are bounded.
    expect(calls.pages).toBeGreaterThan(COLLECT_BUDGET_UNITS / PAGES_PER_PART);
    const manifest = JSON.parse(await text(bucket, "2026-12-16/manifest.json")) as NightlyManifest;
    const votes = manifest.files
      .flatMap((f) => f.tables)
      .find((t) => t.table === "agenda_item_votes");
    expect(votes?.rows).toBe(3200);
    expect([...objects.keys()].some((k) => k.startsWith("work/"))).toBe(false);
  });

  it("splits a zip bigger than one upload part into equal parts", async () => {
    const { bucket } = memoryBucket();
    const sizes: number[] = [];
    const orig = bucket.createMultipartUpload.bind(bucket);
    bucket.createMultipartUpload = async (key: string, o?: R2MultipartOptions) => {
      const u = await orig(key, o);
      const up = u.uploadPart.bind(u);
      u.uploadPart = (async (n: number, d: Uint8Array) => {
        if (key.endsWith("odw-meetings-csv.zip")) sizes.push(d.length);
        return up(n, d);
      }) as typeof u.uploadPart;
      return u;
    };
    const { reads } = scripted({ ...ROWS, agenda_items: 3000 });
    // Wide, poorly compressible rows (a seeded generator) so the zip passes one 8 MiB part.
    let seed = 12345;
    const noise = (n: number): string => {
      let out = "";
      while (out.length < n) {
        seed = (seed * 1103515245 + 12345) & 0x7fffffff;
        out += seed.toString(36);
      }
      return out.slice(0, n);
    };
    const wide: NightlyReads = {
      ...reads,
      page: async (d, t, c) => {
        const p = await reads.page(d, t, c);
        return {
          ...p,
          rows: p.rows.map((r) =>
            t.name === "agenda_items" ? { ...r, title: `${String(r["title"])} ${noise(6000)}` } : r,
          ),
        };
      },
    };
    await drive(bucket, wide, T0, { start: true }, 80);
    expect(sizes.length).toBeGreaterThan(1);
    for (const s of sizes.slice(0, -1)) expect(s).toBe(sizes[0]);
    expect(sizes.at(-1)!).toBeLessThanOrEqual(sizes[0]!);
    // Builds and zips > 8 MiB of poorly compressible rows: about 3 s locally, over the 5 s
    // default on a busy CI runner (PR #34 failed on a timeout, not an assertion).
  }, 30_000);
});

describe("the change check and the upload skip", { timeout: 30_000 }, () => {
  it("does nothing when the fingerprint is unchanged, and builds when it moves", async () => {
    const { bucket, objects } = memoryBucket();
    const { reads } = scripted(ROWS);
    await drive(bucket, reads, T0);
    const before = [...objects.keys()].sort();

    const next = new Date(T0.getTime() + 86_400_000);
    const same = await runNightlyStep({ db, bucket, now: () => next, reads }, { start: true });
    expect(same).toEqual({ status: "unchanged", changed: [] });
    expect([...objects.keys()].sort()).toEqual(before);

    const moved: NightlyReads = { ...reads, fingerprint: async () => fingerprintOf(2) };
    const out = await drive(bucket, moved, next);
    expect(out.at(-1)).toMatchObject({ status: "published", date: "2026-12-17" });
  });

  it("skips the upload when the data is identical, deleting the new dated files", async () => {
    const { bucket, objects } = memoryBucket();
    const { reads } = scripted(ROWS);
    await drive(bucket, reads, T0);
    const moved: NightlyReads = { ...reads, fingerprint: async () => fingerprintOf(2) };
    const out = await drive(bucket, moved, new Date(T0.getTime() + 86_400_000));
    expect(out.at(-1)).toMatchObject({ status: "published", skipped: true, files: 0 });
    expect([...objects.keys()].some((k) => k.startsWith("2026-12-17/"))).toBe(false);
    expect((JSON.parse(await text(bucket, "latest.json")) as { date: string }).date).toBe(
      "2026-12-16",
    );
    // The check state moved on, so the next night starts from today's fingerprint.
    const state = JSON.parse(await text(bucket, "state.json")) as {
      fingerprint: NightlyFingerprint;
    };
    expect(state.fingerprint).toEqual(fingerprintOf(2));
  });

  it("publishes identical data when forced", async () => {
    const { bucket } = memoryBucket();
    const { reads } = scripted(ROWS);
    await drive(bucket, reads, T0);
    const out = await drive(bucket, reads, new Date(T0.getTime() + 86_400_000), {
      start: true,
      force: true,
    });
    expect(out.at(-1)).toMatchObject({ status: "published", date: "2026-12-17", skipped: false });
  });

  it("keeps the newest NIGHTLY_KEEP dated folders", async () => {
    const { bucket, objects } = memoryBucket();
    const { reads } = scripted({
      ...ROWS,
      governments: 3,
      meetings: 1,
      meeting_pages: 1,
      agenda_items: 1,
      agenda_item_votes: 1,
      meeting_documents: 1,
      agenda_item_attachments: 1,
      census_finance: 1,
      officials: 1,
      official_terms: 1,
      census_employment: 1,
      census_building_permits: 1,
      epa_water_systems: 1,
      opioid_payments: 1,
    });
    const dates: string[] = [];
    for (let d = 0; d < NIGHTLY_KEEP + 2; d++) {
      const at = new Date(T0.getTime() + d * 86_400_000);
      dates.push(at.toISOString().slice(0, 10));
      const moved: NightlyReads = { ...reads, fingerprint: async () => fingerprintOf(d + 1) };
      // Distinct data each night so nothing is skipped.
      const changing: NightlyReads = {
        ...moved,
        page: async (db2, t, c) => {
          const p = await reads.page(db2, t, c);
          return {
            ...p,
            rows: p.rows.map((r) => (t.name === "meetings" ? { ...r, title: `night ${d}` } : r)),
          };
        },
      };
      const out = await drive(bucket, changing, at);
      expect(out.at(-1)).toMatchObject({ status: "published" });
    }
    const index = JSON.parse(await text(bucket, "index.json")) as { dates: string[] };
    expect(index.dates).toEqual(dates.slice(-NIGHTLY_KEEP));
    expect([...objects.keys()].some((k) => k.startsWith(`${dates[0]}/`))).toBe(false);
    expect([...objects.keys()].some((k) => k.startsWith(`${dates.at(-1)}/`))).toBe(true);
  });
});

describe("a run that must not proceed, or must not run twice", { timeout: 30_000 }, () => {
  it("refuses to start while agenda titles are unscreened", async () => {
    const { bucket, objects } = memoryBucket();
    const { reads } = scripted(ROWS, { nameScreenPending: async () => 12 });
    const out = await runNightlyStep({ db, bucket, now: () => T0, reads }, { start: true });
    expect(out).toMatchObject({ status: "refused" });
    expect(objects.size).toBe(0);
  });

  it("is idle with no run and no start request", async () => {
    const { bucket } = memoryBucket();
    const { reads } = scripted(ROWS);
    expect(await runNightlyStep({ db, bucket, now: () => T0, reads })).toEqual({ status: "idle" });
  });

  it("says busy while a step holds the lease, and resumes once it lapses", async () => {
    const { bucket } = memoryBucket();
    const { reads } = scripted(ROWS);
    await runNightlyStep({ db, bucket, now: () => T0, reads }, { start: true }); // start
    // Hold the lease as another step would.
    const held = JSON.parse(await text(bucket, "work/state.json")) as { lease_until: string };
    held.lease_until = new Date(T0.getTime() + LEASE_MS).toISOString();
    await bucket.put("work/state.json", JSON.stringify(held));
    const during = new Date(T0.getTime() + 60_000);
    expect(await runNightlyStep({ db, bucket, now: () => during, reads })).toEqual({
      status: "busy",
    });
    const after = new Date(T0.getTime() + LEASE_MS + 1);
    const out = await runNightlyStep({ db, bucket, now: () => after, reads });
    expect(out).toMatchObject({ status: "step", stage: "collect" });
  });

  it("two steps racing for the lease: exactly one works", async () => {
    const { bucket } = memoryBucket();
    const { reads } = scripted(ROWS);
    await runNightlyStep({ db, bucket, now: () => T0, reads }, { start: true });
    const at = new Date(T0.getTime() + 60_000);
    const [a, b] = await Promise.all([
      runNightlyStep({ db, bucket, now: () => at, reads }),
      runNightlyStep({ db, bucket, now: () => at, reads }),
    ]);
    expect([a.status, b.status].sort()).toEqual(["busy", "step"]);
  });

  it("drops a run older than a day and its unpublished files", async () => {
    const { bucket, objects } = memoryBucket();
    const { reads } = scripted(ROWS);
    await drive(bucket, reads, T0, { start: true }, 3); // started, collecting
    await bucket.put("2026-12-16/odw-meetings-csv.zip", "partial");
    const later = new Date(T0.getTime() + RUN_MAX_AGE_MS + 60_000);
    const out = await runNightlyStep({ db, bucket, now: () => later, reads });
    expect(out).toMatchObject({ status: "abandoned", date: "2026-12-16" });
    expect(objects.size).toBe(0);
  });

  it("drops a run started under older private-name rules", async () => {
    const { bucket, objects } = memoryBucket();
    const { reads } = scripted(ROWS);
    await drive(bucket, reads, T0, { start: true }, 3);
    const held = JSON.parse(await text(bucket, "work/state.json")) as { name_screen?: string };
    delete held.name_screen; // as a build from before the rules had a version here
    await bucket.put("work/state.json", JSON.stringify(held));
    const next = new Date(T0.getTime() + LEASE_MS + 60_000);
    const out = await runNightlyStep({ db, bucket, now: () => next, reads });
    expect(out).toMatchObject({
      status: "abandoned",
      reason: "started under older private-name rules",
    });
    expect(objects.size).toBe(0);
  });

  describe("a pack that may fail alone", () => {
    const boom = (on: () => boolean) =>
      scripted(ROWS, {
        page: async (d, t, c) => {
          if (on() && t.name === "agenda_item_attachments") throw new Error("bad attachment");
          return scripted(ROWS).reads.page(d, t, c);
        },
      }).reads;
    /** Runs one night to its end; a step that throws is what the cron logs and retries. */
    const night = async (bucket: R2Bucket, reads: NightlyReads, day: number) => {
      for (let i = 0; i < 40; i++) {
        const now = () => new Date(T0.getTime() + day * 86_400_000 + i * 60_000);
        const out = await runNightlyStep({ db, bucket, now, reads }, { start: i === 0 }).catch(
          () => null,
        );
        if (out?.status === "published") return out;
      }
      throw new Error("never published");
    };
    const manifestOf = async (bucket: R2Bucket, date: string) =>
      JSON.parse(await text(bucket, `${date}/manifest.json`)) as NightlyManifest;

    it("comes last, so nothing else waits for it", () => {
      const last = <T>(xs: readonly T[], n: number) => xs.slice(xs.length - n);
      const n = NIGHTLY_ALONE_PACKS.length;
      expect(last(NIGHTLY_PACKS, n).map((p) => p.id)).toEqual([...NIGHTLY_ALONE_PACKS]);
      const tables = last(NIGHTLY_PACKS, n).flatMap((p) => [...p.tables]);
      expect(last(V1_TABLES, tables.length).map((t) => t.name)).toEqual(tables);
    });

    it("leaves the others published, without files when it never had any", async () => {
      const { bucket, objects } = memoryBucket();
      const out = await night(
        bucket,
        boom(() => true),
        0,
      );
      expect(out).toMatchObject({
        skipped: false,
        files: NIGHTLY_FILE_NAMES.length - 3, // without the manifest and its two zips
        failed: [{ pack: "links", reason: "Error: bad attachment" }],
      });
      const m = await manifestOf(bucket, "2026-12-16");
      expect(m.not_rebuilt).toEqual([{ pack: "links", files_from: null }]);
      expect(m.files.some((f) => f.pack === "links")).toBe(false);
      expect(objects.has("2026-12-16/odw-links-csv.zip")).toBe(false);
      expect(objects.has("2026-12-16/odw-meetings-csv.zip")).toBe(true);
    });

    it("keeps its last files, says which build they are from, and is built again next night", async () => {
      const { bucket, objects } = memoryBucket();
      let broken = false;
      const reads = boom(() => broken);
      // No name is removed on request in these nights.
      const takedowns = { rows: 0, latest: null };
      const on = (n: number): NightlyReads => ({
        ...reads,
        fingerprint: async () => {
          const f = fingerprintOf(n);
          return { ...f, meetings: { ...f.meetings, takedowns } };
        },
      });
      await night(bucket, on(1), 0);
      const first = objects.get("2026-12-16/odw-links-csv.zip")!.body;
      broken = true;
      // Two bad nights in a row, other data changing: the second copy still names the first build.
      const grown = (n: number, r: NightlyReads): NightlyReads => ({
        ...r,
        page: async (d, t, c) => {
          const p = await r.page(d, t, c);
          return t.name === "census_finance"
            ? { ...p, rows: p.rows.map((x) => ({ ...x, name: `night ${n}` })) }
            : p;
        },
      });
      for (const day of [1, 2]) {
        await night(bucket, grown(day, on(day + 1)), day);
        const date = `2026-12-${16 + day}`;
        const m = await manifestOf(bucket, date);
        expect(m.not_rebuilt).toEqual([{ pack: "links", files_from: "2026-12-16" }]);
        expect(objects.get(`${date}/odw-links-csv.zip`)!.body).toEqual(first);
        expect(m.files).toHaveLength(NIGHTLY_FILE_NAMES.length - 1);
      }
      // Nothing changed since, but the pack is still owed.
      broken = false;
      expect(await night(bucket, grown(2, on(3)), 3)).not.toHaveProperty("failed");
    });

    it("has no files while a removed name could be in its old ones", async () => {
      const { bucket, objects } = memoryBucket();
      let broken = false;
      const reads = boom(() => broken);
      const on = (n: number, removed: number): NightlyReads => ({
        ...reads,
        removals: async () => ({
          takedowns: { rows: removed, latest: removed ? "2026-12-17" : null },
        }),
        fingerprint: async () => {
          const f = fingerprintOf(n);
          const takedowns = { rows: removed, latest: removed ? "2026-12-17" : null };
          return { ...f, meetings: { ...f.meetings, takedowns } };
        },
      });
      const links = async (day: number) => {
        const date = `2026-12-${16 + day}`;
        const m = await manifestOf(bucket, date);
        const files = m.files.filter((f) => f.pack === "links").length;
        expect(objects.has(`${date}/odw-links-csv.zip`)).toBe(files > 0);
        return { files, not_rebuilt: m.not_rebuilt };
      };
      await night(bucket, on(1, 0), 0);
      broken = true;
      await night(bucket, on(2, 1), 1); // a name is removed, and the pack fails
      expect(await links(1)).toEqual({
        files: 0,
        not_rebuilt: [{ pack: "links", files_from: null }],
      });
      broken = false;
      await night(bucket, on(3, 1), 2);
      expect(await links(2)).toEqual({ files: 2, not_rebuilt: undefined });
    });

    it("drops them too when the removal comes on the second bad night", async () => {
      const { bucket, objects } = memoryBucket();
      let broken = false;
      const reads = boom(() => broken);
      const on = (n: number, removed: number): NightlyReads => ({
        ...reads,
        removals: async () => ({ takedowns: { rows: removed, latest: null } }),
        fingerprint: async () => {
          const f = fingerprintOf(n);
          return { ...f, meetings: { ...f.meetings, takedowns: { rows: removed, latest: null } } };
        },
        page: async (d, t, c) => {
          const p = await reads.page(d, t, c);
          return t.name === "census_finance"
            ? { ...p, rows: p.rows.map((x) => ({ ...x, name: `night ${n}` })) }
            : p;
        },
      });
      await night(bucket, on(1, 0), 0);
      broken = true;
      await night(bucket, on(2, 0), 1);
      expect(objects.has("2026-12-17/odw-links-csv.zip")).toBe(true);
      await night(bucket, on(3, 1), 2);
      expect(objects.has("2026-12-18/odw-links-csv.zip")).toBe(false);
    });

    it("officials: keeps the last files, and has none once a person was taken off since", async () => {
      const { bucket, objects } = memoryBucket();
      let broken = false;
      const on = (n: number, retired: number): NightlyReads => {
        const { reads } = scripted({ ...ROWS, governments: 20 + n });
        const none = { rows: 0, latest: null };
        const officials_retired = { rows: retired, latest: null };
        return {
          ...reads,
          removals: async () => ({ officials_retired }),
          fingerprint: async () => {
            const f = fingerprintOf(n);
            return {
              ...f,
              meetings: { ...f.meetings, takedowns: none, site_takedowns: none, officials_retired },
            };
          },
          page: async (d, t, c) => {
            if (broken && t.name === "officials") throw new Error("bad person");
            return reads.page(d, t, c);
          },
        };
      };
      await night(bucket, on(1, 0), 0);
      const first = objects.get("2026-12-16/odw-officials-csv.zip")!.body;
      broken = true;
      await night(bucket, on(2, 0), 1);
      expect(objects.get("2026-12-17/odw-officials-csv.zip")!.body).toEqual(first);
      expect((await manifestOf(bucket, "2026-12-17")).not_rebuilt).toEqual([
        { pack: "officials", files_from: "2026-12-16" },
      ]);
      await night(bucket, on(3, 1), 2);
      expect(objects.has("2026-12-18/odw-officials-csv.zip")).toBe(false);
      // The packs after it are still built.
      expect(objects.has("2026-12-18/odw-links-csv.zip")).toBe(true);
    });

    /** The checks at the start see no removal, whatever comes later. */
    const unaware = (reads: NightlyReads, n: number): NightlyReads => ({
      ...reads,
      fingerprint: async () => {
        const f = fingerprintOf(n);
        const takedowns = { rows: 0, latest: null };
        return {
          ...f,
          meetings: { ...f.meetings, takedowns },
          links: { ...f.links, takedowns },
        };
      },
    });
    const removed = async () => ({ takedowns: { rows: 1, latest: "2026-12-17T05:00:00Z" } });

    it("drops them when the removal comes while the build runs", async () => {
      const { bucket, objects } = memoryBucket();
      let broken = false;
      const reads = boom(() => broken);
      await night(bucket, unaware(reads, 1), 0);
      broken = true;
      await night(bucket, { ...unaware(reads, 2), removals: removed }, 1);
      expect(objects.has("2026-12-17/odw-links-csv.zip")).toBe(false);
      expect(objects.has("2026-12-17/odw-meetings-csv.zip")).toBe(true);
    });

    it("reads the packs again when a name is removed while the build runs", async () => {
      const { bucket } = memoryBucket();
      // The meetings and links rows hold the name until the removal, which comes at the last moment.
      let gone = false;
      const pages = new Map<string, number>();
      const reads: NightlyReads = {
        ...unaware(scripted(ROWS).reads, 1),
        page: async (d, t, c) => {
          pages.set(t.name, (pages.get(t.name) ?? 0) + 1);
          const p = await scripted(ROWS).reads.page(d, t, c);
          return t.name === "agenda_items"
            ? { ...p, rows: p.rows.map((r) => ({ ...r, title: gone ? "[removed]" : "Quill Vex" })) }
            : p;
        },
        removals: () => {
          gone = true;
          return removed();
        },
      };
      expect(await night(bucket, reads, 0)).toMatchObject({ skipped: false });
      const files = unzipSync(await read(bucket, "2026-12-16/odw-meetings-csv.zip"));
      const csv = Object.values(files)
        .map((f) => new TextDecoder().decode(f))
        .join();
      expect(csv).toContain("[removed]");
      expect(csv).not.toContain("Quill Vex");
      const m = await manifestOf(bucket, "2026-12-16");
      expect(m.fingerprint.meetings["takedowns"]).toEqual((await removed()).takedowns);
      expect(m.files).toHaveLength(NIGHTLY_FILE_NAMES.length - 1);
      // Only the packs that show such text.
      expect(pages.get("census_finance")).toBe(1);
      expect(pages.get("agenda_items")).toBeGreaterThan(1);
    });

    it("waits while the list of removed names cannot be read, then publishes the same run", async () => {
      const { bucket, objects } = memoryBucket();
      let down = true;
      let starts = 0;
      const reads: NightlyReads = {
        ...scripted(ROWS).reads,
        fingerprint: async () => fingerprintOf(++starts),
        removals: async () => {
          if (down) throw new Error("D1 went away");
          return {};
        },
      };
      const at = (minute: number) => new Date(T0.getTime() + minute * 60_000);
      const step = (minute: number) =>
        runNightlyStep({ db, bucket, now: () => at(minute), reads }, { start: true, daily: true });
      let failures = 0;
      let minute = 0;
      for (; failures < 30; minute++) await step(minute).catch(() => failures++);
      expect(objects.has("latest.json")).toBe(false);
      expect(await nightlyResult(bucket, at(minute))).toEqual({
        status: "NOT FINISHED",
        note: "at publish, last error: Error: D1 went away; no files are up",
        problem: true,
      });
      down = false;
      expect(await step(minute)).toMatchObject({ status: "published" });
      expect(starts).toBe(1);
      expect(await nightlyResult(bucket, at(minute))).toEqual({
        status: "published",
        note: "2026-12-16",
        problem: false,
      });
    });

    it("recovers when a publish failed halfway and a name was removed before the next try", async () => {
      // Halfway: the manifest is there but not latest.json, or the zips of an unchanged build are gone.
      for (const failing of ["latest.json", "state.json"]) {
        const { bucket, objects } = memoryBucket();
        let list = {};
        const reads: NightlyReads = {
          ...unaware(scripted(ROWS).reads, 1),
          removals: async () => list,
        };
        if (failing === "state.json") await night(bucket, reads, 0);
        const day = failing === "state.json" ? 1 : 0;
        const at = (minute: number) => new Date(T0.getTime() + day * 86_400_000 + minute * 60_000);
        const broken = {
          ...bucket,
          put: (key: string, ...rest: unknown[]) =>
            key === failing
              ? Promise.reject(new Error("R2 went away"))
              : (bucket.put as (...a: unknown[]) => Promise<unknown>)(key, ...rest),
        } as unknown as R2Bucket;
        const again = { ...unaware(scripted(ROWS).reads, 2), removals: async () => list };
        const step = (b: R2Bucket, minute: number) =>
          runNightlyStep({ db, bucket: b, now: () => at(minute), reads: again }, { start: true });
        let minute = 0;
        for (let failed = false; !failed; minute++)
          await step(broken, minute).catch(() => (failed = true));
        list = await removed();
        const date = at(0).toISOString().slice(0, 10);
        const out = await step(bucket, minute++);
        expect(out).toMatchObject({ stage: "publish", done: false });
        expect(objects.has(`${date}/manifest.json`)).toBe(false);
        let last = out;
        for (let i = 0; i < 200 && last.status === "step"; i++) last = await step(bucket, minute++);
        expect(last).toMatchObject({ status: "published" });
        expect(JSON.parse(await text(bucket, "work/state.json").catch(() => "null"))).toBeNull();
      }
    });

    it("is given up when its steps die without an error, and a core pack never is", async () => {
      const { bucket } = memoryBucket();
      const { reads } = scripted(ROWS);
      await drive(bucket, reads, T0, { start: true }, 1);
      const dead = async (working: string) => {
        const s = JSON.parse(await text(bucket, "work/state.json")) as Record<string, unknown>;
        await bucket.put(
          "work/state.json",
          JSON.stringify({ ...s, working, attempts: ALONE_PACK_ATTEMPTS, last_error: undefined }),
        );
      };
      const step = (i: number) =>
        runNightlyStep({ db, bucket, now: () => new Date(T0.getTime() + i * 3_600_000), reads });
      await dead("meetings");
      expect(await step(1)).toMatchObject({ status: "step", stage: "collect" });
      await dead("links");
      await step(2);
      const s = JSON.parse(await text(bucket, "work/state.json")) as { failed?: unknown };
      expect(s.failed).toEqual([{ pack: "links", reason: "its steps never finished" }]);
    });
  });

  it("collects a table a deploy added while the run was already packing", async () => {
    const { bucket } = memoryBucket();
    const { reads } = scripted(ROWS);
    await drive(bucket, reads, T0, { start: true }, 3); // started, collected, one zip packed
    const held = JSON.parse(await text(bucket, "work/state.json")) as {
      stage: string;
      tables: Record<string, unknown>;
    };
    expect(held.stage).toBe("pack");
    delete held.tables["meeting_documents"];
    await bucket.put("work/state.json", JSON.stringify(held));
    const out = await drive(bucket, reads, new Date(T0.getTime() + LEASE_MS), { start: true });
    expect(out.at(-1)).toMatchObject({ status: "published", files: NIGHTLY_FILE_NAMES.length - 1 });
    const manifest = JSON.parse(await text(bucket, "2026-12-16/manifest.json")) as NightlyManifest;
    const links = manifest.files.find((f) => f.pack === "links")!;
    expect(links.tables.find((t) => t.table === "meeting_documents")?.rows).toBe(
      ROWS.meeting_documents,
    );
  });

  it("keeps the run's state when a step fails, so the next one retries", async () => {
    const { bucket } = memoryBucket();
    let boom = true;
    const { reads } = scripted(ROWS, {
      page: async (d, t, c) => {
        if (boom && t.name === "meetings") throw new Error("D1 went away");
        return scripted(ROWS).reads.page(d, t, c);
      },
    });
    await runNightlyStep({ db, bucket, now: () => T0, reads }, { start: true });
    await expect(
      runNightlyStep({ db, bucket, now: () => new Date(T0.getTime() + 60_000), reads }),
    ).rejects.toThrow("D1 went away");
    boom = false;
    const status = await nightlyStatus(bucket);
    expect(status.run?.stage).toBe("collect");
    const out = await drive(bucket, reads, new Date(T0.getTime() + 120_000), { start: true });
    expect(out.at(-1)).toMatchObject({ status: "published" });
  });
});

describe("failure and retry safety", { timeout: 30_000 }, () => {
  it("a publish retried after latest.json was written keeps the live folder and finishes the pointers", async () => {
    const { bucket, objects } = memoryBucket();
    const { reads } = scripted(ROWS);
    // Run until the publish stage is next, then make index.json fail the first time.
    const out: NightlyOutcome[] = [];
    let at = T0.getTime();
    const next = () => new Date((at += 60_000));
    for (;;) {
      const o = await runNightlyStep({ db, bucket, now: next, reads }, { start: true });
      out.push(o);
      const st = (await nightlyStatus(bucket)).run;
      if (st?.stage === "publish") break;
    }
    const realPut = bucket.put.bind(bucket);
    let failIndex = true;
    bucket.put = (async (k: string, ...rest: unknown[]) => {
      if (k === "index.json" && failIndex) throw new Error("r2 hiccup");
      return (realPut as (...a: unknown[]) => Promise<unknown>)(k, ...rest);
    }) as typeof bucket.put;
    await expect(runNightlyStep({ db, bucket, now: next, reads }, { start: true })).rejects.toThrow(
      "r2 hiccup",
    );
    expect(objects.has("latest.json")).toBe(true);
    failIndex = false;
    const done = await runNightlyStep({ db, bucket, now: next, reads }, { start: true });
    expect(done).toMatchObject({
      status: "published",
      skipped: false,
      files: NIGHTLY_FILE_NAMES.length - 1,
    });
    for (const n of NIGHTLY_FILE_NAMES) expect(objects.has(`2026-12-16/${n}`)).toBe(true);
    expect(JSON.parse(await text(bucket, "index.json"))).toEqual({ dates: ["2026-12-16"] });
  });

  it("refuses a second run on a published date, and the daily start stays idle", async () => {
    const { bucket, objects } = memoryBucket();
    const { reads } = scripted(ROWS);
    await drive(bucket, reads, T0);
    const before = new Map([...objects].map(([k, v]) => [k, v.etag]));
    const later = new Date(T0.getTime() + 3_600_000);
    const moved: NightlyReads = { ...reads, fingerprint: async () => fingerprintOf(9) };
    expect(
      await runNightlyStep(
        { db, bucket, now: () => later, reads: moved },
        { start: true, force: true },
      ),
    ).toMatchObject({ status: "refused" });
    expect(
      await runNightlyStep(
        { db, bucket, now: () => later, reads: moved },
        { start: true, daily: true },
      ),
    ).toEqual({ status: "idle" });
    for (const k of ["2026-12-16/odw-meetings-csv.zip", "latest.json"])
      expect(objects.get(k)?.etag).toBe(before.get(k));
  });

  it("the daily start checks once a day: idle after an unchanged check, and a failed start is retried", async () => {
    const { bucket } = memoryBucket();
    let boom = true;
    const { reads } = scripted(ROWS, {
      fingerprint: async () => {
        if (boom) throw new Error("d1 timeout");
        return fingerprintOf(1);
      },
    });
    const opts = { start: true, daily: true };
    await expect(runNightlyStep({ db, bucket, now: () => T0, reads }, opts)).rejects.toThrow(
      "d1 timeout",
    );
    boom = false;
    const t1 = new Date(T0.getTime() + 60_000);
    expect(await runNightlyStep({ db, bucket, now: () => t1, reads }, opts)).toMatchObject({
      status: "step",
      stage: "start",
    });
    await drive(bucket, reads, new Date(T0.getTime() + 120_000));
    // Next day: nothing moved, so the check is recorded and the minute after stays idle.
    const d2 = new Date(T0.getTime() + 86_400_000);
    expect(await runNightlyStep({ db, bucket, now: () => d2, reads }, opts)).toEqual({
      status: "unchanged",
      changed: [],
    });
    boom = true; // would throw if the fingerprint were read again
    expect(
      await runNightlyStep({ db, bucket, now: () => new Date(d2.getTime() + 60_000), reads }, opts),
    ).toEqual({ status: "idle" });
  });

  it("drops a run whose steps keep starting without finishing, keeping nothing it published", async () => {
    const { bucket, objects } = memoryBucket();
    const { reads } = scripted(ROWS, {
      page: async () => {
        throw new Error("permanent");
      },
    });
    await runNightlyStep({ db, bucket, now: () => T0, reads }, { start: true });
    let last: unknown;
    for (let i = 1; i <= MAX_STEP_ATTEMPTS + 1; i++) {
      try {
        last = await runNightlyStep({
          db,
          bucket,
          now: () => new Date(T0.getTime() + i * 60_000),
          reads,
        });
      } catch {
        last = "threw";
      }
    }
    expect(last).toMatchObject({ status: "abandoned" });
    expect(objects.size).toBe(0);
  });

  it("waits out the daily backup without giving up a pack or the run", async () => {
    // More minutes than any number of tries, met by meetings and by a pack that may fail alone.
    for (const blocked of ["agenda_items", "meeting_documents"]) {
      const { bucket } = memoryBucket();
      const { reads: base } = scripted(ROWS);
      let left = MAX_STEP_ATTEMPTS + 2;
      const reads: NightlyReads = {
        ...base,
        page: async (d, table, cursor) => {
          if (table.name === blocked && left-- > 0)
            throw new Error("D1_ERROR: Currently processing a long-running export.");
          return base.page(d, table, cursor);
        },
      };
      let last: NightlyOutcome | null = null;
      for (let i = 0; i < 60 && last?.status !== "published"; i++) {
        const now = new Date(T0.getTime() + i * 60_000);
        last = await runNightlyStep(
          { db, bucket, now: () => now, reads },
          { start: i === 0 },
        ).catch(() => null);
      }
      expect(last).toMatchObject({ status: "published" });
      expect(last).not.toHaveProperty("failed");
    }
  });

  it("lists, and in time prunes, a build that went live without reaching the index", async () => {
    const { bucket, objects } = memoryBucket();
    const day = (n: number) => new Date(T0.getTime() + n * 86_400_000);
    const readsOf = (n: number) =>
      scripted({ ...ROWS, governments: 5 + n }, { fingerprint: async () => fingerprintOf(n + 1) })
        .reads;
    await drive(bucket, readsOf(0), day(0));
    objects.delete("index.json"); // its write never succeeded
    for (let n = 1; n <= NIGHTLY_KEEP; n++) await drive(bucket, readsOf(n), day(n));
    const { dates } = JSON.parse(await text(bucket, "index.json")) as { dates: string[] };
    expect(dates).toHaveLength(NIGHTLY_KEEP);
    expect(objects.has("2026-12-16/manifest.json")).toBe(false);
    expect(objects.has("2026-12-17/manifest.json")).toBe(true);
  });

  it("does not abandon a run under a live lease", async () => {
    const { bucket, objects } = memoryBucket();
    const { reads } = scripted(ROWS);
    await runNightlyStep({ db, bucket, now: () => T0, reads }, { start: true });
    const held = JSON.parse(await text(bucket, "work/state.json")) as { lease_until: string };
    const much = new Date(T0.getTime() + RUN_MAX_AGE_MS + 60_000);
    held.lease_until = new Date(much.getTime() + 60_000).toISOString();
    await bucket.put("work/state.json", JSON.stringify(held));
    expect(await runNightlyStep({ db, bucket, now: () => much, reads })).toEqual({
      status: "busy",
    });
    expect(objects.has("work/state.json")).toBe(true);
  });
});

describe("nightlyStatus", () => {
  it("reports the run in progress and the latest publication", async () => {
    const { bucket } = memoryBucket();
    const { reads } = scripted(ROWS);
    expect(await nightlyStatus(bucket)).toEqual({ run: null, latest: null, manifest_files: null });
    await runNightlyStep({ db, bucket, now: () => T0, reads }, { start: true });
    expect((await nightlyStatus(bucket)).run).toMatchObject({
      stage: "collect",
      date: "2026-12-16",
    });
    const steps = await drive(bucket, reads, new Date(T0.getTime() + 60_000));
    expect(await nightlyStatus(bucket)).toMatchObject({
      run: null,
      latest: {
        date: "2026-12-16",
        built_at: T0.toISOString(),
        // The minute of the last step, not the start.
        finished_at: new Date(T0.getTime() + steps.length * 60_000).toISOString(),
      },
      manifest_files: NIGHTLY_FILE_NAMES.length - 1,
    });
  });
});

describe("nightlyResult", () => {
  it("says when nothing changed, when nothing was built and which packs were not rebuilt", async () => {
    const { bucket } = memoryBucket();
    const { reads } = scripted(ROWS);
    expect(await nightlyResult(bucket, T0)).toMatchObject({
      status: "NOT BUILT TODAY",
      problem: true,
    });
    await runNightlyStep({ db, bucket, now: () => T0, reads }, { start: true });
    await drive(bucket, reads, new Date(T0.getTime() + 60_000));
    const next = new Date(T0.getTime() + 86_400_000);
    expect(await nightlyResult(bucket, next)).toEqual({
      status: "NOT BUILT TODAY",
      note: "see the logs; the files of 2026-12-16 are up",
      problem: true,
    });
    await runNightlyStep({ db, bucket, now: () => next, reads }, { start: true, daily: true });
    expect(await nightlyResult(bucket, next)).toEqual({
      status: "nothing changed",
      note: "the files of 2026-12-16 are up",
      problem: false,
    });
    const m = JSON.parse(await text(bucket, "2026-12-16/manifest.json")) as NightlyManifest;
    const not_rebuilt = [{ pack: "links", files_from: null }];
    await bucket.put("2026-12-16/manifest.json", JSON.stringify({ ...m, not_rebuilt }));
    expect(await nightlyResult(bucket, T0)).toEqual({
      status: "published, with packs not rebuilt",
      note: "links: no files",
      problem: true,
    });
  });
});
