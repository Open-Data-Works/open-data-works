import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  agendaCenterHttpUrl,
  MEETING_DATE_FLAGS,
  MEETING_LOAD_OUTCOMES,
  MEETING_PLATFORMS,
  MEETING_PLATFORM_VENDOR,
  UNCHECKED_MEETING_PLATFORMS,
  MEETING_SOURCE_STATUSES,
  MeetingInputError,
  MeetingParseError,
  checkMeetingDate,
  checkMeetingDates,
  clockTime,
  isPlaceholderMeeting,
  PLACEHOLDER_YEARS_AHEAD,
  latestSaneMeetingDate,
  listMeetingSources,
  civicClerkWindowUrl,
  meetingListingUrl,
  nextListingUrl,
  meetingTenant,
  unwrapLinkWrapper,
  parseAgendaCenterPage,
  parseCivicClerkEvents,
  parseLegistarEvents,
  parseMeetingListing,
  parseMeetingPost,
  recordMeetingFetchFailure,
  recordMeetingSnapshot,
  reshapeMeetings,
  refreshMeetingSources,
  titleDates,
  urlMatchesTenant,
  ESCRIBE_WINDOW_YEARS,
  MAX_MEETING_DOCUMENTS,
  MEETING_DOCUMENT_KINDS,
  MEETING_TYPES,
  WITHDRAWAL_CLOCK_MARGIN_MS,
  WITHDRAWAL_FREE_COUNT,
  MEETING_REFRESH_PAGE,
  WITHDRAWAL_PLATFORMS,
  meetingSweepBody,
  MAX_LISTED_IDS,
  meetingFetchRequest,
  meetingTypeOf,
  meetingsIndexStatus,
  parseEscribeMeetings,
  bodyName,
  bodyFromTitle,
  parseMeetingComplete,
  MEETING_COMPLETE_OUTCOMES,
  recordMeetingListingComplete,
  meetingLoadQueue,
} from "../meetings.js";
import { VENDOR_FINGERPRINTS } from "../vendors.js";
import { migratedD1, seedGovernments } from "./sqlite-d1.js";

const readText = readFileSync as unknown as (path: URL, encoding: "utf8") => string;
const fixture = (name: string) =>
  readText(new URL(`./fixtures/meetings/${name}`, import.meta.url), "utf8");

// Real responses fetched 2026-11-25 (trimmed): Seattle's Legistar Web API, Carpinteria CA's
// CivicClerk API, Watsonville CA's AgendaCenter page and an Ankeny IA UpdateCategoryList fragment.
const LEGISTAR = fixture("legistar-seattle-events.json");
const CIVICCLERK = fixture("civicclerk-carpinteria-events.json");
const AC_PAGE = fixture("agendacenter-watsonville.html");
const AC_FRAGMENT = fixture("agendacenter-ankeny-update-category-list.html");
// Hollister CA's eScribe calendar (GetCalendarMeetings), fetched 2026-12-01 with our User-Agent,
// trimmed to five meetings.
const ESCRIBE = fixture("escribe-hollister-calendar.json");
// An invented government in the markup of a Municode Meetings front page (2026-12-23).
const MUNICODE = fixture("municode-meetings-synthetic.html");
const IQM2 = fixture("iqm2-synthetic.html");

describe("platform registry", () => {
  it("maps every platform to a meetings vendor fingerprint label, one still unchecked to none", () => {
    const labels = VENDOR_FINGERPRINTS.meetings.map((v) => v.label as string);
    for (const p of MEETING_PLATFORMS)
      expect(labels.includes(MEETING_PLATFORM_VENDOR[p]), p).toBe(
        !UNCHECKED_MEETING_PLATFORMS.includes(p),
      );
    expect(Object.keys(MEETING_PLATFORM_VENDOR).sort()).toEqual([...MEETING_PLATFORMS].sort());
  });

  it("has a listing URL and a parser for every platform", () => {
    const tenants = {
      legistar: "seattle",
      civicclerk: "carpinteriaca",
      agendacenter: "https://www.watsonville.gov",
      escribe: "pub-hollister",
      municode_meetings: "sampletown-ca",
      iqm2: "sampletownny",
    };
    const bodies = {
      legistar: LEGISTAR,
      civicclerk: CIVICCLERK,
      agendacenter: AC_PAGE,
      escribe: ESCRIBE,
      municode_meetings: MUNICODE,
      iqm2: IQM2,
    };
    for (const p of MEETING_PLATFORMS) {
      const url = meetingListingUrl(p, tenants[p], "2025-11-25");
      expect(urlMatchesTenant(p, tenants[p], url)).toBe(true);
      expect(parseMeetingListing(p, tenants[p], bodies[p]).meetings.length).toBeGreaterThan(0);
    }
  });

  it("builds the Legistar page with a date filter and $skip", () => {
    const u = new URL(meetingListingUrl("legistar", "seattle", "2025-11-25", 1000));
    expect(u.searchParams.get("$filter")).toBe("EventDate ge datetime'2025-11-25'");
    expect(u.searchParams.get("$skip")).toBe("1000");
    expect(() => meetingListingUrl("legistar", "seattle", "11/25/2025")).toThrow();
    // A window on both sides, the last day included.
    const w = new URL(civicClerkWindowUrl("carpinteriaca", "2026-11-30", "2026-12-31"));
    expect(w.searchParams.get("$filter")).toBe(
      "startDateTime ge 2026-11-30T00:00:00Z and startDateTime lt 2027-01-01T00:00:00Z",
    );
    expect(urlMatchesTenant("civicclerk", "carpinteriaca", w.href)).toBe(true);
    expect(() => civicClerkWindowUrl("x", "2026-12-02", "2026-12-01")).toThrow();
  });
});

describe("meetingTenant", () => {
  it.each([
    ["https://seattle.legistar.com/Calendar.aspx", { platform: "legistar", tenant: "seattle" }],
    ["https://Harris.Legistar.com/", { platform: "legistar", tenant: "harris" }],
    ["https://pinellas.legistar1.com/x", { platform: "legistar", tenant: "pinellas" }],
    [
      "https://carpinteriaca.portal.civicclerk.com/",
      { platform: "civicclerk", tenant: "carpinteriaca" },
    ],
    [
      "https://www.ankenyiowa.gov/AgendaCenter",
      { platform: "agendacenter", tenant: "https://www.ankenyiowa.gov" },
    ],
    [
      "http://WWW.X.GOV/agendacenter/Search/?term=",
      { platform: "agendacenter", tenant: "https://www.x.gov" },
    ],
  ])("%s", (url, want) => {
    expect(meetingTenant(url)).toEqual(want);
  });

  it.each([
    "https://www.legistar.com/",
    "https://webapi.legistar.com/v1/seattle/events",
    "https://carpinteriaca.civicclerk.com/web/home.aspx", // legacy CivicClerk: another API
    "https://www.x.gov/AgendaCenterArchive",
    "https://www.x.gov/government/agendas",
    "javascript:alert(1)",
    "not a url",
  ])("no tenant: %s", (url) => {
    expect(meetingTenant(url)).toBeNull();
  });
});

describe("unwrapLinkWrapper / wrapped links", () => {
  // Real shapes from confirmed meetings locations (2026-12-02).
  const splash =
    "https://www.yucca-valley.org/?splash=https%3a%2f%2fyuccavalleyca.portal.civicclerk.com%2f&____isexternal=true";
  const proofV2 =
    "https://urldefense.proofpoint.com/v2/url?u=https-3A__boroughofoceanportnj.portal.civicclerk.com_&d=DwMGaQ&c=x&r=y&m=z&s=w&e=";
  const proofV3 = "https://urldefense.com/v3/__https://polk.legistar.com/Calendar.aspx__;!!abc$";

  it.each([
    [splash, "https://yuccavalleyca.portal.civicclerk.com/"],
    [proofV2, "https://boroughofoceanportnj.portal.civicclerk.com/"],
    [proofV3, "https://polk.legistar.com/Calendar.aspx"],
    [
      "https://urldefense.proofpoint.com/v2/url?u=https-3A__pub-2Dhollister.escribemeetings.com_&d=x",
      "https://pub-hollister.escribemeetings.com/",
    ],
    [
      "https://urldefense.com/v3/__https://polk.legistar.com/Calendar.aspx#top__;!!abc$",
      "https://polk.legistar.com/Calendar.aspx#top",
    ],
  ])("unwraps %s", (url, want) => {
    expect(unwrapLinkWrapper(url)).toBe(want);
  });

  it.each([
    "https://www.x.gov/AgendaCenter",
    "https://www.x.gov/?splash=",
    "https://www.x.gov/?splash=javascript%3aalert(1)",
    "https://www.x.gov/?splash=not%20a%20url",
    "https://urldefense.proofpoint.com/v2/url?d=only",
    "https://urldefense.proofpoint.com/other?u=https-3A__x.legistar.com_",
    "not a url",
  ])("leaves alone %s", (url) => {
    expect(unwrapLinkWrapper(url)).toBeNull();
  });

  it("reads eScribe's meetings site, not its Board Manager, which lists no meetings", () => {
    expect(meetingTenant("https://pub-sampleville.escribemeetings.com/")).toEqual({
      platform: "escribe",
      tenant: "pub-sampleville",
    });
    for (const path of ["", "BoardDetails/BoardInformation/22"])
      expect(meetingTenant(`https://bm-public-sampleville.escribemeetings.com/${path}`)).toBeNull();
  });

  it("reads the platform inside a wrapper, but only when the inner URL is a platform", () => {
    expect(meetingTenant(splash)).toEqual({ platform: "civicclerk", tenant: "yuccavalleyca" });
    expect(meetingTenant(proofV2)).toEqual({
      platform: "civicclerk",
      tenant: "boroughofoceanportnj",
    });
    expect(meetingTenant(proofV3)).toEqual({ platform: "legistar", tenant: "polk" });
    expect(meetingTenant("https://www.x.gov/?splash=https%3a%2f%2fwww.y.gov%2fagendas")).toBeNull();
    // The outer URL wins when it is a platform itself.
    expect(
      meetingTenant("https://www.x.gov/AgendaCenter?splash=https%3a%2f%2fa.legistar.com%2f"),
    ).toEqual({ platform: "agendacenter", tenant: "https://www.x.gov" });
  });
});

describe("urlMatchesTenant", () => {
  it("accepts only the tenant's own endpoint", () => {
    const legistar = "https://webapi.legistar.com/v1/seattle/events?$top=1";
    expect(urlMatchesTenant("legistar", "seattle", legistar)).toBe(true);
    expect(urlMatchesTenant("legistar", "seattl", legistar)).toBe(false);
    expect(urlMatchesTenant("legistar", "seattle", legistar.replace("https", "http"))).toBe(false);
    expect(urlMatchesTenant("civicclerk", "a", "https://a.api.civicclerk.com/v1/Events")).toBe(
      true,
    );
    expect(urlMatchesTenant("civicclerk", "a", "https://b.api.civicclerk.com/v1/Events")).toBe(
      false,
    );
    expect(
      urlMatchesTenant("agendacenter", "https://www.x.gov", "https://www.x.gov/AgendaCenter"),
    ).toBe(true);
    expect(
      urlMatchesTenant(
        "agendacenter",
        "https://www.x.gov",
        "https://www.x.gov.evil.com/AgendaCenter",
      ),
    ).toBe(false);
    expect(
      urlMatchesTenant("agendacenter", "https://www.x.gov", "https://x.gov/AgendaCenter"),
    ).toBe(true);
    expect(urlMatchesTenant("agendacenter", "https://www.x.gov", "https://www.x.gov/News")).toBe(
      false,
    );
  });

  it("accepts plain http for an AgendaCenter site only", () => {
    expect(
      urlMatchesTenant("agendacenter", "https://www.x.gov", "http://www.x.gov/AgendaCenter"),
    ).toBe(true);
    expect(
      urlMatchesTenant("agendacenter", "https://www.x.gov", "http://www.y.gov/AgendaCenter"),
    ).toBe(false);
    expect(
      urlMatchesTenant("agendacenter", "https://www.x.gov", "ftp://www.x.gov/AgendaCenter"),
    ).toBe(false);
    expect(urlMatchesTenant("civicclerk", "a", "http://a.api.civicclerk.com/v1/Events")).toBe(
      false,
    );
  });
});

describe("agendaCenterHttpUrl", () => {
  const https = "https://www.cityofgreenriver.com/AgendaCenter";

  it("falls back to http only for AgendaCenter, only after no answer at all", () => {
    expect(agendaCenterHttpUrl("agendacenter", https, "no_answer")).toBe(
      "http://www.cityofgreenriver.com/AgendaCenter",
    );
    // The site answered: a 4xx, a wall, robots, a redirect away. Its answer stands.
    for (const failure of ["http_404", "http_403", "wall_403", "robots", "redirected_off_tenant"]) {
      expect(agendaCenterHttpUrl("agendacenter", https, failure)).toBeNull();
    }
    expect(agendaCenterHttpUrl("agendacenter", https, undefined)).toBeNull();
  });

  it("never falls back for an API platform, an http URL already, or a URL with credentials", () => {
    const legistar = meetingListingUrl("legistar", "seattle", "2025-11-25");
    expect(agendaCenterHttpUrl("legistar", legistar, "no_answer")).toBeNull();
    expect(
      agendaCenterHttpUrl("civicclerk", "https://a.api.civicclerk.com/v1/Events", "no_answer"),
    ).toBeNull();
    expect(
      agendaCenterHttpUrl("agendacenter", "http://x.gov/AgendaCenter", "no_answer"),
    ).toBeNull();
    expect(
      agendaCenterHttpUrl("agendacenter", "https://u:p@x.gov/AgendaCenter", "no_answer"),
    ).toBeNull();
    expect(agendaCenterHttpUrl("agendacenter", "not a url", "no_answer")).toBeNull();
  });

  it("keeps the fallback URL on the source's tenant", () => {
    const url = agendaCenterHttpUrl(
      "agendacenter",
      "https://poteettexas.gov/AgendaCenter",
      "no_answer",
    )!;
    expect(urlMatchesTenant("agendacenter", "https://poteettexas.gov", url)).toBe(true);
  });
});

describe("clockTime", () => {
  it.each([
    ["2:00 PM", "14:00"],
    ["9:30am", "09:30"],
    ["12:00 PM", "12:00"],
    ["12:15 a.m.", "00:15"],
    ["17:30", "17:30"],
    ["13:00 PM", null],
    ["9:75 AM", null],
    ["Noon", null],
    ["", null],
    [null, null],
  ])("%s → %s", (input, want) => {
    expect(clockTime(input)).toBe(want);
  });
});

describe("parseLegistarEvents", () => {
  const { meetings, skipped } = parseLegistarEvents(LEGISTAR);

  it("reads body, local date and time, files and the detail page", () => {
    expect(skipped).toBe(0);
    expect(meetings).toHaveLength(5);
    const budget = meetings.find((m) => m.vendorEventId === "6763")!;
    expect(budget).toMatchObject({
      body: "Select Budget Committee",
      meetingDate: "2026-10-06",
      meetingTime: "13:00",
      cancelled: false,
    });
    expect(budget.detailUrl).toMatch(/^https:\/\/seattle\.legistar\.com\/MeetingDetail\.aspx/);
    expect(budget.agendaUrl).toMatch(/^https:\/\/legistar2\.granicus\.com\/seattle\//);
    expect(budget.minutesUrl).toMatch(/_Committee_Minutes\.pdf$/);
    expect(budget.vendorLastModified).toMatch(/Z$/);
  });

  it("marks cancelled meetings", () => {
    expect(meetings.filter((m) => m.cancelled).map((m) => m.vendorEventId)).toEqual([
      "6896",
      "6904",
      "6899",
      "6914",
    ]);
  });

  it("skips records with no id or an impossible date, and refuses non-arrays", () => {
    const out = parseLegistarEvents(
      JSON.stringify([
        { EventId: 1, EventDate: "2026-02-30T00:00:00" },
        { EventDate: "2026-02-03T00:00:00" },
        { EventId: 2, EventDate: "2026-02-03T00:00:00", EventAgendaFile: "javascript:alert(1)" },
        "junk",
      ]),
    );
    expect(out.skipped).toBe(3);
    expect(out.meetings).toHaveLength(1);
    expect(out.meetings[0]!.agendaUrl).toBeNull();
    expect(() => parseLegistarEvents("{}")).toThrow(MeetingParseError);
    expect(() => parseLegistarEvents("<html>")).toThrow(MeetingParseError);
  });
});

describe("parseCivicClerkEvents", () => {
  const { meetings, nextUrl } = parseCivicClerkEvents(CIVICCLERK, "carpinteriaca");

  it("keeps the local wall time CivicClerk labels with Z", () => {
    const tab = meetings.find((m) => m.vendorEventId === "4817")!;
    // The agenda reads "Thursday, November 19, 2026 ... 5:30 PM"; the API says 17:30:00Z.
    expect(tab).toMatchObject({
      body: "Tree Advisory Board",
      title: "Tree Advisory Board Meeting",
      meetingDate: "2026-11-19",
      meetingTime: "17:30",
      cancelled: false,
      agendaUrl:
        "https://carpinteriaca.api.civicclerk.com/v1/Meetings/GetMeetingFileStream(fileId=6051,plainText=false)",
      detailUrl: "https://carpinteriaca.portal.civicclerk.com/event/4817/files",
    });
    expect(tab.minutesUrl).toContain("fileId=6052");
  });

  it("falls back to the agenda packet, and flags cancelled meetings", () => {
    const cancelled = meetings.find((m) => m.vendorEventId === "4816")!;
    expect(cancelled.cancelled).toBe(true);
    expect(cancelled.agendaUrl).toBeNull(); // only a cancellation notice was published
    const packetOnly = parseCivicClerkEvents(
      JSON.stringify({
        value: [
          {
            id: 9,
            startDateTime: "2026-01-12T17:30:00Z",
            publishedFiles: [{ type: "Agenda Packet", fileId: 2700 }],
          },
        ],
      }),
      "t",
    );
    expect(packetOnly.meetings[0]!.agendaUrl).toContain("fileId=2700");
  });

  it("follows nextLink only on the same tenant", () => {
    expect(nextUrl).toMatch(/^https:\/\/carpinteriaca\.api\.civicclerk\.com\/v1\/Events\?/);
    const foreign = parseCivicClerkEvents(
      JSON.stringify({ value: [], "@odata.nextLink": "https://evil.example/v1/Events" }),
      "carpinteriaca",
    );
    expect(foreign.nextUrl).toBeNull();
  });

  it("skips deleted and dateless events, and refuses other shapes", () => {
    const out = parseCivicClerkEvents(
      JSON.stringify({
        value: [
          { id: 1, startDateTime: "2026-01-01T10:00:00Z", isDeleted: true },
          { id: 2 },
          { id: 3, startDateTime: "2026-01-01T10:00:00Z", youtubeVideoId: "abc123XYZ_-" },
        ],
      }),
      "t",
    );
    expect(out.skipped).toBe(2);
    expect(out.meetings[0]!.videoUrl).toBe("https://www.youtube.com/watch?v=abc123XYZ_-");
    expect(() => parseCivicClerkEvents("[]", "t")).toThrow(MeetingParseError);
  });
});

describe("parseAgendaCenterPage", () => {
  it("reads each board's rows from the /AgendaCenter page", () => {
    const { meetings, skipped } = parseAgendaCenterPage(AC_PAGE, "https://www.watsonville.gov");
    expect(skipped).toBe(0);
    expect(meetings.map((m) => [m.vendorEventId, m.body, m.meetingDate])).toEqual([
      ["540", "Airport Committee", "2020-01-29"],
      ["556", "Airport Committee", "2020-01-29"],
      ["562", "City Council", "2020-12-08"],
      ["563", "City Council", "2020-11-10"],
      ["564", "City Council", "2020-10-27"],
    ]);
    const council = meetings.find((m) => m.vendorEventId === "563")!;
    expect(council).toMatchObject({
      title: "City Council Meeting",
      meetingTime: null,
      agendaUrl: "https://www.watsonville.gov/AgendaCenter/ViewFile/Agenda/_11102020-563",
      minutesUrl: "https://www.watsonville.gov/AgendaCenter/ViewFile/Minutes/_11102020-563",
    });
    expect(council.videoUrl).toMatch(/^https:\/\/www\.youtube\.com\/watch\?v=m89iVNmqS14&list=/);
  });

  it("reads an UpdateCategoryList fragment, naming the board from its year links", () => {
    const { meetings } = parseAgendaCenterPage(AC_FRAGMENT, "https://www.ankenyiowa.gov");
    expect(meetings).toHaveLength(5);
    expect(new Set(meetings.map((m) => m.body))).toEqual(new Set(["Human Rights Commission"]));
    expect(meetings.filter((m) => m.cancelled).map((m) => m.vendorEventId)).toEqual(["37", "35"]);
    expect(meetings[0]!.minutesUrl).toBe(
      "https://www.ankenyiowa.gov/AgendaCenter/ViewFile/Minutes/_06272024-39",
    );
  });

  it("refuses a page that is not an AgendaCenter listing", () => {
    expect(() => parseAgendaCenterPage("<html><body>Hello</body></html>", "https://x.gov")).toThrow(
      MeetingParseError,
    );
  });

  it("stays fast on hostile input", () => {
    const evil = `<span id="section1">${'class="catAgendaRow" href="/AgendaCenter/ViewFile/Agenda/_'.repeat(20_000)}`;
    const t = Date.now();
    parseAgendaCenterPage(evil, "https://x.gov");
    expect(Date.now() - t).toBeLessThan(2000);
  });
});

describe("load-time date check", () => {
  const now = new Date("2026-11-26T10:00:00Z");
  const meeting = (meetingDate: string, title: string | null = null) => ({ meetingDate, title });

  it("allows 2000-01-01 through three years after the load, UTC", () => {
    expect(latestSaneMeetingDate(now)).toBe("2029-11-26");
    expect(latestSaneMeetingDate(new Date("2028-02-29T23:30:00Z"))).toBe("2031-03-01");
    for (const d of ["2000-01-01", "2026-11-26", "2029-11-26"]) {
      expect(checkMeetingDate(meeting(d), now)).toEqual({ meetingDate: d, flag: null });
    }
    expect(checkMeetingDate(meeting("1999-12-31"), now).flag).toBe("before_2000");
    expect(checkMeetingDate(meeting("2029-11-27"), now).flag).toBe("over_3_years");
  });

  it("reads the dates a title writes out", () => {
    expect(titleDates("Agenda 05/09/2013")).toEqual(["2013-05-09"]);
    expect(titleDates("6-27-2024 Ankeny Human Rights Commission")).toEqual(["2024-06-27"]);
    expect(titleDates("Board 2026-01-15 / January 15th, 2026")).toEqual(["2026-01-15"]);
    expect(titleDates("Sept. 3, 2025 and Dec 1 2026")).toEqual(["2025-09-03", "2026-12-01"]);
    expect(titleDates("Board of Adjustment Agenda for 1/15/2026 - Amended 12/29/2025")).toEqual([
      "2025-12-29",
      "2026-01-15",
    ]);
    // Not dates: impossible days, the mayor, a two-digit year, nothing at all.
    expect(titleDates("Agenda 02/30/2026, Mayor 12, 2026, 5/9/13")).toEqual([]);
    expect(titleDates(null)).toEqual([]);
    expect(titleDates("Café Commission — Mar 9, 2026")).toEqual(["2026-03-09"]);
  });

  it("takes the title's date when the platform's is out of range (Taunton's _05092103)", () => {
    expect(checkMeetingDate(meeting("2103-05-09", "Agenda 05/09/2013"), now)).toEqual({
      meetingDate: "2013-05-09",
      flag: "title_date",
    });
    expect(checkMeetingDate(meeting("1894-07-09", "Special Meeting May 4, 2018"), now)).toEqual({
      meetingDate: "2018-05-04",
      flag: "title_date",
    });
  });

  it("keeps an out-of-range date it cannot correct, flagged", () => {
    // No date in the title; the 1894 minutes are real history.
    expect(checkMeetingDate(meeting("2099-12-25", "Other Committee Meeting"), now)).toEqual({
      meetingDate: "2099-12-25",
      flag: "over_3_years",
    });
    expect(checkMeetingDate(meeting("1894-07-09", "First Annual Town Meeting"), now)).toEqual({
      meetingDate: "1894-07-09",
      flag: "before_2000",
    });
    // Two dates in the title: nothing says which is the meeting.
    expect(
      checkMeetingDate(meeting("2108-01-08", "Agenda 01/08/2018, amended 01/05/2018"), now).flag,
    ).toBe("over_3_years");
    // The title's one date is out of range too.
    expect(checkMeetingDate(meeting("2092-07-02", "Agenda 07/02/2092"), now)).toEqual({
      meetingDate: "2092-07-02",
      flag: "over_3_years",
    });
  });

  it("keeps a year-typo correction when a later load brings the typo into range", () => {
    const typo = meeting("2030-01-10", "Agenda 01/10/2020");
    const later = new Date("2027-06-01T00:00:00Z"); // 2030-01-10 is in range by now
    for (const at of [now, later]) {
      expect(checkMeetingDate(typo, at)).toEqual({ meetingDate: "2020-01-10", flag: "title_date" });
    }
    // Not a typo: a later title year, another day, a title date out of range, a one-year gap.
    expect(checkMeetingDate(meeting("2027-01-10", "Agenda 01/10/2028"), now).flag).toBeNull();
    expect(checkMeetingDate(meeting("2029-01-10", "Agenda 01/11/2020"), now).flag).toBeNull();
    expect(checkMeetingDate(meeting("2027-01-10", "Agenda 01/10/1999"), now)).toEqual({
      meetingDate: "2027-01-10",
      flag: null,
    });
    expect(
      checkMeetingDate(meeting("2027-01-12", "Planning Commission - 1/12/2026"), now).flag,
    ).toBeNull();
    // Hull MA: a past meeting whose title has last year's date keeps the platform's date.
    expect(checkMeetingDate(meeting("2026-01-15", "Light Board 01/15/2024"), now).flag).toBeNull();
  });

  it("never lets a title override an in-range date (titles name other dates on purpose)", () => {
    for (const title of [
      "Recreation Committee Agenda - Revised Agenda 11/17/2026 @ 1:40 PM",
      "Conservation Commission (Postponed until 10/27/2026)",
      "Hull Municipal Light Board 01/15/2024",
    ]) {
      expect(checkMeetingDate(meeting("2026-11-18", title), now)).toEqual({
        meetingDate: "2026-11-18",
        flag: null,
      });
    }
  });

  it("counts every flag and lists at most ten examples", () => {
    const base = parseLegistarEvents(LEGISTAR).meetings[0]!;
    const many = Array.from({ length: 12 }, (_, i) => ({
      ...base,
      vendorEventId: String(i),
      meetingDate: "2199-09-09",
    }));
    const out = checkMeetingDates(
      [
        base,
        ...many,
        { ...base, vendorEventId: "t", meetingDate: "2103-05-09", title: "Agenda 05/09/2013" },
      ],
      now,
    );
    expect(Object.keys(out.counts)).toEqual([...MEETING_DATE_FLAGS]);
    expect(out.counts).toEqual({ title_date: 1, before_2000: 0, over_3_years: 12 });
    expect(out.examples).toHaveLength(10);
    expect(out.examples[0]).toEqual({
      vendorEventId: "0",
      flag: "over_3_years",
      listed: "2199-09-09",
      kept: "2199-09-09",
    });
    expect(out.meetings[0]).toBe(base);
    expect(out.meetings.at(-1)!.meetingDate).toBe("2013-05-09");
  });

  it("stays fast on a hostile title", () => {
    // Titles are scanned to 500 characters; dense near-matches within them, and a huge input.
    const dense = ["1/1/".repeat(125), "May ".repeat(125), "2026-1".repeat(83)];
    const t = Date.now();
    for (let i = 0; i < 200; i++) for (const d of dense) titleDates(d);
    checkMeetingDate(meeting("2199-01-01", "1/1/".repeat(50_000)), now);
    expect(Date.now() - t).toBeLessThan(500);
  });
});

describe("vendor placeholders", () => {
  const now = new Date("2026-11-27T10:00:00Z");
  const m = (
    meetingDate: string,
    title: string | null,
    files: { agendaUrl?: string; minutesUrl?: string; videoUrl?: string } = {},
  ) => ({ meetingDate, title, agendaUrl: null, minutesUrl: null, videoUrl: null, ...files });
  const agenda = { agendaUrl: "https://x.gov/AgendaCenter/ViewFile/Agenda/_07022092-49" };

  it("drops holding-entry titles, whatever the date (rows seen in D1 2026-11-27)", () => {
    for (const [date, title] of [
      ["2030-12-30", "Future Agenda Items"],
      ["2035-02-23", "Pending Agenda Items"],
      ["2026-12-01", "  upcoming  agenda items "],
      ["2036-03-27", "Rejected and Abandoned Items"],
      ["2075-10-01", "Dashboard Organizational Agenda -- PLANNING ONLY"],
      ["2026-12-31", "BOC Agenda Items (Date to be Determined)"],
      ["2026-12-01", "Future Agenda Item"],
      ["2026-12-01", "FUTURE AGENDA ITEMS:"],
    ] as const) {
      expect(isPlaceholderMeeting(m(date, title), now)).toBe(true);
    }
    // Whole holding titles decide even with a file (a list of parked items is not a meeting).
    expect(isPlaceholderMeeting(m("2026-12-01", "Pending Agenda Items", agenda), now)).toBe(true);
  });

  it("drops a holding-entry ending only when nothing is attached", () => {
    const title = "Comprehensive Plan Committee (Planning Only)";
    expect(isPlaceholderMeeting(m("2026-12-01", title), now)).toBe(true);
    expect(isPlaceholderMeeting(m("2026-12-01", title, agenda), now)).toBe(false);
    expect(
      isPlaceholderMeeting(
        m("2026-12-31", "BOC Agenda Items (Date to be Determined)", agenda),
        now,
      ),
    ).toBe(false);
  });

  it("keeps real meetings whose titles only mention agenda items or planning", () => {
    for (const title of [
      "Planning Commission - Cancelled - No Agenda Items",
      "Planning Board CANCELLED, no agenda items, minutes to be approved at a later meeting",
      "Board of Zoning Appeals-CANCELLED, no agenda items",
      "Steering Committee (Comprehensive Plan Parking Lot Items)",
      "Future Land Use Agenda Items Workshop",
      "Planning Only Workshop",
      "This meeting is cancelled. New date to be determined.",
      "One Time Event",
      "Full Board One Time Event",
      null,
    ]) {
      expect(isPlaceholderMeeting(m("2026-12-01", title), now)).toBe(false);
    }
  });

  it("drops a sentinel date more than ten years out only when nothing is attached", () => {
    expect(PLACEHOLDER_YEARS_AHEAD).toBe(10);
    // Contra Costa's Legistar 2099 / 2100 / 2199, CivicClerk's 2099-12-25, an Ethics Board 2050.
    for (const d of ["2099-09-09", "2100-10-10", "2199-09-09", "2099-12-25", "2050-09-24"]) {
      expect(isPlaceholderMeeting(m(d, "Other Committee Meeting"), now)).toBe(true);
      expect(isPlaceholderMeeting(m(d, null), now)).toBe(true);
    }
    expect(isPlaceholderMeeting(m("2036-11-27", null), now)).toBe(false); // exactly ten years
    expect(isPlaceholderMeeting(m("2036-11-28", null), now)).toBe(true);
    // A 2092 Historical Commission agenda with files is a real meeting with a mistyped date.
    expect(isPlaceholderMeeting(m("2092-07-02", "Historical Commission", agenda), now)).toBe(false);
    expect(
      isPlaceholderMeeting(m("2199-01-01", null, { videoUrl: "https://youtu.be/x" }), now),
    ).toBe(false);
    // Three to ten years out with no files: kept and flagged (Winter Park's 2030 pension board).
    expect(isPlaceholderMeeting(m("2030-02-07", "Pension Board Regular Meeting"), now)).toBe(false);
    // Past or near dates never count, however empty.
    expect(isPlaceholderMeeting(m("1894-07-09", null), now)).toBe(false);
  });

  it("drops CivicClerk's default name only when it is empty and over three years out", () => {
    expect(isPlaceholderMeeting(m("2030-01-01", "One Time Event"), now)).toBe(true);
    expect(isPlaceholderMeeting(m("2030-05-22", "one time event"), now)).toBe(true);
    expect(isPlaceholderMeeting(m("2029-11-27", "One Time Event"), now)).toBe(false);
    expect(isPlaceholderMeeting(m("2030-01-01", "One Time Event", agenda), now)).toBe(false);
  });

  it("decides on the corrected date, and leaves placeholders out of the date flags", () => {
    const base = parseLegistarEvents(LEGISTAR).meetings[0]!;
    const empty = { ...base, agendaUrl: null, minutesUrl: null, videoUrl: null };
    const out = checkMeetingDates(
      [
        base,
        { ...empty, vendorEventId: "s", meetingDate: "2199-09-09", title: null },
        { ...empty, vendorEventId: "f", meetingDate: "2030-12-30", title: "Future Agenda Items" },
        // Taunton-style typo: corrected to 2013 from the title, so not a sentinel.
        { ...empty, vendorEventId: "t", meetingDate: "2103-05-09", title: "Agenda 05/09/2013" },
        {
          ...empty,
          vendorEventId: "k",
          meetingDate: "2092-07-02",
          title: null,
          agendaUrl: "https://x.gov/a.pdf",
        },
      ],
      now,
    );
    expect(out.meetings.map((x) => x.vendorEventId)).toEqual([base.vendorEventId, "t", "k"]);
    expect(out.placeholders).toBe(2);
    expect(out.placeholderExamples).toEqual([
      { vendorEventId: "s", title: null, listed: "2199-09-09" },
      { vendorEventId: "f", title: "Future Agenda Items", listed: "2030-12-30" },
    ]);
    expect(out.counts).toEqual({ title_date: 1, before_2000: 0, over_3_years: 1 });
    expect(checkMeetingDates([], now)).toMatchObject({ placeholders: 0, placeholderExamples: [] });
  });

  it("stays fast on a hostile title", () => {
    const t = Date.now();
    for (let i = 0; i < 200; i++) {
      isPlaceholderMeeting(m("2026-12-01", "- planning ".repeat(60)), now);
      isPlaceholderMeeting(m("2026-12-01", "agenda items (date to be ".repeat(25)), now);
    }
    isPlaceholderMeeting(m("2026-12-01", "-".repeat(100_000)), now);
    expect(Date.now() - t).toBeLessThan(500);
  });
});

describe("parseMeetingPost", () => {
  it("accepts a response or a failure, and refuses the rest", () => {
    expect(
      parseMeetingPost({ meeting_source_id: 1, url: "https://x", body: "[]", content_type: "j" }),
    ).toMatchObject({ ok: true, kind: "response" });
    expect(
      parseMeetingPost({ meeting_source_id: 1, url: "https://x", failure: "http_404" }),
    ).toMatchObject({ ok: true, kind: "failure" });
    expect(parseMeetingPost({ meeting_source_id: 0, url: "https://x", body: "" }).ok).toBe(false);
    expect(parseMeetingPost({ meeting_source_id: 1, body: "" }).ok).toBe(false);
    expect(parseMeetingPost({ meeting_source_id: 1, url: "https://x" }).ok).toBe(false);
    expect(parseMeetingPost([]).ok).toBe(false);
  });
});

// ── D1 ─────────────────────────────────────────────────────────────────────────────────────

async function seeded() {
  const { db, sqlite } = await migratedD1();
  seedGovernments(sqlite, [
    { id: "1", name: "City of Seattle", status: "found" },
    { id: "2", name: "City of Carpinteria", status: "found" },
    { id: "3", name: "City of Ankeny", status: "found" },
    { id: "4", name: "Polk County", status: "found" },
    { id: "5", name: "Town of Polk", status: "found" },
  ]);
  const site = (gid: string, cid: number, url: string) => {
    sqlite
      .prepare(
        `INSERT INTO website_candidates (id, government_id, url, source, found_at, verdict)
         VALUES (?, ?, ?, 'manual', '2026-10-01', 'accepted')`,
      )
      .all(cid, gid, url);
    sqlite
      .prepare(
        `UPDATE government_websites SET website_url = ?, candidate_id = ? WHERE government_id = ?`,
      )
      .all(url, cid, gid);
  };
  site("1", 11, "https://www.seattle.gov/");
  site("2", 22, "https://carpinteriaca.gov/");
  site("3", 33, "https://www.ankenyiowa.gov/");
  site("4", 44, "https://www.polk.gov/");
  site("5", 55, "https://townofpolk.gov/");
  sqlite
    .prepare(
      `INSERT INTO website_candidates (id, government_id, url, source, found_at, verdict)
       VALUES (34, '3', 'https://old.ankeny.example/', 'manual', '2026-01-01', 'rejected'),
              (35, '3', 'https://ankenyiowa.gov/', 'manual', '2026-11-01', 'accepted')`,
    )
    .all();
  let n = 100;
  const loc = (gid: string, cid: number, url: string, verdict = "confirmed") =>
    sqlite
      .prepare(
        `INSERT INTO essential_locations (id, government_id, website_candidate_id, category, url,
                                          host_kind, method, verdict, found_at)
         VALUES (?, ?, ?, 'meetings', ?, 'vendor', 'vendor_link', ?, '2026-10-01')`,
      )
      .all(++n, gid, cid, url, verdict);
  loc("1", 11, "https://seattle.legistar.com/Calendar.aspx"); // 101
  loc("1", 11, "https://seattle.legistar.com/Calendar.aspx?view=2"); // 102 same tenant: one source
  loc("2", 22, "https://carpinteriaca.portal.civicclerk.com/"); // 103
  loc("3", 33, "https://www.ankenyiowa.gov/AgendaCenter"); // 104
  loc("3", 33, "https://www.ankenyiowa.gov/government/agendas"); // 105 the city's own page
  loc("3", 33, "https://ankeny.legistar.com/", "rejected"); // 106
  loc("3", 34, "https://old.legistar.com/"); // 107 not the current website
  loc("1", 11, "https://seattle.portal.civicclerk.com/", "pending"); // 108 unverified guess
  loc("4", 44, "https://polk.legistar.com/"); // 109 the county's Legistar ...
  loc("5", 55, "https://polk.legistar.com/Calendar.aspx"); // 110 ... which the town links too
  loc("5", 55, "https://www.polk.gov/AgendaCenter/Town-of-Polk-7"); // 111 the county's AgendaCenter
  loc("4", 44, "https://polk.gov/AgendaCenter"); // 112 ... which is the county's own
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

const legistarUrl = "https://webapi.legistar.com/v1/seattle/events?$top=1000";

describe("migration 0020", () => {
  it("creates both tables with their unique keys", async () => {
    const { sqlite } = await seeded();
    const cols = (t: string) =>
      (sqlite.prepare(`PRAGMA table_info(${t})`).all() as { name: string }[]).map((c) => c.name);
    expect(cols("meeting_sources")).toEqual(
      expect.arrayContaining([
        "government_id",
        "website_candidate_id",
        "essential_location_id",
        "platform",
        "tenant",
      ]),
    );
    expect(cols("meetings")).toEqual(
      expect.arrayContaining([
        "meeting_date",
        "meeting_time",
        "agenda_url",
        "minutes_url",
        "snapshot_id",
      ]),
    );
  });
});

describe("refreshMeetingSources / listMeetingSources", () => {
  it("adds one source per government, platform and tenant, from current confirmed locations", async () => {
    const { db, sqlite } = await seeded();
    const first = await refreshMeetingSources(db, { now: new Date("2026-11-25T00:00:00Z") });
    expect(first).toEqual({
      scanned: 9,
      changed: 6,
      noTenant: 1,
      unchecked: 0,
      offSite: 1,
      shared: 2,
      held: 0,
      holds: [],
      nextAfterId: null,
    });
    const again = await refreshMeetingSources(db);
    expect(again.changed).toBe(0);
    const sources = await listMeetingSources(db);
    expect(sources.map((s) => [s.government_id, s.platform, s.tenant])).toEqual([
      ["1", "legistar", "seattle"],
      ["2", "civicclerk", "carpinteriaca"],
      ["3", "agendacenter", "https://www.ankenyiowa.gov"],
      // The county's own AgendaCenter: the town's off-site link into it is no claim on it.
      ["4", "agendacenter", "https://polk.gov"],
    ]);
    expect(
      sqlite
        .prepare(`SELECT government_id, status FROM meeting_sources WHERE tenant = 'polk'`)
        .all(),
    ).toEqual([
      { government_id: "4", status: "shared" },
      { government_id: "5", status: "shared" },
    ]);
    expect((await listMeetingSources(db, { platform: "civicclerk" })).map((s) => s.tenant)).toEqual(
      ["carpinteriaca"],
    );
  });

  it("turns a wrapped platform link into a source, and counts it as a claim on the tenant", async () => {
    const { db, sqlite } = await seeded();
    const add = (id: number, gid: string, cid: number, url: string) =>
      sqlite
        .prepare(
          `INSERT INTO essential_locations (id, government_id, website_candidate_id, category, url,
                                            host_kind, method, verdict, found_at)
           VALUES (?, ?, ?, 'meetings', ?, 'own_site', 'crawl', 'confirmed', '2026-10-01')`,
        )
        .all(id, gid, cid, url);
    // Government 2's CivicPlus splash into its own CivicClerk portal (in place of 103).
    sqlite.prepare(`UPDATE essential_locations SET verdict = 'rejected' WHERE id = 103`).all();
    add(
      300,
      "2",
      22,
      "https://carpinteriaca.gov/?splash=https%3a%2f%2fcarpinteriaca.portal.civicclerk.com%2f&____isexternal=true",
    );
    // Government 1 names Polk's Legistar through a Proofpoint rewrite: Polk becomes three-way shared.
    add(301, "1", 11, "https://urldefense.com/v3/__https://polk.legistar.com/__;!!x$");
    // A hyphenated tenant two governments name, one through Proofpoint v2 ("-" spelled -2D).
    add(302, "2", 22, "https://pub-carp.escribemeetings.com/");
    add(
      303,
      "3",
      33,
      "https://urldefense.proofpoint.com/v2/url?u=https-3A__pub-2Dcarp.escribemeetings.com_&d=x",
    );
    await refreshMeetingSources(db);
    expect(
      sqlite
        .prepare(
          `SELECT government_id, platform, tenant, status, essential_location_id
           FROM meeting_sources WHERE government_id IN ('1', '2') AND platform <> 'escribe'
           ORDER BY government_id, platform`,
        )
        .all(),
    ).toEqual([
      {
        government_id: "1",
        platform: "legistar",
        tenant: "polk",
        status: "shared",
        essential_location_id: 301,
      },
      {
        government_id: "1",
        platform: "legistar",
        tenant: "seattle",
        status: "active",
        essential_location_id: 101,
      },
      {
        government_id: "2",
        platform: "civicclerk",
        tenant: "carpinteriaca",
        status: "active",
        essential_location_id: 300,
      },
    ]);
    expect(
      sqlite
        .prepare(`SELECT government_id, status FROM meeting_sources WHERE tenant = 'pub-carp'`)
        .all(),
    ).toEqual([
      { government_id: "2", status: "shared" },
      { government_id: "3", status: "shared" },
    ]);
  });

  it("finds the governments sharing a tenant whose name is long (D1 caps LIKE patterns at 50 bytes)", async () => {
    const { db, sqlite } = await seeded();
    const tenant = "thecountyofsomewherelongnamedclerkoffice-and-board"; // > 50 bytes as `%tenant.%`
    const ins = sqlite.prepare(
      `INSERT INTO essential_locations (id, government_id, website_candidate_id, category, url,
                                        host_kind, method, verdict, found_at)
       VALUES (?, ?, ?, 'meetings', ?, 'vendor', 'vendor_link', 'confirmed', '2026-10-01')`,
    );
    ins.all(201, "1", 11, `https://${tenant}.legistar.com/Calendar.aspx`);
    // The only other claimant is spelled in upper case: it must still be found (as LIKE did).
    ins.all(203, "3", 33, `https://${tenant.toUpperCase()}.Legistar.com/`);
    await refreshMeetingSources(db, { now: new Date("2026-11-25T00:00:00Z") });
    expect(
      sqlite
        .prepare(`SELECT government_id, status FROM meeting_sources WHERE tenant = ?`)
        .all(tenant),
    ).toEqual([
      { government_id: "1", status: "shared" },
      { government_id: "3", status: "shared" },
    ]);
  });

  it("pages by location id, and sees a shared tenant across pages", async () => {
    const { db } = await seeded();
    const pages = [];
    let afterId: number | null = 0;
    while (afterId !== null) {
      const r = await refreshMeetingSources(db, { afterId, limit: 2 });
      pages.push(r);
      afterId = r.nextAfterId;
    }
    expect(pages.map((p) => p.nextAfterId)).toEqual([102, 104, 109, 111, null]);
    expect(pages[2]).toMatchObject({ noTenant: 1, shared: 1 }); // 109 is shared before 110 is read
    expect(pages.reduce((t, p) => t + p.changed, 0)).toBe(6);
  });

  it("with since, reads only locations confirmed since then, and marks a newly shared tenant on every claimant", async () => {
    const { db, sqlite } = await seeded();
    await refreshMeetingSources(db);
    sqlite.prepare(`UPDATE essential_locations SET verified_at = '2026-12-01T00:00:00.000Z'`).all();
    // Before the chunk: confirmed, never refreshed. After it: government 3 names Seattle's Legistar.
    const add = (id: number, gid: string, cid: number, url: string, at: string) =>
      sqlite
        .prepare(
          `INSERT INTO essential_locations (id, government_id, website_candidate_id, category, url,
                                            host_kind, method, verdict, verified_at, found_at)
           VALUES (?, ?, ?, 'meetings', ?, 'vendor', 'vendor_link', 'confirmed', ?, '2026-12-01')`,
        )
        .all(id, gid, cid, url, at);
    add(400, "2", 22, "https://carp.escribemeetings.com/", "2026-12-21T07:59:59.000Z");
    add(401, "3", 33, "https://seattle.legistar.com/", "2026-12-21T08:00:00.000Z");
    const r = await refreshMeetingSources(db, { since: "2026-12-21T08:00:00.000Z" });
    // shared counts locations: 401 and government 1's two (101, 102).
    expect(r).toMatchObject({ scanned: 1, changed: 2, shared: 3, nextAfterId: null });
    expect(
      sqlite
        .prepare(
          `SELECT government_id, status FROM meeting_sources
           WHERE platform = 'legistar' AND tenant = 'seattle' ORDER BY government_id`,
        )
        .all(),
    ).toEqual([
      { government_id: "1", status: "shared" },
      { government_id: "3", status: "shared" },
    ]);
    expect(
      sqlite.prepare(`SELECT COUNT(*) AS n FROM meeting_sources WHERE platform = 'escribe'`).get(),
    ).toEqual({ n: 0 });
    await expect(refreshMeetingSources(db, { since: "yesterday" })).rejects.toThrow(/since/);
  });

  /** Adds a government with its website, and optionally one confirmed meetings location. */
  function addGov(
    sqlite: Awaited<ReturnType<typeof seeded>>["sqlite"],
    g: { id: string; name: string; type: string; site: string; loc?: string; verifiedAt?: string },
  ) {
    const cid = Number(g.id) * 10;
    sqlite
      .prepare(
        `INSERT INTO governments (id, name, gov_type, state, county_name, snapshot_id, population, updated_at)
         VALUES (?, ?, ?, 'FL', 'X', 1, 100, '2026-10-01')`,
      )
      .all(g.id, g.name, g.type);
    sqlite
      .prepare(
        `INSERT INTO website_candidates (id, government_id, url, source, found_at, verdict)
         VALUES (?, ?, ?, 'manual', '2026-10-01', 'accepted')`,
      )
      .all(cid, g.id, g.site);
    sqlite
      .prepare(
        `INSERT INTO government_websites (government_id, status, website_url, candidate_id, updated_at)
         VALUES (?, 'found', ?, ?, '2026-10-01')`,
      )
      .all(g.id, g.site, cid);
    if (g.loc !== undefined) addLoc(sqlite, cid, g.id, cid, g.loc, g.verifiedAt);
  }
  const addLoc = (
    sqlite: Awaited<ReturnType<typeof seeded>>["sqlite"],
    id: number,
    gid: string,
    cid: number,
    url: string,
    verifiedAt = "2026-12-01T00:00:00.000Z",
  ) =>
    sqlite
      .prepare(
        `INSERT INTO essential_locations (id, government_id, website_candidate_id, category, url,
                                          host_kind, method, verdict, verified_at, found_at)
         VALUES (?, ?, ?, 'meetings', ?, 'vendor', 'vendor_link', 'confirmed', ?, '2026-10-01')`,
      )
      .all(id, gid, cid, url, verifiedAt);
  const sourcesOf = (sqlite: Awaited<ReturnType<typeof seeded>>["sqlite"], gid: string) =>
    sqlite
      .prepare(`SELECT tenant, status FROM meeting_sources WHERE government_id = ? ORDER BY id`)
      .all(gid);

  it("holds a sole claimant whose website is a page on another government's AgendaCenter site", async () => {
    const { db, sqlite } = await seeded();
    addGov(sqlite, {
      id: "60",
      name: "COUNTY OF OAK",
      type: "county",
      site: "https://oakcounty.gov/",
    });
    addGov(sqlite, {
      id: "61",
      name: "TOWNSHIP OF ELM",
      type: "township",
      site: "https://www.oakcounty.gov/372/Elm-Township",
      loc: "https://www.oakcounty.gov/AgendaCenter",
    });
    // A homepage with a path, and a page on a host no other government has as its homepage.
    addGov(sqlite, {
      id: "62",
      name: "CITY OF ASH",
      type: "municipal",
      site: "https://www.ash.gov/1/Home",
      loc: "https://www.ash.gov/AgendaCenter",
    });
    addGov(sqlite, {
      id: "63",
      name: "CITY OF FIR",
      type: "municipal",
      site: "https://www.firtown.org/9/City-Hall",
      loc: "https://www.firtown.org/AgendaCenter",
    });
    const first = await refreshMeetingSources(db);
    expect(first.held).toBe(1);
    expect(first.holds).toEqual([
      {
        governmentId: "61",
        locationId: 610,
        platform: "agendacenter",
        tenant: "https://www.oakcounty.gov",
        reason: "subpage_of_other",
        otherGovernmentId: "60",
      },
    ]);
    const held = [{ tenant: "https://www.oakcounty.gov", status: "shared" }];
    expect(sourcesOf(sqlite, "61")).toEqual(held);
    expect(sourcesOf(sqlite, "62")).toMatchObject([{ status: "active" }]);
    expect(sourcesOf(sqlite, "63")).toMatchObject([{ status: "active" }]);
    // Held on a later full pass and a later `since` pass, with nothing written.
    expect((await refreshMeetingSources(db)).changed).toBe(0);
    expect((await refreshMeetingSources(db, { since: "2026-12-01" })).changed).toBe(0);
    expect(sourcesOf(sqlite, "61")).toEqual(held);
    // The county's website turns out to be elsewhere: the evidence is gone, and so is the hold.
    sqlite
      .prepare(
        `UPDATE government_websites SET website_url = 'https://oak.example/' WHERE government_id = '60'`,
      )
      .all();
    expect(await refreshMeetingSources(db)).toMatchObject({ held: 0, changed: 1 });
    expect(sourcesOf(sqlite, "61")).toMatchObject([{ status: "active" }]);
  });

  it("keeps a source hidden by hand hidden when a full pass finds the same evidence", async () => {
    const { db, sqlite } = await seeded();
    addGov(sqlite, {
      id: "70",
      name: "COUNTY OF LEE",
      type: "county",
      site: "https://lee.example/",
    });
    addGov(sqlite, {
      id: "71",
      name: "COUNTY OF CHARLOTTE",
      type: "county",
      site: "https://charlotte.example/",
      loc: "https://leecofl.portal.civicclerk.com/",
    });
    addGov(sqlite, {
      id: "72",
      name: "CITY OF ROWAN PARK",
      type: "municipal",
      site: "https://rowanpark.example/",
      loc: "https://rowanfl.legistar.com/",
    });
    addGov(sqlite, {
      id: "73",
      name: "CITY OF ROWAN",
      type: "municipal",
      site: "https://rowan.example/",
    });
    const first = await refreshMeetingSources(db);
    expect(first.holds).toMatchObject([
      { governmentId: "71", reason: "tenant_other", otherGovernmentId: "70" },
    ]);
    expect(sourcesOf(sqlite, "72")).toMatchObject([{ status: "active" }]);
    for (const opts of [{}, { since: "2026-12-01" }]) {
      expect((await refreshMeetingSources(db, opts)).changed).toBe(0);
      expect(sourcesOf(sqlite, "71")).toEqual([{ tenant: "leecofl", status: "shared" }]);
    }
    // The other government is dissolved: nothing names another owner any more.
    sqlite.prepare(`UPDATE governments SET is_active = 0 WHERE id = '70'`).all();
    await refreshMeetingSources(db);
    expect(sourcesOf(sqlite, "71")).toEqual([{ tenant: "leecofl", status: "active" }]);
  });

  it("records www and the bare host of an AgendaCenter as one source, under the first spelling", async () => {
    const { db, sqlite } = await seeded();
    await refreshMeetingSources(db);
    // Ankeny's site is recorded as www.ankenyiowa.gov; a later location names the bare host.
    addLoc(sqlite, 500, "3", 33, "https://ankenyiowa.gov/AgendaCenter");
    expect((await refreshMeetingSources(db)).changed).toBe(0);
    expect(sourcesOf(sqlite, "3")).toEqual([
      { tenant: "https://www.ankenyiowa.gov", status: "active" },
    ]);
    // Both spellings new, in one pass.
    addGov(sqlite, {
      id: "80",
      name: "CITY OF YEW",
      type: "municipal",
      site: "https://yew.gov/",
      loc: "https://yew.gov/AgendaCenter",
    });
    addLoc(sqlite, 801, "80", 800, "https://www.yew.gov/AgendaCenter");
    await refreshMeetingSources(db);
    expect(sourcesOf(sqlite, "80")).toEqual([{ tenant: "https://yew.gov", status: "active" }]);
  });

  it("leaves the newer row of a site already recorded twice as it is, so a hidden one stays hidden", async () => {
    const { db, sqlite } = await seeded();
    await refreshMeetingSources(db);
    sqlite
      .prepare(
        `INSERT INTO meeting_sources (government_id, website_candidate_id, essential_location_id,
                                      platform, tenant, portal_url, status, created_at)
         VALUES ('3', 33, 104, 'agendacenter', 'https://ankenyiowa.gov', 'x', 'shared', '2026-12-01')`,
      )
      .all();
    addLoc(sqlite, 500, "3", 33, "https://ankenyiowa.gov/AgendaCenter");
    expect((await refreshMeetingSources(db)).changed).toBe(0);
    expect(sourcesOf(sqlite, "3")).toEqual([
      { tenant: "https://www.ankenyiowa.gov", status: "active" },
      { tenant: "https://ankenyiowa.gov", status: "shared" },
    ]);
  });

  it("moves a source to the new website when layer 1 changes it", async () => {
    const { db, sqlite } = await seeded();
    await refreshMeetingSources(db);
    const before = (await listMeetingSources(db)).find((s) => s.government_id === "3")!;
    sqlite
      .prepare(
        `UPDATE government_websites SET candidate_id = 35, website_url = 'https://ankenyiowa.gov/'
         WHERE government_id = '3'`,
      )
      .all();
    expect((await listMeetingSources(db)).map((s) => s.government_id)).toEqual(["1", "2", "4"]);
    sqlite
      .prepare(
        `INSERT INTO essential_locations (id, government_id, website_candidate_id, category, url,
                                          host_kind, method, verdict, found_at)
         VALUES (200, '3', 35, 'meetings', 'https://www.ankenyiowa.gov/AgendaCenter', 'vendor',
                 'vendor_link', 'confirmed', '2026-11-02')`,
      )
      .all();
    expect((await refreshMeetingSources(db)).changed).toBe(1);
    const after = (await listMeetingSources(db)).find((s) => s.government_id === "3")!;
    expect(after.id).toBe(before.id);
    expect(
      sqlite
        .prepare(
          `SELECT website_candidate_id, essential_location_id FROM meeting_sources WHERE id = ?`,
        )
        .get(after.id),
    ).toEqual({ website_candidate_id: 35, essential_location_id: 200 });
  });

  it("moves to another confirmed location of the tenant when its own is rejected", async () => {
    const { db, sqlite } = await seeded();
    await refreshMeetingSources(db);
    sqlite.prepare(`UPDATE essential_locations SET verdict = 'rejected' WHERE id = 101`).all();
    expect((await refreshMeetingSources(db)).changed).toBe(1);
    const seattle = (await listMeetingSources(db)).find((m) => m.government_id === "1")!;
    expect(seattle.portal_url).toBe("https://seattle.legistar.com/Calendar.aspx?view=2");
  });

  it("stops listing a source whose location layer 2 later rejects", async () => {
    const { db, sqlite } = await seeded();
    await refreshMeetingSources(db);
    sqlite.prepare(`UPDATE essential_locations SET verdict = 'rejected' WHERE id = 104`).all();
    expect((await listMeetingSources(db)).map((s) => s.government_id)).toEqual(["1", "2", "4"]);
  });
});

describe("reshapeMeetings (stored answers, no new read)", () => {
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
  // Carpinteria's stored answer with one event filed under the catch-all "General", loaded, then
  // its row put back as the older parser left it (the category as the body).
  async function spoiled() {
    const s = await seeded();
    await refreshMeetingSources(s.db);
    const src = (await listMeetingSources(s.db)).find((m) => m.platform === "civicclerk")!;
    const answer = JSON.parse(CIVICCLERK) as { value: Record<string, unknown>[] };
    const general = answer.value.find((e) => e.id === 4817)!;
    Object.assign(general, {
      categoryName: "General",
      eventCategoryName: "General",
      eventName: "Coal Mines Trail Commission Meeting (Roslyn City Hall)",
    });
    const b = store();
    const read = await recordMeetingSnapshot(s.db, b.r2, {
      meetingSourceId: src.id,
      url: "https://carpinteriaca.api.civicclerk.com/v1/Events?$top=15",
      contentType: "application/json",
      body: JSON.stringify(answer),
    });
    const run = (sql: string, ...p: unknown[]) => s.sqlite.prepare(sql).all(...p);
    run(`UPDATE meetings SET body = 'General' WHERE vendor_event_id = '4817'`);
    const row = () =>
      run(`SELECT body, title, snapshot_id FROM meetings WHERE vendor_event_id = '4817'`)[0] as {
        body: string | null;
        title: string;
        snapshot_id: number;
      };
    return { ...s, b, read, run, row };
  }
  const opts = { platform: "civicclerk" as const, afterId: 0, limit: 200 };

  it("dry run: counts what today's parse of each row's own answer changes, writes nothing", async () => {
    const t = await spoiled();
    const r = await reshapeMeetings(t.db, t.b.r2, { ...opts, dryRun: true });
    expect(r).toMatchObject({
      scanned: 6,
      changed: 1,
      bodyChanged: 1,
      titleChanged: 0,
      written: 0,
    });
    expect(r.samples.map((c) => [c.before.body, c.after.body])).toEqual([
      ["General", "Coal Mines Trail Commission"],
    ]);
    expect(t.row().body).toBe("General");
  });

  it("applies it with the same snapshot, logs the page apart from loads, then has nothing to do", async () => {
    const t = await spoiled();
    t.run(`INSERT INTO agenda_items (meeting_id, government_id, platform, vendor_item_id, title,
             name_screen, snapshot_id, first_seen_at, updated_at)
           SELECT id, government_id, platform, 'x', 'Approve the budget', 'names-v3', snapshot_id,
             'x', 'x' FROM meetings`);
    const r = await reshapeMeetings(t.db, t.b.r2, { ...opts, dryRun: false });
    expect(r).toMatchObject({ changed: 1, written: 1 });
    // The case rule reads the body, so the item waits for the name screen again.
    expect(
      t.run(
        `SELECT m.body b FROM agenda_items i JOIN meetings m ON m.id = i.meeting_id
         WHERE i.name_screen IS NULL`,
      ),
    ).toEqual([{ b: "Coal Mines Trail Commission" }]);
    expect(t.row()).toMatchObject({
      body: "Coal Mines Trail Commission",
      snapshot_id: t.read.snapshotId,
    });
    expect(t.run(`SELECT flow, method FROM flow_runs WHERE flow = 'meetings_reshape'`)).toEqual([
      { flow: "meetings_reshape", method: "reshape" },
    ]);
    const again = await reshapeMeetings(t.db, t.b.r2, { ...opts, dryRun: false });
    expect(again).toMatchObject({ changed: 0, written: 0 });
    // Other platforms' meetings are not this pass's.
    const legistar = await reshapeMeetings(t.db, t.b.r2, {
      ...opts,
      platform: "legistar",
      dryRun: true,
    });
    expect(legistar.scanned).toBe(0);
  });

  it("never overwrites a row a load changed between its read and its write", async () => {
    const t = await spoiled();
    // A load lands after the page read the row: the guarded write must leave the newer row.
    const db = new Proxy(t.db, {
      get(target, key, recv) {
        if (key === "batch")
          return (stmts: D1PreparedStatement[]) => {
            t.run(`UPDATE meetings SET body = 'Trail Commission' WHERE vendor_event_id = '4817'`);
            return target.batch(stmts);
          };
        return Reflect.get(target, key, recv) as unknown;
      },
    });
    const r = await reshapeMeetings(db, t.b.r2, { ...opts, dryRun: false });
    expect(r).toMatchObject({ changed: 1, written: 0 });
    expect(t.row().body).toBe("Trail Commission");
  });

  it("counts a missing answer as unreadable and changes nothing", async () => {
    const t = await spoiled();
    t.b.objects.clear();
    const r = await reshapeMeetings(t.db, t.b.r2, { ...opts, dryRun: false });
    expect(r).toMatchObject({ unreadable: 6, changed: 0, written: 0 });
    expect(t.row().body).toBe("General");
  });

  it("pages by meeting id and caps the page", async () => {
    const t = await spoiled();
    const first = await reshapeMeetings(t.db, t.b.r2, { ...opts, limit: 4, dryRun: true });
    expect(first.scanned).toBe(4);
    expect(first.nextAfterId).not.toBeNull();
    const rest = await reshapeMeetings(t.db, t.b.r2, {
      ...opts,
      afterId: first.nextAfterId!,
      limit: 4,
      dryRun: true,
    });
    expect(rest).toMatchObject({ scanned: 2, nextAfterId: null });
    expect(first.changed + rest.changed).toBe(1);
  });

  describe('field "cancelled"', () => {
    const flag = { ...opts, field: "cancelled" as const };
    // The flag put back as an older parser left it: 4816 is cancelled in the answer, 4817 is not.
    async function misflagged() {
      const t = await spoiled();
      t.run(`UPDATE meetings SET cancelled = (vendor_event_id = '4817')
             WHERE vendor_event_id IN ('4816', '4817')`);
      const flags = () =>
        t.run(`SELECT vendor_event_id id, cancelled c, body FROM meetings
               WHERE vendor_event_id IN ('4816', '4817') ORDER BY 1`) as {
          id: string;
          c: number;
          body: string | null;
        }[];
      return { ...t, flags };
    }

    it("dry run: counts flags to set and to clear, writes nothing", async () => {
      const t = await misflagged();
      const r = await reshapeMeetings(t.db, t.b.r2, { ...flag, dryRun: true });
      expect(r).toMatchObject({
        changed: 2,
        cancelledSet: 1,
        cancelledCleared: 1,
        bodyChanged: 0,
        written: 0,
      });
      expect(r.samples.map((c) => [c.before.cancelled, c.after.cancelled])).toContainEqual([
        false,
        true,
      ]);
      expect(t.flags().map((f) => f.c)).toEqual([0, 1]);
    });

    it("writes the flag alone; the default field never touches it", async () => {
      const t = await misflagged();
      const text = await reshapeMeetings(t.db, t.b.r2, { ...opts, dryRun: true });
      expect(text).toMatchObject({ changed: 1, bodyChanged: 1, cancelledSet: 0 });
      const r = await reshapeMeetings(t.db, t.b.r2, { ...flag, dryRun: false });
      expect(r).toMatchObject({ changed: 2, written: 2 });
      expect(t.flags().map((f) => f.c)).toEqual([1, 0]);
      expect(t.flags()[1]!.body).toBe("General");
      const again = await reshapeMeetings(t.db, t.b.r2, { ...flag, dryRun: false });
      expect(again.changed).toBe(0);
    });
  });
});

describe("the cancelled flag, read from the platform's own record (meeting-flags.ts)", () => {
  it("Legistar: a body that carries the cancellation", () => {
    const at = { EventDate: "2026-02-03T00:00:00" };
    const out = parseLegistarEvents(
      JSON.stringify([
        { ...at, EventId: 1, EventBodyName: "*Sample Committee - CANCELLED" },
        { ...at, EventId: 2, EventBodyName: "NOTICE OF MEETING CANCELLATION" },
        { ...at, EventId: 3, EventBodyName: "Sample Committee" },
      ]),
    );
    expect(out.meetings.map((m) => m.cancelled)).toEqual([true, true, false]);
  });

  it("CivicClerk: a spelling the first pattern missed, never a business item", () => {
    const event = (id: number, eventName: string) => ({
      id,
      eventName,
      startDateTime: "2026-02-03T18:00:00Z",
    });
    const out = parseCivicClerkEvents(
      JSON.stringify({
        value: [
          event(1, "Sample Board Cancelation Notice"),
          event(2, "Request for Cancellation of Taxes"),
          event(3, "Sample Board Cancelation Notice 1-6-26"),
        ],
      }),
      "samplest",
    );
    expect(out.meetings.map((m) => m.cancelled)).toEqual([true, false, false]);
  });

  it("AgendaCenter: a new spelling, held to the meeting's date, never a business item", () => {
    const row = (n: number, title: string) =>
      `<tr class="catAgendaRow"><p><a href="/AgendaCenter/ViewFile/Agenda/_11022026-${n}">${title}</a></p></tr>`;
    const page =
      '<a aria-controls="category-panel-7" href="#">Sample Board</a><span id="section7">' +
      row(1, "Sample Board Cancelation Notice") +
      row(2, "Request for Cancellation of Taxes") +
      row(3, "Sample Board CANCELLD October 5, 2026") +
      row(4, "Notice of Cancellation of Tax Board Meeting") +
      "</span>";
    const out = parseAgendaCenterPage(page, "https://x.gov");
    expect(out.meetings.map((m) => m.cancelled)).toEqual([true, false, false, true]);
  });

  it("eScribe: a meeting type in a new spelling flags the meeting and is no body", () => {
    const d = [
      { ID: "a", StartDate: "2026/01/05 18:00:00", MeetingType: "Sample Board - CANCELLD" },
    ];
    const [m] = parseEscribeMeetings(JSON.stringify({ d }), "pub-x").meetings;
    expect(m).toMatchObject({ cancelled: true, body: null });
  });

  it("eScribe: a cancellation notice among the documents, held to the meeting's date", () => {
    const event = (ID: string, Title: string) => ({
      ID,
      StartDate: "2026/01/05 18:00:00",
      MeetingName: "Sample Board",
      MeetingDocumentLink: [{ Type: "Other", Url: "/FileStream.ashx?DocumentId=1", Title }],
    });
    const out = parseEscribeMeetings(
      JSON.stringify({
        d: [
          event("a", "Notice of Cancellation"),
          event("b", "Cancellation Notice 01-12-2026"),
          event("c", "Staff report"),
        ],
      }),
      "pub-x",
    );
    expect(out.meetings.map((m) => m.cancelled)).toEqual([true, false, false]);
  });
});

describe("recordMeetingSnapshot", () => {
  async function withSources() {
    const s = await seeded();
    await refreshMeetingSources(s.db);
    const id = Object.fromEntries(
      (await listMeetingSources(s.db))
        .filter((m) => m.government_id !== "4")
        .map((m) => [m.platform, m.id]),
    ) as Record<"legistar" | "civicclerk" | "agendacenter", number>;
    return { ...s, id };
  }
  const runs = (sqlite: Awaited<ReturnType<typeof migratedD1>>["sqlite"]) =>
    sqlite
      .prepare(
        `SELECT status, failure_reason FROM flow_runs WHERE flow = 'meetings_load' ORDER BY id`,
      )
      .all() as { status: string; failure_reason: string | null }[];

  it("stores the response raw, then upserts its meetings", async () => {
    const { db, sqlite, id } = await withSources();
    const b = bucket();
    const now = new Date("2026-11-25T10:00:00Z");
    const r = await recordMeetingSnapshot(
      db,
      b.r2,
      {
        meetingSourceId: id.legistar,
        url: legistarUrl,
        contentType: "application/json",
        body: LEGISTAR,
      },
      now,
    );
    expect(r).toMatchObject({ outcome: "loaded", duplicate: false, inserted: 5, updated: 0 });
    expect(b.puts).toEqual(["sources/meetings_legistar/2026-11-25/seattle-100000.json"]);
    const snap = sqlite
      .prepare(`SELECT source, source_url FROM source_snapshots WHERE id = ?`)
      .get(r.snapshotId) as { source: string; source_url: string };
    expect(snap).toEqual({ source: "meetings_legistar", source_url: legistarUrl });
    const rows = sqlite
      .prepare(
        `SELECT government_id, platform, body, meeting_date, meeting_time, cancelled, snapshot_id
         FROM meetings WHERE vendor_event_id = '6763'`,
      )
      .all();
    expect(rows).toEqual([
      {
        government_id: "1",
        platform: "legistar",
        body: "Select Budget Committee",
        meeting_date: "2026-10-06",
        meeting_time: "13:00",
        cancelled: 0,
        snapshot_id: r.snapshotId,
      },
    ]);
    const src = sqlite
      .prepare(`SELECT status, last_outcome, last_fetched_at FROM meeting_sources WHERE id = ?`)
      .get(id.legistar);
    expect(src).toEqual({
      status: "active",
      last_outcome: "loaded",
      last_fetched_at: "2026-11-25T10:00:00.000Z",
    });
  });

  it("screens a meeting's items again when a read changes its name (the private-case rule)", async () => {
    const { db, sqlite, id } = await withSources();
    const load = (body: string) =>
      recordMeetingSnapshot(db, bucket().r2, {
        meetingSourceId: id.legistar,
        url: legistarUrl,
        contentType: "application/json",
        body,
      });
    await load(LEGISTAR);
    const events = JSON.parse(LEGISTAR) as Record<string, unknown>[];
    const [first, second] = sqlite
      .prepare("SELECT id, vendor_event_id v FROM meetings ORDER BY id LIMIT 2")
      .all() as { id: number; v: string }[];
    for (const m of [first!, second!])
      sqlite
        .prepare(
          `INSERT INTO agenda_items (meeting_id, government_id, platform, vendor_item_id, title,
             title_public, name_screen, snapshot_id, first_seen_at, updated_at)
           VALUES (?, '1', 'legistar', ?, 'Frayne, 12 Elm St', NULL, 'names-v3', 1, 'x', 'x')`,
        )
        .all(m.id, m.v);
    const renamed = events.find((e) => String(e.EventId) === first!.v)!;
    renamed.EventBodyName = "Code Enforcement Board";
    await load(JSON.stringify(events));
    expect(
      sqlite.prepare("SELECT title_public t FROM agenda_items ORDER BY meeting_id").all(),
    ).toEqual([{ t: "[case title withheld]" }, { t: null }]);
  });

  it("is idempotent, and moves only changed rows to the new snapshot", async () => {
    const { db, sqlite, id } = await withSources();
    const input = {
      meetingSourceId: id.legistar,
      url: legistarUrl,
      contentType: "application/json",
    };
    const first = await recordMeetingSnapshot(db, bucket().r2, { ...input, body: LEGISTAR });
    const same = await recordMeetingSnapshot(db, bucket().r2, { ...input, body: LEGISTAR });
    expect(same).toMatchObject({ duplicate: true, inserted: 0, updated: 0, unchanged: 5 });

    const events = JSON.parse(LEGISTAR) as Record<string, unknown>[];
    events[0]!.EventMinutesFile = "https://legistar2.granicus.com/seattle/minutes.pdf";
    const changed = await recordMeetingSnapshot(db, bucket().r2, {
      ...input,
      body: JSON.stringify(events),
    });
    expect(changed).toMatchObject({ duplicate: false, inserted: 0, updated: 1, unchanged: 4 });
    const bySnapshot = sqlite
      .prepare(
        `SELECT snapshot_id, COUNT(*) n FROM meetings GROUP BY snapshot_id ORDER BY snapshot_id`,
      )
      .all();
    expect(bySnapshot).toEqual([
      { snapshot_id: first.snapshotId, n: 4 },
      { snapshot_id: changed.snapshotId, n: 1 },
    ]);
  });

  it("loads CivicClerk and AgendaCenter responses for their own sources", async () => {
    const { db, sqlite, id } = await withSources();
    const cc = await recordMeetingSnapshot(db, bucket().r2, {
      meetingSourceId: id.civicclerk,
      url: "https://carpinteriaca.api.civicclerk.com/v1/Events?$top=15",
      contentType: "application/json",
      body: CIVICCLERK,
    });
    expect(cc).toMatchObject({ inserted: 6 });
    expect(cc.nextUrl).toContain("$skiptoken");
    const ac = await recordMeetingSnapshot(db, bucket().r2, {
      meetingSourceId: id.agendacenter,
      url: "https://www.ankenyiowa.gov/AgendaCenter",
      contentType: "text/html",
      body: AC_FRAGMENT,
    });
    expect(ac).toMatchObject({ inserted: 5 });
    const govs = sqlite
      .prepare(`SELECT government_id, COUNT(*) n FROM meetings GROUP BY government_id`)
      .all();
    expect(govs).toEqual([
      { government_id: "2", n: 6 },
      { government_id: "3", n: 5 },
    ]);
  });

  it("corrects an out-of-range date from the title and flags the rest in the flow run", async () => {
    const { db, sqlite, id } = await withSources();
    const now = new Date("2026-11-25T10:00:00Z");
    // Ankeny's 6-27-2024 agenda, its file URL mistyped the way Taunton's was (_MMDD2204).
    const ac = await recordMeetingSnapshot(
      db,
      bucket().r2,
      {
        meetingSourceId: id.agendacenter,
        url: "https://www.ankenyiowa.gov/AgendaCenter",
        contentType: "text/html",
        body: AC_FRAGMENT.replaceAll("_06272024-39", "_06272204-39"),
      },
      now,
    );
    expect(ac).toMatchObject({
      inserted: 5,
      dateFlags: { title_date: 1, before_2000: 0, over_3_years: 0 },
    });
    expect(
      sqlite.prepare(`SELECT meeting_date FROM meetings WHERE vendor_event_id = '39'`).get(),
    ).toEqual({ meeting_date: "2024-06-27" });

    const events = JSON.parse(LEGISTAR) as Record<string, unknown>[];
    events[0]!.EventDate = "2199-09-09T00:00:00";
    const lg = await recordMeetingSnapshot(
      db,
      bucket().r2,
      {
        meetingSourceId: id.legistar,
        url: legistarUrl,
        contentType: "application/json",
        body: JSON.stringify(events),
      },
      now,
    );
    expect(lg).toMatchObject({
      inserted: 5,
      dateFlags: { title_date: 0, before_2000: 0, over_3_years: 1 },
    });
    // Kept as the platform lists it: flagged, not dropped.
    expect(
      sqlite.prepare(`SELECT COUNT(*) n FROM meetings WHERE meeting_date = '2199-09-09'`).get(),
    ).toEqual({ n: 1 });
    const details = (
      sqlite
        .prepare(`SELECT detail FROM flow_runs WHERE flow = 'meetings_load' ORDER BY id`)
        .all() as { detail: string }[]
    ).map((r) => JSON.parse(r.detail) as Record<string, unknown>);
    expect(details[0]).toMatchObject({
      dateFlags: { title_date: 1 },
      dateFlagged: [
        { vendorEventId: "39", flag: "title_date", listed: "2204-06-27", kept: "2024-06-27" },
      ],
    });
    expect(details[1]).toMatchObject({
      dateFlagged: [{ flag: "over_3_years", listed: "2199-09-09", kept: "2199-09-09" }],
    });
  });

  it("leaves the flow run unchanged when no date is flagged", async () => {
    const { db, sqlite, id } = await withSources();
    const r = await recordMeetingSnapshot(
      db,
      bucket().r2,
      {
        meetingSourceId: id.legistar,
        url: legistarUrl,
        contentType: "application/json",
        body: LEGISTAR,
      },
      new Date("2026-11-25T10:00:00Z"),
    );
    expect(r.dateFlags).toEqual({ title_date: 0, before_2000: 0, over_3_years: 0 });
    const run = sqlite
      .prepare(`SELECT detail FROM flow_runs WHERE flow = 'meetings_load'`)
      .get() as { detail: string };
    expect(JSON.parse(run.detail)).not.toHaveProperty("dateFlags");
    expect(JSON.parse(run.detail)).not.toHaveProperty("placeholders");
    expect(r.placeholders).toBe(0);
  });

  it("stores no placeholder, and counts the ones it left out in the flow run", async () => {
    const { db, sqlite, id } = await withSources();
    const events = JSON.parse(LEGISTAR) as Record<string, unknown>[];
    // Contra Costa's 2199-09-09 entry: no files. A filed agenda dated 2199 stays (flagged).
    Object.assign(events[1]!, {
      EventDate: "2199-09-09T00:00:00",
      EventAgendaFile: null,
      EventMinutesFile: null,
      EventVideoPath: null,
    });
    events[0]!.EventDate = "2199-09-09T00:00:00";
    const r = await recordMeetingSnapshot(
      db,
      bucket().r2,
      {
        meetingSourceId: id.legistar,
        url: legistarUrl,
        contentType: "application/json",
        body: JSON.stringify(events),
      },
      new Date("2026-11-25T10:00:00Z"),
    );
    expect(r).toMatchObject({
      inserted: 4,
      placeholders: 1,
      dateFlags: { title_date: 0, before_2000: 0, over_3_years: 1 },
    });
    expect(
      sqlite
        .prepare(`SELECT vendor_event_id FROM meetings WHERE meeting_date = '2199-09-09'`)
        .all(),
    ).toEqual([{ vendor_event_id: String(events[0]!.EventId) }]);
    const run = sqlite
      .prepare(`SELECT detail FROM flow_runs WHERE flow = 'meetings_load'`)
      .get() as { detail: string };
    expect(JSON.parse(run.detail)).toMatchObject({
      meetings: 4,
      placeholders: 1,
      placeholderExamples: [
        { vendorEventId: String(events[1]!.EventId), title: null, listed: "2199-09-09" },
      ],
    });
  });

  it("removes a placeholder stored before the check existed, keeping a filed or referenced row", async () => {
    const { db, sqlite, id } = await withSources();
    const events = JSON.parse(LEGISTAR) as Record<string, unknown>[];
    for (const e of events)
      Object.assign(e, { EventAgendaFile: null, EventMinutesFile: null, EventVideoPath: null });
    Object.assign(events[0]!, { EventDate: "2199-09-09T00:00:00" });
    Object.assign(events[1]!, { EventDate: "2100-10-10T00:00:00" });
    const first = events[0]!.EventId as number;
    const second = events[1]!.EventId as number;
    // Stored by an older loader, which kept the placeholders.
    const gov = (
      sqlite
        .prepare(`SELECT government_id g FROM meeting_sources WHERE id = ?`)
        .get(id.legistar) as { g: string }
    ).g;
    sqlite.exec(
      `INSERT INTO source_snapshots (source, source_url, r2_key, sha256, bytes, fetched_at)
       VALUES ('t', 'u', 'old-load-key', 's', 1, '2026-11-26')`,
    );
    const snapshotId = (
      sqlite.prepare(`SELECT MAX(id) n FROM source_snapshots`).get() as { n: number }
    ).n;
    for (const [vendorId, date] of [
      [first, "2199-09-09"],
      [second, "2100-10-10"],
    ] as const) {
      sqlite.exec(
        `INSERT INTO meetings (meeting_source_id, government_id, platform, vendor_event_id,
           meeting_date, snapshot_id, first_seen_at, updated_at)
         VALUES (${id.legistar}, '${gov}', 'legistar', '${vendorId}', '${date}', ${snapshotId},
                 '2026-11-26', '2026-11-26')`,
      );
    }
    const keptId = (
      sqlite.prepare(`SELECT id FROM meetings WHERE vendor_event_id = ?`).get(String(second)) as {
        id: number;
      }
    ).id;
    sqlite.exec(
      `INSERT INTO meeting_checks (sample, meeting_id, checked_url, verdict, checked_by, checked_at)
       VALUES ('s', ${keptId}, 'https://x.gov', 'correct', 't', '2026-12-01')`,
    );
    const r = await recordMeetingSnapshot(
      db,
      bucket().r2,
      {
        meetingSourceId: id.legistar,
        url: legistarUrl,
        contentType: "application/json",
        body: JSON.stringify(events),
      },
      new Date("2026-12-14T10:00:00Z"),
    );
    expect(r.placeholders).toBe(2);
    const left = sqlite
      .prepare(`SELECT vendor_event_id v FROM meetings WHERE meeting_date >= '2100-01-01'`)
      .all();
    // The unreferenced 2199 row is gone; the hand-checked 2100 row stays.
    expect(left).toEqual([{ v: String(second) }]);
  });

  it("refuses a response from another tenant or an unknown source, writing nothing", async () => {
    const { db, sqlite, id } = await withSources();
    const b = bucket();
    await expect(
      recordMeetingSnapshot(db, b.r2, {
        meetingSourceId: id.legistar,
        url: "https://webapi.legistar.com/v1/harris/events",
        contentType: "application/json",
        body: LEGISTAR,
      }),
    ).rejects.toThrow(MeetingInputError);
    await expect(
      recordMeetingSnapshot(db, b.r2, {
        meetingSourceId: 99,
        url: legistarUrl,
        contentType: "application/json",
        body: LEGISTAR,
      }),
    ).rejects.toThrow(MeetingInputError);
    expect(b.puts).toEqual([]);
    expect(sqlite.prepare(`SELECT COUNT(*) n FROM meetings`).get()).toEqual({ n: 0 });
  });

  it("keeps an unparseable response raw and marks the source failing", async () => {
    const { db, sqlite, id } = await withSources();
    const b = bucket();
    const r = await recordMeetingSnapshot(db, b.r2, {
      meetingSourceId: id.legistar,
      url: legistarUrl,
      contentType: "text/html",
      body: "<html>maintenance</html>",
    });
    expect(r).toMatchObject({ outcome: "parse_failed", inserted: 0 });
    expect(b.puts).toHaveLength(1);
    expect(runs(sqlite)).toEqual([
      { status: "parse_failed", failure_reason: "response is not JSON" },
    ]);
    expect(
      sqlite.prepare(`SELECT status FROM meeting_sources WHERE id = ?`).get(id.legistar),
    ).toEqual({
      status: "failing",
    });
  });

  it("logs a fetch failure, and every outcome is in the vocabulary", async () => {
    const { db, sqlite, id } = await withSources();
    await recordMeetingFetchFailure(db, {
      meetingSourceId: id.civicclerk,
      url: "https://x",
      reason: "wall_403",
    });
    await expect(
      recordMeetingFetchFailure(db, {
        meetingSourceId: id.civicclerk,
        url: "https://x",
        reason: "bad reason!",
      }),
    ).rejects.toThrow(MeetingInputError);
    await recordMeetingSnapshot(db, bucket().r2, {
      meetingSourceId: id.legistar,
      url: legistarUrl,
      contentType: "application/json",
      body: LEGISTAR,
    });
    await recordMeetingSnapshot(db, bucket().r2, {
      meetingSourceId: id.agendacenter,
      url: "https://www.ankenyiowa.gov/AgendaCenter",
      contentType: "text/html",
      body: "<html></html>",
    });
    const statuses = runs(sqlite).map((r) => r.status);
    expect(new Set(statuses)).toEqual(new Set(MEETING_LOAD_OUTCOMES));
    const sourceStatuses = sqlite.prepare(`SELECT DISTINCT status FROM meeting_sources`).all() as {
      status: string;
    }[];
    for (const s of sourceStatuses) expect(MEETING_SOURCE_STATUSES).toContain(s.status);
  });
});

describe("review fixes", () => {
  it("does not read a cancellation out of a comment that only mentions one", () => {
    const out = parseLegistarEvents(
      JSON.stringify([
        {
          EventId: 1,
          EventDate: "2026-02-03T00:00:00",
          EventAgendaStatusName: "Final",
          EventComment: "Public hearing on cancellation of franchise agreement",
        },
        { EventId: 2, EventDate: "2026-02-03T00:00:00", EventComment: "Cancelled and Rescheduled" },
        { EventId: 3, EventDate: "2026-02-03T00:00:00", EventAgendaStatusName: "Canceled" },
        { EventId: 4, EventDate: "2026-02-03T00:00:00", EventComment: "Meeting Cancelled" },
        {
          EventId: 5,
          EventDate: "2026-02-03T00:00:00",
          EventComment: "This meeting has been canceled",
        },
        { EventId: 6, EventDate: "2026-02-03T00:00:00", EventComment: "Special Meeting" },
      ]),
    );
    expect(out.meetings.map((m) => m.cancelled)).toEqual([false, true, true, true, true, false]);
  });

  it("gives no time when CivicClerk sends eventDate alone", () => {
    const out = parseCivicClerkEvents(
      JSON.stringify({ value: [{ id: 1, eventDate: "2026-03-04T00:00:00Z" }] }),
      "t",
    );
    expect(out.meetings[0]).toMatchObject({ meetingDate: "2026-03-04", meetingTime: null });
  });

  it("pages Legistar by $skip only after a full page, and CivicClerk by its own nextLink", () => {
    const full = JSON.stringify(Array.from({ length: 1000 }, (_, i) => ({ EventId: i })));
    const next = nextListingUrl("legistar", "seattle", "2025-11-25", 0, full);
    expect(new URL(next!).searchParams.get("$skip")).toBe("1000");
    expect(nextListingUrl("legistar", "seattle", "2025-11-25", 0, LEGISTAR)).toBeNull();
    expect(nextListingUrl("legistar", "seattle", "2025-11-25", 0, "not json")).toBeNull();
    expect(nextListingUrl("civicclerk", "carpinteriaca", "2025-11-25", 0, CIVICCLERK)).toContain(
      "$skiptoken",
    );
    expect(nextListingUrl("agendacenter", "https://x.gov", "2025-11-25", 0, AC_PAGE)).toBeNull();
  });

  it("refuses to load a shared source", async () => {
    const { db, sqlite } = await seeded();
    await refreshMeetingSources(db);
    const { id } = sqlite
      .prepare(`SELECT id FROM meeting_sources WHERE government_id = '5' AND tenant = 'polk'`)
      .get() as { id: number };
    await expect(
      recordMeetingSnapshot(db, bucket().r2, {
        meetingSourceId: id,
        url: "https://webapi.legistar.com/v1/polk/events",
        contentType: "application/json",
        body: "[]",
      }),
    ).rejects.toThrow(/shared/);
  });
});

// ── Depth trial (ADR 0026, migration 0021) ──────────────────────────────────────────────────

describe("eScribe", () => {
  const base = "https://pub-hollister.escribemeetings.com";

  it("reads the tenant from the portal host", () => {
    expect(meetingTenant(`${base}/?Year=2026`)).toEqual({
      platform: "escribe",
      tenant: "pub-hollister",
    });
    expect(meetingTenant("https://www.escribemeetings.com/")).toBeNull();
    expect(meetingTenant("https://escribemeetings.com/")).toBeNull();
  });

  it("asks for a dated window by POST, and stores the window in the URL", () => {
    const url = meetingListingUrl("escribe", "pub-hollister", "2025-12-01");
    const u = new URL(url);
    expect(u.origin + u.pathname).toBe(`${base}/MeetingsCalendarView.aspx/GetCalendarMeetings`);
    expect(u.searchParams.get("calendarStartDate")).toBe("2025-12-01");
    expect(u.searchParams.get("calendarEndDate")).toBe(`${2025 + ESCRIBE_WINDOW_YEARS}-12-01`);
    expect(meetingFetchRequest("escribe", url)).toEqual({
      method: "POST",
      url: `${base}/MeetingsCalendarView.aspx/GetCalendarMeetings`,
      contentType: "application/json; charset=utf-8",
      body: JSON.stringify({
        calendarStartDate: "2025-12-01",
        calendarEndDate: `${2025 + ESCRIBE_WINDOW_YEARS}-12-01`,
      }),
    });
    const legistar = meetingListingUrl("legistar", "seattle", "2025-12-01");
    expect(meetingFetchRequest("legistar", legistar)).toEqual({ method: "GET", url: legistar });
    expect(urlMatchesTenant("escribe", "pub-hollister", url)).toBe(true);
    expect(
      urlMatchesTenant(
        "escribe",
        "pub-hollister",
        `${base}/MeetingsCalendarView.aspx/GetCalendarMeetings`,
      ),
    ).toBe(true);
    expect(urlMatchesTenant("escribe", "pub-gilroy", url)).toBe(false);
    expect(urlMatchesTenant("escribe", "pub-hollister", `${base}/FileStream.ashx`)).toBe(false);
    expect(urlMatchesTenant("escribe", "pub-hollister", url.replace("https", "http"))).toBe(false);
    expect(nextListingUrl("escribe", "pub-hollister", "2025-12-01", 0, ESCRIBE)).toBeNull();
  });

  it("reads date, local time, body, place, every document and the v1 links", () => {
    const { meetings, skipped } = parseEscribeMeetings(ESCRIBE, "pub-hollister");
    expect(skipped).toBe(0);
    expect(meetings).toHaveLength(5);
    const council = meetings[0]!;
    const id = "299bd710-dc57-43b6-94c0-0f7cf8755477";
    expect(council).toMatchObject({
      vendorEventId: id,
      body: "City Council Meeting",
      title: "City Council Meeting",
      meetingDate: "2026-08-03",
      meetingTime: "18:30",
      cancelled: false,
      // The agenda PDF, not the cover page listed before it.
      agendaUrl: `${base}/FileStream.ashx?DocumentId=22645`,
      minutesUrl: `${base}/FileStream.ashx?DocumentId=22784`,
      videoUrl: `${base}/Players/ISIStandAlonePlayer.aspx?Id=${id}`,
      // Meeting.aspx, not the calendar's MeetingsCalendarView.aspx/Meeting link (404, trial day 1).
      detailUrl: `${base}/Meeting.aspx?Id=${id}`,
      location: "City Council Chamber, City Hall",
      meetingType: null,
    });
    expect(council.documents.map((d) => [d.kind, d.format, d.label])).toEqual([
      ["agenda", "pdf", "Agenda Cover Page (PDF)"],
      ["agenda", "pdf", "Agenda (PDF)"],
      ["agenda", "html", "Agenda (HTML)"],
      ["minutes", "pdf", "Minutes (PDF)"],
      ["minutes", "html", "Minutes (HTML)"],
      ["video", "video", "Video"],
      ["other", "pdf", "Agenda en Espanol"],
    ]);
    const cancelled = meetings[1]!;
    expect(cancelled).toMatchObject({ title: "CANCELLED MEETING", body: null, cancelled: true });
    const special = meetings[2]!;
    expect(special.meetingType).toBe("special");
    expect(special.documents.filter((d) => d.kind === "packet")).toHaveLength(3);
  });

  it("keeps only the tenant's own document links, and skips undated or id-less rows", () => {
    const body = JSON.stringify({
      d: [
        {
          ID: "a",
          StartDate: "2026/01/05 18:00:00",
          MeetingName: "Council",
          MeetingDocumentLink: [
            { Type: "Agenda", Format: ".pdf", Url: "https://evil.example/x.pdf", Title: "x" },
            { Type: "Agenda", Format: ".pdf", Url: "javascript:alert(1)", Title: "y" },
            { Type: "Agenda", Format: ".pdf", Url: "/FileStream.ashx?DocumentId=1", Title: "z" },
            { Type: "Agenda", Format: ".pdf", Url: "/FileStream.ashx?DocumentId=1", Title: "dup" },
          ],
        },
        { ID: "b", StartDate: "2026/02/31 18:00:00" },
        { StartDate: "2026/01/05 18:00:00" },
        "junk",
      ],
    });
    const { meetings, skipped } = parseEscribeMeetings(body, "pub-x");
    expect(skipped).toBe(3);
    expect(meetings[0]!.documents).toEqual([
      {
        kind: "agenda",
        label: "z",
        url: "https://pub-x.escribemeetings.com/FileStream.ashx?DocumentId=1",
        format: "pdf",
      },
    ]);
    expect(() => parseEscribeMeetings("[]", "pub-x")).toThrow(MeetingParseError);
    expect(() => parseEscribeMeetings("<html>", "pub-x")).toThrow(MeetingParseError);
  });
});

describe("documents, type and place from every platform", () => {
  it("only emits kinds and types from the code-owned vocabularies", () => {
    const listings = [
      parseLegistarEvents(LEGISTAR),
      parseCivicClerkEvents(CIVICCLERK, "carpinteriaca"),
      parseAgendaCenterPage(AC_PAGE, "https://www.watsonville.gov"),
      parseAgendaCenterPage(AC_FRAGMENT, "https://www.ankenyiowa.gov"),
      parseEscribeMeetings(ESCRIBE, "pub-hollister"),
    ];
    const kinds = new Set<string>();
    for (const l of listings) {
      for (const m of l.meetings) {
        expect(m.meetingType === null || MEETING_TYPES.includes(m.meetingType)).toBe(true);
        expect(m.documents.length).toBeLessThanOrEqual(MAX_MEETING_DOCUMENTS);
        for (const d of m.documents) {
          kinds.add(d.kind);
          expect(d.url).toMatch(/^https?:\/\//);
        }
        // The v1 links are among the documents.
        for (const url of [m.agendaUrl, m.minutesUrl, m.videoUrl]) {
          if (url) expect(m.documents.map((d) => d.url)).toContain(url);
        }
      }
    }
    for (const k of kinds) expect(MEETING_DOCUMENT_KINDS).toContain(k);
    expect([...kinds].sort()).toEqual(["agenda", "minutes", "notice", "other", "packet", "video"]);
  });

  it("Legistar: agenda, minutes, place, and a type only from its words", () => {
    const m = parseLegistarEvents(LEGISTAR).meetings.find((x) => x.vendorEventId === "6763")!;
    expect(m.documents.map((d) => [d.kind, d.format])).toEqual([
      ["agenda", "pdf"],
      ["minutes", "pdf"],
    ]);
    expect(m.location).toBe("Council Chamber, City Hall 600 4th Avenue Seattle, WA 98104");
    expect(m.meetingType).toBe("hearing"); // "Public Hearing - Session I at 1 p.m.; ..."
    const briefing = parseLegistarEvents(LEGISTAR).meetings[0]!;
    expect(briefing.meetingType).toBeNull(); // "Council Briefing" names no type
  });

  it("CivicClerk: every published file by its type, plus the place", () => {
    const { meetings } = parseCivicClerkEvents(CIVICCLERK, "carpinteriaca");
    const tree = meetings.find((m) => m.vendorEventId === "4817")!;
    expect(tree.documents.map((d) => [d.kind, d.label])).toEqual([
      ["agenda", "Agenda"],
      ["packet", "Agenda Packet"],
      ["minutes", "Minutes"],
    ]);
    expect(tree.location).toMatch(/^Side Conference Room/);
    const planning = meetings.find((m) => m.vendorEventId === "1788")!;
    expect(planning.documents).toEqual([
      {
        kind: "packet",
        label: "Agenda Packet",
        url: "https://carpinteriaca.api.civicclerk.com/v1/Meetings/GetMeetingFileStream(fileId=2790,plainText=false)",
        format: "pdf",
      },
    ]);
    expect(planning.location).toBeNull();
    expect(planning.meetingType).toBe("regular");
    const cancelled = meetings.find((m) => m.vendorEventId === "4816")!;
    expect(cancelled.meetingType).toBe("special");
    expect(cancelled.documents.map((d) => d.kind)).toEqual(["notice"]);
  });

  it("names a type only from what the platform says", () => {
    expect(meetingTypeOf("City Council - Special Meeting")).toBe("special");
    expect(meetingTypeOf("Special Meeting of the Regular Council")).toBe("special");
    expect(meetingTypeOf("Budget Workshop")).toBe("work_session");
    expect(meetingTypeOf("Council Work Session")).toBe("work_session");
    expect(meetingTypeOf("Joint Study Session")).toBe("work_session");
    expect(meetingTypeOf("Public Hearing on the budget")).toBe("hearing");
    expect(meetingTypeOf("Hearing Examiner")).toBeNull();
    expect(meetingTypeOf("Planning Commission Regular Meeting")).toBe("regular");
    expect(meetingTypeOf("City Council", null, "")).toBeNull();
    expect(meetingTypeOf(null, "Regular Session")).toBe("regular");
    expect(meetingTypeOf("Council " + "x".repeat(400) + " special")).toBeNull(); // bounded scan
  });
});

describe("migration 0021", () => {
  it("adds four tables and leaves the existing ones as they were", async () => {
    const cols = (sqlite: Awaited<ReturnType<typeof migratedD1>>["sqlite"], t: string) =>
      sqlite.prepare(`PRAGMA table_info(${t})`).all();
    const before = await migratedD1({ through: "0020_meetings.sql" });
    // Through 0022 (0021's index fix), not the latest: later migrations add their own tables.
    const after = await migratedD1({ through: "0022_meetings_keys.sql" });
    for (const t of ["meetings", "meeting_sources", "essential_locations", "source_snapshots"]) {
      expect(cols(after.sqlite, t)).toEqual(cols(before.sqlite, t));
    }
    const tables = (s: typeof after.sqlite) =>
      (
        s.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name`).all() as {
          name: string;
        }[]
      ).map((r) => r.name);
    expect(tables(after.sqlite).filter((t) => !tables(before.sqlite).includes(t))).toEqual([
      "meeting_checks",
      "meeting_details",
      "meeting_documents",
      "page_meeting_extractions",
    ]);
  });
});

describe("loader writes details and documents", () => {
  async function legistarSource() {
    const s = await seeded();
    await refreshMeetingSources(s.db);
    const id = (await listMeetingSources(s.db, { platform: "legistar" }))[0]!.id;
    const post = (body: string, now: Date) =>
      recordMeetingSnapshot(
        s.db,
        bucket().r2,
        { meetingSourceId: id, url: legistarUrl, contentType: "application/json", body },
        now,
      );
    return { ...s, id, post };
  }

  it("writes one details row per meeting and one document row per link", async () => {
    const { sqlite, post } = await legistarSource();
    const t1 = new Date("2026-11-25T10:00:00Z");
    const r = await post(LEGISTAR, t1);
    expect(r).toMatchObject({ outcome: "loaded", documents: 6, loadedAt: t1.toISOString() });
    const details = sqlite
      .prepare(
        `SELECT m.vendor_event_id, d.meeting_type, d.last_seen_at, d.last_seen_snapshot_id,
                d.withdrawn_at
         FROM meeting_details d JOIN meetings m ON m.id = d.meeting_id ORDER BY m.vendor_event_id`,
      )
      .all();
    expect(details).toHaveLength(5);
    expect(details[0]).toEqual({
      vendor_event_id: "6763",
      meeting_type: "hearing",
      last_seen_at: t1.toISOString(),
      last_seen_snapshot_id: r.snapshotId,
      withdrawn_at: null,
    });
    const docs = sqlite
      .prepare(`SELECT kind, COUNT(*) n FROM meeting_documents WHERE snapshot_id = ? GROUP BY kind`)
      .all(r.snapshotId);
    expect(docs).toEqual([
      { kind: "agenda", n: 5 },
      { kind: "minutes", n: 1 },
    ]);
    const flow = sqlite
      .prepare(`SELECT detail FROM flow_runs WHERE flow = 'meetings_load' ORDER BY id DESC`)
      .get() as { detail: string };
    expect(JSON.parse(flow.detail)).toMatchObject({ documents: 6 });
  });

  it("re-posting writes no document and no details row, and a changed label moves to the new snapshot", async () => {
    const { sqlite, post } = await legistarSource();
    const first = await post(LEGISTAR, new Date("2026-11-25T10:00:00Z"));
    const t2 = new Date("2026-11-28T10:00:00Z");
    const again = await post(LEGISTAR, t2);
    expect(again).toMatchObject({ duplicate: true, documents: 0 });
    expect(sqlite.prepare(`SELECT DISTINCT last_seen_at FROM meeting_details`).all()).toEqual([
      { last_seen_at: "2026-11-25T10:00:00.000Z" },
    ]);
    expect(sqlite.prepare(`SELECT DISTINCT updated_at FROM meeting_details`).all()).toEqual([
      { updated_at: "2026-11-25T10:00:00.000Z" },
    ]);

    const events = JSON.parse(LEGISTAR) as Record<string, unknown>[];
    events[1]!.EventVideoPath = "https://seattlechannel.org/v/6763";
    const changed = await post(JSON.stringify(events), new Date("2026-11-29T10:00:00Z"));
    expect(changed).toMatchObject({ documents: 1, updated: 1 });
    expect(
      sqlite
        .prepare(
          `SELECT kind, snapshot_id FROM meeting_documents WHERE url LIKE '%seattlechannel%'`,
        )
        .all(),
    ).toEqual([{ kind: "video", snapshot_id: changed.snapshotId }]);
    expect(
      (
        sqlite
          .prepare(`SELECT COUNT(*) n FROM meeting_documents WHERE snapshot_id = ?`)
          .get(first.snapshotId) as { n: number }
      ).n,
    ).toBe(6);
  });

  it("writes nothing for a placeholder, and stays within D1's bound-parameter limit on a big page", async () => {
    const { sqlite, post } = await legistarSource();
    const big = Array.from({ length: 700 }, (_, i) => ({
      EventId: 10_000 + i,
      EventBodyName: "Council",
      EventDate: "2026-06-01T00:00:00",
      EventTime: "6:00 PM",
      EventAgendaFile: `https://legistar.granicus.com/x/${i}.pdf`,
      EventMinutesFile: `https://legistar.granicus.com/x/${i}-m.pdf`,
      EventLocation: "Hall",
    }));
    big.push({
      EventId: 1,
      EventBodyName: "Council",
      EventDate: "2199-09-09T00:00:00",
      EventTime: "",
      EventAgendaFile: "",
      EventMinutesFile: "",
      EventLocation: "",
    });
    const r = await post(JSON.stringify(big), new Date("2026-11-25T10:00:00Z"));
    expect(r).toMatchObject({ inserted: 700, placeholders: 1, documents: 1400 });
    expect(
      (sqlite.prepare(`SELECT COUNT(*) n FROM meeting_details`).get() as { n: number }).n,
    ).toBe(700);
  });
});

describe("withdrawn meetings", () => {
  async function loaded() {
    const s = await seeded();
    await refreshMeetingSources(s.db);
    const sources = await listMeetingSources(s.db);
    const id = (p: string) => sources.find((x) => x.platform === p && x.government_id !== "4")!.id;
    const post = (sourceId: number, url: string, body: string, now: Date) =>
      recordMeetingSnapshot(
        s.db,
        bucket().r2,
        { meetingSourceId: sourceId, url, contentType: "application/json", body },
        now,
      );
    const first = await post(
      id("legistar"),
      legistarUrl,
      LEGISTAR,
      new Date("2026-11-20T10:00:00Z"),
    );
    return { ...s, id, post, first };
  }
  const withdrawn = (sqlite: Awaited<ReturnType<typeof migratedD1>>["sqlite"]) =>
    sqlite
      .prepare(
        `SELECT m.vendor_event_id, d.withdrawn_at, d.withdrawn_snapshot_id
         FROM meeting_details d JOIN meetings m ON m.id = d.meeting_id
         WHERE d.withdrawn_at IS NOT NULL ORDER BY m.vendor_event_id`,
      )
      .all();

  it("marks meetings in the window a complete load no longer lists, and restores one listed again", async () => {
    const { db, sqlite, id, post } = await loaded();
    const events = JSON.parse(LEGISTAR) as { EventId: number }[];
    // 6899 (2026-11-02) is gone from the listing; 6896 (2026-10-05) is before the window.
    const t2 = new Date("2026-11-27T10:00:00Z");
    const second = await post(
      id("legistar"),
      legistarUrl,
      JSON.stringify(events.filter((e) => e.EventId !== 6899 && e.EventId !== 6896)),
      t2,
    );
    const done = await recordMeetingListingComplete(
      db,
      {
        meetingSourceId: id("legistar"),
        since: "2026-10-06",
        until: null,
        loadedFrom: second.loadedAt,
        loadedThrough: second.loadedAt,
        listedIds: second.listedIds,
        snapshotId: second.snapshotId!,
      },
      new Date("2026-11-27T10:05:00Z"),
    );
    expect(done).toEqual({ outcome: "swept", seen: 3, withdrawn: 1, undetailed: 0 });
    expect(withdrawn(sqlite)).toEqual([
      {
        vendor_event_id: "6899",
        withdrawn_at: "2026-11-27T10:05:00.000Z",
        withdrawn_snapshot_id: second.snapshotId,
      },
    ]);
    // Swept again: nothing new.
    expect(
      (
        await recordMeetingListingComplete(
          db,
          {
            meetingSourceId: id("legistar"),
            since: "2026-10-06",
            until: null,
            loadedFrom: second.loadedAt,
            loadedThrough: second.loadedAt,
            listedIds: second.listedIds,
            snapshotId: second.snapshotId!,
          },
          new Date("2026-11-27T10:06:00Z"),
        )
      ).withdrawn,
    ).toBe(0);
    // Listed again: no longer withdrawn.
    await post(id("legistar"), legistarUrl, LEGISTAR, new Date("2026-11-30T10:00:00Z"));
    expect(withdrawn(sqlite)).toEqual([]);
    // The meetings row itself is never touched or deleted.
    expect((sqlite.prepare(`SELECT COUNT(*) n FROM meetings`).get() as { n: number }).n).toBe(5);
  });

  it("respects the end of a bounded window", async () => {
    const { db, sqlite, id, post } = await loaded();
    const t2 = new Date("2026-11-27T10:00:00Z");
    const second = await post(
      id("legistar"),
      legistarUrl,
      JSON.stringify((JSON.parse(LEGISTAR) as { EventId: number }[]).slice(0, 1)),
      t2,
    );
    const done = await recordMeetingListingComplete(
      db,
      {
        meetingSourceId: id("legistar"),
        since: "2026-10-06",
        until: "2026-10-31",
        loadedFrom: second.loadedAt,
        loadedThrough: second.loadedAt,
        listedIds: second.listedIds,
        snapshotId: second.snapshotId!,
      },
      t2,
    );
    expect(done.withdrawn).toBe(2); // 6763, 6904 on 10-06; not 6899/6914 in November
    expect(
      withdrawn(sqlite).map((r) => (r as { vendor_event_id: string }).vendor_event_id),
    ).toEqual(["6763", "6904"]);
  });

  /** Meetings stored by the first loader (before migration 0021): no details row. */
  const undetailed = async (n: number, date = "2026-12-01") => {
    const s = await loaded();
    const sourceId = s.id("legistar");
    for (let i = 0; i < n; i++)
      s.sqlite
        .prepare(
          `INSERT INTO meetings (meeting_source_id, government_id, platform, vendor_event_id, body,
             meeting_date, snapshot_id, first_seen_at, updated_at)
           SELECT id, government_id, platform, ?, 'Council', ?, ?, '2026-11-20', '2026-11-20'
           FROM meeting_sources WHERE id = ?`,
        )
        .all(`old-${i}`, date, s.first.snapshotId, sourceId);
    const again = await s.post(sourceId, legistarUrl, LEGISTAR, new Date("2026-12-09T10:00:00Z"));
    const sweep = (more: { dryRun?: boolean; until?: string } = {}) =>
      recordMeetingListingComplete(
        s.db,
        {
          meetingSourceId: sourceId,
          since: "2025-12-09",
          until: null,
          loadedFrom: again.loadedAt,
          loadedThrough: again.loadedAt,
          listedIds: again.listedIds,
          snapshotId: again.snapshotId!,
          ...more,
        },
        new Date("2026-12-09T10:05:00Z"),
      );
    return { ...s, sourceId, sweep };
  };

  it("marks an unlisted meeting that has no details row, last seen on its own snapshot's date", async () => {
    const { db, sqlite, sourceId, post, sweep, first } = await undetailed(1);
    const fetched = sqlite
      .prepare(`SELECT fetched_at f FROM source_snapshots WHERE id = ?`)
      .get(first.snapshotId) as { f: string };
    expect(await sweep()).toEqual({ outcome: "swept", seen: 5, withdrawn: 1, undetailed: 1 });
    const row = () =>
      sqlite
        .prepare(
          `SELECT d.last_seen_at, d.last_seen_snapshot_id, d.withdrawn_at, d.updated_at
           FROM meeting_details d JOIN meetings m ON m.id = d.meeting_id
           WHERE m.vendor_event_id = 'old-0'`,
        )
        .get();
    expect(row()).toEqual({
      last_seen_at: fetched.f,
      last_seen_snapshot_id: first.snapshotId,
      withdrawn_at: "2026-12-09T10:05:00.000Z",
      updated_at: "2026-12-09T10:05:00.000Z",
    });
    expect((await sweep()).withdrawn).toBe(0);
    // Listed again: back by itself, like any other.
    const [event] = JSON.parse(LEGISTAR) as object[];
    await post(
      sourceId,
      legistarUrl,
      JSON.stringify([{ ...event, EventId: "old-0" }]),
      new Date("2026-12-16T10:00:00Z"),
    );
    expect(row()).toMatchObject({ withdrawn_at: null });
    expect((await db.prepare(`SELECT COUNT(*) n FROM meetings`).first<{ n: number }>())!.n).toBe(6);
  });

  it("leaves one with no details row alone outside the window", async () => {
    const past = await undetailed(1, "2025-12-08");
    expect((await past.sweep()).withdrawn).toBe(0);
    const later = await undetailed(1, "2027-01-02");
    expect((await later.sweep({ until: "2026-12-31" })).withdrawn).toBe(0);
    expect(withdrawn(later.sqlite)).toEqual([]);
  });

  it("counts them under the 25% rule: held, nothing marked", async () => {
    const { sqlite, sweep } = await undetailed(11);
    const held = {
      outcome: "skipped",
      reason: "suspicious",
      seen: 5,
      withdrawn: 0,
      unseen: 11,
      listed: 5,
    };
    expect(await sweep({ dryRun: true })).toEqual(held);
    expect(await sweep()).toEqual(held);
    expect(withdrawn(sqlite)).toEqual([]);
  });

  it("still marks the ones with a details row when only the old ones are held", async () => {
    const { db, sqlite, sourceId, post } = await undetailed(11);
    const events = JSON.parse(LEGISTAR) as { EventId: number }[];
    const third = await post(
      sourceId,
      legistarUrl,
      JSON.stringify(events.filter((e) => e.EventId !== 6899)),
      new Date("2026-12-16T10:00:00Z"),
    );
    const input = {
      meetingSourceId: sourceId,
      since: "2025-12-16",
      until: null,
      loadedFrom: third.loadedAt,
      loadedThrough: third.loadedAt,
      listedIds: third.listedIds,
      snapshotId: third.snapshotId!,
    };
    const now = new Date("2026-12-16T10:05:00Z");
    const held = { seen: 4, undetailed: 0, heldUndetailed: 11, listed: 4 };
    expect(await recordMeetingListingComplete(db, { ...input, dryRun: true }, now)).toEqual({
      ...held,
      outcome: "would_sweep",
      withdrawn: 0,
      unseen: 1,
    });
    expect(await recordMeetingListingComplete(db, input, now)).toEqual({
      ...held,
      outcome: "swept",
      withdrawn: 1,
    });
    expect(withdrawn(sqlite)).toMatchObject([{ vendor_event_id: "6899" }]);
  });

  it("a dry run says what it would mark and writes nothing", async () => {
    const { sqlite, sweep } = await undetailed(2);
    const rows = () => sqlite.prepare(`SELECT * FROM meeting_details ORDER BY meeting_id`).all();
    const before = rows();
    expect(await sweep({ dryRun: true })).toEqual({
      outcome: "would_sweep",
      seen: 5,
      withdrawn: 0,
      unseen: 2,
      undetailed: 2,
    });
    expect(rows()).toEqual(before);
    expect(MEETING_COMPLETE_OUTCOMES).toContain("would_sweep");
    expect((await sweep()).withdrawn).toBe(2);
  });

  it("refuses to sweep after an empty listing, and never sweeps AgendaCenter", async () => {
    const { db, sqlite, id, post } = await loaded();
    const empty = await post(id("legistar"), legistarUrl, "[]", new Date("2026-11-27T10:00:00Z"));
    expect(
      await recordMeetingListingComplete(
        db,
        {
          meetingSourceId: id("legistar"),
          since: "2025-01-01",
          until: null,
          loadedFrom: empty.loadedAt,
          loadedThrough: empty.loadedAt,
          listedIds: empty.listedIds,
          snapshotId: empty.snapshotId!,
        },
        new Date("2026-11-27T10:01:00Z"),
      ),
    ).toEqual({ outcome: "skipped", reason: "empty_listing", seen: 0, withdrawn: 0 });
    const ac = await recordMeetingSnapshot(db, bucket().r2, {
      meetingSourceId: id("agendacenter"),
      url: "https://www.ankenyiowa.gov/AgendaCenter",
      contentType: "text/html",
      body: AC_FRAGMENT,
    });
    expect(WITHDRAWAL_PLATFORMS).not.toContain("agendacenter");
    expect(
      await recordMeetingListingComplete(db, {
        meetingSourceId: id("agendacenter"),
        since: "2025-01-01",
        until: null,
        loadedFrom: ac.loadedAt,
        loadedThrough: ac.loadedAt,
        listedIds: ac.listedIds,
        snapshotId: ac.snapshotId!,
      }),
    ).toMatchObject({ outcome: "skipped", reason: "platform" });
    expect(withdrawn(sqlite)).toEqual([]);
  });

  it("refuses bad input: another platform's snapshot, a future start, bad dates, a shared source", async () => {
    const { db, sqlite, id, first } = await loaded();
    const base = {
      meetingSourceId: id("legistar"),
      since: "2025-01-01",
      until: null,
      loadedFrom: first.loadedAt,
      loadedThrough: first.loadedAt,
      listedIds: first.listedIds,
      snapshotId: first.snapshotId!,
    };
    const now = new Date("2026-11-20T11:00:00Z");
    await expect(
      recordMeetingListingComplete(db, { ...base, meetingSourceId: id("civicclerk") }, now),
    ).rejects.toThrow(MeetingInputError);
    await expect(
      recordMeetingListingComplete(db, { ...base, loadedFrom: "2026-11-21T00:00:00Z" }, now),
    ).rejects.toThrow(/future/);
    await expect(
      recordMeetingListingComplete(db, { ...base, loadedFrom: "yesterday" }, now),
    ).rejects.toThrow(MeetingInputError);
    await expect(
      recordMeetingListingComplete(db, { ...base, since: "2025-02-30" }, now),
    ).rejects.toThrow(/since/);
    await expect(recordMeetingListingComplete(db, { ...base, until: "soon" }, now)).rejects.toThrow(
      /until/,
    );
    await expect(
      recordMeetingListingComplete(db, { ...base, snapshotId: 999 }, now),
    ).rejects.toThrow(/snapshot/);
    const shared = sqlite
      .prepare(`SELECT id FROM meeting_sources WHERE status = 'shared' LIMIT 1`)
      .get() as { id: number };
    await expect(
      recordMeetingListingComplete(db, { ...base, meetingSourceId: shared.id }, now),
    ).rejects.toThrow(/shared/);
    expect(withdrawn(sqlite)).toEqual([]);
  });

  it("never withdraws what a later page listed under a slightly earlier clock", async () => {
    const { db, sqlite, id, post } = await loaded();
    const events = JSON.parse(LEGISTAR) as { EventId: number }[];
    // Page 1 at 10:00:00; page 2 stamped 2 minutes earlier by another machine's clock.
    const p1 = await post(
      id("legistar"),
      legistarUrl,
      JSON.stringify(events.slice(0, 2)),
      new Date("2026-11-27T10:00:00Z"),
    );
    const p2 = await post(
      id("legistar"),
      `${legistarUrl}&$skip=1000`,
      JSON.stringify(events.slice(2)),
      new Date("2026-11-27T09:58:00Z"),
    );
    expect(WITHDRAWAL_CLOCK_MARGIN_MS).toBeGreaterThan(2 * 60_000);
    const done = await recordMeetingListingComplete(
      db,
      {
        meetingSourceId: id("legistar"),
        since: "2025-01-01",
        until: null,
        loadedFrom: p1.loadedAt,
        loadedThrough: p1.loadedAt,
        listedIds: [...p1.listedIds, ...p2.listedIds],
        snapshotId: p1.snapshotId!,
      },
      new Date("2026-11-27T10:05:00Z"),
    );
    expect(done).toEqual({ outcome: "swept", seen: 5, withdrawn: 0, undetailed: 0 });
    expect(withdrawn(sqlite)).toEqual([]);
  });

  it("validates the complete post", () => {
    const ok = {
      meeting_source_id: 3,
      since: "2025-01-01",
      until: null,
      loaded_from: "2026-11-27T10:00:00.000Z",
      loaded_through: "2026-11-27T10:00:09.000Z",
      listed_ids: ["1", "2"],
      snapshot_id: 9,
    };
    expect(parseMeetingComplete(ok)).toEqual({
      ok: true,
      input: {
        meetingSourceId: 3,
        since: "2025-01-01",
        until: null,
        loadedFrom: "2026-11-27T10:00:00.000Z",
        loadedThrough: "2026-11-27T10:00:09.000Z",
        listedIds: ["1", "2"],
        snapshotId: 9,
      },
    });
    expect(parseMeetingComplete({ ...ok, until: undefined })).toMatchObject({ ok: true });
    expect(parseMeetingComplete({ ...ok, dry_run: true })).toMatchObject({
      input: { dryRun: true },
    });
    for (const bad of [
      { ...ok, meeting_source_id: "3" },
      { ...ok, snapshot_id: 0 },
      { ...ok, since: undefined },
      { ...ok, until: 5 },
      { ...ok, loaded_from: undefined },
      { ...ok, loaded_through: undefined },
      // A loader from before the ids: every meeting would look unlisted.
      { ...ok, listed_ids: undefined },
      { ...ok, listed_ids: [1] },
      { ...ok, listed_ids: Array.from({ length: MAX_LISTED_IDS + 1 }, (_, i) => String(i)) },
      { ...ok, dry_run: "yes" },
      [],
      null,
    ]) {
      expect(parseMeetingComplete(bad).ok).toBe(false);
    }
  });
});

describe("meetingsIndexStatus", () => {
  it("counts every platform, even empty, from an empty index", async () => {
    const { db } = await migratedD1();
    const s = await meetingsIndexStatus(db, new Date("2026-12-01T00:00:00Z"));
    expect(s.platforms.map((p) => p.platform)).toEqual([...MEETING_PLATFORMS]);
    expect(s.platforms[0]).toMatchObject({
      meetings: 0,
      sources: { active: 0 },
      lastFetchedAt: null,
    });
    expect(s).toMatchObject({ lastLoadAt: null, extractions: [], checks: [] });
  });

  it("measures sources, meetings, documents, withdrawn, extractions and checks", async () => {
    const { db, sqlite } = await seeded();
    await refreshMeetingSources(db);
    const sources = await listMeetingSources(db);
    const legistar = sources.find((x) => x.platform === "legistar")!.id;
    const civicclerk = sources.find((x) => x.platform === "civicclerk")!.id;
    const t = new Date("2026-11-20T10:00:00Z");
    const r = await recordMeetingSnapshot(
      db,
      bucket().r2,
      {
        meetingSourceId: legistar,
        url: legistarUrl,
        contentType: "application/json",
        body: LEGISTAR,
      },
      t,
    );
    await recordMeetingSnapshot(
      db,
      bucket().r2,
      {
        meetingSourceId: civicclerk,
        url: "https://carpinteriaca.api.civicclerk.com/v1/Events",
        contentType: "application/json",
        body: CIVICCLERK,
      },
      t,
    );
    await recordMeetingFetchFailure(
      db,
      {
        meetingSourceId: civicclerk,
        url: "https://carpinteriaca.api.civicclerk.com/v1/Events",
        reason: "http_503",
      },
      t,
    );
    sqlite
      .prepare(`UPDATE meeting_details SET withdrawn_at = '2026-11-21' WHERE meeting_id = 1`)
      .all();
    sqlite
      .prepare(
        `INSERT INTO page_meeting_extractions (government_id, essential_location_id, page_url,
           snapshot_id, extractor_version, meeting_date, date_source, created_at)
         VALUES ('3', 105, 'https://www.ankenyiowa.gov/government/agendas', ?, 'page-v1',
                 '2026-11-03', 'link_text', '2026-11-30')`,
      )
      .all(r.snapshotId);
    sqlite
      .prepare(
        `INSERT INTO meeting_checks (sample, meeting_id, checked_url, verdict, checked_by, checked_at)
         VALUES ('trial', 1, 'https://seattle.legistar.com/x', 'correct', 's', '2026-11-30'),
                ('trial', 2, 'https://seattle.legistar.com/y', 'wrong', 's', '2026-11-30')`,
      )
      .all();
    sqlite
      .prepare(
        `INSERT INTO meeting_checks (sample, extraction_id, checked_url, verdict, checked_by, checked_at)
         VALUES ('trial', 1, 'https://www.ankenyiowa.gov/x', 'correct', 's', '2026-11-30')`,
      )
      .all();

    const s = await meetingsIndexStatus(db, new Date("2026-11-21T00:00:00Z"));
    const lg = s.platforms.find((p) => p.platform === "legistar")!;
    expect(lg).toMatchObject({
      sources: { active: 1, failing: 0, shared: 2 },
      fetchedLast7d: 1,
      lastFetchedAt: t.toISOString(),
      meetings: 5,
      governments: 1,
      withAgenda: 5,
      withMinutes: 1,
      cancelled: 4,
      upcoming: 0,
      withDetails: 5,
      withdrawn: 1,
      withType: 1,
      withLocation: 5,
      documents: 6,
    });
    expect(lg.documentMeetings).toMatchObject({ agenda: 5, minutes: 1, video: 0 });
    const cc = s.platforms.find((p) => p.platform === "civicclerk")!;
    expect(cc).toMatchObject({ sources: { failing: 1 }, meetings: 6, upcoming: 0 });
    expect(cc.documentMeetings).toMatchObject({ packet: 5, notice: 1 });
    expect(s.loadsLast7d).toEqual({ loaded: 2, parse_failed: 0, fetch_failed: 1 });
    expect(s.lastLoadAt).not.toBeNull();
    expect(s.extractions).toEqual([
      { extractorVersion: "page-v1", rows: 1, governments: 1, locations: 1 },
    ]);
    expect(s.checks).toEqual([
      { sample: "trial", target: "legistar", verdict: "correct", n: 1 },
      { sample: "trial", target: "legistar", verdict: "wrong", n: 1 },
      { sample: "trial", target: "self_hosted", verdict: "correct", n: 1 },
    ]);
  });
});

describe("review fixes: withdrawal safety", () => {
  async function bigSource(n: number) {
    const { db, sqlite } = await seeded();
    await refreshMeetingSources(db);
    const id = (await listMeetingSources(db, { platform: "legistar" }))[0]!.id;
    const events = Array.from({ length: n }, (_, i) => ({
      EventId: 20_000 + i,
      EventBodyName: "Council",
      EventDate: `2026-${String(1 + (i % 9)).padStart(2, "0")}-01T00:00:00`,
      EventTime: "6:00 PM",
      EventAgendaFile: `https://legistar.granicus.com/x/${i}.pdf`,
    }));
    const post = (list: unknown[], now: Date) =>
      recordMeetingSnapshot(
        db,
        bucket().r2,
        {
          meetingSourceId: id,
          url: legistarUrl,
          contentType: "application/json",
          body: JSON.stringify(list),
        },
        now,
      );
    await post(events, new Date("2026-11-20T10:00:00Z"));
    return { db, sqlite, id, events, post };
  }
  const complete = (
    db: D1Database,
    id: number,
    r: { loadedAt: string; snapshotId: number | null; listedIds: string[] },
  ) =>
    recordMeetingListingComplete(
      db,
      {
        meetingSourceId: id,
        since: "2025-01-01",
        until: null,
        loadedFrom: r.loadedAt,
        loadedThrough: r.loadedAt,
        listedIds: r.listedIds,
        snapshotId: r.snapshotId!,
      },
      new Date("2026-11-27T10:05:00Z"),
    );

  const completes = (sqlite: Awaited<ReturnType<typeof bigSource>>["sqlite"]) =>
    sqlite
      .prepare(
        `SELECT status, method, failure_reason why, ran_at FROM flow_runs
         WHERE flow = 'meetings_complete' ORDER BY id`,
      )
      .all();

  it("sweeps by the ids listed: an unchanged meeting keeps its row and is not withdrawn", async () => {
    const { db, sqlite, id, events, post } = await bigSource(20);
    const rows = () =>
      sqlite
        .prepare(`SELECT * FROM meeting_details WHERE withdrawn_at IS NULL ORDER BY meeting_id`)
        .all();
    const before = rows();
    const r = await post(events.slice(0, 18), new Date("2026-11-27T10:00:00Z"));
    expect(rows()).toEqual(before);
    expect(await complete(db, id, r)).toMatchObject({ outcome: "swept", seen: 18, withdrawn: 2 });
    expect(rows()).toEqual(before.slice(0, 18));
    expect(completes(sqlite)).toEqual([
      { status: "swept", method: "full", why: null, ran_at: r.loadedAt },
    ]);
    // Listed again: restored.
    await post(events, new Date("2026-11-28T10:00:00Z"));
    expect(rows()).toHaveLength(20);
  });

  it("does not apply a sweep from before the source was asked again, nor record it", async () => {
    const { db, sqlite, id, events, post } = await bigSource(20);
    const old = await post(events.slice(0, 18), new Date("2026-11-27T10:00:00Z"));
    // A later load, stopped part way: its first page is in, and it changed no row.
    await post(events.slice(15), new Date("2026-11-27T10:03:00Z"));
    expect(await complete(db, id, old)).toEqual({
      outcome: "skipped",
      reason: "newer_load",
      seen: 0,
      withdrawn: 0,
    });
    expect(completes(sqlite)).toEqual([]);
  });

  it("records a held load as complete with its reason, and a recent window as such", async () => {
    const { db, sqlite, id, events, post } = await bigSource(100);
    const r = await post(events.slice(0, 60), new Date("2026-11-27T10:00:00Z"));
    await complete(db, id, r);
    const recent = {
      meetingSourceId: id,
      since: "2026-10-28",
      until: null,
      loadedFrom: r.loadedAt,
      loadedThrough: r.loadedAt,
      listedIds: r.listedIds,
      snapshotId: r.snapshotId!,
    };
    const now = new Date("2026-11-27T10:05:00Z");
    await recordMeetingListingComplete(db, { ...recent, dryRun: true }, now);
    await recordMeetingListingComplete(db, recent, now);
    expect(completes(sqlite)).toEqual([
      { status: "skipped", method: "full", why: "suspicious", ran_at: r.loadedAt },
      { status: "swept", method: "recent", why: null, ran_at: r.loadedAt },
    ]);
  });

  it("withdraws nothing when a load misses more than a quarter of the window (a partial answer)", async () => {
    const { db, sqlite, id, events, post } = await bigSource(100);
    const r = await post(events.slice(0, 60), new Date("2026-11-27T10:00:00Z"));
    expect(await complete(db, id, r)).toEqual({
      outcome: "skipped",
      reason: "suspicious",
      seen: 60,
      withdrawn: 0,
      unseen: 40,
      listed: 60,
      kept: 40, // past, with an agenda: a lookup would leave them too
    });
    expect(
      (
        sqlite
          .prepare(`SELECT COUNT(*) n FROM meeting_details WHERE withdrawn_at IS NOT NULL`)
          .get() as { n: number }
      ).n,
    ).toBe(0);
  });

  it("withdraws a small share, and a few meetings of a small source", async () => {
    const big = await bigSource(100);
    const r = await big.post(big.events.slice(0, 85), new Date("2026-11-27T10:00:00Z"));
    expect(await complete(big.db, big.id, r)).toEqual({
      outcome: "swept",
      seen: 85,
      withdrawn: 15,
      undetailed: 0,
    });
    const small = await bigSource(4);
    const r2 = await small.post(small.events.slice(0, 1), new Date("2026-11-27T10:00:00Z"));
    expect(WITHDRAWAL_FREE_COUNT).toBeGreaterThanOrEqual(3);
    expect((await complete(small.db, small.id, r2)).withdrawn).toBe(3);
  });

  it("withdraws nothing on evidence from another government's listing on the same platform", async () => {
    const { db, sqlite, id } = await bigSource(3);
    sqlite
      .prepare(
        `INSERT INTO source_snapshots (id, source, source_url, r2_key, sha256, bytes, fetched_at)
         VALUES (77, 'meetings_legistar', 'https://webapi.legistar.com/v1/polk/events', 'k77', 'z', 1, 'x')`,
      )
      .all();
    expect(
      await complete(db, id, {
        loadedAt: "2026-11-20T10:00:00.000Z",
        snapshotId: 77,
        listedIds: ["20000", "20001", "20002"],
      }),
    ).toEqual({ outcome: "skipped", reason: "evidence_not_own", seen: 3, withdrawn: 0 });
    expect(
      (
        sqlite
          .prepare(`SELECT COUNT(*) n FROM meeting_details WHERE withdrawn_at IS NOT NULL`)
          .get() as { n: number }
      ).n,
    ).toBe(0);
  });

  it("skips, never errors, when an empty listing was stored under another tenant's URL", async () => {
    // Two Legistar clients answer "[]": the second response is the first one's snapshot
    // (same sha256), stored under the first client's URL (production, 2026-12-01).
    const { db } = await seeded();
    await refreshMeetingSources(db);
    const seattle = (await listMeetingSources(db, { platform: "legistar" }))[0]!.id;
    const other = await recordMeetingSnapshot(db, bucket().r2, {
      meetingSourceId: seattle,
      url: legistarUrl,
      contentType: "application/json",
      body: "[]",
    });
    expect(other.duplicate).toBe(false);
    const r = await recordMeetingSnapshot(
      db,
      bucket().r2,
      { meetingSourceId: seattle, url: legistarUrl, contentType: "application/json", body: "[]" },
      new Date("2026-11-27T10:00:00Z"),
    );
    expect(r.duplicate).toBe(true);
    expect(
      await recordMeetingListingComplete(
        db,
        {
          meetingSourceId: seattle,
          since: "2025-01-01",
          until: null,
          loadedFrom: r.loadedAt,
          loadedThrough: r.loadedAt,
          listedIds: r.listedIds,
          snapshotId: r.snapshotId!,
        },
        new Date("2026-11-27T10:01:00Z"),
      ),
    ).toMatchObject({ outcome: "skipped", reason: "empty_listing" });
  });

  it("reads at most MEETING_REFRESH_PAGE locations per refresh, whatever the caller asks", async () => {
    const { db, sqlite } = await seeded();
    for (let i = 0; i < 300; i++) {
      sqlite
        .prepare(
          `INSERT INTO essential_locations (id, government_id, website_candidate_id, category, url,
                                            host_kind, method, verdict, found_at)
           VALUES (?, '1', 11, 'meetings', ?, 'own', 'link', 'confirmed', '2026-10-01')`,
        )
        .all(1000 + i, `https://www.seattle.gov/meetings/${i}`);
    }
    // The largest page seen to answer in production (500 did not).
    expect(MEETING_REFRESH_PAGE).toBeLessThanOrEqual(250);
    const r = await refreshMeetingSources(db, { limit: 10_000 });
    expect(r.scanned).toBe(MEETING_REFRESH_PAGE);
    expect(r.nextAfterId).not.toBeNull();
  });

  it("marks a CivicClerk listing whose next link is refused, and the loader then never sweeps", async () => {
    const body = JSON.parse(CIVICCLERK) as Record<string, unknown>;
    body["@odata.nextLink"] = "http://carpinteriaca.api.civicclerk.com/v1/Events?$skiptoken=x";
    const refused = parseCivicClerkEvents(JSON.stringify(body), "carpinteriaca");
    expect(refused).toMatchObject({ nextUrl: null, nextRefused: true });
    body["@odata.nextLink"] = "https://other.api.civicclerk.com/v1/Events";
    expect(parseCivicClerkEvents(JSON.stringify(body), "carpinteriaca").nextRefused).toBe(true);
    delete body["@odata.nextLink"];
    expect(parseCivicClerkEvents(JSON.stringify(body), "carpinteriaca").nextRefused).toBe(false);

    const { db } = await seeded();
    await refreshMeetingSources(db);
    const id = (await listMeetingSources(db, { platform: "civicclerk" }))[0]!.id;
    body["@odata.nextLink"] = "http://carpinteriaca.api.civicclerk.com/v1/Events?$skiptoken=x";
    const r = await recordMeetingSnapshot(db, bucket().r2, {
      meetingSourceId: id,
      url: "https://carpinteriaca.api.civicclerk.com/v1/Events",
      contentType: "application/json",
      body: JSON.stringify(body),
    });
    expect(r.nextRefused).toBe(true);
    expect(
      meetingSweepBody({
        meetingSourceId: id,
        platform: "civicclerk",
        since: "2025-01-01",
        firstUrl: meetingListingUrl("civicclerk", "carpinteriaca", "2025-01-01"),
        pages: [r],
        truncated: false,
      }),
    ).toBeNull();
  });

  it("builds the sweep only from a whole, loaded listing ", () => {
    const page = (
      o: Partial<{
        outcome: "loaded" | "parse_failed";
        snapshotId: number | null;
        nextRefused: boolean;
        loadedAt: string;
        listedIds: string[] | undefined;
      }> = {},
    ) => ({
      outcome: "loaded" as const,
      loadedAt: "2026-11-27T10:00:00.000Z",
      snapshotId: 5,
      nextRefused: false,
      listedIds: ["1", "2"] as string[] | undefined,
      ...o,
    });
    const escribeUrl = meetingListingUrl("escribe", "pub-hollister", "2025-12-01");
    const load = {
      meetingSourceId: 4,
      platform: "escribe" as const,
      since: "2025-12-01",
      firstUrl: escribeUrl,
      pages: [
        page(),
        page({ snapshotId: 6, loadedAt: "2026-11-27T10:00:09.000Z", listedIds: ["2", "3"] }),
      ],
      truncated: false,
    };
    expect(meetingSweepBody(load)).toEqual({
      meeting_source_id: 4,
      since: "2025-12-01",
      until: `${2025 + ESCRIBE_WINDOW_YEARS}-12-01`,
      loaded_from: "2026-11-27T10:00:00.000Z",
      loaded_through: "2026-11-27T10:00:09.000Z",
      listed_ids: ["1", "2", "3"],
      snapshot_id: 6,
    });
    expect(
      meetingSweepBody({
        ...load,
        platform: "legistar",
        firstUrl: meetingListingUrl("legistar", "x", "2025-12-01"),
      })?.until,
    ).toBeNull();
    expect(meetingSweepBody({ ...load, truncated: true })).toBeNull();
    expect(meetingSweepBody({ ...load, pages: [] })).toBeNull();
    expect(
      meetingSweepBody({ ...load, pages: [page(), page({ outcome: "parse_failed" })] }),
    ).toBeNull();
    expect(meetingSweepBody({ ...load, pages: [page({ nextRefused: true })] })).toBeNull();
    expect(meetingSweepBody({ ...load, pages: [page({ snapshotId: null })] })).toBeNull();
    // A page without its ids (an older api) makes the list partial.
    expect(
      meetingSweepBody({ ...load, pages: [page(), page({ listedIds: undefined })] }),
    ).toBeNull();
    // AgendaCenter's one page is a complete load too: recorded, never swept.
    expect(
      meetingSweepBody({
        ...load,
        platform: "agendacenter",
        firstUrl: "https://x.gov/AgendaCenter",
      }),
    ).not.toBeNull();
  });

  it("keeps eScribe detail and document links on the tenant over https", () => {
    const body = JSON.stringify({
      d: [
        {
          ID: "a",
          StartDate: "2026/01/05 18:00:00",
          Url: "https://evil.example/x",
          MeetingDocumentLink: [
            {
              Type: "Agenda",
              Url: "http://pub-x.escribemeetings.com/FileStream.ashx?DocumentId=1",
            },
          ],
        },
        {
          ID: "b",
          StartDate: "2026/01/05 18:00:00",
          Url: "/MeetingsCalendarView.aspx/Meeting?Id=b",
        },
      ],
    });
    const [a, b] = parseEscribeMeetings(body, "pub-x").meetings;
    // The detail link is built from the id on the tenant, whatever `Url` says.
    expect(a).toMatchObject({
      detailUrl: "https://pub-x.escribemeetings.com/Meeting.aspx?Id=a",
      documents: [],
      agendaUrl: null,
    });
    expect(b!.detailUrl).toBe("https://pub-x.escribemeetings.com/Meeting.aspx?Id=b");
  });

  it("keeps one extraction row per meeting even when it has no links", async () => {
    const { sqlite } = await seeded();
    const insert = () =>
      sqlite
        .prepare(
          `INSERT INTO page_meeting_extractions (government_id, essential_location_id, page_url,
             snapshot_id, extractor_version, meeting_date, date_source, created_at)
           VALUES ('3', 105, 'https://www.ankenyiowa.gov/government/agendas', 1, 'page-v1',
                   '2026-11-03', 'link_text', '2026-11-30')`,
        )
        .all();
    insert();
    expect(insert).toThrow(/UNIQUE/);
  });
});

describe("trial day 1 fixes (tasks/odw-meetings-index-build-2)", () => {
  // The vendor audit (docs/audits/2026-12-vendor-handcheck.md): 3,513 CivicClerk meetings stored
  // the catch-all category "General" as their body. Titles below are stored event names of those
  // meetings (D1, 2026-12-03).
  it("bodyFromTitle takes the body a catch-all event's name states", () => {
    const cases: [string, string | null][] = [
      ["Coal Mines Trail Commission Meeting (Roslyn City Hall)", "Coal Mines Trail Commission"],
      [
        "*** Canceled *** Coal Mines Trail Commission Meeting (Roslyn City Hall)",
        "Coal Mines Trail Commission",
      ],
      [
        "Coal Mines Trail Commission Special Meeting (Roslyn City Hall)",
        "Coal Mines Trail Commission",
      ],
      ["Special City Council Meeting", "City Council"],
      ["Special-Called City Council Meeting", "City Council"],
      ["City Council Study Session Meeting", "City Council"],
      ["City Council Workshop", "City Council"],
      ["Regular Council Meeting", "Council"],
      ["Springfield School Committee - Special Meeting", "Springfield School Committee"],
      ["Martin Luther King Jr. Board Meeting - CANCELLED", "Martin Luther King Jr. Board"],
      ["Kerrville Public Utility Board meeting", "Kerrville Public Utility Board"],
      ["Board of Library Commissioners", "Board of Library Commissioners"],
      ["Gas & Water Board", "Gas & Water Board"],
      [
        "East Ascension Consolidated Gravity Drainage District #1",
        "East Ascension Consolidated Gravity Drainage District #1",
      ],
      ["Clarksville Housing Authority", "Clarksville Housing Authority"],
      ["Parks and Recreation Board", "Parks and Recreation Board"],
      // No body named, or not one body: no body rather than a guess.
      ["One Time Event", null],
      ["Public Hearing", null],
      ["Notice of Potential Quorum", null],
      ["Worksession", null],
      ["Public Works & Community Development", null],
      ["Joint City Council and Planning Commission Meeting", null],
      ["City Council and Planning Commission Workshop", null],
      ["Special Meeting", null],
      // From the seeded 200-title preview of the stored "General" meetings (2026-12-03).
      ["Library Board Regular Meeting- CANCELLED", "Library Board"],
      ["Animal Services Advisory Committee Meeting-Canceled", "Animal Services Advisory Committee"],
      ["Special Called Meeting of the Mayor and Board of Aldermen", "Mayor and Board of Aldermen"],
      [
        "Special Callled Meeting of Norcross Downtown Development Authority",
        "Norcross Downtown Development Authority",
      ],
      ["Special Closed City Council Meeting", "City Council"],
      ["CDE Personnel Committee Mtg", "CDE Personnel Committee"],
      ["Board of Assessors Meeting 7/15/2026", "Board of Assessors"],
      [
        "June 9, 2026 Parks & Recreation Advisory Committee Meeting",
        "Parks & Recreation Advisory Committee",
      ],
      ["Historical Commission (Special Meeting) - August 31, 2026", "Historical Commission"],
      ["Board of Zoning Appeals", "Board of Zoning Appeals"],
      ["FY27 Budget Committee Review Meeting (Public Safety Committee)", null],
      ["Springfield School Committee - Legislative & Contracts Subcommittee Meeting", null],
      ["KPUB Trustees attendance at Information Social Event - Appreciation Dinner", null],
      ["Notice of Quorum - Farmers of Mill Creek Watershed Council", null],
      ["Board of Commissioners Conditional Use Hearing", null],
      ["Canvass Board Municipal Election Review", null],
      [
        "City Council, Kerrville Public Utility Board, and Kerrville Public Facility Corporation attendance",
        null,
      ],
      ["Township Offices Closed for Holiday Observance", null],
      // Independent review: a "Board of ..." start no longer passes whatever follows it, and a
      // closed or executive session is the board's own.
      ["Board of Commissioners Conditional Use", null],
      ["Board of Adjustment Variance Request 2026-5", null],
      ["Board of Trustees Strategic Planning", null],
      ["Board of Selectmen Site Walk 12 Main St", null],
      ["Council on Aging Annual Picnic", null],
      ["Council on Aging", "Council on Aging"],
      ["Board of Education", "Board of Education"],
      ["Board of Supervisors Closed Session", "Board of Supervisors"],
      ["Board of Education Executive Session", "Board of Education"],
      ["City Council Closed Session", "City Council"],
      // The CivicClerk dry run after deploy (2026-12-03): dates anywhere, postponed or joint
      // meetings, a workshop ahead of the body, an executive session named first.
      ["May 4, 2026, City Council Closed Meeting", "City Council"],
      ["November 18th, 2026 Regular City Council Meeting", "City Council"],
      ["CVB January 15, 2026 Board Meeting", "CVB Board"],
      ["02-25-2026 City Council Special Meeting", "City Council"],
      [
        "2026-05-13 Special Heritage Preservation Commission Meeting",
        "Heritage Preservation Commission",
      ],
      ["2026.07.16 Village Board Meeting", "Village Board"],
      ["061826 Council Special Session", "Council"],
      ["Kerrville-Kerr County Joint Airport Board Meeting 2/18/2026", null],
      ["2027 City Council Budget Workshop", "City Council"],
      ["November Board of Commissioners Meeting", "Board of Commissioners"],
      ["May 27 General Plan Subcommittee", "General Plan Subcommittee"],
      ["February 17 Special City Council Meeting - Executive Session", "City Council"],
      ["Executive Session Board of Trustees", "Board of Trustees"],
      ["Special Meeting Cle Elum City Council", "Cle Elum City Council"],
      ["POSTPONED-Council Meeting", null],
      ["Continuation of April 28, 2026 Board of Supervisors Business Meeting", null],
      ["Work Session-Immediately Following the Council Meeting", null],
      ["Special Council Meeting with Westfield Schools Board of Trustees", null],
      ["Special Called Joint Commission Meeting", null],
      ["October 20, 2026 Workshop & Regular City Council Meeting", null],
      ["Novembr 30, 2026 Fair Housing Board", null],
      ["Budget & Finance Committee", "Budget & Finance Committee"],
      ["Budget Work Session", null],
      ["Mayor's Opioid Task Force - Special Meeting", "Mayor's Opioid Task Force"],
      ["*** Canceled *** Notice of Rescheduling - Planning Board", null],
      ["", null],
    ];
    for (const [title, body] of cases) expect(bodyFromTitle(title), title).toBe(body);
    expect(bodyFromTitle(null)).toBeNull();
    // Bounded: a huge name is read on its first characters only, in linear time.
    const t = Date.now();
    expect(bodyFromTitle(`City Council ${"meeting - ".repeat(50_000)}`)).toBe("City Council");
    expect(bodyFromTitle(`${"a and ".repeat(50_000)}board`)).toBeNull();
    expect(Date.now() - t).toBeLessThan(500);
  });

  it("CivicClerk: a catch-all category takes the event name's body; a real category wins", () => {
    const base = JSON.parse(CIVICCLERK) as { value: Record<string, unknown>[] };
    const event = (category: string, name: string) =>
      parseCivicClerkEvents(
        JSON.stringify({
          value: [
            {
              ...base.value[0]!,
              categoryName: category,
              eventCategoryName: category,
              eventName: name,
            },
          ],
        }),
        "carpinteriaca",
      ).meetings[0]!;
    expect(event("General", "Coal Mines Trail Commission Meeting (Roslyn City Hall)").body).toBe(
      "Coal Mines Trail Commission",
    );
    expect(event("General", "One Time Event").body).toBeNull();
    // The audit's other stored category is no catch-all: it stays.
    expect(event("Committee/Task Force", "Adult Community Corrections Advisory Board").body).toBe(
      "Committee/Task Force",
    );
    expect(event("Planning Commission", "City Council Special Meeting").body).toBe(
      "Planning Commission",
    );
    // The fixture's real categories are unchanged.
    expect(parseCivicClerkEvents(CIVICCLERK, "carpinteriaca").meetings.map((m) => m.body)).toEqual(
      base.value.filter((e) => e.isDeleted !== true).map((e) => e.categoryName),
    );
  });

  // The vendor audit: 63 eScribe meetings stored their body and title with "&amp;" and "&#39;"
  // undecoded. Names below are as stored from Raleigh NC's and Teton Co WY's calendars (D1,
  // 2026-12-03), in Hollister's stored calendar answer.
  it("eScribe: decodes HTML entities in the name, type, location and document labels", () => {
    const base = JSON.parse(ESCRIBE) as { d: Record<string, unknown>[] };
    const listed = (fields: Record<string, unknown>) =>
      parseEscribeMeetings(JSON.stringify({ d: [{ ...base.d[0]!, ...fields }] }), "pub-hollister")
        .meetings[0]!;
    const raleigh = listed({
      MeetingName: "Raleigh Transit Authority Finance &amp; Policy Committee",
      MeetingType: "Raleigh Transit Authority Finance &amp; Policy Committee",
      Location: "Council Chamber &amp; Online",
    });
    expect(raleigh).toMatchObject({
      body: "Raleigh Transit Authority Finance & Policy Committee",
      title: "Raleigh Transit Authority Finance & Policy Committee",
      location: "Council Chamber & Online",
    });
    const teton = listed({
      MeetingName: "Regular Board of County Commissioners&#39; Meeting",
      MeetingType: "Regular Board of County Commissioners&#39; Meeting",
    });
    expect(teton.body).toBe("Regular Board of County Commissioners' Meeting");
    expect(teton.title).toBe("Regular Board of County Commissioners' Meeting");
    expect(teton.meetingType).toBe("regular");
    const labels = listed({
      MeetingDocumentLink: [
        {
          Title: "Agenda &amp; Packet (PDF)",
          Type: "Agenda",
          Url: "/FileStream.ashx?DocumentId=1",
          Format: ".pdf",
        },
      ],
    }).documents.map((d) => d.label);
    expect(labels).toEqual(["Agenda & Packet (PDF)"]);
    // Already plain text stays as it is; an unknown name is kept; markup is text, not stripped.
    expect(listed({ MeetingName: "Parks & Recreation Board" }).title).toBe(
      "Parks & Recreation Board",
    );
    expect(listed({ MeetingName: "Board &bogus; Meeting" }).title).toBe("Board &bogus; Meeting");
    expect(listed({ MeetingName: "Council &lt;b&gt;" }).title).toBe("Council <b>");
    // Hollister's own names are unchanged.
    expect(parseEscribeMeetings(ESCRIBE, "pub-hollister").meetings.map((m) => m.title)).toEqual(
      base.d.map((e) => e.MeetingName),
    );
  });

  it("bodyName drops catch-all categories and keeps real bodies", () => {
    for (const generic of [
      "General",
      "Boards & Committees (except Commission)",
      "Boards and Commissions",
      "Agendas & Minutes",
      "Special Meetings",
      "Public Hearings",
      "Other",
      "  ",
    ]) {
      expect(bodyName(generic), generic).toBeNull();
    }
    for (const body of [
      "City Council",
      "Planning Commission",
      "Board of County Commissioners",
      "Board",
      "Parks & Recreation Advisory Board (Youth)",
      "Conseil municipal",
    ]) {
      expect(bodyName(body), body).toBe(body);
    }
    expect(bodyName(null)).toBeNull();
    // Bounded: a huge category is judged on its first MAX_BODY_SCAN characters only.
    expect(bodyName(`General ${"x".repeat(100_000)}`)).not.toBeNull();
  });

  it("CivicClerk and AgendaCenter never store a catch-all category as the body", () => {
    const clerk = JSON.stringify({
      value: [
        {
          id: 1,
          eventName: "Town Board Regular Meeting",
          startDateTime: "2026-11-02T18:00:00Z",
          categoryName: "General",
        },
        {
          id: 2,
          eventName: "Board Meeting",
          startDateTime: "2026-11-03T18:00:00Z",
          categoryName: "General",
          eventCategoryName: "Planning Commission",
        },
        {
          id: 3,
          eventName: "Council",
          startDateTime: "2026-11-04T18:00:00Z",
          categoryName: "City Council",
        },
      ],
    });
    // The catch-all is never the body; since the vendor audit, the body the event name states is
    // (bodyFromTitle, tasks/odw-vendor-fixes-from-audit).
    expect(parseCivicClerkEvents(clerk, "x").meetings.map((m) => [m.body, m.title])).toEqual([
      ["Town Board", "Town Board Regular Meeting"],
      ["Planning Commission", "Board Meeting"],
      ["City Council", "Council"],
    ]);
    const ac =
      '<a aria-controls="category-panel-7" href="#">Boards &amp; Committees (except Commission)</a>' +
      '<span id="section7"><tr class="catAgendaRow"><p><a href="/AgendaCenter/ViewFile/Agenda/_11022026-55">Library Board</a></p></tr>';
    const [m] = parseAgendaCenterPage(ac, "https://x.gov").meetings;
    expect(m).toMatchObject({ body: null, title: "Library Board", meetingDate: "2026-11-02" });
  });

  it("eScribe: a catch-all meeting type is no body either", () => {
    const body = JSON.stringify({
      d: [
        {
          ID: "z",
          StartDate: "2026/01/05 18:00:00",
          MeetingName: "Budget",
          MeetingType: "Special Meetings",
        },
      ],
    });
    expect(parseEscribeMeetings(body, "pub-x").meetings[0]!.body).toBeNull();
  });
});

describe("listMeetingSources: state and offset (tasks/odw-meetings-index-build-2)", () => {
  it("narrows to one state and pages past the first page", async () => {
    const { db, sqlite } = await seeded();
    await refreshMeetingSources(db, { now: new Date("2026-11-25T00:00:00Z") });
    sqlite.prepare(`UPDATE governments SET state = 'WA' WHERE id IN ('1', '3')`).all();
    const wa = await listMeetingSources(db, { state: "WA" });
    expect(wa.map((s) => [s.government_id, s.state])).toEqual([
      ["1", "WA"],
      ["3", "WA"],
    ]);
    expect(await listMeetingSources(db, { state: "CO" })).toEqual([]);
    const all = (await listMeetingSources(db)).map((s) => s.id);
    const paged = [];
    for (let offset = 0; offset < 10; offset++) {
      paged.push(...(await listMeetingSources(db, { limit: 1, offset })).map((s) => s.id));
    }
    expect(paged).toEqual(all);
    expect(all.length).toBe(4);
  });
});

describe("bodyName: meeting-type categories (review)", () => {
  it("treats 'Regular Meeting' and 'Work Session' as no body", () => {
    expect(bodyName("Regular Meeting")).toBeNull();
    expect(bodyName("Work Sessions")).toBeNull();
    expect(bodyName("Study Session")).toBeNull();
    expect(bodyName("City Council Work Session")).toBe("City Council Work Session");
  });
});

describe("meetingLoadQueue", () => {
  it("keeps each vendor platform in one queue", () => {
    expect(meetingLoadQueue("legistar", "denver")).toBe("platform:legistar");
    expect(meetingLoadQueue("legistar", "boulder")).toBe("platform:legistar");
    expect(meetingLoadQueue("civicclerk", "a")).toBe(meetingLoadQueue("civicclerk", "b"));
    expect(meetingLoadQueue("escribe", "a")).toBe("platform:escribe");
    expect(meetingLoadQueue("civicclerk", "a")).not.toBe(meetingLoadQueue("escribe", "a"));
  });

  it("gives each AgendaCenter site its own queue, www and the bare host as one", () => {
    expect(meetingLoadQueue("agendacenter", "https://www.Brewermaine.gov")).toBe("brewermaine.gov");
    expect(meetingLoadQueue("agendacenter", "https://brewermaine.gov")).toBe("brewermaine.gov");
    expect(meetingLoadQueue("agendacenter", "http://www.brewermaine.gov")).toBe("brewermaine.gov");
    expect(meetingLoadQueue("agendacenter", "https://www.vniles.com")).toBe("vniles.com");
    expect(meetingLoadQueue("agendacenter", "https://127.0.0.1:8443")).toBe("127.0.0.1:8443");
    expect(meetingLoadQueue("agendacenter", "not a url")).toBeNull();
  });
});
