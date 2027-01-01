import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  AGENDA_ITEMS_FLOW,
  AGENDA_LOAD_OUTCOMES,
  AGENDA_SETTLE_DAYS,
  MAX_ITEM_ATTACHMENTS,
  AGENDA_ITEM_OUTCOMES,
  AGENDA_ITEM_TOPICS,
  AGENDA_ITEM_TYPES,
  AGENDA_TAGGER,
  AGENDA_VOTE_ATTRIBUTIONS,
  AGENDA_VOTE_VALUES,
  AgendaInputError,
  classifyVoteSource,
  legistarEventItemIds,
  reattributeLegistarVotes,
  reshapeAgendaItems,
  MATTER_TYPE_SOURCE,
  agendaItemsStatus,
  agendaPlatformStatus,
  agendaStatusTotals,
  agendaStatusTags,
  agendaStatusLoads,
  agendaItemsUrl,
  isAgendaPlaceholder,
  isItemNumber,
  itemsUrlMatchesMeeting,
  legistarItemNumber,
  legistarVotesUrl,
  listAgendaMeetings,
  listPendingRollcalls,
  looksLikeItemGroup,
  civicClerkOutlineNumbers,
  civicClerkTreeText,
  plainText,
  stripPlatformTokens,
  backfillAgendaItems,
  outcomeFromAction,
  isDeferralAction,
  ROLLCALL_MAX_FAILURES,
  ROLLCALL_RETRY_DAYS,
  parseAgendaPost,
  parseCivicClerkAgenda,
  parseEscribeAgenda,
  parseLegistarItems,
  parseLegistarVotes,
  recordAgendaFetchFailure,
  recordAgendaResponse,
  tagAgendaItem,
  type ParsedAgenda,
} from "../agenda-items.js";
import { passGate, reshapeGateOf } from "../reshape-gate.js";
import { migratedD1, seedGovernments } from "./sqlite-d1.js";

const readText = readFileSync as unknown as (path: URL, encoding: "utf8") => string;
const fixture = (name: string) =>
  readText(new URL(`./fixtures/agenda-items/${name}`, import.meta.url), "utf8");

// Real responses fetched 2026-12-02 with our User-Agent, trimmed to the fields and rows the
// parsers read: Round Rock TX and San José CA Legistar event items (+ Round Rock's roll call for
// item 57091, with one value-less member added), Parker CO and Larimer Co CO CivicClerk meetings
// (signed file links replaced), and Hollister CA's eScribe agenda (items 1-6).
const RR_ITEMS = fixture("legistar-roundrock-items.json");
const SJ_ITEMS = fixture("legistar-sanjose-items.json");
const RR_VOTES = fixture("legistar-roundrock-votes.json");
// Fetched 2026-12-02 from webapi.legistar.com for the second hand check (trimmed fields): Dane Co
// WI (lettered sections whose items restart at "1.") and Dallas TX (bare letters "M", "AA").
const DANE = fixture("legistar-dane-items.json");
const DALLAS = fixture("legistar-dallas-items.json");
const RIVERSIDE = fixture("legistar-riverside-items.json");
const MILWAUKEE = fixture("legistar-milwaukee-items.json");
const PARKER = fixture("civicclerk-parker-meeting.json");
const LARIMER = fixture("civicclerk-larimer-meeting.json");
const HOLLISTER = fixture("escribe-hollister-agenda.html");
// Fetched 2026-12-02 by the loader's dry run: Coronado CA's eScribe agenda (double-quoted markup,
// a trailing space in the item class; items 1-4.a) and a Parker CO advisory board whose CivicClerk
// agenda is numbered section rows with nothing under them.
const CORONADO = fixture("escribe-coronado-agenda.html");
// Saline Co KS (fetched 2026-12-02 for the hand check, sections A to F.2): sections are <h2> rows and
// their items <h3> rows numbered from "1." again under each section.
const SALINE = fixture("escribe-salinecounty-agenda.html");
const PARKER_ADVISORY = fixture("civicclerk-parker-advisory-meeting.json");
// Stored answers from the vendor audit (docs/audits/2026-12-vendor-handcheck.md), byte for byte
// as R2 holds them (snapshots 150556 and 123382, read back through /admin/agenda-items/snapshot):
// Clifton NJ meeting 828 (department headings its template prints under "Action Items" and
// "Resolutions", all underlined, each with a file number and nothing else) and Chaffee Co CO
// meeting 2144 (a lone "A. See Uploaded Agenda" row).
const CLIFTON = fixture("civicclerk-clifton-meeting.json");
const CHAFFEE_PLACEHOLDER = fixture("civicclerk-chaffee-placeholder-meeting.json");
// North Ridgeville OH Planning Commission meeting 2588 (stored answer, snapshot 68143, read back
// through /admin/agenda-items/snapshot): its correspondence line "<u>Administrative Approvals</u>"
// is underlined, short, with a file number and nothing else, like Clifton's headings, but it is
// the commission's report of approvals staff granted (tasks/odw-civicclerk-heading-exclusion).
const NORTH_RIDGEVILLE = fixture("civicclerk-northridgeville-meeting.json");
// The second 60-item check's four Legistar section misses (seed 20261203), fetched 2026-12-03
// from webapi.legistar.com (trimmed to the fields the parser reads, titles to 300 characters).
const SITKA = fixture("legistar-sitka-items.json");
const ALLENTOWN = fixture("legistar-allentown-items.json");
const A2GOV = fixture("legistar-a2gov-items.json");
const WEST_ALLIS = fixture("legistar-westallis-items.json");
// The 2026 backfill's 20-item check misses (seed 20261203), read from our own stored answers in R2
// (no new request to Legistar), trimmed the same way: St Paul MN event 7605, Castle Rock CO 4580,
// Oklahoma Co OK 5468, Dane Co WI 11836.
const ST_PAUL = fixture("legistar-stpaul-items.json");
const CASTLE_ROCK = fixture("legistar-castlerock-items.json");
const OKLAHOMA_CO = fixture("legistar-oklahomacounty-items.json");
const DANE_COMMITTEE = fixture("legistar-dane-committee-items.json");

const byNumber = (p: ParsedAgenda, n: string) => p.items.find((i) => i.itemNumber === n);

describe("isItemNumber", () => {
  it.each([
    "2.13",
    "E.1",
    "(a)",
    "10",
    "IV.",
    "b)",
    "1.",
    "2026-2825",
    "4.J.1",
    "M",
    "AA",
    "VIII.",
    "VIII",
    "xiv)",
  ])("%s is an item number", (n) => expect(isItemNumber(n)).toBe(true));
  it.each([
    "•",
    "9:30 a.m. -",
    "",
    "Item",
    "Note",
    "ABCD.",
    "-",
    "1 2",
    "it",
    "ABC",
    "VIIII.",
    "xiv",
    null,
  ])("%s is not", (n) => expect(isItemNumber(n)).toBe(false));
});

// Accuracy re-check 2026-12-21 (docs/audits/accuracy-recheck-2026-12-21): numbers Legistar prints
// with a consent asterisk or with spaces between their parts were stored as no number at all.
describe("legistarItemNumber", () => {
  it.each([
    // Galveston Co TX: "ALL ITEMS MARKED WITH A SINGLE ASTERISK (*) ARE PART OF THE CONSENT AGENDA"
    ["*24.", "24."],
    ["*a.", "a."],
    // The asterisk after the number (Lee's Summit MO "8.*", "16.1*")
    ["8.*", "8."],
    ["16.1*", "16.1"],
    // Spaces between the parts (Mount Vernon NY "28 - A"; "5. A.")
    ["28 - A", "28-A"],
    ["5. A.", "5.A."],
    ["VIII. 2", "VIII.2"],
    // Already a number: unchanged
    ["2.13", "2.13"],
    ["E.-1.", "E.-1."],
    [" 4. ", "4."],
  ])("%s reads as %s", (raw, n) => {
    expect(legistarItemNumber(raw)).toBe(n);
    expect(isItemNumber(legistarItemNumber(raw))).toBe(true);
  });
  it.each([
    // Not numbers before, not numbers now: a word heading's label, bullets, times, bare marks
    ["SEC. 1.", "SEC. 1."],
    ["No. 5", "No. 5"],
    ["Pg. 2", "Pg. 2"],
    ["AM - 1", "AM - 1"],
    ["Mr. 2", "Mr. 2"],
    ["*", "*"],
    ["**", "**"],
    ["•", "•"],
    ["10:15 AM", "10:15 AM"],
    ["Item 1 - A", "Item 1 - A"],
    ["A 1.", "A 1."],
    ["", null],
    [null, null],
  ])("%s stays %s", (raw, n) => {
    expect(legistarItemNumber(raw)).toBe(n);
  });

  it("keeps a consent-marked number when parsing (Galveston Co TX shape, snapshot 136696)", () => {
    const row = (
      id: number,
      seq: number,
      no: string | null,
      matter: number | null,
      title: string,
    ) => ({
      EventItemId: id,
      EventItemAgendaSequence: seq,
      EventItemAgendaNumber: no,
      EventItemMatterId: matter,
      EventItemTitle: title,
      EventItemPassedFlag: matter ? 1 : null,
      EventItemPassedFlagName: matter ? "Pass" : null,
      EventItemActionName: matter ? "approved" : null,
    });
    const p = parseLegistarItems(
      JSON.stringify([
        row(1, 1, null, null, "Consent Agenda"),
        row(2, 2, "*1.", 101, "Approval of the accounts payable"),
        row(3, 3, "*2.", 102, "Order for payroll"),
        row(4, 4, "3.", 103, "Discussion of the budget"),
        row(5, 5, "28 - A", 104, "An ordinance granting a leave of absence"),
      ]),
    );
    expect(p.items.map((i) => [i.vendorItemId, i.itemNumber])).toEqual([
      ["2", "1."],
      ["3", "2."],
      ["4", "3."],
      ["5", "28-A"],
    ]);
  });

  it("puts consent-marked rows under their numbered heading (Ledyard CT shape, snapshot 22981)", () => {
    const row = (
      id: number,
      seq: number,
      no: string | null,
      matter: number | null,
      title: string,
    ) => ({
      EventItemId: id,
      EventItemAgendaSequence: seq,
      EventItemAgendaNumber: no,
      EventItemMatterId: matter,
      EventItemTitle: title,
    });
    const p = parseLegistarItems(
      JSON.stringify([
        row(1, 1, null, null, "WORKING DRAFT"),
        row(2, 2, "I.", null, "CALL TO ORDER"),
        row(3, 3, "VIII.", null, "UPDATE ON THE SCHOOL ROOF PROJECT"),
        row(4, 4, "1.", 201, "Update and discussion of the roof projects"),
        row(5, 5, "*2.", 202, "MOTION to approve an invoice"),
        row(6, 6, "*3.", 203, "MOTION to approve another invoice"),
        row(7, 7, "IX.", null, "ADJOURNMENT"),
      ]),
    );
    expect(
      p.items.filter((i) => i.matterId).map((i) => [i.vendorItemId, i.itemNumber, i.section]),
    ).toEqual([
      ["4", "VIII.1", "UPDATE ON THE SCHOOL ROOF PROJECT"],
      ["5", "VIII.2", "UPDATE ON THE SCHOOL ROOF PROJECT"],
      ["6", "VIII.3", "UPDATE ON THE SCHOOL ROOF PROJECT"],
    ]);
  });
});

describe("parseLegistarItems", () => {
  it("keeps numbered and matter-linked items, drops headers, bullets and page breaks", () => {
    const p = parseLegistarItems(RR_ITEMS);
    expect(p.recognized).toBe(true);
    const numbers = p.items.map((i) => i.itemNumber);
    // "E." / "F." / "G." / "H." head sections; "A." CALL MEETING TO ORDER, "B." ROLL CALL and
    // "L." ADJOURNMENT are top-level ALL-CAPS rows of a sectioned agenda: headers too.
    expect(numbers).toEqual(["E.1", "F.1", "I.1", "G.4", "H.1", "H.1"]);
    // The unnumbered, matter-less "Approval of the Consent Agenda" and "Page Break" are dropped.
    expect(p.dropped).toBe(16 - 6);
    expect(p.items.every((i) => i.title.length > 0)).toBe(true);
  });

  it("reads the matter, section, outcome and attachments", () => {
    const p = parseLegistarItems(RR_ITEMS);
    const appeal = byNumber(p, "I.1")!;
    expect(appeal).toMatchObject({
      vendorItemId: "57091",
      matterId: "16177",
      matterFile: "2026-275",
      matterType: "Resolution",
      action: "approve",
      outcome: "passed",
      outcomeRaw: "Pass",
    });
    expect(appeal.attachments.length).toBe(3);
    expect(appeal.attachments.every((a) => a.url?.startsWith("https://"))).toBe(true);
    expect(byNumber(p, "E.1")!.section).toBe("STAFF PRESENTATIONS:");
    expect(byNumber(p, "E.1")!.outcome).toBeNull();
    // A matter read twice (agenda row and minutes row) is two items with their own actions.
    const h1 = p.items.filter((i) => i.itemNumber === "H.1");
    expect(new Set(h1.map((i) => i.vendorItemId)).size).toBe(2);
    expect(h1.map((i) => i.action)).toEqual([
      "approve the first reading",
      "dispense with the second reading and adopt",
    ]);
  });

  it("drops bullets, times and empty sections; keeps matter-linked items with no number", () => {
    const p = parseLegistarItems(SJ_ITEMS);
    const titles = p.items.map((i) => i.title);
    expect(titles).not.toContain("Call to Order and Roll Call"); // "•"
    expect(titles.some((t) => t.startsWith("Closed Session, Call to Order"))).toBe(false); // time
    expect(titles).not.toContain("PUBLIC SAFETY SERVICES"); // "4." with nothing under it
    expect(titles).not.toContain("CONSENT CALENDAR");
    expect(byNumber(p, "2.13")!.section).toBe("CONSENT CALENDAR");
    expect(byNumber(p, "10.2")!.section).toBe("LAND USE");
    // "10.1" heads "(a)" and "(b)": a sub-heading; its items are numbered under it.
    const consentLandUse = byNumber(p, "10.1.a")!;
    expect(consentLandUse.matterFile).toBe("26-951");
    expect(consentLandUse.section).toMatch(/^Land Use on Consent Calendar/);
    expect(titles.some((t) => t.startsWith("Land Use on Consent Calendar"))).toBe(false);
    const adoption = p.items.find((i) => i.matterFile === "26-954")!;
    expect(adoption.itemNumber).toBeNull();
    expect(adoption.section).toBeNull();
  });

  it("keeps a capitalised top-level item that names a number; drops an empty heading", () => {
    const row = (id: number, n: string, title: string, matter: number | null) => ({
      EventItemId: id,
      EventItemAgendaNumber: n,
      EventItemTitle: title,
      EventItemMatterId: matter,
    });
    const p = parseLegistarItems(
      JSON.stringify([
        row(1, "1", "CONSENT", null),
        row(2, "1.1", "Approve minutes", 5),
        row(3, "2", "ORDINANCE NO. 5 AMENDING ZONING", null),
        row(4, "3", "PUBLIC SAFETY SERVICES", null),
      ]),
    );
    expect(p.items.map((i) => i.vendorItemId)).toEqual(["2", "3"]);
  });

  it("reads the result from the action when the pass flag is empty (Sunnyvale consent items)", () => {
    const p = parseLegistarItems(
      JSON.stringify([
        {
          EventItemId: 1,
          EventItemAgendaNumber: "1.A",
          EventItemTitle: "Approve the Commission Meeting Minutes of October 28, 2026",
          EventItemMatterId: 7,
          EventItemMatterFile: "26-0904",
          EventItemPassedFlag: null,
          EventItemActionName: "approved on the Consent Calendar",
        },
        {
          EventItemId: 2,
          EventItemAgendaNumber: "2.",
          EventItemTitle: "Motion on parking",
          EventItemMatterId: 8,
          EventItemPassedFlag: null,
          EventItemActionName: "tabled",
        },
        {
          EventItemId: 3,
          EventItemAgendaNumber: "3.",
          EventItemTitle: "Ordinance 12",
          EventItemMatterId: 9,
          EventItemPassedFlag: 0,
          EventItemPassedFlagName: "Fail",
          EventItemActionName: "approved",
        },
      ]),
    );
    expect(p.items.map((i) => [i.outcome, i.outcomeRaw])).toEqual([
      ["passed", "action: approved on the Consent Calendar"],
      [null, null],
      ["failed", "Fail"], // the pass flag, when present, decides
    ]);
  });

  it("takes an empty section-named row of a sectioned agenda for a heading (Dane: F. Presentations)", () => {
    const titles = parseLegistarItems(DANE).items.map((i) => i.title);
    expect(titles).not.toContain("Presentations");
    // Acts stay items: "Call To Order", "Adjourn".
    expect(titles).toContain("Call To Order");
    expect(titles).toContain("Adjourn");
  });

  it("takes a row naming a group of items for a heading, even in an agenda with no sections (Dane: D. Action Items)", () => {
    // Dane Co WI, 2026-10 (meeting 8723's shape): lettered acts, no section headers, and an
    // "Action Items" row with nothing under it this time; Appleton WI's "6. Action Items" heads
    // un-numbered matters.
    const row = (id: number, seq: number, num: string | null, title: string, matter?: number) => ({
      EventItemId: id,
      EventItemAgendaSequence: seq,
      EventItemAgendaNumber: num,
      EventItemTitle: title,
      EventItemMatterId: matter ?? null,
      EventItemMatterFile: matter ? `F-${matter}` : null,
    });
    const p = parseLegistarItems(
      JSON.stringify([
        row(1, 5, "A.", "Call To Order"),
        row(2, 8, "C.", "Presentations"),
        row(3, 10, "D.", "Action Items"),
        row(4, 11, "E.", "Chair's Report"),
        row(5, 12, "6.", "ACTION ITEMS:"),
        row(6, 13, null, "Request to approve Contract Amendment #1", 28177),
        row(7, 14, "7.", "Consent Agenda"),
        row(8, 15, "8.", "Action Items - 20 minutes"),
        row(9, 16, "9.", "Adjourn"),
        // A consent block that records its motion is kept: its outcome and roll call stay live.
        { ...row(10, 17, "10.", "Consent Agenda"), EventItemPassedFlag: 1 },
      ]),
    );
    expect(p.items.map((i) => i.title)).toEqual([
      "Call To Order",
      // In an agenda with no sections, a section's name that is not a group of items stays.
      "Presentations",
      "Chair's Report",
      "Request to approve Contract Amendment #1",
      "Action Items - 20 minutes",
      "Adjourn",
      "Consent Agenda",
    ]);
    // In an agenda with sections too (11. heads 11.1), a decided group row stays an item.
    const sectioned = parseLegistarItems(
      JSON.stringify([
        row(11, 18, "11.", "OLD BUSINESS"),
        row(12, 19, "11.1", "Paving bid", 28190),
        { ...row(13, 20, "12.", "Consent Calendar"), EventItemActionName: "approved" },
        row(14, 21, "13.", "Consent Agenda"),
      ]),
    );
    expect(sectioned.items.map((i) => i.title)).toEqual(["Paving bid", "Consent Calendar"]);
    expect(looksLikeItemGroup("Information Items")).toBe(true);
    expect(looksLikeItemGroup("Consent Calendar.")).toBe(true);
    expect(looksLikeItemGroup("Action on Items")).toBe(false);
    expect(looksLikeItemGroup(null)).toBe(false);
  });

  // Legistar rows as webapi.legistar.com returns them (the fields the parser reads).
  const lrow = (
    id: number,
    seq: number | null,
    num: string | null,
    title: string,
    matter?: number,
    extra: Record<string, unknown> = {},
  ) => ({
    EventItemId: id,
    EventItemAgendaSequence: seq,
    EventItemAgendaNumber: num,
    EventItemTitle: title,
    EventItemMatterId: matter ?? null,
    ...extra,
  });
  const parseRows = (rows: unknown[]) => parseLegistarItems(JSON.stringify(rows));

  it("never takes an act for a restart parent (Vicksburg MS: 4. Adopt Agenda, then A. under Routine Agenda:)", () => {
    const p = parseRows([
      lrow(1, 1, "1.", "Invocation, Pledge of Allegiance and Call to Order"),
      lrow(2, 2, "2.", "Roll Call"),
      lrow(3, 3, "3.", "Adopt Agenda"),
      lrow(4, 4, null, "Routine Agenda:"),
      lrow(5, 5, "A.", "Approve the following Personnel Action Forms", 11),
      lrow(6, 6, "B.", "Approve Claims Docket", 12),
      lrow(7, 7, null, "Mayor's Business:"),
      lrow(8, 8, "A.", "Authorize Mayor to execute a contract", 13),
    ]);
    const got = p.items.map((i) => [i.vendorItemId, i.itemNumber, i.section]);
    expect(got).toEqual([
      ["1", "1.", null],
      ["2", "2.", null],
      ["3", "3.", null],
      ["5", "A.", "Routine Agenda:"],
      ["6", "B.", "Routine Agenda:"],
      ["8", "A.", "Mayor's Business:"],
    ]);
    // Nor a decided row: its result belongs to it, not to a section.
    const decided = parseRows([
      lrow(1, 1, "4.", "Consent Items", undefined, { EventItemPassedFlag: 1 }),
      lrow(2, 2, "A.", "A contract", 11),
    ]);
    expect(decided.items.map((i) => i.itemNumber)).toEqual(["4.", "A."]);
    // A decided group row stays an item, and the items under it still sit in it (Sitka AK:
    // "IX. CONSENT AGENDA", passed, over "A"); another decided row heads nothing.
    expect(decided.items.map((i) => i.section)).toEqual([null, "Consent Items"]);
    const motion = parseRows([
      lrow(1, 1, "4.", "Motion to approve", undefined, { EventItemPassedFlag: 1 }),
      lrow(2, 2, "A.", "A contract", 11),
    ]);
    expect(motion.items.map((i) => [i.itemNumber, i.section])).toEqual([
      ["4.", null],
      ["A.", null],
    ]);
  });

  it("restarts under roman numerals (Ledyard CT: VIII. OLD BUSINESS then 1., 2.; I. over A.)", () => {
    const p = parseRows([
      lrow(1, 1, "VII.", "Financial Reports", 20),
      lrow(2, 2, "VIII.", "OLD BUSINESS"),
      lrow(3, 3, "1", "Discussion regarding funding", 21),
      lrow(4, 4, "2.", "Discussion scheduling a joint meeting", 22),
      lrow(5, 5, "IX.", "NEW BUSINESS"),
      lrow(6, 6, "1.", "MOTION to approve appropriations", 23),
    ]);
    expect(p.items.map((i) => [i.itemNumber, i.section])).toEqual([
      ["VII.", null],
      ["VIII.1", "OLD BUSINESS"],
      ["VIII.2", "OLD BUSINESS"],
      ["IX.1", "NEW BUSINESS"],
    ]);
    // Roman sections over lettered items; "I." after "H." stays a letter.
    const q = parseRows([
      lrow(1, 1, "I.", "CONSENT AGENDA"),
      lrow(2, 2, "A.", "Minutes", 30),
      lrow(3, 3, "H.", "Claims", 31),
      lrow(4, 4, "I.", "Payroll", 32),
      lrow(5, 5, "II.", "NEW BUSINESS"),
      lrow(6, 6, "A.", "A lease", 33),
    ]);
    expect(q.items.map((i) => [i.itemNumber, i.section])).toEqual([
      ["I.A", "CONSENT AGENDA"],
      ["I.H", "CONSENT AGENDA"],
      ["I.I", "CONSENT AGENDA"],
      ["II.A", "NEW BUSINESS"],
    ]);
  });

  it("parents only the first child kind under a roman section (review: no VII.1 twice)", () => {
    const p = parseRows([
      lrow(9, 0, "I.", "Call to Order"),
      lrow(10, 0, "II.", "Public Comment"),
      lrow(1, 1, "VII.", "OLD BUSINESS"),
      lrow(2, 2, "A.", "Road plan", 60),
      lrow(3, 3, "1.", "Phase one", 61),
      lrow(4, 4, "2.", "Phase two", 62),
      lrow(5, 5, "B.", "Parks plan", 63),
      lrow(6, 6, "1.", "Phase one", 64),
      lrow(7, 7, "VIII.", "NEW BUSINESS"),
      lrow(8, 8, "A.", "A lease", 65),
    ]);
    expect(p.items.map((i) => i.itemNumber)).toEqual([
      "I.",
      "II.",
      "VII.A",
      "1.",
      "2.",
      "VII.B",
      "1.",
      "VIII.A",
    ]);
  });

  it("ends a restarted section at a row of a kind printed above it (VIII. after A. ROAD PROJECTS)", () => {
    const p = parseRows([
      lrow(1, 1, "I.", "Call to Order"),
      lrow(2, 2, "II.", "Roll Call"),
      lrow(3, 3, "VII.", "Old Business", 70),
      lrow(4, 4, "A.", "ROAD PROJECTS"),
      lrow(5, 5, "1.", "Phase one of road", 71),
      lrow(6, 6, "VIII.", "Approve consent agenda"),
      lrow(7, 7, "1.", "Minutes of November", 72),
    ]);
    expect(p.items.map((i) => [i.itemNumber, i.section])).toEqual([
      ["I.", null],
      ["II.", null],
      ["VII.", null],
      ["A.1", "ROAD PROJECTS"],
      ["VIII.", null],
      ["1.", null],
    ]);
  });

  it("takes a lettered heading over its numbers run on for their section (Baldwin Co AL: ES over ES1)", () => {
    const p = parseRows([
      lrow(1, 1, null, "WELCOME, INVOCATION AND PLEDGE OF ALLEGIANCE"),
      lrow(2, 2, "ES", "ES PLANNING AND ZONING"),
      lrow(3, 3, "ES1", "Case No. Z-26001 rezoning", 40),
      lrow(4, 4, "ES2", "Case No. Z-26002 rezoning", 41),
      lrow(5, 5, "BA", "FINANCE/ADMINISTRATION DIVISION"),
      lrow(6, 6, "BA1", "Payment of Bills", 42),
    ]);
    expect(p.items.map((i) => [i.itemNumber, i.section])).toEqual([
      ["ES1", "ES PLANNING AND ZONING"],
      ["ES2", "ES PLANNING AND ZONING"],
      ["BA1", "FINANCE/ADMINISTRATION DIVISION"],
    ]);
  });

  it("drops a minutes-only row that records nothing; keeps one that records a result (Dane, Round Rock)", () => {
    const p = parseRows([
      lrow(1, 1, "A.", "Call to Order"),
      lrow(2, 2, "B.", "A presentation on parks", 50),
      // Dane Co: a document attached in the minutes, with no agenda sequence.
      lrow(3, null, null, "CRC 2025 ANNUAL REPORT", 51),
      // Round Rock: the second reading's adoption is only on the minutes row.
      lrow(4, null, "H.1", "An ordinance on vendors", 52, {
        EventItemPassedFlag: 1,
        EventItemActionName: "adopt",
      }),
    ]);
    expect(p.items.map((i) => i.vendorItemId)).toEqual(["1", "2", "4"]);
    // An agenda whose rows carry no sequence at all keeps them.
    const bare = parseRows([lrow(1, null, null, "A presentation on parks", 50)]);
    expect(bare.items.map((i) => i.vendorItemId)).toEqual(["1"]);
  });

  it("keeps bare letter numbers (Dallas: M, AA)", () => {
    const p = parseLegistarItems(DALLAS);
    expect(p.items.find((i) => i.matterFile === "26-3382A")!.itemNumber).toBe("M");
    expect(p.items.find((i) => i.matterFile === "26-3395A")!.itemNumber).toBe("AA");
  });

  it("takes lettered rows whose items restart at 1 as sections (Dane Co)", () => {
    const p = parseLegistarItems(DANE);
    const titles = p.items.map((i) => i.title);
    for (const heading of [
      "Reports to Committee",
      "Referrals (Resolutions & Ordinance Amendments)",
    ]) {
      expect(titles).not.toContain(heading);
    }
    const report = p.items.find((i) => i.matterFile === "2026 RPT-575")!;
    expect(report).toMatchObject({ itemNumber: "G.1", section: "Reports to Committee" });
    expect(p.items.find((i) => i.matterFile === "2026 RES-251")!).toMatchObject({
      itemNumber: "D.23",
      section: "Referrals (Resolutions & Ordinance Amendments)",
    });
    // Lettered rows with nothing under them stay items; numbers stay unique.
    expect(titles).toContain("Adjourn");
    const numbers = p.items.map((i) => i.itemNumber).filter((n) => n !== null);
    expect(new Set(numbers).size).toBe(numbers.length);
  });

  it("takes an unnumbered heading row as the section of the rows under it (Riverside CA, 2026-10)", () => {
    const p = parseLegistarItems(RIVERSIDE);
    const byNumber = new Map(p.items.map((i) => [i.itemNumber, i.section]));
    expect(byNumber.get("1")).toBe("PUBLIC COMMENT");
    expect(byNumber.get("2")).toBe("CONSENT CALENDAR");
    expect(byNumber.get("5")).toBe("PRESENTATION");
    expect(byNumber.get("6")).toBe("DISCUSSION CALENDAR");
    expect(byNumber.get("7")).toBe("CLOSED SESSION");
    // "Page Break" between 7 and COMMUNICATIONS heads nothing.
    for (const n of ["8", "12", "14"]) expect(byNumber.get(n)).toBe("COMMUNICATIONS");
    expect(p.items.map((i) => i.title)).not.toContain("COMMUNICATIONS");
  });

  it("reads row headings in agenda order, past notes, for unnumbered and numbered rows", () => {
    const row = (
      id: number,
      seq: number | null,
      num: string | null,
      title: string,
      matter?: number,
      extra: Record<string, unknown> = {},
    ) => ({
      EventItemId: id,
      EventItemAgendaSequence: seq,
      EventItemAgendaNumber: num,
      EventItemTitle: title,
      EventItemMatterId: matter ?? null,
      ...extra,
    });
    const p = parseLegistarItems(
      JSON.stringify([
        // The minutes' rows come first with no sequence. A copy of the agenda's row 6 takes its
        // section, not the "RESOLUTIONS" printed with it (chief's ruling 2026-12-22; it was none).
        row(1, null, null, "RESOLUTIONS"),
        row(2, null, null, "A resolution approving a contract", 90, { EventItemPassedFlag: 1 }),
        // Denver: unnumbered matters under unnumbered headings, notes in between.
        row(3, 1, null, "PLEDGE OF ALLEGIANCE"),
        row(4, 2, null, "RESOLUTIONS"),
        row(5, 3, null, "Parks, Art, and Culture Committee"),
        row(6, 4, null, "A resolution approving a contract", 90),
        row(7, 5, null, "Page Break"),
        row(8, 6, null, "(1) The proposed budget is open for inspection from 9 a.m. to 5 p.m."),
        row(9, 7, null, "A resolution granting a permit", 91),
        row(10, 8, null, "***BEGINNING OF CONSENTS***"),
        row(11, 9, null, "An ordinance on parking", 92),
        // A block vote records a result: never a heading.
        row(12, 10, null, "Block Vote", undefined, { EventItemActionName: "approved" }),
        row(13, 11, null, "An ordinance on signs", 93),
        // Washoe Co NV / Dane Co WI: a numbered row over unnumbered matters is their heading.
        row(14, 12, "4.", "APPROVAL OF MINUTES"),
        row(15, 13, null, "Comment heard under this item will be limited to three minutes."),
        row(16, 14, null, "For the meeting of September 2, 2026", 94),
        row(17, 15, "E.", "Referrals (Resolutions & Ordinance Amendments)"),
        row(18, 16, null, "Acceptance of a snowmobile trail grant", 95),
        // Sitka AK: a numbered act heads no numbered sibling; it stays an item.
        row(19, 17, "II.", "CONSIDERATION OF THE AGENDA"),
        row(20, 18, "III.", "Persons to be heard", 96),
        row(21, 19, null, "An unnumbered matter after a numbered one", 97),
        // A decided numbered row ends the numbered heading too.
        row(22, 20, "5.", "PUBLIC HEARINGS"),
        row(23, 21, null, "Ordinance on fences", 98),
        row(24, 22, "6.", "Ordinance 12", 99, { EventItemPassedFlag: 1 }),
        row(25, 23, null, "Resolution on parks", 100),
        // Times, dates and notes are not headings.
        row(26, 24, null, "CONSENT CALENDAR"),
        row(27, 25, null, "9:30 AM"),
        row(28, 26, "7.", "Ordinance A", 101),
        row(29, 27, null, "FOR 11-9-2026"),
        row(30, 28, "8.", "PUBLIC HEARING"),
        row(31, 29, "9.", "Ordinance B", 102),
        row(32, 30, null, "NOTE: SPEAKERS LIMITED"),
        row(33, 31, "10.", "Ordinance C", 103),
      ]),
    );
    const sections = Object.fromEntries(p.items.map((i) => [i.vendorItemId, i.section]));
    expect(sections).toEqual({
      "2": "Parks, Art, and Culture Committee",
      "6": "Parks, Art, and Culture Committee",
      "9": "Parks, Art, and Culture Committee",
      "11": "BEGINNING OF CONSENTS",
      "13": "BEGINNING OF CONSENTS",
      "16": "APPROVAL OF MINUTES",
      "18": "Referrals (Resolutions & Ordinance Amendments)",
      "19": null,
      "20": "BEGINNING OF CONSENTS",
      "21": "BEGINNING OF CONSENTS",
      "23": "PUBLIC HEARINGS",
      "24": "BEGINNING OF CONSENTS",
      "25": "BEGINNING OF CONSENTS",
      // A numbered act with no matter takes no running heading; the outer one survives it.
      "28": "CONSENT CALENDAR",
      "30": null,
      "31": "CONSENT CALENDAR",
      "33": "CONSENT CALENDAR",
    });
  });

  // The second 60-item check (seed 20261203) and a scan of the live Legistar rows: sections left
  // stale by an opening act or an end marker, headings with a time allotment, and sections whose
  // items keep the agenda's running numbers.
  const sectionsOf = (rows: unknown[]) =>
    Object.fromEntries(parseRows(rows).items.map((i) => [i.vendorItemId, i.section]));

  it("never takes an opening or closing act for a section, and ends the one before it (Clark Co NV, Allentown PA)", () => {
    // Clark Co NV: "PLEDGE OF ALLEGIANCE" is not the section of items 1-6.
    expect(
      sectionsOf([
        lrow(1, 1, null, "CALL TO ORDER"),
        lrow(2, 2, null, "PLEDGE OF ALLEGIANCE"),
        lrow(3, 3, "1.", "Honor survivors and advocates", 10),
        lrow(4, 4, "2.", "Public Comment", 11),
        lrow(5, 5, null, "Purchasing & Contracts"),
        lrow(6, 6, "3.", "Approve an Amendment", 12),
      ]),
    ).toEqual({ "3": null, "4": null, "6": "Purchasing & Contracts" });
    // Allentown PA: a roll call row with the members' names is no section either; a section the
    // agenda opened before the roll call ends at it.
    expect(
      sectionsOf([
        lrow(1, 1, null, "BUDGET AND FINANCE COMMITTEE"),
        lrow(2, 2, null, "Roll Call: Chair Binder, Santos, Affa"),
        lrow(3, 3, null, "Bill 76 Amending the 2026 General Fund budget", 20),
        lrow(4, 4, null, "Bill 77 Amending City Code Chapter 75", 21),
        lrow(5, 5, null, "Adjournment"),
        lrow(6, 6, null, "A minutes-row matter", 22),
      ]),
    ).toEqual({ "3": null, "4": null, "6": null });
    // An adjournment into another session is a heading over what it lists, not an act.
    expect(
      sectionsOf([
        lrow(1, 1, null, "Adjournment to Closed Session to consider:"),
        lrow(2, 2, null, "Conference with legal counsel", 30),
      ]),
    ).toEqual({ "2": "Adjournment to Closed Session to consider:" });
    // A numbered act still heads its own numbered parts (Olympia WA: 1. CALL TO ORDER, 1.A).
    expect(
      sectionsOf([lrow(1, 1, "1.", "CALL TO ORDER"), lrow(2, 2, "1.A", "Announcements", 40)]),
    ).toEqual({ "2": "CALL TO ORDER" });
  });

  it("never ends an unnumbered heading at its own first lettered row (Fontana CA: A. starts again under each)", () => {
    const rows = [
      lrow(1, 1, null, "CALL TO ORDER/ROLL CALL:"),
      lrow(2, 2, "A.", "Call To Order/Roll Call:"),
      lrow(3, 3, null, "PUBLIC COMMUNICATIONS:"),
      lrow(4, 4, "A.", "Public Communications:"),
      lrow(5, 5, null, "CONSENT CALENDAR:"),
      lrow(6, 6, "A.", "Approval of Minutes", undefined, { EventItemPassedFlag: 1 }),
      lrow(7, 7, "CC-A", "Approval of the minutes of the last meeting", 10),
      lrow(8, 8, null, "Approve Consent Calendar Item as recommended by staff."),
      lrow(9, 9, null, "PUBLIC HEARINGS:"),
      lrow(10, 10, "PH-A", "Design review of a warehouse", 11),
      lrow(11, 11, null, "UNFINISHED BUSINESS:"),
      lrow(12, 12, "A.", "None"),
      lrow(13, 13, null, "NEW BUSINESS:"),
      lrow(14, 14, "A.", "None"),
      lrow(15, 15, null, "ADJOURNMENT:"),
      lrow(16, 16, "A.", "Adjournment"),
    ];
    expect(sectionsOf(rows)).toMatchObject({
      "7": "CONSENT CALENDAR:",
      "10": "PUBLIC HEARINGS:",
      "12": "UNFINISHED BUSINESS:",
      "14": "NEW BUSINESS:",
    });
    // One run of letters over the whole agenda is its sections: they still end a heading above.
    expect(
      sectionsOf([
        lrow(1, 1, null, "CONSENT CALENDAR:"),
        lrow(2, 2, "A.", "CALL TO ORDER"),
        lrow(3, 3, "B.", "OLD BUSINESS"),
        lrow(4, 4, null, "Appeal of a parking fine", 10),
        lrow(5, 5, "C.", "ADJOURNMENT"),
      ])["4"],
    ).toBe("OLD BUSINESS");
  });

  it("heads the unnumbered matters under a numbered heading that records a vote, and keeps it an item (Ashe Co NC, Hernando Co FL)", () => {
    const p = parseRows([
      lrow(1, 1, null, "BUSINESS SESSION"),
      lrow(2, 2, "I.", "CALL TO ORDER"),
      lrow(3, 3, "III.", "Consent Agenda", undefined, { EventItemActionName: "approved" }),
      lrow(4, 4, null, "Minutes of the regular session", 10),
      lrow(5, 5, null, "Lease extension", 11),
      lrow(6, 6, "IV.", "Adoption of Agenda", undefined, { EventItemPassedFlag: 1 }),
      lrow(7, 7, null, "PUBLIC HEARINGS"),
      lrow(8, 8, "V.", "STANDARD AGENDA", undefined, { EventItemPassedFlag: 1 }),
      lrow(9, 9, null, "Rezoning petition", 12),
      lrow(10, 10, "VI.", "ROLL CALL", undefined, { EventItemActionName: "present" }),
      lrow(11, 11, null, "Late memo", 13),
    ]);
    const got = Object.fromEntries(p.items.map((i) => [i.vendorItemId, i.section]));
    expect(got).toMatchObject({
      "4": "Consent Agenda",
      "5": "Consent Agenda",
      "9": "STANDARD AGENDA",
    });
    // The voted headings stay items with their result; a voted roll call heads nothing.
    expect(p.items.map((i) => i.vendorItemId)).toEqual(expect.arrayContaining(["3", "8"]));
    expect(p.items.find((i) => i.vendorItemId === "8")?.outcome).toBe("passed");
    expect(got["11"]).not.toBe("ROLL CALL");
  });

  it("reads two meetings on one agenda, each opened by a call to order, as sections, not lists", () => {
    const p = parseRows([
      lrow(1, 1, null, "CITY COUNCIL MEETING"),
      lrow(2, 2, "I.", "CALL TO ORDER"),
      lrow(3, 3, "II.", "CONSENT AGENDA", undefined, { EventItemPassedFlag: 1 }),
      lrow(4, 4, null, "Minutes of the council", 10),
      lrow(5, 5, null, "HOUSING AUTHORITY MEETING"),
      lrow(6, 6, "I.", "CALL TO ORDER"),
      lrow(7, 7, "II.", "CONSENT AGENDA", undefined, { EventItemPassedFlag: 1 }),
      lrow(8, 8, null, "Minutes of the authority", 11),
    ]);
    const got = Object.fromEntries(p.items.map((i) => [i.vendorItemId, i.section]));
    expect(got).toMatchObject({ "4": "CONSENT AGENDA", "8": "CONSENT AGENDA" });
  });

  it("keeps an open unnumbered heading over a voted row of its own list", () => {
    for (const number of ["1.", "3."]) {
      const p = parseRows([
        lrow(1, 1, null, "CONSENT CALENDAR"),
        lrow(2, 2, number, "Approval of Minutes", undefined, { EventItemPassedFlag: 1 }),
        lrow(3, 3, null, "Contract with Acme", 10),
      ]);
      expect(p.items.find((i) => i.vendorItemId === "3")?.section, number).toBe("CONSENT CALENDAR");
    }
  });

  it("heads nothing with a voted act on the agenda itself, but does with the consent agenda", () => {
    const section = (title: string) =>
      parseRows([
        lrow(1, 1, "I.", "CALL TO ORDER"),
        lrow(2, 2, "II.", title, undefined, { EventItemPassedFlag: 1 }),
        lrow(3, 3, null, "Contract with Acme", 10),
      ]).items.find((i) => i.vendorItemId === "3")?.section;
    for (const act of [
      "APPROVAL OF AGENDA",
      "MOTION TO APPROVE THE AGENDA",
      "AMENDMENTS TO THE AGENDA",
      "EXCUSE ABSENCES",
    ])
      expect(section(act), act).toBeNull();
    expect(section("APPROVAL OF THE CONSENT AGENDA")).toBe("APPROVAL OF THE CONSENT AGENDA");
  });

  it("never heads the next matters with a voted act of its own (Hernando Co FL: ADOPTION OF THE INFORMATION PACKETS)", () => {
    const p = parseRows([
      lrow(1, 1, "C.", "ADOPTION OF AGENDA", undefined, { EventItemPassedFlag: 1 }),
      lrow(2, 2, null, "Election of a chair", 10),
      lrow(3, 3, "D.", "ADOPTION OF THE INFORMATION PACKETS INTO EVIDENCE", undefined, {
        EventItemPassedFlag: 1,
      }),
      lrow(4, 4, null, "Election of a vice-chair", 11),
      lrow(5, 5, "E.", "ADOPTION OF ORDINANCES", undefined, { EventItemPassedFlag: 1 }),
      lrow(6, 6, null, "Ordinance on fences", 12),
    ]);
    const got = Object.fromEntries(p.items.map((i) => [i.vendorItemId, i.section]));
    expect(got).toMatchObject({ "2": null, "4": null, "6": "ADOPTION OF ORDINANCES" });
  });

  it("ends a section at its end marker (Clark Co: END CONSENT AGENDA; End of Consent Items)", () => {
    expect(
      sectionsOf([
        lrow(1, 1, null, "Consent Agenda"),
        lrow(2, 2, "1.", "Approve a contract", 10),
        lrow(3, 3, null, "END CONSENT AGENDA"),
        lrow(4, 4, "2.", "Conduct a public hearing", 11),
        lrow(5, 5, null, "***End of Consent Items***"),
        lrow(6, 6, "3.", "Introduce an ordinance", 12),
      ]),
    ).toEqual({ "2": "Consent Agenda", "4": null, "6": null });
  });

  it("reads a heading past its time allotment (Redmond WA: A. Action Items - 25 minutes, then 1.)", () => {
    const p = parseRows([
      lrow(1, 1, null, "ROLL CALL"),
      lrow(2, 4, "A.", "Action Items - 25 minutes"),
      lrow(3, 5, "1.", "Appeal of SEPA Threshold Determination", 10),
      lrow(4, 6, "2.", "Adoption of the 2027 Housing Plan", 11),
      lrow(5, 8, "B.", "Feedback for Study Session - 20 minutes"),
      lrow(6, 9, "1.", "Low-Altitude Radar System", 12),
      lrow(7, 10, "C.", "PRESENTATIONS (Limited to 15 Minutes)"),
      lrow(8, 11, "1.", "Police Department Q3 report", 13),
    ]);
    expect(p.items.map((i) => [i.itemNumber, i.section])).toEqual([
      ["A.1", "Action Items - 25 minutes"],
      ["A.2", "Action Items - 25 minutes"],
      ["B.1", "Feedback for Study Session - 20 minutes"],
      ["C.1", "PRESENTATIONS (Limited to 15 Minutes)"],
    ]);
  });

  it("heads items that keep the agenda's running numbers (West Allis WI: C. then 1., D. then 2.)", () => {
    const p = parseRows([
      lrow(1, 1, "A.", "CALL TO ORDER"),
      lrow(2, 2, "B.", "ROLL CALL"),
      lrow(3, 3, "C.", "APPROVAL OF MINUTES"),
      lrow(4, 4, "1.", "July 2, 2026 AARB Minutes.", 10, { EventItemPassedFlag: 1 }),
      lrow(5, 5, "D.", "MATTERS FOR DISCUSSION/ACTION"),
      lrow(6, 6, "2.", "Appeal of the Dangerous Dog Order", 11, { EventItemPassedFlag: 1 }),
      lrow(7, 8, "E.", "ADJOURNMENT"),
    ]);
    // Sectioned now, its ALL-CAPS acts are headings too (as Round Rock's "L. ADJOURNMENT").
    expect(p.items.map((i) => [i.itemNumber, i.section])).toEqual([
      ["1.", "APPROVAL OF MINUTES"],
      ["2.", "MATTERS FOR DISCUSSION/ACTION"],
    ]);
  });

  it("heads a prefixed run of matter-less rows under its numbered heading (Contra Costa: 6. PRESENTATIONS over PR.1)", () => {
    const p = parseRows([
      lrow(1, 2, "1.", "CALL TO ORDER; ROLL CALL"),
      lrow(2, 4, "4.", "Inspirational Thought-"),
      lrow(3, 8, "5.", "CONSIDER CONSENT ITEMS (Items listed as C.1 through C.118)"),
      lrow(4, 9, "6.", "PRESENTATIONS"),
      lrow(5, 10, "PR.1", "PRESENTATION declaring November 2026 as Homelessness Awareness Month"),
      lrow(6, 11, "PR.2", "PRESENTATION proclaiming November 2026 as National Diabetes Month"),
      lrow(7, 12, "PR.3", "PRESENTATION proclaiming November 2026 as Adoption Awareness Month"),
      lrow(8, 13, "7.", "DISCUSSION ITEMS"),
      lrow(9, 14, "D.1.", "CONSIDER adopting Resolution No. 2026-427", 10),
      lrow(10, 15, "D.2", "PUBLIC COMMENT (2 Minutes/Speaker)"),
      lrow(11, 16, "8.", "ADJOURN"),
      lrow(12, 23, "C.1.", "APPROVE and AUTHORIZE the Director of Airports", 11),
    ]);
    const by = new Map(p.items.map((i) => [i.itemNumber, i.section]));
    // Numbers stay as printed; the presentations sit under their heading as D.1 does under 7.
    expect(by.get("PR.1")).toBe("PRESENTATIONS");
    expect(by.get("PR.2")).toBe("PRESENTATIONS");
    expect(by.get("PR.3")).toBe("PRESENTATIONS");
    expect(by.get("D.1.")).toBe("DISCUSSION ITEMS");
    expect(p.items.map((i) => i.itemNumber)).not.toContain("6.");
    expect(p.items.map((i) => i.itemNumber)).toContain("4.");
  });

  it("does not head a matter-less bare running number, nor a prefixed run that does not start at 1", () => {
    // "D." over a bare "2." with no matter is no proof (West Allis rule); nor "PR.3" first.
    const p = parseRows([
      lrow(1, 1, "A.", "CALL TO ORDER"),
      lrow(2, 2, "B.", "PRESENTATIONS"),
      lrow(3, 3, "2.", "Proclamation for Arbor Day"),
      lrow(4, 4, "C.", "REPORTS"),
      lrow(5, 5, "PR.3", "Report of the Treasurer"),
      lrow(6, 6, "D.", "ADJOURNMENT"),
    ]);
    const by = new Map(p.items.map((i) => [i.itemNumber, i.section]));
    // An opening act heads no run (Contra Costa's special meeting, event 5880's stored answer).
    const special = parseRows([
      lrow(11, 1, "1.", "Roll Call"),
      lrow(12, 2, "2.", "Convene and Call To Order"),
      lrow(13, 3, "D.1", "Public Comment"),
      lrow(14, 4, "D.2", "CONVENE special meeting at the Industrial Association"),
      lrow(15, 5, "3.", "ADJOURN"),
    ]);
    expect(special.items.map((i) => [i.itemNumber, i.section])).toEqual([
      ["1.", null],
      ["2.", null],
      ["D.1", null],
      ["D.2", null],
      ["3.", null],
    ]);
    expect(by.has("2.") && by.has("PR.3")).toBe(true);
    expect(by.get("2.")).toBeNull();
    expect(by.get("PR.3")).toBeNull();
  });

  it("heads lettered items under roman headings past a stale meeting title (Sitka AK, event 7730)", () => {
    const p = parseRows([
      lrow(1, 1, null, "REGULAR MEETING"),
      lrow(2, 2, "I.", "CALL TO ORDER"),
      lrow(17, 3, "II.", "FLAG SALUTE"),
      lrow(3, 5, "IV.", "ROLL CALL"),
      lrow(4, 6, "V.", "CORRESPONDENCE/AGENDA CHANGES"),
      lrow(5, 7, null, "Reminders, Calendars, and General Correspondence", 10),
      lrow(
        6,
        9,
        "VII.",
        "SPECIAL REPORTS: Government to Government, Municipal Boards/Commissions, Committees, Student Representative",
      ),
      lrow(7, 10, null, "Department Quarterly Reports - Public Works", 11),
      // The consent block records its motion: it stays an item and still heads "A".
      lrow(8, 12, "IX.", "CONSENT AGENDA", undefined, { EventItemPassedFlag: 1 }),
      lrow(9, 13, "A", "Approve the minutes of the September 22 Assembly meeting", 12),
      lrow(10, 14, "X.", "BOARD, COMMISSION, COMMITTEE APPOINTMENTS"),
      lrow(11, 15, "XI.", "UNFINISHED BUSINESS:"),
      lrow(12, 16, "B", "Amending Title 22, Zoning", 13),
      lrow(13, 17, "C", "Making supplemental appropriations", 14),
      lrow(18, 22, "H", "Recognition of outgoing Mayor", 17),
      lrow(14, 23, "XII.", "NEW BUSINESS:"),
      lrow(15, 24, "I", "Oath of Office - Newly Elected Officials", 15),
      lrow(16, 25, "J", "Discussion / Direction / Decision on the vacant seat", 16),
    ]);
    // "REGULAR MEETING" heads nothing past "I. CALL TO ORDER"; the ALL-CAPS acts are headings of
    // a sectioned agenda; numbers that run on (A to J) stay as printed.
    expect(p.items.map((i) => [i.vendorItemId, i.itemNumber, i.section])).toEqual([
      ["5", null, "CORRESPONDENCE/AGENDA CHANGES"],
      [
        "7",
        null,
        "SPECIAL REPORTS: Government to Government, Municipal Boards/Commissions, Committees, Student Representative",
      ],
      ["8", "IX.", null],
      ["9", "A", "CONSENT AGENDA"],
      ["12", "B", "UNFINISHED BUSINESS:"],
      ["13", "C", "UNFINISHED BUSINESS:"],
      ["18", "H", "UNFINISHED BUSINESS:"],
      ["15", "I", "NEW BUSINESS:"],
      ["16", "J", "NEW BUSINESS:"],
    ]);
  });

  it("gives numbered rows with no matter their unnumbered heading (Ann Arbor MI, event 14224)", () => {
    expect(
      sectionsOf([
        lrow(1, 1, null, "APPROVAL OF MINUTES"),
        lrow(2, 5, null, "Committee Meeting Minutes of September", 10, { EventItemPassedFlag: 1 }),
        lrow(3, 6, null, "UNFINISHED BUSINESS"),
        lrow(4, 7, "1", "Policy Agenda Feedback and Discussion"),
        lrow(5, 8, null, "NEW BUSINESS"),
        lrow(6, 9, "1", "State Legislative Update"),
        lrow(7, 10, "2", "Federal Legislative Update"),
      ]),
    ).toEqual({
      "2": "APPROVAL OF MINUTES",
      "4": "UNFINISHED BUSINESS",
      "6": "NEW BUSINESS",
      "7": "NEW BUSINESS",
    });
  });

  it("keeps numbers unique when some headings restart and others run on", () => {
    const p = parseRows([
      lrow(1, 1, "A.", "OLD BUSINESS"),
      lrow(2, 2, "1.", "Paving bid", 10),
      lrow(3, 3, "2.", "Sewer bid", 11),
      lrow(4, 4, "B.", "NEW BUSINESS"),
      lrow(5, 5, "1.", "A lease", 12),
      lrow(6, 6, "C.", "COMMITTEE REPORTS"),
      lrow(7, 7, "3.", "Finance report", 13),
    ]);
    expect(p.items.map((i) => [i.itemNumber, i.section])).toEqual([
      ["A.1", "OLD BUSINESS"],
      ["A.2", "OLD BUSINESS"],
      ["B.1", "NEW BUSINESS"],
      ["C.3", "COMMITTEE REPORTS"],
    ]);
  });

  it("gives a numbered act or note no meeting title for its section", () => {
    expect(
      sectionsOf([
        lrow(1, 1, null, "REGULAR SESSION"),
        lrow(2, 2, "1", "Public Comment"),
        lrow(3, 3, "2", "Mayor's Report"),
        lrow(4, 4, "3", "An ordinance on fences", 10),
      ]),
    ).toEqual({ "2": null, "3": null, "4": "REGULAR SESSION" });
  });

  it("does not let a heading's running numbers take the agenda's next items (review)", () => {
    // B. COUNCIL is a lettered part of 7. REPORTS: 8. and 9. are 7.'s siblings.
    expect(
      sectionsOf([
        lrow(1, 1, "6.", "Ordinance 2026-4", 9),
        lrow(2, 2, "7.", "REPORTS"),
        lrow(3, 3, "A.", "MAYOR"),
        lrow(4, 4, "B.", "COUNCIL"),
        lrow(5, 5, "8.", "Ordinance 2026-5", 10),
        lrow(6, 6, "9.", "Resolution 2026-9", 11),
        lrow(7, 7, "10.", "ADJOURNMENT"),
      ]),
    ).toMatchObject({ "1": null, "5": null, "6": null });
    // The minutes' rows (no sequence) repeat a number: they take their agenda item's section
    // (chief's ruling 2026-12-22; it was none) and change no other number.
    const base = [
      lrow(90, 0, "II.", "FLAG SALUTE"),
      lrow(1, 1, "IX.", "CONSENT AGENDA"),
      lrow(2, 2, "A", "Approve minutes", 12),
      lrow(3, 3, "XI.", "UNFINISHED BUSINESS:"),
      lrow(4, 4, "B", "Amending Title 22", 13),
      lrow(5, 5, "C", "Supplemental", 14),
      lrow(6, 6, "XII.", "NEW BUSINESS:"),
      lrow(7, 7, "D", "Oath of office", 15),
    ];
    const minutes = lrow(8, null, "B", "Amending Title 22", 13, { EventItemPassedFlag: 1 });
    const without = parseRows(base).items.map((i) => [i.vendorItemId, i.itemNumber, i.section]);
    const withMinutes = parseRows([...base, minutes]).items.map((i) => [
      i.vendorItemId,
      i.itemNumber,
      i.section,
    ]);
    expect(without).toEqual([
      ["2", "A", "CONSENT AGENDA"],
      ["4", "B", "UNFINISHED BUSINESS:"],
      ["5", "C", "UNFINISHED BUSINESS:"],
      ["7", "D", "NEW BUSINESS:"],
    ]);
    expect(withMinutes).toEqual([...without, ["8", "B", "UNFINISHED BUSINESS:"]]);
  });

  it("gives numbered rows with no matter a section only where their numbers start under it (review)", () => {
    expect(
      sectionsOf([
        lrow(1, 1, null, "CONSENT CALENDAR"),
        lrow(2, 2, "1.", "Approve contract", 10),
        lrow(3, 3, "2.", "Public Comment"),
        lrow(4, 4, "3.", "Council Member Reports"),
        lrow(5, 5, "4.", "Closed Session"),
      ]),
    ).toEqual({ "2": "CONSENT CALENDAR", "3": null, "4": null, "5": null });
    // Under a meeting's title, never.
    expect(
      sectionsOf([
        lrow(1, 1, null, "Regular Meeting of the Board"),
        lrow(2, 2, "1", "Public Comment"),
        lrow(3, 3, "2", "Treasurer's Report"),
      ]),
    ).toEqual({ "2": null, "3": null });
  });

  it("takes no instruction, act-like name or 'End of ...' section name for an act or an end (review)", () => {
    expect(
      sectionsOf([
        lrow(1, 1, null, "CONSENT CALENDAR"),
        lrow(2, 2, "1.", "Approve contract", 10),
        lrow(
          3,
          3,
          null,
          "PUBLIC COMMENT: Members of the public may address the Council on any item; speakers are limited to 3 minutes each.",
        ),
        lrow(4, 4, "2.", "Approve lease", 11),
      ]),
    ).toEqual({ "2": "CONSENT CALENDAR", "4": "CONSENT CALENDAR" });
    expect(
      sectionsOf([
        lrow(1, 1, null, "NEW BUSINESS"),
        lrow(2, 2, null, "END OF YEAR REPORTS"),
        lrow(3, 3, "1.", "Report X", 10),
        lrow(4, 4, null, "Pledge cards distribution program"),
        lrow(5, 5, "2.", "Report Y", 11),
      ]),
    ).toEqual({ "3": "END OF YEAR REPORTS", "5": "Pledge cards distribution program" });
    // A numbered roll call inside a section leaves it standing.
    expect(
      sectionsOf([
        lrow(1, 1, null, "CLOSED SESSION"),
        lrow(2, 2, "1.", "Roll Call"),
        lrow(3, 3, "2.", "Conference with legal counsel", 10),
      ]),
    ).toEqual({ "2": null, "3": "CLOSED SESSION" });
    // An end marker naming the heading above it ends it.
    expect(
      sectionsOf([
        lrow(1, 1, null, "Fire Chief Report"),
        lrow(2, 2, "1.", "Station 3 update", 10),
        lrow(3, 3, null, "End of Fire Chief Report"),
        lrow(4, 4, "2.", "Budget hearing", 11),
      ]),
    ).toEqual({ "2": "Fire Chief Report", "4": null });
  });

  it("sections the second 60-item check's four misses as their agendas print them", () => {
    const byTitle = (text: string) => {
      const p = parseLegistarItems(text);
      return (start: string) => p.items.find((i) => i.title.startsWith(start))!;
    };
    // Sitka AK (event 7730): no stale "REGULAR MEETING" anywhere.
    const sitka = byTitle(SITKA);
    expect(parseLegistarItems(SITKA).items.map((i) => i.section)).not.toContain("REGULAR MEETING");
    expect(sitka("Department Quarterly Reports").section).toMatch(/^SPECIAL REPORTS:/);
    expect(sitka("Approve the minutes of the September 22")).toMatchObject({
      itemNumber: "A",
      section: "CONSENT AGENDA",
    });
    expect(sitka("Amending Title 22")).toMatchObject({
      itemNumber: "B",
      section: "UNFINISHED BUSINESS:",
    });
    expect(sitka("Oath of Office")).toMatchObject({ itemNumber: "I", section: "NEW BUSINESS:" });
    // Allentown PA (event 6148): a roll call row is no section.
    for (const i of parseLegistarItems(ALLENTOWN).items) expect(i.section).toBeNull();
    // Ann Arbor MI (event 14224): numbered rows under unnumbered headings.
    const a2 = byTitle(A2GOV);
    expect(a2("Policy Agenda Feedback").section).toBe("UNFINISHED BUSINESS");
    expect(a2("State Legislative Update").section).toBe("NEW BUSINESS");
    expect(a2("Federal Legislative Update").section).toBe("NEW BUSINESS");
    // West Allis WI (event 9111): lettered headings over the agenda's running numbers; the
    // headings are not items.
    const wa = parseLegistarItems(WEST_ALLIS).items;
    expect(wa.map((i) => [i.itemNumber, i.section]).sort()).toEqual([
      ["1.", "APPROVAL OF MINUTES"],
      ["2.", "MATTERS FOR DISCUSSION/ACTION"],
    ]);
  });

  it("takes no sub-letter, blank row or notice for a heading, and no body for a bare row's section (second review)", () => {
    // Lower-case sub-letters under a digit item are its parts, not headings over the next items.
    const p = parseRows([
      lrow(1, 1, "A.", "CALL TO ORDER"),
      lrow(2, 2, "B.", "ROLL CALL"),
      lrow(3, 3, "1.", "Ordinance 2026-4", 9),
      lrow(4, 4, "2.", "REPORTS"),
      lrow(5, 5, "a.", "Mayor"),
      lrow(6, 6, "b.", "Council"),
      lrow(7, 7, "3.", "Ordinance 2026-5", 10),
      lrow(8, 8, "4.", "Resolution 2026-9", 11),
    ]);
    expect(p.items.filter((i) => i.matterId).map((i) => [i.itemNumber, i.section])).toEqual([
      ["1.", null],
      ["3.", null],
      ["4.", null],
    ]);
    const q = parseRows([
      lrow(1, 1, "A.", "CALL TO ORDER"),
      lrow(2, 2, "B.", "NEW BUSINESS"),
      lrow(3, 3, "1.", "Ordinance X", 10),
      lrow(4, 4, "a.", "Public hearing on X"),
      lrow(5, 5, "2.", "Resolution Y", 11),
      lrow(6, 6, "C.", "OLD BUSINESS"),
      lrow(7, 7, "3.", "Ordinance Z", 12),
    ]);
    expect(q.items.filter((i) => i.matterId).map((i) => [i.itemNumber, i.section])).toEqual([
      ["1.", "NEW BUSINESS"],
      ["2.", "NEW BUSINESS"],
      ["3.", "OLD BUSINESS"],
    ]);
    // A blank row is no heading (nor an item), and leaves restarted numbers prefixed.
    const blank = parseRows([
      lrow(1, 1, "A.", "OLD BUSINESS"),
      lrow(2, 2, "1.", "Paving", 10),
      lrow(3, 3, "2.", "Sewer", 11),
      { ...lrow(4, 4, "B.", ""), EventItemTitle: null },
      lrow(5, 5, "3.", "Lease", 12),
    ]);
    expect(blank.items.map((i) => i.itemNumber)).toEqual(["A.1", "A.2", "3."]);
    // A notice is no heading, however capitalised its label.
    expect(
      sectionsOf([
        lrow(
          1,
          1,
          null,
          "TELECONFERENCE NOTICE: Members of the public who wish to participate remotely, see the instructions below",
        ),
        lrow(2, 2, "1.", "CALL TO ORDER"),
        lrow(3, 3, "2.", "Ordinance", 10),
      ]),
    ).toEqual({ "2": null, "3": null });
    // A body's name heads its matters (as on main) but not its bare acts and notes.
    expect(
      sectionsOf([
        lrow(1, 1, null, "BUDGET AND FINANCE COMMITTEE"),
        lrow(2, 2, "1", "Call to Order"),
        lrow(3, 3, "2", "Discussion of 2027 budget"),
        lrow(4, 4, "3", "Public Comment"),
      ]),
    ).toEqual({ "2": null, "3": null, "4": null });
  });

  it("ends a heading at an act however it is worded or recorded (second review)", () => {
    for (const act of [
      "FLAG SALUTE",
      "Salute to the Flag",
      "Invocation by Pastor John Smith",
      "Pledge of Allegiance led by Councilmember Lee",
      "Adjournment in Memory of John Doe",
      "Roll Call of Members",
    ]) {
      expect(
        sectionsOf([
          lrow(1, 1, null, "PRESENTATIONS"),
          lrow(2, 2, null, act),
          lrow(3, 3, "1.", "An ordinance", 10),
        ]),
      ).toEqual({ "3": null });
    }
    // Recorded with an action: still an act.
    expect(
      sectionsOf([
        lrow(1, 1, null, "PRESENTATIONS"),
        lrow(2, 2, null, "Roll Call", undefined, { EventItemActionName: "Present" }),
        lrow(3, 3, "1.", "An ordinance", 10),
      ]),
    ).toMatchObject({ "3": null });
  });

  it("reads the 800-meeting replay's remaining misses (numbered acts, breaks, start times)", () => {
    // Columbia MO: matters printed under "I. CALL TO ORDER" sit under it (as on main).
    expect(
      sectionsOf([
        lrow(1, 1, "I.", "CALL TO ORDER"),
        lrow(2, 2, null, "This item is open to the public: Motion", 10),
        lrow(3, 3, "II.", "ADJOURNMENT"),
      ]),
    ).toMatchObject({ "2": "CALL TO ORDER" });
    // Hernando Co FL: a lunch break heads nothing and ends no section. ("Introductions" stays a
    // possible heading: Riverside CA prints "INTRODUCTION" over a recognition item.)
    const vab = parseRows([
      lrow(1, 1, "A.", "CALL TO ORDER"),
      lrow(2, 2, null, "Introductions"),
      lrow(3, 3, "B.", "REAL PROPERTY VALUATION - COMMERCIAL"),
      lrow(4, 4, "1.", "Petition No. 26-008", 10),
      lrow(5, 5, "2.", "Petition No. 26-010", 11),
      lrow(6, 6, "C.", "LUNCH"),
      lrow(7, 7, "3.", "Petition No. 26-194", 12),
      lrow(8, 8, "D.", "ADJOURNMENT"),
      lrow(9, 9, null, "RECESS"),
    ]);
    expect(vab.items.map((i) => [i.itemNumber, i.section])).toEqual([
      ["B.1", "REAL PROPERTY VALUATION - COMMERCIAL"],
      ["B.2", "REAL PROPERTY VALUATION - COMMERCIAL"],
      ["B.3", "REAL PROPERTY VALUATION - COMMERCIAL"],
    ]);
    // Unnumbered, timed or decided, a break ends no heading either.
    for (const br of [
      lrow(3, 3, null, "RECESS"),
      lrow(3, 3, null, "10:30 A.M. RECESS"),
      lrow(3, 3, null, "Lunch Break"),
      lrow(3, 3, null, "RECESS", undefined, { EventItemActionName: "recessed" }),
    ]) {
      expect(
        sectionsOf([
          lrow(1, 1, null, "PUBLIC HEARINGS"),
          lrow(2, 2, null, "Ordinance 1", 10),
          br,
          lrow(4, 4, null, "Ordinance 2", 11),
        ]),
      ).toEqual({ "2": "PUBLIC HEARINGS", "4": "PUBLIC HEARINGS" });
    }
    // "C. LUNCH:" / "C. LUNCH RECESS" are breaks too, never a continued heading.
    for (const lunch of ["LUNCH:", "LUNCH RECESS"]) {
      const p = parseRows([
        lrow(1, 1, "B.", "PETITIONS"),
        lrow(2, 2, "1.", "Petition 1", 10),
        lrow(3, 3, "C.", lunch),
        lrow(4, 4, "2.", "Petition 2", 11),
      ]);
      expect(p.items.map((i) => i.section)).toEqual(["PETITIONS", "PETITIONS"]);
    }
    // Sonoma Co CA: a start time before the name hides no heading.
    expect(
      sectionsOf([
        lrow(1, 1, "IV.", "PUBLIC COMMENT ON CONSENT CALENDAR ITEMS"),
        lrow(2, 2, "V.", "9:00 A.M. CONSENT CALENDAR"),
        lrow(3, 3, "1.", "Steamer Landing Grant", 10),
        lrow(4, 4, "VI.", "9:10 A.M. - PRESENTATIONS/GOLD RESOLUTIONS"),
        lrow(5, 5, "2.", "Gold Resolutions", 11),
      ]),
    ).toEqual({
      "3": "9:00 A.M. CONSENT CALENDAR",
      "5": "9:10 A.M. - PRESENTATIONS/GOLD RESOLUTIONS",
    });
  });

  it("reads timed acts and moves between bodies as acts, and notes as no heading (#255 review)", () => {
    // Tehama Co CA: moving to another body heads nothing and ends nothing.
    expect(
      sectionsOf([
        lrow(1, 1, null, "REGULAR AGENDA"),
        lrow(2, 2, "20.", "Sheriff's Office", 10),
        lrow(
          3,
          3,
          null,
          "10:56 A.M. RECESS to convene as the Tehama County Air Pollution Control District",
        ),
        lrow(4, 4, "24.", "Air district item", 11),
        lrow(
          5,
          5,
          null,
          "10:58 A.M. ADJOURN to reconvene as the Tehama County Board of Supervisors",
        ),
        lrow(6, 6, "25.", "Administration", 12),
      ]),
    ).toEqual({ "2": "REGULAR AGENDA", "4": "REGULAR AGENDA", "6": "REGULAR AGENDA" });
    // A timed call to order is an act: no section for the items after it.
    expect(
      sectionsOf([
        lrow(1, 1, null, "9:00 A.M. CALL TO ORDER"),
        lrow(2, 2, "1.", "Approve minutes", 10),
      ]),
    ).toEqual({ "2": null });
    const sonoma = parseRows([
      lrow(1, 1, "I.", "9:00 A.M. CALL TO ORDER"),
      lrow(2, 2, "1.", "Proclamation", 10),
      lrow(3, 3, "II.", "CONSENT"),
      lrow(4, 4, "1.", "A contract", 11),
    ]);
    expect(sonoma.items.map((i) => [i.vendorItemId, i.section])).toEqual(
      expect.arrayContaining([
        ["2", null],
        ["4", "CONSENT"],
      ]),
    );
    // El Dorado Co CA: a timed note is no heading.
    expect(
      sectionsOf([
        lrow(1, 1, null, "AGENDA ITEMS"),
        lrow(2, 2, "3.", "Item three", 10),
        lrow(
          3,
          3,
          null,
          "3:30 P.M. TIME ALLOCATION (Items will not be heard prior to the time stated)",
        ),
        lrow(4, 4, "4.", "Item four", 11),
      ]),
    ).toEqual({ "2": "AGENDA ITEMS", "4": "AGENDA ITEMS" });
    // Contra Costa: a numbered roll call heads no matter printed after it.
    expect(
      sectionsOf([
        lrow(1, 1, "1.", "Roll Call and Introductions"),
        lrow(2, 2, null, "Adoption of October 28, 2026 meeting minutes", 10, {
          EventItemPassedFlag: 1,
        }),
        lrow(3, 3, "2.", "Updates", 11),
      ]),
    ).toMatchObject({ "2": null });
    // Sonoma Co CA: inside a numbered section, its items stay in it (as Napa's departments under
    // CONSENT CALENDAR, on main and before #254).
    expect(
      sectionsOf([
        lrow(1, 1, "V.", "9:00 A.M. CONSENT CALENDAR"),
        lrow(2, 2, "1.", "Grant", 10),
        lrow(3, 3, null, "APPOINTMENTS/REAPPOINTMENTS"),
        lrow(4, 4, "2.", "Appoint a commissioner", 11),
        lrow(5, 5, "VI.", "REGULAR CALENDAR"),
        lrow(6, 6, "3.", "An ordinance", 12),
      ]),
    ).toEqual({
      "2": "9:00 A.M. CONSENT CALENDAR",
      "4": "9:00 A.M. CONSENT CALENDAR",
      "6": "REGULAR CALENDAR",
    });
  });

  it("reads the reshape dry run's misses: timed calendar lines, labelled calls to order", () => {
    // Arapahoe Co CO: a timed line in mixed case is a calendar entry, no heading.
    expect(
      sectionsOf([
        lrow(1, 1, null, "STUDY SESSION TOPICS"),
        lrow(
          2,
          2,
          null,
          "12:00 PM Administrative Meeting with HR on Medical Advisory Committee and Survey",
        ),
        lrow(3, 3, null, "2:30 PM* 2026 Community Services Block Grant Community Needs", 10),
      ]),
    ).toEqual({ "3": "STUDY SESSION TOPICS" });
    // Northfield MN: a session label before the call to order is no heading. The consent row
    // records its motion and heads the consent items (tasks/odw-legistar-headings-4: in event of
    // 2026-12-01, items 2-15 under it were read as "PRESENTATIONS", the heading before it).
    expect(
      sectionsOf([
        lrow(1, 1, null, "6:00 PM - REGULAR AGENDA CALL TO ORDER AND ROLL CALL"),
        lrow(2, 2, null, "APPROVAL OF AGENDA", undefined, { EventItemPassedFlag: 1 }),
        lrow(3, 3, null, "CONSENT AGENDA", undefined, { EventItemPassedFlag: 1 }),
        lrow(4, 4, "1.", "Consider Approval of July 7, 2026 Minutes", 10),
      ]),
    ).toEqual({ "4": "CONSENT AGENDA" });
    expect(
      sectionsOf([
        lrow(1, 1, null, "PRESENTATIONS"),
        lrow(2, 2, "1.", "Oath of Office Ceremony", 9),
        lrow(3, 3, null, "CONSENT AGENDA", undefined, { EventItemPassedFlag: 1 }),
        lrow(4, 4, "2.", "Consider Approval of November 9, 2026 Minutes", 10),
      ]),
    ).toEqual({ "2": "PRESENTATIONS", "4": "CONSENT AGENDA" });
    // Riverside CA: "MAYOR CALLS MEETING TO ORDER" is the call to order.
    expect(
      sectionsOf([
        lrow(1, 1, null, "PRESENTATION"),
        lrow(2, 2, null, "MAYOR CALLS MEETING TO ORDER"),
        lrow(3, 3, "1", "A matter", 10),
      ]),
    ).toEqual({ "3": null });
    // Timed ALL-CAPS headings stay headings.
    expect(
      sectionsOf([
        lrow(
          1,
          1,
          null,
          "2:00 PM TIME CERTAIN ITEM(S) (Or as soon thereafter as the agenda permits)",
        ),
        lrow(2, 2, "23", "A resolution", 10),
      ]),
    ).toEqual({
      "2": "2:00 PM TIME CERTAIN ITEM(S) (Or as soon thereafter as the agenda permits)",
    });
  });

  it("gives a passing motion to hold an item no result (Milwaukee: flag 1, HELD TO CALL OF THE CHAIR)", () => {
    const p = parseLegistarItems(MILWAUKEE);
    const held = p.items.find((i) => i.itemNumber === "17.")!;
    expect(held).toMatchObject({
      action: "HELD TO CALL OF THE CHAIR",
      outcome: null,
      outcomeRaw: null,
    });
    expect(p.items.find((i) => i.itemNumber === "1.")!.outcome).toBe("passed");
    // A failed motion stays failed whatever its action says.
    const failed = parseLegistarItems(
      JSON.stringify([
        {
          EventItemId: 1,
          EventItemAgendaNumber: "1.",
          EventItemTitle: "Ordinance 12",
          EventItemMatterId: 9,
          EventItemPassedFlag: 0,
          EventItemActionName: "referred",
        },
      ]),
    );
    expect(failed.items[0]!.outcome).toBe("failed");
  });

  describe("heading patterns from the 2026 backfill check (tasks/odw-legistar-headings-4)", () => {
    const sections = (text: string) =>
      new Map(parseLegistarItems(text).items.map((i) => [i.itemNumber ?? i.title, i.section]));

    it("reads a heading row's first line when it names a section (St Paul: CONSENT AGENDA, then an explanation)", () => {
      const s = sections(ST_PAUL);
      expect(s.get("1")).toBe("COMMUNICATIONS & RECEIVE/FILE");
      for (const n of ["2", "15", "29"]) expect(s.get(n)).toBe("CONSENT AGENDA");
      for (const n of ["30", "33"]) expect(s.get(n)).toBe("Final Adoption");
      for (const n of ["34", "41"]) expect(s.get(n)).toBe("PUBLIC HEARINGS");
      for (const n of ["42", "60"]) expect(s.get(n)).toBe("LEGISLATIVE HEARING CONSENT AGENDA");
      const tally = new Map<string | null, number>();
      for (const v of s.values()) tally.set(v, (tally.get(v) ?? 0) + 1);
      expect(tally.get("Final Adoption")).toBe(4);
    });

    it("never takes a notice's first line for a heading, ALL CAPS or not", () => {
      const p = parseRows([
        lrow(
          1,
          1,
          null,
          "MISSION STATEMENT\r\nThe City is committed to providing high quality services.",
        ),
        lrow(2, 2, "1.", "Contract with Acme", 10),
        lrow(3, 3, null, "NOTICE TO PERSONS WITH A DISABILITY\r\nRequests for assistance ..."),
        lrow(4, 4, "2.", "Lease of City Hall annex", 11),
        lrow(5, 5, null, "Public Comment\r\nMembers of the public may address the Council."),
        lrow(6, 6, "3.", "Paving bid", 12),
      ]);
      expect(p.items.map((i) => i.section)).toEqual([null, null, null]);
    });

    it("never takes a notice naming a section, or an item's own second line, for a heading", () => {
      const p = parseRows([
        lrow(1, 1, null, "Notice of Public Hearings\r\nPersons wishing to speak may sign up."),
        lrow(2, 2, "1.", "Contract with Acme", 10),
        lrow(3, 3, null, "OLD BUSINESS"),
        lrow(4, 4, "2.", "Lease", 11),
        lrow(5, 5, null, "Speaker sign-up for public hearings\r\nCards are at the door."),
        lrow(6, 6, "3.", "Paving bid", 12),
      ]);
      expect(p.items.map((i) => i.section)).toEqual([null, "OLD BUSINESS", "OLD BUSINESS"]);
      // A numbered row whose second line is the item itself stays an item, title whole.
      const q = parseRows([
        lrow(1, 1, "1.", "CALL TO ORDER"),
        lrow(2, 2, "2.", "CONSENT CALENDAR"),
        lrow(3, 3, "2.1", "Minutes", 10),
        lrow(4, 4, "3.", "Public Hearing\r\nOrdinance 2026-14 rezoning 123 Main St"),
        lrow(5, 5, "4.", "Contract with Acme", 11),
      ]);
      expect(q.items.map((i) => i.title)).toContain(
        "Public Hearing Ordinance 2026-14 rezoning 123 Main St",
      );
    });

    it("reads a dash-numbered row like an unnumbered one (Castle Rock: '-  TOWN MANAGER'S REPORT')", () => {
      const s = sections(CASTLE_ROCK);
      for (const n of ["1.", "2.", "3."]) expect(s.get(n)).toBe("TOWN MANAGER'S REPORT");
      // The consent block's motion row ("CONSENT CALENDAR", approved) heads the consent items.
      for (const n of ["4.", "9."]) expect(s.get(n)).toBe("CONSENT CALENDAR");
      for (const n of ["10.", "12."]) {
        expect(s.get(n)).toBe(
          "PRESENTATION OF PROCLAMATIONS TO DEPARTING MAYOR AND COUNCILMEMBERS",
        );
      }
      expect(s.get("13.")).toBe("SWEARING IN OF ELECTED MAYOR AND COUNCILMEMBERS");
      // "-  CALL TO ORDER / ROLL CALL" is an act: it ends the heading above, as unnumbered acts do.
      expect(s.get("14.")).toBeNull();
    });

    it("keeps a decided numbered group row an item, and a bullet no heading", () => {
      const p = parseRows([
        lrow(1, 1, "•", "COUNCIL REPORTS"),
        lrow(2, 2, "1.", "Contract with Acme", 10),
        lrow(3, 3, "2.", "CONSENT AGENDA", undefined, {
          EventItemPassedFlag: 1,
          EventItemActionName: "approved",
        }),
        lrow(4, 4, null, "Minutes of May 1", 11),
      ]);
      // Numbered, it stays an item with its result (Sitka), and heads the unnumbered matters under
      // it (Ashe Co NC: "III. Consent Agenda", approved).
      expect(p.items.map((i) => [i.title, i.outcome, i.section])).toEqual([
        ["Contract with Acme", null, null],
        ["CONSENT AGENDA", "passed", null],
        ["Minutes of May 1", null, "CONSENT AGENDA"],
      ]);
    });

    it("takes 'No <section>' for a statement that ends the heading (Oklahoma Co: 'No New Business')", () => {
      const s = sections(OKLAHOMA_CO);
      expect(s.get("2.")).toBe("Recurring Agenda Items:");
      // "Consent Agenda\r\nItems on the consent agenda ..." (its motion approved) heads 5-15.
      for (const n of ["5.", "15."]) expect(s.get(n)).toBe("Consent Agenda");
      // Printed under its own district, one of the department rows (part 4, 6).
      expect(s.get("16.")).toBe("District No. 3");
      for (const n of ["19.", "22.", "24."]) expect(s.get(n)).toBeNull();
      expect([...s.values()]).not.toContain("No New Business");
    });

    it("reads a heading that only starts with 'No' as any other heading", () => {
      const p = parseRows([
        lrow(1, 1, null, "NEW BUSINESS"),
        lrow(2, 2, "1.", "Contract with Acme", 10),
        lrow(3, 3, null, "NO WAKE ZONE HEARINGS"),
        lrow(4, 4, "2.", "Lake ordinance", 11),
        lrow(5, 5, null, "Noise Ordinance Hearings"),
        lrow(6, 6, "3.", "Amend noise limits", 12),
      ]);
      expect(p.items.map((i) => i.section)).toEqual([
        "NEW BUSINESS",
        "NO WAKE ZONE HEARINGS",
        "Noise Ordinance Hearings",
      ]);
    });

    it("takes an empty lettered 'Items Requiring Committee Action' for a heading, not an item (Dane)", () => {
      const p = parseLegistarItems(DANE_COMMITTEE);
      const titles = p.items.map((i) => i.title);
      expect(titles).not.toContain("Items Requiring Committee Action");
      expect(titles).toContain("Fund Transfers");
      expect(looksLikeItemGroup("Items Requiring Committee Action")).toBe(true);
      expect(looksLikeItemGroup("Items Requiring Council Action:")).toBe(true);
      expect(looksLikeItemGroup("Items Requiring Action")).toBe(true);
      expect(looksLikeItemGroup("Items Requiring Further Study by Staff")).toBe(false);
    });
  });

  it("refuses a response that is not an array", () => {
    expect(() => parseLegistarItems("{}")).toThrow();
    expect(() => parseLegistarItems("<html>")).toThrow();
  });
});

describe("parseLegistarVotes", () => {
  it("reads each member's vote and skips members with no value", () => {
    const v = parseLegistarVotes(RR_VOTES);
    expect(v.length).toBe(7);
    expect(v[0]).toEqual({
      motionSeq: 0,
      motion: null,
      personName: "Craig Morgan",
      vote: "yes",
      voteRaw: "Aye",
      sourceItemId: "57091",
    });
    expect(v.map((x) => x.personName)).not.toContain("Vacant Seat");
  });

  it("records the item each roll call was taken on (VoteEventItemId), or null", () => {
    const one = (extra: Record<string, unknown>) =>
      parseLegistarVotes(
        JSON.stringify([{ VotePersonName: "A Member", VoteValueName: "Aye", ...extra }]),
      )[0]!.sourceItemId;
    expect(one({ VoteEventItemId: 119611 })).toBe("119611");
    expect(one({ VoteEventItemId: " 119611 " })).toBe("119611");
    expect(one({})).toBeNull();
    expect(one({ VoteEventItemId: null })).toBeNull();
    expect(one({ VoteEventItemId: "x1" })).toBeNull();
    expect(one({ VoteEventItemId: 1.5 })).toBeNull();
  });
});

describe("legistarEventItemIds", () => {
  it("lists every row's EventItemId, rows the parser drops included, and nothing from junk", () => {
    const ids = legistarEventItemIds(RR_ITEMS);
    expect(ids.length).toBe((RR_ITEMS.match(/"EventItemId"/g) ?? []).length);
    expect(ids).toContain("57078");
    expect(legistarEventItemIds('[{"EventItemId": 5}, {"EventItemId": "6"}, {}]')).toEqual(["5"]);
    expect(legistarEventItemIds("<html>")).toEqual([]);
    expect(legistarEventItemIds('{"a": 1}')).toEqual([]);
  });
});

describe("classifyVoteSource", () => {
  const meeting = new Set(["119611", "119624"]);
  it.each([
    ["119624", "119624", "direct"],
    ["119624", null, "direct"],
    ["119624", undefined, "direct"],
    ["119624", "119611", "inherited"],
    ["102896", "102964", "misattributed"],
  ] as const)("requested %s, taken on %s -> %s", (requested, source, want) => {
    expect(classifyVoteSource(requested, source, meeting)).toBe(want);
  });
  it("only ever gives a class the vocabulary lists", () => {
    const got = new Set(
      [
        ["a", "a"],
        ["a", "119611"],
        ["a", "b"],
      ].map(([r, src]) => classifyVoteSource(r!, src, meeting)),
    );
    expect([...got].sort()).toEqual([...AGENDA_VOTE_ATTRIBUTIONS].sort());
  });
});

describe("Legistar: a slot for speakers heads no other business (gate of 2026-12-22)", () => {
  type R = [
    num: string | null,
    title: string,
    matter?: number,
    type?: string,
    flag?: number | undefined,
  ];
  const sections = (rows: R[], copies: [title: string, matter: number][] = []) =>
    Object.fromEntries(
      parseLegistarItems(
        JSON.stringify([
          ...rows.map(([num, title, matter, type, flag], i) => ({
            EventItemId: i + 1,
            EventItemAgendaSequence: i + 1,
            EventItemAgendaNumber: num,
            EventItemTitle: title,
            EventItemMatterId: matter || null,
            EventItemMatterType: type ?? null,
            EventItemPassedFlag: flag ?? null,
          })),
          ...copies.map(([title, matter], i) => ({
            EventItemId: 900 + i,
            EventItemAgendaSequence: null,
            EventItemMinutesSequence: 900 + i,
            EventItemAgendaNumber: null,
            EventItemTitle: title,
            EventItemMatterId: matter,
            EventItemPassedFlag: 1,
          })),
        ]),
      ).items.map((i) => [i.title, i.section]),
    );

  it.each([
    "PUBLIC COMMENT",
    "Public Comments",
    "PUBLIC COMMENTS ON AGENDA ITEMS (For Non-Public Hearing Items)",
    "Public Comment (Consent Items Only)",
    "Comments by the General Public",
    "CITIZENS TO BE HEARD",
    "OPEN FORUM",
    "COUNCIL COMMENTS",
    "ADDITIONAL UNSCHEDULED PUBLIC APPEARANCES",
    "PUBLIC PARTICIPATION ON NON-AGENDA ITEMS",
    "DURING THIS TIME, MEMBERS OF THE PUBLIC ARE INVITED TO ADDRESS THE COMMISSION ON ANY ITEM.",
    "ORAL COMMUNICATIONS",
    "CITY COUNCIL COMMENTS",
    "COMMENTS FROM COUNCIL MEMBERS",
    "CALL TO THE PUBLIC",
    "PUBLIC COMMENT/OPEN FORUM",
    "V. PUBLIC COMMENT",
  ])("%s heads no matter, on the agenda or copied by the minutes", (slot) => {
    const s = sections(
      [
        [null, "CALL TO ORDER"],
        [null, slot],
        [null, "election of a chair", 1],
        ["2.", "a rezoning", 2],
        [null, "NEW BUSINESS"],
        [null, "a contract", 3],
      ],
      [["the election again", 1]],
    );
    expect(s).toEqual({
      "election of a chair": null,
      "a rezoning": null,
      "a contract": "NEW BUSINESS",
      "the election again": null,
    });
  });

  it("the heading printed right above the slot goes on under it; one with its own items does not", () => {
    const s = sections([
      [null, "CONSENT AGENDA"],
      [null, "Public Comment (Consent Items Only)"],
      ["4.", "expenditure lists", 1],
      [null, "REPORTS"],
      ["5.", "a report", 2],
      [null, "Public Comment"],
      ["6.", "a rezoning", 3],
    ]);
    expect(s).toEqual({
      "expenditure lists": "CONSENT AGENDA",
      "a report": "REPORTS",
      "a rezoning": null,
    });
  });

  it("a slot printed after every item leaves the heading above it going on (Seminole Co FL)", () => {
    const s = sections([
      [null, "CONSENT AGENDA"],
      [null, "Changes to Consent Agenda"],
      [null, "Public Comment (Consent Items Only)"],
      ["4.", "expenditure lists", 1],
      [null, "PUBLIC HEARINGS"],
      ["8.", "rezoning one", 2],
      [null, "Applicant Comment"],
      [null, "Public Comment"],
      ["9.", "rezoning two", 3],
      [null, "Applicant Comment"],
      [null, "Public Comment"],
      ["10.", "rezoning three, a communication tower", 4],
      [null, "Applicant Comment"],
      [null, "Public Comment"],
      [null, "REPORTS"],
      ["11.", "a report", 5],
    ]);
    expect(s).toEqual({
      "expenditure lists": "CONSENT AGENDA",
      "rezoning one": "PUBLIC HEARINGS",
      "rezoning two": "PUBLIC HEARINGS",
      "rezoning three, a communication tower": "PUBLIC HEARINGS",
      "a report": "REPORTS",
    });
  });

  it("a hearing's steps are the same kind; a change to the agenda never heads what follows a slot", () => {
    const steps: R[] = [1, 2, 3].flatMap((n): R[] => [
      [`${n}.`, `rezoning ${n}`, n],
      [null, "Applicant Presentation"],
      [null, "Public Comment"],
    ]);
    expect(sections([[null, "PUBLIC HEARINGS"], ...steps])).toEqual({
      "rezoning 1": "PUBLIC HEARINGS",
      "rezoning 2": "PUBLIC HEARINGS",
      "rezoning 3": "PUBLIC HEARINGS",
    });
    expect(
      sections([
        [null, "IV. ADDITIONS, DELETIONS & MODIFICATIONS TO THE AGENDA"],
        [null, "Public Comment"],
        ["6.", "expenditure lists", 1],
      ]),
    ).toEqual({ "expenditure lists": null });
  });

  it.each(["PRESENTATIONS", "APPROVAL OF AGENDA", "COMMITTEE REPORTS", "UNFINISHED BUSINESS"])(
    "%s, empty above a slot, does not take the business after it",
    (above) => {
      expect(
        sections([
          [null, above],
          [null, "PUBLIC COMMENT"],
          ["1.", "paving", 1],
        ]),
      ).toEqual({
        paving: null,
      });
    },
  );

  it("an applicant's step belongs to one item however often it is printed", () => {
    expect(
      sections([
        [null, "PUBLIC HEARINGS"],
        ["1.", "rezoning 1", 1],
        [null, "Applicant Rebuttal"],
        [null, "Public Comment"],
        ["2.", "rezoning 2", 2],
      ]),
    ).toEqual({ "rezoning 1": "PUBLIC HEARINGS", "rezoning 2": "PUBLIC HEARINGS" });
  });

  it("a marked notice that opens a list is not its heading", () => {
    expect(
      sections([
        [null, "CONSENT AGENDA"],
        ["*", "The following items are routine and will be enacted by one motion:"],
        ["1.", "paving", 1],
      ]),
    ).toEqual({ paving: "CONSENT AGENDA" });
  });

  it("keeps the slot over its own item: the comment period, its speakers, letters received", () => {
    const s = sections([
      [null, "PUBLIC COMMENT"],
      ["1.", "To comment on any matters, you are invited to participate", 1],
      [null, "SCHEDULED PUBLIC COMMENT"],
      [null, "A resident - bus shelters", 2, "Scheduled Public Comment"],
      [null, "PUBLIC COMMENT ON NON-AGENDA MATTERS"],
      [null, "LATE CORRESPONDENCE", 3, "CC- Communication"],
    ]);
    expect(Object.values(s)).toEqual([
      "PUBLIC COMMENT",
      "SCHEDULED PUBLIC COMMENT",
      "PUBLIC COMMENT ON NON-AGENDA MATTERS",
    ]);
  });

  it.each([
    "COMMENTS BY THE COUNTY EXECUTIVE",
    "COUNCILMEMBER REPORTS AND COMMENTS",
    "PUBLIC HEARINGS (Public Comment)",
    "PUBLIC COMMENTS AND PUBLIC HEARINGS",
    "ADMINISTRATIVE COMMENTS",
    "PUBLIC INPUT OPPORTUNITIES",
    "PUBLIC HEARINGS",
  ])("%s is a section like any other", (heading) => {
    expect(
      sections([
        [null, heading],
        [null, "a rezoning", 1],
      ]),
    ).toEqual({ "a rezoning": heading });
  });

  it('a "... the following ...:" row with a bare mark heads the numbers after it (Galveston Co TX)', () => {
    const list =
      "Consideration of approval of the following budget amendments submitted by a department:";
    const rows = (mark: string | null, flag?: number): R[] => [
      [null, "Submitted by the Auditor's Office:"],
      ["*46.", "a resolution", 1],
      [mark, list, 0, "", flag],
      ["*47.", "a transfer", 2],
      [null, "Engineering"],
      ["48.", "a permit", 3],
    ];
    expect(sections(rows("*"))).toEqual({
      "a resolution": "Submitted by the Auditor's Office:",
      "a transfer": list,
      "a permit": "Engineering",
    });
    // Unmarked it is most often a notice ("... at the following location:"); decided, an act.
    for (const r of [rows(null), rows("*", 1)])
      expect(sections(r)["a transfer"]).toBe("Submitted by the Auditor's Office:");
  });
});

describe("a Legistar minutes copy of an agenda item (chief's ruling 2026-12-22)", () => {
  // Every title is a placeholder.
  interface Cell {
    /** Agenda place; null for a minutes-only row. */
    seq: number | null;
    num?: string | null;
    title: string;
    matter?: number | undefined;
    flag?: number | undefined;
    minutes?: number;
    action?: string;
  }
  const parse = (rows: Cell[]) =>
    parseLegistarItems(
      JSON.stringify(
        rows.map((r, i) => ({
          EventItemId: i + 1,
          EventItemAgendaSequence: r.seq,
          EventItemMinutesSequence: r.minutes ?? r.seq,
          EventItemAgendaNumber: r.num ?? null,
          EventItemTitle: r.title,
          EventItemMatterId: r.matter ?? null,
          EventItemPassedFlag: r.flag ?? null,
          EventItemActionName: r.action ?? null,
        })),
      ),
    ).items;

  const base: Cell[] = [
    { seq: 1, num: "7.", title: "PUBLIC HEARINGS" },
    { seq: 2, num: "7.A", title: "matter one", matter: 1 },
    { seq: 3, num: "8.", title: "NEW BUSINESS" },
    { seq: 4, num: "8.A", title: "matter two", matter: 2 },
  ];
  const copyOf = (matter: number, more: Cell[] = []) =>
    parse([...base, ...more, { seq: null, minutes: 9, title: "the copy", matter, flag: 1 }]).find(
      (i) => i.title === "the copy",
    )!;

  it("takes the section of the one agenda row with its matter", () => {
    expect(copyOf(1).section).toBe("PUBLIC HEARINGS");
    expect(copyOf(2).section).toBe("NEW BUSINESS");
    // Its number stays as the minutes print it: none.
    expect(copyOf(1).itemNumber).toBeNull();
  });

  it("takes none when the agenda row says the item was moved elsewhere (Columbia MO)", () => {
    for (const action of ["Moved to Old Business", "Removed", "Pulled"]) {
      const s = parse([
        { seq: 1, title: "NEW BUSINESS" },
        { seq: 2, title: "matter one", matter: 1, action },
        { seq: null, minutes: 9, title: "the copy", matter: 1, flag: 1 },
      ]);
      expect(
        s.map((i) => i.section),
        action,
      ).toEqual(["NEW BUSINESS", null]);
    }
  });

  it("takes none from a consent block: a vote of its own means it was pulled (New Braunfels TX)", () => {
    for (const heading of ["CONSENT CALENDAR", "Consent Agenda"]) {
      const s = parse([
        { seq: 1, title: heading },
        { seq: 2, title: "matter one", matter: 1 },
        { seq: null, minutes: 9, title: "the copy", matter: 1, flag: 1 },
      ]);
      expect(s[0]!.section, heading).toBe(heading);
      expect(s[1]!.section, heading).toBeNull();
    }
  });

  it("leaves a copy the section its own number gives it", () => {
    const s = parse([
      { seq: 1, num: "3.", title: "PUBLIC HEARINGS" },
      { seq: 2, num: "3.A", title: "matter one", matter: 1 },
      { seq: 3, num: "4.", title: "NEW BUSINESS" },
      { seq: 4, num: "4.A", title: "matter two", matter: 2 },
      { seq: null, minutes: 9, num: "4.B", title: "the copy", matter: 1, flag: 1 },
    ]);
    expect(s.find((i) => i.title === "the copy")!.section).toBe("NEW BUSINESS");
  });

  it("still takes it when an action only says the motion moved", () => {
    for (const action of ["moved forward by roll call vote", "Move to Amend", "Moved to Approve"]) {
      const s = parse([
        { seq: 1, title: "NEW BUSINESS" },
        { seq: 2, title: "matter one", matter: 1, action },
        { seq: null, minutes: 9, title: "the copy", matter: 1, flag: 1 },
      ]);
      expect(s[1]!.section, action).toBe("NEW BUSINESS");
    }
    const none = parse([
      { seq: null, title: "matter one", matter: 1, flag: 1 },
      { seq: null, title: "the copy", matter: 1, flag: 1 },
    ]);
    expect(none.map((i) => i.section)).toEqual([null, null]);
  });

  it("takes none when the agenda lists the matter twice, or gives its item no section", () => {
    expect(
      copyOf(1, [{ seq: 5, num: "8.B", title: "matter one again", matter: 1 }]).section,
    ).toBeNull();
    const bare = parse([
      { seq: 1, num: "1.", title: "matter one", matter: 1 },
      { seq: null, minutes: 9, title: "the copy", matter: 1, flag: 1 },
    ]);
    expect(bare.map((i) => i.section)).toEqual([null, null]);
  });
});

describe("outcomeFromAction (Legistar items with no pass flag)", () => {
  it.each([
    ["approved", "passed"],
    ["approved on the Consent Calendar", "passed"],
    ["Adopted", "passed"],
    ["placed upon final consideration and do pass", "passed"],
    ["Approved and so declared", "passed"],
    ["denied", "failed"],
    ["Failed", "failed"],
    ["not approved", "failed"],
    ["tabled", null],
    ["withdrawn", null],
    ["referred to the Finance Committee", null],
    ["NO ACTION TAKEN", null],
    ["Received and Filed", null],
    ["accepted to the BOC agenda and assigned", null],
    ["accepted to the BOC agenda - consent", null],
    ["accepted and placed on file", null],
    ["The report was accepted; the order was passed.", "passed"],
    ["accepted", "passed"],
    ["continued", null],
    ["HELD TO CALL OF THE CHAIR", null],
    ["Held in Committee", null],
    ["Hold on Agenda", null],
    ["Public hearing held and ordinance adopted", "passed"],
    [null, null],
  ] as const)("%s → %s", (action, want) => expect(outcomeFromAction(action)).toBe(want));

  it.each([
    ["HELD TO CALL OF THE CHAIR", true],
    ["held over", true],
    ["Hold on Agenda", true],
    ["referred to the Finance Committee", true],
    ["tabled", true],
    ["OFF CALENDAR", true],
    ["Held", true],
    ["Laid over", true],
    ["Removed from agenda", true],
    ["Hearing held", false],
    ["Hearing held for the record and adopted", false],
    ["Approved and continued to Nov 4 for second reading", false],
    ["Adopted as amended and assigned Resolution No. 26-10", false],
    ["Recommended for adoption and referred to Council", false],
    ["Received and placed on file", false],
    ["held, approved on first reading and moved to second reading", false],
    ["deferred/approved", false],
    ["held and closed", true],
    ["deferred with a stop", true],
    ["Adv and Do Pass", false],
    ["adopted", false],
    [null, false],
  ] as const)("isDeferralAction(%s) → %s", (action, want) =>
    expect(isDeferralAction(action)).toBe(want),
  );
});

describe("parseCivicClerkAgenda", () => {
  it("drops the dash a leading [MEETING_TIME] leaves in a section and an item title", () => {
    const p = parseCivicClerkAgenda(
      JSON.stringify({
        items: [
          {
            id: 1,
            isSection: 1,
            agendaObjectItemOutlineNumber: "1.",
            agendaObjectItemName: "[MEETING_TIME] - City Council convenes in City Council Chamber.",
            childItems: [
              {
                id: 2,
                agendaObjectItemOutlineNumber: "1.",
                agendaObjectItemName: "[MEETING_TIME] - Roll call",
              },
              {
                id: 3,
                agendaObjectItemOutlineNumber: "2.",
                agendaObjectItemName: "- Resolution approving a contract",
              },
            ],
          },
        ],
      }),
    );
    expect(p.items.map((i) => [i.title, i.section])).toEqual([
      ["Roll call", "City Council convenes in City Council Chamber."],
      // The clerk's own leading dash, with no token, stays as stored (Bondurant IA).
      ["- Resolution approving a contract", "City Council convenes in City Council Chamber."],
    ]);
  });

  it("strips an unrendered platform token from titles and sections (Clovis CA)", () => {
    const p = parseCivicClerkAgenda(
      JSON.stringify({
        items: [
          {
            id: 1,
            isSection: 1,
            agendaObjectItemOutlineNumber: "4.",
            agendaObjectItemName: "[AGENDA_OFFICIAL_BODY] CONSENT CALENDAR",
            childItems: [
              {
                id: 2,
                agendaObjectItemOutlineNumber: "1.",
                agendaObjectItemNumber: "26-01",
                agendaObjectItemName:
                  "Minutes from the December 15, 2025 [AGENDA_OFFICIAL_BODY] Meeting.",
              },
              {
                id: 3,
                agendaObjectItemOutlineNumber: "2.",
                agendaObjectItemNumber: "26-02",
                agendaObjectItemName:
                  "Minutes from the April 20, 2026, [AGENDA_OFFICIAL_BODY], Meeting.",
              },
              {
                id: 5,
                agendaObjectItemOutlineNumber: "4.",
                agendaObjectItemNumber: "26-04",
                agendaObjectItemName: "[RESOLUTION_FORMATTED_NUMBER]",
              },
              {
                id: 4,
                agendaObjectItemOutlineNumber: "3.",
                agendaObjectItemNumber: "26-03",
                agendaObjectItemName: "Report [TBD] on the [Draft] budget",
              },
            ],
          },
        ],
      }),
    );
    expect(p.items.map((i) => [i.itemNumber, i.title, i.section])).toEqual([
      ["4.1", "Minutes from the December 15, 2025 Meeting.", "CONSENT CALENDAR"],
      ["4.2", "Minutes from the April 20, 2026, Meeting.", "CONSENT CALENDAR"],
      // Only an upper-case name with an underscore is a token: "[TBD]" is the clerk's text.
      // A name that is only a token stays as stored: an item the cross-check cannot find, so its
      // meeting is held, never a row silently dropped (review 2).
      ["4.4", "[RESOLUTION_FORMATTED_NUMBER]", "CONSENT CALENDAR"],
      ["4.3", "Report [TBD] on the [Draft] budget", "CONSENT CALENDAR"],
    ]);
    expect(stripPlatformTokens("[EVENT_TIME]")).toBe("");
    // Laurel MT: the number the PDF prints ("Resolution No. R26-71:") is not in the row.
    expect(stripPlatformTokens("[RESOLUTION_FORMATTED_NUMBER]: A Resolution Of The City")).toBe(
      "A Resolution Of The City",
    );
    expect(stripPlatformTokens("Held at [EVENT_TIME] in the Chamber")).toBe(
      "Held at in the Chamber",
    );
  });

  it("drops the dash a leading platform token left behind, and only that dash", () => {
    // tasks/odw-v1-final-export: sections that opened "[MEETING_TIME] - City Council convenes"
    // read "- City Council convenes ..." after the token was stripped.
    expect(
      stripPlatformTokens("[MEETING_TIME] - City Council convenes in City Council Chamber."),
    ).toBe("City Council convenes in City Council Chamber.");
    expect(stripPlatformTokens("[MEETING_TIME] – City Council convenes")).toBe(
      "City Council convenes",
    );
    expect(stripPlatformTokens("[MEETING_TIME]—City Council convenes")).toBe(
      "City Council convenes",
    );
    expect(stripPlatformTokens("[MEETING_TIME]-City Council convenes")).toBe(
      "City Council convenes",
    );
    // Bondurant IA's clerk types its own leading dash: no token, so the title stays as stored.
    expect(stripPlatformTokens("- Resolution approving a Minimum Assessment Agreement")).toBe(
      "- Resolution approving a Minimum Assessment Agreement",
    );
    // A dash after a token mid-title stays: only a token that opened the title is a label.
    expect(stripPlatformTokens("Closed session at [MEETING_TIME] - Room 2")).toBe(
      "Closed session at - Room 2",
    );
    // A dash before a digit after the token is text (a negative number), not a separator.
    expect(stripPlatformTokens("[MEETING_TIME] -5 degree forecast")).toBe("-5 degree forecast");
    // A token and a dash alone leave nothing, so the caller keeps the raw name (held, not dropped).
    expect(stripPlatformTokens("[MEETING_TIME] -")).toBe("");
  });

  it("drops Clifton NJ's underlined template headings and keeps its real items", () => {
    const p = parseCivicClerkAgenda(CLIFTON);
    const titles = p.items.map((i) => i.title);
    // The audit's two wrong rows, and every other heading the template prints.
    for (const heading of ["Legal", "Miscellaneous", "Administration", "Tax Collector"]) {
      expect(p.items.filter((i) => i.title === heading && i.itemNumber === null)).toEqual([]);
    }
    expect(p.notItems).toHaveLength(20);
    expect(p.notItems).toEqual(expect.arrayContaining(["9026", "9031", "9041", "9046"]));
    // Kept: the numbered closed-session item (same word as a heading, but numbered), the bills
    // resolution and the minutes rows (not underlined).
    expect(byNumber(p, "V.1")!.title).toBe("Personnel");
    expect(titles).toContain("Resolution to Authorize Approval of the Bills List");
    expect(titles).toContain("Workshop Meeting Minutes of");
    expect(p.items).toHaveLength(5);
  });

  it("keeps an underlined row that carries a description, a file, a motion or a number", () => {
    const base = JSON.parse(CLIFTON) as { items: Record<string, unknown>[] };
    const legal = () =>
      (base.items.find((x) => x.id === 9019)!.childItems as Record<string, unknown>[]).find(
        (x) => x.id === 9041,
      )!;
    const keptWith = (change: (x: Record<string, unknown>) => void) => {
      const copy = JSON.parse(JSON.stringify(base)) as typeof base;
      const row = (
        copy.items.find((x) => x.id === 9019)!.childItems as Record<string, unknown>[]
      ).find((x) => x.id === 9041)!;
      change(row);
      const p = parseCivicClerkAgenda(JSON.stringify(copy));
      return p.items.some((i) => i.vendorItemId === "9041") && !p.notItems!.includes("9041");
    };
    expect(legal().agendaObjectItemName).toMatch(/<u>Legal<\/u>/);
    expect(keptWith((x) => (x.agendaObjectItemDescription = "Settlement of claim 2026-14"))).toBe(
      true,
    );
    expect(keptWith((x) => (x.attachmentsList = [{ id: 1, fileName: "Resolution.pdf" }]))).toBe(
      true,
    );
    expect(keptWith((x) => (x.minutesItemVotes = [{ motionName: "Adopt", passFail: 1 }]))).toBe(
      true,
    );
    expect(keptWith((x) => (x.agendaObjectItemOutlineNumber = "1"))).toBe(true);
    // Not underlined: an item, however short.
    expect(keptWith((x) => (x.agendaObjectItemName = "Legal"))).toBe(true);
    // Underlined but a whole item's title, or numbered: an item (independent review).
    expect(
      keptWith(
        (x) =>
          (x.agendaObjectItemName =
            "<u>Resolution authorizing purchase of a fire engine from Pierce Manufacturing</u>"),
      ),
    ).toBe(true);
    expect(keptWith((x) => (x.agendaObjectItemName = "<u>Ordinance 26-14</u>"))).toBe(true);
  });

  it("keeps North Ridgeville OH's underlined 'Administrative Approvals' correspondence line", () => {
    const p = parseCivicClerkAgenda(NORTH_RIDGEVILLE);
    const row = p.items.find((i) => i.vendorItemId === "6624");
    expect(row?.title).toBe("Administrative Approvals");
    expect(row?.section).toBe("CORRESPONDENCE");
    expect(row?.matterFile).toBe("446-2026");
    expect(p.notItems).toEqual([]);
  });

  it("an underlined short title naming what the meeting receives is an item, a department is not", () => {
    const base = JSON.parse(CLIFTON) as { items: Record<string, unknown>[] };
    const keptAs = (name: string) => {
      const copy = JSON.parse(JSON.stringify(base)) as typeof base;
      const row = (
        copy.items.find((x) => x.id === 9019)!.childItems as Record<string, unknown>[]
      ).find((x) => x.id === 9041)!;
      row.agendaObjectItemName = name;
      const p = parseCivicClerkAgenda(JSON.stringify(copy));
      return p.items.some((i) => i.vendorItemId === "9041") && !p.notItems!.includes("9041");
    };
    for (const name of [
      "<u>Administrative Approvals</u>",
      "<u>Administrative Approval</u>",
      '<span style="color: rgb(0, 0, 0);"><u>Mayor\'s Report</u></span>',
      "<u>Approval of Minutes</u>",
      "<u>Correspondence</u>",
      "<u>Proclamations</u>",
      "<u>Appointments</u>",
    ])
      expect(keptAs(name), name).toBe(true);
    // Department and office names, as Clifton's template prints them, stay headings.
    for (const name of [
      "<u>Legal</u>",
      "<u>Administration</u>",
      "<u>Tax Collector</u>",
      "<u>City Clerk</u>",
      "<u>Public Works</u>",
      "<u>NONE</u>",
      // Words that also name an office or a template's own section (independent review).
      "<u>Communications</u>",
      "<u>Risk Management/Claims</u>",
      "<u>Voter Registration</u>",
      "<u>Welcome Center</u>",
      "<u>Resolutions</u>",
      "<u>Ordinances</u>",
      "<u>Administrative Hearings</u>",
    ])
      expect(keptAs(name), name).toBe(false);
  });

  it("drops a row that only points to the uploaded agenda (Chaffee Co CO)", () => {
    const p = parseCivicClerkAgenda(CHAFFEE_PLACEHOLDER);
    expect(p.items).toEqual([]);
    expect(p.notItems).toEqual(["18054"]);
    expect(p.recognized).toBe(true);
    const renamed = CHAFFEE_PLACEHOLDER.replace(
      "See Uploaded Agenda",
      "Liquor License Renewals (2026-2027): see attached list",
    );
    expect(parseCivicClerkAgenda(renamed).items.map((i) => i.title)).toEqual([
      "Liquor License Renewals (2026-2027): see attached list",
    ]);
    // A pointer row that carries the agenda's file stays an item, so its file stays live.
    const withFile = JSON.parse(CHAFFEE_PLACEHOLDER) as { items: Record<string, unknown>[] };
    withFile.items[0]!.attachmentsList = [{ id: 7, fileName: "Agenda.pdf" }];
    const kept = parseCivicClerkAgenda(JSON.stringify(withFile));
    expect(kept.items.map((i) => i.title)).toEqual(["See Uploaded Agenda"]);
    expect(kept.notItems).toEqual([]);
  });

  it("drops a row named with no letter or digit (Watertown MA's '______' line, crosscheck-v2)", () => {
    const row = (over: Record<string, unknown>) => ({
      id: 45390,
      agendaObjectItemNumber: "2026-1203",
      agendaObjectItemOutlineNumber: "",
      agendaObjectItemName: "______",
      isSection: 0,
      ...over,
    });
    const tree = (over: Record<string, unknown>) =>
      JSON.stringify({
        items: [
          {
            id: 45383,
            agendaObjectItemName: "ACCESS INFORMATION:",
            agendaObjectItemOutlineNumber: "",
            isSection: 1,
            childItems: [
              {
                id: 45384,
                agendaObjectItemNumber: "2026-1202",
                agendaObjectItemOutlineNumber: "",
                agendaObjectItemName: "Public may comment through email",
                isSection: 0,
              },
              row(over),
            ],
          },
        ],
      });
    const p = parseCivicClerkAgenda(tree({}));
    expect(p.items.map((i) => i.title)).toEqual(["Public may comment through email"]);
    expect(p.notItems).toEqual(["45390"]);
    expect(parseCivicClerkAgenda(tree({ agendaObjectItemName: " . " })).notItems).toEqual([
      "45390",
    ]);
    // A row that carries a file, a motion or text of its own stays an item, whatever its name.
    for (const over of [
      { attachmentsList: [{ id: 7, fileName: "Minutes.pdf" }] },
      { minutesItemVotes: [{ motionName: "Approve", passFail: 1 }] },
      { agendaObjectItemDescription: "<p>Approve the minutes of March 4</p>" },
    ]) {
      const kept = parseCivicClerkAgenda(tree(over));
      expect(kept.items.map((i) => i.title)).toContain("______");
      expect(kept.notItems).toEqual([]);
    }
  });

  it("isAgendaPlaceholder: whole-title pointers only", () => {
    for (const t of [
      "See Uploaded Agenda",
      "See uploaded agenda",
      "Please see the attached agenda.",
      "See attachments for agenda and packet. This agenda is posted on behalf of the Neenah Public Library.",
      "See attachments for full agenda and packet. This agenda is posted on behalf of the Traffic Safety Commission.",
    ])
      expect(isAgendaPlaceholder(t), t).toBe(true);
    for (const t of [
      "See attached 2026/2027 Budget",
      "Towing Rates (See attached 175)",
      "Please see the packet for the Consent Agenda and related documents",
      "Uploaded agenda review",
      "TBD",
      null,
    ])
      expect(isAgendaPlaceholder(t), String(t)).toBe(false);
  });

  it("keeps items under sections with their outline and file numbers", () => {
    const p = parseCivicClerkAgenda(PARKER);
    const minutes = byNumber(p, "4.A")!;
    expect(minutes.section).toBe("CONSENT AGENDA");
    expect(minutes.matterFile).toBe("2026-307");
    expect(minutes.title).toBe("APPROVAL OF MINUTES - October 19, 2026");
    // A child of an item (not of a section) gets its parent's outline, and the item it sits under
    // as its section, as the agenda prints it (4.J.1 indented under "J. CONTRACT OVER $500,000").
    expect(byNumber(p, "4.J.1")!.section).toBe("CONTRACT OVER $500,000");
    // The section rows themselves are not items.
    expect(p.items.map((i) => i.title)).not.toContain("PUBLIC COMMENTS");
    // Markup in titles becomes spaced text.
    expect(byNumber(p, "4.B")!.title).toMatch(/^ORDINANCE NO\. 1\.678 - First Reading A Bill/);
  });

  it("reads minutes motions: named votes per motion and the result", () => {
    const p = parseCivicClerkAgenda(PARKER);
    const exec = p.items.find((i) => i.matterFile === "2026-305")!;
    expect(exec.outcome).toBe("passed");
    expect(exec.outcomeRaw).toBe("passFail=1");
    expect(exec.action).toBe("Come out of Executive Session at 6:00 p.m.");
    expect(exec.votes.length).toBe(10);
    expect(new Set(exec.votes.map((v) => v.motionSeq))).toEqual(new Set([0, 1]));
    expect(exec.votes.every((v) => v.vote === "yes")).toBe(true);
  });

  it("gives consent items the consent section's motion: result and named votes", () => {
    const p = parseCivicClerkAgenda(PARKER);
    for (const n of ["4.A", "4.B", "4.I", "4.J", "4.J.1"]) {
      const item = byNumber(p, n)!;
      expect(item.outcome, n).toBe("passed");
      expect(item.action, n).toBe("Approve Consent Agenda Items 4A through 4J");
      expect(
        item.votes.map((v) => v.vote),
        n,
      ).toEqual(Array(5).fill("yes"));
    }
    // An item with its own motion keeps it; items outside the consent section inherit nothing.
    expect(byNumber(p, "6.A")!.action).toBe("Approve Ordinance No. 7.15 on second reading");
    expect(byNumber(p, "1.D")!.outcome).toBeNull();
  });

  it("lists every outline number the tree prints, sections and dropped rows included", () => {
    const nums = civicClerkOutlineNumbers(PARKER);
    expect(nums).toContain("4");
    expect(nums).toContain("4.J.1");
    // Every kept item's number is among them.
    for (const i of parseCivicClerkAgenda(PARKER).items) {
      if (i.itemNumber) expect(nums, i.itemNumber).toContain(i.itemNumber);
    }
    expect(() => civicClerkOutlineNumbers("{}")).toThrow();
  });

  it("gives the tree's rows in agenda order with their numbers, and their text for the cross-check", () => {
    const t = civicClerkTreeText(
      JSON.stringify({
        items: [
          { agendaObjectItemOutlineNumber: "1.", agendaObjectItemName: "CALL TO ORDER" },
          {
            agendaObjectItemOutlineNumber: "2.",
            agendaObjectItemName: "NEW BUSINESS",
            childItems: [
              {
                agendaObjectItemOutlineNumber: "A.",
                agendaObjectItemName: "Variance &amp; appeal",
                agendaObjectItemDescription: "<p>1. a Variance from Ordinance &sect;2103</p>",
                agendaObjectItemHtmlContent: "<div>Staff memo</div>",
              },
              {
                agendaObjectItemOutlineNumber: "B.",
                agendaObjectItemName: "Gone",
                isDeleted: true,
              },
            ],
          },
          { agendaObjectItemOutlineNumber: "", agendaObjectItemName: "ADJOURNMENT" },
        ],
      }),
    );
    // kids: the rows under it, deleted ones left out (a numbered row with none is a topic
    // printed with nothing under it: Ada OK's "5. Discussion of and action on appointment").
    expect(t.rows).toEqual([
      { number: "1", title: "CALL TO ORDER", text: "", kids: 0 },
      { number: "2", title: "NEW BUSINESS", text: "", kids: 1 },
      {
        number: "2.A",
        title: "Variance & appeal",
        text: "1. a Variance from Ordinance \u00a72103 Staff memo",
        kids: 0,
      },
      { number: null, title: "ADJOURNMENT", text: "", kids: 0 },
    ]);
    expect(() => civicClerkTreeText("{}")).toThrow();
  });

  it("decodes the typographic entities CivicClerk titles carry (Woodland Park, Warren Co)", () => {
    expect(plainText("Mayor&rsquo;s Report")).toBe("Mayor\u2019s Report");
    expect(plainText("Reports &ndash; Board Members")).toBe("Reports \u2013 Board Members");
    expect(plainText("Wis. Stats. &sect;19.85(2)&nbsp;&hellip;")).toBe(
      "Wis. Stats. \u00a719.85(2) \u2026",
    );
    expect(plainText("&unknownentity; stays")).toBe("&unknownentity; stays");
  });

  it("gives a row nested under an item that item as its section (Amarillo TX)", () => {
    // Amarillo's council agenda, 2026-10-13: everything sits in a "Call to Order" section, and
    // "4.1" is printed under "4. Discussion Items", not under "Call to Order".
    const tree = {
      items: [
        {
          id: 1,
          agendaObjectItemNumber: "",
          agendaObjectItemOutlineNumber: "",
          agendaObjectItemName: "Call to Order",
          isSection: 1,
          childItems: [
            {
              id: 2,
              agendaObjectItemNumber: "2026-1513",
              agendaObjectItemOutlineNumber: "4.",
              agendaObjectItemName: "Discussion Items - City Council will discuss",
              isSection: 0,
              childItems: [
                {
                  id: 3,
                  agendaObjectItemNumber: "2026-1627",
                  agendaObjectItemOutlineNumber: "4.2.",
                  agendaObjectItemName: "Forensic Audit Update",
                  isSection: 0,
                  childItems: [],
                },
              ],
            },
            {
              id: 4,
              agendaObjectItemNumber: "2026-1512",
              agendaObjectItemOutlineNumber: "3.",
              agendaObjectItemName: "Announcements",
              isSection: 0,
              childItems: [],
            },
          ],
        },
      ],
    };
    const p = parseCivicClerkAgenda(JSON.stringify(tree));
    expect(p.items.map((i) => [i.title, i.section])).toEqual([
      ["Discussion Items - City Council will discuss", "Call to Order"],
      ["Forensic Audit Update", "Discussion Items - City Council will discuss"],
      ["Announcements", "Call to Order"],
    ]);
  });

  it("lists a filed row under an item with no number, under that item (Huerfano Co)", () => {
    const tree = {
      items: [
        {
          id: 1,
          agendaObjectItemNumber: "",
          agendaObjectItemOutlineNumber: "4.",
          agendaObjectItemName: "Old Business",
          isSection: 1,
          childItems: [
            {
              id: 2,
              agendaObjectItemNumber: "2026-1150",
              agendaObjectItemOutlineNumber: "a.",
              agendaObjectItemName: "LU-26-000154 CUP - GroAway LLC",
              isSection: 0,
              childItems: [
                {
                  id: 3,
                  agendaObjectItemNumber: "2026-1159",
                  agendaObjectItemOutlineNumber: "",
                  agendaObjectItemName: "Applicant Comments",
                  isSection: 0,
                  childItems: [],
                },
              ],
            },
            {
              // Directly under a section, a file number alone still makes an item (Parker CO).
              id: 4,
              agendaObjectItemNumber: "2026-1160",
              agendaObjectItemOutlineNumber: "",
              agendaObjectItemName: "Ordinance No. 9 - First Reading",
              isSection: 0,
              childItems: [],
            },
          ],
        },
      ],
    };
    const p = parseCivicClerkAgenda(JSON.stringify(tree));
    expect(p.items.map((i) => [i.vendorItemId, i.itemNumber, i.section])).toEqual([
      ["2", "4.a", "Old Business"],
      ["3", null, "LU-26-000154 CUP - GroAway LLC"],
      ["4", null, "Old Business"],
    ]);
  });

  it("keeps a Parker-style agenda whose only nested row is a document label", () => {
    const section = (id: number, n: string, name: string, kids: unknown[] = []) => ({
      id,
      agendaObjectItemNumber: "",
      agendaObjectItemOutlineNumber: n,
      agendaObjectItemName: name,
      isSection: 1,
      childItems: kids,
    });
    const label = {
      id: 9,
      agendaObjectItemNumber: "",
      agendaObjectItemOutlineNumber: "",
      agendaObjectItemName: "Staff memo",
      isSection: 0,
      childItems: [],
    };
    const tree = {
      items: [
        section(1, "I.", "Call to Order"),
        section(2, "II.", "Committee Reports", [label]),
        section(3, "III.", "Adjourn"),
      ],
    };
    const p = parseCivicClerkAgenda(JSON.stringify(tree));
    expect(p.items.map((i) => i.title)).toEqual(["Call to Order", "Adjourn"]);
  });

  it("keeps an empty row with a motion of its own as an item (Hilton Head SC: 8. Adjournment)", () => {
    // Hilton Head SC, meeting 615 (fetched 2026-12-02, trimmed): a sectioned tree whose empty
    // section rows "3. Adoption of the Agenda" and "8. Adjournment" carry their motions.
    const motion = (name: string) => ({ motionName: name, passFail: 1, yesVotes: ["A. Member"] });
    const tree = {
      items: [
        {
          id: 1,
          agendaObjectItemOutlineNumber: "1.",
          agendaObjectItemName: "Call to Order",
          isSection: 1,
          childItems: [],
        },
        {
          id: 3,
          agendaObjectItemOutlineNumber: "3.",
          agendaObjectItemName: "Adoption of the Agenda",
          isSection: 1,
          minutesItemVotes: [motion("Approve")],
          childItems: [],
        },
        {
          id: 6,
          agendaObjectItemOutlineNumber: "6.",
          agendaObjectItemName: "New Business",
          isSection: 1,
          childItems: [
            {
              id: 61,
              agendaObjectItemNumber: "2026-695",
              agendaObjectItemOutlineNumber: "a.",
              agendaObjectItemName: "Consideration of an Ordinance",
              isSection: 0,
              minutesItemVotes: [motion("Adopt")],
              childItems: [],
            },
          ],
        },
        {
          id: 7,
          agendaObjectItemOutlineNumber: "7.",
          agendaObjectItemName: "Public Comment - Non-Agenda Items",
          isSection: 1,
          childItems: [],
        },
        {
          id: 8,
          agendaObjectItemOutlineNumber: "8.",
          agendaObjectItemName: "Adjournment",
          isSection: 1,
          minutesItemVotes: [motion("Adjourn")],
          childItems: [],
        },
      ],
    };
    const p = parseCivicClerkAgenda(JSON.stringify(tree));
    expect(p.items.map((i) => [i.vendorItemId, i.itemNumber, i.section, i.outcome])).toEqual([
      ["3", "3", null, "passed"],
      ["61", "6.a", "New Business", "passed"],
      ["8", "8", null, "passed"],
    ]);
    expect(p.items.find((i) => i.vendorItemId === "8")!.votes).toHaveLength(1);
  });

  it("keeps the whole name, a list pasted into it included (Winnebago Co WI)", () => {
    const tree = {
      items: [
        {
          id: 20809,
          agendaObjectItemNumber: "2026-1",
          agendaObjectItemOutlineNumber: "F.1",
          agendaObjectItemName:
            'Human Resources Update - Director of H.R.<ul data-pasted="true"><li>Electronic Applications</li><li>New Hire Report</li></ul>',
          isSection: 0,
          childItems: [],
        },
        {
          id: 2,
          agendaObjectItemNumber: "2026-2",
          agendaObjectItemOutlineNumber: "F.2",
          agendaObjectItemName: "<ul><li>Only a list</li></ul>",
          isSection: 0,
          childItems: [],
        },
      ],
    };
    const p = parseCivicClerkAgenda(JSON.stringify(tree));
    expect(p.items.map((i) => i.title)).toEqual([
      "Human Resources Update - Director of H.R. Electronic Applications New Hire Report", // pr-gate: allow (no name in it)
      "Only a list",
    ]);
  });

  const names = (items: unknown[]) =>
    parseCivicClerkAgenda(JSON.stringify({ items })).items.map((i) => [i.title, i.itemNumber]);

  it("lists every named row of an agenda that numbers and files nothing, with no number", () => {
    const row = (id: number, name: string, more = {}) => ({
      id,
      agendaObjectItemName: name,
      ...more,
    });
    const agenda = [
      row(1, "Call to Order", { isSection: 1 }),
      row(2, "Reports", { isSection: 1, childItems: [row(3, "Clinic waiting times")] }),
      row(4, ""),
      row(5, "Withdrawn", { isDeleted: true }),
      row(6, "See Uploaded Agenda"),
    ];
    expect(names(agenda)).toEqual([
      ["Call to Order", null],
      ["Clinic waiting times", null],
    ]);
    // One numbered item, and the unnumbered rows are headings and notes as before.
    expect(names([...agenda, row(7, "Paving", { agendaObjectItemOutlineNumber: "1." })])).toEqual([
      ["Paving", "1"],
    ]);
  });

  it("lists an exhibit filed under an item, named only as a file, when it has the file", () => {
    const exhibit = (id: number, files: unknown[]) => ({
      id,
      agendaObjectItemName: "Exhibit A",
      attachmentsList: files,
    });
    const kids = [exhibit(2, [{ id: 9, fileName: "map.pdf" }]), exhibit(3, [])];
    const item = {
      id: 1,
      agendaObjectItemNumber: "2026-1",
      agendaObjectItemOutlineNumber: "1.",
      agendaObjectItemName: "Ordinance on the harbor lease",
      childItems: kids,
    };
    const p = parseCivicClerkAgenda(JSON.stringify({ items: [item] }));
    expect(p.items.map((i) => i.vendorItemId)).toEqual(["1", "2"]);
    expect(p.items[1]).toMatchObject({ itemNumber: null, section: item.agendaObjectItemName });
    expect(p.items[1]!.attachments).toHaveLength(1);
  });

  it("puts a consent heading's vote on the heading when its words do not name its items", () => {
    const section = (motionName: string) => ({
      id: 1,
      isSection: 1,
      agendaObjectItemOutlineNumber: "4.",
      agendaObjectItemName: "Consent Agenda",
      minutesItemVotes: [{ motionName, passFail: 1, yesVotes: ["A. Member"] }], // pr-gate: allow (invented name)
      childItems: [{ id: 2, agendaObjectItemOutlineNumber: "a.", agendaObjectItemName: "Bills" }],
    });
    const read = (motion: string) =>
      parseCivicClerkAgenda(JSON.stringify({ items: [section(motion)] })).items;
    expect(read("Approve").map((i) => [i.itemNumber, i.outcome, i.votes.length])).toEqual([
      ["4", "passed", 1],
      ["4.a", null, 0],
    ]);
    // A motion the items take is theirs, and is not shown twice.
    expect(read("Approve the consent agenda").map((i) => [i.itemNumber, i.outcome])).toEqual([
      ["4.a", "passed"],
    ]);
  });

  // Invented rows in the shapes stored answers carry: rows that vanished before 2026-12-25.
  const lost = (rows: Record<string, unknown>[]) =>
    parseCivicClerkAgenda(
      JSON.stringify({
        items: [
          {
            id: 1,
            isSection: 1,
            agendaObjectItemOutlineNumber: "1.",
            agendaObjectItemName: "NEW BUSINESS",
            childItems: [
              {
                id: 11,
                agendaObjectItemOutlineNumber: "a.",
                agendaObjectItemName: "Paving contract",
                childItems: [],
              },
            ],
          },
          ...rows,
        ],
      }),
    );
  const vote = {
    motionName: "Accept",
    passFail: 1,
    yesVotes: ["A. Member", "B. Member"], // pr-gate: allow (invented name)
    noVotes: ["C. Member"], // pr-gate: allow (invented name)
  };

  it("keeps a decided row with no number, with its result and votes (Gulfport MS: Agenda Order)", () => {
    const p = lost([
      { id: 2, isSection: 1, agendaObjectItemName: "Agenda Order", minutesItemVotes: [vote] },
      { id: 3, isSection: 0, agendaObjectItemName: "Adjournment", minutesItemVotes: [vote] },
      { id: 4, isSection: 0, agendaObjectItemName: "Closed session", passFail: 1 },
      // With nothing decided and nothing filed, the same rows stay out.
      { id: 5, isSection: 1, agendaObjectItemName: "Agenda Order" },
      { id: 6, isSection: 0, agendaObjectItemName: "Adjournment" },
      // A row with a vote but no name has nothing to show.
      { id: 7, isSection: 0, agendaObjectItemName: "", minutesItemVotes: [vote] },
    ]);
    expect(p.items.map((i) => [i.vendorItemId, i.itemNumber, i.outcome, i.votes.length])).toEqual([
      ["11", "1.a", null, 0],
      ["2", null, "passed", 3],
      ["3", null, "passed", 3],
      ["4", null, "passed", 0],
    ]);
    expect(p.unlisted!.get("5")).toBe("heading");
    expect(p.unlisted!.get("6")).toBe("no_number");
    expect(p.unlisted!.get("7")).toBe("no_name");
  });

  it("keeps a decided row with no number under an item; an undecided one there is a note", () => {
    const p = lost([
      {
        id: 2,
        isSection: 0,
        agendaObjectItemOutlineNumber: "2.",
        agendaObjectItemNumber: "2026-400",
        agendaObjectItemName: "Consider the resolutions listed below as one group tonight",
        minutesItemVotes: [vote],
        childItems: [
          {
            id: 21,
            agendaObjectItemNumber: "2026-406",
            agendaObjectItemName: "Resolution authorizing payment of bills",
            minutesItemVotes: [vote],
          },
          { id: 22, agendaObjectItemName: "Bill list" },
        ],
      },
    ]);
    expect(p.items.map((i) => i.vendorItemId)).toEqual(["11", "2", "21"]);
    expect(p.items[2]).toMatchObject({ matterFile: "2026-406", outcome: "passed" });
    expect(p.unlisted!.get("22")).toBe("note");
  });

  it("reads no filing from a file number many rows share, or from deleted rows under one", () => {
    const row = (id: number, name: string, no: string, more = {}) => ({
      id,
      isSection: 1,
      agendaObjectItemName: name,
      agendaObjectItemNumber: no,
      ...more,
    });
    const gone = [{ id: 90, isDeleted: true, agendaObjectItemName: "Withdrawn row" }];
    const p = lost([
      row(2, "OLD BUSINESS", "2026-536"),
      row(3, "ADJOURNMENT", "2026-536"),
      row(4, "Executive Session, re: Litigation", "2026-536"),
      row(5, "Harbor lease", "2026-540", { childItems: gone }),
      row(6, "Agenda Order", "", { minutesItemVotes: [vote], childItems: gone }),
    ]);
    expect(p.items.map((i) => i.vendorItemId)).toEqual(["11", "4", "5", "6"]);
    expect(p.items[3]!.votes).toHaveLength(3);
    for (const id of ["2", "3"]) expect(p.unlisted!.get(id)).toBe("heading");
  });

  it("keeps an empty section row with a file number or a published file; a bare one is a heading", () => {
    const file = { id: 9, fileName: "Report.pdf", isPublished: true };
    const p = lost([
      {
        id: 2,
        isSection: 1,
        agendaObjectItemOutlineNumber: "XIV.",
        agendaObjectItemNumber: "2026-566",
        agendaObjectItemName: "Executive Session, re: Litigation",
        childItems: [],
      },
      { id: 3, isSection: 1, agendaObjectItemName: "Finance report", attachmentsList: [file] },
      {
        id: 4,
        isSection: 1,
        agendaObjectItemName: "Draft",
        attachmentsList: [{ ...file, isPublished: false }],
      },
      {
        id: 5,
        isSection: 1,
        agendaObjectItemOutlineNumber: "XV.",
        agendaObjectItemName: "PUBLIC COMMENTS",
      },
      // A section with a file number and rows under it still heads them.
      {
        id: 6,
        isSection: 1,
        agendaObjectItemOutlineNumber: "XVI.",
        agendaObjectItemNumber: "2026-566",
        agendaObjectItemName: "OLD BUSINESS",
        childItems: [
          { id: 61, agendaObjectItemOutlineNumber: "a.", agendaObjectItemName: "Sewer rates" },
        ],
      },
    ]);
    expect(p.items.map((i) => [i.vendorItemId, i.itemNumber, i.matterFile])).toEqual([
      ["11", "1.a", null],
      ["2", "XIV", "2026-566"],
      ["3", null, null],
      ["61", "XVI.a", null],
    ]);
    expect(p.items[3]!.section).toBe("OLD BUSINESS");
    for (const id of ["4", "5", "6"]) expect(p.unlisted!.get(id)).toBe("heading");
  });

  it("lists another section motion on its heading, never on the items under it", () => {
    const tree = {
      items: [
        {
          id: 1,
          agendaObjectItemNumber: "",
          agendaObjectItemOutlineNumber: "5.",
          agendaObjectItemName: "PUBLIC HEARINGS",
          isSection: 1,
          minutesItemVotes: [
            { motionName: "Close the public hearing", passFail: 1, yesVotes: ["A. Member"] },
          ],
          childItems: [
            {
              id: 2,
              agendaObjectItemNumber: "2026-9",
              agendaObjectItemOutlineNumber: "A.",
              agendaObjectItemName: "Rezoning of 12 Main St",
              isSection: 0,
              childItems: [],
            },
          ],
        },
      ],
    };
    const [heading, hearing] = parseCivicClerkAgenda(JSON.stringify(tree)).items;
    expect(heading).toMatchObject({
      itemNumber: "5",
      title: "PUBLIC HEARINGS",
      section: null,
      action: "Close the public hearing",
      outcome: "passed",
      votes: [{ personName: "A. Member", vote: "yes" }], // pr-gate: allow (invented name)
    });
    expect(hearing!.section).toBe("PUBLIC HEARINGS");
    expect(hearing).toMatchObject({ itemNumber: "5.A", outcome: null, action: null, votes: [] });
    // In an agenda with sections, a section with nothing under it is a heading whatever its case
    // (Lenoir NC: "IV. Requests and Petitions of Citizens").
    tree.items.push({
      id: 3,
      agendaObjectItemNumber: "",
      agendaObjectItemOutlineNumber: "6.",
      agendaObjectItemName: "Requests and Petitions of Citizens",
      isSection: 1,
      minutesItemVotes: [],
      childItems: [],
    });
    expect(parseCivicClerkAgenda(JSON.stringify(tree)).items.map((i) => i.vendorItemId)).toEqual([
      "1",
      "2",
    ]);
  });

  it("keeps file names but no link: CivicClerk's item links are signed and expire", () => {
    const p = parseCivicClerkAgenda(LARIMER);
    expect(p.items.length).toBe(6);
    const all = p.items.flatMap((i) => i.attachments);
    expect(all.length).toBeGreaterThan(0);
    expect(all.every((a) => a.url === null && a.label !== null)).toBe(true);
    expect(p.items[0]!.section).toBe("Public Hearing Consent Items");
  });

  it("keeps numbered section rows with nothing under them: some boards build agendas that way", () => {
    const p = parseCivicClerkAgenda(PARKER_ADVISORY);
    expect(p.items.map((i) => [i.itemNumber, i.title])).toEqual([
      ["I", "Call to Order"],
      ["II", "Roll Call"],
      ["III", "Approval of Minutes"],
      ["IV", "Committee Reports"],
      ["V", "Discussion of new committees and new ideas"],
      ["VI", "Assistant Director's update - Denise Zogelmann"],
      ["VII", "Council members' updates"],
      ["VIII", "Next Meetings - DATE, DATE"],
      ["IX", "Adjournment"],
    ]);
    // In an agenda with real sections, an empty ALL-CAPS section stays a heading.
    const council = parseCivicClerkAgenda(PARKER).items.map((i) => i.title);
    expect(council).not.toContain("PUBLIC COMMENTS");
    expect(council).not.toContain("ADJOURNMENT");
  });

  it("refuses a response with no items array", () => {
    expect(() => parseCivicClerkAgenda('{"value": []}')).toThrow();
  });
});

describe("parseCivicClerkAgenda: passFail -1 (stored shapes, 2026-12)", () => {
  // 10,202 stored CivicClerk rows carry passFail -1; the minutes record most as approved.
  const read = (motion: Record<string, unknown>) =>
    parseCivicClerkAgenda(
      JSON.stringify({
        items: [
          {
            id: 1,
            agendaObjectItemOutlineNumber: "1.",
            agendaObjectItemName: "Budget amendment",
            minutesItemVotes: [{ passFail: -1, ...motion }],
          },
        ],
      }),
    ).items[0]!;

  it("reads an approving motion with more yes than no votes as passed", () => {
    const item = read({ motionName: "Approved", yesVotes: ["A. Member", "B. Member"] });
    expect(item.outcome).toBe("passed");
    expect(item.outcomeRaw).toBe("passFail=-1");
    for (const name of [
      "approve",
      "Grant as amended",
      "Adopt",
      "Approve item 6 on the consent agenda",
    ]) {
      expect(read({ motionName: name, yesVotes: ["A. Member"] }).outcome).toBe("passed");
    }
  });

  it("reads a motion with no flag and more no than yes votes as failed", () => {
    const votes = { motionName: "Approve", passFail: 0, yesVotes: ["A"], noVotes: ["B", "C"] };
    expect(read(votes)).toMatchObject({ outcome: "failed", outcomeRaw: "passFail=0" });
    expect(read({ ...votes, noVotes: ["B"] }).outcome).toBeNull();
    expect(read({ ...votes, yesVotes: [], noVotes: [] }).outcome).toBeNull();
  });

  it("counts only named votes", () => {
    expect(read({ motionName: "approve", yesVotes: ["", null, "  "] }).outcome).toBe("other");
  });

  it("keeps other what no vote or wording proves approved", () => {
    expect(read({ motionName: "approve" }).outcome).toBe("other");
    expect(read({ motionName: "approve", yesVotes: ["A"], noVotes: ["B", "C"] }).outcome).toBe(
      "other",
    );
    expect(read({ motionName: "approve", yesVotes: ["A"], noVotes: ["B"] }).outcome).toBe("other");
    for (const name of [
      "Tabled",
      "Recommend approval to the town council",
      "Deny",
      "Not approved",
      "Approve and ref.to Finance",
      "Approve; ref to committee",
      "Approve and forward to Council",
      "Approve recommendations",
      "Approve postponement",
      "Approve the deferral",
      "Motion to approve failed",
      "Rescind approved contract",
    ]) {
      expect(read({ motionName: name, yesVotes: ["A. Member"] }).outcome).toBe("other");
    }
  });
});

describe("parseEscribeAgenda", () => {
  it("keeps the files of a heading over rows, and of a row with no number, on their own row", () => {
    const row = (id: number, level: number, n: string, title: string, file: number | null) =>
      `<div class='AgendaItem AgendaItem${id} '><h${level} class='TitleHeader'>` +
      `<div class='AgendaItemCounter'>${n}</div><div class='AgendaItemTitle'>${title}</div></h${level}>` +
      (file ? `<a href='filestream.ashx?DocumentId=${file}'>File ${file}</a>` : "") +
      "</div>";
    const p = parseEscribeAgenda(
      row(1, 2, "8.", "CONSENT AGENDA", 91) +
        row(2, 3, "8.a", "Paving contract", null) +
        row(3, 3, "", "Minutes of the last meeting", 92) +
        row(4, 3, "", "A note with no file", null),
      "pub-example",
    );
    expect(p.items.map((i) => [i.itemNumber, i.section, i.attachments.length])).toEqual([
      ["8.", null, 1],
      ["8.a", "CONSENT AGENDA", 0],
      [null, "CONSENT AGENDA", 1],
    ]);
  });

  it("names the outer heading a subheading would hide (CONSENT CALENDAR over Bids)", () => {
    const row = (id: number, h: number, n: string, title: string) =>
      `<div class="AgendaItemContainer"><div class="AgendaItem AgendaItem${id}"><h${h} class="x" id="AgendaItemAgendaItem${id}TitleHeader"><div class="AgendaItemCounter">${n}</div><div class="AgendaItemTitle"><a>${title}</a></div></h${h}></div></div>`;
    const html =
      row(1, 2, "7.", "CONSENT CALENDAR") +
      row(2, 3, "7.a", "Bids") +
      row(3, 4, "7.a.1", "Award a paving bid") +
      row(4, 3, "7.b", "CONSENT CALENDAR - TRAFFIC") +
      row(5, 4, "7.b.1", "Stop sign on Elm Street") +
      row(6, 2, "8.", "NEW BUSINESS") +
      row(7, 3, "8.a", "Sewer rates");
    expect(parseEscribeAgenda(html, "pub-x").items.map((i) => [i.itemNumber, i.section])).toEqual([
      ["7.a.1", "CONSENT CALENDAR: Bids"],
      ["7.b.1", "CONSENT CALENDAR - TRAFFIC"],
      ["8.a", "NEW BUSINESS"],
    ]);
  });

  it("does not give the last item the selected-item panel's list of every item's files (Teton Co WY)", () => {
    const item = (id: number, n: string, title: string, doc: number | null) =>
      `<div class='AgendaItemContainer'><div class='AgendaItem AgendaItem${id}'><h2 id='AgendaItemAgendaItem${id}TitleHeader'><div class='AgendaItemCounter'>${n}</div><div class='AgendaItemTitle'><a>${title}</a></div></h2>` +
      (doc === null
        ? ""
        : `<div class='AgendaItemAttachmentsList'><a href="filestream.ashx?DocumentId=${doc}">File ${doc}</a></div>`) +
      `</div></div>`;
    const panel =
      `<div class='visible-md visible-lg AgendaItemSelectedDetailsContainer'><ol>` +
      [101, 102, 103]
        .map((d) => `<li><a href="filestream.ashx?DocumentId=${d}">File ${d}</a></li>`)
        .join("") +
      `</ol></div>`;
    const html =
      item(1, "A.1", "First", 101) +
      item(2, "A.2", "Second", 102) +
      item(3, "C.", "Adjourn", null) +
      panel;
    const p = parseEscribeAgenda(html, "pub-x");
    expect(
      p.items.map((i) => [i.itemNumber, i.attachments.map((a) => a.vendorAttachmentId)]),
    ).toEqual([
      ["A.1", ["101"]],
      ["A.2", ["102"]],
      ["C.", []],
    ]);
  });

  it("keeps numbered items under their sections with deduplicated file links", () => {
    const p = parseEscribeAgenda(HOLLISTER, "pub-hollister");
    expect(p.recognized).toBe(true);
    // "6. CONSENT ITEMS" has a file of its own, kept on the heading it was published on.
    const numbers = ["4.1", "6.", "6.1", "6.2", "6.3", "6.4", "6.5"];
    expect(p.items.map((i) => i.itemNumber)).toEqual(numbers);
    expect(byNumber(p, "6.")!.attachments.length).toBeGreaterThan(0);
    const warrants = byNumber(p, "6.2")!;
    expect(warrants.section).toBe("CONSENT ITEMS");
    expect(warrants.title).toBe("WARRANT REGISTER OCTOBER 05, 2026");
    const ids = warrants.attachments.map((a) => a.vendorAttachmentId);
    expect(new Set(ids).size).toBe(ids.length);
    expect(warrants.attachments[0]!.url).toMatch(
      /^https:\/\/pub-hollister\.escribemeetings\.com\/filestream\.ashx\?DocumentId=\d+$/,
    );
    expect(p.items.every((i) => i.outcome === null)).toBe(true);
  });

  it("reads the double-quoted layout too (Coronado)", () => {
    const p = parseEscribeAgenda(CORONADO, "pub-coronado");
    expect(p.recognized).toBe(true);
    expect(p.items.map((i) => [i.itemNumber, i.vendorItemId])).toEqual([
      ["3.a", "5709"],
      ["3.b", "5710"],
      ["3.c", "5660"],
      ["4.a", "5216"],
    ]);
    expect(p.items[0]!.section).toBe("PRESENTATIONS");
    expect(p.items[1]!.title).toBe("Proclamation: Coronado High School Girls' Volleyball Day");
  });

  it("takes sections from the heading level when children restart their numbers (Saline Co)", () => {
    const p = parseEscribeAgenda(SALINE, "pub-salinecounty");
    const numbers = p.items.map((i) => i.itemNumber);
    expect(numbers.slice(0, 5)).toEqual(["A.", "B.", "C.", "D.1", "D.2"]);
    expect(numbers).not.toContain("D.");
    expect(numbers).not.toContain("E.");
    expect(numbers).not.toContain("F.");
    expect(numbers).toContain("E.7");
    expect(numbers).toContain("F.2"); // the fixture ends after F.2
    const treasurer = p.items.find((i) => i.title.startsWith("Treasurer"))!;
    expect(treasurer).toMatchObject({ itemNumber: "F.1", section: "Informational Items" });
    expect(p.items.find((i) => i.itemNumber === "D.11")!.section).toBe("Consent Agenda");
    // Numbers stay unique within the agenda.
    expect(new Set(numbers).size).toBe(numbers.length);
  });

  it("falls back to numbers when every row is at one heading level", () => {
    const row = (id: number, n: string, title: string) =>
      `<div class="AgendaItemContainer"><div class="AgendaItem AgendaItem${id}"><h2 class="x" id="AgendaItemAgendaItem${id}TitleHeader"><div class="AgendaItemCounter">${n}</div><div class="AgendaItemTitle"><a>${title}</a></div></h2></div></div>`;
    const html =
      row(1, "6.", "Consent Calendar") + row(2, "6.1", "Minutes") + row(3, "6.2", "Warrants");
    const p = parseEscribeAgenda(html, "pub-x");
    expect(p.items.map((i) => [i.itemNumber, i.section])).toEqual([
      ["6.1", "Consent Calendar"],
      ["6.2", "Consent Calendar"],
    ]);
  });

  it("takes an empty section-named row for a heading (Raleigh: D. Report of Committees)", () => {
    const row = (id: number, h: number, n: string, title: string) =>
      `<div class="AgendaItemContainer"><div class="AgendaItem AgendaItem${id}"><h${h} class="x" id="AgendaItemAgendaItem${id}TitleHeader"><div class="AgendaItemCounter">${n}</div><div class="AgendaItemTitle"><a>${title}</a></div></h${h}></div></div>`;
    const html =
      row(1, 2, "C.", "Call to Order") +
      row(2, 2, "D.", "Report of Committees") +
      row(3, 2, "E.", "Old Business") +
      row(4, 3, "E.1", "Rezoning Z-24-26 1613 Battery Drive");
    const p = parseEscribeAgenda(html, "pub-x");
    expect(p.items.map((i) => [i.itemNumber, i.title, i.section])).toEqual([
      ["C.", "Call to Order", null],
      ["E.1", "Rezoning Z-24-26 1613 Battery Drive", "Old Business"],
    ]);
  });

  it("keeps an empty section-named row that has files of its own (Beaumont CA: CITY TREASURER REPORT)", () => {
    const row = (id: number, h: number, n: string, title: string, docs: number[] = []) =>
      `<div class="AgendaItemContainer"><div class="AgendaItem AgendaItem${id}"><h${h} class="x" id="AgendaItemAgendaItem${id}TitleHeader"><div class="AgendaItemCounter">${n}</div><div class="AgendaItemTitle"><a>${title}</a></div></h${h}>${docs
        .map((d) => `<a href="filestream.ashx?DocumentId=${d}">File ${d}</a>`)
        .join("")}</div></div>`;
    const read = (html: string) =>
      parseEscribeAgenda(html, "pub-x").items.map((i) => [
        i.itemNumber,
        i.title,
        i.section,
        i.attachments.length,
      ]);
    // Sections read from the heading level, then from the numbers (every row at one level).
    for (const child of [3, 2]) {
      expect(
        read(
          row(1, 2, "1.", "CONSENT CALENDAR") +
            row(2, child, "1.1", "Warrants") +
            row(3, 2, "2.", "CITY TREASURER REPORT", [7, 8]) +
            row(4, 2, "3.", "CITY CLERK REPORT"),
        ),
      ).toEqual([
        ["1.1", "Warrants", "CONSENT CALENDAR", 0],
        ["2.", "CITY TREASURER REPORT", null, 2],
      ]);
    }
  });

  it("calls a page without item markup unrecognized, not empty", () => {
    const p = parseEscribeAgenda("<html><body>Agenda</body></html>", "pub-x");
    expect(p).toEqual({ items: [], dropped: 0, recognized: false });
  });
});

describe("tagAgendaItem", () => {
  it("prefers the platform's matter type when the title says nothing", () => {
    expect(tagAgendaItem("Final Adoption of Ordinances.", "Final Adoption of Ordinance")).toEqual({
      itemType: "ordinance",
      itemTypeSource: MATTER_TYPE_SOURCE,
      topic: "other",
      topicTagSource: AGENDA_TAGGER,
    });
    expect(tagAgendaItem("Approval of City Council Minutes.", null).itemType).toBe("procedural");
    expect(tagAgendaItem("Rezone of 12 Main St", null)).toMatchObject({
      itemType: "zoning",
      itemTypeSource: AGENDA_TAGGER,
      topic: "land_use_housing",
    });
  });

  it.each([
    ["Award of contract to Acme Paving for 2027 street resurfacing", "contract"],
    ["Bid award for police vehicles", "contract"],
    ["Service award presentation to Chief Lee", "ceremonial"],
  ] as const)("types %s as %s", (title, want) => {
    expect(tagAgendaItem(title, null).itemType).toBe(want);
  });

  it.each([
    ["Authorize the City Manager to execute it", "other"],
    ["Six-month extension of lease for the senior center", "parks_library_culture"],
    ["Taxi permit for Yellow Cab", "other"],
    ["Proclaiming November as Native American Heritage Month", "ceremonial"],
    ["Purchase of IT equipment", "technology_admin"],
    ["Property tax levy for 2027", "budget_finance"],
  ] as const)("puts %s under %s", (title, want) => {
    expect(tagAgendaItem(title, null).topic).toBe(want);
  });

  it("only emits vocabulary values on every fixture item (completeness)", () => {
    const all = [
      parseLegistarItems(RR_ITEMS),
      parseLegistarItems(SJ_ITEMS),
      parseCivicClerkAgenda(PARKER),
      parseCivicClerkAgenda(LARIMER),
      parseEscribeAgenda(HOLLISTER, "pub-hollister"),
    ].flatMap((p) => p.items);
    expect(all.length).toBeGreaterThan(30);
    for (const item of all) {
      const t = tagAgendaItem(item.title, item.matterType);
      expect(AGENDA_ITEM_TYPES).toContain(t.itemType);
      expect(AGENDA_ITEM_TOPICS).toContain(t.topic);
      expect([AGENDA_TAGGER, MATTER_TYPE_SOURCE]).toContain(t.itemTypeSource);
      if (item.outcome !== null) expect(AGENDA_ITEM_OUTCOMES).toContain(item.outcome);
      for (const v of item.votes) expect(AGENDA_VOTE_VALUES).toContain(v.vote);
    }
  });
});

describe("URLs", () => {
  it("builds each platform's items URL and checks a posted one against the meeting", () => {
    const lg = agendaItemsUrl("legistar", "roundrock", "3430");
    expect(lg).toBe(
      "https://webapi.legistar.com/v1/roundrock/events/3430/eventitems?Attachments=1",
    );
    expect(itemsUrlMatchesMeeting("legistar", "roundrock", "3430", lg)).toBe(true);
    expect(itemsUrlMatchesMeeting("legistar", "roundrock", "3431", lg)).toBe(false);
    expect(itemsUrlMatchesMeeting("legistar", "austin", "3430", lg)).toBe(false);
    const es = agendaItemsUrl("escribe", "pub-hollister", "8d153d40-63ce-4acb-9d87-2c8fca1df52f");
    expect(es).toBe(
      "https://pub-hollister.escribemeetings.com/Meeting.aspx?Id=8d153d40-63ce-4acb-9d87-2c8fca1df52f&Agenda=Agenda&lang=English",
    );
    expect(
      itemsUrlMatchesMeeting(
        "escribe",
        "pub-hollister",
        "8d153d40-63ce-4acb-9d87-2c8fca1df52f",
        es,
      ),
    ).toBe(true);
    // CivicClerk's agenda id is not the event id: any /v1/Meetings/{n} on the tenant's API host.
    const cc = agendaItemsUrl("civicclerk", "parkerco", "2227");
    expect(cc).toBe("https://parkerco.api.civicclerk.com/v1/Meetings/2227");
    expect(itemsUrlMatchesMeeting("civicclerk", "parkerco", "2604", cc)).toBe(true);
    expect(itemsUrlMatchesMeeting("civicclerk", "larimercoco", "2604", cc)).toBe(false);
    expect(itemsUrlMatchesMeeting("civicclerk", "parkerco", "2604", `${cc}?x=1`)).toBe(false);
    expect(
      itemsUrlMatchesMeeting("civicclerk", "parkerco", "2604", cc.replace("https", "http")),
    ).toBe(false);
    expect(() => agendaItemsUrl("legistar", "x", "1 or 1=1")).toThrow();
    expect(legistarVotesUrl("roundrock", "57091")).toBe(
      "https://webapi.legistar.com/v1/roundrock/eventitems/57091/votes",
    );
  });
});

describe("parseAgendaPost", () => {
  it("accepts a response or a failure and refuses the rest", () => {
    expect(parseAgendaPost({ meeting_id: 1, url: "https://x", body: "[]" })).toMatchObject({
      ok: true,
      kind: "response",
      input: { meetingId: 1, kind: "items" },
    });
    expect(
      parseAgendaPost({ meeting_id: 1, kind: "votes", url: "https://x", failure: "http_404" }),
    ).toMatchObject({ ok: true, kind: "failure" });
    expect(parseAgendaPost({ meeting_id: 0, url: "https://x", body: "" }).ok).toBe(false);
    expect(parseAgendaPost({ meeting_id: 1, kind: "minutes", url: "https://x", body: "" }).ok).toBe(
      false,
    );
    expect(parseAgendaPost({ meeting_id: 1, url: "https://x" }).ok).toBe(false);
    expect(
      parseAgendaPost({ meeting_id: 1, url: "https://x", body: "", vendor_item_id: 5 }).ok,
    ).toBe(false);
    expect(parseAgendaPost([]).ok).toBe(false);
  });
});

describe("migration 0024", () => {
  it("adds three tables and changes no existing table (ruling: additive only)", async () => {
    const before = await migratedD1({ through: "0023_census_finance.sql" });
    const after = await migratedD1({ through: "0024_agenda_items.sql" });
    const tables = (s: typeof after.sqlite) =>
      (
        s.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name`).all() as {
          name: string;
        }[]
      ).map((r) => r.name);
    const old = tables(before.sqlite);
    expect(tables(after.sqlite).filter((t) => !old.includes(t))).toEqual([
      "agenda_item_attachments",
      "agenda_item_votes",
      "agenda_items",
    ]);
    const shape = (s: typeof after.sqlite, t: string) => ({
      cols: s.prepare(`PRAGMA table_info(${t})`).all(),
      idx: s.prepare(`PRAGMA index_list(${t})`).all(),
    });
    for (const t of old) expect(shape(after.sqlite, t)).toEqual(shape(before.sqlite, t));
  });
});

// ── D1 ─────────────────────────────────────────────────────────────────────────────────────

async function seeded() {
  const { db, sqlite } = await migratedD1();
  seedGovernments(sqlite, [
    { id: "1", name: "City of Round Rock", state: "TX", status: "found" },
    { id: "2", name: "Town of Parker", state: "CO", status: "found" },
    { id: "3", name: "City of Hollister", state: "CA", status: "found" },
    { id: "4", name: "City of Ankeny", state: "IA", status: "found" },
    { id: "5", name: "Polk County", state: "IA", status: "found" },
  ]);
  const run = (sql: string, ...p: unknown[]) => sqlite.prepare(sql).all(...p);
  for (const g of ["1", "2", "3", "4", "5"]) {
    run(
      `INSERT INTO website_candidates (id, government_id, url, source, found_at, verdict)
       VALUES (?, ?, ?, 'manual', '2026-10-01', 'accepted')`,
      Number(g) * 11,
      g,
      `https://gov${g}.example/`,
    );
  }
  const source = (id: number, gid: string, platform: string, tenant: string, status = "active") =>
    run(
      `INSERT INTO meeting_sources (id, government_id, website_candidate_id, platform, tenant,
                                    portal_url, status, created_at)
       VALUES (?, ?, ?, ?, ?, 'https://portal.example/', ?, '2026-11-01')`,
      id,
      gid,
      Number(gid) * 11,
      platform,
      tenant,
      status,
    );
  source(1, "1", "legistar", "roundrock");
  source(2, "2", "civicclerk", "parkerco");
  source(3, "3", "escribe", "pub-hollister");
  source(4, "4", "agendacenter", "https://www.ankenyiowa.gov");
  source(5, "5", "legistar", "polk", "shared");
  const meeting = (
    id: number,
    src: number,
    gid: string,
    platform: string,
    ev: string,
    date: string,
    cancelled = 0,
  ) =>
    run(
      `INSERT INTO meetings (id, meeting_source_id, government_id, platform, vendor_event_id,
                             meeting_date, cancelled, snapshot_id, first_seen_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 1, '2026-11-01', '2026-11-01')`,
      id,
      src,
      gid,
      platform,
      ev,
      date,
      cancelled,
    );
  meeting(10, 1, "1", "legistar", "3430", "2026-11-19");
  meeting(11, 1, "1", "legistar", "3431", "2026-11-26", 1); // cancelled
  meeting(12, 1, "1", "legistar", "3000", "2025-01-10"); // out of window
  meeting(20, 2, "2", "civicclerk", "2604", "2026-11-02");
  meeting(30, 3, "3", "escribe", "8d153d40-63ce-4acb-9d87-2c8fca1df52f", "2026-10-05");
  meeting(40, 4, "4", "agendacenter", "ac-1", "2026-11-02");
  meeting(50, 5, "5", "legistar", "77", "2026-11-03");
  meeting(13, 1, "1", "legistar", "3432", "2026-11-20"); // withdrawn by the platform
  run(
    `INSERT INTO meeting_details (meeting_id, last_seen_at, last_seen_snapshot_id, withdrawn_at,
                                  updated_at)
     VALUES (13, '2026-11-01', 1, '2026-11-25', '2026-11-25')`,
  );
  return { db, sqlite };
}

function bucket() {
  const puts: string[] = [];
  return {
    puts,
    r2: {
      put: (key: string) => {
        puts.push(key);
        return Promise.resolve(null);
      },
    } as unknown as R2Bucket,
  };
}

const RR_URL = agendaItemsUrl("legistar", "roundrock", "3430");
const items = (meetingId: number, url: string, body: string) => ({
  meetingId,
  kind: "items" as const,
  url,
  contentType: "application/json",
  body,
});

describe("recordAgendaResponse", () => {
  it("stores the raw response, then writes items, attachments and tags", async () => {
    const { db, sqlite } = await seeded();
    const b = bucket();
    const out = await recordAgendaResponse(db, b.r2, items(10, RR_URL, RR_ITEMS));
    expect(out).toMatchObject({
      outcome: "loaded",
      items: 6,
      inserted: 6,
      updated: 0,
      dropped: 10,
    });
    expect(b.puts[0]).toMatch(
      /^sources\/agenda_items_legistar\/\d{4}-\d{2}-\d{2}\/roundrock-3430-/,
    );
    const snap = sqlite
      .prepare(`SELECT source, source_url FROM source_snapshots WHERE id = ?`)
      .get(out.snapshotId);
    expect(snap).toEqual({ source: "agenda_items_legistar", source_url: RR_URL });
    const row = sqlite
      .prepare(`SELECT * FROM agenda_items WHERE vendor_item_id = '57091'`)
      .get() as Record<string, unknown>;
    expect(row).toMatchObject({
      meeting_id: 10,
      government_id: "1",
      platform: "legistar",
      item_number: "I.1",
      matter_file: "2026-275",
      outcome: "passed",
      topic_tag_source: AGENDA_TAGGER,
      snapshot_id: out.snapshotId,
    });
    expect(AGENDA_ITEM_TYPES).toContain(row.item_type);
    expect(out.attachments).toBe(
      Number(sqlite.prepare(`SELECT COUNT(*) n FROM agenda_item_attachments`).get()!.n),
    );
    // Items with a recorded result are offered for a roll-call read.
    expect(out.voteItemIds.sort()).toEqual(["57091", "57094", "57101", "57211"]);
    const runs = sqlite
      .prepare(`SELECT status, method, subject_id FROM flow_runs WHERE flow = ?`)
      .all(AGENDA_ITEMS_FLOW);
    expect(runs).toEqual([{ status: "loaded", method: "items", subject_id: "meeting:10" }]);
  });

  it("is idempotent; a changed item moves to the new snapshot; other taggers' tags stay", async () => {
    const { db, sqlite } = await seeded();
    const b = bucket();
    const first = await recordAgendaResponse(db, b.r2, items(10, RR_URL, RR_ITEMS));
    const again = await recordAgendaResponse(db, b.r2, items(10, RR_URL, RR_ITEMS));
    expect(again).toMatchObject({ duplicate: true, inserted: 0, updated: 0, items: 6 });
    // A later, better tagger set this topic: the rules must not overwrite it.
    sqlite
      .prepare(
        `UPDATE agenda_items SET topic = 'public_safety', topic_tag_source = 'hand-2026-12'
         WHERE vendor_item_id = '57084'`,
      )
      .all();
    const changed = RR_ITEMS.replace('"EventItemPassedFlag": 1', '"EventItemPassedFlag": 0');
    const third = await recordAgendaResponse(db, b.r2, items(10, RR_URL, changed));
    expect(third.updated).toBe(1);
    expect(third.snapshotId).not.toBe(first.snapshotId);
    const failed = sqlite
      .prepare(`SELECT outcome, snapshot_id FROM agenda_items WHERE outcome = 'failed'`)
      .all();
    expect(failed).toEqual([{ outcome: "failed", snapshot_id: third.snapshotId }]);
    expect(
      sqlite
        .prepare(`SELECT topic, topic_tag_source FROM agenda_items WHERE vendor_item_id = '57084'`)
        .get(),
    ).toEqual({ topic: "public_safety", topic_tag_source: "hand-2026-12" });
    expect(Number(sqlite.prepare(`SELECT COUNT(*) n FROM agenda_items`).get()!.n)).toBe(6);
  });

  it("writes a Legistar roll call for an item of the meeting", async () => {
    const { db, sqlite } = await seeded();
    const b = bucket();
    await recordAgendaResponse(db, b.r2, items(10, RR_URL, RR_ITEMS));
    const url = legistarVotesUrl("roundrock", "57091");
    const out = await recordAgendaResponse(db, b.r2, {
      meetingId: 10,
      kind: "votes",
      url,
      contentType: "application/json",
      body: RR_VOTES,
      vendorItemId: "57091",
    });
    expect(out).toMatchObject({ outcome: "loaded", votes: 7 });
    const votes = sqlite
      .prepare(
        `SELECT v.person_name, v.vote, v.vote_raw FROM agenda_item_votes v
         JOIN agenda_items i ON i.id = v.agenda_item_id WHERE i.vendor_item_id = '57091'
         ORDER BY v.id LIMIT 1`,
      )
      .all();
    expect(votes).toEqual([{ person_name: "Craig Morgan", vote: "yes", vote_raw: "Aye" }]);
    // Votes for an item not on this meeting, or at another URL, are refused.
    const base = { meetingId: 10, kind: "votes" as const, contentType: "", body: RR_VOTES };
    await expect(
      recordAgendaResponse(db, b.r2, {
        ...base,
        url: legistarVotesUrl("roundrock", "1"),
        vendorItemId: "1",
      }),
    ).rejects.toThrow(AgendaInputError);
    await expect(
      recordAgendaResponse(db, b.r2, { ...base, url, vendorItemId: "57094" }),
    ).rejects.toThrow(AgendaInputError);
  });

  it("marks a stored placeholder row superseded though the answer then lists no item", async () => {
    const { db, sqlite } = await seeded();
    const b = bucket();
    const url = agendaItemsUrl("civicclerk", "parkerco", "2227");
    const run = (sql: string, ...p: unknown[]) => sqlite.prepare(sql).all(...p);
    // As the older parser stored Chaffee Co's placeholder, plus a real item of another id.
    for (const [v, title] of [
      ["18054", "See Uploaded Agenda"],
      ["555", "Approve the minutes"],
    ])
      run(
        `INSERT INTO agenda_items (meeting_id, government_id, platform, vendor_item_id, title,
                                   snapshot_id, first_seen_at, updated_at)
         VALUES (20, '2', 'civicclerk', ?, ?, 1, '2026-12-01', '2026-12-01')`,
        v,
        title,
      );
    const out = await recordAgendaResponse(db, b.r2, items(20, url, CHAFFEE_PLACEHOLDER));
    expect(out).toMatchObject({ outcome: "loaded", items: 0, superseded: 1 });
    const live = () =>
      run(
        `SELECT vendor_item_id v FROM agenda_items WHERE meeting_id = 20 AND superseded_at IS NULL`,
      ).map((r) => (r as { v: string }).v);
    // Only the row the answer names as no item; an answer listing nothing marks nothing.
    expect(live()).toEqual(["555"]);
    const empty = await recordAgendaResponse(
      db,
      b.r2,
      items(
        20,
        url,
        CHAFFEE_PLACEHOLDER.replace(
          /"items":\[[\s\S]*\],"publishedFiles"/,
          '"items":[],"publishedFiles"',
        ),
      ),
    );
    expect(empty).toMatchObject({ outcome: "loaded", items: 0, superseded: 0 });
    expect(live()).toEqual(["555"]);
  });

  it("writes CivicClerk motions as named votes and eScribe items with file links", async () => {
    const { db, sqlite } = await seeded();
    const b = bucket();
    const cc = await recordAgendaResponse(
      db,
      b.r2,
      items(20, agendaItemsUrl("civicclerk", "parkerco", "2227"), PARKER),
    );
    expect(cc.outcome).toBe("loaded");
    expect(cc.voteItemIds).toEqual([]);
    expect(Number(sqlite.prepare(`SELECT COUNT(*) n FROM agenda_item_votes`).get()!.n)).toBe(
      cc.votes,
    );
    expect(cc.votes).toBeGreaterThan(20);
    const es = await recordAgendaResponse(
      db,
      b.r2,
      items(
        30,
        agendaItemsUrl("escribe", "pub-hollister", "8d153d40-63ce-4acb-9d87-2c8fca1df52f"),
        HOLLISTER,
      ),
    );
    expect(es).toMatchObject({ outcome: "loaded", items: 7 });
    expect(b.puts.at(-1)).toMatch(/\.html$/);
    const urls = sqlite
      .prepare(
        `SELECT COUNT(*) n, SUM(a.url IS NULL) no_url, i.platform FROM agenda_item_attachments a
         JOIN agenda_items i ON i.id = a.agenda_item_id GROUP BY i.platform ORDER BY i.platform`,
      )
      .all() as { n: number; no_url: number; platform: string }[];
    expect(urls.find((u) => u.platform === "civicclerk")!.no_url).toBe(
      urls.find((u) => u.platform === "civicclerk")!.n,
    );
    expect(urls.find((u) => u.platform === "escribe")!.no_url).toBe(0);
  });

  it("refuses another meeting's URL, unread platforms and shared sources", async () => {
    const { db } = await seeded();
    const b = bucket();
    await expect(
      recordAgendaResponse(
        db,
        b.r2,
        items(10, agendaItemsUrl("legistar", "roundrock", "3431"), "[]"),
      ),
    ).rejects.toThrow(AgendaInputError);
    // AgendaCenter meeting 40 has no agenda_url: nothing can be its agenda.
    await expect(
      recordAgendaResponse(db, b.r2, items(40, "https://www.ankenyiowa.gov/", "x")),
    ).rejects.toThrow(AgendaInputError);
    await expect(
      recordAgendaResponse(db, b.r2, items(50, agendaItemsUrl("legistar", "polk", "77"), "[]")),
    ).rejects.toThrow(/shared/);
    await expect(recordAgendaResponse(db, b.r2, items(999, RR_URL, "[]"))).rejects.toThrow(
      /unknown/,
    );
    expect(b.puts).toEqual([]);
  });

  it("records a parse failure, and an unrecognized eScribe layout as one", async () => {
    const { db, sqlite } = await seeded();
    const b = bucket();
    const bad = await recordAgendaResponse(db, b.r2, items(10, RR_URL, "<html>oops</html>"));
    expect(bad.outcome).toBe("parse_failed");
    const es = await recordAgendaResponse(
      db,
      b.r2,
      items(
        30,
        agendaItemsUrl("escribe", "pub-hollister", "8d153d40-63ce-4acb-9d87-2c8fca1df52f"),
        "<html></html>",
      ),
    );
    expect(es).toMatchObject({
      outcome: "parse_failed",
      error: "no item markup",
    });
    expect(b.puts.length).toBe(2); // the raw responses are still kept
    expect(Number(sqlite.prepare(`SELECT COUNT(*) n FROM agenda_items`).get()!.n)).toBe(0);
    // A failed read marks nothing superseded.
    await recordAgendaResponse(db, b.r2, items(10, RR_URL, RR_ITEMS));
    await recordAgendaResponse(db, b.r2, items(10, RR_URL, "<html>again</html>"));
    expect(
      Number(
        sqlite.prepare(`SELECT COUNT(*) n FROM agenda_items WHERE superseded_at IS NOT NULL`).get()!
          .n,
      ),
    ).toBe(0);
  });
});

describe("re-reads", () => {
  const ccUrl = agendaItemsUrl("civicclerk", "parkerco", "2227");

  it("drops votes a corrected CivicClerk read no longer lists", async () => {
    const { db, sqlite } = await seeded();
    const b = bucket();
    await recordAgendaResponse(db, b.r2, items(20, ccUrl, PARKER));
    const count = () =>
      Number(
        sqlite
          .prepare(
            `SELECT COUNT(*) n FROM agenda_item_votes v JOIN agenda_items i ON i.id = v.agenda_item_id
             WHERE i.vendor_item_id = '22586'`,
          )
          .get()!.n,
      );
    expect(count()).toBe(5);
    // Minutes corrected: one member's vote on 7.15 is now "no", another is gone.
    const fixed = PARKER.replace(
      '"motionName": "Approve Ordinance No. 7.15 on second reading"',
      '"motionName": "Approve Ordinance No. 7.15 on second reading", "corrected": true',
    );
    const data = JSON.parse(fixed) as { items: Record<string, unknown>[] };
    const find = (xs: Record<string, unknown>[]): Record<string, unknown> | undefined => {
      for (const x of xs) {
        if (x.id === 22586) return x;
        const hit = find((x.childItems as Record<string, unknown>[]) ?? []);
        if (hit) return hit;
      }
      return undefined;
    };
    const motion = (find(data.items)!.minutesItemVotes as Record<string, string[]>[])[0]!;
    motion.yesVotes = ["Laura Hefta", "Anne Barrington", "Brandi Wilks"];
    motion.noVotes = ["Todd Hendreks"];
    await recordAgendaResponse(db, b.r2, items(20, ccUrl, JSON.stringify(data)));
    expect(count()).toBe(4);
    expect(
      sqlite
        .prepare(
          `SELECT v.vote FROM agenda_item_votes v JOIN agenda_items i ON i.id = v.agenda_item_id
           WHERE i.vendor_item_id = '22586' AND v.person_name = 'Todd Hendreks'`,
        )
        .all(),
    ).toEqual([{ vote: "no" }]);
  });

  it("never erases a recorded Legistar roll call with an empty one", async () => {
    const { db, sqlite } = await seeded();
    const b = bucket();
    await recordAgendaResponse(db, b.r2, items(10, RR_URL, RR_ITEMS));
    const url = legistarVotesUrl("roundrock", "57091");
    const post = (body: string) =>
      recordAgendaResponse(db, b.r2, {
        meetingId: 10,
        kind: "votes",
        url,
        contentType: "application/json",
        body,
        vendorItemId: "57091",
      });
    await post(RR_VOTES);
    const n = () => Number(sqlite.prepare(`SELECT COUNT(*) n FROM agenda_item_votes`).get()!.n);
    expect(n()).toBe(7);
    await post("[]");
    await post('[{"VotePersonName": "Craig Morgan", "VoteValueName": null}]');
    expect(n()).toBe(7);
    // A real, smaller roll call replaces it.
    const fewer = JSON.stringify((JSON.parse(RR_VOTES) as unknown[]).slice(0, 5));
    await post(fewer);
    expect(n()).toBe(5);
  });

  it("re-tags rules tags that changed, even when the item did not", async () => {
    const { db, sqlite } = await seeded();
    const b = bucket();
    await recordAgendaResponse(db, b.r2, items(10, RR_URL, RR_ITEMS));
    // As if an older rules version had tagged it differently.
    sqlite
      .prepare(
        `UPDATE agenda_items SET topic = 'other', topic_tag_source = 'rules-v0',
                                 item_type = 'other', item_type_source = 'rules-v0'
         WHERE vendor_item_id = '57091'`,
      )
      .all();
    const again = await recordAgendaResponse(db, b.r2, items(10, RR_URL, RR_ITEMS));
    expect(again.updated).toBe(1);
    expect(
      sqlite
        .prepare(
          `SELECT topic, topic_tag_source, item_type_source FROM agenda_items
           WHERE vendor_item_id = '57091'`,
        )
        .get(),
    ).toEqual({
      topic: "land_use_housing",
      topic_tag_source: AGENDA_TAGGER,
      item_type_source: AGENDA_TAGGER,
    });
  });

  it("still replaces CivicClerk votes when only the files overflow the per-response cap", async () => {
    const { db, sqlite } = await seeded();
    const b = bucket();
    const ccUrl = agendaItemsUrl("civicclerk", "parkerco", "1");
    const tree = (voters: string[]) =>
      JSON.stringify({
        items: Array.from({ length: 80 }, (_, i) => ({
          id: 100 + i,
          agendaObjectItemNumber: `2026-${i}`,
          agendaObjectItemOutlineNumber: `${i + 1}.`,
          agendaObjectItemName: `Item ${i + 1}`,
          isSection: 0,
          childItems: [],
          minutesItemVotes:
            i === 0 ? [{ motionName: "Approve", passFail: 1, yesVotes: voters }] : [],
          attachmentsList: Array.from({ length: 40 }, (_, k) => ({
            id: (100 + i) * 100 + k,
            fileName: `f${k}`,
          })),
        })),
      });
    const first = await recordAgendaResponse(db, b.r2, items(20, ccUrl, tree(["A", "B", "C"])));
    expect(first.attachments).toBe(3000); // 3,200 listed, capped
    await recordAgendaResponse(db, b.r2, items(20, ccUrl, tree(["A", "B"])));
    expect(
      sqlite.prepare(`SELECT person_name FROM agenda_item_votes ORDER BY person_name`).all(),
    ).toEqual([{ person_name: "A" }, { person_name: "B" }]);
  });

  it("writes a large agenda in a bounded number of statements", async () => {
    const { db, sqlite } = await seeded();
    let statements = 0;
    const counting = {
      prepare: (sql: string) => db.prepare(sql),
      batch: (list: D1PreparedStatement[]) => {
        statements += list.length;
        return db.batch(list);
      },
    } as unknown as D1Database;
    const big = Array.from({ length: 400 }, (_, i) => ({
      EventItemId: 1000 + i,
      EventItemAgendaNumber: `${i + 1}`,
      EventItemTitle: `Item ${i + 1}: contract with Ünïcode Ltd`,
      EventItemMatterId: 5000 + i,
      EventItemPassedFlag: 1,
      EventItemPassedFlagName: "Pass",
      EventItemMatterAttachments: Array.from({ length: 6 }, (_, k) => ({
        MatterAttachmentId: (1000 + i) * 10 + k,
        MatterAttachmentName: `File ${k}`,
        MatterAttachmentHyperlink: `https://x.legistar.com/f/${i}/${k}.pdf`,
      })),
    }));
    // A repeated item id (a vendor glitch) must not break the multi-row upsert.
    big.push({ ...big[0]! });
    const out = await recordAgendaResponse(
      counting,
      bucket().r2,
      items(10, RR_URL, JSON.stringify(big)),
    );
    expect(out).toMatchObject({ outcome: "loaded", inserted: 400, attachments: 2400 });
    expect(Number(sqlite.prepare(`SELECT COUNT(*) n FROM agenda_items`).get()!.n)).toBe(400);
    // 400 items x 22 values at 4 a statement + 2,400 files at 16 a statement, well under D1's
    // 1,000 queries per invocation.
    expect(statements).toBeGreaterThan(100);
    expect(statements).toBeLessThan(300);
  });
});

describe("superseded items (migration 0025)", () => {
  it("adds three nullable columns to agenda_items and changes nothing else", async () => {
    const before = await migratedD1({ through: "0024_agenda_items.sql" });
    const after = await migratedD1({ through: "0025_agenda_items_superseded.sql" });
    const tables = (x: typeof after.sqlite) =>
      (
        x.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name`).all() as {
          name: string;
        }[]
      ).map((r) => r.name);
    expect(tables(after.sqlite)).toEqual(tables(before.sqlite));
    const cols = (x: typeof after.sqlite, t: string) =>
      (x.prepare(`PRAGMA table_info(${t})`).all() as { name: string; notnull: number }[]).map(
        (c) => `${c.name}:${c.notnull}`,
      );
    for (const t of tables(before.sqlite)) {
      if (t === "agenda_items") continue;
      expect(cols(after.sqlite, t)).toEqual(cols(before.sqlite, t));
    }
    expect(cols(after.sqlite, "agenda_items")).toEqual([
      ...cols(before.sqlite, "agenda_items"),
      "superseded_at:0",
      "superseded_reason:0",
      "superseded_snapshot_id:0",
    ]);
  });

  it("marks items a re-read no longer lists, unmarks them when listed again, never deletes", async () => {
    const { db, sqlite } = await seeded();
    const b = bucket();
    const first = await recordAgendaResponse(db, b.r2, items(10, RR_URL, RR_ITEMS));
    // A re-read without item 57091 (a fixed parser drops it, or the platform removed it).
    const rows = (JSON.parse(RR_ITEMS) as { EventItemId: number }[]).filter(
      (r) => r.EventItemId !== 57091,
    );
    const second = await recordAgendaResponse(db, b.r2, items(10, RR_URL, JSON.stringify(rows)));
    expect(second.superseded).toBe(1);
    const marked = () =>
      sqlite
        .prepare(
          `SELECT vendor_item_id, superseded_reason, superseded_snapshot_id FROM agenda_items
           WHERE superseded_at IS NOT NULL`,
        )
        .all();
    expect(marked()).toEqual([
      {
        vendor_item_id: "57091",
        superseded_reason: "not_listed",
        superseded_snapshot_id: second.snapshotId,
      },
    ]);
    expect(Number(sqlite.prepare(`SELECT COUNT(*) n FROM agenda_items`).get()!.n)).toBe(6);
    // Status counts only live items.
    expect((await agendaItemsStatus(db)).totals.items).toBe(5);
    // Listed again with the same data: unmarked.
    const third = await recordAgendaResponse(db, b.r2, items(10, RR_URL, RR_ITEMS));
    expect(third.snapshotId).toBe(first.snapshotId); // the same raw file
    expect(marked()).toEqual([]);
    expect((await agendaItemsStatus(db)).totals.items).toBe(6);
  });

  it("marks nothing when a read lists no items at all (an agenda taken down for a revision)", async () => {
    const { db, sqlite } = await seeded();
    const b = bucket();
    await recordAgendaResponse(db, b.r2, items(10, RR_URL, RR_ITEMS));
    const empty = await recordAgendaResponse(db, b.r2, items(10, RR_URL, "[]"));
    expect(empty.superseded).toBe(0);
    expect(
      Number(
        sqlite.prepare(`SELECT COUNT(*) n FROM agenda_items WHERE superseded_at IS NULL`).get()!.n,
      ),
    ).toBe(6);
  });
});

describe("backfillAgendaItems (stored rows, no refetch)", () => {
  it("sets Legistar outcomes from stored action text; leaves Legistar heading rows to a re-read", async () => {
    const { db, sqlite } = await seeded();
    await recordAgendaResponse(db, bucket().r2, items(10, RR_URL, RR_ITEMS));
    const one = (sql: string, ...p: unknown[]) => sqlite.prepare(sql).all(...p);
    // As the first load stored them: a consent item whose result is only in its action, and an
    // empty heading of a sectioned agenda.
    one(`UPDATE agenda_items SET outcome = NULL, outcome_raw = NULL,
               action = 'approved on the Consent Calendar' WHERE vendor_item_id = '57084'`);
    one(`UPDATE agenda_items SET outcome = NULL, outcome_raw = NULL, action = 'tabled'
         WHERE vendor_item_id = '57089'`);
    one(`INSERT INTO agenda_items (meeting_id, government_id, platform, vendor_item_id, item_number,
                                   title, snapshot_id, first_seen_at, updated_at)
         VALUES (10, '1', 'legistar', 'h1', 'F.', 'Presentations', 1, 'x', 'x'),
                (10, '1', 'legistar', 'h2', 'C.', 'Call To Order', 1, 'x', 'x')`);
    const dry = await backfillAgendaItems(db, { afterId: 0, limit: 500, dryRun: true });
    // "F. Presentations" in a sectioned Legistar agenda: a stored row cannot tell a heading from a
    // lettered section (Contra Costa), so only a re-read through the parser decides it.
    expect(dry).toMatchObject({ scanned: 8, outcomes: 1, headings: 0, nextAfterId: null });
    expect(one(`SELECT COUNT(*) n FROM agenda_items WHERE superseded_at IS NOT NULL`)).toEqual([
      { n: 0 },
    ]);
    const out = await backfillAgendaItems(db, { afterId: 0, limit: 500, dryRun: false });
    expect(out).toMatchObject({ outcomes: 1, headings: 0 });
    expect(
      one(`SELECT outcome, outcome_raw FROM agenda_items WHERE vendor_item_id = '57084'`),
    ).toEqual([{ outcome: "passed", outcome_raw: "action: approved on the Consent Calendar" }]);
    expect(one(`SELECT outcome FROM agenda_items WHERE vendor_item_id = '57089'`)).toEqual([
      { outcome: null },
    ]);
    expect(
      one(
        `SELECT vendor_item_id, superseded_reason FROM agenda_items WHERE superseded_at IS NOT NULL`,
      ),
    ).toEqual([]);
    // Never deleted; a second run changes nothing; paging walks the ids.
    expect(one(`SELECT COUNT(*) n FROM agenda_items`)).toEqual([{ n: 8 }]);
    expect(await backfillAgendaItems(db, { afterId: 0, limit: 500, dryRun: false })).toMatchObject({
      outcomes: 0,
      headings: 0,
    });
    const page = await backfillAgendaItems(db, { afterId: 0, limit: 3, dryRun: true });
    expect(page.scanned).toBe(3);
    expect(page.nextAfterId).not.toBeNull();
  });

  it("clears the result of a Legistar item passed by a motion to hold it (Milwaukee)", async () => {
    const { db, sqlite } = await seeded();
    await recordAgendaResponse(db, bucket().r2, items(10, RR_URL, RR_ITEMS));
    const one = (sql: string, ...p: unknown[]) => sqlite.prepare(sql).all(...p);
    one(`UPDATE agenda_items SET outcome = 'passed', outcome_raw = 'Pass',
               action = 'HELD TO CALL OF THE CHAIR' WHERE vendor_item_id = '57084'`);
    const dry = await backfillAgendaItems(db, { afterId: 0, limit: 500, dryRun: true });
    expect(dry).toMatchObject({ outcomes: 1, headings: 0 });
    expect(one(`SELECT outcome FROM agenda_items WHERE vendor_item_id = '57084'`)).toEqual([
      { outcome: "passed" },
    ]);
    await backfillAgendaItems(db, { afterId: 0, limit: 500, dryRun: false });
    expect(
      one(`SELECT outcome, outcome_raw FROM agenda_items WHERE vendor_item_id = '57084'`),
    ).toEqual([{ outcome: null, outcome_raw: null }]);
    expect(await backfillAgendaItems(db, { afterId: 0, limit: 500, dryRun: true })).toMatchObject({
      outcomes: 0,
    });
  });

  it("marks empty headings on eScribe only, never on Legistar or CivicClerk (Dane: D. Action Items)", async () => {
    const { db, sqlite } = await seeded();
    const one = (sql: string, ...p: unknown[]) => sqlite.prepare(sql).all(...p);
    one(`INSERT INTO agenda_items (meeting_id, government_id, platform, vendor_item_id, item_number,
                                   title, snapshot_id, first_seen_at, updated_at)
         VALUES (10, '1', 'legistar', 'g1', 'D.', 'Action Items', 1, 'x', 'x'),
                (10, '1', 'legistar', 'g2', 'C.', 'Presentations', 1, 'x', 'x'),
                (10, '1', 'legistar', 'g3', 'A.', 'Call To Order', 1, 'x', 'x'),
                (20, '2', 'civicclerk', 'g4', '6', 'Action Items', 1, 'x', 'x'),
                (30, '3', 'escribe', 'g5', '6.', 'Action Items', 1, 'x', 'x'),
                (30, '3', 'escribe', 'g9', '7.1', 'Paving bid', 1, 'x', 'x'),
                (30, '3', 'escribe', 'g10', '8.', 'CITY TREASURER REPORT', 1, 'x', 'x')`);
    // An empty section-named row with a file of its own is business (g10): the parser keeps it.
    one(`INSERT INTO agenda_item_attachments (agenda_item_id, vendor_attachment_id, snapshot_id,
                                              updated_at)
         SELECT id, '7', 1, 'x' FROM agenda_items WHERE vendor_item_id = 'g10'`);
    one(`INSERT INTO agenda_items (meeting_id, government_id, platform, vendor_item_id, item_number,
                                   title, outcome, snapshot_id, first_seen_at, updated_at)
         VALUES (10, '1', 'legistar', 'g6', 'E.', 'Consent Agenda', 'passed', 1, 'x', 'x'),
                (11, '1', 'legistar', 'g7', 'F.', 'Presentations', 'passed', 1, 'x', 'x'),
                (11, '1', 'legistar', 'g8', 'G.1', 'Sectioned', NULL, 1, 'x', 'x')`);
    // Meeting 11 has a section (g8's): g7 is a decided row named like a section, kept. Meeting 30
    // (eScribe) is sectioned by g9's number: its empty "6. Action Items" is a heading. Legistar's
    // "D. Action Items" (g1) waits for a re-read: the parser, not the backfill, decides it.
    one(`UPDATE agenda_items SET section = 'G.' WHERE vendor_item_id = 'g8'`);
    one(`UPDATE agenda_items SET section = 'NEW BUSINESS' WHERE vendor_item_id = 'g9'`);
    const out = await backfillAgendaItems(db, { afterId: 0, limit: 500, dryRun: false });
    expect(out.headings).toBe(1);
    expect(
      one(
        `SELECT vendor_item_id, superseded_reason FROM agenda_items WHERE superseded_at IS NOT NULL`,
      ),
    ).toEqual([{ vendor_item_id: "g5", superseded_reason: "empty_heading" }]);
  });

  it("does not take a meeting sectioned only by heading rows for a sectioned one (Contra Costa: 2. PLEDGE OF ALLEGIANCE)", async () => {
    const { db, sqlite } = await seeded();
    const one = (sql: string, ...p: unknown[]) => sqlite.prepare(sql).all(...p);
    // Meeting 12: sections only from unnumbered department rows over top-level items: the
    // parser keeps its ALL-CAPS acts, so the backfill must too. Meeting 30 (eScribe) is sectioned
    // by its numbers ("4.1" under "4."): its empty ALL-CAPS row is a heading. Meeting 13 is the
    // same on Legistar: left to a re-read.
    one(`INSERT INTO agenda_items (meeting_id, government_id, platform, vendor_item_id, item_number,
                                   title, section, matter_id, snapshot_id, first_seen_at, updated_at)
         VALUES (12, '1', 'legistar', 'c1', '2.', 'PLEDGE OF ALLEGIANCE', NULL, NULL, 1, 'x', 'x'),
                (12, '1', 'legistar', 'c2', '7.', 'Airport lease', 'Airport', '5', 1, 'x', 'x'),
                (13, '1', 'legistar', 'c3', '3.', 'PUBLIC SAFETY SERVICES', NULL, NULL, 1, 'x', 'x'),
                (13, '1', 'legistar', 'c4', '4.1', 'Paving bid', 'NEW BUSINESS', '6', 1, 'x', 'x'),
                (30, '3', 'escribe', 'c5', '3.', 'PUBLIC SAFETY SERVICES', NULL, NULL, 1, 'x', 'x'),
                (30, '3', 'escribe', 'c6', '4.1', 'Paving bid', 'NEW BUSINESS', NULL, 1, 'x', 'x')`);
    const out = await backfillAgendaItems(db, { afterId: 0, limit: 500, dryRun: true });
    expect(out.headings).toBe(1);
    expect(out.examples.filter((e) => e.change === "heading").map((e) => e.title)).toEqual([
      "PUBLIC SAFETY SERVICES",
    ]);
  });

  it("gives the roll-call pass no item whose result came from its action (no vote was recorded)", async () => {
    const { db, sqlite } = await seeded();
    await recordAgendaResponse(db, bucket().r2, items(10, RR_URL, RR_ITEMS));
    sqlite
      .prepare(
        `UPDATE agenda_items SET outcome = 'passed', outcome_raw = 'action: approved'
         WHERE vendor_item_id = '57084'`,
      )
      .all();
    const ids = (
      await listPendingRollcalls(
        db,
        { state: null, since: null, until: null, afterId: 0, limit: 100 },
        new Date("2026-12-10T12:00:00Z"),
      )
    ).map((p) => p.vendorItemId);
    expect(ids).not.toContain("57084");
    expect(ids).toContain("57091");
  });
});

describe("recordAgendaFetchFailure", () => {
  it("logs the failure and refuses a non-token reason", async () => {
    const { db, sqlite } = await seeded();
    await recordAgendaFetchFailure(db, {
      meetingId: 10,
      kind: "items",
      url: RR_URL,
      reason: "wall_403",
    });
    expect(
      sqlite
        .prepare(`SELECT status, failure_reason FROM flow_runs WHERE flow = ?`)
        .all(AGENDA_ITEMS_FLOW),
    ).toEqual([{ status: "fetch_failed", failure_reason: "wall_403" }]);
    await expect(
      recordAgendaFetchFailure(db, {
        meetingId: 10,
        kind: "items",
        url: RR_URL,
        reason: "a b; drop",
      }),
    ).rejects.toThrow(AgendaInputError);
  });
});

describe("listPendingRollcalls (the roll-call pass's cursor)", () => {
  // Round Rock meeting 10 (held 2026-11-19): items 57091, 57094, 57101, 57211 have a result.
  const DECIDED = ["57091", "57094", "57101", "57211"];
  const all = { state: null, since: null, until: null, afterId: 0, limit: 100 };
  const now = new Date("2026-12-10T12:00:00Z"); // past the meeting's settle date (Dec 3)

  async function loaded() {
    const s = await seeded();
    const b = bucket();
    await recordAgendaResponse(s.db, b.r2, items(10, RR_URL, RR_ITEMS));
    const votes = (id: string, body: string) =>
      recordAgendaResponse(s.db, b.r2, {
        meetingId: 10,
        kind: "votes",
        url: legistarVotesUrl("roundrock", id),
        contentType: "application/json",
        body,
        vendorItemId: id,
      });
    const fail = (id: string, reason = "http_500") =>
      recordAgendaFetchFailure(s.db, {
        meetingId: 10,
        kind: "votes",
        url: legistarVotesUrl("roundrock", id),
        reason,
        vendorItemId: id,
      });
    const ranAt = (at: string) =>
      s.sqlite.prepare(`UPDATE flow_runs SET ran_at = ? WHERE method = 'votes'`).all(at);
    const pending = async (q = {}, at = now) =>
      (await listPendingRollcalls(s.db, { ...all, ...q }, at)).map((p) => p.vendorItemId);
    return { ...s, votes, fail, ranAt, pending };
  }

  it("lists decided Legistar items with no roll call read, in id order, with the votes URL parts", async () => {
    const { db, pending } = await loaded();
    expect(await pending()).toEqual(DECIDED);
    const [first] = await listPendingRollcalls(db, { ...all, limit: 1 }, now);
    expect(first).toMatchObject({ meetingId: 10, tenant: "roundrock", meetingDate: "2026-11-19" });
    // Paging: afterId continues past the last item; limit is capped and at least 1.
    expect(await pending({ afterId: first!.agendaItemId })).toEqual(DECIDED.slice(1));
    expect(await pending({ limit: 0 })).toEqual(DECIDED.slice(0, 1));
  });

  it("drops an item once its roll call is read; an empty read counts once the minutes are in", async () => {
    const s = await loaded();
    const { votes, ranAt, pending } = s;
    await votes("57091", RR_VOTES);
    expect(await pending()).toEqual(DECIDED.slice(1));
    // An empty roll call read early (Nov 20): done until the settle date, then read once more.
    await votes("57094", "[]");
    ranAt("2026-11-20T00:00:00Z");
    expect(await pending({}, new Date("2026-11-25T00:00:00Z"))).not.toContain("57094");
    expect(await pending()).toContain("57094");
    // The same empty answer read after the settle date is final.
    await votes("57094", "[]");
    s.sqlite
      .prepare(`UPDATE flow_runs SET ran_at = ? WHERE id = (SELECT MAX(id) FROM flow_runs)`)
      .all(now.toISOString());
    expect(await pending()).not.toContain("57094");
  });

  it("retries a failed read after the retry days, and gives up after the most failures", async () => {
    const { fail, ranAt, pending, sqlite } = await loaded();
    await fail("57101");
    ranAt(new Date(now.getTime() - 86_400_000).toISOString()); // yesterday
    expect(await pending()).not.toContain("57101");
    ranAt(new Date(now.getTime() - (ROLLCALL_RETRY_DAYS + 1) * 86_400_000).toISOString());
    expect(await pending()).toContain("57101");
    // A 5xx (the first failure) delays the item but never drops it; its own 4xx answers do.
    for (let n = 1; n < ROLLCALL_MAX_FAILURES; n++) await fail("57101", "http_404");
    ranAt("2026-01-01T00:00:00Z");
    expect(await pending()).toContain("57101");
    await fail("57101", "http_404");
    ranAt("2026-01-01T00:00:00Z");
    expect(await pending()).not.toContain("57101");
    // Another item's failures do not count against this one.
    expect(await pending()).toContain("57211");
    const details = sqlite
      .prepare(`SELECT detail FROM flow_runs WHERE method = 'votes' AND status = 'fetch_failed'`)
      .all() as { detail: string }[];
    expect(details.every((d) => (JSON.parse(d.detail) as { item?: string }).item === "57101")).toBe(
      true,
    );
  });

  it("never holds back or drops an item for the host's walls, robots blocks or outages", async () => {
    const { fail, ranAt, pending } = await loaded();
    for (const reason of [
      "wall_403",
      "wall_429",
      "robots",
      "robots_crawl_delay",
      "robots_wall_429",
    ])
      await fail("57211", reason);
    ranAt(now.toISOString());
    expect(await pending()).toContain("57211");
    for (let n = 0; n < ROLLCALL_MAX_FAILURES + 1; n++) await fail("57211", "http_503");
    ranAt("2026-01-01T00:00:00Z");
    expect(await pending()).toContain("57211");
  });

  it("counts a votes response that fails to parse as a failure of that item", async () => {
    const s = await loaded();
    const { votes, pending, sqlite } = s;
    expect((await votes("57211", "<html>no</html>")).outcome).toBe("parse_failed");
    s.sqlite
      .prepare(`UPDATE flow_runs SET ran_at = ? WHERE method = 'votes'`)
      .all(now.toISOString());
    expect(await pending()).not.toContain("57211");
    const row = sqlite
      .prepare(`SELECT detail FROM flow_runs WHERE method = 'votes' AND status = 'parse_failed'`)
      .get() as { detail: string };
    expect((JSON.parse(row.detail) as { item?: string }).item).toBe("57211");
  });

  it("filters by state and meeting date, and skips superseded items and shared sources", async () => {
    const { sqlite, pending } = await loaded();
    expect(await pending({ state: "TX" })).toEqual(DECIDED);
    expect(await pending({ state: "CO" })).toEqual([]);
    expect(await pending({ since: "2026-11-19", until: "2026-11-19" })).toEqual(DECIDED);
    expect(await pending({ since: "2026-11-20" })).toEqual([]);
    expect(await pending({ until: "2026-11-18" })).toEqual([]);
    sqlite
      .prepare(
        `UPDATE agenda_items SET superseded_at = '2026-12-01', superseded_reason = 'not_listed'
         WHERE vendor_item_id = '57091'`,
      )
      .all();
    expect(await pending()).toEqual(DECIDED.slice(1));
    sqlite.prepare(`UPDATE meeting_sources SET status = 'shared' WHERE id = 1`).all();
    expect(await pending()).toEqual([]);
  });

  it("refuses a votes failure without its item, or for an item not on the meeting", async () => {
    const { db } = await loaded();
    const base = { meetingId: 10, kind: "votes" as const, url: RR_URL, reason: "http_404" };
    await expect(recordAgendaFetchFailure(db, base)).rejects.toThrow(AgendaInputError);
    await expect(recordAgendaFetchFailure(db, { ...base, vendorItemId: "1" })).rejects.toThrow(
      AgendaInputError,
    );
    expect(
      parseAgendaPost({
        meeting_id: 10,
        kind: "votes",
        url: RR_URL,
        failure: "http_404",
        vendor_item_id: "57091",
      }),
    ).toMatchObject({ ok: true, kind: "failure", input: { vendorItemId: "57091" } });
  });
});

describe("agenda_items_load statuses", () => {
  it("only emits the statuses AGENDA_LOAD_OUTCOMES enumerates (completeness)", async () => {
    const { db, sqlite } = await seeded();
    const b = bucket();
    await recordAgendaResponse(db, b.r2, items(10, RR_URL, RR_ITEMS));
    await recordAgendaResponse(db, b.r2, items(10, RR_URL, "{}"));
    await recordAgendaFetchFailure(db, {
      meetingId: 10,
      kind: "items",
      url: RR_URL,
      reason: "http_404",
    });
    await recordAgendaFetchFailure(db, {
      meetingId: 20,
      kind: "items",
      url: "https://x.api.civicclerk.com/v1/Events",
      reason: "no_agenda",
    });
    const seen = (
      sqlite
        .prepare(`SELECT DISTINCT status FROM flow_runs WHERE flow = ?`)
        .all(AGENDA_ITEMS_FLOW) as {
        status: string;
      }[]
    ).map((r) => r.status);
    expect([...seen].sort()).toEqual([...AGENDA_LOAD_OUTCOMES].sort());
  });
});

describe("listAgendaMeetings", () => {
  const q = {
    platform: null,
    state: null,
    since: "2026-10-01",
    until: "2026-12-31",
    pendingOnly: false,
    afterId: 0,
    limit: 100,
  };

  it("lists meetings in the window, not cancelled or withdrawn, on unshared sources", async () => {
    const { db } = await seeded();
    const rows = await listAgendaMeetings(db, q);
    expect(rows.map((r) => r.meetingId)).toEqual([10, 20, 30]);
    expect(rows[0]).toEqual({
      meetingId: 10,
      governmentId: "1",
      platform: "legistar",
      tenant: "roundrock",
      vendorEventId: "3430",
      meetingDate: "2026-11-19",
      agendaUrl: null,
      itemsLoadedAt: null,
      population: expect.any(Number) as number,
    });
    expect(
      (await listAgendaMeetings(db, { ...q, platform: "civicclerk" })).map((r) => r.meetingId),
    ).toEqual([20]);
    expect((await listAgendaMeetings(db, { ...q, state: "CA" })).map((r) => r.meetingId)).toEqual([
      30,
    ]);
    expect(
      (await listAgendaMeetings(db, { ...q, afterId: 10, limit: 1 })).map((r) => r.meetingId),
    ).toEqual([20]);
  });

  it("neverAsked: only meetings with an agenda link that no run has asked about", async () => {
    const { db, sqlite } = await seeded();
    const ids = async () =>
      (await listAgendaMeetings(db, { ...q, neverAsked: true })).map((r) => r.meetingId);
    sqlite.prepare(`UPDATE meetings SET agenda_url = NULL`).all();
    expect(await ids()).toEqual([]);
    sqlite.prepare(`UPDATE meetings SET agenda_url = 'https://x.gov/a' WHERE id IN (10, 20)`).all();
    expect(await ids()).toEqual([10, 20]);
    // Any answer counts as asked, a failure too; a roll call or a reshape is no asking.
    const log = (id: number, status: string, method: string, reason: string | null = null) =>
      sqlite
        .prepare(
          `INSERT INTO flow_runs (flow, subject_id, status, method, failure_reason, ran_at)
           VALUES (?, ?, ?, ?, ?, '2026-12-01T00:00:00Z')`,
        )
        .all(AGENDA_ITEMS_FLOW, `meeting:${id}`, status, method, reason);
    log(10, "loaded", "votes");
    expect(await ids()).toEqual([10, 20]);
    // A server error is no answer, until the third.
    log(20, "fetch_failed", "items", "http_503");
    log(20, "fetch_failed", "items", "http_500");
    expect(await ids()).toEqual([10, 20]);
    log(10, "fetch_failed", "items", "http_404");
    expect(await ids()).toEqual([20]);
    log(20, "loaded", "items");
    expect(await ids()).toEqual([]);
  });

  it("neverAsked: leaves a third day of server errors, a failing source and a client that stopped its platform", async () => {
    const { db, sqlite } = await seeded();
    sqlite.prepare(`UPDATE meetings SET agenda_url = 'https://x.gov/a' WHERE id IN (10, 20)`).all();
    const ids = async (now = "2026-12-24T00:00:00Z") =>
      (await listAgendaMeetings(db, { ...q, neverAsked: true, now: new Date(now) })).map(
        (r) => r.meetingId,
      );
    const run = (flow: string, subject: string, reason: string, detail: string | null, day = 20) =>
      sqlite
        .prepare(
          `INSERT INTO flow_runs (flow, subject_id, status, method, failure_reason, detail, ran_at)
           VALUES (?, ?, 'fetch_failed', 'items', ?, ?, ?)`,
        )
        .all(flow, subject, reason, detail, `2026-12-${day}T00:00:00Z`);
    const tenant = (await listAgendaMeetings(db, q)).find((r) => r.meetingId === 20)!.tenant;
    const refused = (t: string) =>
      JSON.stringify({ refusals: [{ tenant: t, reason: "wall_403" }] });
    run("platform_refusal", "civicclerk", "wall_403", refused("another"));
    expect(await ids()).toEqual([10, 20]);
    run("platform_refusal", "civicclerk", "wall_403", refused(tenant));
    expect(await ids()).toEqual([10]);
    expect(await ids("2027-01-20T00:00:00Z")).toEqual([10, 20]);
    sqlite
      .prepare(`UPDATE meeting_sources SET status = 'failing' WHERE platform = 'civicclerk'`)
      .all();
    expect(await ids("2027-01-20T00:00:00Z")).toEqual([10]);
    // Three runs of one bad evening are one day.
    for (const day of [20, 20, 20, 21]) run(AGENDA_ITEMS_FLOW, "meeting:10", "http_500", null, day);
    expect(await ids()).toEqual([10]);
    run(AGENDA_ITEMS_FLOW, "meeting:10", "http_500", null, 22);
    expect(await ids()).toEqual([]);
  });

  it("keeps a meeting pending until it is read AGENDA_SETTLE_DAYS after it was held", async () => {
    const { db, sqlite } = await seeded();
    const read = (meeting: number, at: string) =>
      sqlite
        .prepare(
          `INSERT INTO flow_runs (flow, subject_id, status, method, ran_at)
           VALUES (?, ?, 'loaded', 'items', ?)`,
        )
        .all(AGENDA_ITEMS_FLOW, `meeting:${meeting}`, at);
    const pending = async () =>
      (await listAgendaMeetings(db, { ...q, pendingOnly: true })).map((r) => r.meetingId);
    expect(AGENDA_SETTLE_DAYS).toBe(14);
    // Meeting 20 was held 2026-11-02: a read before it, the day after and 13 days after (minutes
    // not in yet) leave it pending; a read 14 days after settles it.
    read(20, "2026-10-30T10:00:00Z");
    read(20, "2026-11-03T00:30:00Z");
    read(20, "2026-11-15T23:00:00Z");
    expect(await pending()).toEqual([10, 20, 30]);
    read(20, "2026-11-16T08:00:00Z");
    expect(await pending()).toEqual([10, 30]);
    // A failed read never settles a meeting.
    sqlite
      .prepare(
        `INSERT INTO flow_runs (flow, subject_id, status, method, ran_at)
         VALUES (?, 'meeting:30', 'parse_failed', 'items', '2026-11-30T08:00:00Z')`,
      )
      .all(AGENDA_ITEMS_FLOW);
    expect(await pending()).toEqual([10, 30]);
    const all = await listAgendaMeetings(db, q);
    expect(all.find((r) => r.meetingId === 20)!.itemsLoadedAt).toBe("2026-11-16T08:00:00Z");
  });
});

describe("listAgendaMeetings: a slice of ids, and a widening gap after failures", () => {
  const q = {
    platform: null,
    state: null,
    since: "2026-10-01",
    until: "2026-12-31",
    pendingOnly: true,
    afterId: 0,
    limit: 100,
  };

  it("looks no further than throughId, with a platform and a state too", async () => {
    const { db } = await seeded();
    const ids = async (over: object) =>
      (await listAgendaMeetings(db, { ...q, ...over })).map((r) => r.meetingId);
    expect(await ids({ throughId: 20 })).toEqual([10, 20]);
    expect(await ids({ throughId: 20, afterId: 10 })).toEqual([20]);
    expect(
      await ids({ throughId: 30, platform: "escribe", state: "CA", retryOn: "2026-12-22" }),
    ).toEqual([30]);
  });

  it("asks again 1, 2, 4, 8, then 16 days after the last failure since the meeting settled", async () => {
    const { db, sqlite } = await seeded();
    const fail = (at: string, status = "fetch_failed", method = "items") =>
      sqlite
        .prepare(
          `INSERT INTO flow_runs (flow, subject_id, status, method, ran_at)
           VALUES (?, 'meeting:20', ?, ?, ?)`,
        )
        .all(AGENDA_ITEMS_FLOW, status, method, at);
    const listed = async (retryOn?: string) =>
      (await listAgendaMeetings(db, { ...q, ...(retryOn ? { retryOn } : {}) })).some(
        (r) => r.meetingId === 20,
      );
    // Held 2026-11-02, settled 11-16. A failure before that, or of a roll call, does not count.
    fail("2026-11-10T19:00:00Z");
    fail("2026-11-16T19:00:00Z", "fetch_failed", "votes");
    expect(await listed("2026-11-16")).toBe(true);
    const at = ["2026-11-16", "2026-11-17", "2026-11-19", "2026-11-23", "2026-12-01", "2026-12-17"];
    const back = [
      "2026-11-17",
      "2026-11-19",
      "2026-11-23",
      "2026-12-01",
      "2026-12-17",
      "2027-01-02",
    ];
    const dayBefore = (d: string) =>
      new Date(Date.parse(d) - 86_400_000).toISOString().slice(0, 10);
    for (const [i, day] of at.entries()) {
      fail(`${day}T19:20:00Z`, i % 2 ? "parse_failed" : "fetch_failed");
      expect(await listed(dayBefore(back[i]!))).toBe(false);
      expect(await listed(back[i])).toBe(true);
    }
    // Without the option it is asked for every time, as before.
    expect(await listed()).toBe(true);
  });

  it("widens the gap after an answer of no agenda too, kept apart from the failures", async () => {
    const { db, sqlite } = await seeded();
    for (const reason of ["no_agenda", "not_listed", "http_500"])
      await recordAgendaFetchFailure(db, {
        meetingId: 20,
        kind: "items",
        url: "https://x.api.civicclerk.com/v1/Events",
        reason,
      });
    const rows = sqlite
      .prepare(`SELECT status, failure_reason r FROM flow_runs WHERE subject_id = 'meeting:20'`)
      .all();
    expect(rows).toEqual([
      { status: "no_agenda", r: "no_agenda" },
      { status: "no_agenda", r: "not_listed" },
      { status: "fetch_failed", r: "http_500" },
    ]);
    sqlite
      .prepare(`UPDATE flow_runs SET status = 'no_agenda', ran_at = '2026-11-16T19:20:00Z'`)
      .all();
    const listed = async (retryOn: string) =>
      (await listAgendaMeetings(db, { ...q, retryOn })).some((r) => r.meetingId === 20);
    // Three answers: four days.
    expect(await listed("2026-11-19")).toBe(false);
    expect(await listed("2026-11-20")).toBe(true);
  });
});

describe("agendaItemsStatus", () => {
  it("counts items, outcomes, votes, attachments, tags and loads", async () => {
    const { db } = await seeded();
    const b = bucket();
    await recordAgendaResponse(db, b.r2, items(10, RR_URL, RR_ITEMS));
    await recordAgendaResponse(
      db,
      b.r2,
      items(20, agendaItemsUrl("civicclerk", "parkerco", "1"), PARKER),
    );
    const s = await agendaItemsStatus(db);
    const lg = s.platforms.find((p) => p.platform === "legistar")!;
    expect(lg).toMatchObject({
      items: 6,
      meetings: 1,
      governments: 1,
      matterLinked: 6,
      passed: 4,
      failed: 0,
    });
    expect(s.totals).toMatchObject({ meetings: 2, governments: 2 });
    expect(s.totals.items).toBe(
      lg.items + s.platforms.find((p) => p.platform === "civicclerk")!.items,
    );
    expect(Object.values(s.byType).reduce((a, b) => a + b, 0)).toBe(s.totals.items);
    expect(Object.values(s.byTopic).reduce((a, b) => a + b, 0)).toBe(s.totals.items);
    expect(s.meetingsLoaded).toBe(2);
    expect(s.meetingsOnPlatforms).toBe(7); // AgendaCenter meeting 40 has no agenda file
    expect(s.recentLoads).toEqual([
      expect.objectContaining({ kind: "items", status: "loaded", runs: 2 }),
    ]);
  });
});

describe("agenda status parts (tasks/odw-agenda-status-500)", () => {
  // The one-shot status (10 statements, ~10 s of D1 time on 2026-12-05) 500ed in production; the
  // route now asks for one part a request. Each part must stay one small D1 call, and together
  // they must say exactly what the one-shot status said.
  async function loadedTwo() {
    const { db, sqlite } = await seeded();
    const b = bucket();
    await recordAgendaResponse(db, b.r2, items(10, RR_URL, RR_ITEMS));
    await recordAgendaResponse(
      db,
      b.r2,
      items(20, agendaItemsUrl("civicclerk", "parkerco", "1"), PARKER),
    );
    // A superseded row, a live and a misattributed vote, and a file, so every count is non-zero.
    sqlite.exec(`UPDATE agenda_items SET superseded_at = '2026-12-01T00:00:00Z'
                 WHERE id = (SELECT MAX(id) FROM agenda_items WHERE platform = 'civicclerk')`);
    const [first, second] = sqlite
      .prepare(`SELECT id FROM agenda_items WHERE superseded_at IS NULL ORDER BY id LIMIT 2`)
      .all() as { id: number }[];
    const snap = "(SELECT MAX(id) FROM source_snapshots)";
    const at = "'2026-12-01T00:00:00Z'";
    sqlite.exec(`INSERT INTO agenda_item_votes
                   (agenda_item_id, person_name, vote, attribution, snapshot_id, updated_at)
                 VALUES (${first!.id}, 'A', 'yes', 'direct', ${snap}, ${at}),
                        (${second!.id}, 'B', 'yes', 'misattributed', ${snap}, ${at}),
                        (${second!.id}, 'C', 'no', NULL, ${snap}, ${at})`);
    sqlite.exec(`INSERT INTO agenda_item_attachments
                   (agenda_item_id, vendor_attachment_id, label, url, snapshot_id, updated_at)
                 VALUES (${first!.id}, 'f1', 'Staff report', 'https://example.gov/a.pdf', ${snap}, ${at})`);
    return { db, sqlite };
  }
  /** The one-shot status's SQL as it was before the split, run on the same data. */
  const OLD_PLATFORMS_SQL = `SELECT i.platform, COUNT(*) items, COUNT(DISTINCT i.meeting_id) meetings,
      COUNT(DISTINCT i.government_id) governments,
      SUM(i.matter_id IS NOT NULL OR i.matter_file IS NOT NULL) matter_linked,
      SUM(i.outcome IS NOT NULL) with_outcome, SUM(i.outcome = 'passed') passed,
      SUM(i.outcome = 'failed') failed,
      SUM(EXISTS (SELECT 1 FROM agenda_item_votes v WHERE v.agenda_item_id = i.id
                  AND (v.attribution IS NULL OR v.attribution != 'misattributed'))) with_votes,
      SUM(EXISTS (SELECT 1 FROM agenda_item_attachments a WHERE a.agenda_item_id = i.id)) with_attachments
    FROM agenda_items i WHERE i.superseded_at IS NULL GROUP BY i.platform ORDER BY i.platform`;
  /** Wraps a D1 so each part's statements and D1 round trips can be counted. */
  function counting(db: D1Database) {
    const seen = { sql: [] as string[], binds: [] as unknown[][], calls: 0 };
    let inBatch = false; // the test D1 runs a batch as .all() per statement: one call, not many
    const watch = (st: D1PreparedStatement): D1PreparedStatement =>
      new Proxy(st, {
        get(t, k) {
          if (k === "bind")
            return (...a: unknown[]) => {
              seen.binds.push(a);
              return watch(t.bind(...a));
            };
          const v = Reflect.get(t, k) as unknown;
          if (typeof v !== "function") return v;
          return (...a: unknown[]) => {
            if (!inBatch && (k === "all" || k === "first" || k === "run")) seen.calls++;
            return (v as (...x: unknown[]) => unknown).apply(t, a);
          };
        },
      });
    const wrap = (sql: string) => {
      seen.sql.push(sql);
      return watch(db.prepare(sql));
    };
    const spy = {
      prepare: wrap,
      batch: async (s: D1PreparedStatement[]) => {
        seen.calls++;
        inBatch = true;
        try {
          return await db.batch(s);
        } finally {
          inBatch = false;
        }
      },
    } as unknown as D1Database;
    return { spy, seen };
  }

  it("the platform part says what the old GROUP BY said", async () => {
    const { db, sqlite } = await loadedTwo();
    const old = sqlite.prepare(OLD_PLATFORMS_SQL).all() as Record<string, number | string>[];
    expect(old.length).toBe(2);
    for (const r of old) {
      const p = await agendaPlatformStatus(db, r.platform as "legistar" | "civicclerk");
      expect(p).toEqual({
        platform: r.platform,
        items: r.items,
        meetings: r.meetings,
        governments: r.governments,
        matterLinked: r.matter_linked,
        withOutcome: r.with_outcome,
        passed: r.passed ?? 0,
        failed: r.failed ?? 0,
        withVotes: r.with_votes,
        withAttachments: r.with_attachments,
      });
    }
    const t = await agendaStatusTotals(db);
    const one = (q: string) => Number((sqlite.prepare(q).get() as { n: number }).n);
    const liveVotes = one(`SELECT COUNT(*) n FROM agenda_item_votes v JOIN agenda_items i
        ON i.id = v.agenda_item_id WHERE i.superseded_at IS NULL
        AND (v.attribution IS NULL OR v.attribution != 'misattributed')`);
    const att = sqlite
      .prepare(
        `SELECT COUNT(*) n, SUM(a.url IS NOT NULL) w FROM agenda_item_attachments a
         JOIN agenda_items i ON i.id = a.agenda_item_id WHERE i.superseded_at IS NULL`,
      )
      .get() as { n: number; w: number };
    expect(t.totals).toEqual({
      items: one(`SELECT COUNT(*) n FROM agenda_items WHERE superseded_at IS NULL`),
      superseded: 1,
      meetings: 2,
      governments: 2,
      votes: liveVotes,
      attachments: att.n,
      attachmentsWithUrl: att.w,
    });
    expect(t.votesByAttribution.misattributed).toBe(1);
    expect(t.votesByAttribution.direct).toBeGreaterThanOrEqual(1);
    expect(liveVotes).toBe(Object.values(t.votesByAttribution).reduce((x, y) => x + y, 0) - 1);
  });

  it("the parts add up to the one-shot status", async () => {
    const { db } = await loadedTwo();
    const whole = await agendaItemsStatus(db);
    const lg = await agendaPlatformStatus(db, "legistar");
    const cc = await agendaPlatformStatus(db, "civicclerk");
    expect(whole.platforms).toEqual([cc, lg]);
    const totals = await agendaStatusTotals(db);
    expect(totals.totals).toEqual(whole.totals);
    expect(totals.votesByAttribution).toEqual(whole.votesByAttribution);
    expect(totals.totals.items).toBe(lg.items + cc.items);
    expect(await agendaStatusTags(db)).toEqual({ byType: whole.byType, byTopic: whole.byTopic });
    expect(await agendaStatusLoads(db)).toEqual({
      recentLoads: whole.recentLoads,
      meetingsLoaded: whole.meetingsLoaded,
      meetingsOnPlatforms: whole.meetingsOnPlatforms,
    });
  });

  it("a platform with no items answers zeros, not a missing row", async () => {
    const { db } = await loadedTwo();
    expect(await agendaPlatformStatus(db, "escribe")).toEqual({
      platform: "escribe",
      items: 0,
      meetings: 0,
      governments: 0,
      matterLinked: 0,
      withOutcome: 0,
      passed: 0,
      failed: 0,
      withVotes: 0,
      withAttachments: 0,
    });
  });

  it("each part is one D1 round trip of at most three read-only statements", async () => {
    const { db } = await loadedTwo();
    for (const run of [
      (d: D1Database) => agendaPlatformStatus(d, "legistar"),
      agendaStatusTotals,
      agendaStatusTags,
      (d: D1Database) => agendaStatusLoads(d),
    ]) {
      const { spy, seen } = counting(db);
      await run(spy);
      expect(seen.calls).toBe(1);
      expect(seen.sql.length).toBeLessThanOrEqual(3);
      for (const q of seen.sql) expect(q).toMatch(/^\s*SELECT/);
    }
  });

  it("the platform part reads only that platform's items", async () => {
    const { db } = await loadedTwo();
    const { spy, seen } = counting(db);
    await agendaPlatformStatus(spy, "civicclerk");
    expect(seen.sql[0]).toMatch(/i\.platform = \?1/);
    expect(seen.sql[0]).not.toMatch(/GROUP BY/);
    expect(seen.binds[0]).toEqual(["civicclerk"]);
  });
});

describe("Legistar vote attribution (tasks/odw-legistar-vote-attribution)", () => {
  /** An R2 stand-in that keeps what is put, so stored answers can be read back. */
  function memBucket() {
    const objects = new Map<string, Uint8Array>();
    const hooks: { onGet?: ((key: string) => Promise<void>) | undefined } = {};
    return {
      objects,
      hooks,
      r2: {
        put: (key: string, data: ArrayBuffer | Uint8Array) => {
          objects.set(key, new Uint8Array(data instanceof Uint8Array ? data : data));
          return Promise.resolve(null);
        },
        get: async (key: string) => {
          await hooks.onGet?.(key);
          const d = objects.get(key);
          return Promise.resolve(
            d ? { text: () => Promise.resolve(new TextDecoder().decode(d)) } : null,
          );
        },
      } as unknown as R2Bucket,
    };
  }
  /** A roll call of `n` members taken on item `source`. */
  const rollcall = (source: number | null, n = 3, tag = "") =>
    JSON.stringify(
      Array.from({ length: n }, (_, k) => ({
        VotePersonName: `Member ${k + 1}${tag}`,
        VoteValueName: k === 0 ? "Nay" : "Aye",
        ...(source === null ? {} : { VoteEventItemId: source }),
      })),
    );

  async function loaded() {
    const { db, sqlite } = await seeded();
    const b = memBucket();
    await recordAgendaResponse(db, b.r2, items(10, RR_URL, RR_ITEMS));
    const live = (
      sqlite
        .prepare(
          `SELECT vendor_item_id v FROM agenda_items
           WHERE meeting_id = 10 AND superseded_at IS NULL ORDER BY id`,
        )
        .all() as { v: string }[]
    ).map((r) => r.v);
    const post = (item: string, body: string) =>
      recordAgendaResponse(db, b.r2, {
        meetingId: 10,
        kind: "votes",
        url: legistarVotesUrl("roundrock", item),
        contentType: "application/json",
        body,
        vendorItemId: item,
      });
    const votesOf = (item: string) =>
      sqlite
        .prepare(
          `SELECT v.person_name, v.source_vendor_item_id src, v.attribution
           FROM agenda_item_votes v JOIN agenda_items i ON i.id = v.agenda_item_id
           WHERE i.vendor_item_id = ? ORDER BY v.person_name`,
        )
        .all(item) as { person_name: string; src: string | null; attribution: string | null }[];
    const count = () => Number(sqlite.prepare(`SELECT COUNT(*) n FROM agenda_item_votes`).get()!.n);
    return { db, sqlite, b, live, post, votesOf, count };
  }

  it("classes each posted vote: own item direct, same meeting inherited, elsewhere misattributed", async () => {
    const { db, sqlite, live, post, votesOf } = await loaded();
    expect(live.length).toBeGreaterThanOrEqual(3);
    const [a, b, c] = live as [string, string, string];
    await post(a, rollcall(Number(a)));
    await post(b, rollcall(Number(a), 3, "b")); // a shared (consent) vote taken on item a
    const out = await post(c, rollcall(999999, 4, "c")); // an item this meeting does not hold
    expect(votesOf(a).map((v) => [v.src, v.attribution])).toEqual(Array(3).fill([a, "direct"]));
    expect(votesOf(b).map((v) => [v.src, v.attribution])).toEqual(Array(3).fill([a, "inherited"]));
    // Kept as evidence, never dropped.
    expect(votesOf(c).map((v) => [v.src, v.attribution])).toEqual(
      Array(4).fill(["999999", "misattributed"]),
    );
    expect(out.votes).toBe(4);
    const detail = sqlite
      .prepare(
        `SELECT detail FROM flow_runs WHERE method = 'votes' AND json_extract(detail, '$.item') = ?`,
      )
      .get(c) as { detail: string };
    expect(JSON.parse(detail.detail)).toMatchObject({ votes: 4, misattributed: 4 });

    // Readers skip misattributed votes: c counts as having no roll call.
    const s = await agendaItemsStatus(db);
    expect(s.totals.votes).toBe(6);
    expect(s.platforms.find((p) => p.platform === "legistar")!.withVotes).toBe(2);
    expect(s.votesByAttribution).toEqual({ direct: 3, inherited: 3, misattributed: 4 });
  });

  it("a later read that names the item itself turns a misattributed vote direct", async () => {
    const { live, post, votesOf } = await loaded();
    const a = live[0]!;
    await post(a, rollcall(999999));
    expect(votesOf(a)[0]!.attribution).toBe("misattributed");
    await post(a, rollcall(Number(a)));
    expect(votesOf(a).map((v) => v.attribution)).toEqual(["direct", "direct", "direct"]);
  });

  it("another item's roll call never overwrites one recorded as the item's own", async () => {
    const { sqlite, live, post, votesOf } = await loaded();
    const [a, b] = live as [string, string];
    await post(a, rollcall(Number(a), 4));
    await post(a, rollcall(Number(b), 2)); // same names, another item's votes
    await post(a, rollcall(999999, 2));
    expect(votesOf(a).map((v) => [v.src, v.attribution])).toEqual(Array(4).fill([a, "direct"]));
    const kept = sqlite
      .prepare(
        `SELECT COUNT(*) n FROM flow_runs WHERE method = 'votes'
         AND json_extract(detail, '$.kept') = 'stored'`,
      )
      .get();
    expect(kept).toEqual({ n: 2 });
    // The item's own roll call, re-read, still replaces it.
    await post(a, rollcall(Number(a), 3));
    expect(votesOf(a)).toHaveLength(3);
  });

  it("another item's roll call never replaces or prunes inherited or unclassified votes", async () => {
    const { sqlite, live, post, votesOf, count } = await loaded();
    const [a, b, c] = live as [string, string, string];
    await post(b, rollcall(Number(a), 4)); // inherited
    await post(b, rollcall(999999, 2));
    expect(votesOf(b).map((v) => [v.src, v.attribution])).toEqual(Array(4).fill([a, "inherited"]));
    // Votes stored before migration 0026's columns were filled.
    await post(c, rollcall(Number(c), 4));
    sqlite
      .prepare(`UPDATE agenda_item_votes SET source_vendor_item_id = NULL, attribution = NULL`)
      .all();
    const before = count();
    await post(c, rollcall(999999, 2));
    expect(votesOf(c).map((v) => v.attribution)).toEqual([null, null, null, null]);
    expect(count()).toBe(before);
  });

  it("a corrected consent roll call refreshes votes inherited from it; misattributed ones give way", async () => {
    const { live, post, votesOf } = await loaded();
    const [a, b, c] = live as [string, string, string];
    await post(b, rollcall(Number(a), 4)); // inherited from a
    // Upstream corrects a's roll call: a member dropped, another's vote changed.
    const fixed = JSON.stringify(
      (JSON.parse(rollcall(Number(a), 3)) as Record<string, unknown>[]).map((v, k) =>
        k === 1 ? { ...v, VoteValueName: "Nay" } : v,
      ),
    );
    await post(b, fixed);
    expect(votesOf(b).map((v) => v.attribution)).toEqual(["inherited", "inherited", "inherited"]);
    expect(votesOf(b).map((v) => v.person_name)).toEqual(["Member 1", "Member 2", "Member 3"]);
    // An item holding only misattributed votes takes a same-meeting roll call.
    await post(c, rollcall(999999, 2));
    await post(c, rollcall(Number(a), 3, "c"));
    expect(votesOf(c).map((v) => [v.src, v.attribution])).toEqual(Array(3).fill([a, "inherited"]));
  });

  it("a roll call taken on a meeting row the parser does not store (a consent block) is inherited", async () => {
    const { db, sqlite } = await seeded();
    const b = memBucket();
    // An unnumbered, matter-less row that records the consent motion: decided, but not an item.
    const rows = JSON.parse(RR_ITEMS) as Record<string, unknown>[];
    rows.push({
      EventItemId: 57999,
      EventItemTitle: "Consent Agenda",
      EventItemPassedFlag: 1,
      EventItemPassedFlagName: "Pass",
      EventItemActionName: "approved",
    });
    await recordAgendaResponse(db, b.r2, items(10, RR_URL, JSON.stringify(rows)));
    expect(
      sqlite.prepare(`SELECT COUNT(*) n FROM agenda_items WHERE vendor_item_id = '57999'`).get(),
    ).toEqual({ n: 0 });
    const out = await recordAgendaResponse(db, b.r2, {
      meetingId: 10,
      kind: "votes",
      url: legistarVotesUrl("roundrock", "57091"),
      contentType: "application/json",
      body: rollcall(57999),
      vendorItemId: "57091",
    });
    expect(out.votes).toBe(3);
    const got = sqlite
      .prepare(`SELECT DISTINCT source_vendor_item_id s, attribution a FROM agenda_item_votes`)
      .all();
    expect(got).toEqual([{ s: "57999", a: "inherited" }]);
    // The re-shape reads the meeting's raw answer the same way.
    sqlite.prepare(`UPDATE agenda_item_votes SET attribution = NULL`).all();
    const r = await reattributeLegistarVotes(db, b.r2, { afterId: 0, limit: 50, dryRun: false });
    expect(r.byClass).toEqual({ direct: 0, inherited: 3, misattributed: 0 });
  });

  it("a read that gave only misattributed votes counts as an empty one (asked again once settled)", async () => {
    const { db, sqlite, post } = await loaded();
    const all = { state: null, since: null, until: null, afterId: 0, limit: 100 };
    // recordFlowRun stamps the real clock: date the reads by hand.
    const readOn = async (item: string, body: string, at: string) => {
      await post(item, body);
      sqlite
        .prepare(
          `UPDATE flow_runs SET ran_at = ? WHERE id = (SELECT MAX(id) FROM flow_runs WHERE method = 'votes')`,
        )
        .all(at);
    };
    const pending = async (at: string) =>
      (await listPendingRollcalls(db, all, new Date(at))).map((p) => p.vendorItemId);
    expect(await pending("2026-11-25T12:00:00Z")).toContain("57091");
    await readOn("57091", rollcall(999999), "2026-11-24T12:00:00Z");
    // As runs before migration 0026 logged it: the vote count with no misattributed key.
    sqlite.prepare(`UPDATE flow_runs SET detail = json_remove(detail, '$.misattributed')`).all();
    // Like an empty read: it holds until the meeting's settle date, then the item is asked again.
    expect(await pending("2026-11-25T12:00:00Z")).not.toContain("57091");
    expect(await pending("2026-12-10T12:00:00Z")).toContain("57091");
    // Once read after the settle date, it is done (Legistar's answer is what it is).
    await readOn("57091", rollcall(999999), "2026-12-05T12:00:00Z");
    expect(await pending("2026-12-10T12:00:00Z")).not.toContain("57091");
    // An item's own roll call is a read like before.
    await readOn("57094", rollcall(57094), "2026-11-24T12:00:00Z");
    expect(await pending("2026-11-25T12:00:00Z")).not.toContain("57094");
  });

  it("the re-shape never stamps a class on a vote re-posted while it read the answers", async () => {
    const { db, sqlite, b, live, post, votesOf } = await loaded();
    const a = live[0]!;
    await post(a, rollcall(999999)); // misattributed, then un-classed as before 0026
    sqlite
      .prepare(`UPDATE agenda_item_votes SET source_vendor_item_id = NULL, attribution = NULL`)
      .all();
    // While the page waits on R2, the item's own roll call arrives (same members, same row ids).
    let reposted = false;
    b.hooks.onGet = async () => {
      if (reposted) return;
      reposted = true;
      b.hooks.onGet = undefined;
      await post(a, rollcall(Number(a)));
    };
    const r = await reattributeLegistarVotes(db, b.r2, { afterId: 0, limit: 50, dryRun: false });
    expect(reposted).toBe(true);
    expect(r.byClass.misattributed).toBe(3);
    expect(votesOf(a).map((v) => [v.src, v.attribution])).toEqual(Array(3).fill([a, "direct"]));
  });

  it("an answer that names no item is the requested item's own", async () => {
    const { live, post, votesOf } = await loaded();
    await post(live[0]!, rollcall(null));
    expect(votesOf(live[0]!).map((v) => [v.src, v.attribution])).toEqual(
      Array(3).fill([null, "direct"]),
    );
  });

  it("re-shapes stored votes from their raw answers: dry run, apply, idempotent, no deletion", async () => {
    const { db, sqlite, b, live, post, votesOf, count } = await loaded();
    const [a, bb, c, d] = live as [string, string, string, string];
    await post(a, rollcall(Number(a)));
    // One identical answer posted for two items is one shared snapshot (sha256 dedupe): the
    // requested item comes from the vote row's own item, never from the snapshot's URL.
    await post(bb, rollcall(Number(a)));
    await post(c, rollcall(424242, 2, "c"));
    await post(d, rollcall(Number(d), 2, "d"));
    // As the votes stood before migration 0026's columns were filled.
    sqlite
      .prepare(`UPDATE agenda_item_votes SET source_vendor_item_id = NULL, attribution = NULL`)
      .all();
    // d's answer is gone from R2: its votes are reported and left alone.
    const dKey = (
      sqlite
        .prepare(
          `SELECT s.r2_key k FROM agenda_item_votes v JOIN agenda_items i ON i.id = v.agenda_item_id
           JOIN source_snapshots s ON s.id = v.snapshot_id WHERE i.vendor_item_id = ? LIMIT 1`,
        )
        .get(d) as { k: string }
    ).k;
    b.objects.delete(dKey);
    const before = count();

    const dry = await reattributeLegistarVotes(db, b.r2, { afterId: 0, limit: 100, dryRun: true });
    expect(dry).toMatchObject({
      scanned: 4,
      votes: 10,
      byClass: { direct: 3, inherited: 3, misattributed: 2 },
      changed: 8,
      unreadable: 2,
      nextAfterId: null,
    });
    expect(dry.unreadableExamples[0]).toMatchObject({ reason: "answer missing in R2" });
    expect(dry.examples.map((e) => [e.requested, e.source, e.attribution, e.votes])).toEqual([
      [bb, a, "inherited", 3],
      [c, "424242", "misattributed", 2],
    ]);
    expect(dry.examples[0]).toMatchObject({ tenant: "roundrock", meetingId: 10 });
    expect(votesOf(bb).every((v) => v.attribution === null)).toBe(true);

    const applied = await reattributeLegistarVotes(db, b.r2, {
      afterId: 0,
      limit: 100,
      dryRun: false,
    });
    expect(applied.changed).toBe(8);
    expect(votesOf(a).map((v) => v.attribution)).toEqual(["direct", "direct", "direct"]);
    expect(votesOf(bb).map((v) => [v.src, v.attribution])).toEqual(Array(3).fill([a, "inherited"]));
    expect(votesOf(c).map((v) => [v.src, v.attribution])).toEqual(
      Array(2).fill(["424242", "misattributed"]),
    );
    expect(votesOf(d).map((v) => v.attribution)).toEqual([null, null]);
    expect(count()).toBe(before);

    const again = await reattributeLegistarVotes(db, b.r2, {
      afterId: 0,
      limit: 100,
      dryRun: false,
    });
    expect(again.changed).toBe(0);

    // Pages by item id.
    const p1 = await reattributeLegistarVotes(db, b.r2, { afterId: 0, limit: 2, dryRun: true });
    expect(p1.scanned).toBe(2);
    expect(p1.nextAfterId).not.toBeNull();
    const p2 = await reattributeLegistarVotes(db, b.r2, {
      afterId: p1.nextAfterId!,
      limit: 2,
      dryRun: true,
    });
    expect(p2.scanned).toBe(2);
    const p3 = await reattributeLegistarVotes(db, b.r2, {
      afterId: p2.nextAfterId!,
      limit: 2,
      dryRun: true,
    });
    expect(p3).toMatchObject({ scanned: 0, nextAfterId: null });
  });

  it("leaves CivicClerk votes alone", async () => {
    const { db, sqlite, b } = await loaded();
    await recordAgendaResponse(
      db,
      b.r2,
      items(20, agendaItemsUrl("civicclerk", "parkerco", "2227"), PARKER),
    );
    const out = await reattributeLegistarVotes(db, b.r2, { afterId: 0, limit: 100, dryRun: false });
    expect(out.scanned).toBe(0);
    expect(
      sqlite
        .prepare(`SELECT COUNT(*) n FROM agenda_item_votes WHERE attribution IS NOT NULL`)
        .get(),
    ).toEqual({ n: 0 });
  });
});

/** An apply with the gate its own dry run gives, every sampled row judged right. */
async function applyReshape(
  db: D1Database,
  bucket: R2Bucket,
  opts: Omit<Parameters<typeof reshapeAgendaItems>[2], "dryRun" | "gate">,
) {
  const run = {
    platform: opts.platform ?? "legistar",
    keepDropped: opts.keepDropped === true,
    meetingIds: opts.meetingIds ?? null,
  };
  const dry = await reshapeAgendaItems(db, bucket, {
    ...opts,
    afterId: 0,
    limit: 25,
    dryRun: true,
  });
  const g = reshapeGateOf({ ...run, complete: true, seed: 1, rows: dry.sectionChanges });
  const gate = passGate(
    "test-gate",
    { ...g, sample: g.sample.map((x) => ({ ...x, verdict: "right" })) },
    run,
  );
  if ("problem" in gate) throw new Error(gate.problem);
  return reshapeAgendaItems(db, bucket, { ...opts, dryRun: false, gate });
}

describe("reshapeAgendaItems on CivicClerk (vendor audit fixes)", () => {
  function store() {
    const objects = new Map<string, string>();
    return {
      objects,
      r2: {
        put: (key: string, data: ArrayBuffer) => {
          objects.set(key, new TextDecoder().decode(data));
          return Promise.resolve(null);
        },
        get: (key: string) => {
          const d = objects.get(key);
          return Promise.resolve(d === undefined ? null : { text: () => Promise.resolve(d) });
        },
      } as unknown as R2Bucket,
    };
  }
  // Meeting 20 (2026-11-02) read from a stored answer; the older parser's rows put back.
  async function spoiled(body: string, oldRows: [string, string, string | null][]) {
    const { db, sqlite } = await seeded();
    const b = store();
    const url = agendaItemsUrl("civicclerk", "parkerco", "2227");
    const read = await recordAgendaResponse(db, b.r2, items(20, url, body));
    const run = (sql: string, ...p: unknown[]) => sqlite.prepare(sql).all(...p);
    run(`UPDATE flow_runs SET ran_at = '2026-12-03T00:00:00Z' WHERE method = 'items'`);
    for (const [v, title, section] of oldRows)
      run(
        `INSERT INTO agenda_items (meeting_id, government_id, platform, vendor_item_id, title,
                                   section, snapshot_id, first_seen_at, updated_at)
         VALUES (20, '2', 'civicclerk', ?, ?, ?, ?, '2026-12-01', '2026-12-01')`,
        v,
        title,
        section,
        read.snapshotId,
      );
    const live = () =>
      run(
        `SELECT vendor_item_id v FROM agenda_items WHERE meeting_id = 20 AND superseded_at IS NULL
         ORDER BY vendor_item_id`,
      ).map((r) => (r as { v: string }).v);
    return { db, b, live, run };
  }

  it("drops Clifton NJ's template headings from the stored answer, then has nothing to do", async () => {
    const t = await spoiled(CLIFTON, [
      ["9026", "Legal", "Action Items"],
      ["9046", "Miscellaneous", "Resolutions"],
    ]);
    const opts = { afterId: 0, limit: 25, platform: "civicclerk" as const };
    const dry = await reshapeAgendaItems(t.db, t.b.r2, { ...opts, dryRun: true });
    expect(dry).toMatchObject({
      meetingsChanged: 1,
      rowsDropped: 2,
      rowsChanged: 0,
      rowsListed: 0,
    });
    expect(t.live()).toContain("9026");
    const done = await applyReshape(t.db, t.b.r2, { ...opts });
    expect(done.rowsDropped).toBe(2);
    expect(t.live()).toEqual(["9032", "9033", "9034", "9035", "9036"]);
    const again = await reshapeAgendaItems(t.db, t.b.r2, { ...opts, dryRun: true });
    expect(again.meetingsChanged).toBe(0);
  });

  it("keepDropped: rows the answer no longer lists stay items, counted and named, never written", async () => {
    const t = await spoiled(CLIFTON, [
      ["9026", "Legal", "Action Items"],
      ["9046", "Miscellaneous", "Resolutions"],
    ]);
    const opts = { afterId: 0, limit: 25, platform: "civicclerk" as const, keepDropped: true };
    const dry = await reshapeAgendaItems(t.db, t.b.r2, { ...opts, dryRun: true });
    expect(dry).toMatchObject({ rowsDropped: 0, rowsKept: 2 });
    expect(dry.keptIds.map((k) => k.vendorItemId).sort()).toEqual(["9026", "9046"]);
    expect(dry.samples.some((s) => s.kind === "dropped")).toBe(false);
    const done = await applyReshape(t.db, t.b.r2, { ...opts });
    expect(done.rowsDropped).toBe(0);
    // The two stay live; the listed items are written as before.
    expect(t.live()).toEqual(expect.arrayContaining(["9026", "9046", "9032", "9036"]));
    // Without the flag the same answer still drops them.
    const plain = await reshapeAgendaItems(t.db, t.b.r2, {
      afterId: 0,
      limit: 25,
      platform: "civicclerk",
      dryRun: true,
    });
    expect(plain).toMatchObject({ rowsDropped: 2, rowsKept: 0, keptIds: [] });
  });

  it("keepDropped: a meeting with a changed row and a kept row writes the one and leaves the other live", async () => {
    const t = await spoiled(CLIFTON, [["9026", "Legal", "Action Items"]]);
    t.run(`UPDATE agenda_items SET title = 'Old title' WHERE vendor_item_id = '9032'`);
    const opts = { afterId: 0, limit: 25, platform: "civicclerk" as const, keepDropped: true };
    const done = await applyReshape(t.db, t.b.r2, { ...opts });
    expect(done).toMatchObject({ rowsDropped: 0, rowsKept: 1, meetingsChanged: 1 });
    expect(done.keptIds).toEqual([{ meetingId: 20, vendorItemId: "9026" }]);
    expect(t.live()).toContain("9026");
    const kept = t.run(`SELECT section FROM agenda_items WHERE vendor_item_id = '9026'`) as {
      section: string;
    }[];
    expect(kept[0]!.section).toBe("Action Items");
    const written = t.run(`SELECT title FROM agenda_items WHERE vendor_item_id = '9032'`) as {
      title: string;
    }[];
    expect(written[0]!.title).not.toBe("Old title");
    const runs = t.run(
      `SELECT detail FROM flow_runs WHERE method = 'reshape' ORDER BY id DESC LIMIT 1`,
    ) as { detail: string }[];
    expect(JSON.parse(runs[0]!.detail)).toMatchObject({
      keepDropped: true,
      kept: 1,
      superseded: 0,
    });
  });

  it("keepDropped: a meeting with only kept rows is not written and logs no run", async () => {
    const t = await spoiled(CLIFTON, [["9026", "Legal", "Action Items"]]);
    const r = await applyReshape(t.db, t.b.r2, {
      afterId: 0,
      limit: 25,
      platform: "civicclerk",
      keepDropped: true,
    });
    expect(r).toMatchObject({ meetingsChanged: 0, rowsKept: 1, rowsDropped: 0 });
    expect(t.run(`SELECT id FROM flow_runs WHERE method = 'reshape'`)).toEqual([]);
  });

  it("keepDropped: an answer that lists no item but names a row as no item keeps that row", async () => {
    const t = await spoiled(CHAFFEE_PLACEHOLDER, [["18054", "See Uploaded Agenda", null]]);
    const r = await applyReshape(t.db, t.b.r2, {
      afterId: 0,
      limit: 25,
      platform: "civicclerk",
      keepDropped: true,
    });
    expect(r).toMatchObject({ rowsDropped: 0, rowsKept: 1 });
    expect(t.live()).toEqual(["18054"]);
  });

  it("drops a lone placeholder row though the answer lists no item", async () => {
    const t = await spoiled(CHAFFEE_PLACEHOLDER, [["18054", "See Uploaded Agenda", null]]);
    const opts = { afterId: 0, limit: 25, platform: "civicclerk" as const };
    const r = await applyReshape(t.db, t.b.r2, { ...opts });
    expect(r).toMatchObject({ meetingsChanged: 1, rowsDropped: 1 });
    expect(t.live()).toEqual([]);
    // Legistar's pass never looks at CivicClerk meetings.
    const legistar = await reshapeAgendaItems(t.db, t.b.r2, {
      ...opts,
      platform: "legistar",
      dryRun: true,
    });
    expect(legistar.meetingsChanged).toBe(0);
  });
});

describe("reshapeAgendaItems (stored answers, no new read)", () => {
  function store() {
    const objects = new Map<string, string>();
    return {
      objects,
      r2: {
        put: (key: string, data: ArrayBuffer) => {
          objects.set(key, new TextDecoder().decode(data));
          return Promise.resolve(null);
        },
        get: (key: string) => {
          const d = objects.get(key);
          return Promise.resolve(d === undefined ? null : { text: () => Promise.resolve(d) });
        },
      } as unknown as R2Bucket,
    };
  }
  // Meeting 10 (2026-11-19) read once; its answer fetched 2026-12-03 (final: 14 days on), and its
  // rows then spoiled as an older parser would have left them.
  async function spoiled(readAt = "2026-12-03T00:00:00Z") {
    const { db, sqlite } = await seeded();
    const b = store();
    const read = await recordAgendaResponse(db, b.r2, items(10, RR_URL, RR_ITEMS));
    const run = (sql: string, ...p: unknown[]) => sqlite.prepare(sql).all(...p);
    // When the read ran decides finality (as the loader's --pending), not the snapshot's date: a
    // re-read with a byte-identical answer re-uses the first snapshot.
    run(`UPDATE flow_runs SET ran_at = ? WHERE method = 'items'`, readAt);
    run(
      `UPDATE source_snapshots SET fetched_at = '2026-11-10T00:00:00Z' WHERE id = ?`,
      read.snapshotId,
    );
    const rows = () =>
      run(
        `SELECT vendor_item_id v, item_number n, section, superseded_at s FROM agenda_items
         WHERE meeting_id = 10 ORDER BY id`,
      ) as { v: string; n: string | null; section: string | null; s: string | null }[];
    const good = rows();
    const [first, second] = good as [(typeof good)[0], (typeof good)[0]];
    run(
      `UPDATE agenda_items SET section = 'PLEDGE OF ALLEGIANCE' WHERE vendor_item_id = ?`,
      first.v,
    );
    run(`UPDATE agenda_items SET superseded_at = '2026-12-01' WHERE vendor_item_id = ?`, second.v);
    // A row the answer does not list (an older parser kept a heading as an item).
    run(
      `INSERT INTO agenda_items (meeting_id, government_id, platform, vendor_item_id, title,
                                 snapshot_id, first_seen_at, updated_at)
       VALUES (10, '1', 'legistar', '999', 'CONSENT AGENDA', ?, '2026-12-01', '2026-12-01')`,
      read.snapshotId,
    );
    // A roll call on the first item: a reshape never touches votes.
    const itemId = (
      run(`SELECT id FROM agenda_items WHERE vendor_item_id = ?`, first.v)[0] as {
        id: number;
      }
    ).id;
    run(
      `INSERT INTO agenda_item_votes (agenda_item_id, motion_seq, person_name, vote, vote_raw,
                                      snapshot_id, updated_at)
       VALUES (?, 0, 'Member 1', 'yes', 'Aye', ?, '2026-12-01')`,
      itemId,
      read.snapshotId,
    );
    const count = (sql: string) => Number((run(sql)[0] as { n: number }).n);
    return { db, sqlite, b, read, rows, good, first, second, count };
  }

  it("lists every row that loses its section, with the answer to read it in", async () => {
    const { db, sqlite } = await seeded();
    const b = store();
    const row = (id: number, number: string, title: string) => ({
      EventItemId: id,
      EventItemAgendaSequence: id,
      EventItemAgendaNumber: number,
      EventItemTitle: title,
      EventItemMatterId: 10 + id,
    });
    const body = JSON.stringify([row(1, "A.", "Contract"), row(2, "B.", "Lease")]);
    const read = await recordAgendaResponse(db, b.r2, items(10, RR_URL, body));
    sqlite.exec(`UPDATE flow_runs SET ran_at = '2026-12-03T00:00:00Z' WHERE method = 'items'`);
    sqlite.exec(`UPDATE agenda_items SET section = 'OLD HEADING' WHERE vendor_item_id = '2'`);
    const r = await reshapeAgendaItems(db, b.r2, { afterId: 0, limit: 25, dryRun: true });
    expect(r.sectionChanges).toEqual([
      {
        kind: "lost",
        meetingId: 10,
        vendorItemId: "2",
        snapshotId: read.snapshotId,
        tenant: "roundrock",
        before: "OLD HEADING",
        after: null,
      },
    ]);
  });

  it("returns every gained row, past the sample's cap", async () => {
    const { db, sqlite } = await seeded();
    const b = store();
    const row = (id: number, number: string | null, title: string, matter?: number) => ({
      EventItemId: id,
      EventItemAgendaSequence: id,
      EventItemAgendaNumber: number,
      EventItemTitle: title,
      EventItemMatterId: matter ?? null,
    });
    const matters = Array.from({ length: 90 }, (_, i) => row(i + 2, null, `Lease ${i}`, i + 1));
    const body = JSON.stringify([row(1, null, "CONSENT AGENDA"), ...matters]);
    await recordAgendaResponse(db, b.r2, items(10, RR_URL, body));
    sqlite.exec(`UPDATE flow_runs SET ran_at = '2026-12-03T00:00:00Z' WHERE method = 'items'`);
    sqlite.exec(`UPDATE agenda_items SET section = NULL`);
    const r = await reshapeAgendaItems(db, b.r2, { afterId: 0, limit: 25, dryRun: true });
    expect(r.samples.length).toBeLessThan(90);
    expect(r.sectionChanges).toHaveLength(90);
    expect(new Set(r.sectionChanges.map((c) => `${c.kind}:${c.after}`))).toEqual(
      new Set(["gained:CONSENT AGENDA"]),
    );
  });

  it("writes no meeting whose changes are not the gate's, and says where it stopped", async () => {
    const t = await spoiled();
    const run = { platform: "legistar", keepDropped: false } as const;
    const dry = await reshapeAgendaItems(t.db, t.b.r2, { afterId: 0, limit: 25, dryRun: true });
    const g = reshapeGateOf({ ...run, complete: true, seed: 1, rows: dry.sectionChanges });
    const gate = passGate(
      "gate-1",
      { ...g, sample: g.sample.map((x) => ({ ...x, verdict: "right" })) },
      run,
    );
    if ("problem" in gate) throw new Error(gate.problem);
    const apply = { afterId: 0, limit: 25, dryRun: false, gate } as const;
    // The stored row is not the one that was judged any more.
    t.sqlite
      .prepare(`UPDATE agenda_items SET section = 'ANOTHER' WHERE vendor_item_id = ?`)
      .all(t.first.v);
    const before = t.rows();
    const r = await reshapeAgendaItems(t.db, t.b.r2, apply);
    expect(r).toMatchObject({ meetingsChanged: 0, scanned: 0, nextAfterId: 0 });
    expect(r.refused!.meetingId).toBe(10);
    expect(r.refused!.rows.map((x) => [x.vendorItemId, x.before])).toEqual([
      [t.first.v, "ANOTHER"],
    ]);
    expect(t.rows()).toEqual(before);
    expect(t.count(`SELECT COUNT(*) n FROM flow_runs WHERE method = 'reshape'`)).toBe(0);
    // Another mode than the one judged.
    await expect(reshapeAgendaItems(t.db, t.b.r2, { ...apply, keepDropped: true })).rejects.toThrow(
      /another platform or mode/,
    );
    // As judged, it is written, and the run names the gate.
    t.sqlite
      .prepare(`UPDATE agenda_items SET section = 'PLEDGE OF ALLEGIANCE' WHERE vendor_item_id = ?`)
      .all(t.first.v);
    expect(await reshapeAgendaItems(t.db, t.b.r2, apply)).toMatchObject({
      meetingsChanged: 1,
      refused: null,
    });
    expect(
      t.count(
        `SELECT COUNT(*) n FROM flow_runs
         WHERE method = 'reshape' AND json_extract(detail, '$.gate') = 'gate-1'`,
      ),
    ).toBe(1);
  });

  it("limited to a list of meetings, reads and writes no other", async () => {
    const t = await spoiled();
    // Two more meetings that would change in the same way.
    const copy = (table: string, set: Record<string, string>, where: string) => {
      const cols = (t.sqlite.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[])
        .map((c) => c.name)
        .filter((c) => c !== "id" || table === "meetings");
      t.sqlite.exec(
        `INSERT INTO ${table} (${cols.join(", ")})
         SELECT ${cols.map((c) => set[c] ?? c).join(", ")} FROM ${table} WHERE ${where}`,
      );
    };
    for (const id of [101, 102]) {
      copy("meetings", { id: String(id), vendor_event_id: `'copy-${id}'` }, "id = 10");
      copy("agenda_items", { meeting_id: String(id) }, "meeting_id = 10");
      copy(
        "flow_runs",
        { subject_id: `'meeting:${id}'` },
        "subject_id = 'meeting:10' AND method = 'items'",
      );
    }
    const all = (meeting: number) =>
      t.sqlite.prepare(`SELECT * FROM agenda_items WHERE meeting_id = ? ORDER BY id`).all(meeting);
    const page = { afterId: 0, limit: 25, platform: "legistar" } as const;
    const whole = await reshapeAgendaItems(t.db, t.b.r2, { ...page, dryRun: true });
    expect(whole).toMatchObject({ limitedTo: null, meetingsChanged: 3 });
    const before = { 10: all(10), 101: all(101), 102: all(102) };

    const meetingIds = [101];
    const dry = await reshapeAgendaItems(t.db, t.b.r2, { ...page, meetingIds, dryRun: true });
    expect(dry).toMatchObject({ limitedTo: 1, scanned: 1, meetingsChanged: 1, nextAfterId: null });
    expect(new Set(dry.sectionChanges.map((c) => c.meetingId))).toEqual(new Set([101]));
    // Page by page, past the unlisted meeting between them.
    const seen = [];
    for (let afterId: number | null = 0; afterId !== null; ) {
      const r = await reshapeAgendaItems(t.db, t.b.r2, {
        ...page,
        afterId,
        limit: 1,
        meetingIds: [10, 102],
        dryRun: true,
      });
      seen.push(...new Set(r.sectionChanges.map((c) => c.meetingId)));
      afterId = r.nextAfterId;
    }
    expect(seen).toEqual([10, 102]);
    const run = { platform: "legistar", keepDropped: false, meetingIds };
    const g = reshapeGateOf({ ...run, complete: true, seed: 1, rows: dry.sectionChanges });
    const gate = passGate(
      "gate-ids",
      { ...g, sample: g.sample.map((x) => ({ ...x, verdict: "right" })) },
      run,
    );
    if ("problem" in gate) throw new Error(gate.problem);
    // Its gate opens no other meeting, whether the list is left out or another.
    for (const other of [undefined, null, [102], [101, 102]])
      await expect(
        reshapeAgendaItems(t.db, t.b.r2, { ...page, meetingIds: other, dryRun: false, gate }),
      ).rejects.toThrow(/limited to other meetings/);
    expect({ 10: all(10), 101: all(101), 102: all(102) }).toEqual(before);

    const done = await reshapeAgendaItems(t.db, t.b.r2, {
      ...page,
      meetingIds,
      dryRun: false,
      gate,
    });
    expect(done).toMatchObject({ meetingsChanged: 1, refused: null });
    expect(all(101)).not.toEqual(before[101]);
    expect({ 10: all(10), 102: all(102) }).toEqual({ 10: before[10], 102: before[102] });
    expect(
      t.sqlite.prepare(`SELECT subject_id FROM flow_runs WHERE method = 'reshape'`).all(),
    ).toEqual([{ subject_id: "meeting:101" }]);
  });

  it("dry run: reports what today's parse changes and writes nothing", async () => {
    const t = await spoiled();
    const before = t.rows();
    const r = await reshapeAgendaItems(t.db, t.b.r2, { afterId: 0, limit: 25, dryRun: true });
    expect(r).toMatchObject({
      dryRun: true,
      meetingsChanged: 1,
      rowsChanged: 1,
      rowsListed: 1,
      rowsDropped: 1,
      notFinal: 0,
    });
    expect(r.samples.map((c) => [c.vendorItemId, c.kind])).toEqual(
      expect.arrayContaining([
        [t.first.v, "changed"],
        [t.second.v, "listed"],
        ["999", "dropped"],
      ]),
    );
    expect(r.samples.find((c) => c.kind === "changed")!.before!.section).toBe(
      "PLEDGE OF ALLEGIANCE",
    );
    expect(r.sectionChanges.map((c) => [c.vendorItemId, c.kind]).sort()).toEqual(
      [
        [t.first.v, "moved"],
        [t.second.v, "listed"],
        ["999", "dropped"],
      ].sort(),
    );
    expect(t.rows()).toEqual(before);
    expect(t.count(`SELECT COUNT(*) n FROM flow_runs WHERE method = 'reshape'`)).toBe(0);
  });

  it("applies today's parse from the same snapshot, logged apart from the loader's reads", async () => {
    const t = await spoiled();
    const reads = t.count(`SELECT COUNT(*) n FROM flow_runs WHERE method = 'items'`);
    const snapshots = t.count(`SELECT COUNT(*) n FROM source_snapshots`);
    const r = await applyReshape(t.db, t.b.r2, { afterId: 0, limit: 25 });
    expect(r.meetingsChanged).toBe(1);
    const after = t.rows().filter((x) => x.v !== "999");
    expect(after).toEqual(t.good);
    expect(t.rows().find((x) => x.v === "999")!.s).not.toBeNull();
    // Same snapshot, no new one; the loader's 'items' runs are untouched.
    expect(t.count(`SELECT COUNT(*) n FROM source_snapshots`)).toBe(snapshots);
    expect(
      t.count(`SELECT COUNT(DISTINCT snapshot_id) n FROM agenda_items WHERE meeting_id = 10`),
    ).toBe(1);
    expect(t.count(`SELECT COUNT(*) n FROM flow_runs WHERE method = 'items'`)).toBe(reads);
    expect(t.count(`SELECT COUNT(*) n FROM flow_runs WHERE method = 'reshape'`)).toBe(1);
    expect(t.count(`SELECT COUNT(*) n FROM agenda_item_votes`)).toBe(1);
    // A second pass finds nothing to do.
    const again = await applyReshape(t.db, t.b.r2, {
      afterId: 0,
      limit: 25,
    });
    expect(again.meetingsChanged).toBe(0);
    expect(t.count(`SELECT COUNT(*) n FROM flow_runs WHERE method = 'reshape'`)).toBe(1);
  });

  it("leaves a meeting whose answer is not final to the loader, and counts a missing answer", async () => {
    const early = await spoiled("2026-11-25T00:00:00Z");
    const r = await applyReshape(early.db, early.b.r2, {
      afterId: 0,
      limit: 25,
    });
    expect(r).toMatchObject({ notFinal: 1, meetingsChanged: 0 });
    expect(early.rows()[0]!.section).toBe("PLEDGE OF ALLEGIANCE");
    const gone = await spoiled();
    gone.b.objects.clear();
    const g = await applyReshape(gone.db, gone.b.r2, {
      afterId: 0,
      limit: 25,
    });
    // Meeting 10 (answer missing in R2) plus the Legistar meetings never read.
    expect(g.meetingsChanged).toBe(0);
    expect(g.unreadable).toBe(g.scanned);
  });

  it("fails the page on an R2 error: the meeting is never quietly left out of a gate", async () => {
    const t = await spoiled();
    const down = { get: () => Promise.reject(new Error("R2 internal error")) };
    await expect(
      reshapeAgendaItems(t.db, down as unknown as R2Bucket, {
        afterId: 0,
        limit: 25,
        dryRun: true,
      }),
    ).rejects.toThrow("R2 internal error");
  });

  it("sees a change in any column it writes, and in a file, and skips a malformed date", async () => {
    const t = await spoiled();
    // Undo the spoiling above, then spoil only columns outside number/section/title.
    t.sqlite.prepare(`DELETE FROM agenda_items WHERE vendor_item_id = '999'`).all();
    await applyReshape(t.db, t.b.r2, { afterId: 0, limit: 25 });
    const clean = await reshapeAgendaItems(t.db, t.b.r2, { afterId: 0, limit: 25, dryRun: true });
    expect(clean.meetingsChanged).toBe(0);
    for (const sql of [
      `UPDATE agenda_items SET matter_status = 'stale' WHERE vendor_item_id = '${t.first.v}'`,
      `UPDATE agenda_items SET sequence = 999 WHERE vendor_item_id = '${t.first.v}'`,
      `UPDATE agenda_items SET topic = 'stale', topic_tag_source = 'rules-v0'
        WHERE vendor_item_id = '${t.first.v}'`,
      `UPDATE agenda_item_attachments SET label = 'stale'
        WHERE id = (SELECT MIN(id) FROM agenda_item_attachments)`,
    ]) {
      t.sqlite.prepare(sql).all();
      const r = await applyReshape(t.db, t.b.r2, { afterId: 0, limit: 25 });
      expect(r.meetingsChanged).toBe(1);
      const again = await reshapeAgendaItems(t.db, t.b.r2, {
        afterId: 0,
        limit: 25,
        dryRun: true,
      });
      expect(again.meetingsChanged).toBe(0);
    }
    // A tag set by another tagger is never the rules' to rewrite.
    t.sqlite
      .prepare(
        `UPDATE agenda_items SET topic = 'housing', topic_tag_source = 'ai-v1'
         WHERE vendor_item_id = '${t.first.v}'`,
      )
      .all();
    expect(
      (await reshapeAgendaItems(t.db, t.b.r2, { afterId: 0, limit: 25, dryRun: true }))
        .meetingsChanged,
    ).toBe(0);
    for (const date of ["11/19/2026", "2026-13-01", "2026-12-32"]) {
      t.sqlite.prepare(`UPDATE meetings SET meeting_date = ? WHERE id = 10`).all(date);
      const bad = await reshapeAgendaItems(t.db, t.b.r2, { afterId: 0, limit: 25, dryRun: true });
      expect(bad.unreadable).toBe(bad.scanned);
    }
  });

  it("converges on an answer whose files pass the write cap, or whose text was cut mid-character", async () => {
    const { db, sqlite } = await seeded();
    const b = store();
    // 80 items x 40 files (the parser keeps 40 an item) = 3,200: a read stores the first 3,000
    // (MAX_RESPONSE_ATTACHMENTS); the first item's title is cut mid-character (a lone surrogate).
    const body = JSON.stringify(
      Array.from({ length: 80 }, (_, i) => ({
        EventItemId: i + 1,
        EventItemAgendaSequence: i + 1,
        EventItemAgendaNumber: `${i + 1}.`,
        EventItemTitle: i === 0 ? "Budget hearing \ud83c" : `Item ${i + 1}`,
        EventItemMatterId: 100 + i,
        EventItemMatterAttachments: Array.from({ length: 40 }, (_, k) => ({
          MatterAttachmentId: i * 100 + k + 1,
          MatterAttachmentName: `File ${k + 1}`,
          MatterAttachmentHyperlink: `https://example.legistar.com/f/${i}-${k}.pdf`,
        })),
      })),
    );
    const read = await recordAgendaResponse(db, b.r2, items(10, RR_URL, body));
    expect(read.outcome).toBe("loaded");
    sqlite.prepare(`UPDATE flow_runs SET ran_at = '2026-12-03T00:00:00Z'`).all();
    const r = await reshapeAgendaItems(db, b.r2, { afterId: 0, limit: 25, dryRun: true });
    expect(r.meetingsChanged).toBe(0);
  });

  it("stops a page at its write budget and resumes after the last meeting it finished", async () => {
    const t = await spoiled();
    const r = await applyReshape(t.db, t.b.r2, {
      afterId: 0,
      limit: 25,
      statementBudget: 0,
    });
    expect(r).toMatchObject({ scanned: 1, meetingsChanged: 1, nextAfterId: 10 });
    const rest = await applyReshape(t.db, t.b.r2, {
      afterId: 10,
      limit: 25,
    });
    expect(rest).toMatchObject({ scanned: 3, meetingsChanged: 0, nextAfterId: null });
  });

  it("pages by meeting id and never takes a shared source's meeting", async () => {
    const t = await spoiled();
    const scannedIds: number[] = [];
    let after: number | null = 0;
    while (after !== null) {
      const p: Awaited<ReturnType<typeof reshapeAgendaItems>> = await reshapeAgendaItems(
        t.db,
        t.b.r2,
        { afterId: after, limit: 1, dryRun: true },
      );
      if (p.nextAfterId !== null) scannedIds.push(p.nextAfterId);
      after = p.nextAfterId;
    }
    expect(scannedIds).toEqual([10, 11, 12, 13]);
    // Legistar meetings 10-13 of source 1; meeting 50 (shared source) is never scanned.
    const all = await reshapeAgendaItems(t.db, t.b.r2, { afterId: 0, limit: 25, dryRun: true });
    expect(all.scanned).toBe(4);
    expect(all.nextAfterId).toBeNull();
  });
});

// docs/audits/agenda-items-2026-12.md: parser errors the accuracy audit found, each cut from the
// stored raw answer (snapshot ids in the test names; titles shortened, other names left out).
describe("agenda-items audit 2026-12 (parser fixes)", () => {
  const legistar = (name: string) => parseLegistarItems(fixture(name));
  const civicclerk = (name: string) => parseCivicClerkAgenda(fixture(name));

  it("drops a minutes-only Legistar row whose action records no result (Louisville, snapshot 27752)", () => {
    // 220252-220254 repeat agenda rows 4., 5., 11. in the minutes: no sequence, no pass flag,
    // action "amended". An action name is not a result.
    const p = legistar("legistar-louisville-items.json");
    expect(p.items.map((i) => i.vendorItemId)).toEqual(["219649", "219650", "219651"]);
  });

  it("drops a minutes-only 'Cosponsor added' row and keeps the minutes rows with a result (Annapolis, snapshot 119175)", () => {
    const p = legistar("legistar-annapolis-items.json");
    expect(p.items.map((i) => [i.vendorItemId, i.outcome])).toEqual([
      ["79447", "passed"],
      ["79844", "passed"],
      ["79845", "passed"],
      ["79846", "passed"],
    ]);
    // A minutes row whose action alone decides (no flag) still records a result and stays.
    const byAction = parseLegistarItems(
      JSON.stringify([
        { EventItemId: 1, EventItemAgendaSequence: 1, EventItemTitle: "A", EventItemMatterId: 5 },
        {
          EventItemId: 2,
          EventItemAgendaSequence: null,
          EventItemTitle: "A",
          EventItemMatterId: 5,
          EventItemActionName: "approved on the Consent Calendar",
        },
      ]),
    );
    expect(byAction.items.map((i) => [i.vendorItemId, i.outcome])).toEqual([
      ["1", null],
      ["2", "passed"],
    ]);
  });

  it("keeps compound outline numbers of letters (Glencoe 'VIII.h.', snapshot 28981)", () => {
    const p = legistar("legistar-glencoe-items.json");
    expect(p.items.map((i) => [i.vendorItemId, i.itemNumber, i.section])).toEqual([
      ["14528", "VIII.a.", "CONSENT AGENDA"],
      ["14515", "VIII.b.", "CONSENT AGENDA"],
      ["14527", "VIII.e.", "CONSENT AGENDA"],
      ["14522", "VIII.g.", "CONSENT AGENDA"],
      ["14523", "VIII.h.", "CONSENT AGENDA"],
      ["14524", "VIII.i.", "CONSENT AGENDA"],
      ["14519", "IX.a.", "REGULAR BUSINESS"],
    ]);
  });

  it("keeps 'E.-1.' numbers (Coral Gables, snapshot 115545)", () => {
    const p = legistar("legistar-coralgables-items.json");
    const got = p.items
      .filter((i) => i.matterId)
      .map((i) => [i.vendorItemId, i.itemNumber, i.section]);
    expect(got).toEqual([
      ["151079", "D.-1.", "PUBLIC COMMENTS"],
      ["151107", "E.-1.", "DESIGN REVIEW CONSIDERATION"],
    ]);
  });

  it.each(["VIII.h.", "II.a.", "D.-1.", "E.-1.", "A.i"])("%s is an item number", (n) =>
    expect(isItemNumber(n)).toBe(true),
  );
  it.each(["*", "10:15 AM", "•", "a.m.", "P.M.", "U.S.", "N.A.", "No.-", "ABCD.e"])(
    "%s is not an item number",
    (n) => expect(isItemNumber(n)).toBe(false),
  );

  it("lets a decided numbered row head the letters printed under it (Kane Co, snapshot 93062)", () => {
    const p = legistar("legistar-kane-items.json");
    expect(p.items.map((i) => [i.vendorItemId, i.itemNumber, i.section, i.outcome])).toEqual([
      ["75338", "4.", null, "passed"],
      ["75339", "5.", null, null],
      // The decided rows stay items with their results; the letters under them take them as section.
      ["75340", "6.", null, "passed"],
      ["75480", "A.", "Executive Session", null],
      ["75344", "B.", "Executive Session", null],
      ["75341", "7.", null, "passed"],
      ["75481", "A.", "Open Session", "passed"],
      ["75345", "B.", "Open Session", "passed"],
      ["75347", "C.", "Open Session", "passed"],
      ["75800", "D.", "Open Session", "passed"],
      ["75346", "E.", "Open Session", "passed"],
      ["75343", "8.", null, "passed"],
    ]);
  });

  it("does not let a decided row head a run that its own numbering never resumes after", () => {
    // Vicksburg-like: the letters after a decided "4." run to the end; no "5." closes them.
    const p = parseLegistarItems(
      JSON.stringify([
        {
          EventItemId: 1,
          EventItemAgendaSequence: 1,
          EventItemAgendaNumber: "3.",
          EventItemTitle: "Proclamations",
        },
        {
          EventItemId: 2,
          EventItemAgendaSequence: 2,
          EventItemAgendaNumber: "4.",
          EventItemTitle: "Special Presentations",
          EventItemPassedFlag: 1,
        },
        {
          EventItemId: 3,
          EventItemAgendaSequence: 3,
          EventItemAgendaNumber: "A.",
          EventItemTitle: "A contract",
          EventItemMatterId: 11,
        },
      ]),
    );
    expect(p.items.map((i) => [i.vendorItemId, i.section])).toEqual([
      ["1", null],
      ["2", null],
      ["3", null],
    ]);
  });

  it("reads CivicClerk department rows over numbered items as headings (St. Lucie Co, snapshot 36679)", () => {
    const p = civicclerk("civicclerk-stlucie-meeting.json");
    expect(p.items.map((i) => [i.vendorItemId, i.itemNumber, i.section])).toEqual([
      // Headings with a vote of their own that no row under them takes.
      ["104223", "9", null],
      ["109943", "9.A", "APPROVAL OF MINUTES"],
      ["104227", "10", null],
      ["109892", "10.A.1", "CONSENT AGENDA: WARRANTS"],
      ["109895", "10.C.1", "CONSENT AGENDA: AIRPORT"],
      ["109912", "11.A.1", "PUBLIC HEARINGS: PLANNING & DEVELOPMENT SERVICES"],
      ["109913", "11.A.2", "PUBLIC HEARINGS: PLANNING & DEVELOPMENT SERVICES"],
      ["109924", "11.B.1", "PUBLIC HEARINGS: PUBLIC SAFETY"],
      ["109555", "11.C.1", "PUBLIC HEARINGS: PUBLIC WORKS"],
      // A lettered row with nothing under it is still an item.
      ["109951", "14.A", "UPCOMING MEETINGS"],
    ]);
  });

  it("reads a CivicClerk row over a list of appointments as a heading (Grove City OH, snapshot 140954)", () => {
    const p = civicclerk("civicclerk-grovecity-meeting.json");
    expect(p.items.map((i) => [i.vendorItemId, i.itemNumber, i.section])).toEqual([
      ["4261", "B.1", "APPROVAL OF MINUTES"],
      ["4263", null, "NEW ITEMS: City of Grove City"],
      ["4264", null, "NEW ITEMS: City of Grove City"],
      ["4265", null, "NEW ITEMS: City of Grove City"],
      ["4266", null, "NEW ITEMS: City of Grove City"],
      ["4267", null, "NEW ITEMS: City of Grove City"],
      ["4268", null, "NEW ITEMS: City of Grove City"],
      ["4270", "D.1", "OPEN DISCUSSION"],
    ]);
  });

  it("keeps a CivicClerk row over numbered rows as an item when it is one (motion, files, sentence title)", () => {
    const kid = {
      id: 3,
      agendaObjectItemOutlineNumber: "1.",
      agendaObjectItemNumber: "2026-2",
      agendaObjectItemName: "Part one",
      isSection: 0,
    };
    const parent = (extra: Record<string, unknown>) => ({
      items: [
        {
          id: 1,
          agendaObjectItemOutlineNumber: "11.",
          agendaObjectItemName: "PUBLIC HEARINGS",
          isSection: 1,
          childItems: [
            {
              id: 2,
              agendaObjectItemOutlineNumber: "A.",
              agendaObjectItemNumber: "2026-1",
              agendaObjectItemName: "PUBLIC WORKS",
              isSection: 0,
              childItems: [kid],
              ...extra,
            },
          ],
        },
      ],
    });
    const ids = (extra: Record<string, unknown>) =>
      parseCivicClerkAgenda(JSON.stringify(parent(extra))).items.map((i) => i.vendorItemId);
    expect(ids({})).toEqual(["3"]);
    expect(ids({ minutesItemVotes: [{ motionName: "Approve", passFail: 1 }] })).toEqual(["2", "3"]);
    expect(ids({ attachmentsList: [{ id: 9, fileName: "x.pdf" }] })).toEqual(["2", "3"]);
    expect(ids({ agendaObjectItemDescription: "<p>Text</p>" })).toEqual(["2", "3"]);
    expect(ids({ agendaObjectItemName: "Discussion Items - Council will discuss" })).toEqual([
      "2",
      "3",
    ]);
  });

  it("keeps 'Staff Reports' (the item where staff report), not a file label", () => {
    const tree = {
      items: [
        {
          id: 1,
          agendaObjectItemOutlineNumber: "7.",
          agendaObjectItemName: "Reports",
          isSection: 1,
          childItems: [
            {
              id: 2,
              agendaObjectItemOutlineNumber: "A.",
              agendaObjectItemName: "Staff Reports",
              isSection: 0,
            },
            {
              id: 3,
              agendaObjectItemOutlineNumber: "B.",
              agendaObjectItemName: "Staff Report",
              isSection: 0,
            },
          ],
        },
      ],
    };
    const p = parseCivicClerkAgenda(JSON.stringify(tree));
    expect(p.items.map((i) => i.vendorItemId)).toEqual(["2"]);
    expect(p.notItems).toEqual(["3"]);
  });

  it("drops a CivicClerk file label under a section (Limestone Co TX 'Exhibit', snapshot 113128)", () => {
    const p = civicclerk("civicclerk-limestone-meeting.json");
    expect(p.items.map((i) => [i.vendorItemId, i.itemNumber])).toEqual([
      ["7263", "6.a"],
      ["7237", "6.b"],
      // "10." is a section with a motion of its own, listed for it. Its row "a. Metro Elevator
      // Contract" is not named like a label and stays.
      ["7369", "10"],
      ["7373", "10.a"],
      ["7247", "25"],
    ]);
    expect(p.notItems).toEqual(expect.arrayContaining(["7261", "7262"]));
  });
});

// Review of the audit fixes: four cases the first pass got wrong.
describe("agenda-items audit 2026-12 (review fixes)", () => {
  it("keeps a CivicClerk item over filed rows with no number an item, and lists them (Huerfano-style)", () => {
    const label = (id: number, name: string) => ({
      id,
      agendaObjectItemNumber: `2026-11${id}`,
      agendaObjectItemOutlineNumber: "",
      agendaObjectItemName: name,
      isSection: 0,
      childItems: [],
    });
    const tree = {
      items: [
        {
          id: 1,
          agendaObjectItemNumber: "",
          agendaObjectItemOutlineNumber: "4.",
          agendaObjectItemName: "Old Business",
          isSection: 1,
          childItems: [
            {
              id: 2,
              agendaObjectItemNumber: "2026-1150",
              agendaObjectItemOutlineNumber: "a.",
              agendaObjectItemName: "GroAway Conditional Use Permit",
              isSection: 0,
              childItems: [label(3, "Applicant Comments"), label(4, "Public Comments")],
            },
          ],
        },
      ],
    };
    const p = parseCivicClerkAgenda(JSON.stringify(tree));
    expect(p.items.map((i) => [i.vendorItemId, i.itemNumber])).toEqual([
      ["2", "4.a"],
      ["3", null],
      ["4", null],
    ]);
  });

  it("keeps a CivicClerk 'Staff Report' with a description of its own an item", () => {
    const tree = {
      items: [
        {
          id: 1,
          agendaObjectItemOutlineNumber: "7.",
          agendaObjectItemName: "Reports",
          isSection: 1,
          childItems: [
            {
              id: 2,
              agendaObjectItemOutlineNumber: "A.",
              agendaObjectItemNumber: "2026-5",
              agendaObjectItemName: "Staff Report",
              agendaObjectItemDescription:
                "<p>Monthly report from the Town Manager on road projects</p>",
              attachmentsList: [{ id: 9, isPublished: true }],
              isSection: 0,
            },
          ],
        },
      ],
    };
    const p = parseCivicClerkAgenda(JSON.stringify(tree));
    expect(p.items.map((i) => [i.vendorItemId, i.itemNumber])).toEqual([["2", "7.A"]]);
    expect(p.notItems ?? []).toEqual([]);
  });

  it("lets an unnumbered heading between a decided row and its letters keep them (Legistar)", () => {
    const row = (
      id: number,
      seq: number,
      num: string | null,
      title: string,
      extra: Record<string, unknown> = {},
    ) => ({
      EventItemId: id,
      EventItemAgendaSequence: seq,
      EventItemAgendaNumber: num,
      EventItemTitle: title,
      EventItemMatterId: null,
      ...extra,
    });
    const flagged = parseLegistarItems(
      JSON.stringify([
        row(1, 1, "5.", "Closed Session", { EventItemPassedFlag: 1 }),
        row(2, 2, null, "CONSENT AGENDA"),
        row(3, 3, "A.", "Item", { EventItemMatterId: 3 }),
        row(4, 4, "6.", "Adjourn"),
      ]),
    );
    expect(flagged.items.find((i) => i.vendorItemId === "3")?.section).toBe("CONSENT AGENDA");
    const presented = parseLegistarItems(
      JSON.stringify([
        row(1, 1, "5.", "Veterans Day Proclamation", { EventItemActionName: "Presented" }),
        row(2, 2, null, "PUBLIC HEARINGS"),
        row(3, 3, "A.", "Hearing one", { EventItemMatterId: 3 }),
        row(4, 4, "B.", "Hearing two", { EventItemMatterId: 4 }),
        row(5, 5, null, "NEW BUSINESS"),
        row(6, 6, "C.", "New one", { EventItemMatterId: 6 }),
        row(7, 7, "6.", "Adjourn"),
      ]),
    );
    expect(presented.items.map((i) => [i.vendorItemId, i.section])).toEqual([
      ["1", null],
      ["3", "PUBLIC HEARINGS"],
      ["4", "PUBLIC HEARINGS"],
      ["6", "NEW BUSINESS"],
      ["7", null],
    ]);
  });

  it.each(["A.m.", "P.m.", "E.g.", "I.e.", "U.s.", "e.g.", "i.e.", "A.M.", "a.m"])(
    "%s (an abbreviation) is not an item number",
    (n) => expect(isItemNumber(n)).toBe(false),
  );
  it.each(["VIII.h.", "II.a.", "E.-1.", "A.i"])("%s is still an item number", (n) =>
    expect(isItemNumber(n)).toBe(true),
  );
});

// tasks/odw-agenda-lettered-lines: a CivicClerk row whose name folds in lettered lines that the
// agenda prints one per line ("a." ... "c." after <br>), and the Coral Gables sections the 'E.-1.'
// fix moved. Fixtures are stored answers read back through /admin/agenda-items/snapshot, trimmed
// to the fields the parser reads: Bristol CT meeting 66611 (snapshot 139005), Clovis CA meeting
// 380673 (snapshot 125811), Coral Gables FL Legistar events 5061 (snapshot 115585) and the Board of
// Adjustment's (snapshot 115499).
describe("the order of a CivicClerk agenda", () => {
  const row = (id: number, sortOrder: number | null, number: string, kids?: unknown[]) => ({
    id,
    sortOrder,
    agendaObjectItemOutlineNumber: number,
    agendaObjectItemName: `Row ${id}`,
    ...(kids ? { isSection: true, childItems: kids } : { agendaObjectItemNumber: `F-${id}` }),
  });
  const order = (items: unknown[]) =>
    parseCivicClerkAgenda(JSON.stringify({ items })).items.map((i) => [i.vendorItemId, i.sequence]);

  it("numbers the items by their place when sortOrder starts again under each heading", () => {
    const items = [
      row(1, 1, "1.", [row(11, 7, "A."), row(12, 9, "B.")]),
      row(2, 2, "2.", [row(21, 1, "A."), row(22, 2, "B.")]),
    ];
    expect(order(items)).toEqual([
      ["11", 1],
      ["12", 2],
      ["21", 3],
      ["22", 4],
    ]);
  });

  it("does so when two rows share a sortOrder or one has none", () => {
    const of = (...s: (number | null)[]) =>
      order([
        row(
          1,
          1,
          "1.",
          s.map((v, i) => row(11 + i, v, `${i + 1}.`)),
        ),
      ]).map((x) => x[1]);
    expect(of(4, 4, 6)).toEqual([1, 2, 3]);
    expect(of(4, null, 6)).toEqual([1, 2, 3]);
    expect(of(null, 5, 6)).toEqual([1, 2, 3]);
  });

  it("keeps a sortOrder that already follows the agenda", () => {
    const items = [
      row(1, 1, "1.", [row(11, 2, "A."), row(12, 5, "B.")]),
      row(2, 6, "2.", [row(21, 7, "A.")]),
    ];
    expect(order(items)).toEqual([
      ["11", 2],
      ["12", 5],
      ["21", 7],
    ]);
  });
});

describe("lettered lines folded into one CivicClerk row (tasks/odw-agenda-lettered-lines)", () => {
  const BRISTOL = fixture("civicclerk-bristol-meeting.json");
  const CLOVIS = fixture("civicclerk-clovis-meeting.json");
  const LETTERS = [..."defghijklmnopqrstuvwxyz", "aa", "bb", "cc", "dd", "ee", "ff", "gg", "hh"];

  it("splits a row whose name runs on into its siblings' letters (Bristol CT 8.c to 8.hh)", () => {
    const p = parseCivicClerkAgenda(BRISTOL);
    const c = byNumber(p, "8.c")!;
    expect(c.vendorItemId).toBe("31984");
    // The row keeps its line as the agenda prints it, its letter repeated ("c.   c. Resolution"):
    // the cross-check reads the row's title right after its number (stored match, snapshot 168554).
    expect(c.title).toBe(
      "c. Resolution Appropriating $1,350,000 for School Security Upgrades District Wide",
    );
    expect(c.matterFile).toBe("2026-2660");
    const split = p.items.filter((i) => i.vendorItemId.startsWith("31984:"));
    expect(split.map((i) => i.itemNumber)).toEqual(LETTERS.map((l) => `8.${l}`));
    expect(split.map((i) => i.vendorItemId)).toEqual(LETTERS.map((l) => `31984:${l}`));
    expect(byNumber(p, "8.d")!.title).toBe(
      "Resolution Authorizing the Issuance of Bonds or Notes in the Aggregate Amount of $3,350,000 To Finance the Appropriation for School Security Upgrades District Wide",
    );
    expect(byNumber(p, "8.hh")!.title).toBe(
      "Resolution Authorizing the Issuance of Bonds or Notes in the Aggregate Amount of $1,600,000 to Finance the Appropriation for the Replacement of the Field Street Culvert",
    );
    // The lines follow their row, before the next one.
    expect(split.map((i) => i.sequence)).toEqual(LETTERS.map((_, k) => c.sequence! + 1 + k));
    for (const s of split) {
      expect(s.section).toBe(c.section);
      expect([s.matterFile, s.attachments, s.votes, s.outcome]).toEqual([null, [], [], null]);
    }
    // Every other row parses as before.
    const others = p.items.filter(
      (i) => !i.vendorItemId.includes(":") && i.vendorItemId !== "31984",
    );
    expect(others.length).toBe(p.items.length - 1 - LETTERS.length);
  });

  it("splits a row whose name lists lettered lines under its own text (Clovis CA 9.a to 9.c)", () => {
    const p = parseCivicClerkAgenda(CLOVIS);
    const nine = byNumber(p, "9")!;
    const lead =
      "Consider items associated with Ordinance Amendment 2026-002 and the Multiple-Family Residential Design Standards. City of Clovis, applicant.";
    expect(nine.title).toBe(lead);
    expect(nine.vendorItemId).toBe("4808");
    expect(
      ["9.a", "9.b", "9.c"].map((n) => {
        const i = byNumber(p, n)!;
        return [i.vendorItemId, i.section, i.title.slice(0, 40)];
      }),
    ).toEqual([
      ["4808:a", lead, "Consider Approval - Res. 26-___, A Resol"],
      ["4808:b", lead, "Consider Introduction - Ord. 26-___, OA2"],
      ["4808:c", lead, "Consider Approval - Res. 26-___, A Resol"],
    ]);
    expect(p.items.filter((i) => i.vendorItemId.includes(":")).length).toBe(3);
  });

  // One item row (outline "4.") in a section, with the given name; siblings optional.
  const oneRow = (name: string, extra: Record<string, unknown> = {}, siblings: unknown[] = []) =>
    parseCivicClerkAgenda(
      JSON.stringify({
        items: [
          {
            id: 1,
            agendaObjectItemOutlineNumber: "4.",
            agendaObjectItemName: "NEW BUSINESS",
            isSection: 1,
            childItems: [
              {
                id: 2,
                agendaObjectItemOutlineNumber: "a.",
                agendaObjectItemNumber: "26-1",
                agendaObjectItemName: name,
                childItems: [],
                ...extra,
              },
              ...siblings,
            ],
          },
        ],
      }),
    );
  const shape = (p: ParsedAgenda) => p.items.map((i) => [i.vendorItemId, i.itemNumber, i.title]);

  it("splits lead text over 'A)', 'B)' and '(a)' lines, and <p> paragraphs", () => {
    expect(shape(oneRow("Public hearing<br>A) Open hearing<br>B) Close hearing"))).toEqual([
      ["2", "4.a", "Public hearing"],
      ["2:A", "4.a.A", "Open hearing"],
      ["2:B", "4.a.B", "Close hearing"],
    ]);
    expect(shape(oneRow("<p>Reports:</p><p>(a) Mayor</p><p>(b) Council</p>"))).toEqual([
      ["2", "4.a", "Reports:"],
      ["2:a", "4.a.a", "Mayor"],
      ["2:b", "4.a.b", "Council"],
    ]);
  });

  it.each([
    [
      "lettered lines then a trailing line",
      "Non-Claims<br>a. Check one<br>b. Check two<br>Suggested Action: confirm",
    ],
    [
      "a wrapped line between letters",
      "Minutes:<br>a. Session of Monday,<br>May 4<br>b. Meeting of May 5",
    ],
    ["letters out of order", "Reports<br>a. Mayor<br>c. Council"],
    ["a lone lettered line", "Reports<br>a. Mayor"],
    [
      "letters inline, not on lines",
      "Closed session to discuss: a. Personnel b. Legal Matters c. Real Estate",
    ],
    [
      "a numbered line above the letters",
      "Discipline<br>1. Review of Complaints<br>a. CC 01<br>b. CC 03",
    ],
    ["letters of mixed case", "Reports<br>a. Mayor<br>B. Council"],
    ["roman numerals", "Questions<br>i. Zoning<br>ii. Water<br>iii. Audit"],
    [
      "a list, kept as the name's lead (civicClerkName)",
      "Update<ul><li>a. One</li><li>b. Two</li></ul>",
    ],
    ["letters with no lead and not the row's own", "b. One<br>c. Two"],
    // Hand check (Wausau WI 80973, Abington PA 68397): row "a." whose name is "A. ...<br>B. ...":
    // "B." is a line of the row's own list in another case, not the sibling "b.".
    ["the row's letter in another case", "A. 2025 Year in Review<br>B. 2026 Work Plan"],
  ])("does not split %s", (_why, name) => {
    expect(oneRow(name).items.map((i) => i.vendorItemId)).toEqual(["2"]);
  });

  it("does not split a run-on row when a sibling already has one of its letters", () => {
    const sibling = {
      id: 3,
      agendaObjectItemOutlineNumber: "b.",
      agendaObjectItemName: "Other",
      childItems: [],
    };
    expect(oneRow("a. One<br>b. Two", {}, [sibling]).items.map((i) => i.vendorItemId)).toEqual([
      "2",
      "3",
    ]);
    expect(
      oneRow("a. One<br>b. Two").items.map((i) => [i.vendorItemId, i.itemNumber, i.title]),
    ).toEqual([
      ["2", "4.a", "a. One"],
      ["2:b", "4.b", "Two"],
    ]);
  });

  it("does not split a row with rows of its own under it, or with no outline number", () => {
    const kid = {
      id: 9,
      agendaObjectItemOutlineNumber: "1.",
      agendaObjectItemName: "Kid",
      childItems: [],
    };
    expect(
      oneRow("Lead<br>a. One<br>b. Two", { childItems: [kid] }).items.map((i) => i.vendorItemId),
    ).toEqual(["2", "9"]);
    expect(
      oneRow("Lead<br>a. One<br>b. Two", { agendaObjectItemOutlineNumber: null }).items.map(
        (i) => i.vendorItemId,
      ),
    ).toEqual(["2"]);
  });

  it("keeps the row's own motion on the row; the split lines take only a section's consent motion", () => {
    const own = { motionName: "Approve", passFail: 1, yesVotes: ["A. Member"] };
    const p = oneRow("Lead<br>a. One<br>b. Two", { minutesItemVotes: [own] });
    expect(p.items.map((i) => [i.vendorItemId, i.outcome, i.votes.length])).toEqual([
      ["2", "passed", 1],
      ["2:a", null, 0],
      ["2:b", null, 0],
    ]);
    const consent = { motionName: "Approve Consent Agenda", passFail: 1, yesVotes: ["A. Member"] };
    const q = parseCivicClerkAgenda(
      JSON.stringify({
        items: [
          {
            id: 1,
            agendaObjectItemOutlineNumber: "4.",
            agendaObjectItemName: "CONSENT AGENDA",
            isSection: 1,
            minutesItemVotes: [consent],
            childItems: [
              {
                id: 2,
                agendaObjectItemOutlineNumber: "a.",
                agendaObjectItemNumber: "26-1",
                agendaObjectItemName: "a. One<br>b. Two",
                childItems: [],
              },
            ],
          },
        ],
      }),
    );
    expect(q.items.map((i) => [i.vendorItemId, i.outcome, i.votes.length])).toEqual([
      ["2", "passed", 1],
      ["2:b", "passed", 1],
    ]);
  });

  it("leaves the cross-check's view of the raw tree as it was", () => {
    // The cross-check reads the raw tree's own numbers and text; the split adds no tree number.
    expect(civicClerkOutlineNumbers(BRISTOL)).not.toContain("8.d");
    expect(civicClerkOutlineNumbers(CLOVIS)).not.toContain("9.a");
  });
});

describe("Coral Gables subheadings under lettered sections (tasks/odw-agenda-lettered-lines)", () => {
  const sections = (name: string) =>
    new Map(
      parseLegistarItems(fixture(name))
        .items.filter((i) => i.sequence !== null)
        .map((i) => [i.itemNumber, i.section]),
    );

  it("keeps the unnumbered subheading printed between 'E.' and its items (event 5061)", () => {
    const s = sections("legistar-coralgables-hearings-items.json");
    expect(["E.-1.", "E.-2.", "E.-3.", "E.-9.", "E.-10.", "E.-13."].map((n) => s.get(n))).toEqual([
      "ORDINANCES ON SECOND READING",
      "ORDINANCES ON SECOND READING",
      "ORDINANCES ON FIRST READING",
      "ORDINANCES ON FIRST READING",
      "RESOLUTIONS",
      "RESOLUTIONS",
    ]);
    // Sections with no subheading keep their lettered heading; an unnumbered row printed before
    // the heading ("AMERICA'S SEMIQUINCENTENNIAL MOMENT") is not theirs.
    expect(["A.-1.", "B.-1.", "D.-1.", "1.-1.", "F.-1.", "H.-6."].map((n) => s.get(n))).toEqual([
      "PRESENTATIONS AND PROTOCOL DOCUMENTS",
      "APPROVAL OF MINUTES",
      "CONSENT AGENDA",
      "Presentation of Boards and/or Committees minutes requesting no action from the City Commission:",
      "CITY COMMISSION ITEMS",
      "CITY MANAGER ITEMS",
    ]);
  });

  it("puts items the site numbers under a later letter under the heading printed above them (Board of Adjustment)", () => {
    const s = sections("legistar-coralgables-adjustment-items.json");
    expect([s.get("F.-1."), s.get("F.-2."), s.get("C.-1.")]).toEqual([
      "NEW BUSINESS",
      "NEW BUSINESS",
      "APPROVAL OF THE MINUTES",
    ]);
  });
});

describe("a heading repeated after a page break is not a subheading (Fort Lauderdale FL)", () => {
  // Event 2127: "R  RESOLUTIONS" over R-1, then a page break and "RESOLUTIONS CONTINUED" (an
  // unnumbered ALL CAPS row) over R-2. The repeat names the same section, not a new one.
  const sections = new Map(
    parseLegistarItems(fixture("legistar-fortlauderdale-items.json"))
      .items.filter((i) => i.itemNumber !== null)
      .map((i) => [i.itemNumber, i.section]),
  );

  it("keeps an item under a continued heading in its numbered section", () => {
    expect([sections.get("R-1"), sections.get("R-2")]).toEqual(["RESOLUTIONS", "RESOLUTIONS"]);
  });

  it("leaves the other sections as they were", () => {
    expect(["CM-1", "CR-1", "CP-1", "PH-1", "M-1"].map((n) => sections.get(n))).toEqual([
      "CONSENT MOTIONS",
      "CONSENT RESOLUTIONS",
      "CONSENT PURCHASE",
      "PUBLIC HEARINGS",
      "MOTIONS",
    ]);
  });
});

describe("lettered lines and subheadings: review cases (tasks/odw-agenda-lettered-lines)", () => {
  const lg = (rows: [number, number | null, string | null, string, number | null][]) =>
    new Map(
      parseLegistarItems(
        JSON.stringify(
          rows.map(([id, seq, num, title, matter]) => ({
            EventItemId: id,
            EventItemAgendaSequence: seq,
            EventItemAgendaNumber: num,
            EventItemTitle: title,
            EventItemMatterId: matter,
          })),
        ),
      ).items.map((i) => [i.itemNumber, i.section]),
    );

  it("does not take a mixed-case note row between items for their section", () => {
    const s = lg([
      [1, 1, "5.", "PUBLIC HEARINGS", null],
      [2, 2, "5.1", "Hearing one", 11],
      [3, 3, null, "Close Public Hearing", null],
      [4, 4, "5.2", "Hearing two", 12],
      [5, 5, "6.", "NEW BUSINESS", null],
      [6, 6, "6.1", "New one", 13],
    ]);
    expect([s.get("5.1"), s.get("5.2"), s.get("6.1")]).toEqual([
      "PUBLIC HEARINGS",
      "PUBLIC HEARINGS",
      "NEW BUSINESS",
    ]);
  });

  it("keeps the numbered heading when no numbered heading is printed above the item", () => {
    const s = lg([
      [1, 1, null, "REGULAR CITY COMMISSION MEETING", null],
      [2, 2, "A.-1.", "Hearing one", 11],
      [3, 3, "A.-2.", "Hearing two", 12],
      [4, 4, "A.", "PUBLIC HEARINGS", null],
    ]);
    expect([s.get("A.-1."), s.get("A.-2.")]).toEqual(["PUBLIC HEARINGS", "PUBLIC HEARINGS"]);
    const t = lg([
      [1, 1, null, "CONSENT AGENDA", null],
      [2, 2, "1.", "Approve minutes", 10],
      [3, null, "2.", "REPORTS", null],
      [4, 3, "2.1", "Report one", 11],
    ]);
    expect(t.get("2.1")).toBe("REPORTS");
  });

  const oneRow = (name: string, own = "h.", siblings: unknown[] = []) =>
    parseCivicClerkAgenda(
      JSON.stringify({
        items: [
          {
            id: 1,
            agendaObjectItemOutlineNumber: "4.",
            agendaObjectItemName: "NEW BUSINESS",
            isSection: 1,
            childItems: [
              {
                id: 2,
                agendaObjectItemOutlineNumber: own,
                agendaObjectItemNumber: "26-1",
                agendaObjectItemName: name,
                childItems: [],
              },
              ...siblings,
            ],
          },
        ],
      }),
    ).items;

  it.each([
    [
      "a lone roman-looking letter after the row's own",
      "h. Approve the agreement<br>i. Amendment No. 1",
      "h.",
    ],
    ["the same in capitals", "H. Approve purchases<br>I. Grainger Inc.", "H."],
    ["a first line that introduces a list", "c. Approve the following:<br>d. One<br>e. Two", "c."],
  ])("does not run a row on into siblings for %s", (_why, name, own) => {
    expect(oneRow(name, own).map((i) => i.vendorItemId)).toEqual(["2"]);
  });

  it("does not run a row on into a letter a sibling prints run onto its number ('4d')", () => {
    const sibling = {
      id: 3,
      agendaObjectItemOutlineNumber: "4d",
      agendaObjectItemName: "Other",
      childItems: [],
    };
    expect(oneRow("c. One<br>d. Two", "c.", [sibling]).map((i) => i.vendorItemId)).toEqual([
      "2",
      "3",
    ]);
  });

  it("caps a lead title at the title length", () => {
    const long = "word ".repeat(300).trim();
    const items = oneRow(`${long}<br>${long}<br>a. One<br>b. Two`, "a.");
    expect(items[0]!.title.length).toBeLessThanOrEqual(2000);
  });
});

// tasks/odw-agenda-headings-followups: two older section defects the lettered-lines reshape
// surfaced. Fort Lauderdale FL (event 2127, fixture above) numbers its section rows with words of
// three or more letters ("PRES", "OSR") over "PRES-1", "OSR-1"; City of Orange CA (event 1714,
// snapshot 107033, trimmed) prints a 5:00 PM closed session and a 6:00 PM regular session in one
// event, both numbered "1." to "5.".
describe("section rows numbered with a word (Fort Lauderdale FL)", () => {
  const sections = new Map(
    parseLegistarItems(fixture("legistar-fortlauderdale-items.json"))
      .items.filter((i) => i.itemNumber !== null)
      .map((i) => [i.itemNumber, i.section]),
  );

  it("puts PRES-n under 'PRESENTATIONS', not the minutes heading above it", () => {
    expect([sections.get("PRES-1"), sections.get("PRES-2")]).toEqual([
      "PRESENTATIONS",
      "PRESENTATIONS",
    ]);
  });

  it("puts OSR-n under 'ORDINANCE SECOND READING', not 'CONSENT AGENDA'", () => {
    expect([sections.get("OSR-1"), sections.get("OSR-2")]).toEqual([
      "ORDINANCE SECOND READING",
      "ORDINANCE SECOND READING",
    ]);
  });

  it("keeps the word rows themselves out of the items", () => {
    expect([sections.has("PRES"), sections.has("OSR")]).toEqual([false, false]);
  });

  const lg = (rows: [number, number | null, string | null, string, number | null][]) =>
    new Map(
      parseLegistarItems(
        JSON.stringify(
          rows.map(([id, seq, num, title, matter]) => ({
            EventItemId: id,
            EventItemAgendaSequence: seq,
            EventItemAgendaNumber: num,
            EventItemTitle: title,
            EventItemMatterId: matter,
          })),
        ),
      ).items.map((i) => [i.itemNumber, i.section]),
    );

  it("does not take a word row with nothing numbered under it, or one that is a matter, for a heading", () => {
    const s = lg([
      [1, 1, null, "CONSENT AGENDA", null],
      [2, 2, "ITEM", "Approve the minutes", 10],
      [3, 3, "OSR", "ORDINANCE SECOND READING", 11],
      [4, 4, "OSR-1", "Second reading of X", 12],
    ]);
    // "OSR" is a matter: it is no heading, and OSR-1 keeps the running heading.
    expect(s.get("OSR-1")).toBe("CONSENT AGENDA");
  });
});

describe("two sessions in one event that share numbers (City of Orange CA)", () => {
  const items = parseLegistarItems(fixture("legistar-cityoforange-items.json")).items.filter(
    (i) => i.sequence !== null,
  );
  const at = (seq: number) => items.find((i) => i.sequence === seq)!;

  it("puts the regular session's consent items under its 'CONSENT CALENDAR', not the closed session's '3.'", () => {
    const consent = items.filter((i) => /^3\.\d+\.$/.test(i.itemNumber ?? ""));
    expect(consent.length).toBe(12);
    expect(new Set(consent.filter((i) => i.itemNumber !== "3.12.").map((i) => i.section))).toEqual(
      new Set(["CONSENT CALENDAR"]),
    );
    // The unnumbered heading printed between '3.' and the item stays the nearer one.
    expect(consent.find((i) => i.itemNumber === "3.12.")!.section).toBe(
      "SUCCESSOR AGENCY TO THE ORANGE REDEVELOPMENT AGENCY",
    );
  });

  it("puts 4.1 and 5.1 under the regular session's reports, not 'CLOSED SESSION REPORT' or 'ADJOURNMENT'", () => {
    expect([at(53).section, at(55).section]).toEqual([
      "REPORTS FROM MAYOR SLATER",
      "REPORTS FROM COUNCILMEMBERS",
    ]);
  });

  it("puts each session's 1.x under its own call to order", () => {
    expect(at(18).section).toBe("CALL TO ORDER");
    expect([29, 30, 31, 32, 33].map((s) => at(s).section)).toEqual(
      Array(5).fill("OPENING/CALL TO ORDER"),
    );
  });

  it("leaves numbers printed once as they were", () => {
    expect([at(60).section, at(62).section, at(68).section]).toEqual([
      "PUBLIC HEARINGS",
      "ADMINISTRATIVE REPORTS",
      "LEGAL AFFAIRS",
    ]);
  });

  it("takes the nearest of headings that repeat one number back to back (Brazoria Co TX departments, Ann Arbor MI)", () => {
    const s = new Map(
      parseLegistarItems(
        JSON.stringify(
          [
            [1, 1, "G.", "FORMAL REPORTS", null],
            [2, 2, "G.1.", "Report", 10],
            [3, 3, "H.", "CONSENT", null],
            [4, 4, "H.", "County Clerk", null],
            [5, 5, "H.1.", "Collections report", 11],
            [6, 6, "H.", "Engineer", null],
            [7, 7, "H.2.", "Road acceptance", 12],
            [8, 8, "I.", "DISCUSSION", null],
            [9, 9, "I.", "Engineer", null],
            [10, 10, "I.1.", "Drainage plan", 13],
          ].map(([id, seq, num, title, matter]) => ({
            EventItemId: id,
            EventItemAgendaSequence: seq,
            EventItemAgendaNumber: num,
            EventItemTitle: title,
            EventItemMatterId: matter,
          })),
        ),
      ).items.map((i) => [i.itemNumber, i.section]),
    );
    // Under a consent heading the subheading keeps the parent: the items pass in one vote.
    expect([s.get("G.1."), s.get("H.1."), s.get("H.2."), s.get("I.1.")]).toEqual([
      "FORMAL REPORTS",
      "CONSENT — County Clerk",
      "CONSENT — Engineer",
      "Engineer",
    ]);
  });

  it("keeps the first heading for a row printed before every heading that shares its number", () => {
    const s = new Map(
      parseLegistarItems(
        JSON.stringify(
          [
            [1, 1, "A.-1.", "Hearing one", 11],
            [2, 2, "A.", "PUBLIC HEARINGS", null],
            [3, 3, "A.-2.", "Hearing two", 12],
            [4, 4, "B.", "ADJOURNMENT", null],
            [5, 5, "A.", "PUBLIC HEARINGS (EVENING)", null],
            [6, 6, "A.-3.", "Hearing three", 13],
          ].map(([id, seq, num, title, matter]) => ({
            EventItemId: id,
            EventItemAgendaSequence: seq,
            EventItemAgendaNumber: num,
            EventItemTitle: title,
            EventItemMatterId: matter,
          })),
        ),
      ).items.map((i) => [i.itemNumber, i.section]),
    );
    expect([s.get("A.-1."), s.get("A.-2."), s.get("A.-3.")]).toEqual([
      "PUBLIC HEARINGS",
      "PUBLIC HEARINGS",
      "PUBLIC HEARINGS (EVENING)",
    ]);
  });
});

describe("word headings and repeated numbers: review cases (tasks/odw-agenda-headings-followups)", () => {
  type R = [number, number | null, string | null, string, number | null, (0 | 1)?];
  const lg = (rows: R[]) =>
    parseLegistarItems(
      JSON.stringify(
        rows.map(([id, seq, num, title, matter, flag]) => ({
          EventItemId: id,
          EventItemAgendaSequence: seq,
          EventItemAgendaNumber: num,
          EventItemTitle: title,
          EventItemMatterId: matter,
          EventItemPassedFlag: flag ?? null,
        })),
      ),
    ).items;
  const sec = (rows: R[]) =>
    new Map(lg(rows).map((i) => [`${i.itemNumber}@${i.sequence}`, i.section]));

  it("a word heading after a digit heading heads its own rows", () => {
    const s = sec([
      [1, 1, "5", "PUBLIC HEARINGS", null],
      [2, 2, "PH-1", "Hearing", 9],
      [3, 6, "PRES", "PRESENTATIONS", null],
      [4, 7, "PRES-1", "Award", 10],
      [5, 8, "PRES-2", "Award two", 12],
      [6, 9, "6", "ADJOURNMENT", null],
    ]);
    expect([s.get("PRES-1@7"), s.get("PRES-2@8")]).toEqual(["PRESENTATIONS", "PRESENTATIONS"]);
  });

  it("a minutes row with no sequence takes the heading of its matter's agenda row", () => {
    const s = sec([
      [1, 1, "3.", "RECESS TO CLOSED SESSION", null],
      [2, 2, "a.", "PUBLIC EMPLOYMENT", null],
      [3, 3, "4.", "ADJOURNMENT", null],
      [4, 4, "3.", "CONSENT CALENDAR", null],
      [5, 5, "3.1.", "Agreement", 10, 1],
      [6, null, "3.1.", "Agreement", 10, 1],
    ]);
    expect([s.get("3.1.@5"), s.get("3.1.@null")]).toEqual(["CONSENT CALENDAR", "CONSENT CALENDAR"]);
  });

  it("a numbered 'CONTINUED' heading or a voted motion row does not rename the section", () => {
    const s = sec([
      [1, 1, "CA", "CONSENT AGENDA", null],
      [2, 2, "CA-1", "x", 10],
      [3, 3, "CA", "CONSENT AGENDA CONTINUED", null],
      [4, 4, "CA-2", "y", 11],
      [5, 5, "H.", "CONSENT", null],
      [6, 6, "H.1.", "a", 12],
      [7, 7, "H.", "Approve consent agenda", null, 1],
      [8, 8, "H.2.", "b", 13],
    ]);
    expect([s.get("CA-2@4"), s.get("H.2.@8")]).toEqual(["CONSENT AGENDA", "CONSENT"]);
  });

  it("a word-numbered row that is a motion or a sentence heads nothing", () => {
    const s = sec([
      [1, 1, null, "CONSENT AGENDA", null],
      [2, 2, "MOTN", "Motion to approve the consent agenda.", null],
      [3, 3, "MOTN-1", "Item one", 10],
      [4, 4, "VOTE", "VOTES", null, 1],
      [5, 5, "VOTE-1", "Item two", 11],
    ]);
    expect([s.get("MOTN-1@3"), s.get("VOTE-1@5")]).toEqual(["CONSENT AGENDA", "CONSENT AGENDA"]);
  });
});

describe("a consent heading's subheadings keep it (chief ruling on Brazoria Co TX)", () => {
  const sec = (rows: [number, number, string, string, number | null][]) =>
    new Map(
      parseLegistarItems(
        JSON.stringify(
          rows.map(([id, seq, num, title, matter]) => ({
            EventItemId: id,
            EventItemAgendaSequence: seq,
            EventItemAgendaNumber: num,
            EventItemTitle: title,
            EventItemMatterId: matter,
          })),
        ),
      ).items.map((i) => [`${i.itemNumber}@${i.sequence}`, i.section]),
    );

  it("does not join a consent heading of an earlier session to a later one's heading", () => {
    const s = sec([
      [1, 1, "3.", "CONSENT CALENDAR", null],
      [2, 2, "3.1.", "Minutes", 10],
      [3, 3, "4.", "ADJOURNMENT", null],
      [4, 4, "1.", "CALL TO ORDER", null],
      [5, 5, "3.", "PUBLIC HEARINGS", null],
      [6, 6, "3.1.", "Hearing", 11],
    ]);
    expect([s.get("3.1.@2"), s.get("3.1.@6")]).toEqual(["CONSENT CALENDAR", "PUBLIC HEARINGS"]);
  });

  it("keeps a consent heading over a word-numbered subheading run (CONSENT AGENDA, CA Engineer)", () => {
    const s = sec([
      [1, 1, "CA", "CONSENT AGENDA", null],
      [2, 2, "CA-1", "x", 10],
      [3, 3, "CA", "Engineer", null],
      [4, 4, "CA-2", "y", 11],
    ]);
    expect([s.get("CA-1@2"), s.get("CA-2@4")]).toEqual([
      "CONSENT AGENDA",
      "CONSENT AGENDA — Engineer",
    ]);
  });
});

describe("a decided heading of a later session stands (North Richland Hills TX, post-merge dry run)", () => {
  // Event with a work session ("B. FUTURE AGENDA ITEMS") and a regular meeting whose consent
  // heading records the block's vote ("B. CONSIDER APPROVAL OF CONSENT AGENDA ITEMS", passed).
  const rows: [number, number, string, string, number | null, number | null][] = [
    [1, 1, "A.", "CALL TO ORDER", null, null],
    [2, 2, "A.1", "Planning Director Report", 10, null],
    [3, 3, "B.", "FUTURE AGENDA ITEMS", null, null],
    [4, 4, "A.", "CALL TO ORDER", null, null],
    [5, 5, "A.1", "PLEDGE", null, null],
    [6, 6, "B.", "CONSIDER APPROVAL OF CONSENT AGENDA ITEMS", null, 1],
    [7, 7, "B.1", "Approve Minutes of February 19", 11, null],
    [8, 8, "C.", "PUBLIC HEARINGS", null, null],
    [9, 9, "C.1", "Zoning case", 12, null],
  ];
  const s = new Map(
    parseLegistarItems(
      JSON.stringify(
        rows.map(([id, seq, num, title, matter, flag]) => ({
          EventItemId: id,
          EventItemAgendaSequence: seq,
          EventItemAgendaNumber: num,
          EventItemTitle: title,
          EventItemMatterId: matter,
          EventItemPassedFlag: flag,
        })),
      ),
    ).items.map((i) => [i.itemNumber, i.section]),
  );

  it("keeps B.1 under its own session's consent heading, not the work session's B.", () => {
    expect(s.get("B.1")).toBe("CONSIDER APPROVAL OF CONSENT AGENDA ITEMS");
  });
});

describe("letter-suffixed items under a numbered heading (tasks/odw-build-legistar-sections)", () => {
  // Shapes read from stored Legistar answers (seed 20261214 draw): "3. CONDUCT OF BUSINESS" over
  // "3A.", "3B."; "2. Regular Agenda" over "2A." to "2E.". The items took the running heading
  // printed above ("ZOOM WEBINAR INVITATION") or none.
  const parse = (rows: [number | null, string | null, string, number | null][]) =>
    new Map(
      parseLegistarItems(
        JSON.stringify(
          rows.map(([seq, num, title, matter], i) => ({
            EventItemId: i + 1,
            EventItemAgendaSequence: seq,
            EventItemAgendaNumber: num,
            EventItemTitle: title,
            EventItemMatterId: matter,
          })),
        ),
      ).items.map((i) => [i.itemNumber, i.section] as const),
    );

  it("takes the numbered parent's section, not the stale running heading", () => {
    const s = parse([
      [1, null, "COMMITTEE MEMBERS PLEASE TAKE NOTICE", null],
      [2, null, "ZOOM WEBINAR INVITATION", null],
      [3, "1.", "APPROVAL OF MINUTES", null],
      [4, "1A.", "Approve minutes of the committee", 11],
      [5, "3.", "CONDUCT OF BUSINESS", null],
      [6, "3A.", "Presentation from a vendor", 12],
      [7, "3B.", "Review a code chapter", 13],
      [8, "4.", "MATTERS FROM COMMITTEE / STAFF", null],
      [9, "4A.", "Receive an oral update", 14],
    ]);
    expect(s.get("1A.")).toBe("APPROVAL OF MINUTES");
    expect(s.get("3A.")).toBe("CONDUCT OF BUSINESS");
    expect(s.get("3B.")).toBe("CONDUCT OF BUSINESS");
    expect(s.get("4A.")).toBe("MATTERS FROM COMMITTEE / STAFF");
  });

  it("gives a run of 2A to 2E its heading where it had none", () => {
    const s = parse([
      [1, "1.", "Call to Order", null],
      [2, "2.", "Regular Agenda", null],
      [3, "2A.", "Conduct a presentation", 21],
      [4, "2B.", "Presentation regarding a program", 22],
      [5, "2E.", "Executive session item", 25],
      [6, "3.", "Adjourn", null],
    ]);
    expect(s.get("2A.")).toBe("Regular Agenda");
    expect(s.get("2E.")).toBe("Regular Agenda");
  });

  it("keeps the item numbers as printed", () => {
    const s = parse([
      [1, "3.", "CONDUCT OF BUSINESS", null],
      [2, "3A.", "Presentation", 12],
    ]);
    expect([...s.keys()]).toEqual(["3A."]);
  });

  it("does not take an act for the heading of its letter-suffixed rows", () => {
    const s = parse([
      [1, "2.", "Roll Call", null],
      [2, "2A.", "Introduce a guest", 31],
      [3, "3.", "Approval of Minutes", null],
      [4, "3A.", "Minutes of the last meeting", 32],
    ]);
    expect(s.get("2A.")).toBeNull();
    expect(s.get("3A.")).toBe("Approval of Minutes");
    expect(s.has("2.")).toBe(true);
    expect(s.has("3.")).toBe(false);
  });

  it("review: ALL-CAPS acts stay items next to one heading over letter rows", () => {
    const s = parse([
      [1, "1.", "CALL TO ORDER", null],
      [2, "2.", "ROLL CALL", null],
      [3, "3.", "PLEDGE OF ALLEGIANCE", null],
      [4, "4.", "PUBLIC COMMENT", null],
      [5, "5.", "CONDUCT OF BUSINESS", null],
      [6, "5A.", "Item of business", 9],
      [7, "6.", "ADJOURNMENT", null],
    ]);
    expect([...s.keys()]).toEqual(["1.", "2.", "3.", "4.", "5A.", "6."]);
    expect(s.get("5A.")).toBe("CONDUCT OF BUSINESS");
  });

  it("review: a row that records a result is never a heading over letter rows", () => {
    const rows = [
      [1, "4.", "Consent Agenda", null, 1],
      [2, "4A.", "First consent item", 41, 1],
      [3, "4B.", "Second consent item", 42, 1],
    ] as const;
    const out = parseLegistarItems(
      JSON.stringify(
        rows.map(([seq, num, title, matter, flag], i) => ({
          EventItemId: i + 1,
          EventItemAgendaSequence: seq,
          EventItemAgendaNumber: num,
          EventItemTitle: title,
          EventItemMatterId: matter,
          EventItemPassedFlag: flag,
        })),
      ),
    );
    expect(out.items.map((i) => i.itemNumber)).toEqual(["4.", "4A.", "4B."]);
    expect(out.items[0]!.outcome).toBe("passed");
  });

  it("review: a sentence-like row with no matter over a letter row stays an item", () => {
    const s = parse([
      [1, "10.", "Discussion of park fees for the coming year.", null],
      [2, "10a.", "Resolution on park fees", 51],
      [3, "11.", "Adjourn", null],
    ]);
    expect([...s.keys()]).toEqual(["10.", "10a.", "11."]);
  });

  it("leaves a lone numbered act with no letter children an item, and 1A of another run alone", () => {
    const s = parse([
      [1, "1.", "Call to Order", null],
      [2, "2.", "Roll Call", null],
    ]);
    expect([...s.keys()]).toEqual(["1.", "2."]);
  });
});

describe("an item with many attachments (tasks/odw-build-legistar-sections)", () => {
  it("keeps all 61 attachments of one matter, not the first 40", () => {
    const parsed = parseLegistarItems(
      JSON.stringify([
        {
          EventItemId: 1,
          EventItemAgendaSequence: 1,
          EventItemAgendaNumber: "1.",
          EventItemTitle: "Budget packet",
          EventItemMatterId: 5,
          EventItemMatterAttachments: Array.from({ length: 61 }, (_, k) => ({
            MatterAttachmentId: 1000 + k,
            MatterAttachmentName: `File ${k}`,
            MatterAttachmentHyperlink: `https://example.org/f/${k}.pdf`,
          })),
        },
      ]),
    );
    expect(parsed.items[0]!.attachments).toHaveLength(61);
  });

  it("still stops at the cap", () => {
    const parsed = parseLegistarItems(
      JSON.stringify([
        {
          EventItemId: 1,
          EventItemAgendaSequence: 1,
          EventItemAgendaNumber: "1.",
          EventItemTitle: "Huge packet",
          EventItemMatterId: 5,
          EventItemMatterAttachments: Array.from({ length: MAX_ITEM_ATTACHMENTS + 30 }, (_, k) => ({
            MatterAttachmentId: 1000 + k,
            MatterAttachmentName: `File ${k}`,
            MatterAttachmentHyperlink: `https://example.org/f/${k}.pdf`,
          })),
        },
      ]),
    );
    expect(parsed.items[0]!.attachments).toHaveLength(MAX_ITEM_ATTACHMENTS);
  });
});

describe("Legistar headings, part 2 (tasks/odw-v-legistar-headings-2)", () => {
  // Shapes read from the stored answers behind the 2026-12-21 re-check's failures
  // (docs/audits/accuracy-recheck-2026-12-21); titles and names here are placeholders.
  type R = {
    id: number;
    seq: number | null;
    num?: string | null;
    title: string;
    matter?: number | null;
    flag?: number | null;
    minutes?: number | null;
  };
  const parse = (rows: R[]) =>
    parseLegistarItems(
      JSON.stringify(
        rows.map((r) => ({
          EventItemId: r.id,
          EventItemAgendaSequence: r.seq,
          EventItemMinutesSequence: r.minutes ?? null,
          EventItemAgendaNumber: r.num ?? null,
          EventItemTitle: r.title,
          EventItemMatterId: r.matter ?? null,
          EventItemPassedFlag: r.flag ?? null,
        })),
      ),
    ).items;
  const byId = (rows: R[]) =>
    new Map(parse(rows).map((i) => [Number(i.vendorItemId), [i.itemNumber, i.section]]));

  describe("1. running headings that another heading has closed", () => {
    it("ends an unnumbered heading at the next top-level numbered heading (Ledyard CT)", () => {
      const s = byId([
        { id: 1, seq: 1, title: "In-Person: Council Chambers Town Hall Annex Remote: see below" },
        { id: 2, seq: 2, num: "IX.", title: "COMMUNICATIONS" },
        { id: 3, seq: 3, title: "Correspondence list", matter: 10 },
        { id: 4, seq: 4, num: "X.", title: "PREPARATIONS FOR FISCAL YEAR 2027/2028 BUDGET UPDATE" },
        { id: 5, seq: 5, num: ".", title: "Discussion of the budget plan", matter: 11 },
        { id: 6, seq: 6, num: "XI.", title: "ADJOURNMENT" },
      ]);
      expect(s.get(3)![1]).toBe("COMMUNICATIONS");
      expect(s.get(5)![1]).toBe("PREPARATIONS FOR FISCAL YEAR 2027/2028 BUDGET UPDATE");
    });

    it("does not take an attendance notice for a heading (Mat-Su AK)", () => {
      const s = byId([
        {
          id: 1,
          seq: 1,
          title: "WAYS TO PARTICIPATE IN THE ASSEMBLY MEETING IF YOU CANNOT ATTEND IN PERSON:",
        },
        { id: 2, seq: 2, num: "I.", title: "CALL TO ORDER" },
        { id: 3, seq: 3, num: "II.", title: "NEW BUSINESS" },
        {
          id: 4,
          seq: 4,
          num: "A.",
          title: "INTRODUCTIONS (For Public Hearing 10/20/26, Assembly Chambers)",
        },
        { id: 5, seq: 5, title: "An Ordinance appropriating funds", matter: 10 },
        { id: 6, seq: 6, num: "B.", title: "MAYORAL NOMINATIONS" },
        { id: 7, seq: 7, num: "III.", title: "ADJOURNMENT" },
      ]);
      expect(s.get(5)![1]).toBe("INTRODUCTIONS (For Public Hearing 10/20/26, Assembly Chambers)");
    });

    it("heads items with an 'Item # n-m' range row (Riverside CA)", () => {
      const s = byId([
        { id: 1, seq: 1, title: "COMMUNICATIONS" },
        { id: 2, seq: 2, num: "3", title: "City Manager updates", matter: 10 },
        { id: 3, seq: 3, title: "PRESENTATIONS - Item # 4-5" },
        { id: 4, seq: 4, num: "4", title: "Department overview", matter: 11 },
        { id: 5, seq: 5, num: "5", title: "Handbook update", matter: 12 },
        { id: 6, seq: 6, title: "3 P.M." },
        { id: 7, seq: 7, title: "PUBLIC HEARING - Item # 6" },
        { id: 8, seq: 8, num: "6", title: "Urgency ordinance", matter: 13 },
        { id: 9, seq: 9, title: "CLOSED SESSIONS - Item # 7-8" },
        { id: 10, seq: 10, num: "7", title: "Conference with counsel", matter: 14 },
      ]);
      expect([s.get(2)![1], s.get(4)![1], s.get(8)![1], s.get(10)![1]]).toEqual([
        "COMMUNICATIONS",
        "PRESENTATIONS - Item # 4-5",
        "PUBLIC HEARING - Item # 6",
        "CLOSED SESSIONS - Item # 7-8",
      ]);
    });

    it("gives a minutes-only row the heading of its minutes neighbour (Newark NJ)", () => {
      const s = byId([
        { id: 1, seq: 1, minutes: 1, num: "7.", title: "RESOLUTIONS" },
        {
          id: 2,
          seq: 2,
          minutes: 2,
          num: "7-a",
          title: "Dept: Administration",
          matter: 10,
          flag: 1,
        },
        { id: 3, seq: 3, minutes: 3, num: "8.", title: "COMMUNICATIONS" },
        { id: 4, seq: 4, minutes: 4, num: "8-a", title: "An ordinance", matter: 11, flag: 1 },
        { id: 5, seq: 5, minutes: 5, title: "MOTIONS" },
        {
          id: 6,
          seq: null,
          minutes: 6,
          num: "7Ma",
          title: "A motion requesting a study",
          matter: 12,
          flag: 1,
        },
        {
          id: 7,
          seq: null,
          minutes: 7,
          num: "7Mb",
          title: "A motion of thanks",
          matter: 13,
          flag: 1,
        },
        { id: 8, seq: 6, minutes: 8, num: "12.", title: "ADJOURNMENT", flag: 1 },
      ]);
      expect([s.get(6)![1], s.get(7)![1]]).toEqual(["MOTIONS", "MOTIONS"]);
      expect(s.get(2)![1]).toBe("RESOLUTIONS");
    });
  });

  describe("2. office and person labels", () => {
    it("reads an office label with a number as a heading (Harris Co TX)", () => {
      const s = byId([
        { id: 1, seq: 1, title: "County Judge" },
        { id: 2, seq: 2, num: "466.", title: "Request for approval A", matter: 10 },
        { id: 3, seq: 3, title: "Commissioner, Precinct 4" },
        { id: 4, seq: 4, num: "469.", title: "Request for approval B", matter: 11 },
        { id: 5, seq: 5, title: "Precinct 2 Commissioner" },
        { id: 6, seq: 6, num: "470.", title: "Request for approval C", matter: 12 },
      ]);
      expect([s.get(2)![1], s.get(4)![1], s.get(6)![1]]).toEqual([
        "County Judge",
        "Commissioner, Precinct 4",
        "Precinct 2 Commissioner",
      ]);
    });

    it("does not take a person's label for a heading (Fresno Co CA, Westchester Co NY)", () => {
      const s = byId([
        { id: 1, seq: 1, title: "Board of Supervisors" },
        { id: 2, seq: 2, num: "4.", title: "Retirement plaque", matter: 10 },
        { id: 3, seq: 3, title: "Chairman Doe" },
        { id: 4, seq: 4, num: "5.", title: "Resolution of intention", matter: 11 },
        { id: 5, seq: 5, title: "Supervisor Roe and Supervisor Poe" },
        { id: 6, seq: 6, num: "6.", title: "Certificates", matter: 12 },
        { id: 7, seq: 7, title: "Acquisition & Contract." },
        { id: 9, seq: 9, num: "7.", title: "Agreement", matter: 13 },
      ]);
      expect([s.get(4)![1], s.get(6)![1], s.get(9)![1]]).toEqual([
        "Board of Supervisors",
        "Board of Supervisors",
        "Acquisition & Contract.",
      ]);
    });

    it("keeps a numbered heading that names a person (Hernando Co FL 'L. CHAIRMAN ...')", () => {
      const s = byId([
        { id: 1, seq: 1, num: "K.", title: "PUBLIC WORKS DIRECTOR" },
        { id: 2, seq: 2, num: "1.", title: "Deed", matter: 10 },
        { id: 3, seq: 3, num: "L.", title: "CHAIRMAN DOE" },
        { id: 4, seq: 4, title: "Discussion", matter: 11 },
      ]);
      expect(s.get(4)![1]).toBe("CHAIRMAN DOE");
    });
  });

  describe("3. the nearest label under a numbered section", () => {
    it("files consent items under their department label (Contra Costa CA, Napa CA)", () => {
      const s = byId([
        { id: 1, seq: 1, num: "9.", title: "CONSENT CALENDAR" },
        { id: 2, seq: 2, title: "Airport" },
        { id: 3, seq: 3, num: "C.1", title: "Lease", matter: 10 },
        { id: 4, seq: 4, num: "C.2", title: "Grant", matter: 11 },
        { id: 5, seq: 5, title: "page break" },
        { id: 6, seq: 6, title: "Sheriff" },
        { id: 7, seq: 7, num: "C.3", title: "Contract", matter: 12 },
        { id: 8, seq: 8, num: "10.", title: "ADJOURN" },
      ]);
      expect([s.get(3)![1], s.get(4)![1], s.get(7)![1]]).toEqual([
        "CONSENT CALENDAR — Airport",
        "CONSENT CALENDAR — Airport",
        "CONSENT CALENDAR — Sheriff",
      ]);
    });

    it("files restarted letters under their label (Kane Co IL)", () => {
      const s = byId([
        { id: 1, seq: 1, num: "10.", title: "Preliminary County Board Agenda:" },
        { id: 2, seq: 2, title: "Agriculture" },
        { id: 3, seq: 3, num: "A.", title: "Deed", matter: 10 },
        { id: 4, seq: 4, title: "Energy/Environmental" },
        { id: 5, seq: 5, num: "A.", title: "Advertising", matter: 11 },
        { id: 6, seq: 6, num: "B.", title: "Agreement", matter: 12 },
        { id: 7, seq: 7, num: "11.", title: "Executive Session" },
      ]);
      expect([s.get(3), s.get(6)]).toEqual([
        ["10.A", "Preliminary County Board Agenda: — Agriculture"],
        ["10.B", "Preliminary County Board Agenda: — Energy/Environmental"],
      ]);
    });

    it("files running numbers under a committee label in capitals (West Allis WI)", () => {
      const s = byId([
        { id: 1, seq: 1, num: "N.", title: "NEW AND PREVIOUS MATTERS" },
        { id: 2, seq: 2, title: "ADMINISTRATION COMMITTEE" },
        { id: 3, seq: 3, title: "PUBLIC WORKS COMMITTEE" },
        { id: 4, seq: 4, num: "49.", title: "Ordinance", matter: 10 },
        { id: 5, seq: 5, title: "ECONOMIC DEVELOPMENT COMMITTEE" },
        { id: 6, seq: 6, num: "54.", title: "Resolution", matter: 11 },
        { id: 7, seq: 7, num: "O.", title: "ADJOURNMENT" },
      ]);
      expect([s.get(4)![1], s.get(6)![1]]).toEqual([
        "NEW AND PREVIOUS MATTERS — PUBLIC WORKS COMMITTEE",
        "NEW AND PREVIOUS MATTERS — ECONOMIC DEVELOPMENT COMMITTEE",
      ]);
    });

    it("does not take a single note row under a section for a label", () => {
      const s = byId([
        { id: 1, seq: 1, num: "5.", title: "PUBLIC HEARINGS" },
        { id: 2, seq: 2, num: "A.", title: "Rezoning", matter: 10 },
        { id: 3, seq: 3, title: "Close Public Hearing" },
        { id: 4, seq: 4, num: "B.", title: "Variance", matter: 11 },
        { id: 5, seq: 5, num: "6.", title: "ADJOURNMENT" },
      ]);
      expect([s.get(2)![1], s.get(4)![1]]).toEqual(["PUBLIC HEARINGS", "PUBLIC HEARINGS"]);
    });
  });

  describe("4. rows under an opening act whose numbering resumes", () => {
    it("files letters under '3. INVOCATION' and keeps them items (Deltona FL)", () => {
      const s = byId([
        { id: 1, seq: 1, num: "1.", title: "CALL TO ORDER:" },
        { id: 2, seq: 2, num: "2.", title: "ROLL CALL:" },
        { id: 3, seq: 3, num: "3.", title: "INVOCATION AND PLEDGE TO THE FLAG:" },
        { id: 4, seq: 4, num: "A.", title: "Invocation presented", matter: 10 },
        { id: 5, seq: 5, num: "4.", title: "ADDITIONS AND DELETIONS:" },
      ]);
      expect(s.get(4)).toEqual(["3.A", "INVOCATION AND PLEDGE TO THE FLAG:"]);
    });

    it("files acts under 'I. Call to Order' and keeps them items (Rutherford Co NC)", () => {
      const s = byId([
        { id: 1, seq: 1, num: "I.", title: "Call To Order" },
        { id: 2, seq: 2, num: "A.", title: "Pledge of Allegiance" },
        { id: 3, seq: 3, num: "B.", title: "Agenda Approval", flag: 1 },
        { id: 4, seq: 4, num: "II.", title: "Public Comments" },
        { id: 5, seq: 5, num: "III.", title: "Adjourn", flag: 1 },
      ]);
      expect(s.get(2)).toEqual(["I.A", "Call To Order"]);
      expect(s.get(3)).toEqual(["I.B", "Call To Order"]);
      expect(s.has(1)).toBe(false);
    });

    it("leaves an act alone when a heading is printed between it and the letters (Vicksburg MS)", () => {
      const s = byId([
        { id: 1, seq: 1, num: "4.", title: "Adopt Agenda", flag: 1 },
        { id: 2, seq: 2, title: "Routine Agenda:" },
        { id: 3, seq: 3, num: "A.", title: "Claims", matter: 10 },
        { id: 4, seq: 4, num: "5.", title: "Adjourn" },
      ]);
      expect(s.get(3)).toEqual(["A.", "Routine Agenda:"]);
    });

    it("files numbers under a lettered heading with a parenthetical (Mat-Su 'A. AGENCY REPORTS (...)')", () => {
      const s = byId([
        { id: 1, seq: 1, num: "VI.", title: "REPORTS/CORRESPONDENCE" },
        {
          id: 2,
          seq: 2,
          num: "A.",
          title: "AGENCY REPORTS (MSB 2.12.082; Seven minutes per person)",
        },
        { id: 3, seq: 3, num: "1.", title: "Reports From Cities" },
        { id: 4, seq: 4, num: "2.", title: "School District" },
        { id: 5, seq: 5, num: "B.", title: "COMMITTEE REPORTS" },
        { id: 6, seq: 6, num: "1.", title: "Joint Committees" },
        { id: 7, seq: 7, num: "VII.", title: "ADJOURNMENT" },
      ]);
      expect(s.get(3)).toEqual(["A.1", "AGENCY REPORTS (MSB 2.12.082; Seven minutes per person)"]);
    });
  });

  describe("5. numbers that run on across lettered headings", () => {
    it("keeps the printed numbers (Newport Beach CA)", () => {
      const s = byId([
        { id: 20, seq: 0, num: "I.", title: "CALL MEETING TO ORDER" },
        { id: 21, seq: 0.5, num: "II.", title: "ROLL CALL" },
        { id: 1, seq: 1, num: "V.", title: "CONSENT CALENDAR" },
        { id: 2, seq: 2, num: "A.", title: "Consent Calendar Items" },
        { id: 3, seq: 3, num: "1.", title: "Minutes", matter: 10 },
        { id: 4, seq: 4, num: "2.", title: "Financial Report", matter: 11 },
        { id: 5, seq: 5, num: "VI.", title: "CURRENT BUSINESS" },
        { id: 6, seq: 6, num: "A.", title: "Items for Review and Possible Action" },
        { id: 7, seq: 7, num: "3.", title: "Art placement", matter: 12 },
        { id: 8, seq: 8, num: "B.", title: "Monthly Reports" },
        { id: 9, seq: 9, num: "4.", title: "Subcommittee", matter: 13 },
        { id: 10, seq: 10, num: "5.", title: "Liaison", matter: 14 },
        { id: 11, seq: 11, num: "VII.", title: "ADJOURNMENT" },
      ]);
      expect([s.get(3), s.get(7), s.get(10)]).toEqual([
        ["1.", "Consent Calendar Items"],
        ["3.", "Items for Review and Possible Action"],
        ["5.", "Monthly Reports"],
      ]);
    });
  });

  describe("over-matches the review found (none of these is a label, notice or heading change)", () => {
    it("a lettered section heading is not a person ('B. Resolutions'), nor a titled election", () => {
      const s = byId([
        { id: 1, seq: 1, title: "B. Resolutions" },
        { id: 2, seq: 2, title: "Resolution one", matter: 10 },
        { id: 3, seq: 3, title: "C. Ordinances" },
        { id: 4, seq: 4, title: "Ordinance one", matter: 11 },
        { id: 5, seq: 5, title: "NEW BUSINESS" },
        { id: 6, seq: 6, title: "Vice Chair Election" },
        { id: 7, seq: 7, title: "Elect a vice chair", matter: 12 },
      ]);
      expect(s.get(2)![1]).toBe("B. Resolutions");
      expect(s.get(4)![1]).toBe("C. Ordinances");
      expect(s.get(7)![1]).toBe("Vice Chair Election");
    });

    it("a person label with a non-ASCII name heads nothing, as an ASCII one", () => {
      const s = byId([
        { id: 1, seq: 1, title: "Board of Supervisors" },
        { id: 2, seq: 2, title: "Supervisor Pe\u00f1a" },
        { id: 3, seq: 3, title: "Proclaim a day", matter: 10 },
      ]);
      expect(s.get(3)![1]).toBe("Board of Supervisors");
    });

    it("a name ending in a period is a heading (Windham ME: 'New Business.')", () => {
      const s = byId([
        { id: 1, seq: 1, num: "I.", title: "Roll Call of Members." },
        { id: 2, seq: 2, num: "II.", title: "New Business." },
        { id: 3, seq: 3, title: "Approve the contract", matter: 10 },
      ]);
      expect(s.get(3)![1]).toBe("New Business.");
    });

    it("a heading above the sections ends at a capitals section or the call to order", () => {
      const s = byId([
        { id: 1, seq: 1, title: "PRESENTATIONS" },
        { id: 2, seq: 2, title: "\u2022 Recognition of a retiring judge" },
        { id: 3, seq: 3, num: "I.", title: "MOTION CONSENT AGENDA" },
        { id: 4, seq: 4, num: "A.", title: "Approve the minutes", matter: 10 },
        { id: 5, seq: 5, num: "II.", title: "ADJOURN" },
      ]);
      expect(String(s.get(4)?.[1])).not.toMatch(/Recognition|PRESENTATIONS/);
      const t = byId([
        { id: 1, seq: 1, title: "Joint Meeting with the Council" },
        { id: 2, seq: 2, num: "A.", title: "Call To Order" },
        { id: 3, seq: 3, num: "B.", title: "Consideration of Minutes" },
        { id: 4, seq: 4, title: "MINUTES OF THE MEETING", matter: 10 },
      ]);
      expect(t.get(4)![1]).not.toBe("Joint Meeting with the Council");
    });

    it("lettered rows with no matter stay under the unnumbered heading they start under", () => {
      const s = byId([
        { id: 1, seq: 1, title: "PROCLAMATIONS" },
        { id: 2, seq: 2, num: "A.", title: "Proclamation one" },
        { id: 3, seq: 3, num: "B.", title: "Proclamation two" },
        { id: 4, seq: 4, title: "CONSENT AGENDA" },
        { id: 5, seq: 5, title: "Approve the contract", matter: 10 },
      ]);
      expect(s.get(2)).toEqual(["A.", "PROCLAMATIONS"]);
      expect(s.get(3)).toEqual(["B.", "PROCLAMATIONS"]);
      expect(s.get(5)![1]).toBe("CONSENT AGENDA");
    });

    it("a numbered document reference in capitals is an item, not a heading", () => {
      const s = byId([
        { id: 1, seq: 1, num: "1.", title: "ORDINANCE NO. 2026-15 FIRST READING" },
        { id: 2, seq: 2, title: "Staff memo", matter: 10 },
        { id: 3, seq: 3, num: "2.", title: "Adjourn" },
      ]);
      expect(s.get(1)?.[0]).toBe("1.");
    });

    it("a note naming one item, and a short note ending in a period, are not headings", () => {
      const s = byId([
        { id: 1, seq: 1, title: "PUBLIC HEARINGS" },
        { id: 2, seq: 2, title: "Close Public Hearing - Item 8" },
        { id: 3, seq: 3, title: "Hearing one", matter: 10 },
        { id: 4, seq: 4, title: "CONSENT AGENDA" },
        { id: 5, seq: 5, title: "Item Withdrawn." },
        { id: 6, seq: 6, title: "Approve the contract", matter: 11 },
      ]);
      expect(s.get(3)![1]).toBe("PUBLIC HEARINGS");
      expect(s.get(6)![1]).toBe("CONSENT AGENDA");
    });

    it("'PUBLIC PARTICIPATION' is a heading, not an attendance notice", () => {
      const s = byId([
        { id: 1, seq: 1, title: "CONSENT AGENDA" },
        { id: 2, seq: 2, title: "Approve the contract", matter: 10 },
        { id: 3, seq: 3, title: "PUBLIC PARTICIPATION" },
        { id: 4, seq: 4, title: "Speaker request", matter: 11 },
      ]);
      expect(s.get(4)![1]).toBe("PUBLIC PARTICIPATION");
    });

    it("the steps of a hearing are not labels under its section", () => {
      const s = byId([
        { id: 1, seq: 1, num: "7.", title: "PUBLIC HEARINGS" },
        { id: 2, seq: 2, title: "Staff Presentation" },
        { id: 3, seq: 3, num: "7.1", title: "Hearing one", matter: 10 },
        { id: 4, seq: 4, title: "Public Testimony" },
        { id: 5, seq: 5, num: "7.2", title: "Hearing two", matter: 11 },
        { id: 6, seq: 6, num: "7.3", title: "Hearing three", matter: 12 },
      ]);
      expect(s.get(3)![1]).toBe("PUBLIC HEARINGS");
      expect(s.get(5)![1]).toBe("PUBLIC HEARINGS");
    });
  });

  describe("over-matches and under-matches the second review found", () => {
    it("a heading above the sections ends at a later section named as one", () => {
      const s = byId([
        { id: 1, seq: 1, title: "PROCLAMATIONS" },
        { id: 2, seq: 2, num: "A.", title: "Proclamation one" },
        { id: 3, seq: 3, num: "B.", title: "Proclamation two" },
        { id: 4, seq: 4, num: "C.", title: "Approval of Minutes" },
        { id: 5, seq: 5, title: "Minutes of the last meeting", matter: 10 },
        { id: 6, seq: 6, num: "D.", title: "Unfinished Business" },
        { id: 7, seq: 7, title: "Ordinance amending a chapter", matter: 11 },
        { id: 8, seq: 8, num: "E.", title: "Staff Update on Road Program" },
        { id: 9, seq: 9, num: "F.", title: "Adjournment" },
      ]);
      expect(s.get(2)![1]).toBe("PROCLAMATIONS");
      expect(s.get(8)?.[1] ?? null).not.toBe("PROCLAMATIONS");
    });

    it("a surname ending in -ings is a person; singular section words are not", () => {
      const s = byId([
        { id: 1, seq: 1, title: "DEPARTMENT ITEMS" },
        { id: 2, seq: 2, title: "Supervisor Jennings" },
        { id: 3, seq: 3, title: "Matter one", matter: 10 },
        { id: 4, seq: 4, title: "NEW BUSINESS" },
        { id: 5, seq: 5, title: "B. Resolution" },
        { id: 6, seq: 6, title: "Matter two", matter: 11 },
        { id: 7, seq: 7, title: "D. Appeals" },
        { id: 8, seq: 8, title: "Matter three", matter: 12 },
      ]);
      expect(s.get(3)![1]).toBe("DEPARTMENT ITEMS");
      expect(s.get(6)![1]).toBe("B. Resolution");
      expect(s.get(8)![1]).toBe("D. Appeals");
    });

    it("a numbered document reference in capitals is an item whatever its digits", () => {
      for (const title of [
        "ORDINANCE NO. 15 FIRST READING",
        "RESOLUTION 2026.15 APPROVING BUDGET",
      ]) {
        const s = byId([
          { id: 1, seq: 1, num: "1.", title: "CALL TO ORDER" },
          { id: 2, seq: 2, num: "2.", title },
          { id: 3, seq: 3, title: "Staff memo", matter: 10 },
        ]);
        expect(s.get(2)?.[0]).toBe("2.");
      }
    });

    it("a bare 'Discussion' is a label; 'Staff Presentation' is not", () => {
      const s = byId([
        { id: 1, seq: 1, num: "1.", title: "CALL TO ORDER" },
        { id: 2, seq: 2, num: "2.", title: "NEW BUSINESS" },
        { id: 3, seq: 3, title: "Action" },
        { id: 4, seq: 4, num: "2.a", title: "Matter one", matter: 10 },
        { id: 5, seq: 5, title: "Information" },
        { id: 6, seq: 6, num: "2.b", title: "Matter two", matter: 11 },
        { id: 7, seq: 7, title: "Discussion" },
        { id: 8, seq: 8, num: "2.c", title: "Matter three", matter: 12 },
      ]);
      expect(s.get(8)![1]).toBe("NEW BUSINESS — Discussion");
    });

    it("a mixed-case heading with its item span, and 'Closed Session.', are headings", () => {
      const s = byId([
        { id: 1, seq: 1, title: "Consent Calendar - Items 1-3" },
        { id: 2, seq: 2, title: "Matter one", matter: 10 },
        { id: 3, seq: 3, title: "Old Business." },
        { id: 4, seq: 4, title: "Matter two", matter: 11 },
        { id: 5, seq: 5, title: "Closed Session." },
        { id: 6, seq: 6, title: "Matter three", matter: 12 },
        { id: 7, seq: 7, title: "Discussion on Item 5" },
        { id: 8, seq: 8, title: "Matter four", matter: 13 },
      ]);
      expect(s.get(2)![1]).toBe("Consent Calendar - Items 1-3");
      expect(s.get(6)![1]).toBe("Closed Session.");
      expect(s.get(8)![1]).toBe("Closed Session.");
    });
  });
});

describe("Legistar headings, part 3 (tasks/odw-v-legistar-headings-3)", () => {
  // Shapes read from stored answers; every title is a placeholder.
  type Row = [
    seq: number,
    num: string | null,
    title: string,
    matter?: number | undefined,
    flag?: number,
  ];
  const read = (rows: Row[]) =>
    new Map(
      parseLegistarItems(
        JSON.stringify(
          rows.map(([seq, num, title, matter, flag]) => ({
            EventItemId: seq,
            EventItemAgendaSequence: seq,
            EventItemAgendaNumber: num,
            EventItemTitle: title,
            EventItemMatterId: matter ?? null,
            EventItemPassedFlag: flag ?? null,
          })),
        ),
      ).items.map((i) => [i.sequence, i.section]),
    );
  const dashes = "-".repeat(40);

  describe("1. an end marker ends the department printed above it (Kane Co IL)", () => {
    const board = (marker: string): Row[] => [
      [1, "10.", "New Business"],
      [2, "11.", "Preliminary Board Agenda:"],
      [3, null, `${dashes} CONSENT AGENDA ${dashes}`],
      [4, null, "Finance"],
      [5, "A.", "matter one", 10, 1],
      [6, null, "Transportation"],
      [7, "A.", "matter two", 11, 1],
      [8, null, marker],
      [9, "A.", "matter three", 12, 1],
      [10, "B.", "matter four", 13, 1],
      [11, "12.", "Committee Reports"],
    ];

    it("gives the rows after it the numbered heading", () => {
      const s = read(board(`${dashes}END OF CONSENT AGENDA ${dashes}`));
      expect(s.get(5)).toBe("Preliminary Board Agenda: — Finance");
      expect(s.get(7)).toBe("Preliminary Board Agenda: — Transportation");
      expect(s.get(9)).toBe("Preliminary Board Agenda:");
      expect(s.get(10)).toBe("Preliminary Board Agenda:");
    });

    it("reads a marker that names the department itself", () => {
      expect(read(board("End of Transportation")).get(9)).toBe("Preliminary Board Agenda:");
    });

    it("a label printed after the marker heads its own rows", () => {
      const rows = board("END CONSENT AGENDA");
      rows.splice(8, 1, [9, null, "Public Works"]);
      expect(read(rows).get(10)).toBe("Preliminary Board Agenda: — Public Works");
    });
  });

  describe("2. a timed row that says the open heading again goes on with it", () => {
    it("keeps the heading for the matter under it (Charlotte Co FL)", () => {
      const s = read([
        [1, null, "REGULAR AGENDA"],
        [2, "S.", "Regular Agenda"],
        [3, "1.", "matter one", 10],
        [4, null, "PUBLIC HEARING AGENDA"],
        [5, "T.", "10:00 A.M. Public Hearing or soon thereafter, as the agenda allows."],
        [6, "1.", "matter two", 11],
        [7, null, "PRESENTATION AGENDA"],
        [8, "U.", "10:00 A.M. Presentation or soon thereafter, as the agenda allows."],
        [9, "AA.", "Administrator Comments"],
      ]);
      expect(s.get(6)).toBe("PUBLIC HEARING AGENDA");
      expect(s.get(5)).toBe("PUBLIC HEARING AGENDA");
      expect(s.get(8)).toBe("PRESENTATION AGENDA");
      expect(s.get(9)).toBeNull();
    });

    it("finds the heading again after an opening act (Ashe Co NC)", () => {
      const s = read([
        [1, null, "PUBLIC HEARING"],
        [2, "I.", "6:00 PM - Meeting Called to Order"],
        [3, "II.", "Pledge of Allegiance/Opening Prayer"],
        [4, "III.", "6:05 PM Public Hearing on the Proposed Budget"],
        [5, "IV.", "Closing remarks"],
        [6, "X.", "Adjournment", undefined, 1],
      ]);
      expect(s.get(4)).toBe("PUBLIC HEARING");
      expect(s.get(5)).toBeNull();
      expect(s.get(6)).toBeNull();
    });

    it("does not go back to a heading another section has closed", () => {
      const s = read([
        [1, null, "PUBLIC HEARING"],
        [2, "I.", "CALL TO ORDER"],
        [3, "II.", "NEW BUSINESS"],
        [4, "III.", "6:05 PM Public Hearing on the Proposed Budget"],
      ]);
      expect(s.get(4)).toBeNull();
    });

    it("never goes back to a meeting's or a body's title", () => {
      const s = read([
        [1, null, "REGULAR MEETING"],
        [2, "A.", "6:00 PM Regular Meeting - Call to Order"],
        [3, "1.", "matter one", 10],
        [4, "B.", "NEW BUSINESS"],
        [5, "1.", "matter two", 11],
      ]);
      expect(s.get(2)).toBeNull();
      expect(s.get(3)).toBeNull();
      const t = read([
        [1, null, "BOARD OF COMMISSIONERS"],
        [2, "I.", "Call to Order"],
        [3, "II.", "9:00 AM Board of Commissioners Proclamation"],
        [4, "1.", "matter one", 10],
      ]);
      expect(t.get(3)).toBeNull();
      expect(t.get(4)).toBeNull();
    });

    it.each(["END OF PUBLIC HEARING", "No Public Hearings"])(
      "does not go back past '%s'",
      (end) => {
        const s = read([
          [1, null, "PUBLIC HEARING"],
          [2, "I.", "CALL TO ORDER"],
          [3, null, end],
          [4, "II.", "6:05 PM Public Hearing on the Proposed Budget"],
          [5, "III.", "ADJOURNMENT"],
        ]);
        expect(s.get(4)).toBeNull();
      },
    );

    it("a timed row about something else still ends the heading", () => {
      const s = read([
        [1, "A.", "CALL TO ORDER"],
        [2, null, "PUBLIC HEARING AGENDA"],
        [3, "B.", "10:00 A.M. Budget workshop"],
        [4, "1.", "matter one", 10],
      ]);
      expect(s.get(4)).not.toBe("PUBLIC HEARING AGENDA");
    });
  });

  describe("5. a voted item under a numbered heading is an item, not a heading (Arapahoe Co CO)", () => {
    it("gives the file under it the numbered heading", () => {
      const s = read([
        [1, "4.", "COMMENTS"],
        [2, "5.", "GENERAL BUSINESS ITEMS"],
        [3, "5.a", "Adoption of Board Bylaws", undefined, 1],
        [4, null, "Board Bylaws", 10],
        [5, "6.", "STUDY SESSION"],
        [6, "6.a", "System update"],
      ]);
      expect(s.get(3)).toBe("GENERAL BUSINESS ITEMS");
      expect(s.get(4)).toBe("GENERAL BUSINESS ITEMS");
    });

    it.each(["Resolutions", "ORDINANCES", "Second Reading", "Contracts and Agreements"])(
      "a voted '%s' over its matters still heads them",
      (group) => {
        for (const files of [1, 2]) {
          const s = read([
            [1, "5.", "NEW BUSINESS"],
            [2, "5.a", group, undefined, 1],
            [3, null, "Contract with the vendor", 10],
            ...(files === 2 ? [[4, null, "Second matter", 11] as Row] : []),
            [5, "5.b", "Other matter", 12],
            [6, "6.", "REPORTS"],
          ]);
          expect(s.get(3)).toBe(group);
          if (files === 2) expect(s.get(4)).toBe(group);
        }
      },
    );

    it("a voted row that names a group, or has no heading above it, still heads", () => {
      const s = read([
        [1, "5.", "BUSINESS"],
        [2, "5.a", "Consent Agenda", undefined, 1],
        [3, null, "matter one", 10],
        [4, "5.b", "Approval of Minutes", undefined, 1],
        [5, null, "minutes file", 11],
        [6, "6.", "REPORTS"],
        [7, "6.a", "System update"],
      ]);
      expect(s.get(3)).toBe("Consent Agenda");
      expect(s.get(5)).toBe("Approval of Minutes");
      const t = read([
        [1, "III.", "Resolutions", undefined, 1],
        [2, null, "matter one", 10],
      ]);
      expect(t.get(2)).toBe("Resolutions");
    });
  });
});

describe("Legistar headings, part 4 (tasks/odw-v-legistar-check-3)", () => {
  // Shapes read from stored answers; every title is a placeholder.
  interface Cell {
    /** Agenda place; null for a minutes-only row. */
    seq: number | null;
    num?: string | null;
    title: string;
    matter?: number | undefined;
    flag?: number | undefined;
    minutes?: number;
  }
  const parse = (rows: Cell[]) =>
    parseLegistarItems(
      JSON.stringify(
        rows.map((r, i) => ({
          EventItemId: i + 1,
          EventItemAgendaSequence: r.seq,
          EventItemMinutesSequence: r.minutes ?? r.seq,
          EventItemAgendaNumber: r.num ?? null,
          EventItemTitle: r.title,
          EventItemMatterId: r.matter ?? null,
          EventItemPassedFlag: r.flag ?? null,
        })),
      ),
    ).items;
  /** Rows in agenda order: [number, title, matter?, flag?]. */
  const agenda = (rows: [string | null, string, (number | undefined)?, number?][]) =>
    parse(rows.map(([num, title, matter, flag], i) => ({ seq: i + 1, num, title, matter, flag })));
  const bySection = (items: ReturnType<typeof parse>) =>
    Object.fromEntries(items.map((i) => [i.title, i.section]));

  describe("1. an unnumbered heading that records a vote heads its items", () => {
    it("when it prints the numbers it covers (Clark Co NV)", () => {
      const s = bySection(
        agenda([
          ["3.", "Approval of minutes", 1, 1],
          [null, "ROUTINE ACTION ITEMS (4 – 5):", undefined, 1],
          ["4.", "matter four", 2],
          ["5.", "matter five", 3],
          ["6.", "matter six", 4],
        ]),
      );
      expect(s["matter four"]).toBe("ROUTINE ACTION ITEMS (4 – 5):");
      expect(s["matter five"]).toBe("ROUTINE ACTION ITEMS (4 – 5):");
      // Outside the printed span.
      expect(s["matter six"]).toBeNull();
      expect(s["Approval of minutes"]).toBeNull();
    });

    it("when it is a name in capitals where the number is a dash (Castle Rock CO)", () => {
      const s = bySection(
        agenda([
          ["-", "PLEDGE OF ALLEGIANCE"],
          ["-", "PRESENTATIONS", undefined, 1],
          ["1.", "matter one", 1],
          ["-", "TOWN MANAGER'S REPORT"],
          ["2.", "matter two", 2],
        ]),
      );
      expect(s["matter one"]).toBe("PRESENTATIONS");
      expect(s["matter two"]).toBe("TOWN MANAGER'S REPORT");
    });

    it("when its name says it holds several items (Clark Co NV, Kansas City MO)", () => {
      const s = bySection(
        agenda([
          [null, "ROUTINE ACTION ITEMS", undefined, 1],
          ["4.", "matter four", 1],
          [null, "SAME DAY RESOLUTION(S)", undefined, 1],
          [null, "matter five", 2],
        ]),
      );
      expect(s["matter four"]).toBe("ROUTINE ACTION ITEMS");
      expect(s["matter five"]).toBe("SAME DAY RESOLUTION(S)");
    });

    it("but not an act of its own in capitals (Duluth MN, Orland Park IL)", () => {
      const s = bySection(
        agenda([
          [null, "ROLL CALL", undefined, 1],
          [null, "PUBLIC COMMENTS", undefined, 1],
          [null, "a request", 1],
          [null, "PUBLIC HEARINGS"],
          [null, "OPEN PUBLIC HEARING", undefined, 1],
          [null, "a petition", 2],
        ]),
      );
      expect(s["a request"]).toBeNull();
      expect(s["a petition"]).toBe("PUBLIC HEARINGS");
    });

    it("only up to its printed last number, suffixed or not", () => {
      const s = bySection(
        agenda([
          [null, "CONSENT AGENDA (1 - 2)", undefined, 1],
          ["1.", "matter one", 1],
          ["2A.", "matter two", 2],
          ["3A.", "matter three", 3],
        ]),
      );
      expect(s["matter two"]).toBe("CONSENT AGENDA (1 - 2)");
      expect(s["matter three"]).toBeNull();
    });

    it("but not a voted motion that names items, prints a span or ends in (S)", () => {
      for (const motion of [
        "Motion to approve Items 1-2",
        "MOTION TO EXCUSE ABSENT MEMBER(S)",
        "APPROVAL OF ALL CONSENT ITEMS",
        "EXCUSE ABSENT MEMBER(S)",
        "REMOVAL OF CONSENT ITEMS",
        "Removal of Items 1-2",
      ]) {
        const s = bySection(
          agenda([
            [null, "NEW BUSINESS"],
            ["1.", "matter one", 1],
            ["2.", "matter two", 2],
            [null, motion, undefined, 1],
            ["3.", "matter three", 3],
          ]),
        );
        expect(s["matter three"], motion).toBe("NEW BUSINESS");
      }
      for (const act of ["COUNCIL VOTE TO EXTEND", "EXECUTIVE SESSION"]) {
        const dashed = bySection(
          agenda([
            ["-", "NEW BUSINESS"],
            ["1.", "matter one", 1],
            ["-", act, undefined, 1],
            ["2.", "matter two", 2],
          ]),
        );
        expect(dashed["matter two"], act).toBe("NEW BUSINESS");
      }
    });

    it("but not a voted act or motion", () => {
      const s = bySection(
        agenda([
          [null, "NEW BUSINESS"],
          ["1.", "matter one", 1],
          [null, "MOTION TO EXTEND THE MEETING", undefined, 1],
          ["2.", "matter two", 2],
          [null, "Approve the list as read", undefined, 1],
          ["3.", "matter three", 3],
        ]),
      );
      expect(s["matter two"]).toBe("NEW BUSINESS");
      expect(s["matter three"]).toBe("NEW BUSINESS");
    });
  });

  describe("2. a heading numbered 'SEC. 7.' (Clark Co NV)", () => {
    const s = bySection(
      agenda([
        ["SEC. 5.", "CONSENT AGENDA: Items No. 5 through No. 6", undefined, 1],
        [null, "Public Works"],
        ["5.", "matter five", 1],
        [null, "END CONSENT AGENDA"],
        ["SEC. 6.", "ITEMS TAKEN SEPARATELY FROM CONSENT AGENDA"],
        ["SEC. 7.", "PUBLIC HEARINGS - 10 AM"],
        ["7.", "matter seven", 2],
        [null, "END PUBLIC HEARINGS"],
        ["SEC. 8.", "BUSINESS ITEMS"],
        ["8.", "matter eight", 3],
      ]),
    );
    it("heads the items under it, its start time aside", () => {
      expect(s["matter seven"]).toBe("PUBLIC HEARINGS - 10 AM");
      expect(s["matter eight"]).toBe("BUSINESS ITEMS");
    });
    it("leaves a department under it as it was", () => {
      expect(s["matter five"]).toBe("Public Works");
    });
  });

  describe("3. a numbered act right over lettered files (Waukesha WI)", () => {
    it("heads them, as approving the minutes does", () => {
      const items = agenda([
        ["3.", "Public Comment"],
        ["4.", "Approval of Minutes"],
        ["A.", "minutes file", 1, 1],
        ["5.", "Approval of Payments"],
        ["A.", "payments file", 2, 1],
        ["6.", "Bids Received:"],
        ["A.", "bids file", 3],
        ["7.", "Adjourn"],
      ]);
      const s = bySection(items);
      expect(s["payments file"]).toBe("Approval of Payments");
      expect(items.find((i) => i.title === "payments file")?.itemNumber).toBe("5.A");
      expect(s["minutes file"]).toBe("Approval of Minutes");
    });
    it("but not with another heading between, nor a call to order over a matter", () => {
      const s = bySection(
        agenda([
          ["1.", "Call to Order"],
          ["A.", "matter first", 1],
          ["2.", "Adopt Agenda"],
          [null, "Routine Agenda:"],
          ["A.", "matter routine", 2],
          ["3.", "Adjourn"],
        ]),
      );
      expect(s["matter first"]).toBeNull();
      expect(s["matter routine"]).toBe("Routine Agenda:");
    });
  });

  describe("4. sections and their items both numbered 1, 2, 3 (Sandy UT)", () => {
    it("puts each run that starts again under the section before it", () => {
      const items = agenda([
        ["1.", "Review of Previous Meetings"],
        ["2.", "Program Year Updates"],
        ["1.", "matter one", 1],
        ["2.", "matter two", 2],
        ["3.", "Regular Business"],
        ["1.", "matter three", 3],
        ["2.", "matter four", 4],
        ["4.", "Staff Comments"],
      ]);
      const of = (t: string) => items.find((i) => i.title === t);
      expect(of("matter two")).toMatchObject({
        section: "Program Year Updates",
        itemNumber: "2.2",
      });
      expect(of("matter three")).toMatchObject({ section: "Regular Business", itemNumber: "3.1" });
    });
    it("but not when the sections do not count on, or only one run starts again", () => {
      for (const rows of [
        [
          ["1.", "Review of Previous Meetings"],
          ["2.", "Program Year Updates"],
          ["1.", "matter one", 1],
          ["3.", "Regular Business"],
        ],
        [
          ["1.", "Old Topics"],
          ["1.", "matter one", 1],
          ["5.", "New Topics"],
          ["1.", "matter two", 2],
          ["3.", "Late Topics"],
        ],
      ] as [string, string, number?][][])
        expect(agenda(rows).find((i) => i.title === "matter one")).toMatchObject({
          section: null,
          itemNumber: "1.",
        });
    });
  });

  it("5. a voted consent heading heads its letter-suffixed items and stays an item (Fort Bragg CA)", () => {
    const items = agenda([
      [null, "AGENDA REVIEW"],
      ["4.", "MATTERS FROM COUNCILMEMBERS"],
      ["5.", "CONSENT CALENDAR", undefined, 1],
      ["5A.", "matter one", 1, 1],
      ["5B.", "matter two", 2, 1],
      ["6.", "CONDUCT OF BUSINESS"],
      ["6A.", "matter three", 3],
    ]);
    const s = bySection(items);
    expect(s["matter two"]).toBe("CONSENT CALENDAR");
    expect(s["matter three"]).toBe("CONDUCT OF BUSINESS");
    expect(items.find((i) => i.title === "CONSENT CALENDAR")?.outcome).toBe("passed");
  });

  describe("6. a district's own heading", () => {
    it("heads its items like a department (Oklahoma Co OK)", () => {
      const s = bySection(
        agenda([
          [null, "Departmental Items"],
          [null, "District No. 1"],
          ["1.", "matter one", 1],
          [null, "District No. 3"],
          ["2.", "matter two", 2],
          [null, "Assessor"],
          ["3.", "matter three", 3],
        ]),
      );
      expect(s["matter two"]).toBe("District No. 3");
      expect(s["matter three"]).toBe("Assessor");
    });
    it("after a board's name, over unnumbered matters (DeKalb Co GA)", () => {
      const s = bySection(
        agenda([
          ["H.", "PRELIMINARY ITEMS"],
          ["I.", "ITEMS FOR DECISION BY THE BOARD"],
          [null, "Board of Commissioners - District 3"],
          [null, "matter one", 1],
          [null, "Board of Commissioners - District 6"],
          [null, "matter two", 2],
          [null, "Chief Executive Office"],
          [null, "matter three", 3],
        ]),
      );
      expect(s["matter two"]).toBe("Board of Commissioners - District 6");
      expect(s["matter three"]).toBe("Chief Executive Office");
    });
    it("and the numbered heading over the districts is not an item", () => {
      const items = agenda([
        ["I.", "ITEMS FOR DECISION BY THE BOARD"],
        [null, "Board of Commissioners - District 3"],
        [null, "matter one", 1],
        [null, "Board of Commissioners - District 6"],
        [null, "matter two", 2],
      ]);
      expect(items.map((i) => i.title)).toEqual(["matter one", "matter two"]);
    });

    it("and drops no numbered item with no file, in capitals or under a real section", () => {
      const caps = agenda([
        ["1.", "REZONING OF ELM STREET"],
        [null, "Ward 2"],
        ["2.", "REZONING OF OAK STREET"],
        [null, "Ward 4"],
        ["3.", "ADJOURN"],
      ]);
      expect(caps).toHaveLength(3);
      const sectioned = agenda([
        ["I.", "PUBLIC HEARINGS"],
        [null, "District 1"],
        ["1.", "Rezoning of Elm Street"],
        [null, "District 2"],
        ["2.", "Rezoning of Oak Street"],
        [null, "District 3"],
        ["3.", "matter three", 3],
      ]);
      expect(sectioned.map((i) => i.title)).toEqual([
        "Rezoning of Elm Street",
        "Rezoning of Oak Street",
        "matter three",
      ]);
    });

    it("but not a district printed after a numbered item with no file", () => {
      const items = agenda([
        [null, "PUBLIC HEARINGS"],
        ["1.", "Rezoning of Elm Street"],
        [null, "Ward 2"],
        ["2.", "matter two", 2],
        [null, "Ward 4"],
        ["3.", "matter three", 3],
      ]);
      expect(items.map((i) => i.itemNumber)).toEqual(["1.", "2.", "3."]);
      expect(items.slice(1).map((i) => i.section)).toEqual(["PUBLIC HEARINGS", "PUBLIC HEARINGS"]);
    });

    it("but not a district printed after an item as its place", () => {
      const s = bySection(
        agenda([
          [null, "PUBLIC HEARINGS"],
          ["1.", "matter one", 1],
          [null, "District 4"],
          ["2.", "matter two", 2],
          [null, "District 2"],
        ]),
      );
      expect(s["matter two"]).toBe("PUBLIC HEARINGS");
    });
  });

  it("7. a member's surname, named as a chair in another heading, heads nothing (Columbus OH)", () => {
    const s = bySection(
      agenda([
        [null, "FINANCE:  ROE-DOE, CHR.  POE, VICE CHR.  ALL MEMBERS"],
        ["SR-1", "matter one", 1],
        [null, "RULES & POLICY:  POE, CHR.  ROE-DOE, VICE CHR.  ALL MEMBERS"],
        [null, "ROE-DOE"],
        ["SR-2", "matter two", 2],
        [null, "APPOINTMENTS"],
        ["SR-3", "matter three", 3],
      ]),
    );
    expect(s["matter two"]).toMatch(/^RULES & POLICY/);
    expect(s["matter three"]).toBe("APPOINTMENTS");
  });

  it("7b. a committee named before its chair is still a heading", () => {
    for (const first of ["FINANCE, CHAIR ROE", "COMMITTEE REPORTS: FINANCE, CHAIR ROE"]) {
      const s = bySection(
        agenda([
          [null, first],
          ["1.", "matter one", 1],
          [null, "RESOLUTIONS"],
          ["2.", "matter two", 2],
          [null, "FINANCE"],
          ["3.", "matter three", 3],
        ]),
      );
      expect(s["matter three"], first).toBe("FINANCE");
    }
  });

  it("approving the agenda does not head the files after it", () => {
    const items = agenda([
      ["1.", "Call to Order"],
      ["2.", "Approval of Agenda"],
      ["A.", "matter one", 1],
      ["B.", "matter two", 2],
      ["3.", "Adjourn"],
    ]);
    expect(items.map((i) => i.title)).toContain("Approval of Agenda");
    expect(items.find((i) => i.title === "matter one")?.section).not.toBe("Approval of Agenda");
  });

  it("the document's title, its first line, heads nothing (Maui Co HI)", () => {
    const s = bySection(
      agenda([
        [null, "A G E N D A"],
        [null, "matter one", 1],
        [null, "NEW BUSINESS"],
        [null, "matter two", 2],
      ]),
    );
    expect(s["matter one"]).toBeNull();
    expect(s["matter two"]).toBe("NEW BUSINESS");
    // Printed after other rows it may be a section of its own.
    const later = bySection(
      agenda([
        [null, "PUBLIC COMMENT"],
        [null, "AGENDA"],
        ["1.", "matter one", 1],
      ]),
    );
    expect(later["matter one"]).toBe("AGENDA");
  });

  describe("8. a row of the minutes", () => {
    it("a 'Non Agenda' item sits under nothing (Coral Gables FL)", () => {
      const items = parse([
        { seq: 1, title: "DISCUSSION ITEMS" },
        { seq: 2, num: "1.", title: "matter one", matter: 1 },
        { seq: null, minutes: 3, num: "Non Agenda", title: "matter two", matter: 2, flag: 1 },
      ]);
      expect(bySection(items)["matter two"]).toBeNull();
    });
  });

  describe("9. rows that are not items", () => {
    it("keeps an item that starts with such a verb and prints a contact or link", () => {
      const titles = [
        "Use Permit UP-1, new restaurant. Staff: planner@example.org, 555-555-0100",
        "Use of Force Policy update, documents at www.example.org",
        "Call for a special election; notice at https://example.org/e",
        "Join Regional Water Compact (https://example.org)",
        "Watch Commander staffing report (www.example.org)",
        "Watch by Night program report www.example.org",
        "Use the meeting room fee schedule at www.example.org",
      ];
      const items = agenda(titles.map((t, i) => [`${i + 1}.`, t]));
      expect(items.map((i) => i.title)).toEqual(titles);
    });

    it("drops numbered lines on how to attend or comment (Napa Co CA)", () => {
      const titles = agenda([
        [null, "How to Watch or Listen to the Meetings"],
        ["1.", "Attend in-person at the location posted on the agenda."],
        ["2.", "Watch on Zoom using the attendee link: https://example.org/j/1"],
        ["3.", "Listen on Zoom by calling 1-555-555-0100"],
        [null, "To submit a comment:"],
        ["1.", "Email your comment to clerk@example.org. Emails received will be read."],
        ["2.", "Use the Zoom attendee link: https://example.org/j/1"],
        ["3.", "Call the Zoom phone number 1-555-555-0100"],
        ["1.", "AGENDA REVIEW"],
        ["2.", "Watch on Zoom safety: a staff report"],
      ]).map((i) => i.title);
      expect(titles).toEqual(["AGENDA REVIEW", "Watch on Zoom safety: a staff report"]);
    });
    it("drops an empty 'Tabled items' heading (Arapahoe Co CO)", () => {
      const titles = agenda([
        ["1.", "CALL TO ORDER"],
        ["2.", "TABLED ITEMS"],
        ["3.", "ADJOURN"],
      ]).map((i) => i.title);
      expect(titles).toEqual(["CALL TO ORDER", "ADJOURN"]);
    });
  });
});

// tasks/odw-loader-headings-as-items: a heading stored as an agenda item, over rows that carry the
// business. Its text stays on the page as their section; when unsure the row stays an item.
describe("CivicClerk headings over rows of business", () => {
  type Row = {
    name: string;
    n?: string | null;
    file?: string | null;
    kids?: Row[];
    more?: Record<string, unknown>;
  };
  const read = (rows: Row[], section: Record<string, unknown> = {}) => {
    let id = 100;
    const node = (r: Row): Record<string, unknown> => ({
      id: ++id,
      agendaObjectItemName: r.name,
      agendaObjectItemOutlineNumber: r.n ?? null,
      agendaObjectItemNumber: r.file === undefined ? `2026-${id}` : r.file,
      childItems: (r.kids ?? []).map(node),
      ...r.more,
    });
    const parsed = parseCivicClerkAgenda(
      JSON.stringify({
        items: [
          {
            id: 1,
            agendaObjectItemName: "NEW BUSINESS",
            agendaObjectItemOutlineNumber: "6.",
            isSection: 1,
            childItems: rows.map(node),
            ...section,
          },
        ],
      }),
    );
    return parsed.items.map((i) => ({ title: i.title, section: i.section, outcome: i.outcome }));
  };
  const titles = (rows: Row[]) => read(rows).map((i) => i.title);
  const paving: Row = { name: "Approve the paving contract for Main Street", n: "1." };

  it.each([
    "Consider the following special event permits:",
    "Consider Requests for Amendments to the Budget, as Follows:",
    "Consider and take appropriate action regarding the following:",
    "Consent Items (9.B.1. - 9.B.14.)",
    "All Consent Items (ACTION ITEM)",
    "Report from the Public Works and Grounds Committee",
  ])("takes %j as the section of the numbered rows under it", (name) => {
    expect(read([{ name, n: "a.", kids: [paving] }])).toEqual([
      { title: paving.name, section: `NEW BUSINESS: ${name}`, outcome: null },
    ]);
  });

  it("takes a short name printed after its own mark as a heading (Adams Co CO's '1. Renewals')", () => {
    const kid = { name: "a) Renewal application for a retail liquor store license" };
    expect(titles([{ name: "1. Renewals", kids: [kid] }])).toEqual([kid.name]);
  });

  it.each([
    ["a motion", { minutesItemVotes: [{ passFail: 1, voteResults: [] }] }],
    ["a result", { passFail: 1 }],
    ["a description", { agendaObjectItemDescription: "Staff recommends approval." }],
    ["a file", { attachmentsList: [{ id: 9, attachmentFileName: "memo.pdf", isPublished: true }] }],
  ])("keeps a lead-in with %s of its own an item", (_what, more) => {
    const name = "Consider the following special event permits:";
    expect(titles([{ name, n: "a.", kids: [paving], more }])).toEqual([name, paving.name]);
  });

  it.each([
    "Resolution 2026-24: placing a levy on the ballot",
    "Approve the 2026 street plan and the following budget",
    "Traffic signal plan for the downtown area:",
    "Report of the Finance Director on reserves",
    "Report from the Planning Commission on the zoning map",
    "Consent Item: Approve the paving contract",
    "Consent Agenda Item 4 - Paving contract (pulled)",
    "Authorize the Mayor to sign a contract with the following firm:",
    "Approve 3 permits for the following events:",
  ])("keeps %j an item over its parts", (name) => {
    expect(titles([{ name, n: "a.", kids: [paving] }])).toEqual([name, paving.name]);
  });

  it("keeps a lead-in an item when the rows under it name only offices", () => {
    const name = "Consider approval for the following budget amendments:";
    const kids = [
      { name: "Clerk", n: "1." },
      { name: "Building Inspections", n: "2." },
    ];
    expect(titles([{ name, n: "a.", kids }])).toEqual([name, "Clerk", "Building Inspections"]);
  });

  it("lists the unnumbered business under a section name, dropped before", () => {
    const kids = [
      { name: "Ordinance No. 1068: An Ordinance Amending Section 10.92" },
      { name: "Franchise Agreement: Example Fiber" },
    ];
    expect(read([{ name: "Other – Consent", n: "b.", kids }])).toEqual(
      kids.map((k) => ({ title: k.name, section: "NEW BUSINESS: Other – Consent", outcome: null })),
    );
  });

  it("gives those rows the consent motion their heading was decided by", () => {
    const kids = [{ name: "Regular City Council Meeting: April 27, 2026" }];
    const items = read([{ name: "Minutes", n: "a.", kids }], {
      agendaObjectItemName: "Approval of Consent Docket",
      minutesItemVotes: [
        { motionName: "approve the consent docket as presented", passFail: 1, voteResults: [] },
      ],
    });
    expect(items.find((i) => i.title === kids[0]!.name)).toMatchObject({
      section: "Approval of Consent Docket: Minutes",
      outcome: "passed",
    });
  });

  it.each([
    ["Signs and handouts", "Coordinated with the arts office on materials"],
    ["Public Comment", "Speakers have three minutes each"],
    ["Applicant Presentation", "Applicant Comments"],
    ["Public Hearings", "Staff Presentation"],
    ["Budget", "Presentation slides"],
    ["Budget", "Exhibit A"],
    ["Budget", "Exhibit"],
    ["Resolutions", "Please see the packet for the full text"],
  ])("keeps %j an item over an unnumbered note", (name, note) => {
    expect(titles([{ name, n: "a.", kids: [{ name: note, file: null }] }])).toEqual([name]);
  });

  it("keeps a heading with nothing under it, so its text is never lost", () => {
    expect(titles([{ name: "Bills & Claims", n: "a." }])).toEqual(["Bills & Claims"]);
    const deleted = { ...paving, more: { isDeleted: true } };
    expect(titles([{ name: "Bills & Claims", n: "a.", kids: [deleted] }])).toEqual([
      "Bills & Claims",
    ]);
  });

  it.each([
    ["1. Zoning Variance", { name: "Exhibit", n: "a." }],
    ["1. Zoning Variance", { name: "a. Staff report", file: null }],
    ["Consider the following special event permits:", { name: "Exhibit", n: "1." }],
  ])("keeps %j an item when nothing under it is one, so its text is never lost", (name, kid) => {
    const kept = titles([{ name, n: "a.", kids: [kid] }]);
    expect(kept[0]).toContain(name.replace("1. ", ""));
  });

  it("keeps a section name an item over a mix of numbered and unnumbered rows", () => {
    const kids = [paving, { name: "Warrant Register: April payments" }];
    expect(titles([{ name: "Bills & Claims", n: "a.", kids }])).toContain("Bills & Claims");
  });

  it("keeps a section name an item over a row that has rows of its own", () => {
    const kids = [{ name: "Warrant Register: April payments", kids: [paving] }];
    expect(titles([{ name: "Bills & Claims", n: "a.", kids }])).toContain("Bills & Claims");
  });

  // Chief's ruling 2026-12-24: an outer section's name is never lost from the meeting.
  describe("an outer section over another", () => {
    const sections = (rows: Row[]) => read(rows).map((i) => i.section);
    const section = { isSection: 1 };

    it("reads both names, in the source's words, when no other item shows the outer one", () => {
      const kids = [{ name: "1. Renewals", kids: [{ name: "a) Renewal of a store license" }] }];
      expect(sections([{ name: "Liquor Licenses:", kids, more: section }])).toEqual([
        "NEW BUSINESS: Liquor Licenses: 1. Renewals",
      ]);
    });

    it("keeps the inner name alone when an item sits right under the outer one", () => {
      const inner = { name: "Public Works", n: "b.", kids: [paving], more: section };
      expect(sections([{ ...paving, n: "a." }, inner])).toEqual(["NEW BUSINESS", "Public Works"]);
    });

    it("never repeats a name that differs only in case or marks", () => {
      const inner = { name: "Public Works", n: "1.", kids: [paving], more: section };
      const outer = { name: "PUBLIC WORKS:", n: "a.", kids: [inner], more: section };
      expect(sections([outer])).toEqual(["NEW BUSINESS: Public Works"]);
    });

    it("keeps the inner name alone when the outer row is an item itself", () => {
      const outer = "Resolution 2026-24: placing a levy on the ballot";
      expect(sections([{ name: outer, n: "a.", kids: [paving] }])).toEqual(["NEW BUSINESS", outer]);
    });
  });
});
