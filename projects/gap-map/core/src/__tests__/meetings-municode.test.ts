// Municode Meetings (<tenant>.municodemeetings.com). The fixture is synthetic: the platform's markup
// with an invented government.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  MAX_LISTING_PAGES,
  MeetingParseError,
  UNCHECKED_MEETING_PLATFORMS,
  meetingListingUrl,
  meetingLoadQueue,
  meetingTenant,
  isEventTitle,
  nextListingUrl,
  parseMunicodeMeetings,
  recordMeetingSnapshot,
  refreshMeetingSources,
  urlMatchesTenant,
} from "../meetings.js";
import { platformDelayMs, strictRobotsFailure } from "../platform-refusal.js";
import { checkPage } from "../essentials-verify.js";
import { tenantOfOtherState } from "../meeting-ownership.js";
import { platformLinksOn, unreadPlatformsOn } from "../meetings-rediscover.js";
import { migratedD1, seedGovernments } from "./sqlite-d1.js";

const T = "sampletown-ca";
const readText = readFileSync as unknown as (path: URL, encoding: "utf8") => string;
const PAGE = readText(
  new URL("./fixtures/meetings/municode-meetings-synthetic.html", import.meta.url),
  "utf8",
);
const next = (since: string, body = PAGE) => nextListingUrl("municode_meetings", T, since, 0, body);

describe("parseMunicodeMeetings", () => {
  const listing = parseMunicodeMeetings(PAGE, T);
  const byId = (part: string) => listing.meetings.find((m) => m.detailUrl!.includes(part))!;

  it("reads a meeting with its documents, PDF first", () => {
    const m = byId("regular-meeting-46");
    const blob = "https://mccmeetings.blob.core.usgovcloudapi.net/sampletnca-pubu/MEET-";
    const id = `a${"0".repeat(30)}1`; // the document id: 32 characters
    expect(m).toMatchObject({
      vendorEventId: "bc-citycouncil/2026-12-22T17:00",
      body: "City Council",
      title: "City Council Regular Meeting",
      meetingDate: "2026-12-22",
      meetingTime: "17:00",
      cancelled: false,
      meetingType: "regular",
      agendaUrl: `${blob}Agenda-${id}.pdf`,
      minutesUrl: `${blob}Minutes-${id}.pdf`,
      videoUrl: null, // the Video column links the meeting's own page
      detailUrl:
        "https://sampletown-ca.municodemeetings.com/bc-citycouncil/page/city-council-regular-meeting-46",
    });
    expect(m.documents.map((d) => [d.kind, d.label, d.format])).toEqual([
      ["agenda", "Agenda (PDF)", "pdf"],
      ["agenda", "Agenda (HTML)", "html"],
      ["packet", "Agenda Packet (PDF)", "pdf"],
      ["packet", "Agenda Packet (HTML)", "html"],
      ["minutes", "Minutes (PDF)", "pdf"],
    ]);
    expect(m.documents[1]!.url).toContain("&me="); // entities decoded
  });

  it("takes the body from the group the path names, else from the title, else none", () => {
    expect(byId("planning-zoning").body).toBe("Planning & Zoning Board");
    expect(byId("finance-committee").body).toBe("Finance Committee"); // "Committees" is a catch-all
    expect(byId("quorum").body).toBeNull(); // the group list does not have "bza"
  });

  it("marks a cancelled meeting, keeps an all-day one without a time, and noon as noon", () => {
    expect(byId("canceled")).toMatchObject({ cancelled: true, meetingType: "work_session" });
    expect(byId("finance-committee").meetingTime).toBeNull();
    expect(byId("quorum").meetingTime).toBe("12:00");
  });

  it("uses the packet when there is no agenda, and never a javascript: link", () => {
    expect(byId("finance-committee").agendaUrl).toContain("MEET-Packet-");
    expect(byId("finance-committee").videoUrl).toBe("https://video.example.org/watch?v=1&t=2");
    expect(byId("quorum").documents).toHaveLength(1);
  });

  it("skips a row it cannot name, and names a repeated one once", () => {
    expect(listing).toMatchObject({ skipped: 1, nextRefused: false });
    expect(listing.meetings).toHaveLength(5);
    const row = /<tr class="even">[\s\S]*?<\/tr>/.exec(PAGE)![0];
    expect(parseMunicodeMeetings(PAGE.replace(row, row + row), T).meetings).toHaveLength(5);
  });

  it("refuses a page that is no listing; an empty listing is one", () => {
    expect(() => parseMunicodeMeetings("<html>Just a moment...</html>", T)).toThrow(
      MeetingParseError,
    );
    const empty = PAGE.replace(/<table[\s\S]*<\/ul>/, "");
    expect(parseMunicodeMeetings(empty, T)).toEqual({
      meetings: [],
      skipped: 0,
      nextUrl: null,
      nextRefused: false,
    });
  });
});

describe("Municode Meetings paging", () => {
  const PAGE_1 = "https://sampletown-ca.municodemeetings.com/meetings3?page=1";

  it("follows the page's own link until a whole page is older than since", () => {
    expect(meetingListingUrl("municode_meetings", T, "2026-01-01")).toBe(
      "https://sampletown-ca.municodemeetings.com/",
    );
    expect(next("2026-01-01")).toBe(PAGE_1);
    expect(next("2026-12-20")).toBe(PAGE_1); // part of the page is in the window
    expect(next("2027-01-11")).toBe(PAGE_1); // the newest is on its first day
    expect(next("2027-01-12")).toBeNull();
    expect(next("2026-01-01", PAGE.replace(/<ul class="pager[\s\S]*<\/ul>/, ""))).toBeNull();
    expect(MAX_LISTING_PAGES.municode_meetings).toBeGreaterThan(1);
  });

  it("does not stop on a page that is out of order", () => {
    // The first row old, a later one newer: the order proves nothing about the next page.
    const mixed = PAGE.replace("2027-01-11T18", "2020-01-11T18");
    expect(next("2027-06-01", mixed)).toBe(PAGE_1);
  });

  it("refuses a next page on another host or path, so nothing is withdrawn on a part", () => {
    for (const href of ["https://other-ca.municodemeetings.com/meetings3?page=1", "/user/login"]) {
      const r = parseMunicodeMeetings(PAGE.replace("/meetings3?page=1", href), T);
      expect(r).toMatchObject({ nextUrl: null, nextRefused: true });
    }
  });
});

describe("Municode Meetings tenants", () => {
  it("reads the tenant from any page of the portal, never the vendor's own hosts", () => {
    const want = { platform: "municode_meetings", tenant: T };
    expect(meetingTenant("https://Sampletown-CA.municodemeetings.com/calendar")).toEqual(want);
    expect(meetingTenant("https://www.municodemeetings.com/")).toBeNull();
    expect(meetingTenant("https://library.municode.com/ca/sampletown")).toBeNull();
    expect(meetingLoadQueue("municode_meetings", T)).toBe("platform:municode_meetings");
  });

  it("takes only the tenant's own listing, over https", () => {
    const ok = (url: string) => urlMatchesTenant("municode_meetings", T, url);
    expect(ok("https://sampletown-ca.municodemeetings.com/")).toBe(true);
    expect(ok("https://sampletown-ca.municodemeetings.com/meetings3?page=2")).toBe(true);
    expect(ok("http://sampletown-ca.municodemeetings.com/")).toBe(false);
    expect(ok("https://sampletown-tx.municodemeetings.com/")).toBe(false);
    expect(ok("https://sampletown-ca.municodemeetings.com/user/login")).toBe(false);
  });

  it("knows a tenant that names another state", () => {
    expect(tenantOfOtherState("bristol-ri", "IN")).toBe(true);
    expect(tenantOfOtherState("bristol-ri", "RI")).toBe(false);
    expect(tenantOfOtherState("durango-co", "IA")).toBe(true); // Colorado, never "county"
    expect(tenantOfOtherState("durango-co", "CO")).toBe(false);
    expect(tenantOfOtherState("bristol", "IN")).toBe(false);
    expect(tenantOfOtherState("bristol-xx", "IN")).toBe(false);
  });

  it("makes no source of a platform on the unchecked list; off it, holds another's portal", async () => {
    const { db, sqlite } = await migratedD1();
    seedGovernments(sqlite, [
      { id: "1", name: "TOWN OF BRISTOL", status: "found" },
      { id: "2", name: "TOWN OF SAMPLETOWN", status: "found" },
    ]);
    const state = (sqlite.prepare("SELECT state FROM governments").get() as { state: string })
      .state;
    const other = state === "RI" ? "ga" : "ri";
    for (const [id, tenant] of [
      ["1", `bristol-${other}`],
      ["2", `sampletown-${state.toLowerCase()}`],
    ] as const) {
      sqlite
        .prepare(
          `INSERT INTO website_candidates (id, government_id, url, source, found_at, verdict)
           VALUES (?, ?, 'x', 'manual', '2026-10-01', 'accepted')`,
        )
        .all(Number(id), id);
      sqlite
        .prepare(`UPDATE government_websites SET candidate_id = ? WHERE government_id = ?`)
        .all(Number(id), id);
      sqlite
        .prepare(
          `INSERT INTO essential_locations (government_id, website_candidate_id, category, url,
             host_kind, method, verdict, found_at)
           VALUES (?, ?, 'meetings', ?, 'vendor', 'vendor_link', 'confirmed', '2026-10-01')`,
        )
        .all(id, Number(id), `https://${tenant}.municodemeetings.com/`);
    }
    const sources = () =>
      sqlite.prepare(`SELECT government_id AS g, status FROM meeting_sources ORDER BY 1`).all();

    const held = await refreshMeetingSources(db, { unchecked: ["municode_meetings"] });
    expect(held).toMatchObject({ unchecked: 2, changed: 0 });
    expect(sources()).toEqual([]);

    expect(UNCHECKED_MEETING_PLATFORMS).not.toContain("municode_meetings");
    const r = await refreshMeetingSources(db);
    expect(r.holds).toMatchObject([
      { governmentId: "1", reason: "tenant_state", otherGovernmentId: null },
    ]);
    expect(sources()).toEqual([
      { g: "1", status: "shared" },
      { g: "2", status: "active" },
    ]);
  });
});

describe("Municode Meetings, read and strict", () => {
  const rows = (n: number) =>
    `<table><caption>Meetings Directory</caption><tbody>${Array.from(
      { length: n },
      (_, i) =>
        `<tr class="odd"><td data-th="Date"><span content="2026-10-01T19:00:00-04:00">10/01/2026 - 7:00pm</span></td><td data-th="Meeting">City Council</td><td data-th="Agenda Summary"><a href="https://files.example.com/s${i}.pdf"><img class="meetings-icon pdf"></a></td><td data-th="View"><a href="/meeting/m-${i}">View Details</a></td></tr>`,
    ).join("")}</tbody></table>`;

  it("a full page with no next link we know is not the whole listing; a shorter one is", () => {
    expect(parseMunicodeMeetings(rows(25), T).nextRefused).toBe(true);
    const changed =
      '<li class="pager__item pager__item--new"><a href="/meetings3?page=1">More</a></li>';
    expect(parseMunicodeMeetings(rows(25) + changed, T).nextRefused).toBe(true);
    expect(parseMunicodeMeetings(rows(24), T).nextRefused).toBe(false);
  });

  it("keys a meeting on board, date and time, so a retitled one stays the same row", () => {
    const row = (path: string, title: string, shown = "10/01/2026 - 7:00pm") =>
      `<tr><td data-th="Date"><span content="2026-10-01T19:00:00-04:00">${shown}</span></td><td data-th="Meeting">${title}</td><td data-th="View"><a href="${path}">View Details</a></td></tr>`;
    const ids = (...r: string[]) =>
      parseMunicodeMeetings(
        `<table><caption>Meetings Directory</caption><tbody>${r.join("")}</tbody></table>`,
        T,
      ).meetings.map((m) => m.vendorEventId);
    const council = row("/bc-cc/page/council-4", "Council");
    expect(ids(council)).toEqual(["bc-cc/2026-10-01T19:00"]);
    expect(ids(row("/bc-cc/page/council-canceled", "Council - CANCELED"))).toEqual(ids(council));
    // Another board at the same time, a true double, and one row listed twice.
    expect(
      ids(council, row("/bc-pz/page/zoning", "Zoning"), row("/bc-cc/page/work", "Work"), council),
    ).toEqual(["bc-cc/2026-10-01T19:00", "bc-pz/2026-10-01T19:00", "bc-cc/2026-10-01T19:00~2"]);
    expect(ids(row("/bc-cc/page/council-5", "Council", "10/01/2026"))).toEqual([
      "bc-cc/2026-10-01",
    ]);
  });

  it("follows the next link of a portal with numbered pages", () => {
    const pager =
      '<ul class="pager"><li class="pager-current first">1</li> ' +
      '<li class="pager-item"><a href="/meetings3?page=1">2</a></li> ' +
      '<li class="pager-next"><a title="Go to next page" href="/meetings3?page=1">next</a></li> ' +
      '<li class="pager-last last"><a href="/meetings3?page=9">last</a></li></ul>';
    expect(parseMunicodeMeetings(rows(25) + pager, T)).toMatchObject({
      nextUrl: `https://${T}.municodemeetings.com/meetings3?page=1`,
      nextRefused: false,
    });
  });

  it("keeps an agenda summary as another document, never as the agenda", () => {
    const m = parseMunicodeMeetings(rows(1), T).meetings[0]!;
    expect(m.agendaUrl).toBeNull();
    expect(m.documents.map((d) => [d.kind, d.label])).toEqual([["other", "Agenda Summary (PDF)"]]);
  });

  it("layer 2 confirms a tenant's portal by its address, never the vendor's own site", () => {
    const page = {
      category: "meetings",
      url: `https://${T}.municodemeetings.com/`,
      ownSiteLink: true,
      access: "ok",
      status: 200,
    } as const;
    const body = `<title>Portal</title><p>${"Nothing here to read. ".repeat(20)}</p>`;
    expect(checkPage({ ...page, body }).verdict).toBe("confirmed");
    const vendor = { ...page, url: "https://www.municodemeetings.com/", body };
    expect(checkPage(vendor).verdict).not.toBe("confirmed");
  });

  it("proposes a government's portal as a location, and no longer calls it unread", () => {
    const html = `<a href="https://${T}.municodemeetings.com/">Agendas</a>`;
    expect(platformLinksOn(html, "https://www.sampletown.gov/")).toMatchObject([
      { platform: "municode_meetings", tenant: T },
    ]);
    expect(unreadPlatformsOn(html, "https://www.sampletown.gov/")).toEqual([]);
  });

  it.each([
    [200, true, false, "User-agent: *\nCrawl-delay: 15", null],
    [200, true, true, "User-agent: *\nDisallow: /captcha\nCrawl-delay: 15", null],
    [200, true, false, "User-agent: *\nAllow: /", "robots_changed"],
    [404, true, false, "", "robots_changed"],
    [200, false, true, "<html>Just a moment...", "wall_200"],
    [403, true, true, "", "wall_403"],
    [429, true, true, "", "wall_429"],
    [503, false, true, "<html>Just a moment...", "wall_503"],
    [503, false, false, "<html>Service unavailable", null],
  ])("robots.txt %i (file %s, wall %s) %j: %s", (status, isFile, wall, body, failure) => {
    const answer = { status, isFile, wall, body };
    expect(strictRobotsFailure("municode_meetings", answer)).toBe(failure);
    expect(strictRobotsFailure("legistar", answer)).toBeNull();
  });

  it("waits at least 15 s between requests, and leaves the others their own delay", () => {
    expect(platformDelayMs("municode_meetings", 2_000)).toBe(15_000);
    expect(platformDelayMs("municode_meetings", 20_000)).toBe(20_000);
    expect(platformDelayMs("escribe", 2_000)).toBe(2_000);
  });
});

describe("public events listed among the meetings", () => {
  it("knows an event by its title, never one that names a body or a session", () => {
    for (const t of [
      "Whitewater City Market",
      "4th of July Festival and Parade",
      "Food Truck Fest",
      "Fire Department Open House & Pancake Breakfast",
      "Stonehaven Development Ground Breaking",
      "Summerset Marine Groundbreaking",
      "Library Grand Reopening",
      "Public Test of Voting Machines",
      "Election Equipment Public Test",
      "Hurricane Preparedness Expo 2026",
    ])
      expect([t, isEventTitle(t)]).toEqual([t, true]);
    for (const t of [
      "City Council Workshop and Notice of Possible Quorum",
      "Library Board Open House Planning Meeting",
      "Parade Committee",
      "Festival Grounds Public Hearing",
      "Redevelopment Authority",
      "Parks & Recreation",
      "Goal Setting",
      "Police & Fire Retirement System - Canceled",
      "Comprehensive Plan Work Group",
      "Market Street Corridor Plan",
      null,
    ])
      expect([t, isEventTitle(t)]).toEqual([t, false]);
  });

  it("stores none, and withdraws a copy stored with its documents; a meeting again, it is back", async () => {
    const { db, sqlite } = await migratedD1();
    seedGovernments(sqlite, [{ id: "1", name: "TOWN OF SAMPLETOWN", status: "found" }]);
    sqlite.exec(`
      UPDATE governments SET state = 'CA';
      INSERT INTO website_candidates (id, government_id, url, source, found_at, verdict)
        VALUES (1, '1', 'x', 'manual', '2026-10-01', 'accepted');
      UPDATE government_websites SET candidate_id = 1 WHERE government_id = '1';
      INSERT INTO essential_locations (government_id, website_candidate_id, category, url,
          host_kind, method, verdict, found_at)
        VALUES ('1', 1, 'meetings', 'https://${T}.municodemeetings.com/', 'vendor', 'vendor_link',
          'confirmed', '2026-10-01');`);
    await refreshMeetingSources(db);
    const { id } = sqlite.prepare("SELECT id FROM meeting_sources").get() as { id: number };
    const row = (n: number, title: string) =>
      `<tr><td data-th="Date"><span content="2026-10-0${n}T19:00:00-04:00">10/0${n}/2026 - 7:00pm</span></td><td data-th="Meeting">${title}</td><td data-th="Agenda"><a href="https://files.example.com/${n}.pdf"><img class="meetings-icon pdf"></a></td><td data-th="View"><a href="/bc-cc/page/m-${n}">View Details</a></td></tr>`;
    const load = (second: string) =>
      recordMeetingSnapshot(db, { put: () => Promise.resolve(null) } as unknown as R2Bucket, {
        meetingSourceId: id,
        url: `https://${T}.municodemeetings.com/`,
        contentType: "text/html",
        body: `<table><caption>Meetings Directory</caption><tbody>${row(1, "City Council")}${row(2, second)}</tbody></table>`,
      });
    const shown = () =>
      sqlite
        .prepare(
          `SELECT m.meeting_date d FROM meetings m JOIN meeting_details x ON x.meeting_id = m.id
           WHERE x.withdrawn_at IS NULL ORDER BY 1`,
        )
        .all()
        .map((r) => (r as { d: string }).d);
    await load("Work Group"); // stored as a meeting, with its agenda
    expect(shown()).toEqual(["2026-10-01", "2026-10-02"]);
    expect(await load("City Market")).toMatchObject({ placeholders: 1, inserted: 0 });
    expect(shown()).toEqual(["2026-10-01"]);
    expect(sqlite.prepare("SELECT COUNT(*) n FROM meetings").get()).toEqual({ n: 2 });
    await load("Work Group");
    expect(shown()).toEqual(["2026-10-01", "2026-10-02"]);
  });
});
