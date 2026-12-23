/**
 * Officials as published (Desk ruling odw-show-and-label-2026-12-23): every person we hold in an
 * office of a government, with the office, the board, the term as the source states it, where it
 * was read and when. Nothing is left out for being unchecked; it is labelled instead:
 *
 *   current   the term had started and had not ended (a listing on the government's own page counts)
 *   past      the stated end date has passed
 *   upcoming  the stated start date has not come yet
 *   not_stated  the person is named in recorded votes and no source we read states an office
 *
 * One group is counted instead of named: NAME_YOUTH_COUNCIL_MEMBERS.
 *
 * The tables hold no address, phone or email (official-terms.ts refuses them), so none can appear.
 * To take a name down on request, set officials.status to `retired` on every spelling of it in that
 * government: no loader changes it back, and the person leaves the page, the next officials files
 * and the links from votes. The votes themselves still carry the name. A platform that starts
 * printing the name another way adds a new row, so look again after a load. Dated builds already
 * published stay until NIGHTLY_KEEP newer ones replace them.
 * @module
 */
import { LEGISTAR_ROSTER_FIELDS } from "./official-terms.js";
import { day, type Row } from "./profile-section.js";

export const OFFICIAL_TERM_STATES = ["current", "past", "upcoming", "not_stated"] as const;
export type OfficialTermState = (typeof OFFICIAL_TERM_STATES)[number];

/** Where a term was read, in words (official_terms.source; `votes` = no term, named in votes). */
export const OFFICIAL_SOURCE_LABELS: Readonly<Record<string, string>> = {
  legistar_officerecords: "Legistar office records",
  roster_page: "the government's own roster page",
  election_results: "election results",
  votes: "recorded votes",
};

/**
 * One switch: are people who sit only on a youth or student council named? They may be under 18.
 * While it is false they are counted on the page and left out of the officials files. Changing it
 * changes which rows are exported, so bump NIGHTLY_EXPORT_RULES.officials and .meetings with it.
 */
export const NAME_YOUTH_COUNCIL_MEMBERS: boolean = false;

const notYouthBoard = (t: string) =>
  `NOT (COALESCE(${t}.body, '') LIKE '%youth%' OR COALESCE(${t}.body, '') LIKE '%student%')`;

/** A seat on some other board, or no stated seat at all (known only from recorded votes). */
const notYouthOnlySql = (o: string) =>
  `(EXISTS (SELECT 1 FROM official_terms yt WHERE yt.official_id = ${o}.id AND ${notYouthBoard("yt")})
    OR NOT EXISTS (SELECT 1 FROM official_terms yn WHERE yn.official_id = ${o}.id))`;

/** The SQL behind "this person is named", for the alias of `officials`. */
export const officialPublishedSql = (o: string): string =>
  `${o}.status <> 'retired'${NAME_YOUTH_COUNCIL_MEMBERS ? "" : ` AND ${notYouthOnlySql(o)}`}`;

/** ?1 = government id. People left out for sitting only on a youth or student council. */
export const YOUTH_NOT_NAMED_SQL = `SELECT COUNT(*) n FROM officials o
  WHERE o.government_id = ?1 AND o.status <> 'retired'
    AND ${NAME_YOUTH_COUNCIL_MEMBERS ? "0" : `NOT ${notYouthOnlySql("o")}`}`;

/** What the page says about them, or null when there are none. */
export const youthNotNamedNote = (n: number): string | null =>
  n > 0
    ? `${n.toLocaleString("en-US")} youth or student council ${n === 1 ? "member" : "members"} not named: they may be under 18.`
    : null;

/**
 * The published person a roll-call name links to, for the aliases of agenda_item_votes and
 * agenda_items: one name in one government on one platform site (official_vote_names).
 */
export const voteOfficialSql = (v: string, i: string): string => `(SELECT vo.id
     FROM meetings vm JOIN meeting_sources vs ON vs.id = vm.meeting_source_id
     JOIN official_vote_names vn ON vn.government_id = ${i}.government_id
       AND vn.platform = vs.platform AND vn.tenant = vs.tenant AND vn.person_name = ${v}.person_name
     JOIN officials vo ON vo.id = vn.official_id AND ${officialPublishedSql("vo")}
     WHERE vm.id = ${i}.meeting_id)`;

const LEGISTAR_RECORD_RE = /^(https:\/\/webapi\.legistar\.com\/v1\/[^/?#]+\/officerecords)\/(\d+)$/;

/**
 * The link we publish for a term. A Legistar record on its own address can carry the person's
 * email, so the published link asks for that one record with only the fields we read.
 */
export function officialSourceUrl(url: string | null): string | null {
  const m = url === null ? null : LEGISTAR_RECORD_RE.exec(url);
  return m
    ? `${m[1]}?$filter=OfficeRecordId%20eq%20${m[2]}&$select=${LEGISTAR_ROSTER_FIELDS.officerecords.join(",")}`
    : url;
}

/** What a term was on `on` (YYYY-MM-DD). `hasTerm` false: no source states an office. */
export function officialTermState(
  t: { start: string | null; end: string | null; hasTerm: boolean },
  on: string,
): OfficialTermState {
  if (!t.hasTerm) return "not_stated";
  if (t.end !== null && t.end < on) return "past";
  if (t.start !== null && t.start > on) return "upcoming";
  return "current";
}

/** Rows read for one page. The largest government holds 538 terms (2026-12-23). */
export const OFFICIAL_ROWS_MAX = 5000;

/** ?1 = government id. One row per stated term, and one for a person with none. */
export const GOVERNMENT_OFFICIALS_SQL = `SELECT o.id official_id, o.display_name name, t.id term_id,
         t.office_title, t.body, t.body_kind, t.start_date, t.end_date,
         COALESCE(t.source, 'votes') source, t.source_url,
         COALESCE(ss.fetched_at, t.updated_at) read_at
  FROM officials o LEFT JOIN official_terms t ON t.official_id = o.id
  LEFT JOIN source_snapshots ss ON ss.id = t.snapshot_id
  WHERE o.government_id = ?1 AND ${officialPublishedSql("o")}
  ORDER BY o.id, t.id LIMIT ${OFFICIAL_ROWS_MAX}`;

export interface StoredOfficial {
  official_id: number;
  name: string;
  term_id: number | null;
  office_title: string | null;
  body: string | null;
  body_kind: string | null;
  start_date: string | null;
  end_date: string | null;
  source: string;
  source_url: string | null;
  read_at: string | null;
}

const STATE_ORDER: Record<OfficialTermState, number> = {
  current: 0,
  upcoming: 1,
  past: 2,
  not_stated: 3,
};

/**
 * The page's rows: current terms first, the governing body's before other boards', then by board
 * and name; past terms newest first; people known only from votes last.
 */
export function officialRows(stored: readonly StoredOfficial[], today: string): Row[] {
  const of = (o: StoredOfficial) =>
    officialTermState({ start: o.start_date, end: o.end_date, hasTerm: o.term_id !== null }, today);
  const text = (a: string | null, b: string | null) => (a ?? "").localeCompare(b ?? "", "en");
  return stored
    .map((o) => ({ o, state: of(o) }))
    .sort(
      (a, b) =>
        STATE_ORDER[a.state] - STATE_ORDER[b.state] ||
        (a.state === "past" ? text(b.o.end_date, a.o.end_date) : 0) ||
        Number(b.o.body_kind === "governing") - Number(a.o.body_kind === "governing") ||
        text(a.o.body, b.o.body) ||
        text(a.o.name, b.o.name),
    )
    .map(({ o, state }) => ({
      name: o.name,
      office_title: o.office_title,
      body: o.body,
      governing_body: o.body_kind === "governing" ? "yes" : null,
      term: state,
      start_date: o.start_date,
      end_date: o.end_date,
      source: OFFICIAL_SOURCE_LABELS[o.source] ?? o.source,
      source_url: officialSourceUrl(o.source_url),
      read: day(o.read_at),
      official_id: o.official_id,
    }));
}

/** The section's source line: each source once, in words. */
export function officialSources(rows: readonly Row[]): string {
  const s = [...new Set(rows.map((r) => String(r["source"])))].join(", ");
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : "Office records";
}
