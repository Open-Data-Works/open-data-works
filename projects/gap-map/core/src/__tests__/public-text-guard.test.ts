import { beforeAll, describe, expect, it } from "vitest";
import {
  FACT_KINDS,
  NAME_SCREEN_VERSION,
  V1_MEETING_PAGES,
  agendaItemReceipt,
  exportGovernment,
  findFacts,
  governmentMeetings,
  governmentProfile,
  meetingReceipt,
  v1ExportPage,
  voteReceipt,
} from "../index.js";
import { allTextSites, rawColumns, textSites, type RawUses } from "./public-text-sites.js";
import { migratedD1, seedGovernments } from "./sqlite-d1.js";

// Platform text (agenda titles, sections, actions, motions, meeting names) can name a private
// person, so no public page may print it raw. Two checks hold that:
//
//  1. TEXT_SITES lists every place in the source whose SQL reads such text, with the raw columns it
//     uses and how often. A new place, or one more raw use at a known one, fails until it is
//     entered here.
//  2. A place that feeds a public page names the read that carries it (`by`), and every such read
//     runs below on a database where an invented name sits in every one of those columns.
//
// When this fails on your change: read titles through publicTitleSql, other item text through
// screenItemText with itemTextRule, meeting names through screenMeetingName (or boardName in a
// fact). Then enter the site. `internal` is only for code whose output never reaches a public
// page, file or route, and says why.

const NAME = "Zquorvath"; // pr-gate: allow (invented name)
const PERSON = `Zelmira ${NAME}`;
/** In titles that are withheld or not screened yet: they must not print even when they name no one. */
const HIDDEN = "quarry pond";
/** On an ordinary, screened item: proves a read really printed rows. */
const SHOWN = "Adopt the leaf blower ordinance";

type Db = Awaited<ReturnType<typeof migratedD1>>["db"];
type Read = { run: (db: Db) => Promise<unknown>; shows: string };

const PUBLIC_READS: Record<string, Read> = {
  profile: { run: (db) => governmentProfile(db, "1", new Date()), shows: "Zoning Board" },
  meetings: { run: (db) => governmentMeetings(db, "1", new Date()), shows: "Zoning Board" },
  download: {
    run: async (db) => {
      const { unzipSync, strFromU8 } = await import("fflate");
      const files = unzipSync((await exportGovernment(db, "1"))!.zip);
      return Object.values(files).map((f) => strFromU8(f));
    },
    shows: "Zoning Board",
  },
  meetingReceipt: { run: (db) => meetingReceipt(db, 1), shows: "Zoning Board" },
  itemReceipts: {
    run: (db) => Promise.all([1, 2, 3].map((id) => agendaItemReceipt(db, id))),
    shows: SHOWN,
  },
  voteReceipts: {
    run: (db) => Promise.all([1, 2, 3, 6, 9].map((id) => voteReceipt(db, id))),
    shows: SHOWN,
  },
  exportedFiles: {
    run: (db) =>
      Promise.all(
        (["meetings", "agenda_items", "agenda_item_votes"] as const).map((t) =>
          v1ExportPage(db, t, 0, 100),
        ),
      ),
    shows: SHOWN,
  },
  facts: {
    run: async (db) => {
      const out = await findFacts(db, {
        asOf: "2026-12-05",
        kinds: FACT_KINDS.filter((k) => k.startsWith("agenda_")),
        thresholds: { agendaGovernments: 1, onlyOneMinStateGovernments: 1 },
        sleep: () => Promise.resolve(),
      });
      expect(out.errors).toEqual([]);
      return out;
    },
    shows: "leaf blower",
  },
};

type Site = { raw: RawUses } & ({ by: (keyof typeof PUBLIC_READS)[] } | { internal: string });
const LOADER = "loader: writes or compares stored rows, prints none";
const SCREEN = "the screen itself: its input, or a rule used inside a WHERE or CASE";
const COUNTS = "prints counts or a fixed search term, never the text";
const WHERE = "a filter or join condition, never selected";

const TEXT_SITES: Record<string, Site> = {
  // Compares a title with the misses a verdict names; it gives only an AGENDA_CHECKS label.
  "core/src/agenda-crosscheck.ts#agendaCheckSql": {
    raw: { title: 1 },
    by: ["exportedFiles", "itemReceipts"],
  },
  "core/src/agenda-crosscheck.ts#repeatedTenantTitles": { raw: { title: 3 }, internal: LOADER },
  "core/src/agenda-crosscheck.ts#recordAgendaCrosscheck": {
    raw: { section: 1, title: 1 },
    internal: LOADER,
  },
  "core/src/agenda-items.ts#upsertItems": {
    raw: { action: 3, matter_file: 3, outcome_raw: 3, section: 4, title: 3 },
    internal: LOADER,
  },
  "core/src/agenda-items.ts#voteStatements": { raw: { motion: 3 }, internal: LOADER },
  "core/src/agenda-items.ts#attachmentStatements": { raw: { label: 3 }, internal: LOADER },
  "core/src/agenda-items.ts#listPendingRollcalls": { raw: { outcome_raw: 2 }, internal: LOADER },
  "core/src/agenda-items.ts#backfillAgendaItems": {
    raw: { action: 1, matter_file: 1, outcome_raw: 2, section: 1, title: 1 },
    internal: LOADER,
  },
  "core/src/agenda-items.ts#agendaPlatformStatus": { raw: { matter_file: 1 }, internal: COUNTS },
  "core/src/agenda-items.ts#reshapeAgendaItems": {
    raw: { action: 1, label: 1, matter_file: 1, outcome_raw: 1, section: 1, title: 1 },
    internal: LOADER,
  },
  "core/src/case-screen.ts#caseBodySql": { raw: { body: 1, title: 1 }, internal: SCREEN },
  "core/src/check-harness.ts#checkSampleSql": {
    raw: { body: 3, outcome_raw: 1, section: 1, title: 2 },
    internal: "hand-check sheets from an /admin route; sheets stay out of git",
  },
  "core/src/data-wonder.ts#agendaTermCtes": { raw: { title: 3 }, internal: COUNTS },
  "core/src/data-wonder.ts#VOTE_SPLIT_SQL": { raw: { "*": 1 }, internal: COUNTS },
  "core/src/fact-finder.ts#AGENDA_HITS_SQL": { raw: { title: 4 }, by: ["facts"] },
  "core/src/fact-finder.ts#ownVoteSql": { raw: { action: 1, motion: 1 }, internal: WHERE },
  "core/src/fact-finder.ts#ODD_AGENDA_SQL": {
    raw: { action: 2, body: 1, title: 4 },
    by: ["facts"],
  },
  "core/src/fact-finder.ts#CLOSE_VOTE_SQL": {
    raw: { action: 1, body: 1, motion: 1, title: 2 },
    by: ["facts"],
  },
  "core/src/findings.ts#F5_ROLL_CALLS": { raw: { title: 1 }, internal: COUNTS },
  "core/src/findings.ts#CITY_COUNCIL_BODY": { raw: { body: 11 }, internal: WHERE },
  "core/src/findings.ts#FINDINGS": { raw: { motion: 3, title: 7 }, internal: COUNTS },
  "core/src/meetings-page.ts#insertRows": { raw: { body: 1, title: 1 }, internal: LOADER },
  "core/src/meetings-page.ts#listPageExtractions": {
    raw: { body: 1, title: 1 },
    internal:
      "shown through page-meeting-names.ts: as published, contacts masked (principal's ruling odw-show-and-label-2026-12-23)",
  },
  "core/src/meetings-stale.ts#governingStaleAggregateSql": {
    raw: { body: 3, title: 1 },
    internal: COUNTS,
  },
  "core/src/meetings.ts#recordMeetingSnapshot": { raw: { body: 4, title: 4 }, internal: LOADER },
  "core/src/meetings.ts#writeMeetingDepth": { raw: { label: 3 }, internal: LOADER },
  "core/src/meetings.ts#reshapeMeetings": { raw: { body: 3, title: 3 }, internal: LOADER },
  "core/src/name-screen-run.ts#ITEM_ROWS_SQL": {
    raw: { body: 1, section: 1, title: 2 },
    internal: SCREEN,
  },
  "core/src/name-screen-run.ts#screenRows": { raw: { section: 1, title: 1 }, internal: SCREEN },
  "core/src/official-verify.ts#verifyOfficials": {
    raw: { body: 1 },
    internal: "matches an official's board; /admin only",
  },
  "core/src/packet-minutes.ts#recordPacketMinutes": {
    raw: { body: 1, label: 1 },
    internal: "compares two meetings' boards; writes our own fixed label",
  },
  "core/src/public-site.ts#MEETINGS_FROM": { raw: { body: 2, title: 2 }, internal: WHERE },
  "core/src/public-site.ts#MEETING_COLUMNS": {
    raw: { body: 2, title: 2 },
    by: ["profile", "meetings", "download"],
  },
  "core/src/public-site.ts#MEETING_GROUPS_SQL": {
    raw: { body: 3, title: 2 },
    by: ["profile", "meetings", "download"],
  },
  "core/src/public-site.ts#governmentProfile": { raw: { body: 2, title: 1 }, by: ["profile"] },
  "core/src/public-title.ts#meetingNamesSql": { raw: { body: 1, title: 1 }, internal: SCREEN },
  // The board an official sits on (official_terms.body), as the office record names it.
  "core/src/officials-public.ts#GOVERNMENT_OFFICIALS_SQL": {
    raw: { body: 1 },
    by: ["profile", "download"],
  },
  "core/src/release-v1.ts#V1_MEETINGS": {
    raw: { body: 1, title: 1 },
    internal: "the column list; the rows come from V1_SQL",
  },
  "core/src/release-v1.ts#V1_SQL": {
    raw: { action: 1, body: 2, matter_file: 1, motion: 1, section: 2, title: 2 },
    by: ["exportedFiles"],
  },
  "core/src/trust.ts#MEETING_COLUMNS": {
    raw: { body: 1, title: 1 },
    by: ["meetingReceipt", "itemReceipts", "voteReceipts"],
  },
  "core/src/trust.ts#meetingReceipt": { raw: { label: 1 }, by: ["meetingReceipt"] },
  "core/src/trust.ts#ITEM_COLUMNS": {
    raw: { action: 1, matter_file: 1, outcome_raw: 1, section: 1 },
    by: ["itemReceipts", "voteReceipts"],
  },
  "core/src/trust.ts#voteReceipt": { raw: { motion: 1 }, by: ["voteReceipts"] },
};
/** `section` of a problem report is our own list of page sections, not an agenda's. */
const OTHER_TABLES = /^core\/src\/reports\.ts#/;

describe("every read of platform text is known", () => {
  const found = new Map([...allTextSites()].filter(([k]) => !OTHER_TABLES.test(k)));

  it("has an entry for each place, with exactly the raw columns it reads", () => {
    expect(Object.fromEntries(found)).toEqual(
      Object.fromEntries(Object.entries(TEXT_SITES).map(([k, s]) => [k, s.raw])),
    );
  });

  it("names a read that is run below for each public place, and runs none without one", () => {
    const used = Object.values(TEXT_SITES).flatMap((s) => ("by" in s ? s.by : []));
    expect([...new Set(used)].sort()).toEqual(Object.keys(PUBLIC_READS).sort());
  });
});

it("the page-extraction file shows its board and link text under their own names", () => {
  // Both go through page-meeting-names.ts (principal's ruling odw-show-and-label-2026-12-23).
  const names = V1_MEETING_PAGES.columns.map((c) => c.name);
  expect(names.filter((n) => /title|body|label/.test(n))).toEqual(["body", "page_title"]);
});

describe("the scanner", () => {
  const sites = (code: string) => Object.fromEntries(textSites("f.ts", code));

  it("sees a raw title and not one read through the helper", () => {
    expect(sites("const Q = `SELECT ${publicTitleSql('a')} AS t FROM agenda_items a`;")).toEqual(
      {},
    );
    // The case that slipped in twice: the screened title swapped for the raw one.
    const odd = (t: string) => rawColumns(`SELECT ${t}, lower(a.title) AS t FROM agenda_items a`);
    expect(odd("? AS title")).toEqual({ title: 1 });
    expect(odd("a.title")).toEqual({ title: 2 });
    expect(sites("const Q = `SELECT a.title FROM agenda_items a WHERE a.id > ${n}`;")).toEqual({
      "f.ts#Q": { title: 1 },
    });
  });

  it("sees a select list kept apart from its table, an unnamed route and SELECT *", () => {
    expect(sites('const COLS = "m.id m_id, m.body m_body";')).toEqual({ "f.ts#COLS": { body: 1 } });
    expect(
      sites('app.get("/x", (c) => c.env.DB.prepare("SELECT action FROM agenda_items"));'),
    ).toEqual({ "f.ts#/x": { action: 1 } });
    expect(sites('const Q = "SELECT * FROM meetings";')).toEqual({ "f.ts#Q": { "*": 1 } });
  });

  it("leaves out comments, quoted values, prose and page markup", () => {
    expect(rawColumns("SELECT id -- not the title\nFROM meetings WHERE kind = 'body'")).toEqual({});
    expect(rawColumns("the title of the section")).toEqual({});
    expect(rawColumns("<h1>See r.body for more</h1>")).toEqual({});
  });
});

describe("no public read prints a name a platform wrote", () => {
  let db: Db;

  beforeAll(async () => {
    const d1 = await migratedD1();
    db = d1.db;
    const run = (sql: string, ...p: unknown[]) => d1.sqlite.prepare(sql).all(...p);
    seedGovernments(d1.sqlite, [
      { id: "1", name: "City of One", state: "TX", status: "found", population: 9000 },
    ]);
    run("PRAGMA foreign_keys = OFF");
    run(`INSERT INTO source_snapshots (id, source, source_url, r2_key, sha256, bytes, fetched_at,
           row_count)
         VALUES (2, 'agenda_legistar', 'https://webapi.example/', 'k2', 'h2', 1, '2026-11-01', 1)`);
    run(`INSERT INTO website_candidates (id, government_id, url, source, found_at, verdict)
         VALUES (11, '1', 'https://one.example/', 'manual', '2026-10-01', 'accepted')`);
    run("UPDATE government_websites SET candidate_id = 11");
    run(`INSERT INTO essential_locations (id, government_id, website_candidate_id, category, url,
           host_kind, method, verdict, found_at)
         VALUES (101, '1', 11, 'meetings', 'https://m.example/', 'vendor', 'vendor_link',
           'confirmed', 'x')`);
    run(`INSERT INTO meeting_sources (id, government_id, website_candidate_id,
           essential_location_id, platform, tenant, portal_url, status, created_at)
         VALUES (1, '1', 11, 101, 'legistar', 'one', 'https://m.example/', 'active', 'x')`);
    // One held meeting and one ahead of today; both names carry a party.
    const meeting = (id: number, date: string) =>
      run(
        `INSERT INTO meetings (id, meeting_source_id, government_id, platform, vendor_event_id,
           body, title, meeting_date, snapshot_id, first_seen_at, updated_at)
         VALUES (?, 1, '1', 'legistar', ?, ?, ?, ?, 2, 'x', '2026-11-01')`,
        id,
        `e${id}`,
        `Zoning Board - ${PERSON}, 12 Elm Street`,
        `Appeal of ${PERSON}`,
        date,
      );
    meeting(1, "2026-10-13");
    const soon = new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10);
    meeting(2, soon);
    run(
      `INSERT INTO meeting_documents (meeting_id, kind, label, url, snapshot_id, first_seen_at,
         updated_at)
       VALUES (1, 'agenda', 'Agenda Packet', 'https://m.example/a', 2, 'x', 'x'),
              (1, 'other', ?, 'https://m.example/d', 2, 'x', 'x')`,
      `Permit 26-19 ${NAME}`,
    );
    // Item 1 is not screened yet, item 2 is withheld, item 3 shows its title but not its other text.
    const item = (id: number, title: string, shown: string | null, screen: string | null) => {
      run(
        `INSERT INTO agenda_items (id, meeting_id, government_id, platform, vendor_item_id, section,
           title, matter_file, action, outcome, outcome_raw, snapshot_id, first_seen_at, updated_at)
         VALUES (?, 1, '1', 'legistar', ?, ?, ?, ?, ?, 'passed', ?, 2, 'x', 'x')`,
        id,
        `v${id}`,
        `Appeal of ${PERSON}`,
        title,
        `${NAME}-1`,
        `Granted to ${PERSON}`,
        `Pass, ${PERSON}`,
      );
      run(
        "UPDATE agenda_items SET title_public = ?, name_screen = ? WHERE id = ?",
        shown,
        screen,
        id,
      );
      for (const [n, vote] of ["yes", "yes", "no"].entries())
        run(
          `INSERT INTO agenda_item_votes (agenda_item_id, motion_seq, motion, person_name, vote,
             snapshot_id, updated_at)
           VALUES (?, 0, ?, ?, ?, 2, 'x')`,
          id,
          `Move to approve for ${PERSON}`,
          `Member ${n}`,
          vote,
        );
    };
    item(1, `Approve the submarine ride at the ${HIDDEN}`, null, null);
    item(2, `Approve the zipline over the ${HIDDEN}`, "[case title withheld]", NAME_SCREEN_VERSION);
    item(3, SHOWN, null, NAME_SCREEN_VERSION);
  });

  it("a receipt keeps an ordinary document label and drops one that may name a person", async () => {
    const labels = (await meetingReceipt(db, 1))!.documents.map((d) => d.label);
    expect(labels).toEqual(["Agenda Packet", null]);
  });

  it.each(Object.entries(PUBLIC_READS))("%s", async (_name, read) => {
    const text = JSON.stringify(await read.run(db));
    expect(text.toLowerCase()).toContain(read.shows.toLowerCase());
    expect(text).not.toMatch(new RegExp(`Zelmira|${NAME}|${HIDDEN}`, "i"));
  });
});
