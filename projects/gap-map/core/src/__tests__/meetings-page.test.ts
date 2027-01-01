import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  EVIDENCE_SNAPSHOT_SOURCE,
  MAX_PAGE_EXTRACT_BATCH,
  MEETINGS_PAGE_EXTRACT_FLOW,
  PAGE_DATE_SOURCES,
  PAGE_EXTRACT_OUTCOMES,
  PAGE_EXTRACTOR_VERSION,
  datesIn,
  spacedDatesIn,
  extractPageMeetings,
  extractStateMeetingPages,
  governmentPageExtractions,
  listPageExtractions,
  listPageExtractionsByGovernment,
  publicPageVersions,
  storePageRows,
  parsePageExtract,
} from "../meetings-page.js";
import { migratedD1, seedGovernments } from "./sqlite-d1.js";

const readText = readFileSync as unknown as (path: URL, encoding: "utf8") => string;
// Real Colorado meetings pages fetched 2026-12-01 with our User-Agent, trimmed to a slice around
// their meetings lists: Sterling (Revize table, upper-case <A> tags), Creede (TownCloud cards, the
// date in the card), Calhan (Revize document center: "1/12/26" links under a "Meeting Minutes &
// Packets" heading),
// Fort Collins (a link to its portal "Agendas After Aug. 16, 2022") and Del Norte (WordPress,
// two agendas on one day).
const page = (name: string) =>
  readText(new URL(`./fixtures/meetings-pages/${name}`, import.meta.url), "utf8");
const NOW = new Date("2026-12-01T00:00:00Z");
const extract = (html: string, url = "https://example.gov/meetings") =>
  extractPageMeetings(html, url, NOW);

describe("datesIn", () => {
  it("reads the date forms meetings pages use", () => {
    expect(datesIn("November 12, 2026 agenda")).toEqual(["2026-11-12"]);
    expect(datesIn("Sept. 3rd, 2026")).toEqual(["2026-09-03"]);
    expect(datesIn("23 Sep, 2026 at 5:30 pm")).toEqual(["2026-09-23"]);
    expect(datesIn("1/12/26")).toEqual(["2026-01-12"]);
    expect(datesIn("RF AGENDA - 11.24.26")).toEqual(["2026-11-24"]);
    expect(datesIn("agn_1-12-26_bot")).toEqual(["2026-01-12"]);
    expect(datesIn("Agenda2026.10.08")).toEqual(["2026-10-08"]);
    // A YYYY-MM-DD date is one date, not also "26-11-24".
    expect(datesIn("bot-minutes-2026-11-24")).toEqual(["2026-11-24"]);
  });

  it("reads digit runs only in file names, and refuses impossible dates", () => {
    expect(datesIn("Regular 011226")).toEqual([]);
    expect(datesIn("Regular 011226", true)).toEqual(["2026-01-12"]);
    expect(datesIn("11232026 Vote Tracking", true)).toEqual(["2026-11-23"]);
    expect(datesIn("Agenda 20261016", true)).toEqual(["2026-10-16"]);
    expect(datesIn("13/45/2026 2/30/2026 v1.2.3 call 970-555-1212")).toEqual([]);
    expect(datesIn("Minutes of 10/1/26 approved 10/15/26").sort()).toEqual([
      "2026-10-01",
      "2026-10-15",
    ]);
  });

  it("scans a bounded slice", () => {
    expect(datesIn(`${"x".repeat(1000)} 1/12/26`)).toEqual([]);
  });
});

// File names from live page-v3 rows (Wisconsin + Colorado, 2026-12-01): which digit runs are a
// meeting's date and which are upload stamps, ids or hashes (tasks/odw-meetings-page-v4).
describe("page-v4: file-name dates that are stamps, ids or hashes", () => {
  it("Warner and Wheeler: an upload stamp (YYYYMMDD_HHMMSScc) dates no meeting", () => {
    expect(datesIn("2009ag20250214_14211253", true)).toEqual([]);
    expect(datesIn("2026_monthly_agenda20261014_11285014", true)).toEqual([]);
    expect(datesIn("October-26-Mtg-Agenda20261009_15340772", true)).toEqual([]);
    expect(datesIn("minutes20260520_08001883", true)).toEqual([]);
  });

  it("a year just before the run marks it as a stamp ('2013ag20250214')", () => {
    expect(datesIn("2013ag20250214", true)).toEqual([]);
    expect(datesIn("2009ag_20250214", true)).toEqual([]);
    // A year further off is the file's own label: "2026_agenda20260909".
    expect(datesIn("2026_agenda20260909", true)).toEqual(["2026-09-09"]);
  });

  it("digits inside a hex hash are no date (Wix, Webflow uploads)", () => {
    expect(datesIn("644190_012300c001c5449ebb5e5360a46829e5", true)).toEqual([]);
    expect(datesIn("f62e15_24ad91709399436bb062601ec613fabb", true)).toEqual([]);
    expect(datesIn("8020c2_0d603fb664214cf49010858dcbb3fa29", true)).toEqual([]);
    // The hash names nothing; the words after it still do.
    expect(datesIn("6a22f6b02911b5686118f0c5_June 8, 2026 City Council Agenda", true)).toEqual([
      "2026-06-08",
    ]);
  });

  it("keeps dates next to short ids, times and later labels", () => {
    // Door County: a document number after the date.
    expect(datesIn("_02252026-2039", true)).toEqual(["2026-02-25"]);
    // Beaver Dam: a Unix upload time after a six-digit date.
    expect(datesIn("agenda-070924-1720544815", true)).toEqual(["2024-07-09"]);
    // Medary: the budget year after the meeting's date.
    expect(datesIn("10292013BA2014", true)).toEqual(["2013-10-29"]);
    expect(datesIn("Agenda_11232026_1830", true)).toEqual(["2026-11-23"]);
    // A meeting time after an MMDDYYYY date is no upload stamp (only YYYYMMDD_HHMMSScc is).
    expect(datesIn("Agenda_11232026_183000", true)).toEqual(["2026-11-23"]);
    // Digits before the year are part of a longer id, not a year.
    expect(datesIn("x12013ag20250214", true)).toEqual(["2025-02-14"]);
    // A year joined only by a separator is the file's own label (review of page-v4).
    expect(datesIn("Minutes_2025_01142025", true)).toEqual(["2025-01-14"]);
    expect(datesIn("BCC_Agenda_2024_12172024", true)).toEqual(["2024-12-17"]);
    expect(datesIn("Minutes-2024-03122024", true)).toEqual(["2024-03-12"]);
    expect(datesIn("FY2025-061025", true)).toEqual(["2025-06-10"]);
    expect(datesIn("1999-11232026", true)).toEqual(["2026-11-23"]);
    // ... and so is one with a board code between separators (second review).
    expect(datesIn("2024_PC_12172024", true)).toEqual(["2024-12-17"]);
    expect(datesIn("Minutes_2025_TB_01142025", true)).toEqual(["2025-01-14"]);
    expect(datesIn("2025-BOA-061025", true)).toEqual(["2025-06-10"]);
    expect(datesIn("Agenda20261016", true)).toEqual(["2026-10-16"]);
  });
});

describe("extractPageMeetings on real Colorado pages", () => {
  it("Sterling: dates from file names, a body heading, the row's video, two meetings on one day", () => {
    const r = extract(page("sterling-co-council.html"), "http://www.sterlingcolo.com/x");
    expect(r.meetings[0]).toEqual({
      meetingDate: "2026-11-24",
      body: "City Council",
      title: "Agenda",
      agendaUrl:
        "http://www.sterlingcolo.com/City%20Council/Agenda,%20Packet,%20Minutes/2026/11-24-2026%20Agenda.pdf?t=202611231407030",
      minutesUrl: null,
      videoUrl: "https://youtu.be/uvZHryJU5K8",
      dateSource: "file_name",
      confidence: 0.75,
    });
    expect(r.meetings[1]).toMatchObject({
      meetingDate: "2026-11-10",
      minutesUrl: expect.stringContaining("11-10-2026%20Council%20Minutes.pdf") as string,
    });
    // A special and a regular meeting on 10/13, each in its own table row: two meetings.
    const oct13 = r.meetings.filter((m) => m.meetingDate === "2026-10-13");
    expect(oct13.map((m) => m.agendaUrl?.includes("Special"))).toEqual([true, false]);
    expect(oct13[0]!.minutesUrl).toContain("Special%20Meeting%20Minutes");
  });

  it("Creede: the date in each card; View Agenda and Agenda PDF are one meeting", () => {
    const r = extract(page("creede-co-towncloud.html"));
    const sep23 = r.meetings.filter((m) => m.meetingDate === "2026-09-23");
    expect(sep23).toEqual([
      {
        meetingDate: "2026-09-23",
        // "Special Joint Board Meeting Board Of Trustees And ..." names a meeting, not a body.
        body: null,
        title: "View Agenda",
        agendaUrl: "https://towncloud.io/go/creede-co/agendas/385",
        minutesUrl:
          "https://towncloud.io/go/creede-co/agendas/385/minutes/get_agenda_document_link",
        videoUrl: null,
        dateSource: "heading",
        confidence: 0.6,
      },
    ]);
    expect(new Set(r.meetings.map((m) => m.meetingDate)).size).toBe(r.meetings.length);
  });

  it("Calhan: bare date links under a mixed heading get no kind (page-v11)", () => {
    // "Meeting Minutes & Packets" over "1/12/26" links to "Regular 011226.pdf": minutes or a
    // packet, the page does not say which. page-v1..v10 typed them minutes from the heading.
    const r = extract(page("calhan-co-minutes.html"), "https://www.calhan.co/services/x.php");
    expect(r.meetings).toEqual([]);
    // The same links under a heading naming one type are typed by it, at lower confidence.
    const one = page("calhan-co-minutes.html").replace(
      "Meeting Minutes & Packets",
      "Meeting Minutes",
    );
    const m = extract(one, "https://www.calhan.co/services/x.php").meetings;
    expect(m.length).toBeGreaterThanOrEqual(3);
    for (const x of m) {
      expect(x).toMatchObject({ agendaUrl: null, dateSource: "link_text", confidence: 0.75 });
      expect(x.minutesUrl).toMatch(/^https:\/\/www\.calhan\.co\/services\//);
    }
    expect(m.at(-1)).toMatchObject({ meetingDate: "2026-01-12", title: "1/12/26" });
  });

  it("Fort Collins: a date bounding a range dates no meeting", () => {
    expect(extract(page("fort-collins-co-range.html")).meetings).toEqual([]);
  });

  it("Del Norte: two agendas on one day are two meetings", () => {
    const r = extract(page("del-norte-co-wordpress.html"));
    const nov5 = r.meetings.filter((m) => m.meetingDate === "2026-11-05");
    expect(nov5).toHaveLength(2);
    expect(nov5.map((m) => m.title?.slice(0, 20)).sort()).toEqual([
      "Public Hearing Town ",
      "Town Board Meeting A",
    ]);
    expect(r.meetings.every((m) => m.dateSource === "link_text")).toBe(true);
  });
});

// Hand checks of page-v1 (tasks/odw-meetings-index-build-2): the heading lookback skipped every
// heading naming no body, so a section's or card's own heading ("Intergovernmental Worksessions",
// "Work Session Notice") was passed over for an earlier section's or card's body.
describe("body heading lookback (tasks/odw-meetings-selfhosted-tighten)", () => {
  it("Mountain Village: worksessions under their own section take no body from the council section", () => {
    const r = extract(
      page("mountain-village-co-worksessions.html"),
      "https://townofmountainvillage.com/government/town-council/town-council/",
    );
    const body = (d: string) => r.meetings.find((m) => m.meetingDate === d)?.body;
    // Under "2024 Town Council Meeting Agendas": the council.
    expect(body("2024-12-12")).toBe("Town Council");
    expect(body("2024-11-21")).toBe("Town Council");
    // Under "Intergovernmental Worksessions" / "2025 Intergovernmental Worksession Materials".
    for (const d of ["2025-02-10", "2024-02-12", "2023-02-13", "2023-08-14"]) {
      expect(r.meetings.find((m) => m.meetingDate === d)).toMatchObject({ body: null });
    }
  });

  it("Crestone: a Work Session Notice card takes no body from the card before it", () => {
    const r = extract(page("crestone-co-towncloud.html"), "https://townofcrestone.gov/agendas");
    const bodies = r.meetings.map((m) => [m.meetingDate, m.agendaUrl?.split("/").pop(), m.body]);
    expect(bodies).toEqual([
      ["2026-11-09", "444", "Board Of Trustees"],
      ["2026-11-04", "446", null],
      ["2026-11-04", "445", null],
      ["2026-11-02", "440", "Planning Commission"],
      ["2026-10-26", "439", null],
    ]);
  });

  it("skips only neutral headings: years, dates and kind words", () => {
    const html = (between: string) =>
      `<h2>Planning Commission</h2>${between}<ul><li><a href="/a/agenda-2026-11-03.pdf">Agenda</a></li></ul>`;
    const body = (between: string) => extract(html(between)).meetings[0]?.body;
    expect(body("")).toBe("Planning Commission");
    expect(body("<h3>2026</h3><h4>Agendas &amp; Minutes</h4><strong>November 2026</strong>")).toBe(
      "Planning Commission",
    );
    expect(body("<h3>Past Meeting Materials</h3><b>Download PDF</b>")).toBe("Planning Commission");
    // A heading naming something else ends the lookback.
    expect(body("<h3>Joint Worksessions</h3>")).toBeNull();
    expect(body("<h3>Public Hearings</h3>")).toBeNull();
    expect(body("<h3>Downtown Development Authority</h3>")).toBe("Downtown Development Authority");
  });

  // Independent review of the first cut: common sub-headings and bold labels must not lose the
  // section's body, and a dated or long card title must not reach back to an earlier one.
  it("passes sub-headings and bold labels that name nothing", () => {
    const body = (between: string, row = "") =>
      extract(
        `<h2>Town Council</h2>${between}<ul><li>${row}<a href="/files/agenda-2026-11-03.pdf">Agenda</a></li></ul>`,
      ).meetings[0]?.body;
    for (const sub of [
      "<h3>Regular Meetings</h3>",
      "<h3>Special Meetings</h3>",
      "<h3>2026 Meeting Schedule</h3>",
      "<h3>Meeting Calendar</h3>",
      "<h3>Meeting Notices</h3>",
      "<h3>Agenda Center</h3>",
      "<h3>Q4 2026</h3>",
      "<p><strong>Time:</strong> 7 pm <strong>Location:</strong> Town Hall</p>",
      "<p><b>Click on a date to view</b></p>",
    ]) {
      expect(body(sub), sub).toBe("Town Council");
    }
    expect(body("", "<strong>Regular Meeting</strong> ")).toBe("Town Council");
    // page-v12: a row its own label calls cancelled gives no row at all.
    expect(body("", "<b>CANCELLED</b> ")).toBeUndefined();
    // A bold label naming a body is that body when it is a heading: alone between blocks or its
    // paragraph's whole text (page-v3: one sharing another row with links labels that row).
    expect(body("<div><strong>Planning Commission</strong></div>")).toBe("Planning Commission");
    expect(body("<p><strong>Planning Commission</strong></p>")).toBe("Planning Commission");
    expect(
      body(`<p><strong>Planning Commission</strong> <a href="/f/x-2026-10-01.pdf">Agenda</a></p>`),
    ).toBe("Town Council");
  });

  it("a dated or long card title decides on its own words", () => {
    const card = (title: string) =>
      extract(
        `<h3>Board of Trustees</h3><ul><li><a href="/f/agenda-2026-11-02.pdf">Agenda</a></li></ul>` +
          `<h3>${title}</h3><ul><li><a href="/f/agenda-2026-11-10.pdf">Agenda</a></li></ul>`,
      ).meetings.find((m) => m.meetingDate === "2026-11-10")?.body;
    expect(card("Parks Advisory Meeting - November 10, 2026")).toBeNull();
    expect(card("Town Council Meeting - November 10, 2026")).toBe("Town Council");
    expect(card("November 10, 2026")).toBe("Board of Trustees");
    // Lake City's cards: "Board of Trustees July 15th, 2026 6:30 pm".
    expect(card("Town Council November 10th, 2026 6:30 pm")).toBe("Town Council");
    expect(card("Town Council 11/10/2026 at 7 p.m.")).toBe("Town Council");
    // Second review: weekdays, noon and time zones say nothing either.
    expect(card("Tuesday, November 10, 2026")).toBe("Board of Trustees");
    expect(card("Tues. Nov 10, 2026 6:00 PM")).toBe("Board of Trustees");
    expect(card("Town Council Meeting November 10, 2026 at Noon")).toBe("Town Council");
    expect(card("Town Council Meeting November 10, 2026 7:00 PM MST")).toBe("Town Council");
    expect(card("Cancelled - November 10, 2026")).toBe("Board of Trustees");
    expect(
      card(
        "Historic Preservation Advisory Group meets the second Tuesday of every month at 6 pm in the Town Hall",
      ),
    ).toBeNull();
  });
});

// Hand check of page-v2 (tasks/odw-meetings-selfhosted-tighten, 50 WI rows): wrong bodies from a
// passed row title, lead words and a bold link in another row, and documents that are no meeting.
describe("page-v3 (tasks/odw-meetings-page-v3)", () => {
  it("Sherry: a dated row title decides; a job posting in the row is no meeting", () => {
    const r = extract(
      page("sherry-wi-table.html"),
      "https://townofsherry.wi.gov/government/agendas-minutes.php",
    );
    const at = (d: string) => r.meetings.filter((m) => m.meetingDate === d);
    // "Clerk-POSITION-ANNOUNCEMENT_12-12-2024-3.pdf", shown as "Packet", is a job posting.
    expect(at("2024-12-12")).toEqual([]);
    // "Special Meeting - 12/18/2024" is that row's own title: no body from the row above.
    expect(at("2024-12-18").map((m) => m.body)).toEqual([null]);
    // "Monthly Board Meeting - 12/10/2024": the board, without "Monthly".
    expect(at("2024-12-10").map((m) => m.body)).toEqual(["Board"]);
  });

  it("Germantown: a bold link is no heading; another row's label names no body", () => {
    const r = extract(
      page("germantown-wi-bold-links.html"),
      "https://towngermantownwashco.gov/agendas-minutes/",
    );
    const dec9 = r.meetings.find((m) => m.meetingDate === "2024-12-09");
    expect(dec9).toMatchObject({ body: null });
    expect(dec9?.agendaUrl).toContain("Regular-Meeting-Agenda-12.9.2024");
  });

  it("Goodrich: a Type A election notice is no meeting; the monthly agenda is", () => {
    const r = extract(
      page("goodrich-wi-library.html"),
      "https://goodrich-wi.proudcity.com/document-library",
    );
    const urls = r.meetings.flatMap((m) => [m.agendaUrl, m.minutesUrl]).filter(Boolean);
    expect(urls.some((u) => u!.includes("Type-A-Notice"))).toBe(false);
  });

  it("page-v9: link text that opens with 'Agenda' names an agenda, even when it later says 'Minutes'", () => {
    // Real link texts (2026-12-02). Jacinto City's Download Monitor links carry a description
    // after the title; the documents are agendas ("ITEMS ON THE AGENDA", hand-read).
    const kindOfLink = (text: string, href: string) => {
      const m = extract(`<ul><li><a href="${href}">${text}</a></li></ul>`).meetings[0];
      return m ? (m.agendaUrl ? "agenda" : m.minutesUrl ? "minutes" : "other") : null;
    };
    expect(
      kindOfLink(
        "Agenda (2014-01-13) City of Jacinto City Special Session Meeting Minutes Jan 13 2014 Ana Diaz Mayor",
        "https://www.jacintocity-tx.gov/download/8166/?tmstv=1794016106",
      ),
    ).toBe("agenda");
    expect(
      kindOfLink(
        "Agenda_2014-06-26_City of Jacinto City_Meeting Minutes",
        "https://www.jacintocity-tx.gov/download/8140/",
      ),
    ).toBe("agenda");
    // Unchanged: the kind word is not the opening one (Bellwood's files are minutes; Clinton
    // Township's "Agenda Setting Meeting" is a meeting's name) ...
    expect(
      kindOfLink(
        "Village Board Agenda November 25 2026 Minutes",
        "https://www.vil.bellwood.il.us/wp-content/uploads/AgendaBoardMeeting-112526-minutes.pdf",
      ),
    ).toBe("minutes");
    expect(
      kindOfLink(
        "02.23.2026 BOS Agenda Setting Meeting Minutes",
        "http://myclintontwp.net/wp-content/uploads/2026/03/02.23.2026-BOS-Agenda-Setting-Meeting-Minutes.pdf",
      ),
    ).toBe("minutes");
    // ... or both words name one combined document (Arp, Lovington: agenda + minutes in one file).
    expect(
      kindOfLink("AGENDA MINUTES APRIL 6TH, 2026", "https://www.cityofarptx.net/uploads/cms/a.pdf"),
    ).toBe("minutes");
    expect(kindOfLink("Agenda &amp; Minutes 03/10/2025", "https://x.gov/03102025-mtg.pdf")).toBe(
      "minutes",
    );
    expect(kindOfLink("Agenda/Minutes 03/10/2025", "https://x.gov/03102025-mtg.pdf")).toBe(
      "minutes",
    );
    // Review cases: a meeting named "Agenda ... Meeting" (NJ work sessions), dashes and words
    // between a combined pair, a file that says minutes, a section name in the title attribute.
    for (const text of [
      "Agenda Setting Meeting Minutes 02.23.2026",
      "Agenda Meeting Minutes January 5, 2026",
      "Agenda &#8211; Minutes 03/10/2025",
      "Agenda — Minutes 03/10/2025",
      "Agenda | Minutes 03/10/2025",
      "Agenda &amp; Draft Minutes 3/10/25",
    ])
      expect(kindOfLink(text, "https://x.gov/f/doc.pdf"), text).toBe("minutes");
    expect(
      kindOfLink(
        "Agenda (2026-03-10) Council Meeting Minutes",
        "https://x.gov/f/2026-03-10-minutes.pdf",
      ),
    ).toBe("minutes");
    const titled = extract(
      `<ul><li><a href="https://www.jacintocity-tx.gov/download/8166/" title="Agendas and Minutes">Agenda (2014-01-13) City of Jacinto City Special Session Meeting Minutes</a></li></ul>`,
    ).meetings[0];
    expect(titled?.agendaUrl).toBe("https://www.jacintocity-tx.gov/download/8166/");
  });

  it("strips lead words from body names", () => {
    const body = (h: string) =>
      extract(`<h3>${h}</h3><ul><li><a href="/f/agenda-2026-11-03.pdf">Agenda</a></li></ul>`)
        .meetings[0]?.body;
    expect(body("Monthly Town Board Meeting")).toBe("Town Board");
    expect(body("Next Town Board Meeting:")).toBe("Town Board");
    expect(body("Minutes Council")).toBe("Council");
    expect(body("Regular Village Board Meetings")).toBe("Village Board");
    expect(body("Meeting of the Town Board")).toBe("Town Board");
    expect(body("Minutes from Town Board")).toBe("Town Board");
    expect(body("Agendas and Minutes for Township Board")).toBe("Township Board");
  });

  it("bold labels name a body only in the link's own row", () => {
    const body = (html: string) => extract(html).meetings[0]?.body;
    const link = `<a href="/f/agenda-2026-11-03.pdf">Agenda</a>`;
    expect(
      body(`<h2>Town Board</h2><p><strong>Plan Commission</strong> Notice</p><p>${link}</p>`),
    ).toBe("Town Board");
    expect(body(`<h2>Town Board</h2><p><strong>Plan Commission</strong> ${link}</p>`)).toBe(
      "Plan Commission",
    );
  });

  it("drops documents that name no meeting, keeps election commission agendas", () => {
    const kept = (file: string, text = "Agenda") =>
      extract(`<ul><li><a href="/f/${file}">${text}</a></li></ul>`).meetings.length;
    expect(kept("Clerk-POSITION-ANNOUNCEMENT_11-03-2026.pdf", "Packet")).toBe(0);
    expect(kept("Job-Posting-11-03-2026.pdf")).toBe(0);
    expect(kept("Type-A-Notice_11-03-2026.docx", "Download")).toBe(0);
    expect(kept("Sample-Ballot-11-03-2026.pdf")).toBe(0);
    expect(kept("Newsletter-11-03-2026.pdf")).toBe(0);
    expect(kept("Election-Commission-Agenda-11-03-2026.pdf")).toBe(1);
    // Review: committee names and agenda items that only mention these words are meetings.
    expect(kept("Personnel-and-Employment-Committee-Agenda-11-03-2026.pdf")).toBe(1);
    expect(kept("x-11-03-2026.pdf", "Employment Relations Committee Agenda 11/3/2026")).toBe(1);
    expect(kept("x-11-03-2026.pdf", "Newsletter Committee Agenda 11/3/2026")).toBe(1);
    expect(
      kept("x-11-03-2026.pdf", "Agenda 11/3/2026 - approve job description, employment of clerk"),
    ).toBe(1);
    expect(kept("agenda-2026-11-03.pdf")).toBe(1);
  });
});

// Independent review of the first page-v3 cut: each case gave a wrong body or lost a meeting.
describe("page-v3 review cases", () => {
  const agenda = `<a href="/f/agenda-2026-11-03.pdf">Agenda</a>`;
  const body = (html: string) => extract(html).meetings[0]?.body;

  it("a bold label in a row holding the link's row names the body", () => {
    expect(
      body(`<ul><li><strong>Plan Commission</strong><ul><li>${agenda}</li></ul></li></ul>`),
    ).toBe("Plan Commission");
    expect(
      body(
        `<table><tr><td><strong>Plan Commission</strong></td><td><p>${agenda}</p></td></tr></table>`,
      ),
    ).toBe("Plan Commission");
  });

  it("second review: every link of a nested list, a label paragraph in the link's item", () => {
    const r = extract(
      `<ul><li><strong>Plan Commission</strong><ul><li><a href="/f/agenda-2026-11-03.pdf">Agenda</a></li><li><a href="/f/agenda-2026-11-17.pdf">Agenda</a></li></ul></li></ul>`,
    );
    expect(r.meetings.map((m) => m.body)).toEqual(["Plan Commission", "Plan Commission"]);
    expect(
      body(
        `<ul><li><p><strong>Plan Commission</strong> - meets 2nd Tuesday</p>${agenda}</li></ul>`,
      ),
    ).toBe("Plan Commission");
    // Another row's label still labels only that row (Sherry's table).
    expect(
      extract(
        `<h3>Town Board</h3><table><tr><td><strong>Plan Commission</strong> notice<br><a href="/f/agenda-2026-11-17.pdf">Agenda</a></td></tr><tr><td>${agenda}</td></tr></table>`,
      ).meetings.find((m) => m.meetingDate === "2026-11-03")?.body,
    ).toBe("Town Board");
  });

  it("a bold label alone in its paragraph is a heading, punctuation or not", () => {
    expect(
      body(`<h2>Town Board</h2><p><strong>Plan Commission</strong>:</p><p>${agenda}</p>`),
    ).toBe("Plan Commission");
  });

  it("row closes are matched exactly (not </pre> or </path>)", () => {
    expect(
      body(
        `<h2>Town Board</h2><p><strong>Plan Commission</strong><pre>x</pre> notice text</p><p>${agenda}</p>`,
      ),
    ).toBe("Town Board");
    expect(
      body(
        `<h2>Town Board</h2><p><svg><path d="M0"></path></svg><strong>Plan Commission</strong> meets monthly</p><p>${agenda}</p>`,
      ),
    ).toBe("Town Board");
  });

  it("date and time sub-headings under a body's section keep its body", () => {
    for (const sub of [
      "Tuesday, November 3, 2026 Regular Meeting",
      "Regular Meetings - 1st Tuesday at 7:00 PM",
      "November 3, 2026 Meeting",
    ]) {
      expect(body(`<h2>Plan Commission</h2><h3>${sub}</h3><ul><li>${agenda}</li></ul>`), sub).toBe(
        "Plan Commission",
      );
    }
  });

  it("a dated bold title over the link decides even under a body heading", () => {
    expect(
      body(
        `<h3>Plan Commission</h3><table><tr><td><strong>Special Meeting - 11/18/2026</strong><br><a href="/f/minutes-11-18-2026.pdf">Minutes</a></td></tr></table>`,
      ),
    ).toBeNull();
  });

  it("lead adjectives go only before a body word", () => {
    const h3 = (h: string) => body(`<h3>${h}</h3><ul><li>${agenda}</li></ul>`);
    // Never cut to "Events Committee": "special" marks a meeting title (MEETING_TITLE_RE), so no
    // body, as in page-v2.
    expect(h3("Special Events Committee")).toBeNull();
    expect(h3("Special Education Advisory Board")).toBeNull();
    expect(h3("Next Generation Committee")).toBe("Next Generation Committee");
    expect(h3("Special Planning Committee")).toBeNull();
    expect(h3("Regular Monthly Village Board Meeting")).toBe("Village Board");
  });

  it("a bold link still names the kind of bare date links under it", () => {
    const r = extract(
      `<h2>Town Board</h2><strong><a href="/agendas">Agendas</a></strong><ul><li><a href="/f/x-2026-11-03.pdf">11/3/2026</a></li></ul>`,
    );
    expect(r.meetings).toHaveLength(1);
    expect(r.meetings[0]).toMatchObject({ body: "Town Board" });
  });
});

describe("extractPageMeetings rules", () => {
  const html = (body: string) => `<html><body>${body}</body></html>`;

  it("skips a link naming two dates, an undated one and an out-of-range one", () => {
    const r = extract(
      html(`<ul>
        <li><a href="/m1.pdf">Minutes of 10/1/26 approved 10/15/26</a></li>
        <li><a href="/m2.pdf">Minutes</a></li>
        <li><a href="/m3.pdf">Agenda 1/1/1890</a></li>
        <li><a href="/m4.pdf">Agenda 1/1/2045</a></li>
        <li><a href="/m5.pdf">Agenda 11/3/2026</a></li>
      </ul>`),
    );
    expect(r).toMatchObject({ documentLinks: 5, ambiguous: 1, undated: 3 });
    expect(r.meetings.map((m) => [m.meetingDate, m.agendaUrl])).toEqual([
      ["2026-11-03", "https://example.gov/m5.pdf"],
    ]);
  });

  it("keeps only http(s) links and drops plain links whose text names no kind", () => {
    const r = extract(
      html(`<p><a href="javascript:void(0)">Agenda 11/3/2026</a>
        <a href="mailto:clerk@x.gov">Minutes 11/3/2026</a>
        <a href="/news/2026-11-03-council">Council met 11/3/2026</a>
        <a href="/calendar">Fee schedule 11/3/2026</a></p>`),
    );
    expect(r.meetings).toEqual([]);
    expect(r.documentLinks).toBe(0);
  });

  it("pairs agenda, minutes and video of one date and body; packets stand in for a missing agenda", () => {
    const r = extract(
      html(`<h2>Planning Commission Agendas</h2>
        <ul><li><a href="/p.pdf">Packet 11/3/2026</a></li>
            <li><a href="/min.pdf">Minutes 11/3/2026</a></li>
            <li><a href="https://www.youtube.com/watch?v=abc">11/3/2026</a></li></ul>`),
    );
    expect(r.meetings).toEqual([
      {
        meetingDate: "2026-11-03",
        body: "Planning Commission",
        title: "Packet 11/3/2026",
        agendaUrl: "https://example.gov/p.pdf",
        minutesUrl: "https://example.gov/min.pdf",
        videoUrl: "https://www.youtube.com/watch?v=abc",
        dateSource: "link_text",
        confidence: 0.9,
      },
    ]);
  });

  it("reads a date from the aria-label and decodes entities", () => {
    const r = extract(
      html(`<a href="/files/x.pdf" aria-label="Agenda attachment for 2026-11-24 City Council">Agenda</a>
            <a href="/files/y.pdf">Minutes &ndash; Nov&#46; 10, 2026</a>`),
    );
    expect(r.meetings.map((m) => m.meetingDate)).toEqual(["2026-11-24", "2026-11-10"]);
  });

  it("stays fast on a hostile page and caps its rows", () => {
    const evil = "<a ".repeat(400_000) + `<a href="/a.pdf">${"Agenda ".repeat(5000)}`;
    const many = Array.from(
      { length: 3000 },
      (_, i) =>
        `<li><a href="/a${i}.pdf">Agenda ${(i % 12) + 1}/${(i % 28) + 1}/20${10 + (i % 15)}</a></li>`,
    ).join("");
    const t0 = Date.now();
    expect(extract(evil).meetings).toEqual([]);
    const r = extract(`<ul>${many}</ul>`);
    expect(Date.now() - t0).toBeLessThan(5000);
    expect(r.meetings.length).toBeLessThanOrEqual(1000);
    expect(r.meetings.length).toBeGreaterThan(100);
  });
});

describe("review fixes (tasks/odw-meetings-index-build-2)", () => {
  it("never dates a link from text after the previous link when the page has no rows", () => {
    const r = extract(
      `<div><a href="/DocumentCenter/View/101">Agenda</a> <span>November 5, 2026</span></div>` +
        `<div><a href="/DocumentCenter/View/102">Agenda</a> <span>November 12, 2026</span></div>`,
    );
    expect(r.meetings).toEqual([]);
    expect(r.undated).toBe(2);
  });

  it("reads dates from file names with underscores", () => {
    const r = extract(
      `<li><a href="/files/BOT_Agenda_2026_11_24.pdf">Download</a></li>` +
        `<li><a href="/files/Minutes_11_10_2026.pdf">Download</a></li>`,
    );
    expect(r.meetings.map((m) => [m.meetingDate, m.dateSource])).toEqual([
      ["2026-11-24", "file_name"],
      ["2026-11-10", "file_name"],
    ]);
  });

  it("stays fast when no link is ever closed", () => {
    const t0 = Date.now();
    expect(extract('<a href="x.pdf">Agenda 1/2/26 '.repeat(100_000)).meetings).toEqual([]);
    expect(Date.now() - t0).toBeLessThan(3000);
  });
});

describe("page-v5: heading dates that are no meeting's (tasks/odw-meetings-selfhosted-fix)", () => {
  const card = (posted: string, file: string) =>
    `<div class="row"><h3><a href="/documents/x/">Agenda</a></h3>` +
    `<div class="text-muted">${posted}</div>` +
    `<a href="https://storage.example.com/u/${file}" class="btn">Download</a></div>`;
  const list = (rows: [string, string, string][]) =>
    `<h2>Minutes</h2><ul>` +
    rows
      .map(([d, f, t]) => `<li>${d} <a href="/tools-data/documents/${f}.pdf">${t}</a></li>`)
      .join("") +
    `</ul>`;

  it("Goodrich: a 'Posted on' date in a document card dates no meeting", () => {
    const r = extract(
      `<h2>Agendas</h2>` + card("Posted on June 13, 2022", "2022-June-Agenda.docx"),
      "https://goodrich-wi.proudcity.com/document-library",
    );
    expect(r.meetings).toEqual([]);
    // The download and the card's own title link: neither names a meeting date now.
    expect(r.undated).toBe(2);
    // The fixture's November 2024 card ("Posted on November 7, 2024") gives no row either.
    const f = extract(
      page("goodrich-wi-library.html"),
      "https://goodrich-wi.proudcity.com/document-library",
    );
    expect(f.meetings).toEqual([]);
  });

  it("posting words before a date, in any common form, date nothing", () => {
    for (const posted of [
      "Posted: 11/3/2026",
      "posted 11/03/2026",
      "Published on November 3, 2026",
      "Uploaded 2026-11-03",
      "Last updated: Nov 3, 2026",
      "Date added 11/3/2026",
      "Modified 11/3/26",
    ]) {
      const r = extract(`<ul><li>${posted} <a href="/f/agenda.pdf">Agenda</a></li></ul>`);
      expect(r.meetings, posted).toEqual([]);
    }
    // Link text too: "Agenda (posted 11/3/2026)" names when it went up, not the meeting.
    expect(extract(`<a href="/f/a.pdf">Agenda (posted 11/3/2026)</a>`).meetings).toEqual([]);
  });

  it("a posting word elsewhere in the row leaves the meeting date alone", () => {
    const r = extract(
      `<ul><li>Updated Agenda - Town Board 11/5/2026 <a href="/f/agenda.pdf">PDF Agenda</a></li>` +
        `<li><a href="/f/posted-notice-of-quorum-11-3-26.pdf">Agenda</a></li></ul>`,
    );
    expect(r.meetings.map((m) => m.meetingDate).sort()).toEqual(["2026-11-03", "2026-11-05"]);
    // "Posted on" does not stop a later, separate meeting date in the same row.
    const both = extract(
      `<ul><li>Meeting 11/10/2026 (posted 11/3/2026) <a href="/f/agenda.pdf">Agenda</a></li></ul>`,
    );
    expect(both.meetings.map((m) => m.meetingDate)).toEqual(["2026-11-10"]);
  });

  it("Franklin: a row dated 2024 linking a file named for 2023 gives no row", () => {
    const r = extract(
      page("franklin-wi-table.html"),
      "https://franklinkewauneecowi.gov/agenda-minutes/",
    );
    const urls = r.meetings.flatMap((m) => [m.agendaUrl, m.minutesUrl]).filter(Boolean);
    expect(urls.some((u) => u!.includes("23-annual-meeting"))).toBe(false);
    // "24mayagenda" and "24-spec-apr-road-minutes" agree with their rows and are kept.
    expect(r.meetings.find((m) => m.meetingDate === "2024-05-13")?.minutesUrl).toContain(
      "24mayminutes",
    );
    expect(r.meetings.find((m) => m.meetingDate === "2024-04-15")?.minutesUrl).toContain(
      "24-spec-apr-road-minutes",
    );
  });

  it("Elk Mound: a file naming another month than its row gives no row", () => {
    const r = extract(
      list([
        ["1/1/2023", "financial-audit-notice-2-2023", "Agenda"],
        ["3/5/2026", "ems-quorum", "Minutes"],
        ["8/27/2026", "tem-special-meeting-8-27", "Minutes"],
        ["11/14/2026", "minutes-of-the-budget-hearing-nov-2026", "Minutes"],
        ["12/10/2026", "minutes-of-the-november-meeting", "Minutes"],
      ]),
      "https://www.townofelkmound.com/minutes",
    );
    expect(r.meetings.map((m) => m.meetingDate).sort()).toEqual([
      "2026-03-05",
      "2026-08-27",
      "2026-11-14",
    ]);
  });

  it("a file naming the next year (a budget, a fiscal year) keeps its row; an earlier one does not", () => {
    const r = extract(
      list([
        ["11/14/2025", "2026-budget-hearing", "Minutes"],
        ["4/21/2026", "2026-for-2025-annual-meeting-minutes", "Minutes"],
        ["4/16/2024", "2023-annual-meeting", "Minutes"],
        ["4/10/2024", "annual-meeting-2022-2023", "Minutes"],
      ]),
    );
    expect(r.meetings.map((m) => m.meetingDate).sort()).toEqual(["2025-11-14", "2026-04-21"]);
  });

  it("a short leading number is a year only when it cannot be a month, or a month name follows", () => {
    const r = extract(
      list([
        ["4/16/2024", "12-agenda", "Agenda"],
        ["4/17/2024", "10dec-minutes", "Minutes"],
        ["5/13/2024", "24mayagenda", "Agenda"],
      ]),
    );
    expect(r.meetings.map((m) => m.meetingDate).sort()).toEqual(["2024-04-16", "2024-05-13"]);
  });

  it("Elk Mound: a page that shows month-only dates as the 1st has those dates refused", () => {
    const rows: [string, string, string][] = [
      ["11/1/2019", "minutes-of-the-budget-hearing-nov-2019", "Minutes"],
      ["1/1/2023", "caucus-notice", "Agenda"],
      ["4/1/2024", "annual-meeting-notice", "Agenda"],
      ["9/10/2026", "bor-continuance", "Agenda"],
      ["8/27/2026", "tem-special-meeting", "Minutes"],
      ["3/5/2026", "ems-quorum", "Minutes"],
    ];
    const r = extract(list(rows), "https://www.townofelkmound.com/minutes");
    expect(r.meetings.map((m) => m.meetingDate).sort()).toEqual([
      "2026-03-05",
      "2026-08-27",
      "2026-09-10",
    ]);
    // On a page of ordinary dates a meeting on the 1st stays (two 1sts of ten is no pattern).
    const usual = rows.slice(3).concat([
      ["4/1/2026", "april-meeting", "Minutes"],
      ["6/1/2026", "june-meeting", "Minutes"],
      ["7/14/2026", "july-meeting", "Minutes"],
      ["8/11/2026", "aug-meeting", "Minutes"],
      ["9/8/2026", "sept-meeting", "Minutes"],
      ["10/13/2026", "oct-meeting", "Minutes"],
      ["11/10/2026", "nov-meeting", "Minutes"],
    ]);
    expect(extract(list(usual)).meetings).toHaveLength(10);
  });

  it("review: ids, hashes, ordinals and plain words in file names name no year or month", () => {
    const one = (file: string, href = `/f/${file}.pdf`) =>
      extract(`<ul><li>3/10/2026 <a href="${href}">Agenda</a></li></ul>`).meetings.map(
        (m) => m.meetingDate,
      );
    for (const file of [
      "a1b2c3_4768e89d17c64dec7b71699db68c2d5",
      "18b2c3_4768e89d17c6424790b71699db68c2d5",
      "18th-ave-project-agenda",
      "21st-street-agenda",
      "regular-meeting-may-be-recorded",
      "agenda-page-1-2026",
    ]) {
      expect(one(file), file).toEqual(["2026-03-10"]);
    }
    expect(one("", "/DocumentCenter/View/2019")).toEqual(["2026-03-10"]);
    // Real month and year words still count.
    expect(one("may-2025-agenda")).toEqual([]);
    expect(one("agenda-2025-may")).toEqual([]);
    // Two months named ("may" beside "april"): no single month to contradict the row.
    expect(one("may-agenda-and-april-minutes2026")).toEqual(["2026-03-10"]);
  });

  it("review: posting dates behind a weekday or a 'Date' label date nothing", () => {
    for (const posted of ["Posted on Tuesday, March 3, 2026", "Posted Date: 3/3/2026"]) {
      const r = extract(`<ul><li>${posted} <a href="/f/agenda.pdf">Agenda</a></li></ul>`);
      expect(r.meetings, posted).toEqual([]);
    }
  });

  it("Elk Mound live: row dates that a file name backs up do not dilute the placeholder share", () => {
    // 20 rows whose minutes link takes its date from the row and whose agenda's file name names
    // the same date (backed up), plus 9 row-only dates of which 3 are the 1st. page-v5 counted
    // all 29 row dates (3 of 29 = 10%) and kept Elk Mound's 2019-11-01 row.
    const backed: string[] = [];
    for (let i = 0; i < 20; i++) {
      const m = (i % 9) + 1;
      const d = 10 + (i % 15);
      const y = 2020 + Math.floor(i / 9);
      backed.push(
        `<li>${m}/${d}/${y} <a href="/tools-data/documents/${y}-${m}-${d}-agenda.pdf">Agenda</a>` +
          ` <a href="/tools-data/documents/minutes-${i}.pdf">Minutes</a></li>`,
      );
    }
    const solo = [
      ["11/1/2019", "minutes-of-the-budget-hearing-nov-2019"],
      ["10/1/2017", "notice-of-special-meeting-10-17"],
      ["4/1/2023", "public-hearing-for-ordinance-amendments-4-23"],
      ["9/10/2026", "bor-continuance"],
      ["8/27/2026", "tem-special-meeting"],
      ["3/5/2026", "ems-quorum"],
      ["3/24/2026", "ems-district-meeting"],
      ["5/14/2026", "bor-agenda-adjourn"],
      ["1/9/2025", "notice-of-caucus"],
    ].map(([d, f]) => `<li>${d} <a href="/tools-data/documents/${f}.pdf">Minutes</a></li>`);
    const r = extract(
      `<h2>Minutes</h2><ul>${backed.join("")}${solo.join("")}</ul>`,
      "https://www.townofelkmound.com/minutes",
    );
    const dates = r.meetings.map((m) => m.meetingDate);
    expect(dates).not.toContain("2019-11-01");
    expect(dates).not.toContain("2017-10-01");
    expect(dates).not.toContain("2023-04-01");
    expect(dates).toContain("2026-09-10");
    expect(dates).toContain("2020-01-10");
  });

  it("dates read from the link text or the file name are untouched by the heading rules", () => {
    const r = extract(
      list([
        ["", "2023-annual-meeting-4-18-2023", "Minutes"],
        ["", "x", "Minutes November 1, 2026"],
        ["", "y", "Agenda 1/1/2026"],
        ["", "z", "Agenda 2/1/2026"],
      ]),
    );
    expect(r.meetings.map((m) => m.meetingDate).sort()).toEqual([
      "2023-04-18",
      "2026-01-01",
      "2026-02-01",
      "2026-11-01",
    ]);
  });
});

describe("page-v7: link text against file name, scan stamps (tasks/odw-meetings-selfhosted-expand)", () => {
  // Real link texts and file names from the IL/TX/OH/PA page-v6 hand check (2026-12-02).
  const minutes = (rows: [string, string][]) =>
    `<h2>Minutes</h2><ul>` +
    rows.map(([t, f]) => `<li><a href="/wp-content/uploads/${f}">${t}</a></li>`).join("") +
    `</ul>`;

  it("Grand Ridge, Millersburg: a link text the file name contradicts gives no row", () => {
    const r = extract(
      minutes([
        ["December 15, 2025", "2026/01/12-16-2025-Village-Board-Meetings.pdf"],
        [
          "June 4, 2025 Planning Commission Meeting Minutes",
          "2025/07/May-28-2025-Committee-of-the-Whole.pdf",
        ],
        ["July 9, 2020 Board Meeting Minutes", "July-9-2020-BoardMeetingMinutes_07242020.pdf"],
      ]),
    );
    // The third file names the link's date ("July-9-2020") and a later one (07242020): it agrees.
    expect(r.meetings.map((m) => m.meetingDate)).toEqual(["2020-07-09"]);
    expect(r.ambiguous).toBe(2);
  });

  it("a file name that agrees, or names no date, keeps the link text's date", () => {
    const r = extract(
      minutes([
        ["February 10, 2025 Agenda", "cc_agenda_021025_20250206165651.pdf"],
        ["June 2, 2025", "060225-MTwp-minutes.pdf"],
        ["Minutes 01-14-2025", "Minutes_2025_01142025.pdf"],
        ["March 3, 2026", "regular-meeting-minutes.pdf"],
        ["April 7, 2026", "4a1-BOS-Mtg-Mins-2026.pdf"],
      ]),
    );
    expect(r.meetings.map((m) => m.meetingDate).sort()).toEqual([
      "2025-01-14",
      "2025-02-10",
      "2025-06-02",
      "2026-03-03",
      "2026-04-07",
    ]);
    expect(r.ambiguous).toBe(0);
  });

  it("a scanner's date-and-time file name is no date: the link text's date stands", () => {
    const r = extract(
      minutes([
        ["January 12, 2024", "Scan_2024_01_09_07_32_03_428.pdf"],
        ["Highway Agenda 9/23/2026 @ 5:30 PM", "MX-3110N_20260921_120641.pdf"],
        ["November 9, 2026 Agenda", "Xerox_Scan_2026-11-03_12.39.10_PM.pdf"],
      ]),
    );
    expect(r.meetings.map((m) => m.meetingDate).sort()).toEqual([
      "2024-01-12",
      "2026-09-23",
      "2026-11-09",
    ]);
  });

  it("review: a bare document id or a scanner's clock in the file name contradicts nothing", () => {
    const r = extract(
      `<h2>Agendas</h2><ul>` +
        `<li><a href="/DocumentCenter/View/102125">November 3, 2026 Agenda</a></li>` +
        `<li><a href="/uploads/Xerox_Scan_2026-11-03_10.15.25_AM.pdf">November 9, 2026 Agenda</a></li>` +
        `</ul>`,
    );
    expect(r.meetings.map((m) => m.meetingDate).sort()).toEqual(["2026-11-03", "2026-11-09"]);
    expect(r.ambiguous).toBe(0);
  });

  it("Chardon: a file named for its upload time dates no meeting", () => {
    const r = extract(
      minutes([
        ["Open File", "sites/25/2024/11/2020-08-14-21-57.pdf"],
        ["Open File", "sites/25/2024/11/2020-11-30-14-02.pdf"],
        ["Open File", "sites/25/2024/11/2021-10-20-regular.pdf"],
      ]),
    );
    expect(r.meetings.map((m) => m.meetingDate)).toEqual(["2021-10-20"]);
    expect(r.undated).toBe(2);
  });

  it("datesIn: a time of day after a file-name date makes it a stamp; a round meeting time does not", () => {
    expect(datesIn("2020-08-14-21-57", true)).toEqual([]);
    expect(datesIn("Scan_2024_01_09_07_32_03_428", true)).toEqual([]);
    expect(datesIn("Xerox_Scan_2026-11-03_12.39.10_PM", true)).toEqual([]);
    expect(datesIn("MX-3110N_20260921_120641", true)).toEqual([]);
    expect(datesIn("Minutes_07242020_080753", true)).toEqual([]);
    // A meeting's own time: on a quarter hour, or HHMM00 (unchanged since page-v4).
    expect(datesIn("agenda-2026-11-03-19-00", true)).toEqual(["2026-11-03"]);
    expect(datesIn("agenda-2026-11-03-18-45", true)).toEqual(["2026-11-03"]);
    // Two dates side by side are two dates, not a date and a clock.
    expect(datesIn("minutes-11-03-26-12-01-26", true).sort()).toEqual(["2026-11-03", "2026-12-01"]);
    expect(datesIn("minutes_110326_120126", true).sort()).toEqual(["2026-11-03", "2026-12-01"]);
    expect(datesIn("agenda-11-03-2026-18-30", true)).toEqual(["2026-11-03"]);
    expect(datesIn("Agenda_11232026_183000", true)).toEqual(["2026-11-23"]);
    // Not in prose: link text is read as before.
    expect(datesIn("2020-08-14 21-57")).toEqual(["2020-08-14"]);
  });
});

describe("vocabularies", () => {
  it("are the ones the table and flow use", () => {
    expect(PAGE_DATE_SOURCES).toEqual(["link_text", "file_name", "heading"]);
    expect(PAGE_EXTRACT_OUTCOMES).toEqual(["extracted", "no_meetings", "no_evidence"]);
    expect(PAGE_EXTRACTOR_VERSION).toBe("page-v19");
  });
});

describe("parsePageExtract", () => {
  it("takes a few locations instead of a state", () => {
    expect(parsePageExtract({ location_ids: [3, 4] })).toMatchObject({
      ok: true,
      input: { state: "", locationIds: [3, 4], afterId: 0 },
    });
    for (const location_ids of [[], [0], ["1"], "3", Array.from({ length: 26 }, (_, i) => i + 1)])
      expect(parsePageExtract({ location_ids }).ok).toBe(false);
    expect(parsePageExtract({ state: "CO", location_ids: [3] }).ok).toBe(false);
  });

  it("validates the body", () => {
    expect(parsePageExtract({ state: "co" })).toEqual({
      ok: true,
      input: { state: "CO", afterId: 0, limit: 10, dryRun: false },
    });
    for (const bad of [
      null,
      { state: "Colorado" },
      { state: "CO", after_id: -1 },
      { state: "CO", limit: MAX_PAGE_EXTRACT_BATCH + 1 },
      { state: "CO", limit: 0 },
      { state: "CO", dry_run: "yes" },
    ]) {
      expect(parsePageExtract(bad).ok, JSON.stringify(bad)).toBe(false);
    }
  });
});

describe("extractStateMeetingPages", () => {
  const PAGE = `<ul><li><a href="/a1.pdf">Agenda November 3, 2026</a></li>
    <li><a href="/m1.pdf">Minutes November 3, 2026</a></li>
    <li><a href="a2.pdf">Agenda October 20, 2026</a></li></ul>`;

  async function seeded() {
    const { db, sqlite } = await migratedD1();
    seedGovernments(sqlite, [
      { id: "1", name: "Town of Silt", state: "CO", status: "found" },
      { id: "2", name: "Town of Erie", state: "CO", status: "found" },
      { id: "3", name: "Town of Holly", state: "CO", status: "found" },
      { id: "4", name: "Town of Ames", state: "IA", status: "found" },
    ]);
    for (const g of ["1", "2", "3", "4"]) {
      sqlite
        .prepare(
          `INSERT INTO website_candidates (id, government_id, url, source, found_at, verdict)
           VALUES (?, ?, ?, 'manual', '2026-10-01', 'accepted')`,
        )
        .all(Number(g) * 10, g, `https://town${g}.gov/`);
      sqlite
        .prepare(
          `UPDATE government_websites SET website_url = ?, candidate_id = ? WHERE government_id = ?`,
        )
        .all(`https://town${g}.gov/`, Number(g) * 10, g);
    }
    const loc = (id: number, gid: string, url: string, key: string | null, verdict = "confirmed") =>
      sqlite
        .prepare(
          `INSERT INTO essential_locations (id, government_id, website_candidate_id, category, url,
             host_kind, method, verdict, verified_at, evidence_r2_key, found_at)
           VALUES (?, ?, ?, 'meetings', ?, 'own_site', 'strong_label', ?, '2026-10-28T07:00:00Z', ?,
                   '2026-10-01')`,
        )
        .all(id, gid, Number(gid) * 10, url, verdict, key);
    loc(101, "1", "https://town1.gov/agendas", "essentials/1/10/verify/a.html");
    loc(102, "2", "https://town2.gov/AgendaCenter", "essentials/2/20/verify/b.html");
    loc(103, "3", "https://town3.gov/minutes", null);
    loc(104, "4", "https://town4.gov/agendas", "essentials/4/40/verify/d.html");
    loc(105, "1", "https://town1.gov/old", "essentials/1/10/verify/e.html", "rejected");
    loc(106, "3", "https://town3.gov/meetings", "essentials/3/30/verify/gone.html");
    const store = new Map<string, string>([
      ["essentials/1/10/verify/a.html", PAGE],
      ["essentials/2/20/verify/b.html", PAGE],
      ["essentials/4/40/verify/d.html", PAGE],
    ]);
    const bucket = {
      get: (key: string) =>
        Promise.resolve(
          store.has(key)
            ? {
                arrayBuffer: () => Promise.resolve(new TextEncoder().encode(store.get(key)).buffer),
                // Verification followed a redirect to a trailing-slash URL.
                customMetadata: { final_url: "https://town1.gov/agendas/" },
              }
            : null,
        ),
    } as unknown as R2Bucket;
    return { db, sqlite, bucket, store };
  }

  it("reads a page's new copy: still listed moves and keeps its id, new is added, gone is hidden", async () => {
    const { db, sqlite, bucket, store } = await seeded();
    const input = { state: "CO", afterId: 0, limit: 10, dryRun: false };
    await extractStateMeetingPages(db, bucket, input, NOW);
    const rows = () =>
      sqlite
        .prepare(
          `SELECT p.id, s.r2_key AS copy, meeting_date AS date FROM page_meeting_extractions p
           JOIN source_snapshots s ON s.id = p.snapshot_id ORDER BY p.id`,
        )
        .all() as { id: number; copy: string; date: string }[];
    const [nov, oct] = rows();
    // Read again: the October meeting is gone, November is the same, one is new.
    const key = "essentials/1/10/verify/a2.html";
    store.set(
      key,
      `<ul><li><a href="/n.pdf">Agenda November 17, 2026</a></li>
       <li><a href="/a1.pdf">Agenda November 3, 2026</a></li>
       <li><a href="/m1.pdf">Minutes November 3, 2026</a></li></ul>`,
    );
    sqlite
      .prepare(`UPDATE essential_locations SET evidence_r2_key = ?, verified_at = ? WHERE id = 101`)
      .all(key, "2026-11-20T07:00:00Z");
    const later = new Date("2026-11-21T00:00:00Z");
    const byId = { state: "", locationIds: [101], afterId: 0, limit: 10, dryRun: false };
    const again = await extractStateMeetingPages(db, bucket, byId, later);
    expect(again).toMatchObject({ scanned: 1, rows: 2, inserted: 1, nextAfterId: null });
    expect(again.locations[0]!.new_links).toEqual(["https://town1.gov/n.pdf"]);
    expect(rows()).toEqual([
      { ...nov, copy: key },
      oct,
      { id: expect.any(Number) as number, copy: key, date: "2026-11-17" },
    ]);
    const current = await governmentPageExtractions(db, "1", "2027-01-01", 10);
    expect(current.map((r) => r.meeting_date)).toEqual(["2026-11-17", "2026-11-03"]);
    // The same copy again changes nothing; a copy with no meeting hides nothing.
    expect(await extractStateMeetingPages(db, bucket, byId, later)).toMatchObject({ inserted: 0 });
    store.set("essentials/1/10/verify/a3.html", "<p>Under repair</p>");
    sqlite
      .prepare(`UPDATE essential_locations SET evidence_r2_key = ? WHERE id = 101`)
      .all("essentials/1/10/verify/a3.html");
    await extractStateMeetingPages(db, bucket, byId, later);
    expect(await governmentPageExtractions(db, "1", "2027-01-01", 10)).toEqual(current);
  });

  it("extracts one state's own-site pages from their stored copies, once", async () => {
    const { db, sqlite, bucket } = await seeded();
    const input = { state: "CO", afterId: 0, limit: 10, dryRun: false };
    const first = await extractStateMeetingPages(db, bucket, input, NOW);
    expect(first).toMatchObject({
      state: "CO",
      extractorVersion: PAGE_EXTRACTOR_VERSION,
      scanned: 3,
      platform: 1,
      byOutcome: { extracted: 1, no_meetings: 0, no_evidence: 2 },
      rows: 2,
      inserted: 2,
      nextAfterId: null,
    });
    expect(first.locations.map((l) => [l.location_id, l.outcome])).toEqual([
      [101, "extracted"],
      [103, "no_evidence"],
      [106, "no_evidence"],
    ]);
    const snapshots = sqlite
      .prepare(
        `SELECT id, source, source_url, r2_key, bytes, fetched_at FROM source_snapshots WHERE source = ?`,
      )
      .all(EVIDENCE_SNAPSHOT_SOURCE);
    expect(snapshots).toEqual([
      {
        id: first.locations[0]!.snapshot_id,
        source: "essentials_evidence",
        source_url: "https://town1.gov/agendas",
        r2_key: "essentials/1/10/verify/a.html",
        bytes: new TextEncoder().encode(PAGE).byteLength,
        fetched_at: "2026-10-28T07:00:00Z",
      },
    ]);
    expect(
      sqlite
        .prepare(
          `SELECT government_id, essential_location_id, meeting_date, agenda_url, minutes_url,
                  date_source, extractor_version FROM page_meeting_extractions ORDER BY meeting_date`,
        )
        .all(),
    ).toEqual([
      {
        government_id: "1",
        essential_location_id: 101,
        meeting_date: "2026-10-20",
        agenda_url: "https://town1.gov/agendas/a2.pdf",
        minutes_url: null,
        date_source: "link_text",
        extractor_version: PAGE_EXTRACTOR_VERSION,
      },
      {
        government_id: "1",
        essential_location_id: 101,
        meeting_date: "2026-11-03",
        agenda_url: "https://town1.gov/a1.pdf",
        minutes_url: "https://town1.gov/m1.pdf",
        date_source: "link_text",
        extractor_version: PAGE_EXTRACTOR_VERSION,
      },
    ]);
    // A re-run adds nothing and registers the page once.
    const again = await extractStateMeetingPages(db, bucket, input, NOW);
    expect(again).toMatchObject({ rows: 2, inserted: 0 });
    expect(again.locations[0]!.snapshot_id).toBe(first.locations[0]!.snapshot_id);
    expect(
      sqlite
        .prepare(`SELECT COUNT(*) n FROM source_snapshots WHERE source = ?`)
        .get(EVIDENCE_SNAPSHOT_SOURCE),
    ).toEqual({ n: 1 });
    expect(
      sqlite
        .prepare(
          `SELECT status, COUNT(*) n FROM flow_runs WHERE flow = ? GROUP BY status ORDER BY status`,
        )
        .all(MEETINGS_PAGE_EXTRACT_FLOW),
    ).toEqual([
      { status: "extracted", n: 2 },
      { status: "no_evidence", n: 4 },
    ]);
  });

  it("pages by location id, and a dry run writes nothing", async () => {
    const { db, sqlite, bucket } = await seeded();
    const page1 = await extractStateMeetingPages(
      db,
      bucket,
      { state: "CO", afterId: 0, limit: 2, dryRun: true },
      NOW,
    );
    expect(page1.nextAfterId).toBe(102);
    expect(page1.locations[0]!.meetings?.map((m) => m.meetingDate)).toEqual([
      "2026-11-03",
      "2026-10-20",
    ]);
    const page2 = await extractStateMeetingPages(
      db,
      bucket,
      { state: "CO", afterId: 102, limit: 2, dryRun: true },
      NOW,
    );
    expect(page2.locations.map((l) => l.location_id)).toEqual([103, 106]);
    expect(page2.nextAfterId).toBe(106);
    for (const t of ["page_meeting_extractions", "flow_runs"]) {
      expect(sqlite.prepare(`SELECT COUNT(*) n FROM ${t}`).get(), t).toEqual({ n: 0 });
    }
    expect(
      sqlite
        .prepare(`SELECT COUNT(*) n FROM source_snapshots WHERE source = ?`)
        .get(EVIDENCE_SNAPSHOT_SOURCE),
    ).toEqual({ n: 0 });
  });
});

describe("video host links (review follow-up)", () => {
  it("a channel link in a dated row is no meeting video; a dated one is", () => {
    const r = extract(
      `<li>© 2026-12-31 <a href="https://youtube.com/@town">Youtube</a></li>` +
        `<li><a href="https://youtu.be/abc">11/3/2026</a></li>`,
    );
    expect(r.meetings.map((m) => [m.meetingDate, m.videoUrl])).toEqual([
      ["2026-11-03", "https://youtu.be/abc"],
    ]);
  });
});

describe("migration 0022 keys", () => {
  async function base() {
    const { db, sqlite } = await migratedD1();
    seedGovernments(sqlite, [{ id: "1", name: "Town", state: "CO", status: "found" }]);
    sqlite.exec(`
      INSERT INTO website_candidates (id, government_id, url, source, found_at, verdict)
        VALUES (10, '1', 'https://t.gov/', 'manual', '2026-10-01', 'accepted');
      INSERT INTO essential_locations (id, government_id, website_candidate_id, category, url,
                                       host_kind, method, verdict, found_at)
        VALUES (101, '1', 10, 'meetings', 'https://t.gov/m', 'own_site', 'strong_label',
                'confirmed', '2026-10-01');
      INSERT INTO source_snapshots (id, source, source_url, r2_key, sha256, bytes, fetched_at)
        VALUES (7, 'essentials_evidence', 'x', 'k7', 's', 1, '2026-10-01'),
               (8, 'essentials_evidence', 'x', 'k8', 's', 1, '2026-11-01');`);
    const row = (snap: number, video: string | null, body: string | null, minutes: string | null) =>
      sqlite
        .prepare(
          `INSERT OR IGNORE INTO page_meeting_extractions (government_id, essential_location_id,
             page_url, snapshot_id, extractor_version, meeting_date, body, agenda_url, minutes_url,
             video_url, date_source, created_at)
           VALUES ('1', 101, 'https://t.gov/m', ?, 'page-v1', '2026-11-10', ?, 'https://t.gov/a.pdf',
                   ?, ?, 'link_text', '2026-12-01')`,
        )
        .all(snap, body, minutes, video);
    return { db, sqlite, row };
  }

  it("keeps two meetings of one date that differ only by video or body", async () => {
    const { sqlite, row } = await base();
    row(7, "https://youtu.be/a", "City Council", null);
    row(7, "https://youtu.be/b", "Planning Commission", null);
    row(7, "https://youtu.be/b", "Planning Commission", null);
    expect(sqlite.prepare(`SELECT COUNT(*) n FROM page_meeting_extractions`).get()).toEqual({
      n: 2,
    });
  });

  it("gives a re-verified page's copy its own rows; status counts the latest copy only", async () => {
    const { db, sqlite, row } = await base();
    row(7, null, null, null);
    row(8, null, null, "https://t.gov/min.pdf");
    expect(sqlite.prepare(`SELECT COUNT(*) n FROM page_meeting_extractions`).get()).toEqual({
      n: 2,
    });
    const { meetingsIndexStatus } = await import("../meetings.js");
    expect((await meetingsIndexStatus(db)).extractions).toEqual([
      { extractorVersion: "page-v1", rows: 1, governments: 1, locations: 1 },
    ]);
  });
});

describe("migration 0022 keeps every existing row", () => {
  it("applies over rows written under 0021's key without losing any", async () => {
    const { sqlite } = await migratedD1({ through: "0021_meetings_depth.sql" });
    seedGovernments(sqlite, [{ id: "1", name: "Town", state: "CO", status: "found" }]);
    sqlite.exec(`
      INSERT INTO website_candidates (id, government_id, url, source, found_at, verdict)
        VALUES (10, '1', 'https://t.gov/', 'manual', '2026-10-01', 'accepted');
      INSERT INTO essential_locations (id, government_id, website_candidate_id, category, url,
                                       host_kind, method, verdict, found_at)
        VALUES (101, '1', 10, 'meetings', 'https://t.gov/m', 'own_site', 'strong_label',
                'confirmed', '2026-10-01');
      INSERT INTO source_snapshots (id, source, source_url, r2_key, sha256, bytes, fetched_at)
        VALUES (7, 'essentials_evidence', 'x', 'k7', 's', 1, '2026-10-01');`);
    for (let i = 0; i < 20; i++) {
      sqlite
        .prepare(
          `INSERT OR IGNORE INTO page_meeting_extractions (government_id, essential_location_id,
             page_url, snapshot_id, extractor_version, meeting_date, agenda_url, minutes_url,
             video_url, body, date_source, created_at)
           VALUES ('1', 101, 'https://t.gov/m', 7, 'page-v1', ?, ?, ?, ?, ?, 'link_text', 'x')`,
        )
        .all(
          `2026-11-${String((i % 9) + 1).padStart(2, "0")}`,
          i % 3 ? `https://t.gov/a${i % 4}.pdf` : null,
          i % 2 ? `https://t.gov/m${i % 5}.pdf` : null,
          i % 4 ? "https://youtu.be/v" : null,
          i % 5 ? "Town Board" : null,
        );
    }
    sqlite.exec(`INSERT INTO meeting_checks (sample, meeting_id, extraction_id, checked_url, verdict,
                                             checked_by, checked_at)
                   VALUES ('s', NULL, 1, 'https://t.gov', 'correct', 'a', '2026-12-01')`);
    const before = sqlite.prepare(`SELECT COUNT(*) n FROM page_meeting_extractions`).get();
    sqlite.exec(
      readText(new URL("../../../migrations/0022_meetings_keys.sql", import.meta.url), "utf8"),
    );
    expect(sqlite.prepare(`SELECT COUNT(*) n FROM page_meeting_extractions`).get()).toEqual(before);
    expect(sqlite.prepare(`SELECT COUNT(*) n FROM meeting_checks`).get()).toEqual({ n: 1 });
  });
});

describe("listPageExtractions", () => {
  it("lists a state's rows of each location's latest copy, in id order", async () => {
    const { migratedD1: m, seedGovernments: seed } = await import("./sqlite-d1.js");
    const { db, sqlite } = await m();
    seed(sqlite, [
      { id: "1", name: "A", state: "CO", status: "found" },
      { id: "2", name: "B", state: "IA", status: "found" },
    ]);
    sqlite.exec(`
      INSERT INTO website_candidates (id, government_id, url, source, found_at, verdict)
        VALUES (10, '1', 'https://a.gov/', 'manual', 'x', 'accepted'),
               (20, '2', 'https://b.gov/', 'manual', 'x', 'accepted');
      INSERT INTO essential_locations (id, government_id, website_candidate_id, category, url,
                                       host_kind, method, verdict, found_at)
        VALUES (101, '1', 10, 'meetings', 'https://a.gov/m', 'own_site', 'manual', 'confirmed', 'x'),
               (201, '2', 20, 'meetings', 'https://b.gov/m', 'own_site', 'manual', 'confirmed', 'x');
      UPDATE government_websites SET candidate_id = CAST(government_id AS INTEGER) * 10;
      INSERT INTO source_snapshots (id, source, source_url, r2_key, sha256, bytes, fetched_at)
        VALUES (7, 'e', 'x', 'k7', 's', 1, 'x'), (8, 'e', 'x', 'k8', 's', 1, 'x');
      INSERT INTO page_meeting_extractions (id, government_id, essential_location_id, page_url,
          snapshot_id, extractor_version, meeting_date, date_source, created_at)
        VALUES (1, '1', 101, 'https://a.gov/m', 7, '${PAGE_EXTRACTOR_VERSION}', '2026-11-01', 'link_text', 'x'),
               (2, '1', 101, 'https://a.gov/m', 8, '${PAGE_EXTRACTOR_VERSION}', '2026-11-01', 'link_text', 'x'),
               (3, '1', 101, 'https://a.gov/m', 8, '${PAGE_EXTRACTOR_VERSION}', '2026-11-02', 'link_text', 'x'),
               (4, '2', 201, 'https://b.gov/m', 7, '${PAGE_EXTRACTOR_VERSION}', '2026-11-02', 'link_text', 'x');`);
    expect((await listPageExtractions(db, { state: "CO" })).map((r) => r.id)).toEqual([2, 3]);
    expect((await listPageExtractions(db, { state: "CO", afterId: 2 })).map((r) => r.id)).toEqual([
      3,
    ]);
    expect(await listPageExtractions(db, { state: "CO", version: "page-v1" })).toEqual([]);
  });

  it("lists no rows of a location found on a website the government no longer has", async () => {
    // page-v17 check: the Village of Wilmington IL's rows came from the City of Wilmington's
    // site; once an audit withdrew that website (or another candidate became the website), the
    // rows are withheld, as the extractor itself would no longer read the page.
    const { migratedD1: m, seedGovernments: seed } = await import("./sqlite-d1.js");
    const { db, sqlite } = await m();
    seed(sqlite, [
      { id: "1", name: "A", state: "IL", status: "found" },
      { id: "2", name: "B", state: "IL", status: "found" },
      { id: "3", name: "C", state: "IL", status: "found" },
    ]);
    sqlite.exec(`
      INSERT INTO website_candidates (id, government_id, url, source, found_at, verdict)
        VALUES (10, '1', 'https://a.gov/', 'manual', 'x', 'accepted'),
               (20, '2', 'https://city.gov/', 'manual', 'x', 'rejected'),
               (30, '3', 'https://old.gov/', 'manual', 'x', 'accepted'),
               (31, '3', 'https://new.gov/', 'manual', 'x', 'accepted');
      UPDATE government_websites SET website_url = 'https://a.gov/', candidate_id = 10
        WHERE government_id = '1';
      UPDATE government_websites SET website_url = NULL, candidate_id = NULL, status = 'unresolved'
        WHERE government_id = '2';
      UPDATE government_websites SET website_url = 'https://new.gov/', candidate_id = 31
        WHERE government_id = '3';
      INSERT INTO essential_locations (id, government_id, website_candidate_id, category, url,
                                       host_kind, method, verdict, found_at)
        VALUES (101, '1', 10, 'meetings', 'https://a.gov/m', 'own_site', 'manual', 'confirmed', 'x'),
               (201, '2', 20, 'meetings', 'https://city.gov/m', 'own_site', 'manual', 'confirmed', 'x'),
               (301, '3', 30, 'meetings', 'https://old.gov/m', 'own_site', 'manual', 'confirmed', 'x');
      INSERT INTO source_snapshots (id, source, source_url, r2_key, sha256, bytes, fetched_at)
        VALUES (7, 'e', 'x', 'k7', 's', 1, 'x');
      INSERT INTO page_meeting_extractions (id, government_id, essential_location_id, page_url,
          snapshot_id, extractor_version, meeting_date, date_source, created_at)
        VALUES (1, '1', 101, 'https://a.gov/m', 7, '${PAGE_EXTRACTOR_VERSION}', '2026-11-01', 'link_text', 'x'),
               (2, '2', 201, 'https://city.gov/m', 7, '${PAGE_EXTRACTOR_VERSION}', '2026-11-01', 'link_text', 'x'),
               (3, '3', 301, 'https://old.gov/m', 7, '${PAGE_EXTRACTOR_VERSION}', '2026-11-01', 'link_text', 'x');`);
    expect((await listPageExtractions(db, { state: "IL" })).map((r) => r.id)).toEqual([1]);
    const all = await listPageExtractionsByGovernment(db, { gov: "", id: 0 }, 10);
    expect(all).toMatchObject({ items: [{ id: 1 }], more: false });
  });

  it("by government: the same rows, whole governments a page, and none twice", async () => {
    const { db, sqlite } = await migratedD1();
    // Text order is 1, 10, 2, 3. Government 2 has more rows than a page.
    const rows = { "1": 1, "10": 2, "2": 7, "3": 2 };
    seedGovernments(
      sqlite,
      Object.keys(rows).map((id) => ({ id, name: `G${id}`, state: "CO", status: "found" })),
    );
    sqlite.exec(`INSERT INTO source_snapshots (id, source, source_url, r2_key, sha256, bytes, fetched_at)
      VALUES (7, 'e', 'x', 'k7', 's', 1, 'x'), (8, 'e', 'x', 'k8', 's', 1, 'x')`);
    let n = 0;
    // Row by row across governments, so ids and governments are not in the same order.
    for (let k = 0; k < 7; k++)
      for (const [g, count] of Object.entries(rows)) {
        if (k === 0)
          sqlite.exec(`
            INSERT INTO website_candidates (id, government_id, url, source, found_at, verdict)
              VALUES (${g}, '${g}', 'https://g${g}.gov/', 'manual', 'x', 'accepted');
            UPDATE government_websites SET candidate_id = ${g} WHERE government_id = '${g}';
            INSERT INTO essential_locations (id, government_id, website_candidate_id, category, url,
                                             host_kind, method, verdict, found_at)
              VALUES (${g}, '${g}', ${g}, 'meetings', 'x', 'own_site', 'manual', 'confirmed', 'x')`);
        if (k < count)
          for (const snapshot of [7, 8]) // the older copy's rows stay out
            sqlite.exec(`INSERT INTO page_meeting_extractions (id, government_id,
                essential_location_id, page_url, snapshot_id, extractor_version, meeting_date,
                date_source, created_at)
              VALUES (${++n}, '${g}', ${g}, 'x', ${snapshot}, '${PAGE_EXTRACTOR_VERSION}',
                      '2026-11-0${7 - k}', 'link_text', 'x')`);
      }
    const pages: string[][] = [];
    const ids: number[] = [];
    let after = { gov: "", id: 0 };
    for (let more = true; more; ) {
      const page = await listPageExtractionsByGovernment(db, after, 4);
      pages.push(page.items.map((r) => r.government_id));
      ids.push(...page.items.map((r) => r.id));
      const last = page.items.at(-1);
      if (last) after = { gov: last.government_id, id: last.id };
      more = page.more;
    }
    expect(pages).toEqual([
      ["1", "10", "10"],
      ["2", "2", "2", "2"],
      ["2", "2", "2"],
      ["3", "3"],
    ]);
    const byState = (await listPageExtractions(db, { state: "CO" })).map((r) => r.id);
    expect([...ids].sort((a, b) => a - b)).toEqual(byState);
  });
});

describe("page-v10: card layouts with the link before its heading (tasks/odw-meetings-selfhosted-v10)", () => {
  // Lewis County, NY (YOOtheme cards): an icon link, then the card's title link to the same page,
  // then the meeting date below it. page-v9 dated each icon link from the card above
  // ("September 2024 Board Meeting" read as October 1, 2024).
  it("Lewis County: each card's date is the one under its own title", () => {
    const r = extract(
      page("lewis-county-ny-cards.html"),
      "https://lewiscountyny.gov/departments/board-of-legislators/bol-agendas-and-minutes/",
    );
    const byUrl: Record<string, string> = {};
    for (const m of r.meetings) {
      byUrl[(m.minutesUrl ?? "").replace(/^.*agenda_and_minutes\//, "")] = m.meetingDate;
    }
    expect(byUrl).toEqual({
      "november-2024-2nd-board-meeting/": "2024-11-26",
      "november-2024-board-meeting/": "2024-11-05",
      "october-2024-board-meeting/": "2024-10-01",
      "september-2024-board-meeting/": "2024-09-03",
      "august-2024-board-meeting/": "2024-08-06",
    });
    expect(r.meetings.every((m) => m.dateSource === "heading")).toBe(true);
    expect(r.ambiguous).toBe(0);
  });

  const card = (title: string, meta: string, href = "/docs/board-minutes.pdf") =>
    `<div class="card"><a href="${href}" aria-label="Download Minutes"><span class="icon"></span></a>` +
    `<h3><a href="${href}">${title}</a></h3><div class="meta">${meta}</div></div>`;

  it("a date under the title that contradicts the month the title names gives no row", () => {
    const r = extract(card("September 2024 Board Meeting Minutes", "October 1, 2024"));
    expect(r.meetings).toEqual([]);
  });

  it("review: a card whose date sits above its title does not take the next card's date", () => {
    const r = extract(
      ["October 1, 2024", "November 5, 2024", "December 3, 2024"]
        .map(
          (d, i) =>
            `<div class="item"><div class="date">${d}</div><h3><a href="/d/100${i}.pdf">Board Minutes</a></h3></div>`,
        )
        .join(""),
    );
    expect(r.meetings).toEqual([]);
  });

  it("review 2: flat cards with the date above the title, same month, stay undated", () => {
    const r = extract(
      `<div class=date>September 3, 2024</div><h3><a href="/a1.pdf">September 2024 Agenda</a></h3>` +
        `<div class=date>September 17, 2024</div><h3><a href="/a2.pdf">September 2024 Agenda</a></h3>`,
    );
    expect(r.meetings).toEqual([]);
  });

  it("review 2: a same-month date under a title with no icon card, or in a sentence, is not read", () => {
    for (const under of [
      `<p>Public comments due by September 5, 2024.</p>`,
      `<div class="meta">September 6, 2024</div>`,
    ]) {
      const r = extract(
        `<h3><a href="/a1.pdf">September 2024 Board Meeting Agenda</a></h3>${under}`,
      );
      expect(r.meetings, under).toEqual([]);
    }
    // With the icon card, a sentence under the title is still no date line.
    const r = extract(
      card("September 2024 Board Meeting Minutes", "Public comments due by September 5, 2024."),
    );
    expect(r.meetings).toEqual([]);
  });

  it("review 2: an icon whose following link names no kind is read as before", () => {
    const r = extract(
      `<table><tr><td>September 3, 2024</td><td><a href="/DocumentCenter/View/1234" aria-label="Agenda"><i class="fa-file"></i></a> <a href="/DocumentCenter/View/1234">Regular Board Meeting</a></td></tr></table>`,
    );
    expect(r.meetings.map((m) => [m.meetingDate, m.agendaUrl])).toEqual([
      ["2024-09-03", "https://example.gov/DocumentCenter/View/1234"],
    ]);
  });

  it("review: a bare post date under a title that names no month is no meeting date", () => {
    const r = extract(
      `<h3 class="elementor-post__title"><a href="https://example.gov/agenda-regular-board-meeting/">Agenda - Regular Board Meeting</a></h3>` +
        `<div class="elementor-post__meta-data"><span class="elementor-post-date">June 13, 2025</span></div>`,
    );
    expect(r.meetings).toEqual([]);
  });

  it("review: an icon link whose label names a date is kept; an anchor between links is passed over", () => {
    const r = extract(
      `<div><a href="/files/12345.pdf" aria-label="June 4, 2025 Agenda"><img src="pdf.png"></a> <a href="/files/12345.pdf">Download</a></div>`,
    );
    expect(r.meetings.map((m) => [m.meetingDate, m.agendaUrl])).toEqual([
      ["2025-06-04", "https://example.gov/files/12345.pdf"],
    ]);
    const lewis = page("lewis-county-ny-cards.html").replace(
      /(<a href="https:\/\/lewiscountyny\.gov\/agenda_and_minutes\/september-2024-board-meeting\/" aria-label="Download Minutes">\s*<span[^>]*><\/span>\s*<\/a>)/,
      `$1<a name="sep"></a>`,
    );
    const sep = extract(lewis, "https://lewiscountyny.gov/x/").meetings.find((m) =>
      m.minutesUrl?.includes("september-2024"),
    );
    expect(sep?.meetingDate).toBe("2024-09-03");
  });

  it("a posting date under the title dates no meeting", () => {
    const r = extract(card("Board Meeting Minutes", "Posted on June 13, 2025"));
    expect(r.meetings).toEqual([]);
  });

  it("the next heading's date is not read as the title's", () => {
    const r = extract(
      `<h3><a href="/docs/minutes.pdf">Board Meeting Minutes</a></h3>` +
        `<h3>June 4, 2025</h3><a href="/docs/agenda.pdf">Agenda</a>`,
    );
    expect(
      r.meetings.map((m) => [m.meetingDate, m.agendaUrl !== null, m.minutesUrl !== null]),
    ).toEqual([["2025-06-04", true, false]]);
  });

  it("an icon link followed by a different link is read as before", () => {
    const r = extract(
      `<table><tr><td>June 4, 2025</td><td><a href="/docs/agenda-2025.pdf"><img src="/pdf.png"></a></td>` +
        `<td><a href="/docs/minutes-2025.pdf">Minutes</a></td></tr></table>`,
    );
    expect(r.meetings).toHaveLength(1);
    expect(r.meetings[0]).toMatchObject({
      meetingDate: "2025-06-04",
      agendaUrl: "https://example.gov/docs/agenda-2025.pdf",
      minutesUrl: "https://example.gov/docs/minutes-2025.pdf",
    });
  });

  it("a heading link with its own date keeps it; the line under it is not read", () => {
    const r = extract(card("Board Meeting Minutes November 5, 2024", "November 6, 2024"));
    expect(r.meetings.map((m) => [m.meetingDate, m.dateSource])).toEqual([
      ["2024-11-05", "link_text"],
    ]);
  });
});

describe("page-v11: mixed headings and bare links (tasks/odw-meetings-selfhosted-v11)", () => {
  // Eaton, IN (wpDataTables): every link reads "PDF" and the page heading is "Memorandum’s,
  // Agenda’s and Video". page-v10 typed all 293 links agenda from that heading; most are the
  // council's minutes ("memorandums"). Only a file name that says agenda may type a row now.
  it("Eaton: a heading naming several document types types no link", () => {
    const r = extract(
      page("eaton-in-memorandums.html"),
      "https://eatonindiana.org/memorandums-agendas-and-video-link/",
    );
    expect(r.meetings).toEqual([
      expect.objectContaining({
        meetingDate: "2026-10-13",
        agendaUrl:
          "https://eatonindiana.org/wp-content/uploads/2026/10/2026-10-13-Town-Council-Regular-Meeting-Agenda.pdf",
        minutesUrl: null,
      }),
    ]);
  });

  // Lakesite, TN (Revize document center): date-only links under "COMMISSION MEETING AGENDAS",
  // files in an "Agendas and Minutes" folder. The 2021 files are minutes; page-v10 typed them
  // agenda from the heading.
  it("Lakesite: a date-only link in a folder naming both agendas and minutes gets no kind", () => {
    const r = extract(
      page("lakesite-tn-doc-center.html"),
      "https://www.lakesitetn.gov/government/agendas_minutes.php",
    );
    expect(r.meetings.map((m) => [m.meetingDate, m.agendaUrl !== null, m.minutesUrl])).toEqual([
      ["2026-09-15", true, null],
      ["2026-08-18", true, null],
    ]);
  });

  const under = (heading: string, text: string, href: string) =>
    `<h3>${heading}</h3><ul><li><a href="${href}">${text}</a></li></ul>`;

  it("a single-type heading still types a bare link", () => {
    const pdf = extract(under("Minutes", "PDF", "/docs/reg-011226.pdf"));
    expect(pdf.meetings[0]).toMatchObject({
      meetingDate: "2026-01-12",
      minutesUrl: expect.any(String) as string,
    });
    const r = extract(under("Minutes", "1/12/26", "/docs/reg-011226.pdf"));
    expect(r.meetings).toEqual([
      expect.objectContaining({
        meetingDate: "2026-01-12",
        minutesUrl: "https://example.gov/docs/reg-011226.pdf",
      }),
    ]);
    const d = extract(under("Agendas", "Download PDF", "/docs/reg-011226.pdf"));
    expect(d.meetings[0]).toMatchObject({
      meetingDate: "2026-01-12",
      agendaUrl: expect.any(String) as string,
    });
  });

  it("an agenda-packet heading is one type", () => {
    const r = extract(under("Agenda Packets", "1/12/26", "/docs/reg.pdf"));
    expect(r.meetings[0]).toMatchObject({ agendaUrl: "https://example.gov/docs/reg.pdf" });
  });

  it("mixed headings: agendas and minutes, memorandums, notices", () => {
    for (const h of [
      "Agendas & Minutes",
      "Memorandum’s, Agenda’s and Video",
      "Notices and Agendas",
    ])
      expect(extract(under(h, "1/12/26", "/docs/reg.pdf")).meetings).toEqual([]);
  });

  it("a heading or label naming only a non-meeting type is passed over (review)", () => {
    const link = "<ul><li><a href='/docs/reg.pdf'>1/12/26</a></li></ul>";
    for (const html of [
      `<h2>Agendas</h2><h3>Ordinances</h3>${link}`,
      `<h2>Agendas</h2><p><strong>Notice:</strong> meetings at 7pm</p>${link}`,
      `<h2>Agendas</h2><h4>Treasurer's Report</h4><p>x</p>${link}`,
    ])
      expect(extract(html).meetings[0]).toMatchObject({
        agendaUrl: "https://example.gov/docs/reg.pdf",
      });
  });

  it("a Videos heading or Recordings folder types no PDF as video (review)", () => {
    const html =
      "<h3>Agendas</h3><h4>Meeting Videos</h4><ul><li><a href='/docs/reg.pdf'>1/12/26</a></li></ul>";
    expect(extract(html).meetings).toEqual([]);
    const audio = extract(under("Minutes", "1/12/26", "/Audio%20Recordings/2026/reg.pdf"));
    expect(audio.meetings).toEqual([]);
    const mp4 = extract(under("Meeting Videos", "1/12/26", "/media/reg.mp4"));
    expect(mp4.meetings[0]).toMatchObject({ videoUrl: "https://example.gov/media/reg.mp4" });
  });

  it("a malformed escape still reads a mixed folder as mixed (review)", () => {
    for (const href of [
      "/docs/Agendas%20and%20Minutes%2/2021/x.pdf",
      "/docs/Minutes%20and%20Agendas%E0/2021/x.pdf",
    ])
      expect(extract(under("Agendas", "1/12/26", href)).meetings).toEqual([]);
  });

  it("the URL's folders type a bare link when they name one kind, over any heading", () => {
    const min = extract(under("Agendas", "1/12/26", "/docs/Minutes/2026/reg.pdf"));
    expect(min.meetings[0]).toMatchObject({
      agendaUrl: null,
      minutesUrl: expect.any(String) as string,
    });
    const mixed = extract(under("Agendas & Minutes", "PDF 1/12/26", "/files/Agendas/reg.pdf"));
    expect(mixed.meetings[0]).toMatchObject({
      agendaUrl: expect.any(String) as string,
      minutesUrl: null,
    });
    // The deepest folder naming a type decides (Jamesburg's ".../Agendas & Minutes/Land Use Board
    // Meeting Minutes/June 13.pdf"); a mixed one gives no kind (Lakesite).
    const deep = "/dc/Agendas%20&%20Minutes/Land%20Use%20Board%20Meeting%20Minutes/2019/reg.pdf";
    expect(extract(under("Agendas", "6/13/19", deep)).meetings[0]).toMatchObject({
      agendaUrl: null,
      minutesUrl: expect.any(String) as string,
    });
    const both = "/documents/Agendas%20and%20Minutes/2021/November%2016,%202021.pdf";
    expect(extract(under("Agendas", "November 16, 2021", both)).meetings).toEqual([]);
    // A folder naming no meeting kind ("Public Notices", "Reports") is passed over: a parent
    // folder, else the heading, decides.
    const notices = extract(under("Agendas", "1/12/26", "/Public%20Notices/2026/x.pdf"));
    expect(notices.meetings[0]).toMatchObject({ agendaUrl: expect.any(String) as string });
    const reports = extract(under("Agendas", "1/12/26", "/files/Minutes/Reports/reg.pdf"));
    expect(reports.meetings[0]).toMatchObject({ minutesUrl: expect.any(String) as string });
  });

  it("a file name or link text that names the kind still wins over a mixed heading", () => {
    const r = extract(under("Agendas & Minutes", "1/12/26", "/docs/Minutes-011226.pdf"));
    expect(r.meetings[0]).toMatchObject({ minutesUrl: expect.any(String) as string });
    const t = extract(under("Agendas & Minutes", "January 12, 2026 Agenda", "/docs/x.pdf"));
    expect(t.meetings[0]).toMatchObject({ agendaUrl: expect.any(String) as string });
  });
});

describe("page-v12: cancellations, row bodies, MTG-MIN files (tasks/odw-meetings-v12-cancellations)", () => {
  // Star Valley, AZ (Divi cards: an icon link, then the card's <h4> title link). The icon of a
  // "Notice of Cancellation 08/18/26" card took the kind of the card before it ("Council Agenda
  // 11/03/26"), so a cancellation notice filled the 8/18 agenda slot (hand check, page-v11).
  it("Star Valley: a cancellation notice fills no agenda slot", () => {
    const r = extract(
      page("star-valley-az-cards.html"),
      "https://starvalleyaz.com/agenda-and-minutes/",
    );
    expect(r.meetings.map((m) => m.meetingDate)).toEqual([
      "2026-11-03",
      "2026-09-15",
      "2026-09-01",
      "2026-08-04",
    ]);
    expect(r.meetings.every((m) => !/cancel/i.test(m.agendaUrl ?? ""))).toBe(true);
  });

  // Bogue, NC: the site labels its Planning Board cancellation notices "AGENDA".
  it("Bogue: a file named as a cancellation gives no row whatever its link says", () => {
    const r = extract(
      page("bogue-nc-cancellations.html"),
      "https://www.bogue-nc.org/meetings-agendas/",
    );
    expect(r.meetings.map((m) => m.meetingDate)).toEqual([
      "2026-11-05",
      "2026-08-06",
      "2026-05-07",
      "2026-03-05",
      // page-v14: no "2025-05-07" row. The May 7, 2026 row's packet is named 050725-...: its
      // row's date contradicts the file's, so the misdated packet fills no slot.
    ]);
  });

  // Spring City, TN: one table under "Board of Commissioners Agendas Minutes" holds every board's
  // documents, each row naming its own ("Audrey Pack Memorial Library", "SC Tourism and Events",
  // "SC Beer Board Meeting"). Rows naming another board get no body, not the heading's; rows
  // saying the meeting was cancelled give no row.
  it("Spring City: a row naming another board does not take the heading's body", () => {
    const r = extract(
      page("spring-city-tn-table.html"),
      "https://www.townofspringcitytn.com/agendas_minutes_boc.html",
    );
    const byFile: Record<string, string | null> = {};
    for (const m of r.meetings) byFile[/boc_(\d+)_/.exec(m.agendaUrl ?? "")?.[1] ?? ""] = m.body;
    expect(byFile).toEqual({
      "244": "Board of Commissioners", // Spring City Board of Commissioners Workshop
      "170": "Board of Commissioners", // SC Board of Commissioners Workshop
      "38": "Board of Commissioners", // two 11/07/2024 Board of Commissioners rows
      "229": null, // Audrey Pack Memorial Library Board of Trustees Special Call Meeting
      "171": null, // SC Beer Board Meeting
      "169": null, // SC Tourism and Events
      "58": null, // Audrey Pack Memorial Library
      "43": null, // SC Tourism and Events
      "46": null, // Audrey Pack Memorial Library
    });
    // "- Cancelled", "(cancelled due to sickness)", "- CANCELLED DUE TO LACK OF QUORUM": no row.
    expect(r.meetings.filter((m) => /boc_(?:63|75|39)_/.test(m.agendaUrl ?? ""))).toEqual([]);
    // The two 11/07/2024 rows are still two meetings.
    expect(r.meetings.filter((m) => m.meetingDate === "2024-11-07")).toHaveLength(2);
  });

  // Swayzee, IN (in.gov): date-only links to "2026-MARCH-MTG-MIN.pdf", "2025_february_mtg_min".
  it("Swayzee: MTG-MIN files are minutes", () => {
    const r = extract(
      page("swayzee-in-mtg-min.html"),
      "https://www.in.gov/towns/swayzee/government/town-council/agendas-and-minutes",
    );
    const minutes = r.meetings.map((m) => m.minutesUrl ?? "");
    for (const f of [
      "2026-MARCH-MTG-MIN.pdf",
      "2026-FEBRUARY-MTG-MIN.pdf",
      "2025-DECEMBER-MTG-MIN.pdf",
      "2025-DECEMBER-EXEC-MTG-MIN.pdf",
      "2025_february_mtg_min.pdf",
      "2025_may_exec_mtg_min.pdf",
    ])
      expect(minutes.some((u) => u.includes(f))).toBe(true);
    expect(r.meetings.find((m) => m.minutesUrl?.includes("2026-MARCH-MTG-MIN"))).toMatchObject({
      meetingDate: "2026-03-16",
      agendaUrl: null,
    });
    // "2025-SEPTEMBER-SPECIAL-MTG.pdf" names no document type: still no row.
    expect(minutes.some((u) => u.includes("SPECIAL-MTG"))).toBe(false);
    expect(r.meetings.every((m) => m.agendaUrl === null)).toBe(true);
  });

  it("cancellation words in link text, file name or the link's own line", () => {
    for (const html of [
      "<ul><li><a href='/docs/a.pdf'>Agenda 1/12/26 - CANCELLED</a></li></ul>",
      "<ul><li><a href='/docs/a.pdf'>Notice of Cancellation 1/12/26</a></li></ul>",
      "<ul><li><a href='/docs/Meeting-Canceled-011226.pdf'>Agenda 1/12/26</a></li></ul>",
      "<ul><li><a href='/docs/agenda_cancellation_notice_011226.pdf'>Agenda</a></li></ul>",
      "<table><tr><td>1/12/26 Regular Meeting (cancelled)</td><td><a href='/docs/a.pdf'>Agenda</a></td></tr></table>",
    ])
      expect(extract(html).meetings).toEqual([]);
  });

  it("a cancellation on another line or row leaves this one alone", () => {
    const lines = extract(
      "<p>Work Session - CANCELLED<br>Regular Meeting <a href='/docs/agenda-011226.pdf'>Agenda</a></p>",
    );
    expect(lines.meetings).toEqual([expect.objectContaining({ meetingDate: "2026-01-12" })]);
    const rows = extract(
      "<table><tr><td>1/5/26 CANCELLED</td><td>-</td></tr><tr><td>1/12/26</td><td><a href='/docs/a.pdf'>Agenda</a></td></tr></table>",
    );
    expect(rows.meetings).toEqual([expect.objectContaining({ meetingDate: "2026-01-12" })]);
    // Rescheduled or postponed is not cancelled.
    const moved = extract(
      "<ul><li><a href='/docs/a.pdf'>Agenda 1/12/26 (rescheduled from 1/5)</a></li></ul>",
    );
    expect(moved.meetings).toHaveLength(1);
  });

  it("a row label naming the heading's body, or no body, keeps the heading's body", () => {
    const table = (label: string) =>
      `<h2>Town Council</h2><table><tr><td>1/12/26 ${label}</td><td><a href='/docs/a.pdf'>Agenda</a></td></tr></table>`;
    for (const label of [
      "Regular Meeting",
      "Town Council Work Session",
      "Special Called Meeting",
      "Public Hearing",
      "Budget Workshop",
      "Town Council - Voting Session",
      "Regular Full Town Council Meeting",
      "Town of Pine Mountain Council Meeting",
      "Working Council Meeting",
      "",
    ])
      expect(extract(table(label)).meetings[0]).toMatchObject({ body: "Town Council" });
    for (const label of [
      "Planning Commission",
      "Library Board",
      "Parks and Recreation",
      "Personnel Committee",
      "Beer Board Meeting",
      "Tax Increment Finance Authority (TIFA) Meeting",
      "Council of Governments",
    ])
      expect(extract(table(label)).meetings[0]).toMatchObject({ body: null });
  });

  it("MTG-MIN only after a meeting word: no minutes from 'admin' or a bare 'min'", () => {
    const one = (href: string) =>
      extract(`<ul><li><a href='${href}'>January 12, 2026</a></li></ul>`).meetings;
    expect(one("/docs/2026-JAN-MTG-MIN.pdf")[0]).toMatchObject({
      minutesUrl: expect.any(String) as string,
    });
    expect(one("/docs/2026_jan_meeting_min.pdf")[0]).toMatchObject({
      minutesUrl: expect.any(String) as string,
    });
    expect(one("/docs/2026-JAN-ADMIN.pdf")).toEqual([]);
    expect(one("/docs/2026-JAN-MIN-WAGE.pdf")).toEqual([]);
  });
});

describe("page-v12 review: row labels", () => {
  // Calumet WI / Oostburg WI (Weebly file blocks): a hidden "File Type: pdf" table row closes
  // before the "Download File" link. It is no label of the link's.
  it("a row closed before the link gives it no label", () => {
    const html =
      "<h2>Village Council</h2><div><table><tr><td><b>September 15, 2026 Council Agenda Packet</b></td></tr>" +
      "<tr style='display: none;'><td>File Type:</td><td>pdf</td></tr></table>" +
      "<a title='Download file' href='/uploads/council_agenda_packet_2026-09-15.pdf'>Download File</a></div>";
    expect(extract(html).meetings).toEqual([
      expect.objectContaining({ meetingDate: "2026-09-15", body: "Council" }), // its bold label, as in page-v11
    ]);
    const cancelled =
      "<table><tr><td>1/5/26 CANCELLED</td></tr></table><a href='/docs/agenda-011226.pdf'>Agenda</a>";
    expect(extract(cancelled).meetings).toHaveLength(1);
  });
});

describe("page-v12 review 2: a row's other entries, bodies by another name, merges", () => {
  it("a cancellation in another cell or inline entry of the row skips only that entry", () => {
    // Jackson Center OH: a grid of agenda cells, one of them "Canceled".
    const grid = extract(
      "<h2>Council Agendas</h2><table><tr><td><a href='/f/20250210_Agenda.pdf'>February 10, 2025</a></td>" +
        "<td>February 24, 2025 Canceled</td><td><a href='/f/20250220_Agenda.pdf'>February 20, 2025</a></td></tr></table>",
    );
    expect(grid.meetings.map((m) => m.meetingDate)).toEqual(["2025-02-20", "2025-02-10"]);
    // Oconto Falls WI: one paragraph per year, "February (no meeting-canceled)" between links.
    const inline = extract(
      "<h2>Council Minutes</h2><p><strong>2019: </strong><a href='/u/2019-council-minutes-1-08-19.pdf'>January 8</a> – " +
        "February (no meeting-canceled) – <a href='/u/2019-council-minutes-3-12-19.pdf'>March 12</a> – " +
        "<a href='/u/2019-council-minutes-4-09-19.pdf'>April 9</a></p>",
    );
    expect(inline.meetings).toHaveLength(3);
    const li = extract(
      "<h2>Town Council</h2><ul><li>January: <a href='/docs/a1.pdf'>Agenda 1/5/26 (Cancelled)</a> " +
        "<a href='/docs/a2.pdf'>Agenda 1/19/26</a></li></ul>",
    );
    expect(li.meetings.map((m) => m.meetingDate)).toEqual(["2026-01-19"]);
  });

  it("a <p> closed by a block element labels no link after it", () => {
    const r = extract(
      "<h2>Town Council</h2><p>Meetings cancelled for weather are posted here.<div>" +
        "<a href='/docs/agenda-01-12-26.pdf'>Agenda 1/12/26</a></div>",
    );
    expect(r.meetings).toHaveLength(1);
  });

  const under = (heading: string, label: string) =>
    extract(
      `<h2>${heading}</h2><table><tr><td>1/12/26 ${label}</td><td><a href='/docs/a.pdf'>Agenda</a></td></tr></table>`,
    ).meetings[0]?.body;

  it("a place name before the noun, or the governing board by another name, keeps the body", () => {
    expect(under("County Board", "Calhoun Board Meeting")).toBe("County Board");
    expect(
      under("Board of Commissioners", "Columbus County Commissioners Special Called Meeting"),
    ).toBe("Board of Commissioners");
    expect(under("Board of Commissioners", "County Commission Meeting")).toBe(
      "Board of Commissioners",
    );
    expect(under("Board of Trustees", "Village Board")).toBe("Board of Trustees");
    expect(under("Village Board", "Regular Board of Trustees")).toBe("Village Board");
    expect(under("Township Board", "Board of Supervisors Regular Meeting")).toBe("Township Board");
    expect(under("Town Council", "Smithville Council Meeting")).toBe("Town Council");
    // A board's subject that is a place or a topic: still the council's meeting.
    expect(under("Town Council", "Regular Meeting at the Library")).toBe("Town Council");
    expect(under("Town Council", "Public Hearing - Sewer Rates")).toBe("Town Council");
  });

  it("another board's name still gives no body", () => {
    for (const [h, l] of [
      ["Board of Commissioners", "SC Planning Commission"],
      ["Town Board", "Board of Zoning Appeals"],
      ["Board of Commissioners", "Audrey Pack Memorial Library"],
      ["Board of Commissioners", "SC Tourism and Events"],
      ["Village Board", "Revitalization Committee"],
      ["City Council", "Senior Center Board of Directors Special Meeting"],
    ])
      expect(under(h!, l!), l).toBeNull();
  });

  it("documents of two boards on one date stay two meetings", () => {
    const r = extract(
      "<h2>Board of Commissioners</h2><table><tr><td>1/12/26 Library Board</td><td><a href='/docs/lib.pdf'>Agenda</a></td></tr>" +
        "<tr><td>1/12/26 Beer Board</td><td><a href='/docs/beer.pdf'>Minutes</a></td></tr></table>",
    );
    expect(r.meetings).toHaveLength(2);
    expect(r.meetings.every((m) => m.body === null)).toBe(true);
    // Lexington TN: two lines of one cell, two boards' agendas.
    const cell = extract(
      "<h2>BOARD OF MAYOR AND ALDERMEN</h2><table><tr><td>Regular Utilities <a href='/u/u.pdf'>Utilities Agenda 9/14/2026</a>" +
        "<br>Regular Board <a href='/u/b.pdf'>Board Agenda 9/14/2026</a></td></tr></table>",
    );
    expect(cell.meetings.map((m) => m.agendaUrl).sort()).toEqual([
      "https://example.gov/u/b.pdf",
      "https://example.gov/u/u.pdf",
    ]);
  });
});

describe("page-v12 review 2: a cancellation that is another entry's", () => {
  it("a cancellation before a separator, or naming another date, is not the link's", () => {
    // Oconto Falls WI: "2017 : January (meeting cancelled) – February".
    const oconto = extract(
      "<h2>Council Minutes</h2><p>2017 : January (meeting cancelled) – " +
        "<a href='/u/2017_-_council_minutes_02-14-17.pdf'>February</a></p>",
    );
    expect(oconto.meetings.map((m) => m.meetingDate)).toEqual(["2017-02-14"]);
    // Jackson Center OH: "April 8, 2024 Cancelled" then the April 22 agenda in one cell.
    const jackson = extract(
      "<h2>Council Agendas</h2><table><tr><td>April 8, 2024 Cancelled " +
        "<a href='/f/20240422_Agenda.pdf'>April 22, 2024</a></td></tr></table>",
    );
    expect(jackson.meetings.map((m) => m.meetingDate)).toEqual(["2024-04-22"]);
    // Its own date, or none, with the cancellation last: cancelled.
    const own = extract(
      "<table><tr><td>4/22/24 Regular Meeting - CANCELLED DUE TO LACK OF QUORUM</td>" +
        "<td><a href='/f/x.pdf'>Agenda</a></td></tr></table>",
    );
    expect(own.meetings).toEqual([]);
  });
});

describe("page-v12 review 2: month grids", () => {
  // Walpack NJ: a table of months, "February-cancelled" in the first cell, "August" in the second.
  it("a grid cell's neighbour is no label of the link", () => {
    const r = extract(
      "<table><tr><td>February-<b>cancelled</b></td><td><a href='/2023/minutes%20August%2029%202023.pdf'>August</a></td></tr></table>",
    );
    expect(r.meetings.map((m) => m.meetingDate)).toEqual(["2023-08-29"]);
  });
});

describe("page-v12 review 3: title cells, entries with two links, reasons", () => {
  const t = (html: string) => extract(html).meetings;
  it("a cancellation or board name in a middle title cell is the row's", () => {
    expect(
      t(
        "<table><tr><td>Feb 18, 2026</td><td>Plan Commission Meeting - Cancelled</td><td><a href='/f/2026-02-18-pc-agenda.pdf'>Agenda</a></td></tr></table>",
      ),
    ).toEqual([]);
    expect(
      t(
        "<table><tr><th scope='row'>&nbsp;</th><td>January 16, 2024 - Cancelled</td><td><a href='/f/01162024.pdf'>Agenda</a></td></tr></table>",
      ),
    ).toEqual([]);
    expect(
      t(
        "<h2>Board of Commissioners</h2><table><tr><td>01/27/2026</td><td>SC Tourism and Events</td><td><a href='/f/a.pdf'>Agenda</a></td></tr></table>",
      )[0],
    ).toMatchObject({ body: null });
  });

  it("every link of one entry shares its label", () => {
    // Campton Hills IL.
    expect(
      t(
        "<p>04-24-2024 Finance Committee Meeting Cancelled <a href='/f/a.pdf'>Agenda</a> <a href='/f/m.pdf'>Minutes</a></p>",
      ),
    ).toEqual([]);
    const lib = t(
      "<h2>Board of Commissioners</h2><ul><li>1/12/26 Library Board <a href='/docs/lib-agenda.pdf'>Agenda</a> | <a href='/docs/lib-minutes.pdf'>Minutes</a></li></ul>",
    );
    expect(lib).toEqual([
      expect.objectContaining({
        body: null,
        agendaUrl: "https://example.gov/docs/lib-agenda.pdf",
        minutesUrl: "https://example.gov/docs/lib-minutes.pdf",
      }),
    ]);
  });

  it("one board's agenda and minutes cells stay one meeting", () => {
    const r = t(
      "<h2>Board of Commissioners</h2><table><tr><td>1/12/26 Library Board</td><td>Agenda: <a href='/docs/lib-agenda.pdf'>PDF</a></td><td>Minutes: <a href='/docs/lib-minutes.pdf'>PDF</a></td></tr></table>",
    );
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({
      body: null,
      minutesUrl: "https://example.gov/docs/lib-minutes.pdf",
    });
  });

  it("a reason or nothing after the cancellation still cancels", () => {
    for (const html of [
      "<table><tr><td>1/12/26 Regular Meeting - CANCELLED - lack of quorum</td><td><a href='/docs/a.pdf'>Agenda</a></td></tr></table>",
      "<ul><li>Jan 14, 2026 – Regular Meeting (CANCELED) – <a href='/docs/a.pdf'>Agenda</a></li></ul>",
      "<table><tr><td>01-12-2026 | Canceled |</td><td><a href='/docs/a.pdf'>Agenda</a></td></tr></table>",
    ])
      expect(t(html), html).toEqual([]);
    expect(
      t("<ul><li><a href='/f/04-24-24-Notice-of-Meeting-Cancelation.pdf'>Agenda</a></li></ul>"),
    ).toEqual([]);
  });

  it("another board named around the heading's body is that board", () => {
    const under = (h: string, l: string) =>
      t(
        `<h2>${h}</h2><table><tr><td>1/12/26 ${l}</td><td><a href='/docs/a.pdf'>Agenda</a></td></tr></table>`,
      )[0]?.body;
    expect(under("Board of Trustees", "Library Board of Trustees Meeting")).toBeNull();
    expect(under("Board of Commissioners", "Fire District Board of Commissioners")).toBeNull();
    expect(under("Board", "Beer Board Meeting")).toBeNull();
    expect(under("Council", "Youth Council Meeting")).toBeNull();
    expect(under("Board of Trustees", "Village Board of Trustees Meeting")).toBe(
      "Board of Trustees",
    );
  });

  it("a label-cancelled link counts in no counter, as other cancellations", () => {
    const r = extract(
      "<table><tr><td>1/12/26 Regular Meeting - CANCELLED</td><td><a href='/docs/a.pdf'>Agenda</a></td></tr></table>",
    );
    expect(r).toMatchObject({ documentLinks: 0, ambiguous: 0, undated: 0, meetings: [] });
  });
});

describe("page-v13: documents the site files under another meeting (tasks/odw-meetings-v12-mislabel-filter)", () => {
  const t = (html: string) => extract(html).meetings;
  const files = (r: { meetings: { agendaUrl: string | null; minutesUrl: string | null }[] }) =>
    r.meetings.flatMap((m) =>
      [m.agendaUrl, m.minutesUrl]
        .filter((u): u is string => u !== null)
        .map((u) => u.split("/").pop()),
    );

  // Rockdale, IL (HeyGov table): the April 18, 2023 row's Minutes column links
  // "8-meeting-agenda-04182023.pdf", the meeting's agenda (hand check, page-v12).
  it("Rockdale: a file named as the other kind fills neither slot", () => {
    const r = extract(
      page("rockdale-il-minutes-column.html"),
      "https://rockdaleillinois.org/agendas-minutes",
    );
    expect(
      r.meetings.map((m) => [m.meetingDate, m.agendaUrl?.split("/").pop() ?? null, m.minutesUrl]),
    ).toEqual([
      ["2023-05-02", "9-meeting-agenda-05022023.pdf", null],
      ["2023-04-05", "7-meeting-agenda-04052023.pdf", null],
    ]);
  });

  // Huntington, PA: under "2023 Agendas", "March 25, 2023" links the April 13, 2024 auditors'
  // agenda ("Auditor-s-April13-Final-Meeting-Agenda-2024.pdf", also listed under 2024).
  it("Huntington: link text whose file names another month gives no row", () => {
    const r = extract(
      page("huntington-pa-year-tabs.html"),
      "https://huntingtontwp.net/for-residents/meetings-agendas/",
    );
    expect(r.meetings.map((m) => m.meetingDate)).toEqual([
      "2025-03-31",
      "2024-04-13",
      "2024-01-03",
    ]);
  });

  // Riverdale, IL (TablePress): the July 12, 2022 "COMMITTEE OF WHOLE MEETING" row's Minutes
  // column links "SPECIAL-MEETING-MINUTES-7-12-22.pdf", the special board meeting's minutes.
  it("Riverdale: a file naming another meeting type than its row leaves the row", () => {
    const r = extract(
      page("riverdale-il-cow-special.html"),
      "https://villageofriverdale.net/government/minutes-and-agendas/",
    );
    const cow = r.meetings.find((m) => /COW-AGENDA-7-12-22/.test(m.agendaUrl ?? ""));
    expect(cow).toMatchObject({ meetingDate: "2022-07-12", minutesUrl: null });
    expect(files(r)).not.toContain("SPECIAL-MEETING-MINUTES-7-12-22.pdf");
    // The special meetings' own rows keep their documents.
    expect(files(r)).toEqual(
      expect.arrayContaining([
        "SPECIAL-MEETING-AGENDA-7-12-22.docx.pdf",
        "SPECIAL-MEETING-AGENDA-6-29-22-2.docx",
        "SPECIAL-MEETING-MINUTES-6-29-22.pdf",
      ]),
    );
  });

  it("kind: a combined, two-kind or kind-less file name keeps its slot", () => {
    const row = (href: string, text: string) =>
      t(`<table><tr><td>1/12/26</td><td><a href='/docs/${href}'>${text}</a></td></tr></table>`);
    expect(row("agenda-and-minutes-1-12-26.pdf", "Agenda")).toHaveLength(1);
    expect(row("Agenda-Minutes-1-12-26.pdf", "Minutes")).toHaveLength(1);
    expect(row("regular-meeting-1-12-26.pdf", "Minutes")).toHaveLength(1);
    expect(row("minutes-1-12-26.pdf", "Minutes")).toHaveLength(1);
    expect(row("agenda-packet-1-12-26.pdf", "Agenda")).toHaveLength(1);
    expect(row("packet-1-12-26.pdf", "Agenda")).toHaveLength(1);
    // The other kind, either way round.
    expect(row("minutes-1-12-26.pdf", "Agenda")).toEqual([]);
    expect(row("agenda-1-12-26.pdf", "Minutes")).toEqual([]);
    expect(row("council_packet_1_12_26.pdf", "Minutes")).toEqual([]);
  });

  it("kind: a contradicted link counts as ambiguous", () => {
    const r = extract(
      "<table><tr><td>1/12/26</td><td><a href='/docs/agenda-1-12-26.pdf'>Minutes</a></td></tr></table>",
    );
    expect(r).toMatchObject({ documentLinks: 1, ambiguous: 1, undated: 0, meetings: [] });
  });

  it("link-text dates: a file naming the link's month, the next year or no month keeps it", () => {
    const one = (href: string, text: string) =>
      t(`<ul><li><a href='/docs/${href}'>${text}</a></li></ul>`).map((m) => m.meetingDate);
    expect(one("Agenda-March-2023.pdf", "March 25, 2023 Agenda")).toEqual(["2023-03-25"]);
    expect(one("Budget-Hearing-Agenda-2024.pdf", "November 12, 2023 Agenda")).toEqual([
      "2023-11-12",
    ]);
    expect(one("Auditors-Agenda.pdf", "March 25, 2023 Agenda")).toEqual(["2023-03-25"]);
    // Another month, or years that are neither the link's nor the next.
    expect(one("Agenda-April-2023.pdf", "March 25, 2023 Agenda")).toEqual([]);
    expect(one("Agenda-2019.pdf", "March 25, 2023 Agenda")).toEqual([]);
  });

  // Each row holds a second document naming no type, as Riverdale's did.
  const kept = (label: string, href: string, text: string, date = "July 12th, 2022") => {
    const other =
      text === "Agenda"
        ? "<a href='/docs/minutes.pdf'>Minutes</a>"
        : "<a href='/docs/agenda.pdf'>Agenda</a>";
    const urls = t(
      `<table><tr><td>${date}</td><td>${label}</td><td><a href='/docs/${href}'>${text}</a></td><td>${other}</td></tr></table>`,
    ).flatMap((m) => [m.agendaUrl, m.minutesUrl]);
    return urls.includes(`https://example.gov/docs/${href}`);
  };

  it("meeting types: a file and its row label naming different meetings", () => {
    // Same type, or one side naming none: kept.
    expect(kept("Special Board Meeting", "SPECIAL-MEETING-MINUTES-7-12-22.pdf", "Minutes")).toBe(
      true,
    );
    expect(kept("Committee of the Whole", "COW-MINUTES-7-12-22.pdf", "Minutes")).toBe(true);
    expect(kept("Village Board Meeting", "SPECIAL-MEETING-MINUTES-7-12-22.pdf", "Minutes")).toBe(
      true,
    );
    expect(kept("Regular Meeting", "MINUTES-7-12-22.pdf", "Minutes")).toBe(true);
    expect(
      kept("Regular Meeting & Work Session", "work-session-minutes-7-12-22.pdf", "Minutes"),
    ).toBe(true);
    // A "Special Events Committee" is no special meeting.
    expect(kept("Special Events Committee", "regular-meeting-minutes-7-12-22.pdf", "Minutes")).toBe(
      true,
    );
    // Different types beside a fitting document: the off-type one leaves the row.
    expect(kept("Regular Meeting", "SPECIAL-MEETING-MINUTES-7-12-22.pdf", "Minutes")).toBe(false);
    expect(kept("Work Session", "Regular-Council-Meeting-Agenda-7-12-22.pdf", "Agenda")).toBe(
      false,
    );
    expect(
      kept("COMMITTEE OF WHOLE MEETING", "SPECIAL-MEETING-MINUTES-7-12-22.pdf", "Minutes"),
    ).toBe(false);
  });

  it("meeting types: an off-type document alone in its row keeps its date and kind", () => {
    // Macon County TN: a "Regular Meeting" link to "COW Agenda 9-2-25.pdf".
    expect(
      t("<ul><li><a href='/docs/COW Agenda 9-2-25.pdf'>Regular Meeting 9/2/25</a></li></ul>").map(
        (m) => m.meetingDate,
      ),
    ).toEqual(["2025-09-02"]);
    const r = extract(
      "<table><tr><td>7/12/22</td><td>Regular Meeting</td><td><a href='/docs/SPECIAL-MEETING-MINUTES-7-12-22.pdf'>Minutes</a></td><td><a href='/docs/agenda.pdf'>Agenda</a></td></tr></table>",
    );
    expect(r).toMatchObject({ documentLinks: 2, ambiguous: 1 });
  });
});

describe("page-v13 corpus review: what is no contradiction", () => {
  const t = (html: string) => extract(html).meetings;
  const kept = (label: string, href: string, text: string, date: string) =>
    t(
      `<table><tr><td>${date}</td><td>${label}</td><td><a href='/docs/${href}'>${text}</a></td><td><a href='/docs/agenda.pdf'>Agenda</a></td></tr></table>`,
    )
      .flatMap((m) => [m.agendaUrl, m.minutesUrl])
      .includes(`https://example.gov/docs/${href}`);
  const one = (href: string, text: string) =>
    t(`<ul><li><a href='/docs/${href}'>${text}</a></li></ul>`).map((m) => m.meetingDate);

  it("a combined link or an 'Agenda Meeting' is no other kind", () => {
    // Lovington IL: "02/12/2024 Agenda & Minutes" -> 02122024-agenda-mtg.pdf.
    expect(one("03112024-agenda-mtg.pdf", "03/11/2024 Agenda &amp; Minutes")).toEqual([
      "2024-03-11",
    ]);
    // An NJ-style "Agenda Meeting" (a work session) has minutes.
    expect(one("12-03-24-Agenda-Meeting-Minutes.pdf", "12/03/24 Minutes")).toEqual(["2024-12-03"]);
    expect(one("2024-12-03 Agenda Meeting.pdf", "Minutes 12/03/2024")).toEqual(["2024-12-03"]);
  });

  it("day-month-year file names, law numbers and a misspelt month are no other month", () => {
    expect(one("12aug26.pdf", "August 12, 2026 Minutes")).toEqual(["2026-08-12"]);
    expect(one("03sept26.pdf", "September 3, 2026 Minutes")).toEqual(["2026-09-03"]);
    expect(
      one("Agenda for Public Hearing Local Law 2-2025.pdf", "September 9, 2025 Agenda"),
    ).toEqual(["2025-09-09"]);
    expect(one("Resolution 4-2025 Agenda.pdf", "September 9, 2025 Agenda")).toEqual(["2025-09-09"]);
    expect(
      one("Township-Board-Meeting-Minutes-September-8th-1900hrs.pdf", "September 8, 2026 Minutes"),
    ).toEqual(["2026-09-08"]);
    expect(
      one("Feburary-11-2025-Town-Council-Meeting-Agenda.pdf", "February 11, 2025 Agenda"),
    ).toEqual(["2025-02-11"]);
  });

  it("a special meeting may be a workshop, a closed session or an emergency", () => {
    const k = (label: string, href: string) => kept(label, href, "Minutes", "February 25, 2023");
    // Mikado MI: "February 25, 2023 Special-Meeting-Minutes" -> 2-25-2023-Budget-Workshop.pdf.
    expect(k("Special Meeting", "2-25-2023-Budget-Workshop.pdf")).toBe(true);
    expect(k("Special Meeting", "2-25-2023-Executive-Session-Minutes.pdf")).toBe(true);
    expect(k("Regular Meeting", "2-25-2023-Executive-Session-Minutes.pdf")).toBe(true);
    expect(k("Regular Meeting", "2-25-2023-Reorganization-Meeting-Minutes.pdf")).toBe(true);
    // Regular against special, work session or committee of the whole still contradicts.
    expect(k("Regular Meeting", "2-25-2023-Workshop-Minutes.pdf")).toBe(false);
    expect(k("Committee of the Whole", "2-25-2023-Regular-Meeting-Minutes.pdf")).toBe(false);
  });
});

describe("page-v13 hand check: compact runs that are no meeting date", () => {
  // Sopchoppy FL: "10/12/2026 - <a>agenda</a>" -> october122026agenda.pdf read as 12/20/26.
  it("digits glued after a month name are its day and year, not MMDDYY", () => {
    expect(datesIn("october122026agenda", true)).toEqual([]);
    const r = extract(
      "<ul><li>10/12/2026 - <a href='/uploads/october122026agenda.pdf'>agenda</a></li></ul>",
    );
    expect(r.meetings.map((m) => m.meetingDate)).toEqual(["2026-10-12"]);
  });

  // Pendergrass GA: "October_2021_Council Minutes" -> CCF11172021.pdf (a Canon scan of 11/17/2021).
  it("a CCF scanner stamp is no date", () => {
    expect(datesIn("CCF11172021", true)).toEqual([]);
    expect(datesIn("CCF_11172021_0001", true)).toEqual([]);
    expect(
      extract(
        "<ul><li><a href='/wp-content/uploads/2021/11/CCF11172021.pdf'>October_2021_Council Minutes</a></li></ul>",
      ).meetings,
    ).toEqual([]);
    // Other letters before a compact date keep it.
    expect(datesIn("minutes11172021", true)).toEqual(["2021-11-17"]);
  });
});

describe("page-v13 review: what the shared tweaks must not let through", () => {
  const t = (html: string) => extract(html).meetings;
  const heading = (date: string, href: string) =>
    t(`<table><tr><td>${date}</td><td><a href='/f/${href}'>Minutes</a></td></tr></table>`).length;

  it("heading dates: last month's minutes stay out when the day equals that month", () => {
    expect(heading("April 3, 2025", "Minutes-3-2025.pdf")).toBe(0);
    expect(heading("June 10, 2025", "Bedford-3-2025-Budget-Workshop.pdf")).toBe(0);
    expect(heading("May 5, 2025", "Agenda-Shores-3-2025.pdf")).toBe(0);
    expect(heading("March 3, 2025", "2023-HR-Manual.pdf")).toBe(0);
  });

  it("link-text dates: a leading item number is no year", () => {
    const one = (href: string, text: string) =>
      t(`<ul><li><a href='/files/${href}'>${text}</a></li></ul>`).map((m) => m.meetingDate);
    expect(one("17-agenda.pdf", "March 3, 2025 Agenda")).toEqual(["2025-03-03"]);
    expect(one("24-regular-meeting-minutes.pdf", "March 3, 2025 Minutes")).toEqual(["2025-03-03"]);
  });

  it("a month name before a full MMDDYYYY run keeps the date", () => {
    expect(datesIn("Minutes_Mar03112025", true)).toEqual(["2025-03-11"]);
    expect(datesIn("Agenda_Dec12152025", true)).toEqual(["2025-12-15"]);
  });

  it("a section title naming both kinds does not exempt the link", () => {
    expect(
      t(
        "<ul><li>3/3/25 <a href='/f/agenda-0303.pdf' title='Agendas and Minutes'>Minutes</a></li></ul>",
      ),
    ).toEqual([]);
  });
});

describe("page-v14: a file name against its row's own date (tasks/odw-meetings-selfhosted-next-states)", () => {
  // Bland County VA's agendas and minutes list (hand check 2026-12-05): the row says 04/29/2021,
  // the agenda's file name says 04-28-2021, and the agenda itself reads "Thursday, April 29, 2021".
  // Two dates, and only the document can tell which is right: the link fills no slot.
  const bland = (agendaFile: string, rowDate = "04/29/2021") =>
    `<ul><li><table class="agenda_list_table"><tr>` +
    `<td><a href="/agendas_and_minutes.php#outer-9sub-86" class="agenda-link">` +
    `<span class="agenda-date">${rowDate}</span> <span class="agenda-name">Budget public hearing Meeting</span></a></td>` +
    `<td class="agenda_doc"><A href="https://blandcountyva.gov/Documents/Government/Board of Supervisors/Agendas and Minutes/2021/Agendas/${agendaFile}?t=202601071308580" target="_blank">Agenda</A></td>` +
    `<td class="packet_doc"> </td>` +
    `<td class="minutes_doc"><A href="https://blandcountyva.gov/Documents/Government/Board of Supervisors/Agendas and Minutes/2021/Minutes/April 29, 2021 continued meeting.pdf?t=202601071308580" target="_blank">Minutes</A></td>` +
    `</tr></table></li></ul>`;
  const url = "https://blandcountyva.gov/government/board_of_supervisors/agendas_and_minutes.php";

  it("Bland County: a file date the row's date contradicts gives no row", () => {
    const r = extract(bland("BOS Agenda Budget Public Hearing 04-28-2021.pdf"), url);
    // The minutes file agrees with the row (April 29): it stays, alone.
    expect(r.meetings.map((m) => [m.meetingDate, !!m.agendaUrl, !!m.minutesUrl])).toEqual([
      ["2021-04-29", false, true],
    ]);
    expect(r.ambiguous).toBe(1);
  });

  it("a file date the row agrees with, or a row with no date, keeps the file's date", () => {
    const same = extract(bland("BOS Agenda Budget Public Hearing 04-29-2021.pdf"), url);
    expect(same.meetings.map((m) => [m.meetingDate, !!m.agendaUrl, !!m.minutesUrl])).toEqual([
      ["2021-04-29", true, true],
    ]);
    expect(same.ambiguous).toBe(0);
    const undatedRow = extract(
      `<ul><li>Budget public hearing <a href="/docs/BOS Agenda 04-28-2021.pdf">Agenda</a></li></ul>`,
    );
    expect(undatedRow.meetings.map((m) => m.meetingDate)).toEqual(["2021-04-28"]);
    expect(undatedRow.ambiguous).toBe(0);
  });

  it("a posting date in the row is no meeting date and contradicts nothing", () => {
    const r = extract(
      `<ul><li>Posted on 05/03/2021: <a href="/docs/BOS Agenda 04-28-2021.pdf">Agenda</a></li></ul>`,
    );
    expect(r.meetings.map((m) => m.meetingDate)).toEqual(["2021-04-28"]);
  });
});

describe("page-v14 review: whose dates a file date is held against", () => {
  it("a grid row of meetings: each cell's link is held against its own cell, not the cells before", () => {
    const r = extract(
      "<table><tr>" +
        "<td>January 12, 2021<br><a href='/d/agenda-01-12-2021.pdf'>Agenda</a></td>" +
        "<td>February 9, 2021<br><a href='/d/agenda-02-09-2021.pdf'>Agenda</a></td>" +
        "<td>March 9, 2021<br><a href='/d/agenda-03-09-2021.pdf'>Agenda</a></td>" +
        "</tr></table>",
    );
    expect(r.meetings.map((m) => m.meetingDate).sort()).toEqual([
      "2021-01-12",
      "2021-02-09",
      "2021-03-09",
    ]);
    expect(r.ambiguous).toBe(0);
  });

  it("another date in the link's own entry (a revision) is a second date: no row", () => {
    const r = extract(
      "<ul><li>Revised 04/27/2021: <a href='/d/Agenda 04-28-2021b.pdf'>Agenda</a></li></ul>",
    );
    expect(r.meetings).toEqual([]);
    expect(r.ambiguous).toBe(1);
  });
});

describe("page-v15: the three extractor errors of the page-v14 300-row check", () => {
  it("a file-name date in another month-year than the link text names gives no row (New Wilmington PA)", () => {
    const r = extract(
      "<ul>" +
        "<li><a href='https://nwboro.com/wp-content/uploads/2025/11/09.25.18-Work-Session-Meeting-Minutes.pdf'>" +
        "<span>September 2025 Work Session Meeting Minutes</span></a></li>" +
        "</ul>",
      "https://nwboro.com/meeting-agendas/",
    );
    expect(r.meetings).toEqual([]);
    expect(r.ambiguous).toBe(1);
  });

  it("a file-name date in the month-year the link text names is kept", () => {
    const r = extract(
      "<ul><li><a href='/uploads/2025-09-18-Work-Session-Minutes.pdf'>" +
        "September 2025 Work Session Meeting Minutes</a></li></ul>",
    );
    expect(r.meetings.map((m) => [m.meetingDate, m.minutesUrl !== null])).toEqual([
      ["2025-09-18", true],
    ]);
  });

  it("a file named AGENDA<digits> is an agenda, even in a /minutes/ folder (Momence IL)", () => {
    const r = extract(
      "<h2>Agendas</h2><ul>" +
        "<li><a href='minutes/AGENDA7522.pdf'>07-05-2022&nbsp;</a></li>" +
        "<li><a href='minutes/AGENDA091922.pdf'>09-19-2022</a></li>" +
        "</ul>",
      "https://cityofmomence.com/minutes.aspx",
    );
    const byDate = Object.fromEntries(
      r.meetings.map((m) => [m.meetingDate, { agenda: m.agendaUrl, minutes: m.minutesUrl }]),
    );
    expect(byDate["2022-07-05"]).toEqual({
      agenda: "https://cityofmomence.com/minutes/AGENDA7522.pdf",
      minutes: null,
    });
    expect(byDate["2022-09-19"]?.minutes).toBeNull();
  });

  it("a minutes file with digits run into its name is still minutes", () => {
    const r = extract("<ul><li><a href='/agendas/Minutes07052022.pdf'>07-05-2022</a></li></ul>");
    expect(r.meetings[0]?.minutesUrl).toBe("https://example.gov/agendas/Minutes07052022.pdf");
    expect(r.meetings[0]?.agendaUrl).toBeNull();
  });

  it("a zipped archive fills no agenda or minutes slot (North Bonneville WA's Packet column)", () => {
    const r = extract(
      "<table><tr><th>Date</th><th>Packet</th><th>Audio</th><th>Minutes</th></tr>" +
        "<tr><td>May 11, 2021</td>" +
        "<td><a href='/wp-content/uploads/2021/05/05.11.2021-revised.zip'>05.11.2021-revised</a></td>" +
        "<td></td>" +
        "<td><a href='/wp-content/uploads/2021/05/CCMinutes05.11.21.pdf'>Minutes</a></td>" +
        "</tr></table>",
    );
    expect(r.meetings).toHaveLength(1);
    expect(r.meetings[0]?.minutesUrl).toBe(
      "https://example.gov/wp-content/uploads/2021/05/CCMinutes05.11.21.pdf",
    );
    expect(r.meetings[0]?.agendaUrl).toBeNull();
  });

  it("a bare dated .zip under a Minutes heading is no minutes (the path page-v14 took)", () => {
    const r = extract(
      "<h2>Minutes</h2><ul>" +
        "<li><a href='/wp-content/uploads/2021/05/05.11.2021.zip'>05.11.2021</a></li>" +
        "<li><a href='/wp-content/uploads/2021/06/06.08.2021.pdf'>06.08.2021</a></li>" +
        "</ul>",
    );
    expect(r.meetings.map((m) => [m.meetingDate, m.minutesUrl])).toEqual([
      ["2021-06-08", "https://example.gov/wp-content/uploads/2021/06/06.08.2021.pdf"],
    ]);
  });

  it("a file named AGENDA<digits> under a link saying Minutes fills no minutes slot", () => {
    for (const html of [
      "<ul><li>07-05-2022 <a href='minutes/AGENDA7522.pdf'>Minutes</a></li></ul>",
      "<ul><li><a href='minutes/AGENDA7522.pdf'>July 5, 2022 Minutes</a></li></ul>",
    ]) {
      const r = extract(html, "https://cityofmomence.com/minutes.aspx");
      expect(
        r.meetings.filter((m) => m.minutesUrl !== null),
        html,
      ).toEqual([]);
    }
  });

  it("a zipped archive named minutes is no minutes either", () => {
    const r = extract(
      "<ul><li><a href='/uploads/2021-minutes-05-11-2021.zip'>May 11, 2021 Minutes</a></li></ul>",
    );
    expect(r.meetings).toEqual([]);
  });
});

describe("page-v16: the two extractor errors of the docgate 300-row check", () => {
  it("a link whose text ends in '(Agenda)' is the agenda, not the minutes (Union City PA)", () => {
    const r = extract(
      "<ul>" +
        "<li><a href='/pdf/minutes/minutes-2026-10-26-agenda-6adbae25b7024.pdf'>" +
        "Minutes for October 26, 2026 (Agenda)</a></li>" +
        "<li><a href='/pdf/minutes/minutes-2026-10-26-6adbae25b7099.pdf'>" +
        "Minutes for October 26, 2026</a></li>" +
        "</ul>",
      "https://unioncitypa.us/borough/minutes/",
    );
    expect(r.meetings.map((m) => [m.meetingDate, m.agendaUrl, m.minutesUrl])).toEqual([
      [
        "2026-10-26",
        "https://unioncitypa.us/pdf/minutes/minutes-2026-10-26-agenda-6adbae25b7024.pdf",
        "https://unioncitypa.us/pdf/minutes/minutes-2026-10-26-6adbae25b7099.pdf",
      ],
    ]);
  });

  it("a trailing '(Minutes)' is the minutes, and '(Draft)' names no kind", () => {
    const r = extract(
      "<ul>" +
        "<li><a href='/docs/2026-11-02-a.pdf'>Agenda for November 2, 2026 (Minutes)</a></li>" +
        "<li><a href='/docs/2026-11-09-b.pdf'>Minutes for November 9, 2026 (Draft)</a></li>" +
        "</ul>",
    );
    const byDate = Object.fromEntries(
      r.meetings.map((m) => [m.meetingDate, [m.agendaUrl !== null, m.minutesUrl !== null]]),
    );
    expect(byDate).toEqual({ "2026-11-02": [false, true], "2026-11-09": [false, true] });
  });

  it("an amendment date in link text is not the meeting's date (Hiram GA)", () => {
    const r = extract(
      "<table><tr><td>April 25 2023</td><td>" +
        "<a href='/Document%20Center/Archives/City%20Council%20Agenda/2023/April%2025%202023%20Work%20Session%20Agenda_amended042423.pdf'>" +
        "Work Session Agenda amended 04.24.23</a></td></tr></table>",
      "https://www.cityofhiramga.gov/government/archives.php",
    );
    // The file names April 25 2023 and "amended042423": two dates, so no row (page-v15 made one
    // of April 24 from the link text).
    expect(r.meetings).toEqual([]);
    expect(r.ambiguous).toBe(1);
  });

  it("a revision date alone in link text still dates the link when nothing else does", () => {
    const r = extract("<ul><li><a href='/docs/agenda.pdf'>Agenda revised 5/8/23</a></li></ul>");
    expect(r.meetings.map((m) => [m.meetingDate, m.dateSource])).toEqual([
      ["2023-05-08", "link_text"],
    ]);
  });

  it("a revision date in the row before a link is still a second date (Bland County VA)", () => {
    const r = extract(
      "<ul><li>Revised 04/27/2021: <a href='/d/Agenda 04-28-2021b.pdf'>Agenda</a></li></ul>",
    );
    expect(r.meetings).toEqual([]);
  });

  it("an amended or revised date after the meeting's own date leaves the meeting's date", () => {
    const r = extract(
      "<ul><li><a href='/docs/agenda-a.pdf'>Agenda April 25, 2023 (amended 04.24.23)</a></li>" +
        "<li><a href='/docs/agenda-b.pdf'>Agenda May 9, 2023 revised 5/8/23</a></li></ul>",
    );
    expect(r.meetings.map((m) => m.meetingDate).sort()).toEqual(["2023-04-25", "2023-05-09"]);
  });
});

describe("page-v16 review", () => {
  it("a file name with only the amendment date does not date a self-dated link (Hiram GA)", () => {
    for (const href of [
      "/d/WS_Agenda_amended_04-24-23.pdf",
      "/d/Work%20Session%20Agenda_amended042423.pdf",
    ]) {
      const r = extract(
        `<table><tr><td>April 25 2023</td><td><a href='${href}'>Work Session Agenda amended 04.24.23</a></td></tr></table>`,
      );
      expect(
        r.meetings.map((m) => m.meetingDate),
        href,
      ).not.toContain("2023-04-24");
    }
  });

  it("'(Agenda)' decides the kind with a title or aria-label on the link, and before '(PDF)'", () => {
    for (const attrs of [
      " title='Opens in new window'",
      " aria-label='Minutes for October 26, 2026 (Agenda) - opens PDF'",
    ]) {
      const r = extract(
        "<ul>" +
          `<li><a href='/pdf/minutes/minutes-2026-10-26-agenda-x.pdf'${attrs}>` +
          "Minutes for October 26, 2026 (Agenda)</a></li>" +
          "<li><a href='/pdf/minutes/minutes-2026-10-26-y.pdf'>Minutes for October 26, 2026</a></li>" +
          "</ul>",
      );
      expect(
        r.meetings.map((m) => [m.agendaUrl, m.minutesUrl]),
        attrs,
      ).toEqual([
        [
          "https://example.gov/pdf/minutes/minutes-2026-10-26-agenda-x.pdf",
          "https://example.gov/pdf/minutes/minutes-2026-10-26-y.pdf",
        ],
      ]);
    }
    const pdf = extract(
      "<ul><li><a href='/pdf/minutes/minutes-2026-10-26-agenda-x.pdf'>" +
        "Minutes for October 26, 2026 (Agenda) (PDF)</a></li></ul>",
    );
    expect(pdf.meetings.map((m) => [m.agendaUrl !== null, m.minutesUrl])).toEqual([[true, null]]);
  });
});

describe("page-v17: an 'Agenda Meeting' link under a minutes heading", () => {
  // Lawrence County TN's "Meeting Minutes" page (snapshot 97662): month headings, then one link
  // per meeting named for its committee. The commission's "Agenda Meeting" is a meeting (the work
  // session that sets the agenda), and its PDF is that meeting's minutes, published by page-v16
  // as the agenda. The link names no kind but in the meeting's name, the heading says minutes:
  // only the document can tell, so the link fills neither slot.
  const lawrence =
    "<h1>Meeting Minutes</h1><h3>September</h3>" +
    "<a href='https://lawrencecountytn.gov/wp-content/uploads/2025/09/EMS-9-2-25.pdf' class='document-link'>" +
    "<i aria-hidden='true' class='fas fa-file-alt'></i> Emergency Services Committee - 9/2/25</a>" +
    "<a href='https://lawrencecountytn.gov/wp-content/uploads/2025/11/Agenda-Meeting-9-2-25.pdf' class='document-link'>" +
    "<i aria-hidden='true' class='fas fa-file-alt'></i> Agenda Meeting - 9/2/25</a>" +
    "<h3>August</h3>";

  it("is never published as the agenda (Lawrence County TN)", () => {
    const r = extract(
      lawrence,
      "https://lawrencecountytn.gov/government/open-records/meeting-minutes/",
    );
    expect(r.meetings).toEqual([]);
  });

  it("under many month headings below the page's Minutes title (Lawrence County TN, 2025)", () => {
    // The live page lists two years by month: the 2025 links sit 12+ month headings below
    // "Meeting Minutes", past the 8-heading lookback the body and kind lookups use. page-v17 as
    // merged still published 2025-09-02 (the checked row) as the agenda.
    const months = ["October", "September", "August", "July", "June", "May", "April", "March"];
    const year = (yy: string) =>
      months
        .map(
          (m, i) =>
            `<h3>${m}</h3><a href='/u/Budget-Committee-${10 - i}-1-${yy}.pdf'>Budget Committee - ${10 - i}/1/${yy}</a>`,
        )
        .join("");
    const r = extract(
      "<h1>Meeting Minutes</h1>" +
        year("26") +
        "<h3>December</h3><h3>November</h3>" +
        year("25").replace(
          "<h3>September</h3>",
          "<h3>September</h3><a href='/wp-content/uploads/2025/11/Agenda-Meeting-9-2-25.pdf'>Agenda Meeting - 9/2/25</a>",
        ),
    );
    expect(r.meetings).toEqual([]);
  });

  it("review: another meeting's minutes that day do not make it the agenda", () => {
    const r = extract(
      "<h1>Meeting Minutes</h1><h3>September</h3>" +
        "<a href='/u/EMS-Minutes-9-2-25.pdf'>Emergency Services Committee Minutes - 9/2/25</a>" +
        "<a href='/u/Agenda-Meeting-9-2-25.pdf'>Agenda Meeting - 9/2/25</a>",
    );
    expect(r.meetings.map((m) => [m.agendaUrl, m.minutesUrl])).toEqual([
      [null, "https://example.gov/u/EMS-Minutes-9-2-25.pdf"],
    ]);
    expect(r.ambiguous).toBe(1);
  });

  it("review: a heading or folder naming the meeting and minutes, and dotted file names", () => {
    const link = (href: string, text = "Agenda Meeting - 9/2/25") =>
      `<a href='${href}'>${text}</a>`;
    for (const html of [
      `<h2>Agenda Meeting Minutes</h2>${link("/u/Agenda-Meeting-9-2-25.pdf")}`,
      `<h2>Agendas</h2>${link("/Agenda-Meeting-Minutes/Agenda-Meeting-9-2-25.pdf")}`,
      `<h2>Minutes</h2>${link("/u/Agenda.Meeting.9.2.25.pdf", "Agenda Meeting 9/2/25")}`,
      `<h2>Minutes</h2>${link("/u/Agenda%20Meeting%209-2-25.pdf", "Agenda Meeting 9/2/25")}`,
    ])
      expect(extract(html).meetings, html).toEqual([]);
  });

  it("is the agenda beside its meeting's own minutes link (East Deer PA)", () => {
    const r = extract(
      "<h2>Meeting Minutes</h2><table>" +
        "<tr><td><a href='/wp-content/uploads/2021/11/November-4-2021-Agenda-meeting.pdf'>November 4, 2021 Agenda meeting</a></td>" +
        "<td><a href='/wp-content/uploads/2021/11/November-4-2021-meeting-minutes.pdf'>November 4, 2021 minutes</a></td></tr>" +
        "<tr><td><a href='/wp-content/uploads/2023/03/March-9-2023-Agenda-meeting.docx'>March 9, 2023 Agenda meeting</a></td></tr>" +
        "</table>",
      "http://eastdeertownship.org/meeting-minutes/",
    );
    expect(r.meetings.map((m) => [m.meetingDate, m.agendaUrl, m.minutesUrl])).toEqual([
      [
        "2021-11-04",
        "http://eastdeertownship.org/wp-content/uploads/2021/11/November-4-2021-Agenda-meeting.pdf",
        "http://eastdeertownship.org/wp-content/uploads/2021/11/November-4-2021-meeting-minutes.pdf",
      ],
    ]);
  });

  it("is the agenda under an Agendas heading or none naming a kind", () => {
    const link =
      "<a href='https://x.gov/wp-content/uploads/2025/11/Agenda-Meeting-9-2-25.pdf'>Agenda Meeting - 9/2/25</a>";
    for (const head of ["<h2>Agendas</h2>", "<h2>Documents</h2>", ""])
      expect(
        extract(`${head}${link}`).meetings.map((m) => [m.agendaUrl !== null, m.minutesUrl]),
        head,
      ).toEqual([[true, null]]);
    // A file in a /minutes/ folder: the folder decides as the heading does.
    expect(
      extract(
        "<h2>Agendas</h2><a href='https://x.gov/docs/minutes/Agenda-Meeting-9-2-25.pdf'>Agenda Meeting - 9/2/25</a>",
      ).meetings,
    ).toEqual([]);
  });

  it("a kind word besides the meeting's name still decides under a minutes heading", () => {
    const r = extract(
      "<h2>Meeting Minutes</h2><ul>" +
        "<li><a href='/docs/a.pdf'>Agenda Meeting Agenda - 9/2/25</a></li>" +
        "<li><a href='/docs/b.pdf'>Agenda Meeting Minutes - 9/16/25</a></li>" +
        "<li><a href='/docs/Agenda-Meeting-Agenda-10-7-25.pdf'>Agenda Meeting 10/7/25</a></li>" +
        "<li><a href='/docs/agenda-10-21-25.pdf'>Agenda 10/21/25</a></li>" +
        "</ul>",
    );
    const byDate = Object.fromEntries(
      r.meetings.map((m) => [m.meetingDate, [m.agendaUrl !== null, m.minutesUrl !== null]]),
    );
    expect(byDate).toEqual({
      "2025-09-02": [true, false],
      "2025-09-16": [false, true],
      "2025-10-07": [true, false],
      "2025-10-21": [true, false],
    });
  });
});

describe("page-v19: a link's own date in a file name's spelling", () => {
  it("reads hyphenated month names and spaced numbers", () => {
    expect(spacedDatesIn("January-14-2025 Meeting Minutes")).toEqual(["2025-01-14"]);
    expect(spacedDatesIn("March - 05 - 2025 - Board Meeting - Agenda")).toEqual(["2025-03-05"]);
    expect(spacedDatesIn("agenda_september_19_2016.pdf")).toEqual(["2016-09-19"]);
    expect(spacedDatesIn("CC Agenda 11 22 2022 (Links)")).toEqual(["2022-11-22"]);
    expect(spacedDatesIn("CC Agenda 2 23 2021 Part 3 of 3")).toEqual(["2021-02-23"]);
    expect(spacedDatesIn("Part 5 11 22 2022")).toEqual(["2022-11-22"]);
  });

  it("reads no date from two-digit years, impossible days, amounts or posting words", () => {
    for (const t of [
      "09 19 23 Agenda",
      "Agenda 13 45 2022",
      "Lots $4 12 2021",
      "Agenda Posted-June-13-2022",
      "Agenda revised 11 3 2026",
      "Agenda Nov 3 4 2023",
      "03 - March 2024 Minutes",
      "Agenda Packet Part 2 - March 2024",
      "03-March-2024 Minutes",
      "",
    ])
      expect(spacedDatesIn(t), t).toEqual([]);
  });

  it("reads a tightly joined day-month-year", () => {
    expect(spacedDatesIn("15-September-2026 Board Agenda")).toEqual(["2026-09-15"]);
  });

  it("gives a span of days its first day, in the link or the file name", () => {
    expect(spacedDatesIn("Final Agenda December 11-15 2023")).toEqual(["2023-12-11"]);
    expect(spacedDatesIn("Sept 12-16, 2022 Commissioner Minutes")).toEqual(["2022-09-12"]);
    expect(spacedDatesIn("Agenda December 15-11 2023")).toEqual([]);
    for (const [href, said, day] of [
      ["/Version-4-Agenda-July-8-12-2024.pdf", "Version 4 Agenda", "2024-07-08"],
      ["/Sept-12-16-2022-Minutes.pdf", "Sept 12-16, 2022 Minutes", "2022-09-12"],
    ]) {
      const r = extract(`<ul><li><a href='${href}'>${said}</a></li></ul>`);
      expect(
        r.meetings.map((m) => m.meetingDate),
        href,
      ).toEqual([day]);
    }
  });

  it("a span of days in a file name is no month-day-year", () => {
    expect(datesIn("Final-Agenda-December-11-15-2023", true)).toEqual([]);
    expect(datesIn("December-12-11-2023-minutes", true)).toEqual(["2023-12-11"]);
    expect(datesIn("Final-Minutes-and-Notice-of-Dec.-4-21-25", true)).toEqual(["2025-04-21"]);
    const r = extract(
      "<table><tr><td>December 11, 2023</td><td><a href='/Final-Agenda-December-11-15-2023.pdf'>Final Agenda December 11-15 2023</a></td></tr></table>",
    );
    expect(r.meetings.map((m) => m.meetingDate)).toEqual(["2023-12-11"]);
  });

  it("takes the title's date over a posting day in the file name", () => {
    const r = extract(
      "<ul><li><a href='/January-14-2025-Council-Minutes-011525-5.pdf'>January-14-2025 Meeting Minutes</a></li></ul>",
    );
    expect(r.meetings.map((m) => m.meetingDate)).toEqual(["2025-01-14"]);
  });

  it("takes the title's date over a posting day beside the link", () => {
    const r = extract(
      "<table><tr><td>February 19, 2021</td><td><a href='/document/cc-agenda-2-23-2021/'>CC Agenda 2 23 2021</a></td></tr></table>",
    );
    expect(r.meetings.map((m) => m.meetingDate)).toEqual(["2021-02-23"]);
  });

  it("keeps the date it had when the title and the file name disagree", () => {
    const r = extract(
      "<ul><li><a href='/documents/6_8_2026_REG_AGENDA.pdf'>6 8 2025 REG AGENDA</a></li></ul>",
    );
    expect(r.meetings.map((m) => [m.meetingDate, m.dateSource])).toEqual([
      ["2026-06-08", "file_name"],
    ]);
  });

  it("keeps the row's own date where the newly read one is no better", () => {
    const row = (day: string, href: string, said: string) =>
      extract(
        `<table><tr><td>${day}</td><td><a href='${href}'>${said}</a></td></tr></table>`,
      ).meetings.map((m) => m.meetingDate);
    expect(row("July 17, 2024", "/Agenda-July-15-17-2024.pdf", "Agenda")).toEqual(["2024-07-17"]);
    expect(row("June 3, 2024", "/a.pdf", "Minutes July-1-2024-June-30-2025 budget")).toEqual([
      "2024-06-03",
    ]);
    expect(
      row("February 11, 2025", "/a.pdf", "January-14-2025 minutes, approved February-11-2025"),
    ).toEqual(["2025-02-11"]);
    for (const said of ["Agenda Wards 1 2 2024", "Agenda Phase 1 2 2024"])
      expect(row("March 10, 2024", "/a.pdf", said), said).toEqual(["2024-03-10"]);
    expect(datesIn("Agenda-for-June-7-1-2024", true)).toEqual(["2024-07-01"]);
  });

  it("leaves a title with an ordinary date as it was", () => {
    const r = extract(
      "<ul><li><a href='/docs/a.pdf'>Minutes 10/1/2026 (file 10 15 2026)</a></li></ul>",
    );
    expect(r.meetings.map((m) => m.meetingDate)).toEqual(["2026-10-01"]);
  });
});

describe("a version change never empties the public rows", () => {
  const NEXT = ["page-v19", "page-v18"];

  /** Government 1 has two meetings pages (101, 102), government 2 one (201), all read by page-v18. */
  async function seeded() {
    const { db, sqlite } = await migratedD1();
    seedGovernments(sqlite, [
      { id: "1", name: "Ames", state: "IL", status: "found" },
      { id: "2", name: "Boone", state: "IL", status: "found" },
    ]);
    sqlite.exec(`
      INSERT INTO website_candidates (id, government_id, url, source, found_at, verdict)
        VALUES (10, '1', 'https://a.gov/', 'manual', 'x', 'accepted'),
               (20, '2', 'https://b.gov/', 'manual', 'x', 'accepted');
      UPDATE government_websites SET candidate_id = 10 WHERE government_id = '1';
      UPDATE government_websites SET candidate_id = 20 WHERE government_id = '2';
      INSERT INTO essential_locations (id, government_id, website_candidate_id, category, url,
                                       host_kind, method, verdict, found_at)
        VALUES (101, '1', 10, 'meetings', 'https://a.gov/m', 'own_site', 'manual', 'confirmed', 'x'),
               (102, '1', 10, 'meetings', 'https://a.gov/n', 'own_site', 'manual', 'confirmed', 'x'),
               (201, '2', 20, 'meetings', 'https://b.gov/m', 'own_site', 'manual', 'confirmed', 'x');
      INSERT INTO source_snapshots (id, source, source_url, r2_key, sha256, bytes, fetched_at)
        VALUES (7, 'e', 'x', 'k7', 's', 1, 'x'), (8, 'e', 'x', 'k8', 's', 1, 'x');`);
    const add = (id: number, gov: string, loc: number, snapshot: number, version: string) =>
      sqlite.exec(`INSERT INTO page_meeting_extractions (id, government_id, essential_location_id,
          page_url, snapshot_id, extractor_version, meeting_date, date_source, created_at)
        VALUES (${id}, '${gov}', ${loc}, 'x', ${snapshot}, '${version}', '2026-11-0${id % 9 || 9}',
                'link_text', 'x')`);
    add(1, "1", 101, 7, "page-v17"); // replaced long ago: never public again
    add(2, "1", 101, 8, "page-v18");
    add(3, "1", 102, 8, "page-v18");
    add(4, "2", 201, 7, "page-v18"); // an older copy
    add(5, "2", 201, 8, "page-v18");
    const seen = async (versions?: string[]) => {
      const file = await listPageExtractionsByGovernment(db, { gov: "", id: 0 }, 50, versions);
      const place = [
        ...(await governmentPageExtractions(db, "1", "2027-01-01", 50, versions)),
        ...(await governmentPageExtractions(db, "2", "2027-01-01", 50, versions)),
      ];
      const ids = file.items.map((r) => r.id).sort((a, b) => a - b);
      expect(place.map((r) => r.id).sort((a, b) => a - b)).toEqual(ids);
      return ids;
    };
    return { db, sqlite, add, seen };
  }

  it("shows the old rows until each page's new reading is stored", async () => {
    const { add, seen } = await seeded();
    expect(await seen()).toEqual([2, 3, 5]);
    expect(await seen(NEXT)).toEqual([2, 3, 5]); // the change is live, nothing read yet
    add(6, "1", 101, 8, "page-v19");
    expect(await seen(NEXT)).toEqual([3, 5, 6]); // that page only; no old row beside a new one
    add(7, "1", 102, 8, "page-v19");
    add(8, "2", 201, 7, "page-v19"); // read from an older copy: still the newer version
    expect(await seen(NEXT)).toEqual([6, 7, 8]);
  });

  it("a page left at page-v18 stays public through a second change", async () => {
    const { add, seen } = await seeded();
    add(6, "1", 101, 8, "page-v19");
    expect(await seen(["page-v20", ...NEXT])).toEqual([3, 5, 6]);
  });

  it("rows older than page-v18 never come back", async () => {
    const { sqlite, seen } = await seeded();
    sqlite.exec("DELETE FROM page_meeting_extractions WHERE id = 2");
    expect(await seen(NEXT)).toEqual([3, 5]);
  });

  it("one version can still be listed alone, and nothing else gets into the SQL", async () => {
    const { db } = await seeded();
    const ids = async (version: string) =>
      (await listPageExtractions(db, { state: "IL", version })).map((r) => r.id);
    expect(await ids("page-v17")).toEqual([1]);
    expect(await ids("page-v18' OR 1=1 --")).toEqual([]);
  });

  it("the list always reaches down to page-v18, whatever the current version", () => {
    expect(publicPageVersions("page-v18")).toEqual(["page-v18"]);
    expect(publicPageVersions("page-v20")).toEqual(["page-v20", ...NEXT]);
    expect(publicPageVersions()[0]).toBe(PAGE_EXTRACTOR_VERSION);
    expect(publicPageVersions().at(-1)).toBe("page-v18");
    expect(() => publicPageVersions("page-19")).toThrow();
  });

  it("finds each page's version by index, without reading its rows", async () => {
    const { db, sqlite } = await seeded();
    let sql = "";
    const spy = { ...db, prepare: (q: string) => ((sql ||= q), db.prepare(q)) } as typeof db;
    await listPageExtractionsByGovernment(spy, { gov: "", id: 0 }, 50, NEXT).catch(() => null);
    const plan = sqlite.prepare(`EXPLAIN QUERY PLAN ${sql.replace(/\?\d/g, "1")}`).all() as {
      detail: string;
    }[];
    expect(plan.map((p) => p.detail).join("\n")).toMatch(
      /SEARCH n USING COVERING INDEX idx_page_meeting_extractions_key \(essential_location_id=\? AND extractor_version=\?\)/,
    );
  });

  it("stores a page's first reading in one transaction, however long", async () => {
    const batches: number[] = [];
    const statement = { bind: () => statement, all: async () => ({ results: [] }) };
    const db = {
      prepare: () => statement,
      batch: async (s: unknown[]) => (batches.push(s.length), s.map(() => ({ meta: {} }))),
    } as unknown as D1Database;
    const row = {
      meetingDate: "2026-11-01",
      body: null,
      title: "x",
      agendaUrl: "https://a.gov/a.pdf",
      minutesUrl: null,
      videoUrl: null,
    };
    await storePageRows(
      db,
      { id: 1, government_id: "1", url: "https://a.gov/m" },
      7,
      Array.from({ length: 1000 }, () => row) as never,
      "x",
    );
    expect(batches).toHaveLength(1);
  });
});
