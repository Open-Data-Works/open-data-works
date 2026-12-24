import { describe, it, expect } from "vitest";
import {
  RESEARCH_ARCHIVE_SOURCES,
  RESEARCH_TOPICS,
  RESEARCH_TOPIC_LABELS,
  RESEARCH_TOPIC_NAMES,
  ArchiveUploadError,
  abortArchiveUpload,
  archiveKey,
  beginArchiveUpload,
  completeArchiveUpload,
  isResearchArchiveSource,
  MAX_ARCHIVE_BYTES,
  isResearchTopic,
  parseArchiveBegin,
  parseArchiveParts,
  parseArchiveRef,
  sha256OfStream,
  uploadArchivePart,
  DATASET_ARCHIVE_SOURCES,
  archiveMaxBytes,
  isArchiveSource,
} from "../research-archive.js";
import { EPA_SDWA_MAX_BYTES, EPA_SDWA_SOURCE } from "../epa-water.js";
import { WASTEWATER_BUILT_SOURCE, WASTEWATER_SOURCE } from "../epa-wastewater.js";
import { GRANTS_SOURCE } from "../federal-grants.js";
import { ELECTRIC_SOURCE } from "../city-electric.js";
import { TRANSIT_SOURCE } from "../city-transit.js";
import { CENSUS_PENSIONS_ROWS_SOURCE, CENSUS_PENSIONS_SOURCE } from "../census-pensions.js";
import { PENSIONS_ROWS_SOURCE, PENSIONS_SOURCE } from "../pensions.js";
import { PROPERTY_TAX_ROWS_SOURCE, PROPERTY_TAX_SOURCE } from "../property-tax.js";
import { HUD_SOURCE } from "../hud-allocations.js";
import { LIBRARY_SOURCE } from "../libraries.js";
import { TURNOUT_SOURCE } from "../voter-turnout.js";
import { NBI_SOURCE } from "../nbi.js";
import { sha256Hex } from "../sources.js";
import { migratedD1 } from "./sqlite-d1.js";

/** An in-memory R2 bucket with the multipart slice the archive uses. */
function fakeBucket() {
  const objects = new Map<
    string,
    { data: Uint8Array; customMetadata: Record<string, string>; contentType?: string | undefined }
  >();
  const uploads = new Map<
    string,
    {
      key: string;
      parts: Map<number, Uint8Array>;
      customMetadata: Record<string, string>;
      contentType?: string | undefined;
    }
  >();
  const deleted: string[] = [];
  let n = 0;
  const handle = (key: string, uploadId: string) => ({
    uploadPart: (partNumber: number, data: ArrayBuffer) => {
      const u = uploads.get(uploadId);
      if (!u || u.key !== key) return Promise.reject(new Error("no such upload"));
      u.parts.set(partNumber, new Uint8Array(data));
      return Promise.resolve({ partNumber, etag: `etag-${partNumber}` });
    },
    complete: (parts: { partNumber: number; etag: string }[]) => {
      const u = uploads.get(uploadId);
      if (!u || u.key !== key) return Promise.reject(new Error("no such upload"));
      const chunks = parts
        .sort((a, b) => a.partNumber - b.partNumber)
        .map((p) => u.parts.get(p.partNumber)!);
      const size = chunks.reduce((s, c) => s + c.length, 0);
      const data = new Uint8Array(size);
      let at = 0;
      for (const c of chunks) {
        data.set(c, at);
        at += c.length;
      }
      objects.set(key, { data, customMetadata: u.customMetadata, contentType: u.contentType });
      uploads.delete(uploadId);
      return Promise.resolve({});
    },
    abort: () => {
      uploads.delete(uploadId);
      return Promise.resolve();
    },
  });
  const bucket = {
    head: (key: string) => Promise.resolve(objects.has(key) ? {} : null),
    get: (key: string) => {
      const o = objects.get(key);
      if (!o) return Promise.resolve(null);
      return Promise.resolve({
        size: o.data.length,
        customMetadata: o.customMetadata,
        body: new Blob([o.data]).stream(),
      });
    },
    delete: (key: string) => {
      deleted.push(key);
      objects.delete(key);
      return Promise.resolve();
    },
    createMultipartUpload: (
      key: string,
      opts: { customMetadata: Record<string, string>; httpMetadata: { contentType: string } },
    ) => {
      const uploadId = `up-${++n}`;
      uploads.set(uploadId, {
        key,
        parts: new Map(),
        customMetadata: opts.customMetadata,
        contentType: opts.httpMetadata.contentType,
      });
      return Promise.resolve({ uploadId, key });
    },
    resumeMultipartUpload: handle,
  } as unknown as R2Bucket;
  return { bucket, objects, uploads, deleted };
}

const NOW = new Date("2026-12-03T12:00:00Z");
const bytesOf = (s: string) => new TextEncoder().encode(s);

async function beginBody(content: Uint8Array, over: Record<string, unknown> = {}) {
  return {
    source: "datacenter_research",
    source_url: "https://webapi.legistar.com/v1/x/matters/1",
    filename: "01737c334b2e33e6.json",
    sha256: await sha256Hex(content.slice().buffer),
    bytes: content.length,
    fetched_at: "2026-12-03T04:05:06Z",
    content_type: "application/json; charset=utf-8",
    ...over,
  };
}

async function upload(
  db: D1Database,
  bucket: R2Bucket,
  content: Uint8Array,
  over: Record<string, unknown> = {},
  partSize = 4,
) {
  const begin = await beginArchiveUpload(
    db,
    bucket,
    parseArchiveBegin(await beginBody(content, over), NOW),
  );
  if (begin.duplicate) return { begin };
  const ref = { key: begin.r2Key, uploadId: begin.uploadId };
  const parts = [];
  for (let i = 0, p = 1; i < content.length; i += partSize, p++) {
    parts.push(await uploadArchivePart(bucket, ref, p, content.slice(i, i + partSize).buffer));
  }
  return { begin, stored: await completeArchiveUpload(db, bucket, ref, parts) };
}

describe("archive keys", () => {
  it("takes back the key of every registered data file, digits in the name included", () => {
    for (const source of Object.keys(DATASET_ARCHIVE_SOURCES)) {
      const key = `sources/${source}/2026-12-24/a.zip`;
      expect(parseArchiveRef(key, "u1").key).toBe(key);
    }
    expect(() => parseArchiveRef("sources/other_9/2026-12-24/a.zip", "u1")).toThrow(/key must be/);
  });
});

describe("research archive", () => {
  it("knows its topics and their sources (completeness)", () => {
    expect(RESEARCH_TOPIC_NAMES).toEqual([
      "datacenter",
      "tax_incentives",
      "surveillance_tech",
      "opioid_settlements",
      "energy_siting",
      "immigration_enforcement",
      "police_settlements",
      "local_ai",
      "no_bid_contracts",
      "housing_zoning",
    ]);
    expect([...RESEARCH_ARCHIVE_SOURCES]).toEqual([
      "datacenter_research", // the data-center pilot's source, unchanged
      "tax_incentives_research",
      "surveillance_tech_research",
      "opioid_settlements_research",
      "energy_siting_research",
      "immigration_enforcement_research",
      "police_settlements_research",
      "local_ai_research",
      "no_bid_contracts_research",
      "housing_zoning_research",
    ]);
    for (const t of RESEARCH_TOPIC_NAMES) {
      const { source, pilot } = RESEARCH_TOPICS[t];
      expect(isResearchTopic(t)).toBe(true);
      expect(isResearchArchiveSource(source)).toBe(true);
      // Sources fit parseArchiveRef's key pattern; pilots are docs/research/<topic>-pilot.
      expect(source).toMatch(/^[a-z_]+_research$/);
      const key = `sources/${source}/2026-12-03/a.pdf`;
      expect(parseArchiveRef(key, "u")).toEqual({ key, uploadId: "u" });
      expect(pilot).toBe(`${t.replaceAll("_", "-")}-pilot`);
    }
    expect(new Set(RESEARCH_ARCHIVE_SOURCES).size).toBe(RESEARCH_TOPIC_NAMES.length);
    expect(isResearchArchiveSource("directory_mi_townships")).toBe(false);
    expect(isResearchArchiveSource("census_gus")).toBe(false);
    for (const bad of ["census_gus", "datacenter_research", "toString", "__proto__", ""]) {
      expect(isResearchTopic(bad)).toBe(false);
    }
  });

  it("has a reader-facing label for every topic (completeness)", () => {
    expect(Object.keys(RESEARCH_TOPIC_LABELS)).toEqual(RESEARCH_TOPIC_NAMES);
    const labels = RESEARCH_TOPIC_NAMES.map((t) => RESEARCH_TOPIC_LABELS[t]);
    for (const l of labels) expect(l.trim()).not.toBe("");
    expect(new Set(labels).size).toBe(labels.length);
  });

  it("takes a topic in place of a source; a source given beside it must agree", async () => {
    const content = bytesOf("x");
    const noSource: Record<string, unknown> = await beginBody(content);
    delete noSource["source"];
    for (const t of RESEARCH_TOPIC_NAMES) {
      expect(parseArchiveBegin({ ...noSource, topic: t }, NOW).source).toBe(
        RESEARCH_TOPICS[t].source,
      );
    }
    expect(
      parseArchiveBegin(
        { ...noSource, topic: "tax_incentives", source: "tax_incentives_research" },
        NOW,
      ).source,
    ).toBe("tax_incentives_research");
    expect(() =>
      parseArchiveBegin(
        { ...noSource, topic: "tax_incentives", source: "datacenter_research" },
        NOW,
      ),
    ).toThrow(/not topic tax_incentives/);
    expect(() => parseArchiveBegin({ ...noSource, topic: "zoning" }, NOW)).toThrow(
      /topic must be one of: datacenter, tax_incentives/,
    );
    expect(() => parseArchiveBegin({ ...noSource, topic: 3 }, NOW)).toThrow(/topic must be/);
    expect(() => parseArchiveBegin(noSource, NOW)).toThrow(
      /source must be one of: datacenter_research, tax_incentives_research.*or give topic: datacenter, tax_incentives/,
    );
    expect(() => parseArchiveBegin({ ...noSource, source: "census_gus" }, NOW)).toThrow(
      /source must be one of/,
    );
  });

  it("stores a tax-incentives file under its own source and prefix", async () => {
    const { db } = await migratedD1();
    const { bucket, objects } = fakeBucket();
    const content = bytesOf("%PDF-1.7 tax abatement agreement");
    const noSource: Record<string, unknown> = await beginBody(content);
    delete noSource["source"];
    const begin = await beginArchiveUpload(
      db,
      bucket,
      parseArchiveBegin({ ...noSource, topic: "tax_incentives", filename: "a.pdf" }, NOW),
    );
    expect(begin.duplicate).toBe(false);
    if (begin.duplicate) return;
    const ref = { key: begin.r2Key, uploadId: begin.uploadId };
    const part = await uploadArchivePart(bucket, ref, 1, content.slice().buffer);
    const stored = await completeArchiveUpload(db, bucket, ref, [part]);
    expect(stored.r2Key).toBe("sources/tax_incentives_research/2026-12-03/a.pdf");
    expect(objects.get(stored.r2Key)!.data).toEqual(content);
    const row = await db
      .prepare(`SELECT source, r2_key, sha256, bytes FROM source_snapshots WHERE id = ?`)
      .bind(stored.snapshotId)
      .first();
    expect(row).toEqual({
      source: "tax_incentives_research",
      r2_key: stored.r2Key,
      sha256: await sha256Hex(content.slice().buffer),
      bytes: content.length,
    });
    // The same bytes under another topic are that topic's own file, not a duplicate.
    const other = await beginArchiveUpload(
      db,
      bucket,
      parseArchiveBegin({ ...noSource, topic: "energy_siting", filename: "a.pdf" }, NOW),
    );
    expect(other).toMatchObject({
      duplicate: false,
      r2Key: "sources/energy_siting_research/2026-12-03/a.pdf",
    });
    // And again under its own topic, it is.
    const again = await beginArchiveUpload(
      db,
      bucket,
      parseArchiveBegin({ ...noSource, topic: "tax_incentives", filename: "b.pdf" }, NOW),
    );
    expect(again).toEqual({ duplicate: true, snapshotId: stored.snapshotId, r2Key: stored.r2Key });
  });

  it("keys a file by its fetch date, not the upload date", () => {
    expect(
      archiveKey({
        source: "datacenter_research",
        fetchedAt: "2026-12-02T23:59:59.000Z",
        filename: "a.pdf",
      }),
    ).toBe("sources/datacenter_research/2026-12-02/a.pdf");
  });

  it("stores a multi-part file and registers it with its provenance", async () => {
    const { db } = await migratedD1();
    const { bucket, objects } = fakeBucket();
    const content = bytesOf('{"MatterId":15621,"MatterTitle":"Data center"}');
    const { stored } = await upload(db, bucket, content);
    const key = "sources/datacenter_research/2026-12-03/01737c334b2e33e6.json";
    expect(stored).toMatchObject({ r2Key: key, bytes: content.length, duplicate: false });
    expect(objects.get(key)!.data).toEqual(content);
    const row = await db
      .prepare(`SELECT * FROM source_snapshots WHERE id = ?`)
      .bind(stored!.snapshotId)
      .first<Record<string, unknown>>();
    expect(row).toMatchObject({
      source: "datacenter_research",
      source_url: "https://webapi.legistar.com/v1/x/matters/1",
      r2_key: key,
      sha256: await sha256Hex(content.slice().buffer),
      bytes: content.length,
      fetched_at: "2026-12-03T04:05:06.000Z",
    });
  });

  it("reports an already-stored file as a duplicate and starts no upload", async () => {
    const { db } = await migratedD1();
    const { bucket, uploads } = fakeBucket();
    const content = bytesOf("%PDF-1.7 minutes");
    const first = await upload(db, bucket, content);
    const again = await upload(db, bucket, content, { fetched_at: "2026-12-03T11:00:00Z" }, 4);
    expect(again.begin).toEqual({
      duplicate: true,
      snapshotId: first.stored!.snapshotId,
      r2Key: first.stored!.r2Key,
    });
    expect(uploads.size).toBe(0);
  });

  it("never replaces a stored file under the same key", async () => {
    const { db } = await migratedD1();
    const { bucket } = fakeBucket();
    await upload(db, bucket, bytesOf("first file"));
    await expect(upload(db, bucket, bytesOf("second file, same name"))).rejects.toMatchObject({
      status: 409,
    });
  });

  it("registers a file stored by a complete that failed before registering it", async () => {
    const { db } = await migratedD1();
    const { bucket, objects } = fakeBucket();
    const content = bytesOf("%PDF stored, then D1 failed");
    const body = await beginBody(content);
    const key = "sources/datacenter_research/2026-12-03/01737c334b2e33e6.json";
    objects.set(key, {
      data: content,
      customMetadata: {
        source: "datacenter_research",
        sourceUrl: body.source_url,
        sha256: body.sha256,
        bytes: String(content.length),
        fetchedAt: "2026-12-03T04:05:06.000Z",
      },
    });
    const r = await beginArchiveUpload(db, bucket, parseArchiveBegin(body, NOW));
    expect(r).toMatchObject({ duplicate: true, r2Key: key });
    const row = await db
      .prepare(`SELECT sha256, bytes, r2_key FROM source_snapshots`)
      .first<Record<string, unknown>>();
    expect(row).toEqual({ sha256: body.sha256, bytes: content.length, r2_key: key });
    expect(objects.get(key)!.data).toEqual(content); // untouched
  });

  it("leaves an unregistered stored file that is not the promised one alone (409)", async () => {
    const { db } = await migratedD1();
    const { bucket, objects, deleted } = fakeBucket();
    const content = bytesOf("the promised file");
    const body = await beginBody(content);
    const key = "sources/datacenter_research/2026-12-03/01737c334b2e33e6.json";
    const other = bytesOf("someone else's bytes");
    objects.set(key, {
      data: other,
      customMetadata: {
        source: "datacenter_research",
        sourceUrl: body.source_url,
        sha256: body.sha256, // claims the promised hash, but the bytes differ
        bytes: String(content.length),
        fetchedAt: "2026-12-03T04:05:06.000Z",
      },
    });
    await expect(
      beginArchiveUpload(db, bucket, parseArchiveBegin(body, NOW)),
    ).rejects.toMatchObject({ status: 409 });
    expect(deleted).toEqual([]);
    expect(objects.get(key)!.data).toEqual(other);
    const count = await db
      .prepare(`SELECT COUNT(*) n FROM source_snapshots`)
      .first<{ n: number }>();
    expect(count!.n).toBe(0);
  });

  it("refuses and deletes a stored file whose hash is not the promised one", async () => {
    const { db } = await migratedD1();
    const { bucket, objects, deleted } = fakeBucket();
    const content = bytesOf("the real document");
    const lie = await beginBody(bytesOf("another document"), { bytes: content.length });
    const begin = await beginArchiveUpload(db, bucket, parseArchiveBegin(lie, NOW));
    if (begin.duplicate) throw new Error("unexpected duplicate");
    const ref = { key: begin.r2Key, uploadId: begin.uploadId };
    const part = await uploadArchivePart(bucket, ref, 1, content.slice().buffer);
    await expect(completeArchiveUpload(db, bucket, ref, [part])).rejects.toMatchObject({
      status: 422,
    });
    expect(deleted).toEqual([begin.r2Key]);
    expect(objects.size).toBe(0);
    const count = await db
      .prepare(`SELECT COUNT(*) n FROM source_snapshots`)
      .first<{ n: number }>();
    expect(count!.n).toBe(0);
  });

  it("refuses a file whose size is not the promised one", async () => {
    const { db } = await migratedD1();
    const { bucket } = fakeBucket();
    const content = bytesOf("abcdefgh");
    await expect(upload(db, bucket, content, { bytes: 9 })).rejects.toMatchObject({ status: 422 });
  });

  it("aborts an upload", async () => {
    const { db } = await migratedD1();
    const { bucket, uploads } = fakeBucket();
    const content = bytesOf("x");
    const begin = await beginArchiveUpload(
      db,
      bucket,
      parseArchiveBegin(await beginBody(content), NOW),
    );
    if (begin.duplicate) throw new Error("unexpected duplicate");
    await abortArchiveUpload(bucket, { key: begin.r2Key, uploadId: begin.uploadId });
    expect(uploads.size).toBe(0);
  });

  it("validates the begin body", async () => {
    const ok = await beginBody(bytesOf("x"));
    expect(parseArchiveBegin(ok, NOW).contentType).toBe("application/json; charset=utf-8");
    const bad: [Record<string, unknown>, RegExp][] = [
      [{ source: "directory_mi_townships" }, /source must be one of: datacenter_research/],
      [{ source_url: "ftp://x" }, /source_url/],
      [{ filename: "../a.pdf" }, /filename/],
      [{ filename: "a b.pdf" }, /filename/],
      [{ sha256: "ABC" }, /sha256/],
      [{ bytes: 0 }, /bytes/],
      [{ bytes: 1.5 }, /bytes/],
      [{ bytes: 400 * 1024 * 1024 }, /bytes/],
      [{ fetched_at: "2026-12-03" }, /fetched_at/],
      [{ fetched_at: "2026-12-05T00:00:00Z" }, /fetched_at/],
    ];
    for (const [over, msg] of bad) {
      expect(() => parseArchiveBegin({ ...ok, ...over }, NOW)).toThrow(msg);
    }
    expect(parseArchiveBegin({ ...ok, content_type: 7 }, NOW).contentType).toBe(
      "application/octet-stream",
    );
  });

  it("validates part numbers, part sizes, refs and part lists", async () => {
    const { bucket } = fakeBucket();
    const ref = { key: "sources/datacenter_research/2026-12-03/a.pdf", uploadId: "u" };
    await expect(uploadArchivePart(bucket, ref, 0, new ArrayBuffer(1))).rejects.toThrow(/part/);
    await expect(uploadArchivePart(bucket, ref, 1, new ArrayBuffer(0))).rejects.toThrow(/part/);
    expect(() => parseArchiveRef("sources/census_gus/2026-12-03/a.pdf", "u")).toThrow(/key/);
    expect(() => parseArchiveRef("sources/datacenter_research/2026-12-03/../x", "u")).toThrow(
      /key/,
    );
    expect(() => parseArchiveRef(ref.key, "")).toThrow(/upload_id/);
    expect(parseArchiveRef(ref.key, "u")).toEqual(ref);
    expect(() => parseArchiveParts([])).toThrow(ArchiveUploadError);
    expect(() => parseArchiveParts([{ partNumber: "1", etag: "e" }])).toThrow(/partNumber/);
    expect(parseArchiveParts([{ partNumber: 1, etag: "e", extra: 1 }])).toEqual([
      { partNumber: 1, etag: "e" },
    ]);
  });

  it("hashes a stream the same as a buffer", async () => {
    const content = bytesOf("ünïcode and bytes \u0000ÿ");
    expect(await sha256OfStream(new Blob([content]).stream() as ReadableStream<Uint8Array>)).toBe(
      await sha256Hex(content.slice().buffer),
    );
  });
});

describe("bulk dataset sources (epa_sdwa)", () => {
  it("are archive sources but not research topics, each with its own size cap", () => {
    expect(Object.keys(DATASET_ARCHIVE_SOURCES)).toEqual([
      EPA_SDWA_SOURCE,
      NBI_SOURCE,
      GRANTS_SOURCE,
      TURNOUT_SOURCE,
      LIBRARY_SOURCE,
      HUD_SOURCE,
      ELECTRIC_SOURCE,
      TRANSIT_SOURCE,
      PROPERTY_TAX_SOURCE,
      PROPERTY_TAX_ROWS_SOURCE,
      PENSIONS_SOURCE,
      PENSIONS_ROWS_SOURCE,
      CENSUS_PENSIONS_SOURCE,
      CENSUS_PENSIONS_ROWS_SOURCE,
      WASTEWATER_SOURCE,
      WASTEWATER_BUILT_SOURCE,
    ]);
    expect(isArchiveSource(EPA_SDWA_SOURCE)).toBe(true);
    expect(isResearchArchiveSource(EPA_SDWA_SOURCE)).toBe(false);
    expect(isArchiveSource("census_gus")).toBe(false);
    expect(archiveMaxBytes(EPA_SDWA_SOURCE)).toBe(EPA_SDWA_MAX_BYTES);
    expect(archiveMaxBytes("datacenter_research")).toBe(MAX_ARCHIVE_BYTES);
  });

  it("accepts the 558 MB EPA zip under its own cap; research files keep theirs", async () => {
    const body = {
      ...(await beginBody(bytesOf("x"))),
      source: EPA_SDWA_SOURCE,
      filename: "SDWA_latest_downloads.zip",
      bytes: 558_010_511,
    };
    expect(parseArchiveBegin(body, NOW).source).toBe(EPA_SDWA_SOURCE);
    expect(() => parseArchiveBegin({ ...body, bytes: EPA_SDWA_MAX_BYTES + 1 }, NOW)).toThrow(
      /bytes must be an integer/,
    );
    expect(() =>
      parseArchiveBegin({ ...body, source: "datacenter_research", bytes: 558_010_511 }, NOW),
    ).toThrow(/bytes must be an integer 1\.\.314572800/);
    const key = `sources/${EPA_SDWA_SOURCE}/2026-12-03/SDWA_latest_downloads.zip`;
    expect(parseArchiveRef(key, "u")).toEqual({ key, uploadId: "u" });
    expect(() => parseArchiveRef("sources/census_gus/2026-12-03/a.zip", "u")).toThrow(/key/);
  });
});

describe("built files (epa_npdes_built)", () => {
  const content = bytesOf('{"governments":{}}');
  const built = async (over: Record<string, unknown> = {}) =>
    beginBody(content, { source: WASTEWATER_BUILT_SOURCE, built_from: 1, build: 2, ...over });

  it("must name the raw snapshot and the build; other sources may not", async () => {
    const body = await built();
    const raw = await beginBody(content, { source: WASTEWATER_SOURCE });
    expect(parseArchiveBegin(body, NOW).built).toEqual({ snapshotId: 1, build: 2 });
    for (const over of [
      { built_from: undefined },
      { build: undefined },
      { build: 0 },
      { built_from: "1" },
    ])
      expect(() => parseArchiveBegin({ ...body, ...over }, NOW)).toThrow(/built_from/);
    expect(() => parseArchiveBegin({ ...raw, built_from: 1 }, NOW)).toThrow(/not a built file/);
  });

  it("is registered with what it was built from, once that raw file is stored", async () => {
    const { db } = await migratedD1();
    const bucket = fakeBucket();
    const go = (over: Record<string, unknown>) => upload(db, bucket.bucket, content, over);
    const over = { source: WASTEWATER_BUILT_SOURCE, built_from: 1, build: 2 };
    await expect(go(over)).rejects.toThrow(/no epa_npdes snapshot 1/);
    await go({ source: "datacenter_research" });
    await expect(go(over)).rejects.toThrow(/no epa_npdes snapshot 1/);
    await go({ source: WASTEWATER_SOURCE, filename: "raw.zip" });
    await go({ ...over, built_from: 2 });
    const rows = await db.prepare("SELECT source, note FROM source_snapshots ORDER BY id").all();
    expect(rows.results).toEqual([
      { source: "datacenter_research", note: null },
      { source: "epa_npdes", note: null },
      { source: "epa_npdes_built", note: "built from snapshot 2, build 2" },
    ]);
  });
});
