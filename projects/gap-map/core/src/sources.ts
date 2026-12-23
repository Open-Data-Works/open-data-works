/**
 * Source snapshots: download an upstream source file, store it byte-for-byte in R2, and
 * register it in `source_snapshots` (.claude/rules/sources.md). Every later fact traces
 * back to one of these rows. A download whose sha256 matches the newest snapshot of the
 * same source is not stored twice.
 * @module
 */
import { recordFlowRun } from "./flow-runs.js";
import { PoliteGetter, siteSlots, whyRefused } from "./polite-get.js";

/**
 * Every Wikidata item with a FIPS code and an official website, in a stable order so an
 * unchanged answer hashes the same and is not stored twice. Answers in ~1 s (Oct 2026).
 */
export const WIKIDATA_QUERY = `SELECT ?item ?website ?p774 ?p882 WHERE {
  { ?item wdt:P774 ?p774 . } UNION { ?item wdt:P882 ?p882 . }
  ?item wdt:P856 ?website .
} ORDER BY ?item ?website`;

/** The upstream sources we snapshot, with where each one is published. */
export const SOURCES = {
  census_gus: {
    url: "https://www2.census.gov/programs-surveys/gus/datasets/2022/govt_units_2022.ZIP",
    filename: "govt_units_2022.ZIP",
    description: "Census of Governments 2022, Government Units Listing (XLSX in a ZIP)",
  },
  census_finance_2022: {
    url: "https://www2.census.gov/programs-surveys/gov-finances/tables/2022/2022_Individual_Unit_File.zip",
    filename: "2022_Individual_Unit_File.zip",
    description:
      "Census of Governments 2022, State and Local Government Finances individual unit file (fixed-width text in a ZIP; loaded by scripts/load-census-finance.mjs)",
  },
  census_finance_2024: {
    url: "https://www2.census.gov/programs-surveys/gov-finances/tables/2024/2024_Individual_Unit_Files.zip",
    filename: "2024_Individual_Unit_Files.zip",
    description:
      "Annual Survey of State and Local Government Finances 2024, individual unit file (fixed-width text in a ZIP; loaded by scripts/load-census-finance.mjs)",
  },
  census_employment_2022: {
    url: "https://www2.census.gov/programs-surveys/apes/datasets/2022/2022%20COG-E%20Individual%20Unit%20Files.zip",
    filename: "2022 COG-E Individual Unit Files.zip",
    description:
      "Census of Governments 2022, Employment and Payroll individual unit files (fixed-width text in a ZIP; loaded by scripts/load-census-employment.mjs)",
  },
  opioid_mn_ag_payments: {
    url: "https://www.ag.state.mn.us/Opioids/Opioids_Payments_202603.XLSX",
    filename: "Opioids_Payments_202603.XLSX",
    description:
      "Minnesota Attorney General, opioid settlement payment amounts by subdivision, March 2026 (XLSX; loaded by scripts/load-opioid-payments.mjs)",
  },
  opioid_ny_ag_initial_payments: {
    url: "https://ag.ny.gov/initial-payments",
    filename: "initial-payments.html",
    description:
      "New York Attorney General, initial opioid settlement payments to counties and the largest cities (HTML; loaded by scripts/load-opioid-payments.mjs)",
  },
  opioid_oh_distributor_payment1: {
    url: "https://nationalopioidsettlement.com/wp-content/uploads/2022/07/Payment-1-Breakdown-for-Distributor-Agreement-10-decimal-aggregated-2022.06.23-FINAL-FOR-PAYMENT.pdf",
    filename: "Payment-1-Breakdown-for-Distributor-Agreement-2022.06.23-FINAL-FOR-PAYMENT.pdf",
    description:
      "National opioid settlements administrator, Ohio Distributor payment 1 breakdown by subdivision, final for payment 2022-06-23 (PDF; loaded by scripts/load-opioid-payments.mjs)",
  },
  opioid_dashboard_distributor_janssen: {
    url: "https://nationalopioidsettlement.com/wp-content/uploads/2026/09/Opioid-Payment-Dashboard-9.1.26.pdf",
    filename: "Opioid-Payment-Dashboard-9.1.26.pdf",
    description:
      "National opioid settlements administrator (BrownGreer), Distributor and Janssen payment dashboard as of 2026-09-01, state level (PDF; loaded by scripts/load-opioid-payments.mjs)",
  },
  opioid_dashboard_teva_allergan: {
    url: "https://nationalopioidsettlement.com/wp-content/uploads/2026/09/Allergan-Teva-Opioid-Payment-Dashboard-9.1.26.pdf",
    filename: "Allergan-Teva-Opioid-Payment-Dashboard-9.1.26.pdf",
    description:
      "National opioid settlements administrator (BrownGreer), Allergan and Teva payment dashboard as of 2026-09-01, state level (PDF; loaded by scripts/load-opioid-payments.mjs)",
  },
  cisa_dotgov: {
    url: "https://raw.githubusercontent.com/cisagov/dotgov-data/main/current-full.csv",
    filename: "current-full.csv",
    description: "CISA .gov domain registry, full list (CSV, updated daily)",
  },
  wikidata: {
    url: `https://query.wikidata.org/sparql?query=${encodeURIComponent(WIKIDATA_QUERY)}`,
    filename: "places-with-websites.csv",
    description:
      "Wikidata items with a FIPS place (P774) or county (P882) code and an official website (P856), CC0",
  },
} as const;

/** Accept header per source (SPARQL answers in the format asked for). */
const ACCEPT: Partial<Record<SourceId, string>> = { wikidata: "text/csv" };

export type SourceId = keyof typeof SOURCES;

export const SOURCE_SNAPSHOT_FLOW = "source_snapshot";

export function isSourceId(value: string): value is SourceId {
  return Object.prototype.hasOwnProperty.call(SOURCES, value);
}

export async function sha256Hex(data: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", data);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** R2 key for a stored source file: sources/<source>/<YYYY-MM-DD>/<filename>. */
export function snapshotKey(source: string, fetchedAt: string, filename: string): string {
  return `sources/${source}/${fetchedAt.slice(0, 10)}/${filename}`;
}

export interface SourceSnapshot {
  snapshotId: number;
  source: SourceId;
  sourceUrl: string;
  r2Key: string;
  sha256: string;
  bytes: number;
  fetchedAt: string;
  /** True when the download matched the newest stored snapshot and nothing new was written. */
  duplicate: boolean;
}

export interface StoreSnapshotOptions {
  fetchImpl?: typeof fetch;
  now?: () => Date;
  /** The wait between robots.txt and the file (tests). */
  sleep?: (ms: number) => Promise<void>;
}

const USER_AGENT = "CivicDirectory/1.0 (+https://github.com/Open-Data-Works/open-data-works)";

/**
 * Downloads one source, stores it raw in R2 and registers it. Throws on a non-2xx download, or when
 * the publisher's robots.txt closes the file, so a failed fetch never produces an empty snapshot.
 */
export async function storeSourceSnapshot(
  db: D1Database,
  bucket: R2Bucket,
  source: SourceId,
  opts: StoreSnapshotOptions = {},
): Promise<SourceSnapshot> {
  const { url, filename } = SOURCES[source];
  const snap = await storeDownload(
    db,
    bucket,
    { source, url, filename, accept: ACCEPT[source] ?? "*/*", sameUrlOnly: false },
    opts,
  );
  return { ...snap, source };
}

/** A snapshot of a source whose files are not in SOURCES (one source, many files). */
export interface UrlSnapshot extends Omit<SourceSnapshot, "source"> {
  source: string;
}

/**
 * Like storeSourceSnapshot, for a source published as many files (e.g. census_bps: one file per
 * region and period). The caller owns the url (built from its own registry, never from input);
 * a download identical to the newest snapshot of the same source and url is not stored again.
 */
export async function storeUrlSnapshot(
  db: D1Database,
  bucket: R2Bucket,
  target: { source: string; url: string; filename: string },
  opts: StoreSnapshotOptions = {},
): Promise<UrlSnapshot> {
  return storeDownload(db, bucket, { ...target, accept: "*/*", sameUrlOnly: true }, opts);
}

async function storeDownload(
  db: D1Database,
  bucket: R2Bucket,
  target: { source: string; url: string; filename: string; accept: string; sameUrlOnly: boolean },
  opts: StoreSnapshotOptions,
): Promise<UrlSnapshot> {
  const { source, url, filename } = target;
  const getter = new PoliteGetter(opts.fetchImpl ?? fetch, {
    userAgent: USER_AGENT,
    slots: siteSlots,
    ...(opts.sleep === undefined ? {} : { sleep: opts.sleep }),
  });
  const fetchedAt = (opts.now ?? (() => new Date()))().toISOString();

  const failed = async (failureReason: string, said: string) => {
    await recordFlowRun(db, {
      flow: SOURCE_SNAPSHOT_FLOW,
      subjectId: source,
      status: "fetch_failed",
      failureReason,
      detail: { url },
    });
    return new Error(`download of ${source} (${url}) failed: ${said}`);
  };
  const got = await getter.get(url, { accept: target.accept, timeoutMs: 60_000 });
  if ("refused" in got)
    throw await failed(
      `robots_${got.refused.replace(/^robots_/, "")}`,
      await whyRefused(getter, got),
    );
  const { res } = got;
  if (got.byRobotsTxt)
    throw await failed(`robots_http_${res.status}`, `its robots.txt answered HTTP ${res.status}`);
  if (!res.ok) throw await failed(`http_${res.status}`, `HTTP ${res.status}`);
  const data = await res.arrayBuffer();
  const sha256 = await sha256Hex(data);

  const latest = await db
    .prepare(
      `SELECT id, source_url, r2_key, sha256, bytes, fetched_at FROM source_snapshots
       WHERE source = ?1 AND (?2 IS NULL OR source_url = ?2) ORDER BY id DESC LIMIT 1`,
    )
    .bind(source, target.sameUrlOnly ? url : null)
    .first<{
      id: number;
      source_url: string;
      r2_key: string;
      sha256: string;
      bytes: number;
      fetched_at: string;
    }>();
  if (latest && latest.sha256 === sha256) {
    await recordFlowRun(db, {
      flow: SOURCE_SNAPSHOT_FLOW,
      subjectId: source,
      status: "unchanged",
      detail: { snapshotId: latest.id, sha256 },
    });
    return {
      snapshotId: latest.id,
      source,
      sourceUrl: latest.source_url,
      r2Key: latest.r2_key,
      sha256,
      bytes: latest.bytes,
      fetchedAt: latest.fetched_at,
      duplicate: true,
    };
  }

  const r2Key = snapshotKey(source, fetchedAt, filename);
  // A stored file is never modified (.claude/rules/sources.md): a changed file fetched twice in
  // one day would land on the same key, so refuse instead of overwriting the earlier bytes.
  if (await bucket.head(r2Key)) {
    throw new Error(
      `${r2Key} already holds another version of ${source} fetched today; try again tomorrow`,
    );
  }
  await bucket.put(r2Key, data, {
    httpMetadata: { contentType: res.headers.get("content-type") ?? "application/octet-stream" },
    customMetadata: { sourceUrl: url, sha256, fetchedAt },
  });
  const row = await db
    .prepare(
      `INSERT INTO source_snapshots (source, source_url, r2_key, sha256, bytes, fetched_at)
       VALUES (?, ?, ?, ?, ?, ?) RETURNING id`,
    )
    .bind(source, url, r2Key, sha256, data.byteLength, fetchedAt)
    .first<{ id: number }>();
  const snapshotId = row!.id;
  await recordFlowRun(db, {
    flow: SOURCE_SNAPSHOT_FLOW,
    subjectId: source,
    status: "stored",
    detail: { snapshotId, r2Key, sha256, bytes: data.byteLength },
  });
  return {
    snapshotId,
    source,
    sourceUrl: url,
    r2Key,
    sha256,
    bytes: data.byteLength,
    fetchedAt,
    duplicate: false,
  };
}

/** Records how many rows were shaped from a snapshot once its load finishes. */
export async function markSnapshotLoaded(
  db: D1Database,
  snapshotId: number,
  rowCount: number,
): Promise<boolean> {
  const res = await db
    .prepare(`UPDATE source_snapshots SET row_count = ? WHERE id = ?`)
    .bind(rowCount, snapshotId)
    .run();
  return (res.meta.changes ?? 0) > 0;
}

export interface SourceSnapshotRow {
  id: number;
  source: string;
  source_url: string;
  r2_key: string;
  sha256: string;
  bytes: number;
  fetched_at: string;
  row_count: number | null;
}

export async function listSourceSnapshots(
  db: D1Database,
  limit = 50,
): Promise<SourceSnapshotRow[]> {
  const { results } = await db
    .prepare(
      `SELECT id, source, source_url, r2_key, sha256, bytes, fetched_at, row_count
       FROM source_snapshots ORDER BY id DESC LIMIT ?`,
    )
    .bind(Math.min(Math.max(limit, 1), 200))
    .all<SourceSnapshotRow>();
  return results;
}
