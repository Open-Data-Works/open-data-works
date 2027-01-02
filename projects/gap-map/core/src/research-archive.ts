/**
 * Research archive: raw source files a research pass fetched (a data-center pilot's Legistar
 * matters and CivicClerk packets), stored byte for byte in R2 `civic-sources` and registered in
 * `source_snapshots` (.claude/rules/sources.md). A script fetches each file politely, checks its
 * sha256 against the pilot's recorded one, then uploads it here.
 *
 * Files run to ~200 MB, over a Worker's request-body limit, so every upload is an R2 multipart
 * upload: `beginArchiveUpload` → `uploadArchivePart` (one request per part) →
 * `completeArchiveUpload`. The expected sha256 is fixed at begin (in the upload's metadata); at
 * complete the Worker reads the stored object back, hashes it, and registers it only when the
 * hash and size match. A mismatched object is deleted before anything points at it.
 */
import { EPA_SDWA_MAX_BYTES, EPA_SDWA_SOURCE } from "./epa-water.js";
import {
  WASTEWATER_BUILT_MAX_BYTES,
  WASTEWATER_BUILT_SOURCE,
  WASTEWATER_MAX_BYTES,
  WASTEWATER_SOURCE,
} from "./epa-wastewater.js";
import { ELECTRIC_MAX_BYTES, ELECTRIC_SOURCE } from "./city-electric.js";
import { TRANSIT_MAX_BYTES, TRANSIT_SOURCE } from "./city-transit.js";
import { HUD_MAX_BYTES, HUD_SOURCE } from "./hud-allocations.js";
import {
  CENSUS_PENSIONS_MAX_BYTES,
  CENSUS_PENSIONS_ROWS_SOURCE,
  CENSUS_PENSIONS_SOURCE,
} from "./census-pensions.js";
import { PENSIONS_MAX_BYTES, PENSIONS_ROWS_SOURCE, PENSIONS_SOURCE } from "./pensions.js";
import {
  PROPERTY_TAX_MAX_BYTES,
  PROPERTY_TAX_ROWS_SOURCE,
  PROPERTY_TAX_SOURCE,
} from "./property-tax.js";
import { LIBRARY_MAX_BYTES, LIBRARY_SOURCE } from "./libraries.js";
import { TURNOUT_MAX_BYTES, TURNOUT_SOURCE } from "./voter-turnout.js";
import { GRANTS_MAX_BYTES, GRANTS_SOURCE } from "./federal-grants.js";
import { NBI_MAX_BYTES, NBI_SOURCE } from "./nbi.js";
import { sha256Hex } from "./sources.js";

/**
 * Research topics whose pilots store files through the archive (completeness-tested). Each has
 * its `source_snapshots.source` (and R2 prefix sources/<source>/) and the folder under
 * docs/research/ holding the pilot's snapshots.csv. The data-center pilot's source predates the
 * registry and keeps its name. Adding a topic needs no migration: source has no CHECK (0001).
 */
export const RESEARCH_TOPICS = {
  datacenter: { source: "datacenter_research", pilot: "datacenter-pilot" },
  tax_incentives: { source: "tax_incentives_research", pilot: "tax-incentives-pilot" },
  surveillance_tech: { source: "surveillance_tech_research", pilot: "surveillance-tech-pilot" },
  opioid_settlements: {
    source: "opioid_settlements_research",
    pilot: "opioid-settlements-pilot",
  },
  energy_siting: { source: "energy_siting_research", pilot: "energy-siting-pilot" },
  immigration_enforcement: {
    source: "immigration_enforcement_research",
    pilot: "immigration-enforcement-pilot",
  },
  police_settlements: { source: "police_settlements_research", pilot: "police-settlements-pilot" },
  local_ai: { source: "local_ai_research", pilot: "local-ai-pilot" },
  no_bid_contracts: { source: "no_bid_contracts_research", pilot: "no-bid-contracts-pilot" },
  housing_zoning: { source: "housing_zoning_research", pilot: "housing-zoning-pilot" },
} as const;
export type ResearchTopic = keyof typeof RESEARCH_TOPICS;
export type ResearchArchiveSource = (typeof RESEARCH_TOPICS)[ResearchTopic]["source"];

/**
 * Each topic's name as readers see it (the trust pages). A Record, so a topic without a label is a
 * type error; a test also checks every label is set and unique.
 */
export const RESEARCH_TOPIC_LABELS: Record<ResearchTopic, string> = {
  datacenter: "Data centers",
  tax_incentives: "Tax breaks and incentive deals",
  surveillance_tech: "Police surveillance technology",
  opioid_settlements: "Opioid settlement money",
  energy_siting: "Energy siting",
  immigration_enforcement: "Immigration enforcement",
  police_settlements: "Police, sheriff and jail settlements",
  local_ai: "Local AI policies",
  no_bid_contracts: "No-bid and emergency contracts",
  housing_zoning: "Housing and zoning",
};

/** Topic names, in registry order. */
export const RESEARCH_TOPIC_NAMES = Object.keys(RESEARCH_TOPICS) as ResearchTopic[];

/** Sources whose files come in through the research archive: one per topic. */
export const RESEARCH_ARCHIVE_SOURCES: readonly ResearchArchiveSource[] = RESEARCH_TOPIC_NAMES.map(
  (t) => RESEARCH_TOPICS[t].source,
);

export function isResearchTopic(value: string): value is ResearchTopic {
  return Object.prototype.hasOwnProperty.call(RESEARCH_TOPICS, value);
}

export function isResearchArchiveSource(value: string): value is ResearchArchiveSource {
  return (RESEARCH_ARCHIVE_SOURCES as readonly string[]).includes(value);
}

/**
 * Bulk public datasets stored through the same upload (a Worker cannot download them whole):
 * each with its largest accepted file. They are not research topics and get no pilot folder.
 */
export const DATASET_ARCHIVE_SOURCES = {
  [EPA_SDWA_SOURCE]: { maxBytes: EPA_SDWA_MAX_BYTES },
  [NBI_SOURCE]: { maxBytes: NBI_MAX_BYTES },
  [GRANTS_SOURCE]: { maxBytes: GRANTS_MAX_BYTES },
  [TURNOUT_SOURCE]: { maxBytes: TURNOUT_MAX_BYTES },
  [LIBRARY_SOURCE]: { maxBytes: LIBRARY_MAX_BYTES },
  [HUD_SOURCE]: { maxBytes: HUD_MAX_BYTES },
  [ELECTRIC_SOURCE]: { maxBytes: ELECTRIC_MAX_BYTES },
  [TRANSIT_SOURCE]: { maxBytes: TRANSIT_MAX_BYTES },
  [PROPERTY_TAX_SOURCE]: { maxBytes: PROPERTY_TAX_MAX_BYTES },
  [PROPERTY_TAX_ROWS_SOURCE]: { maxBytes: PROPERTY_TAX_MAX_BYTES },
  [PENSIONS_SOURCE]: { maxBytes: PENSIONS_MAX_BYTES },
  [PENSIONS_ROWS_SOURCE]: { maxBytes: PENSIONS_MAX_BYTES },
  [CENSUS_PENSIONS_SOURCE]: { maxBytes: CENSUS_PENSIONS_MAX_BYTES },
  [CENSUS_PENSIONS_ROWS_SOURCE]: { maxBytes: CENSUS_PENSIONS_MAX_BYTES },
  [WASTEWATER_SOURCE]: { maxBytes: WASTEWATER_MAX_BYTES },
  [WASTEWATER_BUILT_SOURCE]: { maxBytes: WASTEWATER_BUILT_MAX_BYTES },
} as const;
export type DatasetArchiveSource = keyof typeof DATASET_ARCHIVE_SOURCES;
export type ArchiveSource = ResearchArchiveSource | DatasetArchiveSource;

/**
 * Files we built from a raw one: each with the source it is built from. An upload must name the raw snapshot and the build, and both are kept in its note.
 */
const BUILT_FROM: Partial<Record<ArchiveSource, DatasetArchiveSource>> = {
  [WASTEWATER_BUILT_SOURCE]: WASTEWATER_SOURCE,
  [PROPERTY_TAX_ROWS_SOURCE]: PROPERTY_TAX_SOURCE,
  [PENSIONS_ROWS_SOURCE]: PENSIONS_SOURCE,
  [CENSUS_PENSIONS_ROWS_SOURCE]: CENSUS_PENSIONS_SOURCE,
};

/** Every source the archive stores: research topics' and bulk datasets'. */
export function isArchiveSource(value: string): value is ArchiveSource {
  return (
    isResearchArchiveSource(value) ||
    Object.prototype.hasOwnProperty.call(DATASET_ARCHIVE_SOURCES, value)
  );
}

/** Largest file the archive takes for a source. */
export function archiveMaxBytes(source: ArchiveSource): number {
  return isResearchArchiveSource(source)
    ? MAX_ARCHIVE_BYTES
    : DATASET_ARCHIVE_SOURCES[source].maxBytes;
}

/** Largest research file the archive takes (the pilot's largest is ~198 MB). */
export const MAX_ARCHIVE_BYTES = 300 * 1024 * 1024;
/** Largest single part: the script's part size, so a part buffered in the isolate stays small. */
export const MAX_ARCHIVE_PART_BYTES = 32 * 1024 * 1024;
/** R2's own limit on parts per multipart upload. */
export const MAX_ARCHIVE_PARTS = 10_000;

export const ARCHIVE_FILENAME_RE = /^[A-Za-z0-9._-]{1,100}$/;
const SHA256_RE = /^[0-9a-f]{64}$/;
/** fetched_at may run ahead of the Worker's clock by at most this much (clock skew). */
const MAX_CLOCK_SKEW_MS = 5 * 60 * 1000;

export class ArchiveUploadError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 409 | 422 = 400,
  ) {
    super(message);
  }
}

export interface ArchiveBeginInput {
  source: ArchiveSource;
  sourceUrl: string;
  filename: string;
  sha256: string;
  bytes: number;
  fetchedAt: string;
  contentType: string;
  /** For a built file only: the raw file's snapshot, and the version of the code that built it. */
  built?: { snapshotId: number; build: number };
}

/** Validates a begin body; throws ArchiveUploadError naming the first bad field. */
export function parseArchiveBegin(
  body: Record<string, unknown>,
  now = new Date(),
): ArchiveBeginInput {
  const { topic, source_url, filename, sha256, bytes, fetched_at, content_type } = body;
  // A caller names the topic (or, as the data-center script first did, its source); when both
  // are given they must agree.
  if (topic !== undefined && (typeof topic !== "string" || !isResearchTopic(topic))) {
    throw new ArchiveUploadError(`topic must be one of: ${RESEARCH_TOPIC_NAMES.join(", ")}`);
  }
  const source = topic === undefined ? body["source"] : RESEARCH_TOPICS[topic].source;
  if (typeof source !== "string" || !isArchiveSource(source)) {
    throw new ArchiveUploadError(
      `source must be one of: ${[...RESEARCH_ARCHIVE_SOURCES, ...Object.keys(DATASET_ARCHIVE_SOURCES)].join(", ")} ` +
        `(or give topic: ${RESEARCH_TOPIC_NAMES.join(", ")})`,
    );
  }
  if (body["source"] !== undefined && body["source"] !== source) {
    throw new ArchiveUploadError(
      `source ${JSON.stringify(body["source"])} is not topic ${String(topic)}'s`,
    );
  }
  if (typeof source_url !== "string" || !/^https?:\/\/\S+$/.test(source_url)) {
    throw new ArchiveUploadError("source_url (http/https) is required");
  }
  if (typeof filename !== "string" || !ARCHIVE_FILENAME_RE.test(filename)) {
    throw new ArchiveUploadError("filename ([A-Za-z0-9._-], 1..100) is required");
  }
  if (typeof sha256 !== "string" || !SHA256_RE.test(sha256)) {
    throw new ArchiveUploadError("sha256 (64 lowercase hex) is required");
  }
  if (
    typeof bytes !== "number" ||
    !Number.isInteger(bytes) ||
    bytes < 1 ||
    bytes > archiveMaxBytes(source)
  ) {
    throw new ArchiveUploadError(`bytes must be an integer 1..${archiveMaxBytes(source)}`);
  }
  const at = typeof fetched_at === "string" ? Date.parse(fetched_at) : NaN;
  if (
    typeof fetched_at !== "string" ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/.test(fetched_at) ||
    Number.isNaN(at) ||
    at > now.getTime() + MAX_CLOCK_SKEW_MS
  ) {
    throw new ArchiveUploadError("fetched_at must be a past UTC ISO time (…Z)");
  }
  const type =
    typeof content_type === "string" && /^[\w.+-]+\/[\w.+-]+/.test(content_type)
      ? content_type.slice(0, 200)
      : "application/octet-stream";
  const { built_from, build } = body;
  const isCount = (n: unknown): n is number => Number.isInteger(n) && (n as number) > 0;
  const raw = BUILT_FROM[source];
  if (raw && !(isCount(built_from) && isCount(build)))
    throw new ArchiveUploadError(
      `built_from (the ${raw} snapshot id) and build (a version number) are required for ${source}`,
    );
  if (!raw && (built_from !== undefined || build !== undefined))
    throw new ArchiveUploadError(`${source} is not a built file: no built_from or build`);
  return {
    source,
    ...(isCount(built_from) && isCount(build) ? { built: { snapshotId: built_from, build } } : {}),
    sourceUrl: source_url,
    filename,
    sha256,
    bytes,
    fetchedAt: new Date(at).toISOString(),
    contentType: type,
  };
}

/** R2 key: sources/<source>/<fetched date>/<filename> (the fetch date, not the upload date). */
export function archiveKey(input: Pick<ArchiveBeginInput, "source" | "fetchedAt" | "filename">) {
  return `sources/${input.source}/${input.fetchedAt.slice(0, 10)}/${input.filename}`;
}

export type ArchiveBegin =
  | { duplicate: true; snapshotId: number; r2Key: string }
  | { duplicate: false; r2Key: string; uploadId: string };

/**
 * Starts an upload, or reports the snapshot already holding this file (same source and sha256).
 * Refuses a key already registered or already in the bucket: a stored file is never replaced.
 */
export async function beginArchiveUpload(
  db: D1Database,
  bucket: R2Bucket,
  input: ArchiveBeginInput,
): Promise<ArchiveBegin> {
  const seen = await db
    .prepare(`SELECT id, r2_key FROM source_snapshots WHERE source = ? AND sha256 = ?`)
    .bind(input.source, input.sha256)
    .first<{ id: number; r2_key: string }>();
  if (seen) return { duplicate: true, snapshotId: seen.id, r2Key: seen.r2_key };
  const raw = BUILT_FROM[input.source];
  if (raw && input.built) {
    const from = await db
      .prepare(`SELECT id FROM source_snapshots WHERE id = ? AND source = ?`)
      .bind(input.built.snapshotId, raw)
      .first<{ id: number }>();
    if (!from)
      throw new ArchiveUploadError(`no ${raw} snapshot ${input.built.snapshotId}: store it first`);
  }
  const r2Key = archiveKey(input);
  await refuseRegisteredKey(db, r2Key);
  if (await bucket.head(r2Key)) {
    // An object with no row: an earlier complete stored it, then failed before registering it
    // (a D1 error, a lost connection). Register it when it is exactly the file promised now;
    // anything else stays untouched for a person to look at.
    const adopted = await registerStoredObject(db, bucket, r2Key, input);
    if (adopted.ok) return { duplicate: true, snapshotId: adopted.stored.snapshotId, r2Key };
    throw new ArchiveUploadError(
      `${r2Key} is already stored, unregistered and not this file (${adopted.reason}); ` +
        "a stored file is never replaced",
      409,
    );
  }
  const upload = await bucket.createMultipartUpload(r2Key, {
    httpMetadata: { contentType: input.contentType },
    customMetadata: {
      source: input.source,
      sourceUrl: input.sourceUrl,
      sha256: input.sha256,
      bytes: String(input.bytes),
      fetchedAt: input.fetchedAt,
      ...(input.built
        ? { note: `built from snapshot ${input.built.snapshotId}, build ${input.built.build}` }
        : {}),
    },
  });
  return { duplicate: false, r2Key, uploadId: upload.uploadId };
}

async function refuseRegisteredKey(db: D1Database, r2Key: string): Promise<void> {
  const taken = await db
    .prepare(`SELECT id FROM source_snapshots WHERE r2_key = ?`)
    .bind(r2Key)
    .first<{ id: number }>();
  if (taken) {
    throw new ArchiveUploadError(
      `${r2Key} is already stored; a stored file is never replaced`,
      409,
    );
  }
}

async function refuseTakenKey(db: D1Database, bucket: R2Bucket, r2Key: string): Promise<void> {
  await refuseRegisteredKey(db, r2Key);
  if (await bucket.head(r2Key)) {
    throw new ArchiveUploadError(
      `${r2Key} is already stored; a stored file is never replaced`,
      409,
    );
  }
}

/** Upload id and key as the routes receive them, checked before they reach R2. */
export function parseArchiveRef(
  key: unknown,
  uploadId: unknown,
): { key: string; uploadId: string } {
  if (
    typeof key !== "string" ||
    !/^sources\/[a-z0-9_]+\/\d{4}-\d{2}-\d{2}\/[A-Za-z0-9._-]{1,100}$/.test(key) ||
    !isArchiveSource(key.split("/")[1] ?? "")
  ) {
    throw new ArchiveUploadError("key must be a research-archive key from begin");
  }
  if (typeof uploadId !== "string" || uploadId.length === 0 || uploadId.length > 1024) {
    throw new ArchiveUploadError("upload_id from begin is required");
  }
  return { key, uploadId };
}

export async function uploadArchivePart(
  bucket: R2Bucket,
  ref: { key: string; uploadId: string },
  partNumber: number,
  data: ArrayBuffer,
): Promise<R2UploadedPart> {
  if (!Number.isInteger(partNumber) || partNumber < 1 || partNumber > MAX_ARCHIVE_PARTS) {
    throw new ArchiveUploadError(`part must be an integer 1..${MAX_ARCHIVE_PARTS}`);
  }
  if (data.byteLength === 0 || data.byteLength > MAX_ARCHIVE_PART_BYTES) {
    throw new ArchiveUploadError(`a part must be 1..${MAX_ARCHIVE_PART_BYTES} bytes`);
  }
  return bucket.resumeMultipartUpload(ref.key, ref.uploadId).uploadPart(partNumber, data);
}

export function parseArchiveParts(value: unknown): R2UploadedPart[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_ARCHIVE_PARTS) {
    throw new ArchiveUploadError("parts ([{partNumber, etag}], from each part upload) is required");
  }
  return value.map((p: unknown) => {
    const part = p as { partNumber?: unknown; etag?: unknown };
    if (
      typeof part !== "object" ||
      part === null ||
      typeof part.partNumber !== "number" ||
      !Number.isInteger(part.partNumber) ||
      typeof part.etag !== "string"
    ) {
      throw new ArchiveUploadError("each part needs an integer partNumber and a string etag");
    }
    return { partNumber: part.partNumber, etag: part.etag };
  });
}

/** sha256 of a stream, without holding the whole file in memory where the runtime allows. */
export async function sha256OfStream(stream: ReadableStream<Uint8Array>): Promise<string> {
  const Digest = (
    crypto as unknown as {
      DigestStream?: new (alg: string) => WritableStream & { digest: Promise<ArrayBuffer> };
    }
  ).DigestStream;
  if (Digest) {
    const digest = new Digest("SHA-256");
    await stream.pipeTo(digest);
    return toHex(await digest.digest);
  }
  // Node (tests): no DigestStream, so read it whole.
  return sha256Hex(await new Response(stream).arrayBuffer());
}

function toHex(buf: ArrayBuffer): string {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export interface ArchiveStored {
  snapshotId: number;
  r2Key: string;
  sha256: string;
  bytes: number;
  duplicate: false;
}

/**
 * Completes the upload, hashes the stored object, and registers it in source_snapshots when it
 * is the file begin promised. A wrong hash or size deletes the object (nothing points at it yet)
 * and fails with 422.
 */
export async function completeArchiveUpload(
  db: D1Database,
  bucket: R2Bucket,
  ref: { key: string; uploadId: string },
  parts: R2UploadedPart[],
): Promise<ArchiveStored> {
  await refuseTakenKey(db, bucket, ref.key);
  await bucket.resumeMultipartUpload(ref.key, ref.uploadId).complete(parts);
  const r = await registerStoredObject(db, bucket, ref.key);
  if (r.ok) return r.stored;
  if (r.reason !== "missing") await bucket.delete(ref.key);
  throw new ArchiveUploadError(`stored file is not the one promised (${r.reason}); deleted`, 422);
}

/**
 * Hashes the object at `key` and registers it in source_snapshots when it is the file its
 * upload metadata promised (and, with `promise`, the file the caller promises now).
 */
async function registerStoredObject(
  db: D1Database,
  bucket: R2Bucket,
  key: string,
  promise?: Pick<ArchiveBeginInput, "sha256" | "bytes">,
): Promise<{ ok: true; stored: ArchiveStored } | { ok: false; reason: string }> {
  const obj = await bucket.get(key);
  if (!obj) return { ok: false, reason: "missing" };
  const meta = obj.customMetadata ?? {};
  const expected = { sha256: meta["sha256"], bytes: Number(meta["bytes"]) };
  if (!meta["source"] || !meta["sourceUrl"] || !meta["fetchedAt"]) {
    await obj.body.cancel();
    return { ok: false, reason: "no upload metadata" };
  }
  if (promise && (promise.sha256 !== expected.sha256 || promise.bytes !== expected.bytes)) {
    await obj.body.cancel();
    return { ok: false, reason: `promised ${expected.sha256}, ${expected.bytes} bytes` };
  }
  const sha256 = await sha256OfStream(obj.body as ReadableStream<Uint8Array>);
  if (sha256 !== expected.sha256 || obj.size !== expected.bytes) {
    return {
      ok: false,
      reason:
        `sha256 ${sha256}, ${obj.size} bytes; expected ` +
        `${expected.sha256}, ${expected.bytes} bytes`,
    };
  }
  const row = await db
    .prepare(
      `INSERT INTO source_snapshots (source, source_url, r2_key, sha256, bytes, fetched_at, note)
       VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id`,
    )
    .bind(
      meta["source"],
      meta["sourceUrl"],
      key,
      sha256,
      obj.size,
      meta["fetchedAt"],
      meta["note"] ?? null,
    )
    .first<{ id: number }>();
  return {
    ok: true,
    stored: { snapshotId: row!.id, r2Key: key, sha256, bytes: obj.size, duplicate: false },
  };
}

export async function abortArchiveUpload(
  bucket: R2Bucket,
  ref: { key: string; uploadId: string },
): Promise<void> {
  await bucket.resumeMultipartUpload(ref.key, ref.uploadId).abort();
}
