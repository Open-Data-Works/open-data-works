// Officials roster, step 3 (docs/research/officials-roster/README.md, "Bodies"; migration 0027):
// offices and stated terms from a Legistar client's /bodies and /officerecords answers.
//
// Privacy (rulings odw-no-private-names, odw-migration-0027-approved): names and offices of public
// officials only. The only URL a roster answer may come from is the one legistarRosterUrl builds,
// whose $select names no contact field, and an answer row carrying any field outside that $select
// is refused before anything is stored. So an email, phone, address, fax or URL can never reach R2
// or D1 through this module.
//
// Two steps, as every source (.claude/rules/sources.md):
//   storeRosterAnswer   — one raw answer page into R2 + source_snapshots (no shaping).
//   shapeLegistarTerms  — official_terms from the client's latest stored pages only (no request
//                         to Legistar). Dates exactly as stated; an end date is never inferred.
import { clientOpenSql } from "./client-refusals.js";
import { normalizeOfficialName, isNotAPerson } from "./officials.js";
import { sha256Hex } from "./sources.js";
import {
  REVIEWED_GOVERNING_BODIES,
  reviewedGoverningBodyIds,
  type ReviewedBodyMismatch,
  type ReviewedGoverningBody,
} from "./governing-bodies.js";

export const LEGISTAR_ROSTER_API = "https://webapi.legistar.com/v1";

/** The two Legistar answers a roster reads. */
export const LEGISTAR_ROSTER_KINDS = ["bodies", "officerecords"] as const;
export type LegistarRosterKind = (typeof LEGISTAR_ROSTER_KINDS)[number];

export function isLegistarRosterKind(v: unknown): v is LegistarRosterKind {
  return typeof v === "string" && (LEGISTAR_ROSTER_KINDS as readonly string[]).includes(v);
}

/**
 * The $select of each answer: ids, names, offices, body types and dates. Nothing else (no
 * BodyContact*, OfficeRecordEmail, OfficeRecordSupport*, OfficeRecordExtraText). A test checks no
 * field here looks like a contact field (CONTACT_FIELD_RE).
 */
export const LEGISTAR_ROSTER_FIELDS = {
  bodies: ["BodyId", "BodyName", "BodyTypeId", "BodyTypeName", "BodyActiveFlag"],
  officerecords: [
    "OfficeRecordId",
    "OfficeRecordPersonId",
    "OfficeRecordFullName",
    "OfficeRecordBodyId",
    "OfficeRecordBodyName",
    "OfficeRecordTitle",
    "OfficeRecordMemberType",
    "OfficeRecordStartDate",
    "OfficeRecordEndDate",
  ],
} as const satisfies Record<LegistarRosterKind, readonly string[]>;

/** Field names that would carry contact data: never selected, never stored. */
export const CONTACT_FIELD_RE =
  /mail|phone|fax|address|contact|support|extratext|url|web|www|street|city|zip|cell|mobile/i;

/** source_snapshots.source per answer kind (no CHECK on source: no migration). */
export const LEGISTAR_ROSTER_SOURCES = {
  bodies: "legistar_bodies",
  officerecords: "legistar_officerecords",
} as const satisfies Record<LegistarRosterKind, string>;

/** official_terms.source for rows shaped here. */
export const OFFICERECORDS_TERM_SOURCE = "legistar_officerecords";

/** Legistar's largest page ($top); a shorter page is the last one. */
export const LEGISTAR_ROSTER_PAGE = 1000;
/** Pages read per answer kind at most ($skip up to 19,000). */
export const MAX_ROSTER_PAGES = 20;
/** Largest answer page accepted (a full officerecords page is ~300 KB). */
export const MAX_ROSTER_ANSWER_BYTES = 3_000_000;

/** official_terms.body_kind (README "Bodies"; code-owned vocabulary). */
export const OFFICIAL_BODY_KINDS = ["governing", "committee", "appointed"] as const;
export type OfficialBodyKind = (typeof OFFICIAL_BODY_KINDS)[number];

/** Why an office record got no official_terms row (shapeLegistarTerms counts each). */
export const ROSTER_UNLINKED_REASONS = [
  "shared_client",
  "ambiguous_person",
  "not_governing",
  "not_current",
  "name_form",
  "name_taken",
] as const;
export type RosterUnlinkedReason = (typeof ROSTER_UNLINKED_REASONS)[number];

/** What a shaping call found (shapeLegistarTerms). */
export const ROSTER_SHAPE_STATUSES = ["shaped", "not_stored", "incomplete"] as const;
export type RosterShapeStatus = (typeof ROSTER_SHAPE_STATUSES)[number];

export class RosterInputError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 404 | 413 = 400,
  ) {
    super(message);
  }
}

const CLIENT_RE = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * The only URL a roster answer may be fetched from and stored under: the client's /bodies or
 * /officerecords with the fixed $select, ordered by id, one page of LEGISTAR_ROSTER_PAGE rows.
 */
export function legistarRosterUrl(client: string, kind: LegistarRosterKind, skip: number): string {
  if (!CLIENT_RE.test(client)) throw new RosterInputError(`bad Legistar client ${client}`);
  if (!isLegistarRosterKind(kind)) throw new RosterInputError(`bad kind ${String(kind)}`);
  if (
    !Number.isSafeInteger(skip) ||
    skip < 0 ||
    skip % LEGISTAR_ROSTER_PAGE !== 0 ||
    skip >= LEGISTAR_ROSTER_PAGE * MAX_ROSTER_PAGES
  ) {
    throw new RosterInputError(
      `skip must be a multiple of ${LEGISTAR_ROSTER_PAGE} below ${LEGISTAR_ROSTER_PAGE * MAX_ROSTER_PAGES}`,
    );
  }
  const fields = LEGISTAR_ROSTER_FIELDS[kind];
  return (
    `${LEGISTAR_ROSTER_API}/${client}/${kind}?$select=${fields.join(",")}` +
    `&$orderby=${fields[0]}&$top=${LEGISTAR_ROSTER_PAGE}&$skip=${skip}`
  );
}

/** The per-record URL an official_terms row cites (Legistar's own record endpoint). */
export function legistarOfficeRecordUrl(client: string, officeRecordId: number): string {
  return `${LEGISTAR_ROSTER_API}/${client}/officerecords/${officeRecordId}`;
}

export interface LegistarBody {
  BodyId: number;
  BodyName: string | null;
  BodyTypeId: number | null;
  BodyTypeName: string | null;
  BodyActiveFlag: number | null;
}

export interface LegistarOfficeRecord {
  OfficeRecordId: number;
  OfficeRecordPersonId: number | null;
  OfficeRecordFullName: string | null;
  OfficeRecordBodyId: number | null;
  OfficeRecordBodyName: string | null;
  OfficeRecordTitle: string | null;
  OfficeRecordMemberType: string | null;
  OfficeRecordStartDate: string | null;
  OfficeRecordEndDate: string | null;
}

type RosterRow<K extends LegistarRosterKind> = K extends "bodies"
  ? LegistarBody
  : LegistarOfficeRecord;

/**
 * Parses one answer page. Throws RosterInputError when it is not a JSON array of objects, a row
 * carries a field outside the kind's $select (a contact field could be among them), or a row's id
 * is not an integer.
 */
export function parseRosterAnswer<K extends LegistarRosterKind>(
  kind: K,
  text: string,
): RosterRow<K>[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new RosterInputError("answer is not JSON");
  }
  if (!Array.isArray(parsed)) throw new RosterInputError("answer is not a JSON array");
  const allowed = new Set<string>(LEGISTAR_ROSTER_FIELDS[kind]);
  const idField = LEGISTAR_ROSTER_FIELDS[kind][0];
  for (const row of parsed as unknown[]) {
    if (typeof row !== "object" || row === null || Array.isArray(row)) {
      throw new RosterInputError("answer row is not an object");
    }
    for (const key of Object.keys(row)) {
      if (!allowed.has(key)) throw new RosterInputError(`answer row carries field ${key}`);
    }
    if (!Number.isSafeInteger((row as Record<string, unknown>)[idField])) {
      throw new RosterInputError(`answer row has no integer ${idField}`);
    }
  }
  return parsed as RosterRow<K>[];
}

// ── Store ──────────────────────────────────────────────────────────────────────────────────

export interface RosterAnswerInput {
  client: string;
  kind: LegistarRosterKind;
  skip: number;
  /** Must equal legistarRosterUrl(client, kind, skip). */
  url: string;
  contentType: string;
  body: string;
}

export interface RosterAnswerStored {
  snapshotId: number;
  source: string;
  sourceUrl: string;
  r2Key: string;
  sha256: string;
  bytes: number;
  rows: number;
  /** The same bytes as the latest stored answer of this URL: nothing new was written. */
  duplicate: boolean;
  /** A page shorter than LEGISTAR_ROSTER_PAGE: no further page to fetch. */
  lastPage: boolean;
}

/** Validates a store body; throws RosterInputError naming the first bad field. */
export function parseRosterAnswerPost(body: unknown): RosterAnswerInput {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw new RosterInputError("body must be a JSON object");
  }
  const b = body as Record<string, unknown>;
  if (typeof b.client !== "string" || !CLIENT_RE.test(b.client)) {
    throw new RosterInputError("client (a Legistar client name) is required");
  }
  if (!isLegistarRosterKind(b.kind)) {
    throw new RosterInputError(`kind must be one of ${LEGISTAR_ROSTER_KINDS.join(", ")}`);
  }
  const skip = b.skip ?? 0;
  if (typeof skip !== "number") throw new RosterInputError("skip must be a number");
  const expected = legistarRosterUrl(b.client, b.kind, skip);
  if (b.url !== expected) {
    throw new RosterInputError(
      `url must be exactly ${expected} (fixed $select, no contact fields)`,
    );
  }
  if (typeof b.body !== "string") throw new RosterInputError("body (the raw answer) is required");
  return {
    client: b.client,
    kind: b.kind,
    skip,
    url: expected,
    contentType: typeof b.content_type === "string" ? b.content_type.slice(0, 200) : "",
    body: b.body,
  };
}

/**
 * The Legistar clients the meetings index reads, with the governments each one serves. `openAt`: only
 * those that may be asked then (client-refusals.ts).
 */
export async function legistarRosterClients(
  db: D1Database,
  opts: { openAt?: Date } = {},
): Promise<{ client: string; governmentIds: string[] }[]> {
  const { results } = await db
    .prepare(
      `SELECT tenant, group_concat(DISTINCT government_id) govs FROM meeting_sources ms
       WHERE platform = 'legistar' ${opts.openAt ? `AND ${clientOpenSql("ms", opts.openAt)}` : ""}
       GROUP BY tenant ORDER BY tenant`,
    )
    .all<{ tenant: string; govs: string }>();
  return results.map((r) => ({ client: r.tenant, governmentIds: r.govs.split(",").sort() }));
}

async function clientGovernments(db: D1Database, client: string): Promise<string[]> {
  const { results } = await db
    .prepare(
      `SELECT DISTINCT government_id FROM meeting_sources
       WHERE platform = 'legistar' AND tenant = ? ORDER BY government_id`,
    )
    .bind(client)
    .all<{ government_id: string }>();
  return results.map((r) => r.government_id);
}

/**
 * Stores one roster answer page raw in R2 and registers it in source_snapshots. Refuses a client
 * the meetings index does not read, any URL but legistarRosterUrl's, and an answer with a field
 * outside the $select. An answer equal to the latest stored one of the same URL is not stored
 * twice (per URL, so two clients' identical answers never share a snapshot).
 */
export async function storeRosterAnswer(
  db: D1Database,
  bucket: R2Bucket,
  input: RosterAnswerInput,
  now: Date = new Date(),
): Promise<RosterAnswerStored> {
  if ((await clientGovernments(db, input.client)).length === 0) {
    throw new RosterInputError(`${input.client} is not a Legistar client in the index`, 404);
  }
  const data = new TextEncoder().encode(input.body);
  if (data.byteLength > MAX_ROSTER_ANSWER_BYTES) {
    throw new RosterInputError(`answer over ${MAX_ROSTER_ANSWER_BYTES} bytes`, 413);
  }
  const rows = parseRosterAnswer(input.kind, input.body);
  if (rows.length > LEGISTAR_ROSTER_PAGE) {
    throw new RosterInputError(`answer has ${rows.length} rows, over a page`);
  }
  const source = LEGISTAR_ROSTER_SOURCES[input.kind];
  const buf = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer;
  const sha256 = await sha256Hex(buf);
  const lastPage = rows.length < LEGISTAR_ROSTER_PAGE;
  const latest = await db
    .prepare(
      `SELECT id, r2_key, sha256 FROM source_snapshots
       WHERE source = ? AND source_url = ? ORDER BY id DESC LIMIT 1`,
    )
    .bind(source, input.url)
    .first<{ id: number; r2_key: string; sha256: string }>();
  if (latest && latest.sha256 === sha256) {
    return {
      snapshotId: latest.id,
      source,
      sourceUrl: input.url,
      r2Key: latest.r2_key,
      sha256,
      bytes: data.byteLength,
      rows: rows.length,
      duplicate: true,
      lastPage,
    };
  }
  const at = now.toISOString();
  const day = `sources/${source}/${at.slice(0, 10)}`;
  const name = `${input.client}-${input.kind}-${input.skip}-${at.slice(11, 19).replace(/:/g, "")}.json`;
  let r2Key = `${day}/${name}`;
  // A stored file is never overwritten (sources rule): a second answer the same second goes
  // beside it under its hash.
  const taken = await db
    .prepare(`SELECT 1 FROM source_snapshots WHERE r2_key = ?`)
    .bind(r2Key)
    .first();
  if (taken || (await bucket.head(r2Key))) r2Key = `${day}/${sha256.slice(0, 12)}-${name}`;
  await bucket.put(r2Key, buf, {
    httpMetadata: { contentType: input.contentType || "application/json" },
    customMetadata: { sourceUrl: input.url, sha256, fetchedAt: at },
  });
  const row = await db
    .prepare(
      `INSERT INTO source_snapshots (source, source_url, r2_key, sha256, bytes, fetched_at,
                                     row_count)
       VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id`,
    )
    .bind(source, input.url, r2Key, sha256, data.byteLength, at, rows.length)
    .first<{ id: number }>();
  return {
    snapshotId: row!.id,
    source,
    sourceUrl: input.url,
    r2Key,
    sha256,
    bytes: data.byteLength,
    rows: rows.length,
    duplicate: false,
    lastPage,
  };
}

// ── Shape ──────────────────────────────────────────────────────────────────────────────────

/** "2026-01-05T00:00:00" → "2026-01-05"; anything else → null (never guessed). */
export function statedDate(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const m = /^(\d{4}-\d{2}-\d{2})(?:$|T)/.exec(v.trim());
  return m ? m[1]! : null;
}

function clean(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const s = v.replace(/\s+/g, " ").trim();
  return s === "" ? null : s;
}

/** README "Bodies" rule 1: the client's primary legislative body is the governing body. */
export function isGoverningBodyType(typeName: string | null): boolean {
  return clean(typeName)?.toLowerCase() === "primary legislative body";
}

/**
 * body_kind per body id (README "Bodies" rule 1): a Primary Legislative Body is governing, and so
 * is a body in `reviewed` (governing-bodies.ts: the council a client typed otherwise); a body
 * typed as a committee every one of whose members (in these records) also holds a seat on a
 * governing body is a committee of it; any other body is appointed. A body the bodies answer does
 * not list has no stated type: null.
 */
export function classifyBodies(
  bodies: LegistarBody[],
  records: LegistarOfficeRecord[],
  reviewed: ReadonlySet<number> = new Set(),
): Map<number, OfficialBodyKind | null> {
  const typeOf = new Map(bodies.map((b) => [b.BodyId, b.BodyTypeName]));
  const governing = new Set(
    bodies
      .filter((b) => isGoverningBodyType(b.BodyTypeName) || reviewed.has(b.BodyId))
      .map((b) => b.BodyId),
  );
  const governingPeople = new Set<number>();
  const members = new Map<number, Set<number | null>>();
  for (const r of records) {
    if (r.OfficeRecordBodyId === null) continue;
    if (governing.has(r.OfficeRecordBodyId) && r.OfficeRecordPersonId !== null) {
      governingPeople.add(r.OfficeRecordPersonId);
    }
    const set = members.get(r.OfficeRecordBodyId) ?? new Set();
    set.add(r.OfficeRecordPersonId);
    members.set(r.OfficeRecordBodyId, set);
  }
  const out = new Map<number, OfficialBodyKind | null>();
  const ids = new Set([...typeOf.keys(), ...members.keys()]);
  for (const id of ids) {
    if (!typeOf.has(id)) out.set(id, null);
    else if (governing.has(id)) out.set(id, "governing");
    else {
      const m = members.get(id);
      const allGoverning =
        m !== undefined && m.size > 0 && [...m].every((p) => p !== null && governingPeople.has(p));
      // Only a body the client types as a committee can be the governing body's committee; a
      // board or commission made of council members stays appointed (its label is the source's).
      const typedCommittee = /committee/i.test(typeOf.get(id) ?? "");
      out.set(id, typedCommittee && allGoverning ? "committee" : "appointed");
    }
  }
  return out;
}

/** A seat the record states is held today: started on or before today, not ended before it. */
export function isCurrentRecord(r: LegistarOfficeRecord, today: string): boolean {
  const start = statedDate(r.OfficeRecordStartDate);
  const end = statedDate(r.OfficeRecordEndDate);
  return start !== null && start <= today && (end === null || end >= today);
}

export interface ShapeTermsOptions {
  client: string;
  /** Defaults to true: counts and examples, writes nothing. */
  dryRun?: boolean;
  now?: Date;
  /** Defaults to REVIEWED_GOVERNING_BODIES (tests pass their own). */
  reviewedBodies?: readonly ReviewedGoverningBody[];
}

export interface ShapeTermsResult {
  client: string;
  dryRun: boolean;
  status: RosterShapeStatus;
  /** Why status is not "shaped". */
  detail: string | null;
  governmentIds: string[];
  /** The stored pages read (snapshot ids). */
  snapshots: { bodies: number[]; officerecords: number[] };
  bodies: number;
  records: number;
  /** BodyIds counted governing from the reviewed list (governing-bodies.ts). */
  reviewedGoverning: number[];
  /** Reviewed entries for this client that its stored answer no longer supports: not applied. */
  reviewedMismatches: { bodyId: number; reason: ReviewedBodyMismatch }[];
  byBodyKind: Record<OfficialBodyKind | "unstated", number>;
  /** Records linked to an existing official through official_vendor_ids. */
  linked: number;
  /** Officials created from a current governing seat (or that would be). */
  officialsCreated: number;
  vendorIdsAdded: number;
  termsInserted: number;
  termsUpdated: number;
  termsUnchanged: number;
  /** Rows of this client no longer backed by a linked record in its answer: kept, reported. */
  termsStale: number;
  staleExamples: string[];
  unlinked: Record<RosterUnlinkedReason, number>;
  examples: { officeRecordId: number; name: string | null; reason: RosterUnlinkedReason }[];
}

function emptyShape(client: string, dryRun: boolean): ShapeTermsResult {
  return {
    client,
    dryRun,
    status: "shaped",
    detail: null,
    governmentIds: [],
    snapshots: { bodies: [], officerecords: [] },
    bodies: 0,
    records: 0,
    reviewedGoverning: [],
    reviewedMismatches: [],
    byBodyKind: { governing: 0, committee: 0, appointed: 0, unstated: 0 },
    linked: 0,
    officialsCreated: 0,
    vendorIdsAdded: 0,
    termsInserted: 0,
    termsUpdated: 0,
    termsUnchanged: 0,
    termsStale: 0,
    staleExamples: [],
    unlinked: {
      shared_client: 0,
      ambiguous_person: 0,
      not_governing: 0,
      not_current: 0,
      name_form: 0,
      name_taken: 0,
    },
    examples: [],
  };
}

type Pages<K extends LegistarRosterKind> =
  | { ok: true; rows: { row: RosterRow<K>; snapshotId: number }[]; snapshotIds: number[] }
  | { ok: false; status: "not_stored" | "incomplete"; detail: string };

/**
 * The client's latest stored page of each URL, page after page, until a page shorter than
 * LEGISTAR_ROSTER_PAGE. A missing first page is not_stored; a missing later page (after a full
 * one) is incomplete. Rows are de-duplicated by id (the first page that holds an id wins).
 */
async function storedPages<K extends LegistarRosterKind>(
  db: D1Database,
  bucket: R2Bucket,
  client: string,
  kind: K,
): Promise<Pages<K>> {
  const rows: { row: RosterRow<K>; snapshotId: number }[] = [];
  const seen = new Set<number>();
  const snapshotIds: number[] = [];
  const idField = LEGISTAR_ROSTER_FIELDS[kind][0];
  let lastId = -Infinity;
  for (let page = 0; page < MAX_ROSTER_PAGES; page++) {
    const url = legistarRosterUrl(client, kind, page * LEGISTAR_ROSTER_PAGE);
    const snap = await db
      .prepare(
        `SELECT id, r2_key FROM source_snapshots
         WHERE source = ? AND source_url = ? ORDER BY id DESC LIMIT 1`,
      )
      .bind(LEGISTAR_ROSTER_SOURCES[kind], url)
      .first<{ id: number; r2_key: string }>();
    if (!snap) {
      return page === 0
        ? { ok: false, status: "not_stored", detail: `no stored ${kind} answer` }
        : { ok: false, status: "incomplete", detail: `${kind} page ${page + 1} not stored` };
    }
    const obj = await bucket.get(snap.r2_key);
    if (!obj) {
      return { ok: false, status: "incomplete", detail: `snapshot ${snap.id} missing in R2` };
    }
    let pageRows: RosterRow<K>[];
    try {
      pageRows = parseRosterAnswer(kind, await obj.text());
    } catch (err) {
      return {
        ok: false,
        status: "incomplete",
        detail: `snapshot ${snap.id}: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
    // Pages are ordered by id: a page whose first id is not past the previous page's last id was
    // stored by another fetch while records shifted (a deletion), so the set is not one answer.
    const ids = pageRows.map((r) => (r as unknown as Record<string, number>)[idField]!);
    if (page > 0 && pageRows.length > 0 && ids[0]! <= lastId) {
      return {
        ok: false,
        status: "incomplete",
        detail: `${kind} page ${page + 1} overlaps page ${page}: re-fetch the client`,
      };
    }
    if (ids.length > 0) lastId = ids[ids.length - 1]!;
    snapshotIds.push(snap.id);
    for (const row of pageRows) {
      const id = (row as unknown as Record<string, number>)[idField]!;
      if (seen.has(id)) continue;
      seen.add(id);
      rows.push({ row, snapshotId: snap.id });
    }
    if (pageRows.length < LEGISTAR_ROSTER_PAGE) return { ok: true, rows, snapshotIds };
  }
  return { ok: false, status: "incomplete", detail: `${kind} over ${MAX_ROSTER_PAGES} pages` };
}

interface TermRow {
  officialId: number;
  governmentId: string;
  body: string | null;
  bodyKind: OfficialBodyKind | null;
  officeTitle: string | null;
  startDate: string | null;
  endDate: string | null;
  sourceUrl: string;
  snapshotId: number;
}

/**
 * Shapes official_terms for one Legistar client from its latest stored /bodies and
 * /officerecords pages (no request to Legistar). Each office record becomes one term row, keyed by
 * its record URL (source_url), for the official its OfficeRecordPersonId is tied to in
 * official_vendor_ids (README "Matching" rule 1). A person not yet an official becomes one only for
 * a seat on the governing body that the record states is held today, in a client serving one
 * government, with a full name no other official of that government has; everything else is
 * counted in `unlinked`, never guessed. Re-running changes nothing (rows are updated in place).
 * official_vote_names and officials.status are not touched.
 */
export async function shapeLegistarTerms(
  db: D1Database,
  bucket: R2Bucket,
  opts: ShapeTermsOptions,
): Promise<ShapeTermsResult> {
  const dryRun = opts.dryRun ?? true;
  const now = opts.now ?? new Date();
  const at = now.toISOString();
  const today = at.slice(0, 10);
  const client = opts.client;
  if (!CLIENT_RE.test(client)) throw new RosterInputError(`bad Legistar client ${client}`);
  const out = emptyShape(client, dryRun);
  const govs = await clientGovernments(db, client);
  if (govs.length === 0) {
    throw new RosterInputError(`${client} is not a Legistar client in the index`, 404);
  }
  out.governmentIds = govs;

  const bodyPages = await storedPages(db, bucket, client, "bodies");
  if (!bodyPages.ok) return { ...out, status: bodyPages.status, detail: bodyPages.detail };
  const recordPages = await storedPages(db, bucket, client, "officerecords");
  if (!recordPages.ok) return { ...out, status: recordPages.status, detail: recordPages.detail };
  out.snapshots = { bodies: bodyPages.snapshotIds, officerecords: recordPages.snapshotIds };
  const bodies = bodyPages.rows.map((r) => r.row);
  const records = recordPages.rows;
  out.bodies = bodies.length;
  out.records = records.length;
  const bodyName = new Map(bodies.map((b) => [b.BodyId, clean(b.BodyName)]));
  const reviewed = reviewedGoverningBodyIds(
    client,
    govs,
    bodies,
    opts.reviewedBodies ?? REVIEWED_GOVERNING_BODIES,
  );
  out.reviewedGoverning = [...reviewed.governing].sort((a, b) => a - b);
  out.reviewedMismatches = reviewed.mismatches;
  const kinds = classifyBodies(
    bodies,
    records.map((r) => r.row),
    reviewed.governing,
  );
  const kindOf = (r: LegistarOfficeRecord) =>
    r.OfficeRecordBodyId === null ? null : (kinds.get(r.OfficeRecordBodyId) ?? null);
  for (const { row } of records) out.byBodyKind[kindOf(row) ?? "unstated"]++;

  // Person id → the officials it is tied to in this client.
  const { results: vids } = await db
    .prepare(
      `SELECT official_id, government_id, vendor_person_id FROM official_vendor_ids
       WHERE platform = 'legistar' AND tenant = ?`,
    )
    .bind(client)
    .all<{ official_id: number; government_id: string; vendor_person_id: string }>();
  const byPerson = new Map<string, { officialId: number; governmentId: string }[]>();
  for (const v of vids) {
    const list = byPerson.get(v.vendor_person_id) ?? [];
    list.push({ officialId: v.official_id, governmentId: v.government_id });
    byPerson.set(v.vendor_person_id, list);
  }
  const { results: existing } = await db
    .prepare(
      `SELECT id, government_id, name_key FROM officials
       WHERE government_id IN (SELECT value FROM json_each(?1))`,
    )
    .bind(JSON.stringify(govs))
    .all<{ id: number; government_id: string; name_key: string }>();
  const takenKeys = new Set(existing.map((o) => `${o.government_id}\u0000${o.name_key}`));

  const note = (r: LegistarOfficeRecord, reason: RosterUnlinkedReason) => {
    out.unlinked[reason]++;
    if (out.examples.length < 20) {
      out.examples.push({
        officeRecordId: r.OfficeRecordId,
        name: clean(r.OfficeRecordFullName),
        reason,
      });
    }
  };

  // Pass 1: who each record belongs to. New officials are planned per person id; two person ids
  // with one name both stay out (two people, or one with two ids: a person decides).
  const linkedTo = new Map<number, { officialId: number; governmentId: string } | "new">();
  const planned = new Map<
    string,
    { personId: string; display: string; key: string; snapshotId: number }
  >();
  const keyOwners = new Map<string, Set<string>>();
  const pendingNew: { row: LegistarOfficeRecord; personId: string }[] = [];
  const heldBack: { row: LegistarOfficeRecord; reason: RosterUnlinkedReason }[] = [];
  for (const { row, snapshotId } of records) {
    const pid = row.OfficeRecordPersonId === null ? null : String(row.OfficeRecordPersonId);
    const ties = pid === null ? [] : (byPerson.get(pid) ?? []);
    // A client serving two governments: a body cannot be placed in one of them from this data,
    // so no record links (README "Matching" rule 1: each government its own person row).
    if (govs.length !== 1) {
      note(row, "shared_client");
      continue;
    }
    // official_vendor_ids is unique per (government, client, person id): one tie per government.
    if (ties.length === 1) {
      linkedTo.set(row.OfficeRecordId, ties[0]!);
      out.linked++;
      continue;
    }
    if (ties.length > 0) {
      note(row, "ambiguous_person");
      continue;
    }
    // Held back, not noted yet: a person created from another record links this one too.
    if (kindOf(row) !== "governing") {
      heldBack.push({ row, reason: "not_governing" });
      continue;
    }
    if (!isCurrentRecord(row, today)) {
      heldBack.push({ row, reason: "not_current" });
      continue;
    }
    const name = clean(row.OfficeRecordFullName);
    const n = name === null ? null : normalizeOfficialName(name);
    if (pid === null || name === null || n === null || n.form !== "full" || isNotAPerson(name)) {
      heldBack.push({ row, reason: "name_form" });
      continue;
    }
    if (takenKeys.has(`${govs[0]!}\u0000${n.key}`)) {
      heldBack.push({ row, reason: "name_taken" });
      continue;
    }
    const owners = keyOwners.get(n.key) ?? new Set();
    owners.add(pid);
    keyOwners.set(n.key, owners);
    if (!planned.has(pid))
      planned.set(pid, { personId: pid, display: name, key: n.key, snapshotId });
    pendingNew.push({ row, personId: pid });
  }
  // One person id under two names, or one name under two person ids: nobody is created for
  // either (two people, or one person with two ids or spellings: a person decides).
  const keysOfPerson = new Map<string, Set<string>>();
  for (const [key, owners] of keyOwners) {
    for (const pid of owners) keysOfPerson.set(pid, (keysOfPerson.get(pid) ?? new Set()).add(key));
  }
  const conflicted = new Set<string>();
  for (const [pid, keys] of keysOfPerson) {
    if (keys.size > 1 || [...keys].some((k) => keyOwners.get(k)!.size > 1)) conflicted.add(pid);
  }
  for (const pid of conflicted) planned.delete(pid);
  for (const { row, personId } of pendingNew) {
    if (conflicted.has(personId)) note(row, "name_taken");
    else linkedTo.set(row.OfficeRecordId, "new");
  }
  // Every other record of a person created here is theirs (the vendor id says so: README
  // "Matching" rule 1), whatever body or date it states.
  for (const { row, reason } of heldBack) {
    const pid = row.OfficeRecordPersonId === null ? null : String(row.OfficeRecordPersonId);
    if (pid !== null && planned.has(pid)) linkedTo.set(row.OfficeRecordId, "new");
    else note(row, reason);
  }
  out.officialsCreated = planned.size;
  out.vendorIdsAdded = planned.size;

  // Create the planned officials and their vendor ids, then resolve "new".
  const newIds = new Map<string, number>();
  if (!dryRun && planned.size > 0) {
    const gov = govs[0]!;
    // One batch (one transaction) per person: an official is never left without its vendor id,
    // which would turn its name into name_taken on every later run.
    for (const p of planned.values()) {
      await db.batch([
        db
          .prepare(
            `INSERT INTO officials (government_id, display_name, name_key, status, created_at,
                                    updated_at)
             VALUES (?1, ?2, ?3, 'observed', ?4, ?4)
             ON CONFLICT (government_id, name_key) DO NOTHING`,
          )
          .bind(gov, p.display, p.key, at),
        db
          .prepare(
            `INSERT INTO official_vendor_ids (official_id, government_id, platform, tenant,
                                              vendor_person_id, snapshot_id)
             SELECT id, ?1, 'legistar', ?2, ?3, ?4 FROM officials
             WHERE government_id = ?1 AND name_key = ?5
             ON CONFLICT (government_id, platform, tenant, vendor_person_id) DO NOTHING`,
          )
          .bind(gov, client, p.personId, p.snapshotId, p.key),
      ]);
    }
    const { results: real } = await db
      .prepare(`SELECT id, name_key FROM officials WHERE government_id = ?`)
      .bind(gov)
      .all<{ id: number; name_key: string }>();
    const idByKey = new Map(real.map((r) => [r.name_key, r.id]));
    for (const p of planned.values()) newIds.set(p.personId, idByKey.get(p.key)!);
  }

  // Pass 2: one term row per linked record.
  const terms: TermRow[] = [];
  for (const { row, snapshotId } of records) {
    const link = linkedTo.get(row.OfficeRecordId);
    if (link === undefined) continue;
    let officialId: number;
    let governmentId: string;
    if (link === "new") {
      governmentId = govs[0]!;
      officialId = dryRun ? -1 : newIds.get(String(row.OfficeRecordPersonId))!;
    } else {
      officialId = link.officialId;
      governmentId = link.governmentId;
    }
    terms.push({
      officialId,
      governmentId,
      body:
        clean(row.OfficeRecordBodyName) ??
        (row.OfficeRecordBodyId === null ? null : (bodyName.get(row.OfficeRecordBodyId) ?? null)),
      bodyKind: kindOf(row),
      officeTitle: clean(row.OfficeRecordTitle) ?? clean(row.OfficeRecordMemberType),
      startDate: statedDate(row.OfficeRecordStartDate),
      endDate: statedDate(row.OfficeRecordEndDate),
      sourceUrl: legistarOfficeRecordUrl(client, row.OfficeRecordId),
      snapshotId,
    });
  }

  const { results: have } = await db
    .prepare(
      `SELECT id, official_id, government_id, body, body_kind, office_title, start_date, end_date,
              source_url, snapshot_id
       FROM official_terms
       WHERE government_id IN (SELECT value FROM json_each(?1)) AND source = ?2
         AND source_url >= ?3 AND source_url < ?4`,
    )
    // A prefix range, not LIKE: D1 refuses LIKE patterns over 50 bytes, which the API base plus
    // any client name of 17+ characters exceeds. '0' is the character after '/', so the range
    // holds exactly the URLs that start with `${base}/${client}/` (case-exact, like the URLs
    // legistarOfficeRecordUrl writes).
    .bind(
      JSON.stringify([...new Set([...govs, ...vids.map((v) => v.government_id)])]),
      OFFICERECORDS_TERM_SOURCE,
      `${LEGISTAR_ROSTER_API}/${client}/`,
      `${LEGISTAR_ROSTER_API}/${client}0`,
    )
    .all<{
      id: number;
      official_id: number;
      government_id: string;
      body: string | null;
      body_kind: string | null;
      office_title: string | null;
      start_date: string | null;
      end_date: string | null;
      source_url: string;
      snapshot_id: number | null;
    }>();
  const haveByUrl = new Map(have.map((h) => [h.source_url, h]));
  const writes: D1PreparedStatement[] = [];
  for (const t of terms) {
    const h = haveByUrl.get(t.sourceUrl);
    if (!h) {
      out.termsInserted++;
      writes.push(
        db
          .prepare(
            `INSERT INTO official_terms (official_id, government_id, body, body_kind,
                                         office_title, start_date, end_date, source, source_url,
                                         snapshot_id, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .bind(
            t.officialId,
            t.governmentId,
            t.body,
            t.bodyKind,
            t.officeTitle,
            t.startDate,
            t.endDate,
            OFFICERECORDS_TERM_SOURCE,
            t.sourceUrl,
            t.snapshotId,
            at,
          ),
      );
      continue;
    }
    const same =
      h.official_id === t.officialId &&
      h.government_id === t.governmentId &&
      h.body === t.body &&
      h.body_kind === t.bodyKind &&
      h.office_title === t.officeTitle &&
      h.start_date === t.startDate &&
      h.end_date === t.endDate &&
      h.snapshot_id === t.snapshotId;
    if (same) {
      out.termsUnchanged++;
      continue;
    }
    out.termsUpdated++;
    writes.push(
      db
        .prepare(
          `UPDATE official_terms SET official_id = ?, government_id = ?, body = ?, body_kind = ?,
                  office_title = ?, start_date = ?, end_date = ?, snapshot_id = ?, updated_at = ?
           WHERE id = ?`,
        )
        .bind(
          t.officialId,
          t.governmentId,
          t.body,
          t.bodyKind,
          t.officeTitle,
          t.startDate,
          t.endDate,
          t.snapshotId,
          at,
          h.id,
        ),
    );
  }
  // Rows this client's answer no longer supports (record gone, or no longer linked): reported,
  // never deleted here (deleting data is a person's call).
  const current = new Set(terms.map((t) => t.sourceUrl));
  for (const h of have) {
    if (
      h.source_url.startsWith(`${LEGISTAR_ROSTER_API}/${client}/`) &&
      !current.has(h.source_url)
    ) {
      out.termsStale++;
      if (out.staleExamples.length < 20) out.staleExamples.push(h.source_url);
    }
  }
  if (!dryRun) await runBatches(db, writes);
  return out;
}

async function runBatches(db: D1Database, statements: D1PreparedStatement[]): Promise<void> {
  for (let i = 0; i < statements.length; i += 50) await db.batch(statements.slice(i, i + 50));
}
