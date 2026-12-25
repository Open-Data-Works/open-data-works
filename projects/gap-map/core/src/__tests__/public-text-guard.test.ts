import { beforeAll, describe, expect, it, vi } from "vitest";
import { V1_MEETING_PAGES, agendaItemReceipt } from "../index.js";
import { allTextSites, rawColumns, textSites, type RawUses } from "./public-text-sites.js";
import { HIDDEN, NAME, PUBLIC_READS, publicTextDb, type Db } from "./public-reads.js";

// These rules are for the "names" setting, whichever one ships (screen-mode.ts).
vi.mock("../screen-mode.js", () => ({ SCREEN_MODE: "names" }));

// Platform text (agenda titles, sections, actions, motions, meeting names) can name a person who
// asked us to remove their name (takedowns.ts), so every public read goes through the one helper,
// publicTextSql. Two checks hold that:
//
//  1. TEXT_SITES lists every place in the source whose SQL reads such text past the helper, with
//     the raw columns it uses and how often, and why nothing it reads is shown. A new place, or
//     one more raw use at a known one, fails until it is entered here.
//  2. Every public read runs on a database where an invented name sits in every one of those
//     columns: below in the "names" setting, and in screen-mode-full.test.ts against a takedown.
//
// When this fails on your change: select the column through publicTextSql, the one helper, so a
// takedown always applies; then pass the value through screenPublicText or screenMeetingName (the
// "names" setting). `internal` is only for code whose output never reaches a public page, file or
// route, and says why.

type Site = { raw: RawUses; internal: string };
const LOADER = "loader: writes or compares stored rows, prints none";
const SCREEN = "the screen itself: its input, or a rule used inside a WHERE or CASE";
const COUNTS = "prints counts or a fixed search term, never the text";
const OFFICE = "official_terms.body: the board as an office record names it, not agenda text";
const WHERE = "a filter or join condition, never selected";
const MATCH = "search terms are matched on it; what is shown comes from publicTextSql";

const TEXT_SITES: Record<string, Site> = {
  "core/src/agenda-crosscheck.ts#agendaCheckSql": {
    raw: { title: 1 },
    internal: "compares a title with the misses a check names; answers only an AGENDA_CHECKS label",
  },
  "core/src/agenda-crosscheck.ts#repeatedTenantTitles": { raw: { title: 3 }, internal: LOADER },
  "core/src/agenda-crosscheck.ts#recordAgendaCrosscheck": {
    raw: { section: 1, title: 1 },
    internal: LOADER,
  },
  "core/src/agenda-items.ts#upsertItems": {
    raw: { action: 3, matter_file: 3, outcome_raw: 3, section: 3, title: 3 },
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
  "core/src/check-harness.ts#checkSampleSql": {
    raw: { body: 4, outcome_raw: 1, section: 1, title: 2 },
    internal: "hand-check sheets from an /admin route; sheets stay out of git",
  },
  "core/src/data-wonder.ts#agendaTermCtes": { raw: { title: 3 }, internal: COUNTS },
  "core/src/data-wonder.ts#VOTE_SPLIT_SQL": { raw: { "*": 1 }, internal: COUNTS },
  "core/src/fact-finder.ts#AGENDA_HITS_SQL": { raw: { title: 4 }, internal: MATCH },
  "core/src/fact-finder.ts#ownVoteSql": { raw: { action: 1, motion: 1 }, internal: WHERE },
  "core/src/fact-finder.ts#ODD_AGENDA_SQL": {
    raw: { action: 2, title: 4 },
    internal: MATCH,
  },
  "core/src/fact-finder.ts#CLOSE_VOTE_SQL": {
    raw: { action: 1, motion: 1, title: 2 },
    internal: MATCH,
  },
  "core/src/findings.ts#F5_ROLL_CALLS": { raw: { title: 1 }, internal: COUNTS },
  "core/src/findings.ts#CITY_COUNCIL_BODY": { raw: { body: 11 }, internal: WHERE },
  "core/src/findings.ts#FINDINGS": { raw: { motion: 3, title: 7 }, internal: COUNTS },
  "core/src/meetings-page.ts#governmentPageExtractions": {
    raw: { body: 1, title: 1 },
    internal: "read for the export's gate; the place page drops both (public-site.test.ts)",
  },
  "core/src/meetings-page.ts#insertRows": { raw: { body: 1, title: 1 }, internal: LOADER },
  "core/src/meetings-page.ts#storePageRows": { raw: { body: 1, title: 1 }, internal: LOADER },
  "core/src/meetings-page.ts#listPageExtractions": {
    raw: { body: 1, title: 1 },
    internal:
      'shown through page-meeting-names.ts: as published, or screened in the "names" setting',
  },
  "core/src/meetings-page.ts#listPageExtractionsByGovernment": {
    raw: { body: 1, title: 1 },
    internal: "the same rows for the nightly files, shown the same way",
  },
  "core/src/meetings-stale.ts#governingStaleAggregateSql": {
    raw: { body: 3, title: 1 },
    internal: COUNTS,
  },
  "core/src/meetings.ts#meetingsAfterMove": { raw: { body: 1, title: 1 }, internal: LOADER },
  "core/src/meetings.ts#recordMeetingSnapshot": { raw: { body: 3, title: 3 }, internal: LOADER },
  "core/src/meetings.ts#writeMeetingDepth": { raw: { label: 3 }, internal: LOADER },
  "core/src/meetings.ts#reshapeMeetings": { raw: { body: 3, title: 3 }, internal: LOADER },
  "core/src/name-screen-run.ts#screenAgendaTitles": { raw: { title: 1 }, internal: SCREEN },
  "core/src/name-screen-run.ts#screenRows": { raw: { title: 1 }, internal: SCREEN },
  "core/src/official-verify.ts#verifyOfficials": {
    raw: { body: 1 },
    internal: "matches an official's board; /admin only",
  },
  "core/src/packet-minutes.ts#recordPacketMinutes": {
    raw: { body: 1, label: 1 },
    internal: "compares two meetings' boards; writes our own fixed label",
  },
  "core/src/public-site.ts#MEETINGS_FROM": { raw: { body: 2, title: 2 }, internal: WHERE },
  "core/src/officials-public.ts#GOVERNMENT_OFFICIALS_SQL": { raw: { body: 1 }, internal: OFFICE },
  "core/src/release-v1.ts#V1_SQL": { raw: { body: 1 }, internal: OFFICE },
  "core/src/release-v1.ts#V1_MEETINGS": {
    raw: { body: 1, title: 2 },
    internal: "the column list; the rows come from V1_SQL, and `entry` shows only its own label",
  },
  "core/src/takedowns.ts#otherMeetings": {
    raw: { action: 1, body: 1, matter_file: 1, motion: 1, outcome_raw: 1, section: 1, title: 2 },
    internal: "finds other meetings that hold a removed name; answers ids",
  },
  "core/src/takedowns.ts#siteTextsOf": {
    raw: { body: 1, title: 1 },
    internal: "the same for own-website rows",
  },
  "core/src/takedowns.ts#meetingTextsOf": {
    raw: {
      action: 1,
      body: 1,
      label: 2,
      matter_file: 1,
      motion: 1,
      outcome_raw: 1,
      section: 1,
      title: 2,
    },
    internal: "checks that the words of a takedown are in the text; answers counts",
  },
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
    db = await publicTextDb();
  });

  it.each(Object.entries(PUBLIC_READS))("%s", async (_name, read) => {
    const text = JSON.stringify(await read.run(db));
    expect(text.toLowerCase()).toContain(read.shows.toLowerCase());
    expect(text).not.toMatch(new RegExp(`Zelmira|${NAME}|${HIDDEN}`, "i"));
    // Only the name goes: no title is withheld whole.
    expect(text).not.toMatch(/title withheld/);
  });

  it("a receipt masks the name and keeps the rest of the line", async () => {
    const { item } = (await agendaItemReceipt(db, 2))!;
    expect(item).toMatchObject({
      title: "Settle the claim of [name withheld]",
      section: "Appeal of [name withheld]",
      action: "Granted the appeal of [name withheld]",
    });
  });
});
