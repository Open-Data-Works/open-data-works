// The monthly Zenodo deposit (scripts/zenodo-deposit.mjs): what to deposit, whether anything
// changed since the last deposit, and the record's metadata. Pure and Worker-safe.
//
// One Zenodo concept record holds every version: the concept DOI always resolves to the latest
// version and each deposit also gets its own version DOI.
import { NIGHTLY_FILE_NAMES, type NightlyManifest } from "./nightly-fingerprint.js";

/** What the script keeps in R2 (zenodo.json) after a successful deposit; the Data page reads it. */
export interface ZenodoState {
  concept_doi: string;
  /** DOI of the newest version. */
  version_doi: string;
  /** Zenodo's id of the newest version (the one a new version is made from). */
  latest_id: number;
  record_url: string;
  deposited_at: string;
  /** The build date of the nightly deposited. */
  build_date: string;
  /** zenodoContentHash of that nightly: what "changed" is measured against. */
  content_hash: string;
}

/** One hash over every deposited file's data hash: equal exactly when the published data is equal. */
export async function zenodoContentHash(manifest: NightlyManifest): Promise<string> {
  const text = manifest.files
    .filter((f) => ZENODO_FILES.includes(f.name))
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((f) => `${f.name} ${f.content_sha256}`)
    .join("\n");
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export type ZenodoDecision = { deposit: true; reason: string } | { deposit: false; reason: string };

/** Deposit when there is no earlier deposit, or the data differs from the last deposited. */
export async function zenodoDecision(
  state: ZenodoState | null,
  manifest: NightlyManifest | null,
): Promise<ZenodoDecision> {
  if (!manifest) return { deposit: false, reason: "no nightly build has been published yet" };
  if (!state) return { deposit: true, reason: "no earlier deposit: this is the first" };
  if ((await zenodoContentHash(manifest)) === state.content_hash)
    return {
      deposit: false,
      reason: `data unchanged since the deposit of ${state.build_date} (${state.version_doi})`,
    };
  return { deposit: true, reason: `data changed since the deposit of ${state.build_date}` };
}

/**
 * One recorded privacy check of one nightly build: a person or session read a sample of the
 * build's published text for private names, addresses, phones, emails and plates. Kept in git
 * (projects/gap-map/privacy-checks.json), so each entry is reviewed and dated.
 */
export interface PrivacyCheck {
  /** The nightly's build date (its folder in civic-exports). */
  build_date: string;
  /** zenodoBuildHash of that nightly's manifest: the exact files checked. */
  build_hash: string;
  passed: boolean;
  /** YYYY-MM-DD. */
  checked_on: string;
  /** Rows read, and how many of them named or located a private person. */
  sampled: number;
  leaks: number;
  /** The committed report of the check (docs/benchmarks/...). */
  report: string;
}

/** Fewest rows a check must have read. A deposit is for good, so its sample may hold no leak. */
export const ZENODO_PRIVACY_MIN_SAMPLE = 300;

/** One hash over the exact zips of a build (each file's sha256 as published) and its date. */
export async function zenodoBuildHash(manifest: NightlyManifest): Promise<string> {
  const text = [
    manifest.build_date,
    ...[...manifest.files]
      .sort((a, b) => (a.name < b.name ? -1 : 1))
      .map((f) => `${f.name} ${f.sha256}`),
  ].join("\n");
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Whether a build may be deposited. A deposit is permanent, so this fails closed: no record, a
 * malformed one, one for another build, or any failed check of this build means no.
 */
export async function zenodoPrivacyGate(
  checks: unknown,
  manifest: NightlyManifest,
): Promise<{ ok: true; report: string } | { ok: false; reason: string }> {
  const hash = await zenodoBuildHash(manifest);
  const where = `the ${manifest.build_date} build (build_hash ${hash})`;
  if (!Array.isArray(checks))
    return { ok: false, reason: "the privacy check record is not a list" };
  const own = (checks as (Partial<PrivacyCheck> | null)[]).filter(
    (c) => c?.build_hash === hash && c.build_date === manifest.build_date,
  );
  if (own.length === 0) return { ok: false, reason: `no recorded privacy check covers ${where}` };
  const bad = own.find(
    (c) =>
      c?.passed !== true ||
      !Number.isInteger(c.sampled) ||
      (c.sampled ?? 0) < ZENODO_PRIVACY_MIN_SAMPLE ||
      c.leaks !== 0 ||
      !/^\d{4}-\d{2}-\d{2}$/.test(c.checked_on ?? "") ||
      !c.report,
  );
  if (bad)
    return { ok: false, reason: `a privacy check of ${where} did not pass or is incomplete` };
  return { ok: true, report: own[0]?.report ?? "" };
}

/**
 * The files a deposit carries: every published file, manifest included, except the officials files.
 * A deposit is permanent, and a person's name must stay removable on request.
 */
export const ZENODO_FILES: readonly string[] = NIGHTLY_FILE_NAMES.filter(
  (n) => !n.startsWith("odw-officials-"),
);

/** The Zenodo metadata block for a deposit of `manifest`. */
export function zenodoMetadata(manifest: NightlyManifest, today: string): Record<string, unknown> {
  const rows = (pack: string) =>
    manifest.files.find((f) => f.pack === pack && f.format === "csv")?.rows ?? 0;
  return {
    title: "Open Data Works: U.S. local government directory, meetings and finance",
    upload_type: "dataset",
    description:
      "<p>Open Data Works publishes the official website of U.S. counties, municipalities and " +
      "townships in the Census of Governments, with where each civic essential lives on it, a " +
      "meetings index (meetings, agenda items, votes) and Census finance totals. Every value " +
      "traces to its source. The officials files are not deposited: they are in the daily build " +
      "only, so that a name can be taken down on request.</p>" +
      `<p>This version was built on ${manifest.build_date} (schema version ` +
      `${manifest.schema_version}). It has ${rows("directory")} directory rows, ` +
      `${rows("meetings")} meeting-pack rows and ${rows("finance")} finance rows. Each pack is a ` +
      "zip of CSV or Parquet files with a data dictionary; every file joins on government_id, " +
      "the Census unit id. manifest.json lists each file's rows, bytes and sha256.</p>" +
      "<p>Licenses: the website list is CC0 1.0; all other data is CC BY 4.0. See " +
      "DATA-LICENSE.md in the code repository. Live copy: https://opendataworks.org/data.</p>",
    creators: [{ name: "Open Data Works" }],
    access_right: "open",
    license: "cc-by-4.0",
    version: manifest.build_date,
    publication_date: today,
    keywords: ["local government", "open data", "civic data", "census of governments", "meetings"],
    related_identifiers: [
      {
        identifier: "https://github.com/Open-Data-Works/open-data-works",
        relation: "isSupplementTo",
        resource_type: "software",
      },
    ],
  };
}
