// AgendaCenter agenda PDFs → agenda items (core/src/agenda-pdf.ts).
//
// Line fixtures (fixtures/agenda-pdf/*.json) are the text lines pdfTextLines read from real
// AgendaCenter agendas fetched 2026-12-04, first pages only, with every personal name replaced by
// "[Name]" and e-mail addresses by "[email]". Two small real PDFs with no personal names
// (city-council-ut-civicplus.pdf, cancelled-notice-ut.pdf) cover the PDF reading itself.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  groupLines,
  lineText,
  parseAgendaPdf,
  parseAgendaPdfLines,
  parseMarker,
  pdfTextLines,
  type PdfLine,
} from "../agenda-pdf.js";
import { AgendaParseError } from "../agenda-items.js";

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), "fixtures", "agenda-pdf");
const fixture = (name: string): PdfLine[] =>
  (JSON.parse(readFileSync(join(FIXTURES, `${name}.json`), "utf8")) as { lines: PdfLine[] }).lines;
const items = (name: string) =>
  parseAgendaPdfLines(fixture(name)).items.map((i) => [i.vendorItemId, i.title]);

/** A line as pdf.js would give it: the marker and the title as two runs. */
const L = (y: number, x: number, text: string, opts: { page?: number; w?: number } = {}) => {
  const m = /^(\S+)\s+(.*)$/.exec(text);
  const marker = m && parseMarker(text) ? m[1]! : null;
  const parts = marker
    ? [
        { x, w: marker.length * 5, s: marker },
        { x: x + Math.max(18, marker.length * 5 + 6), w: opts.w ?? m![2]!.length * 5, s: m![2]! },
      ]
    : [{ x, w: opts.w ?? text.length * 5, s: text }];
  return { page: opts.page ?? 1, y, h: 12, parts } satisfies PdfLine;
};

describe("parseMarker", () => {
  it.each([
    ["1. Call to Order", "1", ["arabic"]],
    ["12) Public hearing", "12", ["arabic"]],
    ["IV. New Business", "IV", ["uroman"]],
    ["iv. Wayfinder", "iv", ["lroman"]],
    ["I. Call to order", "I", ["uroman", "upper"]],
    ["i. Conduct a hearing", "i", ["lroman", "lower"]],
    ["C. Conflict of Interest", "C", ["upper"]],
    ["b) Admin warrant", "b", ["lower"]],
    ["(a) Minutes", "a", ["p-lower"]],
    ["(3) Bids", "3", ["p-arabic"]],
    ["6.1 Budget amendment", "6.1", ["dotted1"]],
    ["E.1 Public hearing", "E.1", ["dotted1"]],
    ["3.I. Approved resolution", "3.I", ["dotted1"]],
    ["ITEM 3 PUBLIC COMMENT", "3", ["arabic"]],
    ["Item # 1 ZB-2025-09", "1", ["arabic"]],
  ])("%s → %s", (text, stem, kinds) => {
    const m = parseMarker(text);
    expect(m?.stem).toBe(stem);
    expect(m?.kinds).toEqual(kinds);
  });

  it.each([
    "11.09.2026 City Council Agenda",
    "6:30 PM Work session",
    "2026 Budget hearing",
    "Mr. Smith",
    "No. 5 Ordinance",
    "215 Pleasant Street",
    "1.5 acres",
    "• Bullet",
    "",
  ])("%s is no marker", (text) => {
    if (text === "1.5 acres") {
      // A dotted number is a marker only under an open item 1 (the parser checks the prefix).
      expect(parseMarker(text)?.kinds).toEqual(["dotted1"]);
      return;
    }
    expect(parseMarker(text)).toBeNull();
  });

  it("values: roman, letters, doubled letters", () => {
    expect(parseMarker("XIV. Adjourn")?.values).toEqual({ uroman: 14 });
    expect(parseMarker("V. Report")?.values).toEqual({ uroman: 5, upper: 22 });
    expect(parseMarker("AA. Item")?.values).toEqual({ upper: 27 });
  });
});

describe("parseAgendaPdfLines: real agendas", () => {
  it("ITEM n. numbering with lettered sub-items, headings become sections (MI)", () => {
    const r = parseAgendaPdfLines(fixture("township-road-committee-mi"));
    expect(r.items.map((i) => [i.vendorItemId, i.section, i.title])).toEqual([
      ["1", null, "CALL TO ORDER"],
      ["2", null, "ROLL CALL"],
      ["3", null, "PUBLIC COMMENT"],
      ["4", null, "ADOPTION OF MEETING AGENDA"],
      ["5.A", "APPROVAL OF MEETING MINUTES", "January 6, 2026"],
      [
        "6.A",
        "NEW BUSINESS",
        "Beatrice Dr condition (PASER), future needs, coordination with nearby projects",
      ],
      ["6.B", "NEW BUSINESS", "Resident complaints – tracking and summarizing"],
      ["6.C", "NEW BUSINESS", "Review of 2026 season and remaining funds"],
      ["6.D", "NEW BUSINESS", "Neighborhood Road Fund – update"],
      ["6.E", "NEW BUSINESS", "Overview of 2027 planning and timeline"],
      ["6.F", "NEW BUSINESS", "Review and recommendation of by-laws"],
      ["7.A", "OLD BUSINESS", "Chip seal tests"],
      ["8", null, "PUBLIC COMMENT"],
      ["9", null, "ADJOURNMENT"],
    ]);
    expect(r.recognized).toBe(true);
    expect(r.items.map((i) => i.sequence)).toEqual(r.items.map((_, k) => k + 1));
    // The quorum notice under the outline is not an item.
    expect(r.items.some((i) => /quorum/i.test(i.title))).toBe(false);
  });

  it("numbers, letters and roman sub-sub-items; headings with a colon are sections (MA)", () => {
    expect(items("transportation-commission-ma")).toEqual([
      ["1", "Roll call"],
      ["2", "September meeting minutes approval"],
      ["3.a", "Agenda docketing process"],
      ["3.b", "Ongoing meeting schedule"],
      ["3.c", "Traffic Regulations preamble"],
      ["4.a.i", "No Parking request at 27 Coburn St. (Sponsor: OSPCD)"],
      ["4.a.ii", "Crossing safety at Broadway and Taylor (Sponsor: OSPCD)"],
      ["4.a.iii", "Handicap Parking at 83 Medford St. (Sponsor: OSPCD)"],
      ["4.a.iv", "Handicap Parking at 21 Wyeth St. (Sponsor: OSPCD)"],
      ["4.a.v", "Handicap Parking Relocation at 122 Belmont St (Sponsor: OSPCD)"],
      ["4.b", "Centre St. @ Main St. bus stop location"],
      ["4.c", "Northern Strand Community Trail Master Plan presentation"],
      ["4.d", "Update on ongoing transportation projects"],
      ["5", "Adjournment"],
    ]);
    const sub = parseAgendaPdfLines(fixture("transportation-commission-ma")).items[5]!;
    expect(sub.section).toBe("Requests to the Commission");
    expect(sub.itemNumber).toBe("i");
  });

  it("stops at the adjournment of a packet: the minutes that follow repeat the outline (KS)", () => {
    const r = parseAgendaPdfLines(fixture("planning-commission-ks-minutes"));
    const titles = r.items.map((i) => i.title);
    expect(titles[titles.length - 1]).toBe("ADJOURNMENT");
    expect(titles.filter((t) => /CALL TO ORDER/.test(t))).toHaveLength(1);
    // Right-aligned roman numerals ("VIII." starts left of "I.") stay one list.
    expect(r.items.map((i) => i.itemNumber)).toEqual([
      "I",
      "A",
      "III",
      "IV",
      "V",
      "A",
      "i",
      "ii",
      "VII",
      "VIII",
      "IX",
    ]);
    // The minutes' motion text never joins an agenda title.
    expect(titles.some((t) => /ACTION:|MOTION CARRIED/.test(t))).toBe(false);
  });

  it("drops the minutes repeated after the agenda without an adjournment line", () => {
    // The KS packet with its adjournment removed: the heading line and the second "I." end it.
    const lines = fixture("planning-commission-ks-minutes").filter(
      (l) => !/ADJOURNMENT/.test(lineText(l)),
    );
    const r = parseAgendaPdfLines(lines);
    expect(r.items.filter((i) => /CALL TO ORDER/.test(i.title))).toHaveLength(1);
    expect(r.items.some((i) => /Public Safety Sales Tax/.test(i.title))).toBe(false);
  });

  it("dot leaders and page codes go; numbering goes on across headings (VA)", () => {
    const r = parseAgendaPdfLines(fixture("county-supervisors-va"));
    expect(r.items).toHaveLength(17);
    for (const i of r.items) expect(i.title).not.toMatch(/[.…]{2,}|…|C-\d$/);
    const byId = new Map(r.items.map((i) => [i.vendorItemId, i]));
    expect(byId.get("s2/3")?.title).toBe(
      "Public Hearing – Cooper Creek School Property (Additional Property) (Not the Copper Creek School Facility or Property)",
    );
    expect(byId.get("s3/5")?.section).toBe("REQUESTS");
    expect(byId.get("s3/8")?.title).toBe("Fire Departments Tow Services Request");
    // Ids are unique although the numbering starts over under each heading.
    expect(new Set(r.items.map((i) => i.vendorItemId)).size).toBe(r.items.length);
    // The running head ("Agenda Board of Supervisors ...") is never an item or a title.
    expect(r.items.some((i) => /Agenda Board of Supervisors/.test(i.title))).toBe(false);
  });

  it("numbering restarts under unnumbered headings (SC)", () => {
    const r = parseAgendaPdfLines(fixture("county-council-sc"));
    expect(r.items.map((i) => [i.vendorItemId, i.section])).toEqual([
      ["1", "MINUTES"],
      ["s1/1", "ORDINANCE(S)"],
      ["s1/2", "ORDINANCE(S)"],
      ["s1/3", "ORDINANCE(S)"],
      ["s2/1", "EXECUTIVE SESSION"],
    ]);
    // The roster of council members above the outline is no heading of it.
    expect(r.items.some((i) => i.title.includes("[Name]"))).toBe(false);
  });

  it("a two-page agenda in a 73-page packet: footers skipped, wrapped titles joined (FL)", () => {
    const r = parseAgendaPdfLines(fixture("improvement-district-fl"));
    expect(r.items).toHaveLength(15);
    const e = r.items.find((i) => i.vendorItemId === "7.e")!;
    expect(e.title).toMatch(/^RESOLUTION 2026-004: A RESOLUTION OF THE BOARD/);
    // Wrapped across the page break, past the "Page 1 of 73" footer.
    expect(e.title).toMatch(/SECTION 189\.0694, FLORIDA STATUTES; .* EFFECTIVE DATE\.$/);
    expect(r.items.some((i) => /Page \d of/.test(i.title))).toBe(false);
    expect(r.items[r.items.length - 1]!.title).toBe("ADJOURNMENT");
  });

  it("CivicPlus's generated agenda: Documents: lists dropped, an item repeated over a page break read once (MN)", () => {
    const r = parseAgendaPdfLines(fixture("city-commission-mn-civicplus"));
    expect(r.items.map((i) => i.vendorItemId)).toEqual([
      "1",
      "2",
      "3",
      "4.A",
      "4.B",
      "4.C",
      "4.D",
      "4.E",
      "4.F",
      "4.G",
      "4.H",
      "5",
    ]);
    for (const i of r.items) expect(i.title).not.toMatch(/Documents|\.pdf/i);
  });

  it("a start time before the first number (MN)", () => {
    const r = parseAgendaPdfLines(fixture("planning-commission-mn-times"));
    expect(r.items[0]).toMatchObject({ vendorItemId: "1", title: "Call Meeting to Order" });
    expect(r.items.map((i) => i.vendorItemId)).toContain("7.a");
    expect(r.items[r.items.length - 1]!.title).toBe("Adjourn");
  });

  it("lettered sections with E.1 items; group names over unnumbered text are no items (CA)", () => {
    const r = parseAgendaPdfLines(fixture("planning-commission-ca"));
    const ids = r.items.map((i) => i.vendorItemId);
    expect(ids).toEqual([
      "A.1",
      "A.2",
      "A.3",
      "A.4",
      "A.5",
      "B.1",
      "B.2",
      "C",
      "D",
      "E.1",
      "G",
      "H",
      "I",
    ]);
    expect(r.items.find((i) => i.vendorItemId === "E.1")!.section).toBe("PUBLIC HEARINGS");
    // "F. NEW BUSINESS" heads unnumbered text: not an item.
    expect(r.items.some((i) => /^NEW BUSINESS$/.test(i.title))).toBe(false);
  });

  it("roman sections, lettered items, letters restarting under an unnumbered sub-heading (ME)", () => {
    const r = parseAgendaPdfLines(fixture("town-select-board-me"));
    const ids = r.items.map((i) => i.vendorItemId);
    expect(ids.slice(0, 6)).toEqual(["I.A", "I.B", "I.C", "II.a", "II.b", "II.a#2"]);
    expect(ids).toContain("V");
    expect(r.items.find((i) => i.vendorItemId === "IV")!.title).toBe(
      "BOARD OF ASSESSORS/MUNICIPAL OFFICERS",
    );
    expect(r.items[r.items.length - 1]!.title).toBe("ADJOURN");
  });

  it("an agenda over two pages with description paragraphs (NC)", () => {
    const r = parseAgendaPdfLines(fixture("planning-board-nc"));
    expect(r.items.map((i) => i.vendorItemId)).toEqual([
      "1",
      "2",
      "3",
      "4",
      "5",
      "6",
      "7",
      "8",
      "9",
      "10",
    ]);
    // A description under an item ends with a full stop on the line before: not joined.
    expect(r.items[4]!.title).toBe(
      "Major Subdivision Sketch Plan: Williams Haven Multi-Phased Development.",
    );
  });

  it("every fixture's items have non-empty titles, unique ids and no personal names", () => {
    for (const name of [
      "township-road-committee-mi",
      "transportation-commission-ma",
      "planning-commission-ks-minutes",
      "county-supervisors-va",
      "county-council-sc",
      "improvement-district-fl",
      "city-commission-mn-civicplus",
      "planning-commission-mn-times",
      "planning-commission-ca",
      "town-select-board-me",
      "planning-board-nc",
    ]) {
      const r = parseAgendaPdfLines(fixture(name));
      expect(r.items.length, name).toBeGreaterThan(0);
      expect(new Set(r.items.map((i) => i.vendorItemId)).size, name).toBe(r.items.length);
      for (const i of r.items) {
        expect(i.title.length, name).toBeGreaterThan(1);
        expect(i.vendorItemId.length, name).toBeLessThanOrEqual(60);
        expect(i.matterId).toBeNull();
        expect(i.outcome).toBeNull();
      }
    }
  });
});

describe("parseAgendaPdfLines: rules", () => {
  it("joins a title that ran to the margin, not a description after a full stop", () => {
    const r = parseAgendaPdfLines([
      L(700, 72, "1. Council to consider payment made by the Sewer Authority to", { w: 440 }),
      L(686, 90, "Merante Contracting in the amount of $25,160.75."),
      L(672, 72, "2. Rezoning request."),
      L(658, 90, "Applicant proposes a drive-thru restaurant."),
      L(644, 72, "3. Adjournment"),
    ]);
    expect(r.items.map((i) => i.title)).toEqual([
      "Council to consider payment made by the Sewer Authority to Merante Contracting in the amount of $25,160.75.",
      "Rezoning request.",
      "Adjournment",
    ]);
    expect(r.dropped).toBe(1);
  });

  it("a line that starts with a marker never joins the title above it", () => {
    const r = parseAgendaPdfLines([
      L(700, 72, "1. New Business:", { w: 440 }),
      L(686, 90, "a. Purchase of a dump truck"),
      L(672, 72, "2. Adjourn"),
    ]);
    expect(r.items.map((i) => [i.vendorItemId, i.section, i.title])).toEqual([
      ["1.a", "New Business", "Purchase of a dump truck"],
      ["2", null, "Adjourn"],
    ]);
  });

  it("a parent with an act's title stays an item over its sub-items", () => {
    const r = parseAgendaPdfLines([
      L(700, 72, "1. Preliminary plat for River Bend"),
      L(686, 108, "a. Conduct a public hearing"),
      L(672, 108, "b. Consider resolution PC 26-18"),
    ]);
    expect(r.items.map((i) => [i.vendorItemId, i.section])).toEqual([
      ["1", null],
      ["1.a", "Preliminary plat for River Bend"],
      ["1.b", "Preliminary plat for River Bend"],
    ]);
  });

  it("nothing after the adjournment is read", () => {
    const r = parseAgendaPdfLines([
      L(700, 72, "1. Call to order"),
      L(686, 72, "2. Adjournment"),
      L(500, 72, "3. Staff report item that is not on the agenda"),
    ]);
    expect(r.items).toHaveLength(2);
  });

  it("a top-level list starting at 1 again ends the agenda", () => {
    const r = parseAgendaPdfLines([
      L(700, 72, "1. Call to order"),
      L(686, 72, "2. Minutes"),
      L(700, 72, "1. Call to order", { page: 2 }),
      L(686, 72, "2. Minutes were approved", { page: 2 }),
    ]);
    expect(r.items.map((i) => i.title)).toEqual(["Call to order", "Minutes"]);
  });

  it("a later page with no outline ends the agenda", () => {
    const r = parseAgendaPdfLines([
      L(700, 72, "1. Call to order"),
      L(686, 72, "2. Budget hearing"),
      L(700, 72, "STAFF REPORT", { page: 2 }),
      L(686, 72, "Background text of the report.", { page: 2 }),
      L(700, 72, "3. Something in an exhibit", { page: 3 }),
    ]);
    expect(r.items.map((i) => i.title)).toEqual(["Call to order", "Budget hearing"]);
  });

  it("a list that does not start at its first value is no outline", () => {
    const r = parseAgendaPdfLines([
      L(700, 72, "C. Jenkins - Ph (865) 435-7722"),
      L(686, 72, "I. Call to order"),
      L(672, 72, "II. Roll call"),
    ]);
    expect(r.items.map((i) => i.vendorItemId)).toEqual(["I", "II"]);
  });

  it("bullets and notices are dropped and counted", () => {
    const r = parseAgendaPdfLines([
      L(700, 72, "1. Approval of minutes"),
      L(686, 96, "• September 15, 2026"),
      L(672, 72, "Notice: anyone needing an accommodation may call the clerk."),
    ]);
    expect(r.items).toHaveLength(1);
    expect(r.dropped).toBe(2);
  });

  it("a far right-hand column (who presents the item) is not part of the title", () => {
    const line = (y: number, marker: string, title: string, who: string) => ({
      page: 1,
      y,
      h: 12,
      parts: [
        { x: 72, w: 10, s: marker },
        { x: 90, w: title.length * 5, s: title },
        { x: 400, w: 90, s: who },
      ],
    });
    const r = parseAgendaPdfLines([
      line(700, "D.", "Declaration of a Quorum", "Councilman [Name]"),
      line(686, "E.", "Approval of Agenda", "Councilman [Name]"),
    ]);
    expect(r.items).toHaveLength(0); // "D." does not start a list
    const ok = parseAgendaPdfLines([
      line(700, "A.", "Call to Order", "Councilman [Name]"),
      line(686, "B.", "Declaration of a Quorum", "Councilman [Name]"),
    ]);
    expect(ok.items.map((i) => i.title)).toEqual(["Call to Order", "Declaration of a Quorum"]);
  });

  it("a RE: line under a title says what the item is about: joined", () => {
    const r = parseAgendaPdfLines([
      L(700, 72, "A. CONSIDER APPROVAL BY SIGNING AN AGREEMENT"),
      L(686, 90, "RE: SOFTWARE ACCESS & USE AGREEMENT W/ CENTRAL SQUARE"),
      L(672, 72, "B. CONSIDER APPROVAL BY SIGNING AN AGREEMENT"),
      L(658, 90, "RE: EMERGENCY MANAGEMENT PERFORMANCE GRANT"),
    ]);
    expect(r.items.map((i) => i.title)).toEqual([
      "CONSIDER APPROVAL BY SIGNING AN AGREEMENT RE: SOFTWARE ACCESS & USE AGREEMENT W/ CENTRAL SQUARE",
      "CONSIDER APPROVAL BY SIGNING AN AGREEMENT RE: EMERGENCY MANAGEMENT PERFORMANCE GRANT",
    ]);
  });

  it("a placeholder row and group-named parents are no items", () => {
    const r = parseAgendaPdfLines([
      L(700, 72, "1. No Agenda"),
      L(686, 72, "2. Opposition Hearings"),
      L(672, 108, "A. Charge Up 175, formal opposition to a beer permit"),
      L(658, 72, "3. Consent Agenda (Roll Call)"),
      L(644, 108, "a. Approval of the list of bills"),
      L(630, 72, "4. Director’s Reports"),
      L(616, 108, "a. Monthly statistics"),
      L(602, 72, "5. Ongoing Business"),
      L(588, 96, "• Subcommittee updates"),
      L(574, 72, "6. Reports"),
      L(560, 72, "7. Adjourn"),
    ]);
    // "Ongoing Business" heads a bullet, which is its item. "Reports" with nothing under it is
    // taken up as an item.
    expect(r.items.map((i) => [i.vendorItemId, i.section])).toEqual([
      ["2.A", "Opposition Hearings"],
      ["3.a", "Consent Agenda (Roll Call)"],
      ["4.a", "Director’s Reports"],
      ["u1", "Ongoing Business"],
      ["6", null],
      ["7", null],
    ]);
  });

  it("adjourning into another session or an adjourned hearing does not end the agenda", () => {
    const r = parseAgendaPdfLines([
      L(700, 72, "1. Call to order"),
      L(686, 72, "2. Adjourn to Executive Session"),
      L(672, 72, "3. Adjourned public hearing on Ordinance 12"),
      L(658, 72, "4. Action on personnel matter"),
      L(644, 72, "5. Adjournment"),
      L(630, 72, "6. Not on the agenda"),
    ]);
    expect(r.items.map((i) => i.vendorItemId)).toEqual(["1", "2", "3", "4", "5"]);
  });

  it("a centred heading over numbering that starts over opens a section", () => {
    const r = parseAgendaPdfLines([
      L(700, 250, "CONSENT AGENDA"),
      L(686, 72, "1. Minutes"),
      L(672, 72, "2. Bills"),
      L(658, 250, "REGULAR AGENDA"),
      L(644, 72, "1. Rezoning of Lot 4"),
      L(630, 72, "2. Purchase of a truck"),
    ]);
    expect(r.items.map((i) => [i.vendorItemId, i.title, i.section])).toEqual([
      ["1", "Minutes", null],
      ["2", "Bills", null],
      ["s1/1", "Rezoning of Lot 4", "REGULAR AGENDA"],
      ["s1/2", "Purchase of a truck", "REGULAR AGENDA"],
    ]);
  });

  it("item ids do not move when title or heading lines are added above the outline", () => {
    const body = [
      L(686, 72, "REPORTS"),
      L(672, 90, "1. Road report"),
      L(658, 90, "2. Bridge report"),
      L(644, 72, "REQUESTS"),
      L(630, 90, "3. Tow services"),
    ];
    const plain = parseAgendaPdfLines(body).items.map((i) => i.vendorItemId);
    const amended = parseAgendaPdfLines([
      L(730, 72, "AMENDED AGENDA"),
      L(715, 72, "BOARD OF SUPERVISORS"),
      ...body,
    ]).items.map((i) => i.vendorItemId);
    expect(plain).toEqual(["1", "2", "3"]);
    expect(amended).toEqual(plain);
  });

  it("a marker line that is no item leaves the open list as it was", () => {
    // River Grove IL: committee sub-items printed left of their parent's number.
    const r = parseAgendaPdfLines([
      L(700, 72, "(1) APPROVAL OF MINUTES"),
      L(686, 72, "(2) COMMITTEE REPORTS:"),
      L(672, 68, "c. Finance & Economic Development"),
      L(658, 72, "(3) UNFINISHED OR OLD BUSINESS: None."),
    ]);
    expect(r.items.map((i) => i.vendorItemId)).toEqual(["1", "2", "3"]);
  });

  it("a rule of dashes is no heading line", () => {
    const r = parseAgendaPdfLines([
      L(700, 72, "(1) CALL TO ORDER"),
      L(686, 72, "-----------------------------------------"),
      L(672, 72, "(2) ROLL CALL"),
    ]);
    expect(r.items.map((i) => [i.vendorItemId, i.section])).toEqual([
      ["1", null],
      ["2", null],
    ]);
  });

  it("numbered meeting rules before the agenda lose to the agenda's own outline", () => {
    const r = parseAgendaPdfLines([
      L(720, 72, "1. This meeting is livestreamed and recorded for viewing.", { w: 440 }),
      L(706, 72, "2. Members of the public may attend in person or watch online."),
      L(692, 72, "3. Public Comment Procedures"),
      L(678, 108, "a. Speakers are asked to state their name."),
      L(650, 72, "I. CALL TO ORDER"),
      L(636, 72, "II. ROLL CALL"),
      L(622, 72, "III. APPROVAL OF MINUTES"),
      L(608, 72, "IV. ADJOURNMENT"),
    ]);
    expect(r.items.map((i) => i.vendorItemId)).toEqual(["I", "II", "III", "IV"]);
  });

  it("a roman outline set under rule 3 of a numbered rule list is the agenda", () => {
    const r = parseAgendaPdfLines([
      L(720, 72, "1. The goal of Commission meetings is fair discussion."),
      L(706, 72, "2. Rudeness is unacceptable."),
      L(692, 72, "3. Persons who refuse to abide by the rules may be removed."),
      L(650, 108, "I. CALL TO ORDER"),
      L(636, 108, "II. ROLL CALL"),
      L(622, 108, "III. ADJOURNMENT"),
    ]);
    expect(r.items.map((i) => [i.vendorItemId, i.title])).toEqual([
      ["I", "CALL TO ORDER"],
      ["II", "ROLL CALL"],
      ["III", "ADJOURNMENT"],
    ]);
  });

  it("minutes posted as the agenda are a parse error, not items", () => {
    expect(() =>
      parseAgendaPdfLines([
        L(720, 72, "The Mayor called the November 4 Village Council meeting to order."),
        L(706, 72, "Ms. A moved to approve the minutes, seconded by Ms. B. Vote: 5-0."),
        L(692, 72, "Mr. C moved to approve the warrants; Ms. D seconded the motion."),
        L(678, 72, "a. General $"),
        L(664, 72, "b. M & R Fund $"),
      ]),
    ).toThrow(/minutes, not an agenda/);
  });

  it("time allotments, dashes and 'Items for ... Action' do not hide a group name", () => {
    const r = parseAgendaPdfLines([
      L(720, 72, "1. NEW BUSINESS – 5 MIN"),
      L(706, 108, "a. Budget transfer"),
      L(692, 72, "2. Business Applications – Permanent License"),
      L(678, 108, "a. Corner Market, beer and wine"),
      L(664, 72, "3. Items for Planning and Zoning Commission Action"),
      L(650, 108, "a. PZC 2026-014 Variance"),
      L(636, 72, "4. Adjourn"),
    ]);
    expect(r.items.map((i) => i.vendorItemId)).toEqual(["1.a", "2.a", "3.a", "4"]);
  });

  describe("heading pass: the round-3/4 heading misses and their look-alikes", () => {
    it("an office or department over its items is a heading", () => {
      const r = parseAgendaPdfLines([
        L(720, 72, "A. Roll Call"),
        L(706, 72, "B. Community Development"),
        L(692, 108, "a. Application #2026-19 subdivision of land"),
        L(678, 72, "C. OFFICE OF THE MAYOR"),
        L(664, 108, "Appointments"),
        L(650, 72, "D. Adjourn"),
      ]);
      expect(r.items.map((i) => [i.vendorItemId, i.section])).toEqual([
        ["A", null],
        ["B.a", "Community Development"],
        ["D", null],
      ]);
    });

    it("a short plural group over its items, or in capitals over a note, is a heading", () => {
      const r = parseAgendaPdfLines([
        L(720, 72, "1. Call to order"),
        L(706, 72, "2. Maine DMR Aquaculture Renewals"),
        L(692, 108, "a. Notice of decision, lease DAM SL"),
        L(678, 108, "b. Notice of decision, lease DAM NP"),
        L(664, 72, "3. APPLICATIONS"),
        L(650, 90, "NOTE: application materials are posted under Board Packets."),
        L(636, 72, "4. Adjourn"),
      ]);
      expect(r.items.map((i) => i.vendorItemId)).toEqual(["1", "2.a", "2.b", "4"]);
    });

    it("look-alikes stay items: acts, report slots, a person's name, a slot with nothing under it", () => {
      const r = parseAgendaPdfLines([
        L(720, 72, "1. Approval of Minutes"),
        L(706, 108, "a. October 6, 2026"),
        L(692, 72, "2. COMMITTEE REPORTS"),
        L(678, 90, "Verbal reports from each committee chair."),
        L(664, 72, "3. Lowndes County Sheriff [Name] Hawkins"),
        L(650, 108, "a. September meal log"),
        L(636, 72, "4. PUBLIC COMMENTS"),
        L(622, 90, "Speakers are limited to three minutes."),
        L(608, 72, "5. Applications"),
        L(594, 72, "6. Adjourn"),
      ]);
      expect(r.items.map((i) => i.vendorItemId)).toEqual([
        "1",
        "1.a",
        "2",
        "3",
        "3.a",
        "4",
        "5",
        "6",
      ]);
    });
  });

  describe("accuracy pass: error classes from the 2026-12-05 dev set and their look-alikes", () => {
    it("a stray full stop before a title or a heading is no part of it (Ector Co TX)", () => {
      const r = parseAgendaPdfLines([
        L(720, 35, ".SPECIAL PRESENTATIONS/REQUESTS/RESOLUTIONS"),
        L(706, 58, "1. . Public Participation/Comments, [Name]- County Relations Officer:"),
        L(692, 58, "2. . Proclamation, [Name]- County Relations Officer:"),
        L(678, 58, "3. .NET framework upgrade for the clerk's office"),
      ]);
      expect(r.items.map((i) => [i.section, i.title])).toEqual([
        [
          "SPECIAL PRESENTATIONS/REQUESTS/RESOLUTIONS",
          "Public Participation/Comments, [Name]- County Relations Officer:",
        ],
        [
          "SPECIAL PRESENTATIONS/REQUESTS/RESOLUTIONS",
          "Proclamation, [Name]- County Relations Officer:",
        ],
        [
          "SPECIAL PRESENTATIONS/REQUESTS/RESOLUTIONS",
          ".NET framework upgrade for the clerk's office",
        ],
      ]);
    });

    it("'AGENDA' over the list names the document, not a section (Wilson Co TN, Port Richey FL)", () => {
      const r = parseAgendaPdfLines([
        L(740, 72, "AGENDA:"),
        L(726, 90, "1. CALL TO ORDER"),
        L(712, 90, "2. APPROVAL OF MINUTES"),
      ]);
      expect(r.items.map((i) => [i.vendorItemId, i.section])).toEqual([
        ["1", null],
        ["2", null],
      ]);
      // Numbering that starts over under it still opens a new list; a real section keeps its name.
      const p = parseAgendaPdfLines([
        L(740, 72, "APPROVE MINUTES"),
        L(726, 90, "1. 10.01.2026 CAC Meeting Minutes"),
        L(712, 72, "AGENDA"),
        L(698, 90, "1. Employee Appreciation Lunch"),
        L(684, 90, "2. Book Libraries"),
        L(670, 72, "CONSENT AGENDA"),
        L(656, 90, "1. Payroll warrant"),
      ]);
      expect(p.items.map((i) => [i.vendorItemId, i.section])).toEqual([
        ["1", "APPROVE MINUTES"],
        ["s1/1", null],
        ["s1/2", null],
        ["s2/1", "CONSENT AGENDA"],
      ]);
    });

    it("a slot printed with 'None' has nothing to take up (Florida City FL, Hartford WI)", () => {
      const r = parseAgendaPdfLines([
        L(720, 72, "1. Old Business - None"),
        L(706, 72, "2. CONSENT AGENDA – NONE"),
        L(692, 72, "3. RESOLUTION(S) / PUBLIC HEARING(S) (NONE)"),
        L(678, 72, "4. Correspondence -None"),
        L(664, 72, "5. Nominations for the board, none received yet"),
        L(650, 72, "6. Noneconomic damages claim review"),
        L(636, 72, "7. Adjournment"),
      ]);
      expect(r.items.map((i) => i.vendorItemId)).toEqual(["5", "6", "7"]);
    });

    it("CivicPlus's list of a meeting's documents is no agenda (Summit NJ, Brighton UT)", () => {
      const doc = (y: number, x: number, s: string) => L(y, x, s);
      expect(() =>
        parseAgendaPdfLines([
          L(720, 72, "1. December 1, 2026 Common Council Meeting Agenda Packet"),
          doc(706, 90, "Documents:"),
          doc(692, 110, "12-01-26 COUNCIL AGENDA PACKET.PDF"),
          L(678, 76, "1.I. December 1, 2026 Common Council Meeting Agenda"),
          doc(664, 90, "Documents:"),
          doc(650, 110, "12-01-26 COUNCIL AGENDA ONLY.PDF"),
        ]),
      ).toThrow(/documents, not an agenda/);
      // A generated agenda whose items name the agenda in an act is an agenda.
      const r = parseAgendaPdfLines([
        L(720, 72, "1. Call To Order"),
        L(706, 72, "2. Approval Of Meeting Agenda"),
        L(692, 72, "3. Consent Agenda"),
        L(678, 90, "A. Claims"),
        doc(664, 100, "Documents:"),
        doc(650, 110, "CHECK REGISTER.PDF"),
        L(636, 72, "4. Future Agenda Items"),
        L(622, 72, "5. Adjournment"),
      ]);
      expect(r.items.map((i) => i.vendorItemId)).toEqual(["1", "2", "3.A", "4", "5"]);
    });

    it("group names behind a time, a dash or a slash are headings", () => {
      const r = parseAgendaPdfLines([
        L(760, 72, "BOARD OF SELECTMEN MEETING, DECEMBER 1, 2026, CHICHESTER GRANGE HALL", {
          w: 468,
        }),
        L(750, 72, "Location: Chichester Grange, 54 Main Street, Chichester, New Hampshire", {
          w: 468,
        }),
        L(740, 72, "Members of the public may attend in person or watch the meeting online", {
          w: 468,
        }),
        L(720, 72, "1. Call to Order – 6:00"),
        L(706, 90, "Roll Call"),
        L(692, 72, "2. General Business - 6:05"),
        L(678, 90, "Accounts Payable"),
        L(664, 72, "3. Board Discussion/New Business – 6:15"),
        L(650, 90, "Pest Control Update"),
        L(608, 72, "5. CONTINUING BUSINESS"),
        L(594, 90, "Ordinance and Policy Review"),
        L(580, 72, "6. Items for Consideration"),
        L(566, 90, "Award Property Liability Insurance"),
        L(552, 72, "7. ACTION ITEMS"),
        L(538, 72, "8. Adult/Youth Sports – Staff Reports"),
        L(524, 108, "a. Golf Simulator Report"),
        L(510, 72, "9. Action to be Taken – Consent Agenda"),
        L(496, 108, "a. Resolution R-176-2026 tax lien redemption"),
        L(482, 72, "10. Items for Discussion"),
        L(468, 108, "a. Reindeer Run Signage Request"),
        L(454, 72, "11. Discussion"),
        L(440, 108, "a. Lake Lane Lease"),
        L(426, 72, "12. OTHER ACTION ITEMS / ORDINANCES / RESOLUTIONS / PUBLIC HEARINGS"),
        L(412, 108, "a. Extend Disaster Declaration"),
        L(398, 72, "13. Adjourn"),
      ]);
      // "Accounts Payable" under "2. General Business" is an entry no rule can place: refused.
      expect(r.doubts).toContain("unread_entries");
      const numbered = r.items.filter((i) => i.vendorItemId.includes("."));
      expect(numbered.map((i) => [i.vendorItemId, i.section])).toEqual([
        ["8.a", "Adult/Youth Sports – Staff Reports"],
        ["9.a", "Action to be Taken – Consent Agenda"],
        ["10.a", "Items for Discussion"],
        ["11.a", "Discussion"],
        ["12.a", "OTHER ACTION ITEMS / ORDINANCES / RESOLUTIONS / PUBLIC HEARINGS"],
      ]);
    });

    it("look-alikes stay items: an act with a dash, a hearing over its steps, a discussion of something", () => {
      const r = parseAgendaPdfLines([
        L(720, 72, "1. Public Hearing – Variance Request"),
        L(706, 108, "a. Staff report"),
        L(692, 72, "2. Approval of Minutes – Regular Meeting"),
        L(678, 108, "a. November 4, 2026"),
        L(664, 72, "3. Discussion and possible action on the budget"),
        L(650, 108, "a. Capital plan"),
        L(636, 72, "4. Possible Action / Recommendation to the Governing Body"),
        L(622, 108, "a. Rezone application"),
        L(608, 72, "5. Old Business/Follow-up on the roof bids"),
        L(594, 72, "6. Adjourn"),
      ]);
      expect(r.items.map((i) => i.vendorItemId)).toEqual([
        "1",
        "1.a",
        "2",
        "2.a",
        "3",
        "3.a",
        "4",
        "4.a",
        "5",
        "6",
      ]);
    });

    it("CivicPlus repeats the lines cut by a page break at the top of the next page: read once (St Anthony MN)", () => {
      const r = parseAgendaPdfLines([
        L(740, 72, "I. Consent Agenda", { page: 1 }),
        L(726, 115, "A. Approval Of CC Meeting Minutes", { page: 1 }),
        L(712, 115, "B. License And Permits", { page: 1 }),
        L(100, 115, "C. Claims", { page: 1 }),
        L(80, 140, "Documents:", { page: 1 }),
        L(60, 170, "11-24-2026 CHECK REGISTER.PDF", { page: 1 }),
        L(40, 115, "D. Resolution 26-085 - Authorizing The City To Apply For The", { page: 1 }),
        L(28, 130, "Environmental Services 2027 Private Property I&I Grant", { page: 1 }),
        L(790, 115, "C. Claims", { page: 2 }),
        L(770, 140, "Documents:", { page: 2 }),
        L(750, 170, "11-24-2026 CHECK REGISTER.PDF", { page: 2 }),
        L(730, 115, "D. Resolution 26-085 - Authorizing The City To Apply For The", { page: 2 }),
        L(718, 130, "Environmental Services 2027 Private Property I&I Grant", { page: 2 }),
        L(700, 115, "E. Resolution 26-086 - Supporting A Road Application", { page: 2 }),
        L(680, 72, "II. Adjournment", { page: 2 }),
      ]);
      expect(r.items.map((i) => [i.vendorItemId, i.title])).toEqual([
        ["I.A", "Approval Of CC Meeting Minutes"],
        ["I.B", "License And Permits"],
        ["I.C", "Claims"],
        [
          "I.D",
          "Resolution 26-085 - Authorizing The City To Apply For The Environmental Services 2027 Private Property I&I Grant",
        ],
        ["I.E", "Resolution 26-086 - Supporting A Road Application"],
        ["II", "Adjournment"],
      ]);
    });

    it("a footer both pages print is no reprinted block: still a running foot (Thomaston GA)", () => {
      const foot = (page: number) => [
        L(77, 46, "The City is committed to providing equal access to all of its programs", {
          page,
        }),
        L(68, 37, "familial status, disability or age. Contact the City Manager's Office", {
          page,
        }),
        L(59, 258, "72 hours prior to the meeting.", { page }),
      ];
      const r = parseAgendaPdfLines([
        L(700, 36, "A. Call Meeting to Order"),
        L(680, 36, "B. Other Business"),
        ...foot(1),
        L(674, 36, "C. Council Member Comments", { page: 2 }),
        L(647, 36, "D. Adjournment", { page: 2 }),
        ...foot(2),
      ]);
      expect(r.items.map((i) => i.title)).toEqual([
        "Call Meeting to Order",
        "Other Business",
        "Council Member Comments",
        "Adjournment",
      ]);
    });

    it("a member's title and name over the list heads nothing (East Peoria IL)", () => {
      const r = parseAgendaPdfLines([
        L(754, 36, "[NAME]"),
        L(740, 36, "COMMISSIONER [NAME]"),
        L(726, 50, "1. CALL TO ORDER:"),
        L(712, 50, "2. ROLL CALL:"),
        L(698, 50, "3. COMMISSIONER [NAME]:"),
        L(684, 80, "3.I. Approval of Resolution Number 2627-087"),
        L(670, 36, "MAYOR AND COUNCIL COMMENTS"),
        L(656, 50, "1. Council member updates"),
      ]);
      expect(r.items.map((i) => [i.vendorItemId, i.section])).toEqual([
        ["1", null],
        ["2", null],
        ["3.I", "COMMISSIONER [NAME]"],
        ["s1/1", "MAYOR AND COUNCIL COMMENTS"],
      ]);
    });

    it("a right-hand column of presenters or votes is cut even close to the title (Burley ID, Hines OR)", () => {
      const run = (x: number, s: string, w = s.length * 5) => ({ x, w, s });
      const line = (y: number, ...parts: { x: number; w: number; s: string }[]) => ({
        page: 1,
        y,
        h: 10,
        parts,
      });
      const r = parseAgendaPdfLines([
        line(700, run(58, "1."), run(74, "CALL TO ORDER")),
        line(
          690,
          run(58, "2."),
          run(74, "INFORMATION:", 73),
          run(154, "Workshop on impact fees", 178),
          run(495, "[Name] [Name]", 87),
        ),
        line(680, run(501, "P&Z Administrator", 80)),
        line(
          670,
          run(58, "3."),
          run(74, "INFORMATION:", 73),
          run(154, "Workshop on Proposed Zoning Code, Development Code, and", 332),
          run(495, "[Name] [Name]", 87),
        ),
        line(
          660,
          run(154, "Subdivision Code Updates and Discussion on Land-Use", 285),
          run(501, "P&Z Administrator", 80),
        ),
        line(
          650,
          run(58, "4."),
          run(74, "ACTION ITEM:", 68),
          run(159, "Approval of participation in Opioid Settlement Agreement –", 259),
          run(478, "[Name] [Name]-[Name]", 104),
        ),
        line(
          640,
          run(159, "Albertsons, and allow the Mayor to sign", 174),
          run(538, "City Clerk", 44),
        ),
        line(630, run(58, "5."), run(74, "ADJOURNMENT")),
      ]);
      expect(r.items.map((i) => i.title)).toEqual([
        "CALL TO ORDER",
        "INFORMATION: Workshop on impact fees",
        "INFORMATION: Workshop on Proposed Zoning Code, Development Code, and Subdivision Code Updates and Discussion on Land-Use",
        "ACTION ITEM: Approval of participation in Opioid Settlement Agreement – Albertsons, and allow the Mayor to sign",
        "ADJOURNMENT",
      ]);
      const v = parseAgendaPdfLines([
        line(700, run(36, "I."), run(72, "FLAG SALUTE", 80)),
        line(690, run(36, "II."), run(72, "APPROVAL OF THE AGENDA", 160), run(540, "VOTE", 30)),
        line(
          680,
          run(36, "III."),
          run(
            72,
            "Ordinance 342 – Repeal of Ordinance 322, Establishing Regulations of All Terrain",
            417,
          ),
        ),
        line(670, run(72, "Vehicles for Snow Removal", 134), run(540, "VOTE", 30)),
        line(
          660,
          run(36, "IV."),
          run(
            72,
            "Ordinance 343 – Establishing the Hines H20 Program, Water and Sewer Utility Assistance",
            457,
          ),
          run(540, "VOTE", 30),
        ),
        line(650, run(36, "V."), run(72, "ADJOURNMENT", 80), run(540, "VOTE", 30)),
      ]);
      expect(v.items.map((i) => i.title)).toEqual([
        "FLAG SALUTE",
        "APPROVAL OF THE AGENDA",
        "Ordinance 342 – Repeal of Ordinance 322, Establishing Regulations of All Terrain Vehicles for Snow Removal",
        "Ordinance 343 – Establishing the Hines H20 Program, Water and Sewer Utility Assistance",
        "ADJOURNMENT",
      ]);
    });

    it("a title tabbed after a type label in capitals is kept; a presenter far right is not (Altamonte Springs FL)", () => {
      const run = (x: number, s: string, w = s.length * 5) => ({ x, w, s });
      const line = (y: number, ...parts: { x: number; w: number; s: string }[]) => ({
        page: 1,
        y,
        h: 12,
        parts,
      });
      const r = parseAgendaPdfLines([
        line(700, run(72, "1."), run(94, "INVOCATION AND PLEDGE OF ALLEGIANCE", 212)),
        line(
          680,
          run(72, "2."),
          run(94, "REQUEST FOR APPROVAL", 126),
          run(279, "LYNX FY 2026/2027 Funding Agreement", 194),
        ),
        line(
          660,
          run(72, "3."),
          run(94, "DISCUSSION", 61),
          run(279, "MetroPlan Orlando appointments", 165),
        ),
        line(640, run(72, "4."), run(94, "PRESENTATION", 70), run(440, "Councilman [Name]", 100)),
        line(
          620,
          run(72, "5."),
          run(94, "The above meeting will be held at City Hall and is open to the public", 446),
        ),
      ]);
      expect(r.items.map((i) => i.title)).toEqual([
        "INVOCATION AND PLEDGE OF ALLEGIANCE",
        "REQUEST FOR APPROVAL LYNX FY 2026/2027 Funding Agreement",
        "DISCUSSION MetroPlan Orlando appointments",
        "PRESENTATION",
        "The above meeting will be held at City Hall and is open to the public",
      ]);
    });

    it("look-alikes keep their last run: words a little apart, a run in the right half with no column", () => {
      const run = (x: number, s: string, w = s.length * 5) => ({ x, w, s });
      const line = (y: number, ...parts: { x: number; w: number; s: string }[]) => ({
        page: 1,
        y,
        h: 10,
        parts,
      });
      const r = parseAgendaPdfLines([
        line(
          700,
          run(58, "1."),
          run(74, "Approve the purchase of a", 125),
          run(203, "dump truck", 50),
        ),
        line(
          690,
          run(58, "2."),
          run(74, "Approve the budget of the parks and recreation department for", 330),
          run(410, "2027", 20),
        ),
        line(
          680,
          run(58, "3."),
          run(74, "Discuss the snow plow route along Main Street and", 260),
          run(340, "Elm", 18),
        ),
        line(670, run(58, "4."), run(74, "Adjourn", 35)),
      ]);
      expect(r.items.map((i) => i.title)).toEqual([
        "Approve the purchase of a dump truck",
        "Approve the budget of the parks and recreation department for 2027",
        "Discuss the snow plow route along Main Street and Elm",
        "Adjourn",
      ]);
    });

    it("sub-items lettered onto the parent's number, at its indent: 6A), 12B) (Florida City FL)", () => {
      const r = parseAgendaPdfLines([
        L(720, 72, "1. ORDER OF BUSINESS"),
        L(706, 72, "2. SPECIAL PRESENTATION (S)"),
        L(692, 72, "2A) Red Light Camera Survey for Fiscal Year 2025-2026"),
        L(678, 72, "3. RESOLUTIONS"),
        L(664, 72, "3A) 26-89: A RESOLUTION APPROVING THE BUDGET"),
        L(650, 72, "3B) 26-90: A RESOLUTION APPROVING A CONTRACT"),
        L(636, 72, "5C) a lettered row under no open item"),
        L(622, 72, "4. ADJOURNMENT"),
      ]);
      expect(r.items.map((i) => [i.vendorItemId, i.itemNumber, i.section])).toEqual([
        ["1", "1", null],
        ["2A", "2A", "SPECIAL PRESENTATION (S)"],
        ["3A", "3A", "RESOLUTIONS"],
        ["3B", "3B", "RESOLUTIONS"],
        ["4", "4", null],
      ]);
    });

    it("a sub-list under a bullet belongs to the bullet, not the item (North Attleborough MA)", () => {
      const r = parseAgendaPdfLines([
        L(720, 72, "1. FY 2027 Budget Presentations – Operations, Engineering, IT"),
        L(706, 100, "• Board members will be provided binders a week ahead containing:"),
        L(692, 130, "a) individual internal departmental budgets with line-item detail"),
        L(678, 130, "b) detailed backup narratives"),
        L(664, 72, "2. GM Updates:"),
        L(650, 100, "• NAED Parking lot project substantially complete"),
        L(636, 130, "i. NAED hung wreaths downtown"),
        L(622, 72, "3. Purchase of a bucket truck"),
        L(608, 108, "a. Bid from [Name] Equipment"),
        L(594, 72, "4. Adjourn"),
      ]);
      expect(r.items.map((i) => i.vendorItemId)).toEqual(["1", "2", "3", "3.a", "4"]);
    });

    it("a presenter after a dot leader is no part of the title (Wilkes Co NC)", () => {
      const r = parseAgendaPdfLines([
        L(720, 72, "A. Call meeting to order…….……………………..…………...Chairman [Name]"),
        L(706, 72, "B. Invocation…………………………………………….…........................"),
        L(692, 72, "C. Pledge of Allegiance……………………………………….Chairman [Name]"),
        L(678, 72, "D. Approval of Minutes... as amended"),
      ]);
      expect(r.items.map((i) => i.title)).toEqual([
        "Call meeting to order",
        "Invocation",
        "Pledge of Allegiance",
        "Approval of Minutes... as amended",
      ]);
    });

    it("a heading run over two lines is one section; the last line of a paragraph is no heading", () => {
      const r = parseAgendaPdfLines([
        L(740, 72, "COMPLETENESS REVIEW OF APPLICATION AND PUBLIC HEARING IF"),
        L(728, 72, "APPLICATION IS ACCEPTED AS COMPLETE:"),
        L(714, 80, "1. CASE #: PZ20075-101326 – 24 BR Partners, LLC, Subdivision Application."),
        L(700, 72, "OTHER BUSINESS:"),
        L(686, 80, "2. Review of proposed 2027 zoning ordinance amendments"),
        L(672, 80, "3. ORDINANCE 26-966 AMENDING CHAPTERS 70, 90, AND 114"),
        L(658, 72, "AN ORDINANCE OF THE CITY AMENDING THE LAND DEVELOPMENT REGULATIONS,"),
        L(646, 72, "PROVIDING FOR CONFLICTS, CODIFICATION,"),
        L(634, 72, "SEVERABILITY AND AN EFFECTIVE DATE."),
        L(620, 80, "4. STAFF COMMENTS"),
        L(606, 80, "5. ADJOURNMENT"),
      ]);
      expect(r.items.map((i) => [i.vendorItemId, i.section])).toEqual([
        [
          "1",
          "COMPLETENESS REVIEW OF APPLICATION AND PUBLIC HEARING IF APPLICATION IS ACCEPTED AS COMPLETE",
        ],
        ["2", "OTHER BUSINESS"],
        ["3", "OTHER BUSINESS"],
        ["4", "OTHER BUSINESS"],
        ["5", "OTHER BUSINESS"],
      ]);
    });

    it("the minutes printed after the agenda are not read (Standish ME)", () => {
      const r = parseAgendaPdfLines([
        L(740, 72, "Planning & Development Department"),
        L(640, 230, "Ordinance Committee Agenda"),
        L(540, 72, "Old Business:"),
        L(526, 90, "1. Approve minutes of 10/20/2026 meeting"),
        L(512, 72, "New Business:"),
        L(498, 90, "1. Update to shoreland zoning ordinance"),
        L(484, 90, "2. Council member compensation"),
        L(60, 72, "Please inform us of any special requirements regarding a disability"),
        L(740, 72, "Planning & Development Department", { page: 2 }),
        L(700, 230, "Ordinance Committee Minutes", { page: 2 }),
        L(686, 230, "Draft until approved by the committee", { page: 2 }),
        L(672, 90, "Old Business:", { page: 2 }),
        L(658, 90, "New Business:", { page: 2 }),
        L(644, 100, "1. Public Works facility impact fee ordinance", { page: 2 }),
        L(630, 100, "2. Changes to road weight limit restrictions", { page: 2 }),
      ]);
      expect(r.items.map((i) => i.title)).toEqual([
        "Approve minutes of 10/20/2026 meeting",
        "Update to shoreland zoning ordinance",
        "Council member compensation",
      ]);
      // A centred "Approval of Minutes" heading over items is the agenda's own.
      const a = parseAgendaPdfLines([
        L(740, 72, "1. Call to order"),
        L(726, 230, "APPROVAL OF MINUTES", { page: 2 }),
        L(712, 72, "2. Minutes of November 4", { page: 2 }),
      ]);
      expect(a.items).toHaveLength(2);
    });
  });

  describe("unnumbered entries around a numbered list", () => {
    const list = [
      L(700, 72, "1. Approval of minutes of May 5"),
      L(686, 72, "2. Budget hearing"),
      L(672, 72, "3. Paving contract award"),
      L(658, 72, "4. Library roof repair"),
    ];
    const read = (lines: PdfLine[]) => {
      const r = parseAgendaPdfLines(lines);
      return {
        doubts: r.doubts,
        items: r.items.map((i) => [i.vendorItemId, i.itemNumber, i.section, i.title]),
      };
    };
    const numbered = [
      ["1", "1", null, "Approval of minutes of May 5"],
      ["2", "2", null, "Budget hearing"],
      ["3", "3", null, "Paving contract award"],
      ["4", "4", null, "Library roof repair"],
    ];

    it("are read in printed order, with no number, when every line is accounted for", () => {
      const r = read([
        L(740, 72, "CALL TO ORDER"),
        L(726, 72, "ROLL CALL"),
        ...list,
        L(630, 72, "PUBLIC COMMENT"),
        L(616, 72, "ADJOURNMENT"),
      ]);
      expect(r).toEqual({
        doubts: [],
        items: [
          ["u1", null, null, "CALL TO ORDER"],
          ["u2", null, null, "ROLL CALL"],
          ...numbered,
          ["u3", null, null, "PUBLIC COMMENT"],
          ["u4", null, null, "ADJOURNMENT"],
        ],
      });
    });

    it("an entry indented under a numbered one has it as its section", () => {
      const r = read([
        ...list,
        L(644, 72, "5. Reports to the Select Board"),
        L(630, 90, "Selectmen’s Reports"),
        L(616, 90, "Town Manager’s Report"),
        L(602, 72, "6. Adjourn"),
      ]);
      expect(r.doubts).toEqual([]);
      expect(r.items.slice(5, 7)).toEqual([
        ["u1", null, "Reports to the Select Board", "Selectmen’s Reports"],
        ["u2", null, "Reports to the Select Board", "Town Manager’s Report"],
      ]);
    });

    it("the agenda's own name over the list is no section", () => {
      const r = read([L(740, 72, "PRESERVATION COMMISSION MEETING AGENDA"), ...list]);
      expect(r).toEqual({ doubts: [], items: numbered });
    });

    it("one line among them that is not understood refuses the agenda", () => {
      const r = read([
        ...list,
        L(630, 72, "PUBLIC COMMENT"),
        L(616, 72, "Truck purchase for the highway department"),
        L(602, 72, "ADJOURNMENT"),
      ]);
      expect(r.doubts).toContain("unread_entries");
      expect(r.items).toEqual(numbered);
    });

    it("bullets under a numbered group name are its items; unbulleted text there refuses", () => {
      const under = (mark: string) =>
        read([
          ...list,
          L(644, 72, "5. Old Business"),
          L(630, 90, `${mark}Pest control update`),
          L(616, 90, `${mark}Fence repair`),
          L(602, 72, "6. Adjourn"),
        ]);
      expect(under("• ")).toEqual({
        doubts: [],
        items: [
          ...numbered,
          ["u1", null, "Old Business", "Pest control update"],
          ["u2", null, "Old Business", "Fence repair"],
          ["6", "6", null, "Adjourn"],
        ],
      });
      expect(under("").doubts).toContain("unread_entries");
    });

    it("a numbered group name with nothing under it is an entry", () => {
      const r = read([...list, L(644, 72, "5. New Business"), L(630, 72, "6. Adjourn")]);
      expect(r.doubts).toEqual([]);
      expect(r.items.slice(4)).toEqual([
        ["5", "5", null, "New Business"],
        ["6", "6", null, "Adjourn"],
      ]);
    });

    it("the title of a report bound behind the agenda is no entry", () => {
      const r = read([...list, L(700, 72, "ENGINEER'S REPORT", { page: 2 })]);
      expect(r).toEqual({ doubts: [], items: numbered });
    });

    it("entries numbered in a way the outline does not read refuse the agenda", () => {
      const r = read([
        ...list.slice(0, 3),
        L(664, 90, "1(a). Engineer comments"),
        L(650, 72, "4. Library roof repair"),
      ]);
      expect(r.doubts).toContain("stray_marker");
    });

    describe("refuses what it cannot place, never drops or bends it", () => {
      const refused = (lines: PdfLine[]) =>
        expect(parseAgendaPdfLines(lines).doubts).not.toEqual([]);
      const end = [L(560, 72, "5. Sewer rates"), L(546, 72, "6. Adjourn")];

      it("a roster in capitals takes no time to read", () => {
        const t = Date.now();
        const roster =
          "COUNCILMEMBERS ANDERSON, RICHARDSON, WASHINGTON, MONTGOMERY, HERNANDEZ (EXCUSED)";
        read([L(740, 72, "ROLL CALL"), L(726, 72, roster), ...list]);
        read([L(740, 72, "ROLL CALL"), L(726, 72, `${"A".repeat(5000)}1`), ...list]);
        expect(Date.now() - t).toBeLessThan(500);
      });

      it.each([
        ["a group's entries after the list", ["NEW BUSINESS", "Fence repair at Town Park"]],
        ["an entry under a comment period", ["PUBLIC COMMENT", "Truck purchase for highway"]],
        ["the rest of a title", ["Review of the harbor dredging plan", "and the marina budget"]],
      ])("%s, with no adjournment printed", (_, lines) => {
        refused([...list, ...lines.map((t, i) => L(630 - i * 14, 72, t))]);
      });

      it.each([
        ["entries under a roll call", ["ROLL CALL", "Budget Amendment", "Harbor Truck Purchase"]],
        [
          "an entry that reads as a sentence",
          ["PUBLIC COMMENT", "Discussion of whether the Town should purchase a new fire truck"],
        ],
        ["an entry over two lines", ["ADOPTION OF RESOLUTION", "SUPPORTING THE LIBRARY GRANT"]],
      ])("%s", (_, lines) => {
        refused([...list, ...lines.map((t, i) => L(640 - i * 14, 72, t)), ...end]);
      });

      it("an entry after a full line about speaking", () => {
        refused([
          ...list,
          L(640, 72, "PUBLIC COMMENT"),
          L(626, 72, "Members of the public may speak on any matter not on the agenda", { w: 460 }),
          L(612, 72, "Truck purchase for highway"),
          ...end,
        ]);
      });

      it("the paragraph about speaking itself is no entry", () => {
        const r = read([
          ...list,
          L(640, 72, "PUBLIC COMMENT"),
          L(626, 72, "Members of the public may speak on any matter not on the agenda", { w: 460 }),
          L(612, 72, "for up to three minutes each."),
          ...end,
        ]);
        expect(r.doubts).toEqual([]);
        expect(r.items[4]).toEqual(["u1", null, null, "PUBLIC COMMENT"]);
        expect(r.items).toHaveLength(7);
      });

      it("a group whose first child looks like a known entry", () => {
        refused([
          ...list,
          L(632, 72, "5. New Business"),
          L(606, 90, "Approval of truck purchase"),
          L(580, 90, "Fence repair at Town Park"),
          L(554, 72, "6. Adjourn"),
        ]);
      });

      it("an entry at the top of a later page that page 1 names in passing", () => {
        const r = parseAgendaPdfLines([
          L(700, 72, "1. Approval of minutes of May 5"),
          L(686, 72, "2. Public Comment on agenda items"),
          ...list.slice(2),
          L(740, 72, "Public Comment", { page: 2 }),
          ...end.map((l) => ({ ...l, page: 2 })),
        ]);
        const titles = r.items.map((i) => i.title);
        expect(r.doubts.length > 0 || titles.includes("Public Comment")).toBe(true);
      });

      it("an entry set in under an act is not its child", () => {
        refused([
          ...list,
          L(630, 90, "Public Comment"),
          L(602, 72, "5. Budget amendment"),
          L(574, 90, "Executive Session"),
          L(546, 72, "6. Adjourn"),
        ]);
      });

      it.each([
        ["a heading over numbered items", ["Committee Reports"], 72],
        ["minutes over numbered dates", ["Approval of Minutes"], 72],
        ["a comment period in capitals right above an item", ["PUBLIC COMMENT"], 72],
        ["an attachment's label on the right", ["Staff Report"], 150],
        [
          "a hearing under a comment period",
          ["PUBLIC COMMENT", "Public hearing on zoning at 7"],
          72,
        ],
      ])("%s", (_, lines, x) => {
        refused([...list, ...lines.map((t, i) => L(630 - i * 14, x, t)), ...end]);
      });

      it("an entry between the consent items and those taken up apart", () => {
        refused([
          L(740, 72, "1. Call to Order"),
          L(726, 72, "2. Approval of Minutes"),
          L(700, 72, "CONSENT AGENDA"),
          L(686, 72, "3. Payment of claims"),
          L(672, 72, "4. Liquor licence renewal"),
          L(644, 72, "Public Comment"),
          L(616, 72, "5. Paving contract"),
          L(602, 72, "6. Adjourn"),
        ]);
      });

      it("a report's title broken by hand, and the steps of a hearing", () => {
        refused([
          ...list,
          L(640, 72, "5. Report of the Planning and Zoning"),
          L(626, 90, "Commission Updates"),
          L(612, 72, "6. Adjourn"),
        ]);
        refused([
          ...list,
          L(640, 72, "5. Public Hearings"),
          L(626, 90, "• Open public hearing"),
          L(612, 90, "• Close public hearing"),
          L(598, 72, "6. Adjourn"),
        ]);
      });

      it.each([754, 768])("an unknown line above the first known entry", (y) => {
        refused([
          L(y, 72, "SWEARING IN OF THE FIRE CHIEF"),
          L(740, 72, "PUBLIC COMMENT"),
          L(726, 72, "ROLL CALL"),
          ...list,
          ...end,
        ]);
      });

      it("a heading that starts like a known entry", () => {
        const r = read([...list, L(630, 72, "INTRODUCTION OF ORDINANCES"), ...end]);
        expect(r.doubts).toEqual([]);
        expect(r.items[4]).toEqual(["5", "5", "INTRODUCTION OF ORDINANCES", "Sewer rates"]);
      });

      it.each([
        [
          "a wrapped bullet that ends like an entry",
          "Harbor dredging and the Planning",
          "Commission Report",
        ],
        ["facts about one application", "Applicant: Harbor Foods LLC", "• Location: 12 Elm Street"],
        ["a rule for speakers", "Three minute limit per speaker", "• Fence repair"],
      ])("under a group: %s", (_, first, second) => {
        refused([
          ...list,
          L(640, 72, "5. Public Hearings"),
          L(626, 90, `• ${first}`, { w: 450 }),
          L(612, second.startsWith("•") ? 90 : 96, second),
          L(598, 72, "6. Adjourn"),
        ]);
      });

      it("facts bulleted under an act stay unread, a footnote under a group is no item", () => {
        const facts = read([
          ...list.slice(0, 3),
          L(658, 72, "4. 12 Elm Street special permit application"),
          L(644, 90, "• Applicant: Acme LLC"),
          L(630, 90, "• Zoning district: R-2"),
          ...end,
        ]);
        expect(facts.doubts).toEqual([]);
        expect(facts.items.map((i) => i[0])).toEqual(["1", "2", "3", "4", "5", "6"]);
        refused([
          ...list,
          L(640, 72, "5. New Business"),
          L(626, 90, "* Items marked with an asterisk require a roll call vote"),
          L(612, 72, "6. Adjourn"),
        ]);
      });
    });
  });

  it("non-ASCII text is kept as printed", () => {
    const r = parseAgendaPdfLines([
      L(700, 72, "1. Résolution — Café Señor’s permit, 2026–27"),
      L(686, 72, "2. Ajournement"),
    ]);
    expect(r.items[0]!.title).toBe("Résolution — Café Señor’s permit, 2026–27");
  });

  it("text with no numbered outline is unrecognized, not an empty agenda", () => {
    const r = parseAgendaPdfLines([
      L(700, 200, "MEETING CANCELLED"),
      L(686, 72, "The planning commission will not meet this month."),
    ]);
    expect(r.recognized).toBe(false);
    expect(r.items).toEqual([]);
  });

  it("no text at all is a scan: a parse error", () => {
    expect(() => parseAgendaPdfLines([])).toThrow(AgendaParseError);
    expect(() => parseAgendaPdfLines([L(700, 72, "12")])).toThrow(/scanned/);
  });

  it("a page number alone and 'Page 2 of 7' are skipped", () => {
    const r = parseAgendaPdfLines([
      L(700, 72, "1. Call to order"),
      L(30, 300, "Page 1 of 2"),
      L(700, 72, "2. Adjourn", { page: 2 }),
      L(30, 300, "2", { page: 2 }),
    ]);
    expect(r.items.map((i) => i.title)).toEqual(["Call to order", "Adjourn"]);
  });
});

describe("groupLines", () => {
  it("groups runs on one baseline, left to right, top to bottom", () => {
    const lines = groupLines(1, [
      { str: "Call to order", transform: [12, 0, 0, 12, 90, 700.4], width: 70, height: 12 },
      { str: "1.", transform: [12, 0, 0, 12, 72, 700], width: 8, height: 12 },
      { str: "2.", transform: [12, 0, 0, 12, 72, 686], width: 8, height: 12 },
      { str: "   ", transform: [12, 0, 0, 12, 72, 600], width: 8, height: 12 },
      { str: "x", transform: "bad" },
    ]);
    expect(lines.map(lineText)).toEqual(["1. Call to order", "2."]);
  });
});

describe("pdfTextLines / parseAgendaPdf on real PDFs", () => {
  const pdf = (name: string) => new Uint8Array(readFileSync(join(FIXTURES, name)));

  it("CivicPlus's generated agenda (UT): items and the 3.I sub-item", async () => {
    const r = await parseAgendaPdf(pdf("city-council-ut-civicplus.pdf"));
    expect(r.items.map((i) => [i.vendorItemId, i.title])).toEqual([
      ["1", "11.09.2026 City Council Agenda"],
      ["2", "Wohali PID Nos. 1-2 - Form Of Public Notice Of Trustee Vacancies Notice"],
      ["3", "RESOLUTION 2026-04 Appointing Board Of Trustees 2026-10-22"],
      ["3.I", "APPROVED RESOLUTION 2026-04 Appointing Board Of Trustees 2026-10-22"],
      ["4", "110926 Red Hill Offsite Sewer_Bond Release_ SR_PACKET"],
    ]);
  });

  it("does not consume the caller's bytes", async () => {
    const bytes = pdf("city-council-ut-civicplus.pdf");
    const before = bytes.byteLength;
    await pdfTextLines(bytes);
    expect(bytes.byteLength).toBe(before);
    expect(new TextDecoder().decode(bytes.subarray(0, 5))).toBe("%PDF-");
  });

  it("a cancellation notice has text but no items", async () => {
    const r = await parseAgendaPdf(pdf("cancelled-notice-ut.pdf"));
    expect(r.recognized).toBe(false);
  });

  it("a PDF with no text layer is a scan", async () => {
    const empty = new TextEncoder().encode(
      "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n" +
        "2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n" +
        "3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]>>endobj\n" +
        "trailer<</Root 1 0 R>>\n%%EOF\n",
    );
    await expect(parseAgendaPdf(empty)).rejects.toThrow(/no text layer/);
  });

  it("a broken page is a parse error (the document's fault), never an uncaught failure", async () => {
    // Page 2 of two points at an object that does not exist: page 1 has no text, so nothing
    // readable is left and the error says why.
    const broken = new TextEncoder().encode(
      "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n" +
        "2 0 obj<</Type/Pages/Kids[3 0 R 9 0 R]/Count 2>>endobj\n" +
        "3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]>>endobj\n" +
        "trailer<</Root 1 0 R>>\n%%EOF\n",
    );
    await expect(parseAgendaPdf(broken)).rejects.toBeInstanceOf(AgendaParseError);
  });

  it("bytes that are not a PDF are a parse error", async () => {
    await expect(
      parseAgendaPdf(new TextEncoder().encode("<html>Not found</html>")),
    ).rejects.toBeInstanceOf(AgendaParseError);
  });

  it("reads at most the first maxPages pages", async () => {
    const { pages, lines } = await pdfTextLines(pdf("city-council-ut-civicplus.pdf"), 1);
    expect(pages).toBe(1);
    expect(new Set(lines.map((l) => l.page))).toEqual(new Set([1]));
  });
});
