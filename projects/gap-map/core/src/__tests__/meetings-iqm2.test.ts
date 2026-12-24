// iQM2 (<tenant>.iqm2.com). The page is synthetic, in the markup 17 real calendars had on 2026-12-23.
import { describe, expect, it } from "vitest";
import {
  MeetingParseError,
  UNCHECKED_MEETING_PLATFORMS,
  meetingListingUrl,
  meetingTenant,
  nextListingUrl,
  parseMeetingListing,
  urlMatchesTenant,
} from "../meetings.js";
import {
  isRefusal,
  maxPlatformDelayMs,
  platformDelayMs,
  strictRobotsFailure,
} from "../platform-refusal.js";

const T = "sampletownny";
const row = (o: {
  id?: number;
  when?: string;
  status?: string;
  text?: string;
  type?: string;
  links?: string;
}) => `<div class="Row MeetingRow Alt" ><div class="RowTop">
  <div class="RowIcon"><a href="javascript:void(0);"><img title="x" /></a></div>
  <div class="RowLink"><a href="/Citizens/Detail_Meeting.aspx?ID=${o.id ?? 2817}" title="${o.when ?? "TUESDAY, JANUARY 6, 2026  5:30 PM"}&#13;&#13;Board:&#09;Parks &amp; Trails Board&#13;Type:&#09;${o.type ?? "Regular Meeting"}&#13;Status:&#09;${o.status ?? "Scheduled"}&#13;&#13;&#09;Town Hall&#13;&#09;1 Main St, Sampletown, NY  10001" >Jan 6, 2026 5:30 PM </a></div>
  <div id="x" class="RowRight MeetingLinks">${o.links ?? ""}
    <div>&nbsp;<a href="#" id="v" class="HiddenDocumentLink">Video</a>&nbsp;</div></div></div>
  <div class="RowBottom"><div class="RowIcon">&nbsp;</div><div id="t" class="MainScreenText RowDetails">${o.text ?? "Parks &amp; Trails Board - Regular Meeting"}</div></div></div>`;
const page = (...rows: string[]) =>
  `<html><div id="ContentPlaceholder1_pnlMeetings" class="Section">${rows.join("\n")}</div></html>`;
const file = (type: number, id: number, label: string) =>
  `<div>&nbsp;<a href='FileOpen.aspx?Type=${type}&ID=${id}&Inline=True' class='' target='_blank'>${label}</a>&nbsp;</div>`;
const parse = (...rows: string[]) => parseMeetingListing("iqm2", T, page(...rows));

describe("parseIqm2Calendar", () => {
  it("reads date, time, board, type, place and documents", () => {
    const out = parse(
      row({
        links:
          file(14, 1854, "Agenda") +
          file(1, 1854, "Agenda Packet") +
          file(15, 2627, "Summary") +
          file(12, 2627, "Minutes"),
      }),
    );
    expect(out).toMatchObject({ skipped: 0, nextUrl: null, nextRefused: false });
    const url = (type: number, id: number) =>
      `https://${T}.iqm2.com/Citizens/FileOpen.aspx?Type=${type}&ID=${id}&Inline=True`;
    expect(out.meetings).toHaveLength(1);
    expect(out.meetings[0]).toMatchObject({
      vendorEventId: "2817",
      body: "Parks & Trails Board",
      title: "Parks & Trails Board - Regular Meeting",
      meetingDate: "2026-01-06",
      meetingTime: "17:30",
      cancelled: false,
      agendaUrl: url(14, 1854),
      minutesUrl: url(12, 2627),
      videoUrl: null,
      detailUrl: `https://${T}.iqm2.com/Citizens/Detail_Meeting.aspx?ID=2817`,
      meetingType: "regular",
      location: "Town Hall, 1 Main St, Sampletown, NY 10001",
    });
    expect(out.meetings[0]!.documents.map((d) => [d.kind, d.label])).toEqual([
      ["agenda", "Agenda"],
      ["packet", "Agenda Packet"],
      ["other", "Summary"],
      ["minutes", "Minutes"],
    ]);
  });

  it("names a document by its label, and takes no video, menu or hidden link for one", () => {
    const [m] = parse(
      row({
        links:
          file(1, 5, "Agenda") +
          file(15, 6, "Minutes Summary") +
          file(12, 6, "Minutes Packet") +
          `<a href='javascript:void(0)'>Video</a><a href="#">Legal Notices</a>`,
      }),
    ).meetings;
    expect(m!.documents.map((d) => d.kind)).toEqual(["agenda", "other", "minutes"]);
    expect(m!.minutesUrl).toContain("Type=12");
  });

  it("takes the platform's word that a meeting is cancelled, in the status or the title", () => {
    const { meetings } = parse(
      row({ id: 1, status: "Cancelled" }),
      row({ id: 2, status: "Closed" }),
      row({ id: 3, text: "Town Board - CANCELLED" }),
    );
    expect(meetings.map((m) => m.cancelled)).toEqual([true, false, true]);
  });

  it("keeps a meeting without a time, lists one once, and counts a row it cannot read", () => {
    const { meetings, skipped } = parse(
      row({ id: 1, when: "MONDAY, DECEMBER 28, 2026" }),
      row({ id: 1 }),
      row({ id: 2, when: "SOMEDAY" }),
      row({ id: 3, when: "TUESDAY, FEBRUARY 31, 2026 5:30 PM" }),
    );
    expect(meetings.map((m) => [m.meetingDate, m.meetingTime])).toEqual([["2026-12-28", null]]);
    expect(skipped).toBe(2);
  });

  it("takes midnight for no time given, and noon for noon", () => {
    const { meetings } = parse(
      row({ id: 1, when: "MONDAY, DECEMBER 28, 2026 12:00 AM" }),
      row({ id: 2, when: "MONDAY, DECEMBER 28, 2026 12:00 PM" }),
    );
    expect(meetings.map((m) => m.meetingTime)).toEqual([null, "12:00"]);
  });

  it("reads a calendar without meetings as empty, and another page as an error", () => {
    expect(parse().meetings).toEqual([]);
    expect(() => parseMeetingListing("iqm2", T, "<html>Sign in</html>")).toThrow(MeetingParseError);
  });
});

describe("iQM2 addresses and pace", () => {
  it("asks one page for the whole window, on the tenant's calendar only", () => {
    const url = meetingListingUrl("iqm2", T, "2025-12-03");
    expect(url).toBe(`https://${T}.iqm2.com/Citizens/Calendar.aspx?From=12/3/2025&To=12/31/2026`);
    expect(urlMatchesTenant("iqm2", T, url)).toBe(true);
    expect(urlMatchesTenant("iqm2", "othertown", url)).toBe(false);
    expect(urlMatchesTenant("iqm2", T, `https://${T}.iqm2.com/Citizens/Default.aspx`)).toBe(false);
    expect(nextListingUrl("iqm2", T, "2025-12-03", 0, page())).toBeNull();
  });

  it("names the tenant of any of its pages, not the vendor's own", () => {
    expect(meetingTenant("http://SampletownNY.iqm2.com/Citizens/Default.aspx")).toEqual({
      platform: "iqm2",
      tenant: T,
    });
    expect(meetingTenant("https://www.iqm2.com/")).toBeNull();
  });

  it("waits a minute between requests and stops at the first refusal", () => {
    expect(platformDelayMs("iqm2", 2_000)).toBe(60_000);
    expect(maxPlatformDelayMs("iqm2")).toBe(60_000);
    expect(maxPlatformDelayMs("legistar")).toBe(30_000);
    expect(isRefusal("iqm2", "wall_403")).toBe(true);
    const gone = { status: 200, isFile: true, wall: false, body: "User-agent: *\nDisallow:" };
    expect(strictRobotsFailure("iqm2", gone)).toBe("robots_changed");
  });

  it("is loaded since its hand check passed (docs/audits/iqm2-meetings-check-2026-12-24)", () => {
    expect(UNCHECKED_MEETING_PLATFORMS).not.toContain("iqm2");
  });
});
