// The monthly Zenodo deposit (scripts/zenodo-deposit.mjs): what to deposit, whether anything
// changed since the last deposit, and the record's metadata. Pure and Worker-safe.
//
// One Zenodo concept record holds every version: the concept DOI always resolves to the latest
// version and each deposit also gets its own version DOI.
import { NIGHTLY_FILE_NAMES, type NightlyManifest } from "./nightly-fingerprint.js";
import { removeWords } from "./takedowns.js";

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

/** Fewest agenda items a deposit's check must have compared. */
export const ZENODO_RECORD_MIN_ROWS = 300;
/** Items it draws: more than needed, as an item re-read since the build cannot be compared. */
export const ZENODO_RECORD_SAMPLE = 1000;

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

/** An agenda item's words, as a build's odw-agenda-items.csv or our stored record has them. */
export interface RecordRow {
  item_id: number;
  meeting_id: number;
  title: string | null;
  section: string | null;
  matter_file: string | null;
  action: string | null;
  updated_at: string | null;
}
const RECORD_TEXTS = ["title", "section", "matter_file", "action"] as const;

/**
 * Whether a build says what the governments published: each sampled item's words must equal the
 * stored record, except the words a takedown removes. A deposit is permanent, so a build older than
 * any takedown (`since` after `builtAt`) is refused; `built` should hold every item of a
 * listed meeting. Fails closed: an item that is gone, or too few compared, means no. Reasons carry ids, never
 * text.
 */
export function zenodoRecordGate(
  built: readonly RecordRow[],
  stored: readonly RecordRow[],
  takedowns: readonly { meeting_id: number | null; since: string; words: readonly string[] }[],
  builtAt: string,
): { ok: true; compared: number; changed: number } | { ok: false; reason: string } {
  const byId = new Map(stored.map((r) => [r.item_id, r]));
  const words = new Map(takedowns.map((t) => [t.meeting_id, t.words]));
  const late = takedowns.filter((t) => !(Date.parse(t.since) < Date.parse(builtAt)));
  if (late.length)
    return {
      ok: false,
      reason: `names were removed on request in ${late.length} places after this build started: use a newer build`,
    };
  const no = (what: string, ids: number[]) => ({
    ok: false as const,
    reason: `${what}: ${ids.length} (item ${ids.slice(0, 5).join(", ")})`,
  });
  // A CSV cell cannot tell an empty text from none.
  const same = (a: string | null, b: string | null) => (a ?? "") === (b ?? "");
  const named: number[] = [];
  const differ: number[] = [];
  let compared = 0;
  let changed = 0;
  for (const b of built) {
    const gone = words.get(b.meeting_id) ?? [];
    if (RECORD_TEXTS.some((f) => gone.some((w) => b[f]?.includes(w)))) named.push(b.item_id);
    const s = byId.get(b.item_id);
    if (s && s.updated_at !== b.updated_at) {
      changed++;
      continue;
    }
    compared++;
    if (!s || RECORD_TEXTS.some((f) => !same(b[f], s[f] === null ? null : removeWords(s[f], gone))))
      differ.push(b.item_id);
  }
  if (named.length) return no("the build still shows words removed on request", named);
  if (differ.length) return no("items that differ from the stored record", differ);
  if (compared < ZENODO_RECORD_MIN_ROWS)
    return {
      ok: false,
      reason: `only ${compared} items could be compared with the stored record (${ZENODO_RECORD_MIN_ROWS} needed; ${changed} changed since the build)`,
    };
  return { ok: true, compared, changed };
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
      "meetings index (meetings, agenda items, votes), links to meeting documents and attachments, " +
      "Census finance totals, and files on public jobs, building permits, drinking water systems " +
      "and opioid settlement payments. Every value " +
      "traces to its source. The officials files are not deposited: they are in the daily build " +
      "only, so that a name can be taken down on request.</p>" +
      `<p>This version was built on ${manifest.build_date} (schema version ` +
      `${manifest.schema_version}). It has ${rows("directory")} directory rows, ` +
      `${rows("meetings")} meeting-pack rows, ${rows("links")} links and ${rows("finance")} finance rows. Each pack is a ` +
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
