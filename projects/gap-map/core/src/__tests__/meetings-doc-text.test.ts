import { describe, expect, it } from "vitest";
import {
  DOC_TEXT_CONTRADICTIONS,
  DOC_TEXT_MAX_CHARS,
  DOC_TEXT_REASONS,
  DOC_TEXT_REASON_STATUS,
  DOC_TEXT_STATUSES,
  DOC_TEXT_VERDICTS,
  MAX_DOC_TEXTS_POST,
  MAX_MEETING_DOCUMENT_BYTES,
  MEETINGS_DOC_TEXT_FLOW,
  MEETING_DOCUMENTS_BUDGET_BYTES,
  MEETING_DOCUMENT_SOURCE,
  classifyDocText,
  documentsByGovernment,
  latestDocTexts,
  meetingDocumentFilename,
  parseDocTexts,
  recordDocTexts,
  storeMeetingDocument,
  type DocTextGovernment,
  type DocTextRow,
} from "../meetings-doc-text.js";
import { migratedD1 } from "./sqlite-d1.js";

const portVue: DocTextGovernment = { name: "PORT VUE BOROUGH", gov_type: "municipal", state: "PA" };
const row = (over: Partial<DocTextRow> = {}): DocTextRow => ({
  meeting_date: "2025-02-03",
  title: "Agenda – February 3rd, 2025",
  body: "Borough Council",
  ...over,
});

// Trimmed page-1 texts in the shape unpdf gives (items joined by spaces).
const PORT_VUE_AGENDA =
  "PORT VUE BOROUGH COUNCIL REGULAR MEETING AGENDA Monday, February 3, 2025 7:00 PM " +
  "1. Call to Order 2. Pledge of Allegiance 3. Roll Call 4. Approval of the minutes of " +
  "January 6, 2025 5. Public Comment 6. Mayor's Report 7. Solicitor's Report";
const GORDON_AGENDA =
  "GORDON BOROUGH COUNCIL MEETING AGENDA February 3, 2025 6:30 PM Call to Order Pledge of " +
  "Allegiance Roll Call Approval of Minutes Treasurer's Report Correspondence Old Business " +
  "New Business Adjournment";

describe("classifyDocText", () => {
  it("reads the row's date through a scanner's l and spaces around slashes (2026-12-22)", () => {
    const minutes = (date: string) =>
      `DRAFT: 02.11.25 PORT VUE BOROUGH COUNCIL minutes ${date} meeting. Present were all members.`;
    for (const date of ["of 2 /3/2025", "of 2 / 3 / 2025"]) {
      expect(classifyDocText(row(), portVue, minutes(date)), date).toEqual({ verdict: "fits" });
    }
    const l3th = "PORT VUE BOROUGH COUNCIL filed 10/3/2025. On this, the l3th day of October 2025,";
    expect(classifyDocText(row({ meeting_date: "2025-10-13" }), portVue, l3th)).toEqual({
      verdict: "fits",
    });
    // Spaced two-digit numbers are lots and votes as often as dates.
    expect(
      classifyDocText(row(), portVue, "PORT VUE BOROUGH COUNCIL Lots 4 / 5 / 26 reviewed"),
    ).not.toMatchObject({ verdict: "contradicts" });
    // The same forms naming another day still contradict.
    expect(
      classifyDocText(row(), portVue, "PORT VUE BOROUGH COUNCIL minutes of 3 / 3 / 2025 meeting"),
    ).toMatchObject({ verdict: "contradicts", reason: "other_date", detail: "2025-03-03" });
  });

  it("the right document fits", () => {
    expect(classifyDocText(row(), portVue, PORT_VUE_AGENDA)).toEqual({ verdict: "fits" });
  });

  it("another government's document under a correct-looking name contradicts (Port Vue PA)", () => {
    expect(classifyDocText(row(), portVue, GORDON_AGENDA)).toEqual({
      verdict: "contradicts",
      reason: "other_government",
      detail: "gordon",
    });
  });

  it("another month's document contradicts the row's date", () => {
    const march =
      "PORT VUE BOROUGH COUNCIL REGULAR MEETING AGENDA Monday, March 3, 2025 7:00 PM " +
      "1. Call to Order 2. Approval of the minutes of February 3, 2025";
    // February 3 is named, as the minutes up for approval: that is no proof of another meeting.
    expect(classifyDocText(row(), portVue, march)).toEqual({ verdict: "fits" });
    const april =
      "PORT VUE BOROUGH COUNCIL REGULAR MEETING AGENDA Monday, April 7, 2025 7:00 PM " +
      "1. Call to Order 2. Approval of the minutes of March 3, 2025";
    expect(classifyDocText(row(), portVue, april)).toEqual({
      verdict: "contradicts",
      reason: "other_date",
      detail: "2025-04-07",
    });
  });

  it("the meeting's date in any common form fits", () => {
    const forms = [
      "Port Vue Borough Council Agenda 02/03/2025 7 PM",
      "Port Vue Borough Council Agenda 2/3/25 posted 1/30/25",
      "Port Vue Borough Council Agenda Monday, Feb. 3rd at 7:00 PM. Posted January 28, 2025",
      "Port Vue Borough Council minutes of the meeting held on the 3rd day of February, 2025",
      "Port Vue Borough Council Agenda 2025-02-03",
    ];
    for (const text of forms) {
      expect(classifyDocText(row(), portVue, text), text).toEqual({ verdict: "fits" });
    }
  });

  it("a posting date is not the meeting's", () => {
    const text = "Port Vue Borough Council Agenda Posted on January 28, 2025 Regular Meeting";
    // No meeting date at all, only a posting date: nothing contradicts.
    expect(classifyDocText(row(), portVue, text)).toEqual({ verdict: "no_signal" });
  });

  it("a date deep in the page, not the header's, decides nothing", () => {
    const filler = " Item of business discussed at length.".repeat(30);
    const text = `PORT VUE BOROUGH COUNCIL REGULAR MEETING AGENDA${filler} Next meeting April 7, 2025`;
    expect(classifyDocText(row(), portVue, text)).toEqual({ verdict: "no_signal" });
  });

  it("another meeting type contradicts the row's (Riverdale's special minutes in a COW row)", () => {
    const special =
      "VILLAGE OF RIVERDALE SPECIAL MEETING MINUTES July 12, 2022 The special meeting of the " +
      "Board of Trustees was called to order at 6:00 PM";
    const riverdale: DocTextGovernment = {
      name: "VILLAGE OF RIVERDALE",
      gov_type: "municipal",
      state: "IL",
    };
    const cow = {
      meeting_date: "2022-07-12",
      title: "Committee of the Whole Meeting",
      body: "Board of Trustees",
    };
    expect(classifyDocText(cow, riverdale, special)).toEqual({
      verdict: "contradicts",
      reason: "other_type",
      detail: "special",
    });
    // The row's own type anywhere on the page, or a row naming no type, decides nothing.
    expect(
      classifyDocText(
        cow,
        riverdale,
        `${special} followed by the Committee of the Whole meeting at 7:00 PM`,
      ),
    ).toEqual({ verdict: "fits" });
    expect(classifyDocText({ ...cow, title: "Minutes" }, riverdale, special)).toEqual({
      verdict: "fits",
    });
    // A workshop held as a special meeting is both (Mikado MI).
    expect(classifyDocText({ ...cow, title: "Workshop" }, riverdale, special).verdict).not.toBe(
      "contradicts",
    );
  });

  it("a page with no text, or too little to read, is unreadable and never contradicts", () => {
    expect(classifyDocText(row(), portVue, "")).toEqual({ verdict: "unreadable" });
    expect(classifyDocText(row(), portVue, "   \n  ")).toEqual({ verdict: "unreadable" });
    // A scan's stray OCR-less marks.
    expect(classifyDocText(row(), portVue, "Page 1 of 3 ~ . .")).toEqual({
      verdict: "unreadable",
    });
  });

  it("a page naming no other government is no proof the name is missing (logo as an image)", () => {
    const text =
      "BOROUGH COUNCIL REGULAR MEETING AGENDA February 3, 2025 Call to Order Pledge of Allegiance";
    expect(classifyDocText(row(), portVue, text)).toEqual({ verdict: "fits" });
    // "The Township", "Charter Township", "the Borough of" with no name: no other government.
    const generic =
      "THE TOWNSHIP BOARD and the Borough Planning Commission AGENDA February 3, 2025 Roll call";
    expect(classifyDocText(row(), portVue, generic)).toEqual({ verdict: "fits" });
  });

  it("a county, school district or authority named in the header is no other government", () => {
    const text =
      "PORT VUE BOROUGH Allegheny County, Pennsylvania COUNCIL AGENDA February 3, 2025 " +
      "South Allegheny School District report";
    expect(classifyDocText(row(), portVue, text)).toEqual({ verdict: "fits" });
    const noOwn =
      "Allegheny County Pennsylvania COUNCIL AGENDA February 3, 2025 Municipal Authority of " +
      "Westmoreland County report";
    expect(classifyDocText(row(), portVue, noOwn)).toEqual({ verdict: "fits" });
  });

  it("names are matched loosely: Saint/St., Mount/Mt., run-together, Township of X", () => {
    const stJoseph: DocTextGovernment = {
      name: "CITY OF ST JOSEPH",
      gov_type: "municipal",
      state: "MI",
    };
    const text =
      "City of Saint Joseph City Commission Regular Meeting Agenda February 3, 2025 " +
      "City of Benton Harbor joint item";
    expect(classifyDocText(row(), stJoseph, text)).toEqual({ verdict: "fits" });
    const twp: DocTextGovernment = {
      name: "TOWNSHIP OF HUNTINGTON",
      gov_type: "township",
      state: "PA",
    };
    expect(
      classifyDocText(
        row(),
        twp,
        "HUNTINGTONTOWNSHIP BOARD OF SUPERVISORS AGENDA February 3, 2025 Village of X",
      ),
    ).toEqual({ verdict: "fits" });
    expect(
      classifyDocText(
        row(),
        twp,
        "Franklin Township Board of Supervisors Agenda February 3, 2025 Roll call",
      ),
    ).toEqual({ verdict: "contradicts", reason: "other_government", detail: "franklin" });
  });

  it("projection false positives (2026-12-05 sample): people and offices are no government", () => {
    const sayre: DocTextGovernment = {
      name: "BOROUGH OF SAYRE",
      gov_type: "municipal",
      state: "PA",
    };
    const date = { meeting_date: "2019-09-25", title: "Council Minutes", body: null };
    const texts = [
      // A person's name before an office (Cleona, Girard, West Salem, Sayre).
      "September 25, 2019 Also attending were Mayor Larry Minnich, Solicitor Colleen Gallo Borough Clerk, Melody Vanderveer",
      "September 25, 2019 Also present is Tiffany Kramer, Township Zoning Officer and Township Supervisor",
      "September 25, 2019 Present: Herb Aleckson, Village Attorney Bryant Klos",
      "September 25, 2019 Gil Crossett, Fire Chief; Elizabeth Fice, Borough Treasurer; Blane Lathrop",
      // A label before the type (Tioga, Sayre), a place's building or easement (Brandon, South Jacksonville).
      "September 25, 2019 Accept all active resignations to the borough right now including: Borough Council President, Steve Hazlett Borough Council member",
      "Meeting Description: Borough Council Meeting Date: Wednesday, September 25, 2019",
      "September 25, 2019 held at the 106 Mallard Ln Township Garage with Supervisors present",
      "September 25, 2019 3. Cunningham – First Christian Church Village Easement 4. Animal Control",
      "MINUTES BOROUGH COUNCIL SEPTEMBER 25, 2019 The Council Meeting was held in-person at Borough Hall.",
    ];
    for (const t of texts) expect(classifyDocText(date, sayre, t), t).toEqual({ verdict: "fits" });
    // Another municipality's governing body in the title block is (Millen's minutes on Jenkins County's site).
    const jenkins: DocTextGovernment = { name: "JENKINS COUNTY", gov_type: "county", state: "GA" };
    expect(
      classifyDocText(
        { meeting_date: "2025-10-07", title: "Agenda Regular Meeting", body: null },
        jenkins,
        "Council Minutes Millen City Council October 7, 2025 A regular meeting of the Millen City Council was held",
      ),
    ).toEqual({ verdict: "contradicts", reason: "other_government", detail: "millen" });
  });

  it("projection false positives: dates that are not the document's own meeting", () => {
    const southport: DocTextGovernment = {
      name: "CITY OF SOUTHPORT",
      gov_type: "municipal",
      state: "IN",
    };
    const sept = { meeting_date: "2023-09-11", title: "Agenda", body: null };
    const notOwn = [
      // Minutes up for approval (Southport, Middlefield, La Paz with OCR'd zeros, Buchanan, Enfield, Auburn).
      "City of Southport REDEVELOPMENT COMMISSION Call to Order Roll Call Approve Minutes of previous meeting (8/14/2023) Financial Reports",
      "Russell McClure called the meeting to order at 7:00 PM. Southport. Winslow made a motion to approve the minutes of the August 14, 2023, meeting.",
      "Village of Southport Finance Committee Minutes Septemer 11, 2023 Page 1 of 3 Approval of Minutes: July 9, 2023 meeting minutes were presented",
      "Southport Commission Mecting (Regular) 9/11/2O23 @ 4:00pm 4. App.oval of the minutes from August 7, 2023, regular meeting",
      "SOUTHPORT BOARD REGULAR MEETING TUESDAY, SE P T 11 A G E N DA 1. PLEDGE 2. APPROVE MINUTES: February 25, 2023 Workshop Meeting April 22, 2023 Workshop Meeting May 6, 2023 Board Meeting",
      "Southport Board Meeting Septembr 11, 2023 Adoption of Minutes- May 19, 2023 minutes",
      // Minutes moved for approval, a minutes item, the next meeting (East Pittsburgh, Mendota, Southport).
      "CITY OF SOUTHPORT AGENDA FOR THE COUNCIL MEETING 6. Meeting Minutes: a. A motion to approve the July 14, 2023, Agenda Meeting Minutes.",
      "SOUTHPORT PLANNING COMMISSION AGENDA 1. Call to Order 3. Minutes a. October 30, 2022 Regular Meeting Minutes 4. Public Hearings",
      "City of Southport Redevelopment Commission Old Business New Business Next Meeting ● Monday, (10/13/2023) – 7 pm",
      // A posting certificate or a version stamp (Hillsboro, Pentland).
      "I, the undersigned authority, do hereby certify that this Notice of Meeting of the City of Southport was posted on the following date and time: 09/05/2023 at 1:00 PM",
      "SOUTHPORT BOARD R EGULAR M EETING A GENDA S EPTEMBER 11, 2023 Page 1 of 1 Version 5/2/2023 8:47:00 AM Call to Order",
      // The document's own typo: a weekday its date does not fall on (East Pittsburgh, Colburn,
      // Mendota), or the row's month and day in another year (Yellow Springs).
      "CITY OF SOUTHPORT AGENDA FOR THE COUNCIL MEETING MONDAY, SEPTEMBER 6, 2023 – 6:30 PM",
      "CITY OF SOUTHPORT SPECIAL COUNCIL MEETING Monday September 11, 2022 Call to order",
    ];
    for (const t of notOwn) {
      expect(classifyDocText(sept, southport, t).verdict, t).not.toBe("contradicts");
    }
    // A minutes document's own heading date still counts (St. Ignace's "MINUTES September 13").
    expect(
      classifyDocText(
        { meeting_date: "2023-09-23", title: "Minutes", body: null },
        { name: "TOWNSHIP OF ST IGNACE", gov_type: "township", state: "MI" },
        "ST. IGNACE TOWNSHIP REGULAR MEETING MINUTES September 13, 2023 The regular meeting was called to order",
      ),
    ).toMatchObject({ verdict: "contradicts", detail: "2023-09-13" });
    // A weekday that fits its date still names another meeting (Chartiers' June 24 agenda, a Tuesday).
    expect(
      classifyDocText(
        sept,
        southport,
        "CITY OF SOUTHPORT COUNCIL MEETING Tuesday, June 24, 2025 AGENDA",
      ),
    ).toMatchObject({ verdict: "contradicts", reason: "other_date", detail: "2025-06-24" });
  });

  it("hand-check sample false positives (seed 20261206)", () => {
    // Lyndon Station WI: "Special Meeting Minutes" up for approval names no type of this meeting.
    const lyndon: DocTextGovernment = {
      name: "VILLAGE OF LYNDON STATION",
      gov_type: "municipal",
      state: "WI",
    };
    const regular = {
      meeting_date: "2026-05-11",
      title: "05-11-2026 Regular Board Meeting Agenda",
      body: null,
    };
    for (const t of [
      "VILLAGE BOARD MEETING NOTICE IS HEREBY GIVEN that a Village Board Meeting for the Village of Lyndon Station will be held on May 11, 2026 6:30 p.m. 1. Call to Order 2. Approval of Village Board Minutes from March 9 th , 2026, April 9th, 2026, Special Meeting Minutes",
      "VILLAGE OF LYNDON STATION Board Meeting Minutes May 11, 2026 Call to Order/Roll Call Pledge of Allegiance Discussion and/or Approval of Village Board Minutes from March 9 th and April 9 th Special Meeting",
    ]) {
      expect(classifyDocText(regular, lyndon, t), t).toEqual({ verdict: "fits" });
    }
    // Bainbridge OH: a two-digit year after the row's month and day ("December 17, 18").
    const bainbridge: DocTextGovernment = {
      name: "TOWNSHIP OF BAINBRIDGE",
      gov_type: "township",
      state: "OH",
    };
    expect(
      classifyDocText(
        { meeting_date: "2018-12-17", title: "Open File", body: null },
        bainbridge,
        "Board of Trustees Regular Monday, December 17, 18 1 The Bainbridge Township Board of Trustees met in regular session at the Bainbridge Town Hall on November 26, 2018.",
      ),
    ).toEqual({ verdict: "fits" });
    // Another year's two digits are no match.
    expect(
      classifyDocText(
        { meeting_date: "2018-12-17", title: "Open File", body: null },
        bainbridge,
        "Bainbridge Township Board of Trustees Regular Monday, December 17, 19 met on November 26, 2019.",
      ).verdict,
    ).toBe("contradicts");
  });

  it("independent review: an item, a neighbour or an odd date shape is no contradiction", () => {
    const reg = row({ title: "Regular Council Meeting" });
    const fine = [
      // Meeting types named in agenda items, not the title.
      "Port Vue Borough Council Meeting Agenda February 3, 2025 7:00 PM 1. Call to Order 2. Pledge 3. Roll Call 4. Approval of the minutes of the January 13, 2025 Special Meeting",
      "Borough of Port Vue Council Agenda Monday, February 3, 2025 Announcements: Council will hold a work session on February 10, 2025",
      "Port Vue Council Agenda February 3, 2025 1. Call to order 2. Committee of the Whole report 3. Old business",
      "Port Vue Agenda February 3, 2025 Council Meeting 7 PM. Next Work Session: February 17, 2025",
    ];
    for (const t of fine) expect(classifyDocText(reg, portVue, t).verdict, t).toBe("fits");
    // Another municipality named in an item, or "town of residence", with no own name on the page.
    const neighbours = [
      "Council Agenda February 3, 2025 1. Call to order 2. Roll call 3. Pledge 4. Public comment 5. Agreement with the Borough of Liberty for police services",
      "Council Meeting Agenda February 3, 2025 1. Call to order 2. Roll call 3. Pledge of allegiance 4. Presentation from the City of McKeesport",
      "Council Agenda February 3, 2025 Public comment: speakers must state name and town of residence.",
    ];
    for (const t of neighbours) expect(classifyDocText(row(), portVue, t).verdict, t).toBe("fits");
    // The row's date in shapes pdf.js text items and typists produce.
    const shapes = [
      "February 3 , 2025",
      "February 3 ,2025",
      "February 3\n, 2025",
      "Mon., Feb. 3 , 2025",
      "Febuary 3, 2025",
      "Feburary 3, 2025",
      "the 3rd of February 2025",
      "the third day of February, 2025",
    ];
    for (const d of shapes) {
      const t = `Port Vue Borough Council Agenda ${d} Notice issued January 28, 2025`;
      expect(classifyDocText(row(), portVue, t).verdict, t).toBe("fits");
    }
  });

  it("second review: a stamp at the top keeps the title; more date and title shapes", () => {
    const riverdale: DocTextGovernment = {
      name: "VILLAGE OF RIVERDALE",
      gov_type: "municipal",
      state: "IL",
    };
    const cow = { meeting_date: "2022-07-12", title: "Committee of the Whole Meeting", body: null };
    // A stamp or number before the title does not hide it.
    expect(
      classifyDocText(
        row(),
        portVue,
        "APPROVED Gordon Borough Council Meeting Minutes February 3, 2025",
      ),
    ).toMatchObject({ reason: "other_government" });
    expect(
      classifyDocText(row(), portVue, "1. GORDON BOROUGH COUNCIL MEETING AGENDA February 3, 2025"),
    ).toMatchObject({ reason: "other_government" });
    expect(
      classifyDocText(
        row(),
        portVue,
        "NEXT GENERATION Gordon Borough Council Agenda February 3, 2025",
      ),
    ).toMatchObject({ reason: "other_government" });
    expect(
      classifyDocText(
        cow,
        riverdale,
        "ADOPTED VILLAGE OF RIVERDALE SPECIAL MEETING MINUTES July 12, 2022 called to order",
      ),
    ).toMatchObject({ reason: "other_type" });
    // Ordinal days with no year, a building named after a neighbour, a combined title, "Febr.".
    const notice = " Notice issued January 28, 2025 by the secretary.";
    const fine: [DocTextRow, string][] = [
      [row(), `Port Vue Borough Council Agenda Monday the 3rd of February at 7 PM.${notice}`],
      [row(), `Port Vue Borough Council Agenda the third of February at 7 PM.${notice}`],
      [row(), `Port Vue Borough Council Agenda Monday, February third, 2025 at 7 PM.${notice}`],
      [
        row(),
        `Council Meeting Agenda February 3, 2025 at the Township of Athens Building${notice}`,
      ],
      [
        row({ title: "Regular Meeting" }),
        "Port Vue Borough Council Meeting and Work Session Agenda February 3, 2025",
      ],
      [row(), `Port Vue Borough Council Agenda Febr. 3, 2025${notice}`],
    ];
    for (const [r, t] of fine) expect(classifyDocText(r, portVue, t).verdict, t).toBe("fits");
  });

  it("government is judged before date, date before type", () => {
    const text = "GORDON BOROUGH COUNCIL SPECIAL MEETING AGENDA April 7, 2025";
    expect(classifyDocText(row({ title: "Regular Meeting" }), portVue, text)).toMatchObject({
      reason: "other_government",
    });
    const ours = "PORT VUE BOROUGH COUNCIL SPECIAL MEETING AGENDA April 7, 2025";
    expect(classifyDocText(row({ title: "Regular Meeting" }), portVue, ours)).toMatchObject({
      reason: "other_date",
    });
  });

  it("only verdicts the registry lists are emitted", () => {
    expect([...DOC_TEXT_VERDICTS].sort()).toEqual(
      ["contradicts", "fits", "no_signal", "unreadable"].sort(),
    );
  });
});

describe("classifyDocText page-v16: an exact date, not a day's slack (docgate 300-row check)", () => {
  const wysox: DocTextGovernment = { name: "WYSOX TOWNSHIP", gov_type: "township", state: "PA" };
  const hiram: DocTextGovernment = { name: "HIRAM CITY", gov_type: "municipal", state: "GA" };
  const WYSOX_MINUTES =
    "WYSOX TOWNSHIP MINUTES OF THE Special Meeting September 29, 2025 Chairman William Them " +
    "called the special meeting to order at 9:00 AM. Present at the meeting were Supervisor " +
    "William Them, Supervisor Kelly Gannon. Visitors were: None New Business: 1. Supervisor " +
    "Gannon motioned to sign Resolution 2025-04 LSA Grant Application.";
  const HIRAM_AGENDA =
    "WORK SESSION AGENDA CITY OF HIRAM COUNCIL MEETING Municipal Annex, 219 Main Street, " +
    "Hiram, GA 30141 Tuesday, April 25, 2023 at 6:00 PM **Amended April 24, 2023 at 10:20am** " +
    "Call the Meeting to Order: Mayor Frank Moran Invocation and Pledge of Allegiance " +
    "Presentations 1. Mayor and Council to recognize Hiram Elementary School Citizenship Award " +
    "recipients. Discussion Items 4. Discuss The Events Place. Adjourn the Work Session. " +
    "Melissa Chosewood, City Clerk \n24 April 2023 \nIndividuals with disabilities who require";

  it("minutes of the day after contradict the row's date (Wysox PA: the page says 09-28-25)", () => {
    const r = row({
      meeting_date: "2025-09-28",
      title: "09-28-25 Special Meeting Minutes",
      body: null,
    });
    expect(classifyDocText(r, wysox, WYSOX_MINUTES)).toEqual({
      verdict: "contradicts",
      reason: "other_date",
      detail: "2025-09-29",
    });
    expect(classifyDocText({ ...r, meeting_date: "2025-09-29" }, wysox, WYSOX_MINUTES)).toEqual({
      verdict: "fits",
    });
  });

  it("an amendment date the document names still fits: Hiram GA is the extractor's to fix", () => {
    // The agenda is the April 25 meeting's, amended April 24. A document's "Amended <date>" or
    // "Revised <date>" is as often its meeting's ("Minutes Amended August 15, 2022", Lake Bronson
    // MN), so the gate reads it as a date it names; page-v16's extractor stops dating the row
    // from the link's "amended 04.24.23".
    const r = row({
      meeting_date: "2023-04-24",
      title: "Work Session Agenda amended 04.24.23",
      body: null,
    });
    expect(classifyDocText(r, hiram, HIRAM_AGENDA)).toEqual({ verdict: "fits" });
    expect(classifyDocText({ ...r, meeting_date: "2023-04-25" }, hiram, HIRAM_AGENDA)).toEqual({
      verdict: "fits",
    });
    expect(classifyDocText({ ...r, meeting_date: "2023-04-26" }, hiram, HIRAM_AGENDA)).toEqual({
      verdict: "contradicts",
      reason: "other_date",
      detail: "2023-04-25",
    });
  });

  it("a day either side no longer fits: the head's other date contradicts", () => {
    const text = "Port Vue Borough Council Agenda February 4, 2025";
    expect(classifyDocText(row(), portVue, text)).toEqual({
      verdict: "contradicts",
      reason: "other_date",
      detail: "2025-02-04",
    });
  });

  it("the row's own date beside the next day's still fits", () => {
    const text =
      "PORT VUE BOROUGH COUNCIL REGULAR MEETING AGENDA Monday, February 3, 2025 7:00 PM " +
      "1. Call to Order 2. Recess to Tuesday, February 4, 2025";
    expect(classifyDocText(row(), portVue, text)).toEqual({ verdict: "fits" });
  });

  it("a revised or amended agenda's own date fits (Jackson Center OH, Lake Bronson MN)", () => {
    for (const text of [
      "Port Vue Borough Council Regular Meeting Agenda - Revised Monday, February 3, 2025 at 7:00 PM",
      "Port Vue Borough Council Regular Meeting Minutes Amended February 3, 2025 Call to order",
    ]) {
      expect(classifyDocText(row(), portVue, text), text).toEqual({ verdict: "fits" });
    }
  });
});

describe("classifyDocText not_held: a notice is no meeting's agenda or minutes (page-v14 300-row check)", () => {
  const hamburg: DocTextGovernment = { name: "HAMBURG CITY", gov_type: "municipal", state: "MN" };
  const mtJoy: DocTextGovernment = {
    name: "MOUNT JOY TOWNSHIP",
    gov_type: "township",
    state: "PA",
  };

  it("is in the contradiction vocabulary", () => {
    expect(DOC_TEXT_CONTRADICTIONS).toEqual([
      "other_government",
      "other_date",
      "other_type",
      "not_held",
      "other_kind",
      "not_a_meeting",
    ]);
  });

  it("a meeting date change notice filed as the agenda (Hamburg MN)", () => {
    const text =
      "NOTICE OF CITY COUNCIL MEETING DATE CHANGE The City of Hamburg regular City Council " +
      "meeting scheduled for Tuesday, October 9th, 2018 has been changed to Tuesday, October " +
      "16th, 2018 at 7:00 PM at Hamburg City Hall.";
    expect(
      classifyDocText(
        { meeting_date: "2018-10-09", title: "View", body: "Regular Meeting" },
        hamburg,
        text,
      ),
    ).toMatchObject({ verdict: "contradicts", reason: "not_held" });
  });

  it("'there was no meeting' filed as the minutes (Mt Joy PA)", () => {
    const text =
      "MOUNT JOY TOWNSHIP BOARD OF SUPERVISORS There was no workshop meeting of the Supervisors " +
      "in November 2024. The next regular meeting is scheduled for December 16, 2024.";
    expect(
      classifyDocText(
        { meeting_date: "2024-11-28", title: "Minutes", body: "Board of Supervisors Workshop" },
        mtJoy,
        text,
      ),
    ).toMatchObject({ verdict: "contradicts", reason: "not_held" });
  });

  it("a cancellation notice; 'No meeting was held'", () => {
    for (const text of [
      "PORT VUE BOROUGH COUNCIL MEETING CANCELLED The February 3, 2025 meeting of Borough " +
        "Council is cancelled due to weather.",
      "Port Vue Borough Council. No regular meeting was held on February 3, 2025 for lack of a quorum.",
      "Port Vue Borough Council. The February 3, 2025 meeting has been cancelled.",
      "PORT VUE BOROUGH COUNCIL SPECIAL MEETING - POSTPONED Monday, February 3, 2025",
    ]) {
      expect(classifyDocText(row(), portVue, text), text).toMatchObject({
        verdict: "contradicts",
        reason: "not_held",
      });
    }
  });

  it("notices read from stored documents (D1 meetings_doc_text, 2026-12-05)", () => {
    const cases: [string, DocTextGovernment, string][] = [
      [
        "2026-06-08",
        { name: "HUDSON TOWNSHIP", gov_type: "township", state: "MI" },
        "Hudson Township June 8, 2026 Minutes The regular meeting of the Hudson Township Board " +
          "was canceled for June.",
      ],
      [
        "2024-06-27",
        { name: "VIRDEN CITY", gov_type: "municipal", state: "IL" },
        "MEETING NOTICE AND AGENDA THE MONTHLY MEETIING OF THE FINANCE COMMITTEE OF THE VIRDEN " +
          "CITY COUNCIL HAS BEEN CANCELLED FOR JUNE 27, 2024. Posted: 6/24/24 3:00 PM KB",
      ],
      [
        "2019-04-09",
        mtJoy,
        "Mt. Joy Township Planning Commission Regular Meeting Tuesday, April 9, 2019 Meeting " +
          "Minutes The Planning Commission April 9, 2019 meeting was cancelled. Respectfully " +
          "Submitted, Sheri L. Moyer Secretary",
      ],
      [
        "2020-04-08",
        { name: "STRUTHERS CITY", gov_type: "municipal", state: "OH" },
        "CANCELED REGULAR MEETING APRIL 8, 2020 Struthers, Ohio 44471 President of Council",
      ],
    ];
    for (const [date, gov, text] of cases) {
      expect(
        classifyDocText({ meeting_date: date, title: null, body: null }, gov, text),
        text,
      ).toMatchObject({ verdict: "contradicts", reason: "not_held" });
    }
    // Slippery Rock PA's real minutes: other meetings were cancelled, this one was held.
    const slipperyRock =
      "SLIPPERY ROCK BOROUGH COUNCIL Workshop Meeting Minutes for Tuesday May 5, 2020 from 7:00 " +
      "PM to 8:00 PM Meeting Notice Clarification: Several scheduled Borough Council meetings " +
      "were recently cancelled because of a health need to minimize interpersonal contact.";
    expect(
      classifyDocText(
        { meeting_date: "2020-05-05", title: null, body: null },
        { name: "SLIPPERY ROCK BOROUGH", gov_type: "municipal", state: "PA" },
        slipperyRock,
      ),
    ).toEqual({ verdict: "fits" });
  });

  it("a rescheduled meeting's own agenda, an item naming a cancellation, and real minutes fit", () => {
    for (const text of [
      // Independent review, 2026-12-05: mentions of a change in a real agenda or minutes.
      "PORT VUE BOROUGH COUNCIL REGULAR MEETING AGENDA Monday, February 3, 2025 PLEASE NOTE: " +
        "This meeting has been rescheduled from January 27. 1. Call to Order",
      "PORT VUE BOROUGH COUNCIL AGENDA February 3, 2025 NOTICE: The meeting has been moved to " +
        "the Port Vue Fire Hall. 1. Call to Order",
      "PORT VUE BOROUGH COUNCIL MINUTES February 3, 2025 Announcements: There will be no " +
        "meeting in July. 1. Call to order",
      "PORT VUE BOROUGH COUNCIL MINUTES February 3, 2025 There will be no workshop meeting in March.",
      "PORT VUE BOROUGH Planning Commission MINUTES February 3, 2025. Chair noted that no " +
        "planning commission meetings were held in December or January.",
      "PORT VUE BOROUGH COUNCIL MINUTES February 3, 2025 Postponed items from January",
      "PORT VUE BOROUGH COUNCIL SPECIAL MEETING AGENDA February 3, 2025 Continuation of the " +
        "postponed public hearing",
      "PORT VUE BOROUGH COUNCIL AGENDA February 3, 2025 (Rescheduled from January 27 due to " +
        "date change)",
      "PORT VUE BOROUGH COUNCIL AGENDA February 3, 2025 (change of meeting date)",
      "PORT VUE BOROUGH COUNCIL AGENDA February 3, 2025 Cancellation of Contract hearing " +
        "1. Call to order",

      "PORT VUE BOROUGH COUNCIL RESCHEDULED REGULAR MEETING AGENDA Monday, February 3, 2025 " +
        "7:00 PM 1. Call to Order 2. Roll Call",
      PORT_VUE_AGENDA + " 8. Cancellation of the March 3 meeting 9. Adjournment",
      "PORT VUE BOROUGH COUNCIL MINUTES February 3, 2025 1. Call to order. A motion to " +
        "cancel the contract with ABC Paving was approved. There were no objections.",
    ]) {
      expect(classifyDocText(row(), portVue, text), text).toEqual({ verdict: "fits" });
    }
    // The new date's agenda says the old date's meeting was postponed to it: two dates, no notice.
    const moved =
      "PORT VUE BOROUGH COUNCIL AGENDA February 10, 2025. The February 3, 2025 meeting has " +
      "been postponed to February 10, 2025.";
    expect(classifyDocText(row({ meeting_date: "2025-02-10" }), portVue, moved)).toEqual({
      verdict: "fits",
    });
  });
});

describe("parseDocTexts", () => {
  const U = "https://portvue.org/wp-content/uploads/2025/01/Agenda-February-3rd-2025.pdf";
  it("accepts a read document with its snapshot and caps the text", () => {
    const long = "x".repeat(DOC_TEXT_MAX_CHARS + 50);
    const out = parseDocTexts({
      texts: [{ url: U, status: "read", reason: "ok", snapshot_id: 7, pages: 3, text: long }],
    });
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.texts[0]).toMatchObject({ url: U, status: "read", snapshotId: 7, pages: 3 });
    expect(out.texts[0]!.text.length).toBe(DOC_TEXT_MAX_CHARS);
  });

  it("refuses what the ledger cannot use", () => {
    const bad: unknown[] = [
      null,
      { texts: [] },
      {
        texts: Array(MAX_DOC_TEXTS_POST + 1).fill({
          url: U,
          status: "not_read",
          reason: "no_answer",
        }),
      },
      { texts: [{ url: "ftp://x/a.pdf", status: "not_read", reason: "no_answer" }] },
      { texts: [{ url: U, status: "read", reason: "no_answer" }] }, // reason of another status
      { texts: [{ url: U, status: "read", reason: "ok" }] }, // read needs its stored file
      { texts: [{ url: U, status: "read", reason: "ok", snapshot_id: 1.5, text: "a" }] },
      { texts: [{ url: U, status: "bogus", reason: "ok" }] },
      { texts: [{ url: U, status: "not_read", reason: "no_answer", checked_at: "2999-01-01" }] },
    ];
    for (const b of bad) expect(parseDocTexts(b).ok, JSON.stringify(b).slice(0, 80)).toBe(false);
  });

  it("every reason goes with a listed status", () => {
    for (const r of DOC_TEXT_REASONS)
      expect(DOC_TEXT_STATUSES).toContain(DOC_TEXT_REASON_STATUS[r]);
  });
});

describe("recordDocTexts + latestDocTexts", () => {
  const U = "https://portvue.org/a.pdf";
  const V = "https://portvue.org/b.pdf";
  it("keeps the latest answer per URL, with its text and snapshot", async () => {
    const { db } = await migratedD1();
    await db
      .prepare(
        `INSERT INTO source_snapshots (id, source, source_url, r2_key, sha256, bytes, fetched_at)
         VALUES (5, 'meeting_pdfs', ?, 'sources/meeting_pdfs/2026-12-05/a.pdf', 'ab', 10, '2026-12-05T00:00:00Z')`,
      )
      .bind(U)
      .run();
    const out = await recordDocTexts(db, [
      {
        url: U,
        status: "not_read",
        reason: "no_answer",
        snapshotId: null,
        pages: null,
        text: "",
        checkedAt: "2026-12-05T01:00:00.000Z",
      },
      {
        url: U,
        status: "read",
        reason: "ok",
        snapshotId: 5,
        pages: 2,
        text: GORDON_AGENDA,
        checkedAt: "2026-12-05T02:00:00.000Z",
      },
      {
        url: V,
        status: "unreadable",
        reason: "no_text",
        snapshotId: 5,
        pages: 1,
        text: "",
        checkedAt: "2026-12-05T02:00:00.000Z",
      },
    ]);
    expect(out).toEqual({ inserted: 3, byStatus: { read: 1, unreadable: 1, not_read: 1 } });
    const latest = await latestDocTexts(db, [U, V, "https://none.gov/x.pdf"]);
    expect(latest.get(U)).toMatchObject({ status: "read", snapshotId: 5, text: GORDON_AGENDA });
    expect(latest.get(V)).toMatchObject({ status: "unreadable", text: "" });
    expect(latest.has("https://none.gov/x.pdf")).toBe(false);
    const { results } = await db
      .prepare(`SELECT flow, subject_id FROM flow_runs WHERE flow = ?`)
      .bind(MEETINGS_DOC_TEXT_FLOW)
      .all();
    expect(results).toHaveLength(3);
  });

  it("refuses a snapshot that is not a stored meeting document", async () => {
    const { db } = await migratedD1();
    await expect(
      recordDocTexts(db, [
        {
          url: U,
          status: "read",
          reason: "ok",
          snapshotId: 99,
          pages: 1,
          text: "x",
          checkedAt: "2026-12-05T02:00:00.000Z",
        },
      ]),
    ).rejects.toThrow(/snapshot 99/);
  });
});

describe("storeMeetingDocument", () => {
  const U = "https://portvue.org/wp-content/uploads/2025/01/Agenda%20February%203rd,%202025.pdf";
  const pdf = (extra = "") =>
    new TextEncoder().encode(`%PDF-1.7\n${extra}\n%%EOF`).buffer as ArrayBuffer;
  const bucket = () => {
    const puts: string[] = [];
    return {
      puts,
      r2: { put: (key: string) => (puts.push(key), Promise.resolve(null)) } as unknown as R2Bucket,
    };
  };

  it("stores a PDF raw once, under its own name, and registers it", async () => {
    const { db } = await migratedD1();
    const b = bucket();
    const now = new Date("2026-12-05T12:00:00Z");
    const first = await storeMeetingDocument(db, b.r2, U, pdf("a"), now);
    expect(first).toMatchObject({ duplicate: false, bytes: pdf("a").byteLength });
    expect(b.puts).toEqual([
      `sources/${MEETING_DOCUMENT_SOURCE}/2026-12-05/${first.sha256.slice(0, 12)}-Agenda-February-3rd-2025.pdf`,
    ]);
    // The same bytes again (from any URL) are not stored twice.
    const again = await storeMeetingDocument(db, b.r2, "https://x.gov/other.pdf", pdf("a"), now);
    expect(again).toMatchObject({ duplicate: true, snapshotId: first.snapshotId });
    expect(b.puts).toHaveLength(1);
  });

  it("two different files of one name never share a key", async () => {
    const { db } = await migratedD1();
    const b = bucket();
    const now = new Date("2026-12-05T12:00:00Z");
    await Promise.all([
      storeMeetingDocument(db, b.r2, "https://a.gov/Agenda.pdf", pdf("one"), now),
      storeMeetingDocument(db, b.r2, "https://b.gov/Agenda.pdf", pdf("two"), now),
    ]);
    expect(new Set(b.puts).size).toBe(2);
  });

  it("refuses what is not a PDF, too large, or over the stored budget", async () => {
    const { db, sqlite } = await migratedD1();
    const b = bucket();
    await expect(
      storeMeetingDocument(db, b.r2, U, new TextEncoder().encode("<html>").buffer as ArrayBuffer),
    ).rejects.toMatchObject({ status: 400 });
    await expect(storeMeetingDocument(db, b.r2, U, new ArrayBuffer(0))).rejects.toMatchObject({
      status: 400,
    });
    await expect(
      storeMeetingDocument(db, b.r2, U, new ArrayBuffer(MAX_MEETING_DOCUMENT_BYTES + 1)),
    ).rejects.toMatchObject({ status: 400 });
    await expect(storeMeetingDocument(db, b.r2, "ftp://x/a.pdf", pdf())).rejects.toMatchObject({
      status: 400,
    });
    sqlite
      .prepare(
        `INSERT INTO source_snapshots (source, source_url, r2_key, sha256, bytes, fetched_at)
         VALUES (?, 'x', 'k', 'full', ?, '2026-12-05')`,
      )
      .all(MEETING_DOCUMENT_SOURCE, MEETING_DOCUMENTS_BUDGET_BYTES - 5);
    await expect(storeMeetingDocument(db, b.r2, U, pdf("b"))).rejects.toMatchObject({
      status: 507,
    });
    expect(b.puts).toHaveLength(0);
    expect(meetingDocumentFilename("https://x.gov/")).toBe("document.pdf");
    expect(meetingDocumentFilename("https://x.gov/View/1234?dl=1")).toBe("1234.pdf");
  });
});

describe("classifyDocText other_kind: minutes linked as the agenda (Cressona PA, docgate 300-row check)", () => {
  const cressona: DocTextGovernment = {
    name: "CRESSONA BOROUGH",
    gov_type: "municipal",
    state: "PA",
  };
  const r = row({ meeting_date: "2025-10-07", title: "Agenda – October 7th, 2025", body: null });
  const CRESSONA_MINUTES =
    "CRESSONA BOROUGH COUNCIL BUSINESS MEETING OCTOBER 7, 2025 Call to Order: 6:00 p.m. The " +
    "Pledge to the Flag. Called to order by Linda Walinsky, Council President. Roll Call: Linda " +
    "Walinsky, Mike Pascuzzo, Robert Barr. Michelle Blankenhorn was not in attendance. Citizens " +
    "Participation : There was no citizen participation at this time. Minutes of the Previous " +
    "Meeting: A motion was made by Jen and seconded by Mike to approve the Meeting Minutes of " +
    "September 15. All Ayes";
  const CRESSONA_AGENDA =
    "CRESSONA BOROUGH COUNCIL BUSINESS MEETING AGENDA OCTOBER 7, 2025 6:00 p.m. 1. Call to " +
    "Order 2. Pledge to the Flag 3. Roll Call 4. Citizens Participation 5. Approval of Minutes " +
    "of September 15 6. Municipal Bills 7. Adjournment";

  it("a document that reads as minutes contradicts the agenda slot", () => {
    expect(classifyDocText(r, cressona, CRESSONA_MINUTES, "agenda")).toEqual({
      verdict: "contradicts",
      reason: "other_kind",
      detail: "minutes",
    });
  });

  it("the same document fits the minutes slot, or when no slot is given", () => {
    expect(classifyDocText(r, cressona, CRESSONA_MINUTES, "minutes")).toEqual({ verdict: "fits" });
    expect(classifyDocText(r, cressona, CRESSONA_MINUTES)).toEqual({ verdict: "fits" });
  });

  it("an agenda fits the agenda slot", () => {
    expect(classifyDocText(r, cressona, CRESSONA_AGENDA, "agenda")).toEqual({ verdict: "fits" });
  });

  it("an agenda form with blanks for the minutes is still an agenda (Norwich MI)", () => {
    const form =
      "CRESSONA BOROUGH AGENDA OCTOBER 7, 2025 Meeting called to order at: ______ PLEDGE " +
      "Present: ______ Absent: ______ APPROVE MINUTES Motion by ____ seconded by ____ " +
      "Adjourned at: ______";
    expect(classifyDocText(r, cressona, form, "agenda")).toEqual({ verdict: "fits" });
  });

  it("agenda lines 'Meeting Called to Order' and 'Roll Call - Present:' are no minutes", () => {
    const text =
      "October 7, 2025 6:00 p.m. 1. Meeting Called to Order 2. Pledge of Allegiance 3. Roll " +
      "Call - Present: 4. Approval of Minutes of September 15 5. Bills 6. Adjournment";
    expect(classifyDocText(r, cressona, text, "agenda")).toEqual({ verdict: "fits" });
  });

  it("a form with blanks is no minutes, with no 'Agenda' or under a long letterhead", () => {
    const form =
      "Cressona Borough Council October 7, 2025 Call to Order Roll Call Present: ____ Absent: " +
      "____ Approval of Minutes Motion ____ Seconded by ____ Bills Adjournment";
    expect(classifyDocText(r, cressona, form, "agenda")).toEqual({ verdict: "fits" });
    const letterhead =
      "CRESSONA BOROUGH 68 South Sillyman Street, Cressona, PA 17929 Phone (570) 385-0000 " +
      "Council: Linda Walinsky, President; Mike Pascuzzo, Vice President; Robert Barr; Jennifer " +
      "Wanamaker; Regina Sonon; Sandi Renninger; Steve Moyer; Eric Prock. Mayor: Jane Doe. " +
      "BUSINESS MEETING AGENDA October 7, 2025 Meeting called to order at 6:00 p.m. by the " +
      "President. Present were: ____ Motion made by ____ seconded by ____";
    expect(classifyDocText(r, cressona, letterhead, "agenda")).toEqual({ verdict: "fits" });
  });

  it("one minutes phrase is not enough: agendas say 'All Ayes' or 'Present:' too", () => {
    const text =
      "CRESSONA BOROUGH COUNCIL BUSINESS MEETING OCTOBER 7, 2025 1. Call to Order 2. Roll " +
      "Call - Present: 3. Approval of Minutes";
    expect(classifyDocText(r, cressona, text, "agenda")).toEqual({ verdict: "fits" });
  });
});

describe("documentsByGovernment", () => {
  const row = (governmentId: string, meetingDate: string, urls: string[], opened = false) => ({
    governmentId,
    meetingDate,
    urls,
    opened,
  });
  const plan = (rows: ReturnType<typeof row>[], n = 2) =>
    Object.fromEntries(documentsByGovernment(rows, n, "2026-12-23"));

  it("leaves out a government with any document opened before, readable or not", () => {
    expect(
      plan([row("1", "2026-10-01", ["a.pdf"], true), row("1", "2026-11-01", ["b.pdf"])]),
    ).toEqual({});
  });

  it("takes PDFs first, then the newest meetings held, one document a meeting", () => {
    expect(
      plan([
        row("2", "2027-01-05", ["future.pdf"]),
        row("2", "2026-12-01", ["page", "dec-minutes.pdf?v=2"]),
        row("2", "2026-12-01", ["dec-other.pdf"]),
        row("2", "2026-12-10", ["newest-page"]),
        row("2", "2026-11-01", ["nov.pdf"]),
        row("1", "2026-11-01", ["page-only"]),
        row("3", "2026-11-01", []),
      ]),
    ).toEqual({ "1": ["page-only"], "2": ["dec-minutes.pdf?v=2", "nov.pdf"] });
  });

  it("never plans one file twice, nor more than asked", () => {
    const same = [row("1", "2026-11-01", ["a.pdf"]), row("1", "2026-10-01", ["a.pdf"])];
    expect(plan(same)).toEqual({ "1": ["a.pdf"] });
    expect(plan([...same, row("1", "2026-09-01", ["c.pdf"])], 1)).toEqual({ "1": ["a.pdf"] });
  });
});

describe("classifyDocText: school districts and quorum notices (27-state blind check, 2026-12-23)", () => {
  const sandgate: DocTextGovernment = {
    name: "TOWN OF SANDGATE",
    gov_type: "township",
    state: "VT",
  };
  const tijeras: DocTextGovernment = {
    name: "VILLAGE OF TIJERAS",
    gov_type: "municipal",
    state: "NM",
  };
  const march3 = row({ meeting_date: "2026-03-03", title: "Minutes", body: null });
  const feb28 = row({ meeting_date: "2024-02-28", title: null, body: null });

  it("a school district's own meeting is another government's (Sandgate VT)", () => {
    const text =
      "Page1 SANDGATE, VERMONT TOWN SCHOOL DISTRICT MEETING -- March 3, 2026 10 am Call to " +
      "Order: 10:03am Attendance : School Moderator presiding";
    expect(classifyDocText(march3, sandgate, text, "minutes")).toEqual({
      verdict: "contradicts",
      reason: "other_government",
      detail: "school district",
    });
  });

  it.each([
    [
      "a joint meeting",
      "SANDGATE SELECTBOARD AND SCHOOL DISTRICT MEETING March 3, 2026 Call to Order",
    ],
    [
      "a presentation by the district",
      "March 3, 2026 MONTHLY TOWN BOARD MEETING AGENDA Pledge School District presentation. Minutes: Town of Sandgate",
    ],
    ["a school committee", "TOWN OF SANDGATE SCHOOL COMMITTEE MEETING March 3, 2026 Agenda"],
    [
      "a meeting held in a school",
      "TOWN OF SANDGATE Annual Meeting March 3, 2026 at the Sandgate School District office",
    ],
  ])("%s is still the town's", (_name, text) => {
    expect(classifyDocText(march3, sandgate, text)).toEqual({ verdict: "fits" });
  });

  it("a notice that a quorum may attend an event is no meeting (Tijeras NM)", () => {
    const text =
      "VILLAGE OF TIJERAS, NEW MEXICO NOTICE OF POTENTIAL QUORUM Notice is hereby given that the " +
      "members of the Village of Tijeras Governing Body have been invited to participate in an " +
      "event and their presence may constitute a quorum. This event shall take place on " +
      "2/28/2024 from 1:00 PM – 2:00 PM.";
    expect(classifyDocText(feb28, tijeras, text, "agenda")).toMatchObject({
      verdict: "contradicts",
      reason: "not_a_meeting",
    });
  });

  it("a committee's agenda that warns of a council quorum is still a meeting", () => {
    const text =
      "NOTICE OF POSSIBLE QUORUM A quorum of the Village Council may attend. VILLAGE OF TIJERAS " +
      "Parks Committee February 28, 2024 1. Call to order 2. Roll call";
    expect(classifyDocText(feb28, tijeras, text, "agenda")).toEqual({ verdict: "fits" });
  });
});
