// The v1 release package (goal odw-v1-release): which tables ship, which rows pass the gate, and
// the documents generated from code so they cannot drift (data dictionary, trust page).
//
// Read-only. Nothing here uploads or publishes; releasing is a human step
// (docs/release-checklist.md). The directory file (one row per government) is the existing
// release export (release-export.ts, GET /admin/export/page); this module adds the meetings index:
//
//   meetings           vendor platforms (Legistar, CivicClerk, AgendaCenter, eScribe), one row each
//   meeting_pages      meetings read from a government's own meetings page (page extractor)
//   agenda_items       what a vendor meeting takes up and decides
//   agenda_item_votes  per-member roll-call votes on those items
//
// The gates are the api's own: agendaItemPublishableSql (crosscheck) for items, LIVE_VOTE_SQL for
// votes, publishableMeeting (link checks + document text) for page meetings. Vendor meetings have
// no stricter api gate than "listed by a source that is the government's own and not withdrawn".

import { START_TIME_NOTE, startTimeSql } from "./meeting-time.js";
import { isPrivateUrl } from "./refused-urls.js";
import {
  PACKET_MINUTES_CHECK,
  PACKET_MINUTES_KIND,
  outdatedPacketMinutesSql,
} from "./packet-minutes-kind.js";
import { calendarEntryKind, quorumNoticeSql } from "./meeting-notices.js";
import {
  CENSUS_FINANCE_CAUTION,
  FINANCE_BLANK_VERSION,
  FINANCE_MEASURE_KEYS,
} from "./census-finance.js";
import {
  V1_DATASETS,
  V1_JOBS,
  V1_OPIOID,
  V1_PERMITS,
  V1_WATER,
  datasetSql,
} from "./release-datasets.js";
import {
  AGENDA_CHECKS,
  AGENDA_PDF_CHECK,
  AGENDA_PDF_FAULT_NOTE,
  agendaCheckSql,
  agendaItemPublishableSql,
} from "./agenda-crosscheck.js";
import { LIVE_VOTE_SQL } from "./agenda-items.js";
import { PAGE_BODY_CHECK, publicPageBody, publicPageTitle } from "./page-meeting-names.js";
import {
  LABELLED_LINK_MAX_AGE_DAYS,
  LINK_CHECK_MAX_AGE_DAYS,
  MEETING_FUTURE_DAYS,
  MEETING_READINGS,
  MEETING_READING_CHECK,
  MEETING_SUBPAGE_CHECK,
  type PublishDecision,
} from "./meetings-links.js";
import {
  MEETINGS_PLATFORM_COLUMN,
  RELEASE_COLUMNS,
  WEBSITE_CHECK_COLUMN,
} from "./release-export.js";
import { WEBSITE_CHECKS, WEBSITE_CHECK_MEANING } from "./website-check.js";
import {
  DIRECTORY_PLATFORM_IDS,
  READ_PLATFORM_IDS,
  TABLE_ONLY_PLATFORM_NAMES,
} from "./meeting-platforms.js";
import {
  ADDRESS_MASK,
  CONTACT_MASK,
  NAME_MASK,
  NAME_SCREEN_VERSION,
  PLATE_MASK,
  screenMeetingName,
  screenPublicText,
} from "./name-screen.js";
import { TITLE_UNDER_REVIEW, publicTextSql } from "./public-title.js";
import { TAKEDOWN_MASK } from "./takedowns.js";
import { SCREEN_MODE } from "./screen-mode.js";
import {
  DIRECTORY_ANSWERS,
  NOT_FOUND_REPEAT_DAYS,
  headlineText,
  type AnswerSplit,
} from "./directory-answers.js";
import { receiptPath } from "./trust.js";
import { wilson } from "./trust.js";
import { outcomeSourceSql, publicOutcomeReading, type OutcomeSource } from "./agenda-outcome.js";
import {
  officialPublishedSql,
  officialTermState,
  officialSourceUrl,
  voteOfficialSql,
} from "./officials-public.js";

/** Largest page GET /admin/export-v1/page returns. */
export const V1_PAGE_MAX = 1000;
/** Rows GET /admin/export-v1/count returns as a size sample. */
export const V1_SAMPLE_ROWS = 200;

/**
 * `integer` fits 32 bits; `bigint` is a whole number that may not (dollars, cents); `number` has
 * decimals. v1ParquetColumns gives each its Parquet type.
 */
export type V1ColumnType = "integer" | "bigint" | "number" | "string";
export interface V1Column {
  name: string;
  type: V1ColumnType;
  /** The stored column it comes from (`table.column`), checked against the migrations. */
  from: string;
  /** Set when the value is not the stored column as is. */
  derived?: string;
  /**
   * For a value computed from several columns: what the dictionary prints as "Stored as", in place
   * of the source column's own type and comment (which would describe another value).
   */
  storedAs?: string;
  /** Works the value out from the row's other selected columns; the SQL does not select it. */
  compute?: (raw: Record<string, unknown>) => V1Value;
}

export interface V1Table {
  name: string;
  /** File base name: <file>.csv and <file>.parquet. */
  file: string;
  what: string;
  gate: string;
  /** Left out on purpose, and why. */
  omitted: string;
  columns: readonly V1Column[];
  /** Columns that together identify a row; the first column when unset. */
  unique?: readonly string[];
  /** The source's own warnings, quoted in the dictionary: it asks that they travel with the data. */
  caution?: readonly string[];
}

const s = (name: string, from: string, derived?: string): V1Column =>
  derived ? { name, type: "string", from, derived } : { name, type: "string", from };
const i = (name: string, from: string, derived?: string): V1Column =>
  derived ? { name, type: "integer", from, derived } : { name, type: "integer", from };

/** What the files say about a column of the government's own words (screen-mode.ts). */
const OWN_WORDS =
  SCREEN_MODE === "full"
    ? "as the government published it"
    : `as the government published it, with a likely private person's name shown as ${NAME_MASK} (rules ${NAME_SCREEN_VERSION}; some are missed)`;

const RECEIPT =
  "the row's receipt page path on the api (`/receipts/<kind>/<id>`): stored copy, checks";

const CALENDAR_ENTRY_NOTE =
  "set when the platform's calendar lists something that is not a meeting: `office_closed` (a " +
  "holiday or closure) or `event` (a ribbon cutting, a parade). Empty for a meeting, and when the " +
  "name does not say. Never set on a row with an agenda or minutes";

export const V1_MEETINGS: V1Table = {
  name: "meetings",
  file: "odw-meetings",
  what: "One row per meeting listed by a meeting platform the government's website links to.",
  gate:
    "The meeting's source is one the loader still reads (listMeetingSources): not `shared`, on " +
    "the government's current found website, from a meetings location that is still confirmed. " +
    "The platform still lists the meeting (`meeting_details.withdrawn_at` is empty). Cancelled " +
    "meetings stay, flagged by `cancelled` when the platform's listing says so; a cancellation stated " +
    "only inside the agenda or minutes document is not flagged. Closures and events of a platform's " +
    "calendar stay too, labelled by `entry`.",
  omitted:
    "The platform's internal ids and source/tenant keys, and every column about our own loads.",
  columns: [
    i("meeting_id", "meetings.id"),
    s("government_id", "meetings.government_id"),
    s("platform", "meetings.platform"),
    s("body", "meetings.body", OWN_WORDS),
    s("title", "meetings.title", OWN_WORDS),
    s("meeting_date", "meetings.meeting_date"),
    s("meeting_time", "meetings.meeting_time", START_TIME_NOTE),
    i("cancelled", "meetings.cancelled"),
    s("meeting_type", "meeting_details.meeting_type"),
    s("agenda_url", "meetings.agenda_url"),
    s("minutes_url", "meetings.minutes_url"),
    s("video_url", "meetings.video_url"),
    s("detail_url", "meetings.detail_url"),
    i("snapshot_id", "meetings.snapshot_id"),
    s("source_fetched_at", "source_snapshots.fetched_at", "fetched_at of the row's snapshot"),
    s("updated_at", "meetings.updated_at"),
    s("receipt", "meetings.id", RECEIPT),
    // Last, so a reader that counts columns still finds the older ones.
    {
      ...s("entry", "meetings.title", CALENDAR_ENTRY_NOTE),
      storedAs: "worked out at export from the row's name and links",
      compute: (raw) =>
        calendarEntryKind({
          body: textOrNull(raw["body"]),
          title: textOrNull(raw["title"]),
          agenda_url: textOrNull(raw["agenda_url"]),
          minutes_url: textOrNull(raw["minutes_url"]),
        }),
    },
  ],
};

/** What `reading` means, with the hand check's result. */
const MEETING_READING_NOTE = (() => {
  const { correct, judged, unsettled, checkedOn } = MEETING_READING_CHECK;
  const sub = MEETING_SUBPAGE_CHECK;
  const w = wilson(correct, judged)!;
  const pct = (x: number) => x.toFixed(0);
  return (
    "how the meeting was checked. `document_read`: we opened the agenda or minutes and its first " +
    "page fits the date. `document_not_opened`: the links work, we did not open the document, and " +
    "the date was read from the website's own text. In a blind check of such rows " +
    `(${checkedOn}), ${correct} of ${judged} were right (95% interval ${pct(w.low)}% to ` +
    `${pct(w.high)}%); ${unsettled} more could not be settled. For meetings listed on a page one step below ` +
    `the meetings page, ${sub.correct} of ${sub.judged} were right and ${sub.unsettled} could not be settled. Keep only \`document_read\` for ` +
    "the stricter set this file held before 2026-12-24"
  );
})();

/** What `body` of a page meeting is, with the check's result. */
const PAGE_BODY_NOTE = (() => {
  const { correct, judged, unsettled, notOpened, checkedOn } = PAGE_BODY_CHECK;
  const w = wilson(correct, judged)!;
  return (
    'the board the page\'s heading names, without page words such as "Archived". It can differ from ' +
    "the document: two AI readers named the board from the document without seeing ours " +
    `(${checkedOn}), and ${correct} of ${judged} names were right (95% interval ` +
    `${w.low.toFixed(0)}% to ${w.high.toFixed(0)}%), counted before the emptying below; ` +
    `${unsettled} more could not be settled and ${notOpened} could not be opened. Often only ` +
    '"Board" or "Council". Empty when the heading names none or lists documents, or when we see ' +
    "that `page_title` names another board"
  );
})();

export const V1_MEETING_PAGES: V1Table = {
  name: "meeting_pages",
  file: "odw-meeting-pages",
  what:
    "One row per meeting read from a government's own meetings page (the page extractor, latest " +
    "stored copy of each page, current extractor version only).",
  gate:
    "withPublishDecisions (core/src/meetings-links.ts), as GET /admin/meetings/extractions?with_links=1 " +
    "returns it. Two kinds of row, told apart by `reading`. `document_read`: every link was checked " +
    `in the last ${LINK_CHECK_MAX_AGE_DAYS} days and none is unknown, at least one is live, and ` +
    "an agenda or minutes document's first-page text was read and names the row's date. " +
    "`document_not_opened`: the agenda or minutes link works (checked in the last " +
    `${LABELLED_LINK_MAX_AGE_DAYS} days, see \`links_checked_on\`), and the document was not opened: ` +
    "the date was read from the website's own text. A row is withheld (kept unpublished, not " +
    "deleted) when a document was opened and names no date that fits, or contradicts the row (another " +
    "government, date or meeting type, or a cancelled / moved / no-meeting notice), when its " +
    "agenda and minutes are the same file, when it has only a video, when its date cannot be right " +
    "(still to come although the row has minutes and no agenda, or more than " +
    `${MEETING_FUTURE_DAYS} days ahead: 12 rows of the 2026-12-24 build), or, under ` +
    "`document_not_opened`, when its page lists one of its files under several dates (looked for " +
    "among neighbouring rows, so a rare pair can remain). Dead links " +
    "and links that are pages rather than documents are dropped from a published row, not exported.",
  omitted:
    "The meeting time (the gate does not check it), the extractor's confidence and " +
    "date_source.",
  columns: [
    i("extraction_id", "page_meeting_extractions.id"),
    s("government_id", "page_meeting_extractions.government_id"),
    s("page_url", "page_meeting_extractions.page_url"),
    s("meeting_date", "page_meeting_extractions.meeting_date"),
    s("agenda_url", "page_meeting_extractions.agenda_url", "empty when the gate dropped the link"),
    s(
      "minutes_url",
      "page_meeting_extractions.minutes_url",
      "empty when the gate dropped the link",
    ),
    s("video_url", "page_meeting_extractions.video_url", "empty when the gate dropped the link"),
    s("extractor_version", "page_meeting_extractions.extractor_version"),
    i("snapshot_id", "page_meeting_extractions.snapshot_id"),
    {
      ...s("reading", "page_meeting_extractions.meeting_date", MEETING_READING_NOTE),
      storedAs: `one of ${MEETING_READINGS.join(", ")}`,
    },
    {
      ...s(
        "links_checked_on",
        "flow_runs.ran_at",
        "the day (UTC) of the oldest check among the row's links: each worked on or after it",
      ),
      storedAs: "YYYY-MM-DD",
    },
    s("body", "page_meeting_extractions.body", PAGE_BODY_NOTE),
    {
      ...s(
        "page_title",
        "page_meeting_extractions.title",
        "the text of the link on the government's page, as published there (the agenda's, when " +
          "there is one). Often only a date, " +
          '"Agenda" or "Download"',
      ),
      storedAs: "at most 300 characters",
    },
  ],
};

const textOrNull = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);

/** What `outcome` means, for every reader of the public file. */
const OUTCOME_NOTE =
  "the result of the recorded motion, not of the item: a motion to deny that passes is `passed`. " +
  "CivicClerk: the item's own pass or fail, else its last motion's. Where the platform gives no result, it is " +
  'our reading of the action\'s words ("Denied" is `failed`): `outcome_from` tells which. Read it with ' +
  "`action` and `outcome_reading`";

/** Each value of agenda-outcome.ts OUTCOME_SOURCES; a test checks none is missing. */
const OUTCOME_FROM_NOTE =
  "where `outcome` comes from. `platform`: the result the platform records. `action`: the platform " +
  "gives no result, and we read the words of `action`, so it says what was done with the item and is " +
  "no motion's result (`failed` beside \"Denied\" means denied). `vote`: CivicClerk's own flag is " +
  "unclear, and we read a motion to approve with more yes than no votes as `passed`; or it is blank, " +
  "and we read a motion with more no than yes votes as `failed`. Empty when " +
  "`outcome` is";

/** Each value of agenda-outcome.ts OUTCOME_READINGS; a test checks none is missing. */
const OUTCOME_READING_NOTE =
  "worked out from the wording of `action`, to say what `outcome` tells about the item. " +
  "`against`: the motion was to deny, disallow or reject it, or to recommend that (with `failed`, " +
  "check the record: it goes both ways). `put_off`: the motion was to refer, table, continue or " +
  "withdraw it, so it was not decided. `subsidiary`: the motion was about an amendment or the " +
  "procedure. `contradicts`: `outcome` says passed and `action` says it failed. `plain`: none of " +
  "these, no action recorded, or denied with no motion result (`outcome_from` is `action`); the item can still need a later vote. Empty unless `outcome` is " +
  "`passed` or `failed`";

const outcomeFrom = (raw: Record<string, unknown>): OutcomeSource =>
  (textOrNull(raw["outcome_from"]) as OutcomeSource | null) ?? "platform";

/** Each AGENDA_CHECKS label with its meaning, for every reader of the public file. */
const AGENDA_CHECK_NOTE =
  "whether the item was found on the agenda its government published. " +
  Object.entries(AGENDA_CHECKS)
    .map(([label, meaning]) => `\`${label}\`: ${meaning}`)
    .join(". ");

export const V1_AGENDA_ITEMS: V1Table = {
  name: "agenda_items",
  file: "odw-agenda-items",
  what:
    "One row per agenda item a vendor platform numbers or links to a legislative file, or that we " +
    "could read from an AgendaCenter agenda PDF.",
  gate:
    "agendaItemPublishableSql (core/src/agenda-crosscheck.ts): not superseded, on AgendaCenter " +
    "only what a reader that passed its check read from the agenda PDF, and never a CivicClerk meeting that our " +
    "comparison with its agenda found to be the clerk's unedited template. `agenda_check` says how each item compares with the " +
    "published agenda; for only the items we could match, keep `matched` and `not_needed`. `read_from_pdf` items are the ones we " +
    "could read, and the agenda may list more. The item's " +
    "meeting must also pass the meetings gate, so every item's meeting_id is in odw-meetings.",
  omitted:
    "`topic_tag_source` (a rule tagger's label, replaced when a better one lands), superseded rows, " +
    "the raw platform outcome value.",
  columns: [
    i("item_id", "agenda_items.id"),
    i("meeting_id", "agenda_items.meeting_id"),
    s("government_id", "agenda_items.government_id"),
    s("platform", "agenda_items.platform"),
    s("item_number", "agenda_items.item_number"),
    i(
      "sequence",
      "agenda_items.sequence",
      "Compare it only within one meeting. On Legistar a row that only the minutes list has none " +
        "(null): sort those last",
    ),
    s("section", "agenda_items.section", OWN_WORDS),
    s("title", "agenda_items.title", OWN_WORDS),
    s("matter_file", "agenda_items.matter_file", OWN_WORDS),
    s("matter_type", "agenda_items.matter_type"),
    s("matter_status", "agenda_items.matter_status"),
    s("action", "agenda_items.action", OWN_WORDS),
    s("outcome", "agenda_items.outcome", OUTCOME_NOTE),
    s("item_type", "agenda_items.item_type"),
    s("topic", "agenda_items.topic"),
    i("snapshot_id", "agenda_items.snapshot_id"),
    s("updated_at", "agenda_items.updated_at"),
    s("receipt", "agenda_items.id", RECEIPT),
    // Last, so a reader that counts columns still finds the older ones (adding at the end is no break).
    {
      ...s("outcome_reading", "agenda_items.outcome", OUTCOME_READING_NOTE),
      storedAs: "computed at export",
      // screenV1Row reads it from the action as stored, before the action is masked.
      compute: (raw) =>
        "outcome_reading" in raw
          ? textOrNull(raw["outcome_reading"])
          : publicOutcomeReading(
              textOrNull(raw["outcome"]),
              textOrNull(raw["action"]),
              outcomeFrom(raw),
            ),
    },
    {
      ...s("agenda_check", "flow_runs.status", AGENDA_CHECK_NOTE),
      storedAs: "worked out at export from the meeting's latest comparison",
    },
    {
      ...s("outcome_from", "agenda_items.outcome_raw", OUTCOME_FROM_NOTE),
      storedAs: "computed at export",
    },
  ],
};

export const V1_VOTES: V1Table = {
  name: "agenda_item_votes",
  file: "odw-votes",
  what:
    "One row per member's vote on an agenda item, where the platform records a roll call " +
    "(Legistar roll calls, CivicClerk minutes motions).",
  gate:
    "The item passes the agenda-items gate (its `agenda_check` is in odw-agenda-items), and the vote is not `misattributed` (LIVE_VOTE_SQL: " +
    "a roll call taken on an item that is not in that meeting's items is kept as evidence only).",
  omitted: "The raw platform vote value and the attribution bookkeeping.",
  columns: [
    i("vote_id", "agenda_item_votes.id"),
    i("item_id", "agenda_item_votes.agenda_item_id"),
    i("meeting_id", "agenda_items.meeting_id"),
    s("government_id", "agenda_items.government_id"),
    i("motion_seq", "agenda_item_votes.motion_seq"),
    s("motion", "agenda_item_votes.motion", OWN_WORDS),
    s("person_name", "agenda_item_votes.person_name"),
    s("vote", "agenda_item_votes.vote"),
    i("snapshot_id", "agenda_item_votes.snapshot_id"),
    s("updated_at", "agenda_item_votes.updated_at"),
    {
      ...i(
        "official_id",
        "official_vote_names.official_id",
        "the person in `odw-officials` this name was linked to, by the platform's own person id or " +
          "the same full name in the same government; empty when it was not linked",
      ),
      storedAs: "id of the person in `odw-officials`",
    },
  ],
};

/** Officials: the people, and the offices a source states for them. */
export const V1_OFFICIALS: V1Table = {
  name: "officials",
  file: "odw-officials",
  what:
    "One row per person we hold in an office of a government, or named in its recorded votes. " +
    "A person is never shared between governments: the same name in two is two rows.",
  gate:
    "Every person except one taken down on request and, for now, people who sit only on a youth or " +
    "student council (they may be under 18; the government's page counts them). `observed` rows are " +
    "published too: they are not a claim that the person is an elected official.",
  omitted: "Home addresses, phone numbers and email addresses: we do not copy them from a source.",
  columns: [
    i("official_id", "officials.id"),
    s("government_id", "officials.government_id"),
    s("name", "officials.display_name"),
    s(
      "status",
      "officials.status",
      "`verified`: a stated term on the governing body covers every date we have the person voting. " +
        "`observed`: that check does not hold or could not be made",
    ),
    {
      ...i(
        "stated_terms",
        "official_terms.id",
        "rows in `odw-official-terms`; 0 when the person is only named in recorded votes and no " +
          "source we read states an office",
      ),
      storedAs: "counted at export",
    },
    s("updated_at", "officials.updated_at"),
  ],
};

export const V1_OFFICIAL_TERMS: V1Table = {
  name: "official_terms",
  file: "odw-official-terms",
  what: "One row per office a source states for a person in `odw-officials`, past ones included.",
  gate: "The person is in `odw-officials`.",
  omitted:
    "`district` and `party` (no source we read fills them), and the bookkeeping of our own check.",
  columns: [
    i("term_id", "official_terms.id"),
    i("official_id", "official_terms.official_id"),
    s("government_id", "official_terms.government_id"),
    s("name", "officials.display_name"),
    s(
      "office_title",
      "official_terms.office_title",
      "as the source states it; empty when it states none",
    ),
    s("body", "official_terms.body"),
    s(
      "body_kind",
      "official_terms.body_kind",
      "how the platform types the body, not a checked fact: some councils are typed otherwise",
    ),
    s("start_date", "official_terms.start_date"),
    s(
      "end_date",
      "official_terms.end_date",
      "as stated; some sources use a far date, such as 2100, for no end",
    ),
    {
      ...s(
        "term_when_read",
        "official_terms.end_date",
        "`current`, `past` or `upcoming` on the day of `source_fetched_at`. A `current` term may " +
          "have ended since: compare `end_date` with today",
      ),
      storedAs: "computed at export",
      compute: (raw) =>
        officialTermState(
          {
            start: textOrNull(raw["start_date"]),
            end: textOrNull(raw["end_date"]),
            hasTerm: true,
          },
          String(raw["source_fetched_at"] ?? raw["updated_at"]).slice(0, 10),
        ),
    },
    s("source", "official_terms.source"),
    {
      ...s(
        "source_url",
        "official_terms.source_url",
        "for a Legistar record, a query for that one record with only the fields we read",
      ),
      storedAs: "official_terms.source_url, with a field list added",
      compute: (raw) => {
        const url = officialSourceUrl(textOrNull(raw["source_url"]));
        checkUrl(url, "official_terms source_url");
        return url;
      },
    },
    i("snapshot_id", "official_terms.snapshot_id"),
    s("source_fetched_at", "source_snapshots.fetched_at", "fetched_at of the row's snapshot"),
    s("updated_at", "official_terms.updated_at"),
  ],
};

/**
 * A link as a platform gave it, or null when it is no plain http(s) address: one odd link among a
 * million must cost its own cell, not the night's build (checkUrl stops the export).
 */
export function publicLinkOrNull(v: unknown): string | null {
  if (typeof v !== "string") return null;
  try {
    checkUrl(v, "link");
    return v;
  } catch {
    return null;
  }
}

const LINK_NOTE =
  "as the platform gave it; we have not opened every link, and a government can move or remove a file";
const NOT_A_LINK = "what it gives is not a web address";
const linkColumn = (name: string, from: string, note: string): V1Column => ({
  ...s(name, from, note),
  compute: (raw) => publicLinkOrNull(raw["url"]),
});

export const V1_MEETING_DOCUMENTS: V1Table = {
  name: "meeting_documents",
  file: "odw-meeting-documents",
  what:
    "One row per document or recording a meeting platform lists for a meeting: agendas, packets, " +
    "minutes, notices, videos. Also minutes our software found inside the packet of a later " +
    `meeting, which no platform lists (kind ${PACKET_MINUTES_KIND}). Links only, no files.`,
  gate:
    "The document's meeting passes the meetings gate, so every meeting_id is in odw-meetings. A " +
    `${PACKET_MINUTES_KIND} row is left out once the platform lists minutes for its meeting.`,
  omitted: "Our copies of the documents, and what we read from them.",
  columns: [
    i("document_id", "meeting_documents.id"),
    i("meeting_id", "meeting_documents.meeting_id"),
    s("government_id", "meetings.government_id"),
    s(
      "kind",
      "meeting_documents.kind",
      `${PACKET_MINUTES_KIND} is ours, not the platform's: the label says so and the link opens at ` +
        `the page. In our check, ${PACKET_MINUTES_CHECK.right} of ${PACKET_MINUTES_CHECK.read} ` +
        "such finds were right (docs/research/minutes-in-packets in our code repository)",
    ),
    s("label", "meeting_documents.label"),
    linkColumn("document_url", "meeting_documents.url", `${LINK_NOTE}. Empty when ${NOT_A_LINK}`),
    s("format", "meeting_documents.format"),
    i("snapshot_id", "meeting_documents.snapshot_id"),
    s("updated_at", "meeting_documents.updated_at"),
  ],
};

export const V1_ITEM_ATTACHMENTS: V1Table = {
  name: "agenda_item_attachments",
  file: "odw-item-attachments",
  what:
    "One row per file a meeting platform attaches to an agenda item: staff reports, resolutions, " +
    "contracts, maps. Names and links only, no files.",
  gate:
    "The attachment's item passes the agenda-items gate, so every item_id is in odw-agenda-items " +
    "(its `agenda_check` is there).",
  omitted: "The platform's own attachment ids.",
  columns: [
    i("attachment_id", "agenda_item_attachments.id"),
    i("item_id", "agenda_item_attachments.agenda_item_id"),
    i("meeting_id", "agenda_items.meeting_id"),
    s("government_id", "agenda_items.government_id"),
    s("label", "agenda_item_attachments.label", "as the platform shows it"),
    linkColumn(
      "attachment_url",
      "agenda_item_attachments.url",
      `${LINK_NOTE}. Empty when the platform names the file but gives no link (common on ` +
        `CivicClerk) or when ${NOT_A_LINK}: open the meeting's page to find it`,
    ),
    i("snapshot_id", "agenda_item_attachments.snapshot_id"),
    s("updated_at", "agenda_item_attachments.updated_at"),
  ],
};

export const V1_FINANCE: V1Table = {
  name: "census_finance",
  file: "odw-finance",
  what:
    "One row per county, city or township finance unit and Census survey year: revenue, " +
    "expenditure and debt totals from the Census Bureau's State and Local Government Finances " +
    "individual unit files. Amounts are thousands of dollars, as Census publishes them.",
  gate:
    "Only units Census identifies by the same PID6, state and government type as a row of the " +
    "directory (`government_id` is set); an unjoined unit is not exported. When Census reissues a " +
    "year's file, only the newest load of it is exported. Census imputes " +
    "non-respondents: `imputed` = 1 marks a unit whose every item is imputed. An empty amount means " +
    "Census lists no amount for it: it may be zero, or it may be missing. Files built before " +
    `${FINANCE_BLANK_VERSION} show 0 there.`,
  omitted: "Census's own finance id is kept; item-level records stay in the raw source file.",
  unique: ["snapshot_id", "finance_id"],
  caution: CENSUS_FINANCE_CAUTION,
  columns: [
    s("finance_id", "src_census_finance.finance_id"),
    s("government_id", "src_census_finance.government_id"),
    i("snapshot_id", "src_census_finance.snapshot_id"),
    s("fips_state", "src_census_finance.fips_state"),
    s("unit_type", "src_census_finance.unit_type"),
    s("name", "src_census_finance.name"),
    s(
      "fiscal_year_end",
      "src_census_finance.fiscal_year_end",
      "month and day only: after 0630 it fell in the year before `data_year`",
    ),
    i(
      "data_year",
      "src_census_finance.data_year",
      "the survey year, not the fiscal year: it covers fiscal years ended July 1 of the year before to June 30",
    ),
    i("item_count", "src_census_finance.item_count"),
    i("imputed_item_count", "src_census_finance.imputed_item_count"),
    i("reported_item_count", "src_census_finance.reported_item_count"),
    i("imputed", "src_census_finance.imputed"),
    i("total_revenue", "src_census_finance.total_revenue"),
    i("general_revenue", "src_census_finance.general_revenue"),
    i("taxes", "src_census_finance.taxes"),
    i("property_tax", "src_census_finance.property_tax"),
    i("general_sales_tax", "src_census_finance.general_sales_tax"),
    i("charges", "src_census_finance.charges"),
    i("intergovernmental_revenue", "src_census_finance.intergovernmental_revenue"),
    i("utility_revenue", "src_census_finance.utility_revenue"),
    i("total_expenditure", "src_census_finance.total_expenditure"),
    i("current_operations", "src_census_finance.current_operations"),
    i("capital_outlay", "src_census_finance.capital_outlay"),
    i("interest_on_debt", "src_census_finance.interest_on_debt"),
    i("intergovernmental_expenditure", "src_census_finance.intergovernmental_expenditure"),
    i("debt_outstanding", "src_census_finance.debt_outstanding"),
    i("long_term_debt_outstanding", "src_census_finance.long_term_debt_outstanding"),
    i("long_term_debt_issued", "src_census_finance.long_term_debt_issued"),
    i("long_term_debt_retired", "src_census_finance.long_term_debt_retired"),
  ],
};

/** Tables exported through GET /admin/export-v1/page (SQL-gated). */
export const V1_SQL_TABLES = [
  V1_MEETINGS,
  V1_AGENDA_ITEMS,
  V1_VOTES,
  V1_FINANCE,
  V1_OFFICIALS,
  V1_OFFICIAL_TERMS,
  V1_MEETING_DOCUMENTS,
  V1_ITEM_ATTACHMENTS,
  ...V1_DATASETS,
] as const;
export type V1SqlTableName = (typeof V1_SQL_TABLES)[number]["name"];
/** Every meetings-index table in v1, in file order. */
export const V1_TABLES: readonly V1Table[] = [
  V1_MEETINGS,
  V1_MEETING_PAGES,
  V1_AGENDA_ITEMS,
  V1_VOTES,
  V1_FINANCE,
  V1_OFFICIALS,
  V1_OFFICIAL_TERMS,
  V1_MEETING_DOCUMENTS,
  V1_ITEM_ATTACHMENTS,
  ...V1_DATASETS,
];

export function isV1SqlTable(name: unknown): name is V1SqlTableName {
  return typeof name === "string" && V1_SQL_TABLES.some((t) => t.name === name);
}
export function v1Table(name: string): V1Table | undefined {
  return V1_TABLES.find((t) => t.name === name);
}

/** Where each directory column (release-export.ts) comes from, for the data dictionary. */
export const V1_DIRECTORY_COLUMNS: readonly V1Column[] = RELEASE_COLUMNS.map((name) => {
  const direct: Record<string, string> = {
    government_id: "governments.id",
    census_gid: "governments.census_gid",
    name: "governments.name",
    gov_type: "governments.gov_type",
    state: "governments.state",
    county_name: "governments.county_name",
    fips_state: "governments.fips_state",
    fips_county: "governments.fips_county",
    fips_place: "governments.fips_place",
    population: "governments.population",
    is_active: "governments.is_active",
    website_status: "government_websites.status",
    website_url: "government_websites.website_url",
  };
  if (direct[name]) {
    return name === "population" || name === "is_active"
      ? i(name, direct[name])
      : name === "website_status"
        ? s(name, direct[name], "`stale` is not a status here; see release-export.ts")
        : s(name, direct[name]);
  }
  if (name === "directory_status")
    return {
      ...s(
        name,
        "government_websites.status",
        `${DIRECTORY_ANSWERS.join(" | ")}: dissolved when the government is inactive, else ` +
          "website when found, none when confirmed_none, not_found when a standard search (a " +
          `website_research flow run) found no site in the last ${NOT_FOUND_REPEAT_DAYS} days, ` +
          "else not_searched (rulings/directory-not-found v2, directory-answers.ts)",
      ),
      storedAs: "computed, never empty",
    };
  if (name === "not_found_searched_at")
    return {
      ...s(name, "flow_runs.detail", "the not_found search's searched_at; set only for not_found"),
      storedAs: "ISO time from the run's detail JSON (else its ran_at)",
    };
  if (name === "not_found_record")
    return {
      ...s(
        name,
        "flow_runs.id",
        "receipt path of what the search checked (`/receipts/search/<run id>`); set only for not_found",
      ),
      storedAs: "text path built from the run id",
    };
  if (name === WEBSITE_CHECK_COLUMN)
    return {
      ...s(
        name,
        "website_candidates.reasons",
        "what the check behind `website_last_verified` did; set when found. " +
          WEBSITE_CHECKS.map((c) => `\`${c}\`: ${WEBSITE_CHECK_MEANING[c]}`).join(". ") +
          ". For `site_blocks` and `not_opened`, the .gov registry, a directory of governments or our " +
          "research names the address as the government's website",
      ),
      storedAs: "computed (website-check.ts)",
    };
  if (name === MEETINGS_PLATFORM_COLUMN)
    return {
      ...s(
        name,
        "meeting_sources.platform",
        "where the government's meetings are posted, when that is a platform we list: " +
          `${DIRECTORY_PLATFORM_IDS.join(" | ")}. The platform of a source we read ` +
          "(`odw-meetings` has its meetings), else of the confirmed meetings page (`meetings_url`), " +
          "else of an address we found but could not open (then `meetings_status` is not `found`). " +
          `Never filled in for ${TABLE_ONLY_PLATFORM_NAMES.join(" or ")}, so do not count those from this column. ` +
          "Empty: on one of those, on the government's own site, on another site, not known, or an address that we " +
          "found only by a web search or on an unrelated page, that holds earlier years only or may be another body's. We read " +
          `${READ_PLATFORM_IDS.join(", ")}; why not the others, and the date we looked: ` +
          "https://opendataworks.org/data#meeting-platforms",
      ),
      storedAs: "computed (meeting-platforms.ts)",
    };
  if (name === "website_source")
    return s(name, "website_candidates.source", "the accepted candidate's source; set when found");
  if (name === "website_last_verified")
    return s(
      name,
      "website_candidates.verified_at",
      "when a check last accepted the website; set when found. It does " +
        "not always mean that we read the page that day: some sites block automated visits or do not open for us, and " +
        "those stand because the .gov registry, a directory of governments or our research names the " +
        `address (\`${WEBSITE_CHECK_COLUMN}\` says which)`,
    );
  if (name.endsWith("_status"))
    return s(name, "government_essentials.status", "`stale` exported as `unresolved`");
  if (name.endsWith("_url"))
    return s(name, "essential_locations.url", "the confirmed location; set only when found");
  return s(
    name,
    "essential_locations.verified_at",
    "when a check last confirmed the location; set when found. It does not always mean that we " +
      "opened the page that day: some vendors' sites block automated visits, and a page there stands because " +
      "the government's own website links to it",
  );
});

export const V1_DIRECTORY: V1Table = {
  name: "governments",
  file: "odw-governments",
  what:
    "One row per general-purpose government in the Census of Governments, with its official " +
    "website and where each civic essential lives on it (scripts/export-release.mjs).",
  gate:
    "Every government is a row. Website URL, source and date are set only when `found` from an " +
    "accepted candidate; essentials only on a found website (docs/release-checklist.md).",
  omitted:
    "Candidate and location ids, source_ref (an AI candidate's is a private session link), " +
    "evidence keys, and all personal data.",
  columns: V1_DIRECTORY_COLUMNS,
};

// ---------------------------------------------------------------------------------------------
// SQL (keyset pages by id, and counts). The aliases are fixed: m meetings, s meeting_sources,
// d meeting_details, i agenda_items, v agenda_item_votes, ss source_snapshots.

// A meeting's source must still be one the loader reads (listMeetingSources in meetings.ts): not
// shared, on the website layer 1 still stands behind, from a location layer 2 still confirms. A
// source whose location was rejected later (another government's portal) keeps status `active`,
// so the status alone is not enough.
// Quorum notices (meeting-notices.ts) are not meetings: left out like a withdrawn row.
const MEETING_GATE_SQL = `s.status <> 'shared' AND d.withdrawn_at IS NULL AND NOT ${quorumNoticeSql("m")}
         AND EXISTS (SELECT 1 FROM government_websites gw
                     WHERE gw.government_id = s.government_id AND gw.status = 'found'
                       AND gw.candidate_id = s.website_candidate_id)
         AND EXISTS (SELECT 1 FROM essential_locations el
                     WHERE el.id = s.essential_location_id AND el.verdict = 'confirmed')`;
const MEETING_JOINS = `JOIN meeting_sources s ON s.id = m.meeting_source_id
       LEFT JOIN meeting_details d ON d.meeting_id = m.id`;
const ITEM_GATE_SQL = `${agendaItemPublishableSql("i")} AND EXISTS (
         SELECT 1 FROM meetings m ${MEETING_JOINS} WHERE m.id = i.meeting_id AND ${MEETING_GATE_SQL})`;

/**
 * The finance amounts, empty where the table holds 0: Census leaves out items it has no amount for,
 * and a total with no lines is stored as 0. Changing this rule needs a new FINANCE_BLANK_VERSION.
 */
const FINANCE_AMOUNTS_SQL = FINANCE_MEASURE_KEYS.map((k) => `NULLIF(f.${k}, 0) ${k}`).join(
  ",\n              ",
);

interface V1Sql {
  from: string;
  where: string;
  key: string;
  select: string;
  /** Set when `key` is not a column of the exported rows: the page cursor is selected as `cursor`. */
  cursor?: true;
}

const V1_SQL: Record<V1SqlTableName, V1Sql> = {
  meetings: {
    from: `meetings m ${MEETING_JOINS}
       LEFT JOIN source_snapshots ss ON ss.id = m.snapshot_id`,
    where: MEETING_GATE_SQL,
    key: "m.id",
    select: `m.id meeting_id, m.government_id, m.platform, ${publicTextSql("meeting", "m", "body")} AS body, ${publicTextSql("meeting", "m", "title")} AS title, m.meeting_date,
              ${startTimeSql("m")} AS meeting_time, m.cancelled, d.meeting_type, m.agenda_url, m.minutes_url,
              m.video_url, m.detail_url, m.snapshot_id, ss.fetched_at source_fetched_at,
              m.updated_at`,
  },
  agenda_items: {
    from: "agenda_items i",
    where: ITEM_GATE_SQL,
    key: "i.id",
    select: `i.id item_id, i.meeting_id, i.government_id, i.platform, i.item_number, i.sequence,
              ${publicTextSql("item", "i", "section")} AS section, ${publicTextSql("item", "i", "title")} AS title,
              ${publicTextSql("item", "i", "matter_file")} AS matter_file, i.matter_type, i.matter_status,
              ${publicTextSql("item", "i", "action")} AS action,
              i.outcome, i.item_type, i.topic, i.snapshot_id, i.updated_at,
              ${agendaCheckSql("i")} AS agenda_check,
              ${outcomeSourceSql("i")} AS outcome_from`,
  },
  agenda_item_votes: {
    from: "agenda_item_votes v JOIN agenda_items i ON i.id = v.agenda_item_id",
    where: `${LIVE_VOTE_SQL} AND ${ITEM_GATE_SQL}`,
    key: "v.id",
    select: `v.id vote_id, v.agenda_item_id item_id, i.meeting_id, i.government_id, v.motion_seq,
              ${publicTextSql("vote", "v", "motion")} AS motion, v.person_name, v.vote, v.snapshot_id, v.updated_at,
              ${voteOfficialSql("v", "i")} official_id`,
  },
  officials: {
    from: "officials o",
    where: officialPublishedSql("o"),
    key: "o.id",
    select: `o.id official_id, o.government_id, o.display_name name, o.status,
              (SELECT COUNT(*) FROM official_terms t WHERE t.official_id = o.id) stated_terms,
              o.updated_at`,
  },
  official_terms: {
    from: `official_terms t JOIN officials o ON o.id = t.official_id
       LEFT JOIN source_snapshots ss ON ss.id = t.snapshot_id`,
    where: officialPublishedSql("o"),
    key: "t.id",
    select: `t.id term_id, t.official_id, t.government_id, o.display_name name, t.office_title,
              t.body, t.body_kind, t.start_date, t.end_date, t.source, t.source_url, t.snapshot_id,
              ss.fetched_at source_fetched_at, t.updated_at`,
  },
  // CROSS JOIN keeps D1 walking the links in id order, so a page reads its own rows only.
  meeting_documents: {
    from: `meeting_documents l CROSS JOIN meetings m ON m.id = l.meeting_id ${MEETING_JOINS}`,
    where: `${MEETING_GATE_SQL} AND NOT ${outdatedPacketMinutesSql("l", "m")}`,
    key: "l.id",
    select: `l.id document_id, l.meeting_id, m.government_id, l.kind, ${publicTextSql("document", "l", "label")} AS label, l.url, l.format,
              l.snapshot_id, l.updated_at`,
  },
  agenda_item_attachments: {
    from: "agenda_item_attachments l CROSS JOIN agenda_items i ON i.id = l.agenda_item_id",
    where: ITEM_GATE_SQL,
    key: "l.id",
    select: `l.id attachment_id, l.agenda_item_id item_id, i.meeting_id, i.government_id,
              ${publicTextSql("attachment", "l", "label")} AS label,
              l.url, l.snapshot_id, l.updated_at`,
  },
  // The table's primary key is (snapshot_id, finance_id), so the page cursor is the rowid. It is
  // a paging aid only and is not exported (it can change on VACUUM).
  census_finance: {
    from: "src_census_finance f",
    // One row per unit and survey year: only the newest snapshot of each source (Census can reissue
    // a year's file; the old snapshot stays in the table as history).
    where: `f.government_id IS NOT NULL AND f.snapshot_id IN (
         SELECT MAX(id) FROM source_snapshots
         WHERE id IN (SELECT DISTINCT snapshot_id FROM src_census_finance) GROUP BY source)`,
    key: "f.rowid",
    cursor: true,
    select: `f.rowid cursor,
              f.finance_id,
              f.government_id,
              f.snapshot_id,
              f.fips_state,
              f.unit_type,
              f.name,
              f.fiscal_year_end,
              f.data_year,
              f.item_count,
              f.imputed_item_count,
              f.reported_item_count,
              f.imputed,
              ${FINANCE_AMOUNTS_SQL}`,
  },
  census_employment: datasetSql(V1_JOBS),
  census_building_permits: datasetSql(V1_PERMITS),
  epa_water_systems: datasetSql(V1_WATER),
  opioid_payments: datasetSql(V1_OPIOID),
};

/**
 * What a v1 row shows of the text it copies from a platform besides the item's title (which
 * publicTextSql screens), by the one setting in screen-mode.ts.
 */
export function screenV1Row(
  table: V1SqlTableName,
  raw: Record<string, unknown>,
): Record<string, unknown> {
  const text = (v: unknown) => (typeof v === "string" ? v : null);
  if (table === "meetings")
    return {
      ...raw,
      body: screenMeetingName(text(raw["body"])),
      title: screenMeetingName(text(raw["title"])),
    };
  const fields =
    table === "agenda_items"
      ? ["section", "matter_file", "action"]
      : table === "agenda_item_votes"
        ? ["motion"]
        : table === "meeting_documents" || table === "agenda_item_attachments"
          ? ["label"]
          : [];
  if (fields.length === 0) return raw;
  const out = { ...raw };
  for (const f of fields) out[f] = screenPublicText(text(raw[f]));
  if (table === "agenda_items")
    out["outcome_reading"] = publicOutcomeReading(
      textOrNull(raw["outcome"]),
      textOrNull(raw["action"]),
      outcomeFrom(raw),
    );
  return out;
}

/** One keyset page: ?1 = after id, ?2 = limit. */
function sqlOf(table: V1SqlTableName): V1Sql {
  const q = V1_SQL[table];
  if (!q) throw new V1ExportError(`not a v1 SQL table: ${String(table)}`);
  return q;
}

export function v1PageSql(table: V1SqlTableName): string {
  const q = sqlOf(table);
  return `SELECT ${q.select}
       FROM ${q.from}
       WHERE ${q.where} AND ${q.key} > ?1
       ORDER BY ${q.key}
       LIMIT ?2`;
}

/** Rows and distinct governments that pass the gate. */
export function v1CountSql(table: V1SqlTableName): string {
  const q = sqlOf(table);
  const gov = {
    meetings: "m.government_id",
    agenda_items: "i.government_id",
    agenda_item_votes: "i.government_id",
    census_finance: "f.government_id",
    officials: "o.government_id",
    official_terms: "t.government_id",
    meeting_documents: "m.government_id",
    agenda_item_attachments: "i.government_id",
    census_employment: "t.government_id",
    census_building_permits: "t.government_id",
    epa_water_systems: "t.government_id",
    opioid_payments: "t.government_id",
  }[table];
  return `SELECT COUNT(*) n, COUNT(DISTINCT ${gov}) governments FROM ${q.from} WHERE ${q.where}`;
}

export class V1ExportError extends Error {
  override name = "V1ExportError";
}

export type V1Value = string | number | null;
export type V1Row = Record<string, V1Value>;

const URL_COLUMN_RE = /_url$/;

/** A plain http(s) URL with no user info, or the export stops (as release-export.ts checks). */
function checkUrl(v: V1Value, where: string): void {
  if (v === null) return;
  let u: URL;
  try {
    u = new URL(String(v));
  } catch {
    throw new V1ExportError(`${where}: not a URL: ${String(v)}`);
  }
  if (u.protocol !== "http:" && u.protocol !== "https:")
    throw new V1ExportError(`${where}: only http(s) URLs may be exported, got ${u.protocol}`);
  if (u.username || u.password) throw new V1ExportError(`${where}: URL carries user info`);
}

/** Whether a link may be exported: plain http(s), and no email address or token in it. */
const exportable = (v: string | null): boolean => {
  if (isPrivateUrl(v)) return false;
  try {
    checkUrl(v, "");
    return true;
  } catch {
    return false;
  }
};

/**
 * Shapes one stored row into the table's columns, typed and checked: integers are integers, text
 * is text, every *_url is plain http(s), the receipt path is filled in. Throws V1ExportError.
 */
export function shapeV1Row(table: V1Table, raw: Record<string, unknown>, where: string): V1Row {
  const row: V1Row = {};
  for (const c of table.columns) {
    if (c.compute) {
      row[c.name] = c.compute(raw);
      continue;
    }
    if (c.name === "receipt") {
      const kind = table.name === "meetings" ? "meeting" : "agenda-item";
      const id = raw[table.columns[0]!.name];
      row[c.name] = receiptPath(kind, String(id));
      continue;
    }
    const v = raw[c.name];
    if (v === undefined || v === null || v === "") {
      row[c.name] = null;
      continue;
    }
    if (c.type === "integer") {
      const n = typeof v === "number" ? v : Number(v);
      if (!Number.isInteger(n)) throw new V1ExportError(`${where}: ${c.name} is not an integer`);
      row[c.name] = n;
    } else if (c.type === "bigint" || c.type === "number") {
      const n = typeof v === "number" ? v : Number(v);
      if (c.type === "bigint" ? !Number.isSafeInteger(n) : !Number.isFinite(n))
        throw new V1ExportError(`${where}: ${c.name} is not a ${c.type}`);
      row[c.name] = n;
    } else {
      if (typeof v !== "string" && typeof v !== "number")
        throw new V1ExportError(`${where}: ${c.name} is not text`);
      row[c.name] = String(v);
    }
    if (URL_COLUMN_RE.test(c.name)) checkUrl(row[c.name] ?? null, `${where} ${c.name}`);
  }
  return row;
}

/** A page-extractor row as GET /admin/meetings/extractions?with_links=1 returns it. */
export interface MeetingPageItem {
  id: number;
  government_id: string;
  page_url: string;
  snapshot_id: number;
  extractor_version: string;
  meeting_date: string;
  /** The links as the page lists them, kept by the gate or not. */
  agenda_url?: string | null;
  minutes_url?: string | null;
  public_body: string | null;
  public_title: string | null;
  publish: Pick<
    PublishDecision,
    "agendaUrl" | "minutesUrl" | "videoUrl" | "reading" | "linksCheckedOn"
  >;
}

/**
 * The public page-meeting rows of one page of extractions, with the gate's kept links and label.
 * Under `document_not_opened` nothing but the page's own text vouches for a date, so a file the page
 * lists under several dates vouches for none of them, and a repeat of a row adds nothing. Both are
 * judged within the page handed in (500 rows): a pair split between two pages is missed. The nightly
 * job's pages hold whole governments, except of one with more than 500 rows. A caller that hands in only some of a government's rows gives the
 * rest as `listed`. A row with a link that may not be exported (a sign-in, email address or token in it) is left out.
 */
export function shapeMeetingPageRows(
  items: readonly MeetingPageItem[],
  where: string,
  listed: readonly Omit<MeetingPageItem, "publish">[] = items,
): V1Row[] {
  const key = (r: Omit<MeetingPageItem, "publish">, url: string) => `${r.government_id} ${url}`;
  const dates = new Map<string, Set<string>>();
  for (const r of listed)
    for (const u of [r.agenda_url, r.minutes_url])
      if (u) dates.set(key(r, u), (dates.get(key(r, u)) ?? new Set()).add(r.meeting_date));
  const oneDate = (r: MeetingPageItem) =>
    [r.publish.agendaUrl, r.publish.minutesUrl].every(
      (u) => !u || (dates.get(key(r, u))?.size ?? 0) <= 1,
    );
  const seen = new Set<string>();
  return items
    .filter((r) => {
      if (!r.publish.reading) return false;
      const links = [r.page_url, r.publish.agendaUrl, r.publish.minutesUrl, r.publish.videoUrl];
      if (!links.every(exportable)) return false;
      const same = JSON.stringify([
        r.government_id,
        r.meeting_date,
        r.publish.agendaUrl,
        r.publish.minutesUrl,
      ]);
      const repeat = seen.has(same);
      seen.add(same);
      return r.publish.reading !== "document_not_opened" || (!repeat && oneDate(r));
    })
    .map((r) =>
      shapeV1Row(
        V1_MEETING_PAGES,
        {
          extraction_id: r.id,
          government_id: r.government_id,
          page_url: r.page_url,
          meeting_date: r.meeting_date,
          agenda_url: r.publish.agendaUrl,
          minutes_url: r.publish.minutesUrl,
          video_url: r.publish.videoUrl,
          extractor_version: r.extractor_version,
          snapshot_id: r.snapshot_id,
          reading: r.publish.reading,
          links_checked_on: r.publish.linksCheckedOn,
          body: publicPageBody(r.public_body, r.public_title),
          page_title: publicPageTitle(r.public_title),
        },
        `${where} extraction ${r.id}`,
      ),
    );
}

function csvCell(v: V1Value): string {
  if (v === null) return "";
  const t = String(v);
  return /[",\r\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
}

const PARQUET_TYPES = {
  integer: "INT32",
  bigint: "INT64",
  number: "DOUBLE",
  string: "STRING",
} as const;
const INT32_MAX = 2 ** 31 - 1;

/**
 * The first cell of a Parquet file, read back, that differs from the row it was written from, as
 * "row N column", or null. A bigint column reads back as BigInt; the rows hold numbers.
 */
export function v1ParquetMismatch(
  table: V1Table,
  rows: readonly V1Row[],
  back: readonly Record<string, unknown>[],
): string | null {
  if (back.length !== rows.length) return `${back.length} rows of ${rows.length}`;
  for (const [i, b] of back.entries())
    for (const { name } of table.columns) {
      const v = b[name] ?? null;
      if ((typeof v === "bigint" ? Number(v) : v) !== (rows[i]![name] ?? null))
        return `row ${i + 1} ${name}`;
    }
  return null;
}

/** A table's rows as typed Parquet columns, for both the nightly job and the export scripts. */
export function v1ParquetColumns(table: V1Table, rows: readonly V1Row[]) {
  return table.columns.map((c) => ({
    name: c.name,
    type: PARQUET_TYPES[c.type],
    data: rows.map((r): V1Value | bigint => {
      const v = r[c.name] ?? null;
      if (c.type === "integer" && typeof v === "number" && Math.abs(v) > INT32_MAX)
        throw new V1ExportError(`${table.name}: ${c.name} ${v} does not fit INT32`);
      return c.type === "bigint" && v !== null ? BigInt(v) : v;
    }),
  }));
}

/** RFC 4180 header line for a table (CRLF). */
export function v1CsvHeader(table: V1Table): string {
  return `${table.columns.map((c) => c.name).join(",")}\r\n`;
}

/** RFC 4180 data lines, no header: a page of rows, appendable to a part file. */
export function v1CsvLines(table: V1Table, rows: readonly V1Row[]): string {
  return rows
    .map((r) => `${table.columns.map((c) => csvCell(r[c.name] ?? null)).join(",")}\r\n`)
    .join("");
}

export interface V1SizeEstimate {
  rows: number;
  sampleRows: number;
  csvBytes: number;
}

/** CSV size from a sample's average line length; the header counts once. */
export function estimateCsvBytes(
  table: V1Table,
  sample: readonly V1Row[],
  rows: number,
): V1SizeEstimate {
  const header = new TextEncoder().encode(v1CsvHeader(table)).length;
  if (sample.length === 0 || rows === 0)
    return { rows, sampleRows: sample.length, csvBytes: header };
  const body = new TextEncoder().encode(v1CsvLines(table, sample)).length;
  return {
    rows,
    sampleRows: sample.length,
    csvBytes: header + Math.round((body / sample.length) * rows),
  };
}

/** USPS codes the page-meeting export walks (states, DC, territories). */
export const USPS_CODES = [
  "AK",
  "AL",
  "AR",
  "AS",
  "AZ",
  "CA",
  "CO",
  "CT",
  "DC",
  "DE",
  "FL",
  "GA",
  "GU",
  "HI",
  "IA",
  "ID",
  "IL",
  "IN",
  "KS",
  "KY",
  "LA",
  "MA",
  "MD",
  "ME",
  "MI",
  "MN",
  "MO",
  "MP",
  "MS",
  "MT",
  "NC",
  "ND",
  "NE",
  "NH",
  "NJ",
  "NM",
  "NV",
  "NY",
  "OH",
  "OK",
  "OR",
  "PA",
  "PR",
  "RI",
  "SC",
  "SD",
  "TN",
  "TX",
  "UT",
  "VA",
  "VI",
  "VT",
  "WA",
  "WI",
  "WV",
  "WY",
] as const;

// ---------------------------------------------------------------------------------------------
// Data dictionary: the stored schema read from the migrations, so the document cannot drift.

export interface SchemaColumn {
  name: string;
  type: string;
  notNull: boolean;
  references: string | null;
  comment: string;
}
export type Schema = Map<string, Map<string, SchemaColumn>>;

const CONSTRAINT_RE = /^(UNIQUE|PRIMARY\s+KEY|FOREIGN\s+KEY|CHECK|CONSTRAINT)\b/i;

function columnOf(def: string, comment: string): SchemaColumn | null {
  const m = /^"?([a-z_][a-z0-9_]*)"?\s+([A-Z]+)(.*)$/i.exec(def.trim().replace(/,$/, ""));
  if (!m || CONSTRAINT_RE.test(def.trim())) return null;
  const rest = m[3] ?? "";
  const ref = /REFERENCES\s+([a-z_][a-z0-9_]*)\s*\(\s*([a-z_][a-z0-9_]*)\s*\)/i.exec(rest);
  return {
    name: m[1]!.toLowerCase(),
    type: m[2]!.toUpperCase(),
    notNull: /NOT\s+NULL|PRIMARY\s+KEY/i.test(rest),
    references: ref ? `${ref[1]}.${ref[2]}` : null,
    comment,
  };
}

/**
 * The schema the migrations build, applied in order: CREATE TABLE (one column per line, a
 * trailing `--` comment and its `--` continuation lines kept as the column's note), ALTER TABLE
 * ADD COLUMN / DROP COLUMN, DROP TABLE. Indexes and data statements are ignored.
 */
export function parseMigrations(files: readonly { name: string; sql: string }[]): Schema {
  const schema: Schema = new Map();
  for (const f of files) {
    const lines = f.sql.split(/\r?\n/);
    let table: Map<string, SchemaColumn> | null = null;
    let last: SchemaColumn | null = null;
    for (const line of lines) {
      const t = line.trim();
      if (table) {
        if (/^\)\s*;/.test(t)) {
          table = null;
          last = null;
          continue;
        }
        if (t.startsWith("--")) {
          // A comment-only line continues the column above it when indented under its comment.
          if (last && /^\s{10,}--/.test(line))
            last.comment = `${last.comment} ${t.slice(2).trim()}`.trim();
          continue;
        }
        const [def = "", ...comment] = line.split("--");
        const col = columnOf(def, comment.join("--").trim());
        if (col) {
          table.set(col.name, col);
          last = col;
        } else last = null;
        continue;
      }
      const create = /^CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([a-z_][a-z0-9_]*)\s*\(/i.exec(t);
      if (create) {
        table = new Map();
        schema.set(create[1]!.toLowerCase(), table);
        last = null;
        continue;
      }
      const add =
        /^ALTER\s+TABLE\s+([a-z_][a-z0-9_]*)\s+ADD\s+COLUMN\s+(.*?);\s*(?:--(.*))?$/i.exec(t);
      if (add) {
        const col = columnOf(add[2]!, (add[3] ?? "").trim());
        if (col) schema.get(add[1]!.toLowerCase())?.set(col.name, col);
        continue;
      }
      const drop = /^ALTER\s+TABLE\s+([a-z_][a-z0-9_]*)\s+DROP\s+COLUMN\s+([a-z_][a-z0-9_]*)/i.exec(
        t,
      );
      if (drop) {
        schema.get(drop[1]!.toLowerCase())?.delete(drop[2]!.toLowerCase());
        continue;
      }
      const dropTable = /^DROP\s+TABLE\s+(?:IF\s+EXISTS\s+)?([a-z_][a-z0-9_]*)/i.exec(t);
      if (dropTable) schema.delete(dropTable[1]!.toLowerCase());
    }
  }
  return schema;
}

/** Every export column's `from` that the schema does not hold (should be empty). */
export function missingSchemaColumns(schema: Schema, tables: readonly V1Table[]): string[] {
  return tables.flatMap((t) =>
    t.columns
      .filter((c) => {
        const [tab = "", col = ""] = c.from.split(".");
        return !schema.get(tab)?.has(col);
      })
      .map((c) => `${t.file}.${c.name} <- ${c.from}`),
  );
}

const md = (v: string) => v.replace(/\|/g, "\\|").replace(/\s+/g, " ").trim();

/** Provenance columns, shown once for every file. */
export const PROVENANCE_COLUMNS = ["id", "source", "source_url", "sha256", "bytes", "fetched_at"];

/** What the dictionary says about names in platform text, by the setting in screen-mode.ts. */
const TEXT_AS_PUBLISHED = [
  "- Agenda item titles, sections, actions, motions, file numbers and meeting names are the words",
  "  the government published, unchanged. They can name people, as the public record does. A name",
  `  removed because that person asked reads ${TAKEDOWN_MASK}.`,
];
const NAMES_MASKED = [
  "- Agenda item titles, sections, actions, motions, file numbers and meeting names are the words",
  "  the government published, with a likely private person's name replaced by",
  `  ${NAME_MASK} (rules ${NAME_SCREEN_VERSION}), a phone, email or street address beside that name`,
  `  by ${CONTACT_MASK} or ${ADDRESS_MASK}, and a licence plate by ${PLATE_MASK}. No title is`,
  "  withheld whole. Rules find the names and miss many, most",
  "  often on code enforcement and tax appeal dockets, and they also mask some words that are not",
  "  a private name (counts: docs/benchmarks).",
  `  A name removed because that person asked reads ${TAKEDOWN_MASK}.`,
];

/** The data dictionary (release/v1/DATA-DICTIONARY.md), generated from code and migrations. */
export function renderDataDictionary(schema: Schema): string {
  const tables = [V1_DIRECTORY, ...V1_TABLES];
  const missing = missingSchemaColumns(schema, tables);
  if (missing.length) throw new V1ExportError(`columns not in the schema: ${missing.join("; ")}`);
  const out: string[] = [
    "<!-- Generated by projects/gap-map/scripts/release-v1-docs.mjs from core/src/release-v1.ts",
    "     and projects/gap-map/migrations/*.sql. Do not edit by hand; a test fails if it drifts. -->",
    "",
    "# Open Data Works v1: data dictionary",
    "",
    "Every file is UTF-8 CSV (RFC 4180, CRLF, empty cell = null) with a typed",
    "Parquet twin of the same rows. Column types: `string`, `integer` (32 bits), `bigint` (a whole",
    "number of up to 64 bits) or `number` (with decimals); dates are `YYYY-MM-DD`",
    "local to the government unless the column says otherwise, timestamps ISO 8601 UTC.",
    "",
    "## Files",
    "",
    "| File | What | Which rows |",
    "| ---- | ---- | ---- |",
    ...tables.map((t) => `| \`${t.file}.csv\` | ${md(t.what)} | ${md(t.gate)} |`),
    "",
    "Keys: `government_id` is the Census of Governments id in every file. `meeting_id` in",
    "`odw-agenda-items`, `odw-votes`, `odw-meeting-documents` and `odw-item-attachments` points at",
    "`odw-meetings`; `item_id` in `odw-votes` and `odw-item-attachments` points at `odw-agenda-items`;",
    "`official_id` in `odw-official-terms` and `odw-votes` points at `odw-officials`.",
    "",
    "## Provenance",
    "",
    "Every row of the meetings index carries `snapshot_id`: the raw source file it was read from,",
    "stored byte for byte and registered in `source_snapshots` before it was parsed",
    "(`.claude/rules/sources.md`). The `receipt` column is the path of the row's public receipt page,",
    "which shows that stored copy and the checks the row passed. The directory's website traces to the",
    "accepted `website_candidates` row and its source. `source_snapshots` columns:",
    "",
    "| Column | Type | Note |",
    "| ------ | ---- | ---- |",
    ...PROVENANCE_COLUMNS.map((c) => {
      const col = schema.get("source_snapshots")?.get(c);
      return `| \`${c}\` | ${col?.type ?? "?"} | ${md(col?.comment ?? "")} |`;
    }),
    "",
  ];
  for (const t of tables) {
    out.push(
      `## \`${t.file}\``,
      "",
      md(t.what),
      "",
      `**Which rows:** ${md(t.gate)}`,
      "",
      `**Left out:** ${md(t.omitted)}`,
      "",
      ...(t.caution
        ? ["**From the source:**", "", ...t.caution.map((c) => `- "${md(c)}"`), ""]
        : []),
      "| Column | Type | Source | Stored as | Note |",
      "| ------ | ---- | ------ | --------- | ---- |",
    );
    for (const c of t.columns) {
      const [tab = "", name = ""] = c.from.split(".");
      const col = c.storedAs === undefined ? schema.get(tab)?.get(name) : undefined;
      const stored =
        c.storedAs ??
        (col
          ? `${col.type}${col.notNull ? " NOT NULL" : ""}${col.references ? ` → ${col.references}` : ""}`
          : "");
      const note = [c.derived, col?.comment].filter((x): x is string => !!x).join(". ");
      out.push(`| \`${c.name}\` | ${c.type} | \`${c.from}\` | ${stored} | ${md(note)} |`);
    }
    out.push("");
  }
  return `${out.join("\n").trimEnd()}\n`;
}

// ---------------------------------------------------------------------------------------------
// Trust page: accuracy numbers read from docs/benchmarks/*.json, never typed by hand.

/** One hand-checked accuracy result (a docs/benchmarks/*.json with `"kind": "accuracy"`). */
export interface AccuracyBenchmark {
  kind: "accuracy";
  dataset: "directory" | "meetings" | "agenda_items" | "votes" | "town_numbers";
  scope: string;
  measure: string;
  sample: string;
  checked_on: string;
  drawn: number;
  judged: number;
  correct: number;
  /** The release bar (0..1), or null for a spot check: shown with its interval, never gated. */
  bar: number | null;
  /** For a spot check: the bar a later, larger sample will be gated against. */
  intended_bar?: number;
  method: string;
  source: string;
  /** Superseded by a later check of the same scope: listed, not headlined. */
  superseded_by?: string;
  notes?: string;
}

export function isAccuracyBenchmark(v: unknown): v is AccuracyBenchmark {
  if (typeof v !== "object" || v === null) return false;
  const b = v as Record<string, unknown>;
  const n = (k: string) => typeof b[k] === "number" && Number.isInteger(b[k]) && b[k] >= 0;
  const t = (k: string) => typeof b[k] === "string" && b[k] !== "";
  return (
    b["kind"] === "accuracy" &&
    typeof b["dataset"] === "string" &&
    Object.hasOwn(DATASET_TITLES, b["dataset"]) &&
    ["scope", "measure", "sample", "checked_on", "method", "source"].every(t) &&
    ["drawn", "judged", "correct"].every(n) &&
    (b["correct"] as number) <= (b["judged"] as number) &&
    (b["judged"] as number) <= (b["drawn"] as number) &&
    (typeof b["bar"] === "number" || b["bar"] === null) &&
    (b["intended_bar"] === undefined || typeof b["intended_bar"] === "number")
  );
}

const num = (v: unknown): number | null =>
  typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : null;
/** A string or number as text; anything else (missing, an object) as the fallback. */
const scalar = (v: unknown, fallback: string): string =>
  typeof v === "string" || typeof v === "number" ? String(v) : fallback;
const obj = (v: unknown): Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

/**
 * The accuracy results a benchmark file holds: an `"kind": "accuracy"` file is one result; the
 * directory benchmark (`"benchmark": "directory-v1"`, scripts/directory-benchmark.mjs) holds two,
 * its website hand check and its confirmed-none check, read from its own summary counts (each may
 * carry `superseded_by`, set when a later check replaced it). Anything
 * else holds none. Every result is validated (isAccuracyBenchmark) before it is shown.
 */
export function accuracyBenchmarksOf(json: unknown): AccuracyBenchmark[] {
  if (isAccuracyBenchmark(json)) return [json];
  const d = obj(json);
  if (d["benchmark"] !== "directory-v1" || typeof d["date"] !== "string") return [];
  const date = d["date"];
  const method = obj(d["method"]);
  const how =
    `Seeded draw (${scalar(method["prng"], "seeded")}), stratified by government type and ` +
    `population; each site fetched with ${scalar(method["fetch"], "check-fetch.mjs")}. ` +
    "Unreadable sites are not judged.";
  const out: AccuracyBenchmark[] = [];
  const acc = obj(d["accuracy"]);
  const a = obj(acc["summary"]);
  const n = num(acc["n"]);
  const judged = num(a["judged"]);
  const pass = num(a["pass"]);
  if (n !== null && judged !== null && pass !== null) {
    const extra = [
      typeof a["worst_case_pct"] === "number"
        ? `If every unreadable site were wrong, accuracy would be ${a["worst_case_pct"]}%.`
        : "",
      typeof a["stratum_weighted_by_population_pct"] === "number"
        ? `Weighted by stratum population: ${a["stratum_weighted_by_population_pct"]}%.`
        : "",
    ].filter((x) => x !== "");
    out.push({
      kind: "accuracy",
      dataset: "directory",
      scope: "Official website (odw-governments website_url), v1 directory audit",
      measure: "The URL is the government's official website",
      sample: `directory-v1 seed ${scalar(acc["seed"], "?")}`,
      checked_on: date,
      drawn: n,
      judged,
      correct: pass,
      bar: 0.97,
      method: how,
      source: `accuracy.summary of the directory-v1 benchmark (${scalar(method["script"], "")})`,
      // A later re-check of the same question replaces this one as the headline result.
      ...(typeof acc["superseded_by"] === "string" && acc["superseded_by"] !== ""
        ? { superseded_by: acc["superseded_by"] }
        : {}),
      ...(extra.length ? { notes: extra.join(" ") } : {}),
    });
  }
  const none = obj(d["confirmed_none"]);
  const c = obj(none["summary"]);
  const holds = num(c["holds"]);
  const fails = num(c["fails"]);
  const m = num(none["n"]);
  if (m !== null && holds !== null && fails !== null) {
    out.push({
      kind: "accuracy",
      dataset: "directory",
      scope: "No website (website_status confirmed_none), v1 directory audit",
      measure: "The government has no official website",
      sample: `directory-v1 confirmed_none seed ${scalar(none["seed"], "?")}`,
      checked_on: date,
      drawn: m,
      judged: holds + fails,
      correct: holds,
      // 30 rows cannot prove 97% (even 30/30 has a lower bound under it): a spot check, not gated.
      bar: null,
      intended_bar: 0.97,
      method:
        "Seeded draw of confirmed_none governments; each searched again on the web for an official site.",
      source: "confirmed_none.summary of the directory-v1 benchmark",
      // A later, larger check of the same question can fold this one in (none-check files).
      ...(typeof none["superseded_by"] === "string" && none["superseded_by"] !== ""
        ? { superseded_by: none["superseded_by"] }
        : {}),
    });
  }
  return out.filter(isAccuracyBenchmark);
}

const DATASET_TITLES: Record<AccuracyBenchmark["dataset"], string> = {
  directory: "Website directory",
  meetings: "Meetings",
  agenda_items: "Agenda items",
  votes: "Roll-call votes",
  town_numbers: "Town page numbers",
};

/**
 * The fewest judged rows a gated result needs before it can pass or be called beta (the gate is
 * the bar on at least this many judged values). Fewer is reported as too few, unless the point
 * estimate is already below the bar.
 */
export const ACCURACY_MIN_JUDGED = 60;

function verdict(b: AccuracyBenchmark): string {
  const ci = wilson(b.correct, b.judged);
  if (b.bar === null) return "spot check, not gated";
  const bar = b.bar * 100;
  if (!ci) return "not judged";
  if ((b.correct / b.judged) * 100 < bar) return "**below the bar**";
  if (b.judged < ACCURACY_MIN_JUDGED) return `too few judged (< ${ACCURACY_MIN_JUDGED})`;
  if (ci.low >= bar) return "passes (lower bound at or above the bar)";
  return "point passes, lower bound below the bar";
}

const pct1 = (k: number, n: number) => `${(Math.round((k / n) * 1000) / 10).toFixed(1)}%`;
/** An interval bound as the audits print it: one decimal, except a bare 0 or 100. */
const bound = (x: number) => (x === 0 || x === 100 ? String(x) : x.toFixed(1));

/** The directory's coverage as the export manifest records it (release-export.ts). */
export interface TrustDirectoryCoverage {
  /** The ruling-v2 split on all governments; absent in manifests written before it. */
  answered_by_count?: AnswerSplit;
  answered_by_population?: AnswerSplit;
  governments: number;
  active: number;
  resolved: number;
  resolved_share_by_count: number | null;
  population_active: number;
  population_resolved: number;
  resolved_share_by_population: number | null;
}

/** One decimal; a share below 100% never reads as 100.0% (it shows 99.9%). */
const pct = (share: number | null): string => {
  if (share === null) return "n/a";
  const x = Math.round(share * 1000) / 10;
  return (share < 1 && x >= 100 ? 99.9 : x).toFixed(1) + "%";
};

/** The "Coverage" bullet: the directory's numbers when the manifest has them, else a pointer. */
function coverageLines(d: TrustDirectoryCoverage | undefined): string[] {
  if (!d) {
    return [
      "- **Coverage** (how many governments and people each file reaches) is counted in the export's",
      "  manifest, not here; a share is only meaningful next to the release it describes.",
    ];
  }
  if (d.answered_by_count && d.answered_by_population) {
    const web = d.answered_by_count.counts.website;
    return [
      `- **Coverage of the website directory** (\`odw-governments\`, from the export's manifest), on one`,
      `  base, every government in the file: ${headlineText(d.answered_by_count)}`,
      `  By population (each government's own, summed and overlapping): ${headlineText(d.answered_by_population, "people")}`,
      `- **Coverage of the later layers** (essentials columns and the meetings-index files) is measured`,
      `  against the ${web.toLocaleString("en-US")} governments with a website, with the all-governments share beside it;`,
      "  each table's government count is in the manifest.",
    ];
  }
  return [
    `- **Coverage of the website directory** (\`odw-governments\`, from the export's manifest): ${d.governments.toLocaleString("en-US")}`,
    `  governments, ${d.active.toLocaleString("en-US")} active. A government is *resolved* when its website is found or confirmed`,
    `  to have none: ${d.resolved.toLocaleString("en-US")} of ${d.active.toLocaleString("en-US")} (${pct(d.resolved_share_by_count)}) by count and`,
    `  ${d.population_resolved.toLocaleString("en-US")} of ${d.population_active.toLocaleString("en-US")} (${pct(d.resolved_share_by_population)}) by population: the summed population of each government`,
    "  (overlapping: a city's residents also count in their county, so the total exceeds the U.S. population).",
    "  Coverage of the meetings-index files is each table's government count in the manifest; a share is",
    "  only meaningful next to the release it describes.",
  ];
}

/**
 * The trust page (release/v1/TRUST.md). `benchmarks` are the files of docs/benchmarks (name and
 * parsed JSON); files that are not accuracy benchmarks are skipped. Datasets with no benchmark
 * are named as not checked yet. `directory` is the website directory's coverage from the export
 * manifest (manifest-v1.json); without it the page points to the manifest.
 */
export function renderTrustPage(
  benchmarks: readonly { file: string; json: unknown }[],
  directory?: TrustDirectoryCoverage,
): string {
  const acc = benchmarks
    .flatMap((f) => accuracyBenchmarksOf(f.json).map((b) => ({ file: f.file, b })))
    .sort((x, y) => x.file.localeCompare(y.file));
  const out: string[] = [
    "<!-- Generated by projects/gap-map/scripts/release-v1-docs.mjs from docs/benchmarks/*.json and",
    "     the directory coverage in release/v1/manifest-v1.json. Do not edit the numbers by hand;",
    "     change the benchmark file or re-export, and regenerate. -->",
    "",
    "# How much to trust Open Data Works v1",
    "",
    "Every accuracy number below comes from a seeded random sample of stored rows, each",
    "compared with an official source (the government's page, the posted document, or the",
    "platform's own record); each check's method below says which. Accuracy is correct / judged",
    "(rows that could not be judged are left out and counted separately), with a 95% Wilson score",
    "interval. Each row shows its bar (95%; 97% for websites); a result needs at least",
    `${ACCURACY_MIN_JUDGED} judged rows to pass, and with fewer it is marked too few judged unless it is already below.`,
    "",
    "## Accuracy",
    "",
    "| Dataset | Scope | Measured | Correct / judged | Accuracy | 95% CI | Not judged | Bar | Against the bar | Checked |",
    "| ------- | ----- | -------- | ---------------: | -------: | ------ | ---------: | --: | --------------- | ------- |",
  ];
  const current = acc.filter(({ b }) => !b.superseded_by);
  for (const { file, b } of current) {
    const ci = wilson(b.correct, b.judged);
    out.push(
      `| ${DATASET_TITLES[b.dataset]} | ${md(b.scope)} | ${md(b.measure)} | ${b.correct} / ${b.judged} | ` +
        `${b.judged ? pct1(b.correct, b.judged) : "-"} | ${ci ? `${bound(ci.low)}–${bound(ci.high)}` : "-"} | ` +
        `${b.drawn - b.judged} | ${b.bar === null ? "-" : `${Math.round(b.bar * 100)}%`} | ${verdict(b)} | ` +
        `[${b.checked_on}](../../docs/benchmarks/${file}) |`,
    );
  }
  const unchecked = (Object.keys(DATASET_TITLES) as AccuracyBenchmark["dataset"][]).filter(
    (d) => !current.some(({ b }) => b.dataset === d),
  );
  out.push("", "## Not checked yet", "");
  if (unchecked.length === 0) out.push("Every v1 dataset has at least one check above.");
  for (const d of unchecked)
    out.push(`- **${DATASET_TITLES[d]}**: no check in docs/benchmarks yet.`);
  for (const { b } of current) {
    if (b.bar !== null) continue;
    const perfect = wilson(b.drawn, b.drawn);
    const target =
      b.intended_bar === undefined ? "the bar" : `${Math.round(b.intended_bar * 100)}%`;
    out.push(
      `- **${DATASET_TITLES[b.dataset]}, ${md(b.scope)}**: a spot check of ${b.drawn} rows, shown ` +
        `with its interval but not gated. Even ${b.drawn} / ${b.drawn} correct would have a lower ` +
        `bound of ${perfect ? bound(perfect.low) : "?"}%, so a larger sample is needed before it is ` +
        `gated against ${target}.`,
    );
  }
  out.push(
    "- **CivicClerk agenda items whose meeting does not match its agenda as a whole**: the CivicClerk",
    "  item and vote checks above were drawn from meetings that match. The files now hold the others",
    "  too, each with an `agenda_check` label; a first check of 160 of them asked only whether they",
    "  are on the printed agenda (156 are).",
    `- **AgendaCenter agenda items** (\`agenda_check\` is \`read_from_pdf\`): read from agenda PDFs by our`,
    `  own rules, and not in the table above. In a blind check of ${AGENDA_PDF_CHECK.checkedOn},`,
    `  ${AGENDA_PDF_CHECK.itemsRight} of ${AGENDA_PDF_CHECK.items} items were right and ${AGENDA_PDF_CHECK.agendasComplete} of ${AGENDA_PDF_CHECK.agendas} agendas missed no item of business`,
    `  ([check](../../${AGENDA_PDF_CHECK.source})). The agenda may list more than we could read.`,
    `  ${AGENDA_PDF_FAULT_NOTE}.`,
    "- **Fields no check has covered**: agenda item section headings on the vendor-platform check,",
    "  CivicClerk item outcomes apart from the votes sample, eScribe agenda links (they answer 403",
    "  to our crawler), meeting `title` and `meeting_type`, `matter_*`, `item_type` and `topic`.",
    ...coverageLines(directory),
    "",
    "## Methods and samples",
    "",
  );
  for (const { file, b } of acc) {
    out.push(
      `### ${DATASET_TITLES[b.dataset]}: ${md(b.scope)}${b.superseded_by ? " (superseded)" : ""}`,
      "",
      `- Sample \`${b.sample}\`: ${b.drawn} rows drawn, ${b.judged} judged, ${b.correct} correct (${b.checked_on}).`,
      `- Method: ${md(b.method)}`,
      `- Source of these numbers: ${md(b.source)} ([${file}](../../docs/benchmarks/${file}))`,
      ...(b.superseded_by ? [`- Superseded by: ${md(b.superseded_by)}`] : []),
      ...(b.notes ? [`- Notes: ${md(b.notes)}`] : []),
      "",
    );
  }
  out.push(
    "## Known gaps",
    "",
    "- Samples are small (about 100 rows per stratum), so the intervals are wide; a point estimate",
    "  above 95% with a lower bound below it is not proof the bar is met.",
    "- Each check measures the fields named in its row; other columns of the same file are not",
    "  covered by it.",
    "- Platform rows (agenda items, Legistar votes) were checked against the platform's own record",
    "  (its web API or portal), not the printed minutes; a platform that disagrees with its own",
    "  minutes is not caught.",
    "- Meetings read from governments' own pages are kept while their page's latest stored copy",
    "  is extracted; the gate does not yet re-check that the page is still the government's",
    "  confirmed meetings location.",
    ...(SCREEN_MODE === "full" ? TEXT_AS_PUBLISHED : NAMES_MASKED),
    "- Data goes stale: a meeting's outcome, links and a government's website change after the",
    "  export date. Every row names the stored copy it was read from (`snapshot_id`).",
    "- The bus factor is 1: one maintainer, with AI assistance.",
    "",
  );
  return `${out.join("\n").trimEnd()}\n`;
}

// ---------------------------------------------------------------------------------------------
// D1 reads behind GET /admin/export-v1/page and /count (read-only).

export interface V1Page {
  table: V1SqlTableName;
  rows: V1Row[];
  /** Pass as `after` for the next page; null when this page was the last. */
  next_after: number | null;
}

/** Where the platform text in a table's rows is stored, by the exported column of the same name. */
const STORED_TEXT: Partial<
  Record<V1SqlTableName, { from: string; id: string; columns: readonly string[] }>
> = {
  meetings: { from: "meetings", id: "meeting_id", columns: ["body", "title"] },
  agenda_items: {
    from: "agenda_items",
    id: "item_id",
    columns: ["section", "title", "matter_file", "action"],
  },
  agenda_item_votes: { from: "agenda_item_votes", id: "vote_id", columns: ["motion"] },
  meeting_documents: { from: "meeting_documents", id: "document_id", columns: ["label"] },
  agenda_item_attachments: {
    from: "agenda_item_attachments",
    id: "attachment_id",
    columns: ["label"],
  },
};
/** Our masks, and the one retired before "full" existed. A removal on request is not among them. */
export const OWN_MASKS: readonly string[] = [
  NAME_MASK,
  CONTACT_MASK,
  PLATE_MASK,
  ADDRESS_MASK,
  TITLE_UNDER_REVIEW,
  "[case title withheld]",
];

const masksIn = (v: unknown) =>
  typeof v === "string" ? OWN_MASKS.filter((m) => v.includes(m)) : [];
/** Whether a shown text holds a mask of ours that its stored original does not. */
const masked = (shown: unknown, original: unknown): boolean =>
  masksIn(shown).some((m) => !masksIn(original).includes(m));

function throwOwnMasks(table: string, id: string, ours: readonly unknown[]): void {
  if (ours.length > 0)
    throw new V1ExportError(
      `${table}: ${ours.length} rows hold a mask of ours that the government did not print (${id} ${ours.slice(0, 5).join(", ")})`,
    );
}

/**
 * refuseOwnMasks for a file's own-website meetings; `items` are what the rows were shaped from and
 * carry the stored board and link text.
 */
export function refuseOwnPageMasks(
  items: readonly { id: number; body: string | null; title: string | null }[],
  rows: readonly V1Row[],
): void {
  if (SCREEN_MODE !== "full") return;
  const originals = new Map<V1Value | undefined, (typeof items)[number]>(
    items.map((i) => [i.id, i]),
  );
  const ours = rows.filter((r) => {
    const original = originals.get(r["extraction_id"]);
    return masked(r["body"], original?.body) || masked(r["page_title"], original?.title);
  });
  throwOwnMasks(
    "meeting_pages",
    "extraction_id",
    ours.map((r) => r["extraction_id"]),
  );
}

/**
 * While text is shown as published, refuses rows that hold a mask of ours: public record hidden by
 * mistake. A government may print the same words itself, so a row counts only when its stored
 * original does not hold them. Reads D1 for the rows with a mask only; the error names rows, never
 * their text.
 */
export async function refuseOwnMasks(
  db: D1Database,
  table: V1SqlTableName,
  rows: readonly V1Row[],
): Promise<void> {
  const stored = STORED_TEXT[table];
  if (SCREEN_MODE !== "full" || !stored) return;
  const hits = rows.filter((r) => stored.columns.some((c) => masksIn(r[c]).length > 0));
  const ours: V1Value[] = [];
  for (let i = 0; i < hits.length; i += 100) {
    const some = hits.slice(i, i + 100);
    const { results } = await db
      .prepare(
        `SELECT id, ${stored.columns.join(", ")} FROM ${stored.from}
         WHERE id IN (${some.map(() => "?").join(", ")})`,
      )
      .bind(...some.map((r) => r[stored.id]))
      .all<Record<string, unknown>>();
    const originals = new Map(results.map((o) => [o["id"], o]));
    for (const r of some) {
      const original = originals.get(r[stored.id]);
      if (stored.columns.some((c) => masked(r[c], original?.[c]))) ours.push(r[stored.id] ?? null);
    }
  }
  throwOwnMasks(table, stored.id, ours);
}

/** One keyset page of a SQL-gated v1 table, shaped and checked. */
export async function v1ExportPage(
  db: D1Database,
  table: V1SqlTableName,
  after: number,
  limit: number,
): Promise<V1Page> {
  const spec = V1_SQL_TABLES.find((t) => t.name === table);
  if (!spec) throw new V1ExportError(`not a v1 SQL table: ${String(table)}`);
  const n = Math.min(Math.max(Math.trunc(limit), 1), V1_PAGE_MAX);
  const { results } = await db
    .prepare(v1PageSql(table))
    .bind(after, n)
    .all<Record<string, unknown>>();
  const key = spec.columns[0]!.name;
  const rows = results.map((r) =>
    shapeV1Row(spec, screenV1Row(table, r), `${table} ${String(r[key])}`),
  );
  await refuseOwnMasks(db, table, rows);
  // A table whose key is not an exported column pages on the selected `cursor`.
  const last = sqlOf(table).cursor ? Number(results.at(-1)?.["cursor"]) : rows.at(-1)?.[key];
  return {
    table,
    rows,
    next_after: rows.length === n && typeof last === "number" && !Number.isNaN(last) ? last : null,
  };
}

export interface V1Count {
  table: V1SqlTableName;
  rows: number;
  governments: number;
  /** The first V1_SAMPLE_ROWS rows, for a size estimate (estimateCsvBytes). */
  sample: V1Row[];
}

/** How many rows pass the gate, in how many governments, plus a sample of rows. */
export async function v1ExportCount(db: D1Database, table: V1SqlTableName): Promise<V1Count> {
  const count = await db.prepare(v1CountSql(table)).first<Record<string, unknown>>();
  const page = await v1ExportPage(db, table, 0, V1_SAMPLE_ROWS);
  return {
    table,
    rows: Number(count?.["n"] ?? 0),
    governments: Number(count?.["governments"] ?? 0),
    sample: page.rows,
  };
}
