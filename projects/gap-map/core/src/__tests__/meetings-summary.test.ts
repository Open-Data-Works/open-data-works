import { describe, expect, it } from "vitest";
import {
  QUIET_MAX,
  daysBefore,
  lateNote,
  meetingBodyKey,
  summarizeMeetings,
  type MeetingGroupRow,
  type SummarySourceRow,
} from "../meetings-summary.js";

const TODAY = "2026-12-20";

const group = (g: Partial<MeetingGroupRow> & Pick<MeetingGroupRow, "source_id" | "body">) => {
  const held = g.held ?? 0;
  const upcoming = g.upcoming ?? 0;
  return {
    platform: "civicclerk",
    n: held + upcoming,
    held,
    first_held: null,
    last_held: null,
    upcoming,
    next: null,
    ...g,
  } satisfies MeetingGroupRow;
};

const SOURCES: SummarySourceRow[] = [
  {
    id: 1,
    platform: "agendacenter",
    portal_url: "https://www.rockporttx.gov/AgendaCenter",
    read_at: "2026-12-10T03:02:12Z",
    paused: 0,
  },
  {
    id: 2,
    platform: "civicclerk",
    portal_url: "https://rockporttx.portal.civicclerk.com/",
    read_at: "2026-12-20T12:48:37Z",
    paused: 0,
  },
];

// Rockport TX as it stood on 2026-12-20: council moved from AgendaCenter to CivicClerk in 2024.
const ROCKPORT: MeetingGroupRow[] = [
  group({
    source_id: 2,
    body: "City Council",
    held: 68,
    upcoming: 13,
    first_held: "2024-10-22",
    last_held: "2026-12-08",
    next: "2027-01-12",
  }),
  group({
    source_id: 1,
    platform: "agendacenter",
    body: "City Council",
    held: 59,
    first_held: "2024-01-09",
    last_held: "2024-10-03",
  }),
  group({
    source_id: 2,
    body: "Tree and Landscape Committee",
    held: 10,
    first_held: "2024-10-22",
    last_held: "2026-09-03",
  }),
  group({
    source_id: 1,
    platform: "agendacenter",
    body: "Tree & Landscape Committee Agenda",
    held: 9,
    first_held: "2024-03-27",
    last_held: "2024-09-25",
  }),
  group({
    source_id: 1,
    platform: "agendacenter",
    body: "Parks Advisory Board",
    held: 3,
    first_held: "2024-01-22",
    last_held: "2024-04-22",
  }),
  group({
    source_id: 1,
    platform: "agendacenter",
    body: "Swimming Pool Advisory",
    held: 4,
    first_held: "2022-01-24",
    last_held: "2022-05-02",
  }),
  group({
    source_id: 2,
    body: "One Time Event",
    held: 2,
    first_held: "2025-08-14",
    last_held: "2026-02-06",
  }),
  group({
    source_id: 2,
    body: "Zoning Board of Adjustments",
    held: 2,
    first_held: "2025-07-24",
    last_held: "2025-11-18",
  }),
  group({
    source_id: 2,
    body: "Zoning Board of Adjustment",
    held: 14,
    first_held: "2025-02-20",
    last_held: "2026-11-05",
  }),
];

describe("meetingBodyKey", () => {
  it.each([
    ["Tree & Landscape Committee Agenda", "Tree and Landscape Committee"],
    ["CITY COUNCIL MEETINGS", "City Council"],
    ["Café  Board", "Cafe Board"],
    ["City Council - Regular", "City  Council: Regular"],
  ])("merges %s with %s", (a, b) => {
    expect(meetingBodyKey(a)).toBe(meetingBodyKey(b));
  });

  // Only exact matches after folding: a "... Board" and a "... Commission" can be different bodies.
  it.each([
    ["City Council", "Planning Commission"],
    ["Parks and Recreation Board", "Parks and Recreation Commission"],
    ["Planning and Zoning", "Planning and Zoning Commission"],
    ["Zoning Board of Adjustments", "Zoning Board of Adjustment"],
    ["City Council Committee", "City Council"],
  ])("keeps %s apart from %s", (a, b) => {
    expect(meetingBodyKey(a)).not.toBe(meetingBodyKey(b));
  });

  it("never empties a name that is only a noise word", () => {
    expect(meetingBodyKey("Meeting")).toBe("meeting");
    expect(meetingBodyKey("")).toBe("");
  });
});

describe("summarizeMeetings", () => {
  it("merges boards across sources and names each by its most common spelling", () => {
    const s = summarizeMeetings(ROCKPORT, SOURCES, TODAY);
    const council = s.bodies.find((b) => b.name === "City Council")!;
    expect(council).toMatchObject({
      held: 127,
      first: "2024-01-09",
      last: "2026-12-08",
      upcoming: 13,
      next: "2027-01-12",
      platforms: ["civicclerk", "agendacenter"],
    });
    const tree = s.bodies.find((b) => b.name.startsWith("Tree"))!;
    expect(tree).toMatchObject({ name: "Tree and Landscape Committee", held: 19 });
    // A plural is another name: not merged (only exact matches after folding).
    expect(s.bodies.filter((b) => b.name.startsWith("Zoning")).map((b) => b.held)).toEqual([14, 2]);
    // Most meetings first.
    expect(s.bodies[0]!.name).toBe("City Council");
  });

  it("warns about boards gone quiet while another is current, most recent first, at least 3 held", () => {
    const s = summarizeMeetings(ROCKPORT, SOURCES, TODAY);
    expect(s.quiet).toEqual([
      { name: "Parks Advisory Board", last: "2024-04-22", governing: false },
      { name: "Swimming Pool Advisory", last: "2022-05-02", governing: false },
    ]);
    // One Time Event has 2 meetings: its silence means nothing.
    expect(s.quiet.map((q) => q.name)).not.toContain("One Time Event");
  });

  it("names the boards a source went quiet on while another source still has them", () => {
    const s = summarizeMeetings(ROCKPORT, SOURCES, TODAY);
    const ac = s.sources.find((x) => x.platform === "agendacenter")!;
    expect(ac).toMatchObject({
      platform_name: "AgendaCenter",
      host: "rockporttx.gov",
      held: 75,
      read_at: "2026-12-10",
      last: "2024-10-03",
      quiet_since: "2024-10-03",
    });
    expect(ac.stale_bodies).toEqual([
      { name: "City Council", last: "2024-10-03" },
      { name: "Tree and Landscape Committee", last: "2024-09-25" },
    ]);
    const cc = s.sources.find((x) => x.platform === "civicclerk")!;
    expect(cc).toMatchObject({ quiet_since: null, stale_bodies: [], held: 96 + 13 });
  });

  it("says nothing is quiet when nothing at all is current", () => {
    const old = ROCKPORT.map((g) => ({
      ...g,
      last_held: g.last_held && g.last_held > "2024-06-01" ? "2024-06-01" : g.last_held,
    }));
    const s = summarizeMeetings(old, SOURCES, TODAY);
    expect(s.quiet).toEqual([]);
    expect(s.sources.every((x) => x.quiet_since === null && x.stale_bodies.length === 0)).toBe(
      true,
    );
  });

  it("puts the governing body first, in the list and in the warnings", () => {
    const stale = ROCKPORT.filter((g) => g.source_id === 1).map((g) => g);
    const current = group({
      source_id: 2,
      body: "Planning Commission",
      held: 30,
      last_held: "2026-12-01",
      first_held: "2025-01-01",
    });
    const workshop = group({
      source_id: 2,
      body: "City Council Workshop",
      held: 1,
      last_held: "2025-07-29",
      first_held: "2025-07-29",
    });
    const s = summarizeMeetings([...stale, current, workshop], SOURCES, TODAY, (n) =>
      n.startsWith("City Council"),
    );
    expect(s.bodies[0]).toMatchObject({ name: "City Council", governing: true });
    // Only the busiest governing board leads; a one-off workshop keeps its place by count.
    expect(s.bodies.at(-1)).toMatchObject({ name: "City Council Workshop", governing: true });
    expect(s.quiet[0]).toEqual({ name: "City Council", last: "2024-10-03", governing: true });
  });

  it("caps the warnings", () => {
    const many = Array.from({ length: QUIET_MAX + 4 }, (_, i) =>
      group({ source_id: 1, body: `Board ${i}`, held: 5, last_held: `2023-0${(i % 9) + 1}-01` }),
    );
    const s = summarizeMeetings(
      [...many, group({ source_id: 2, body: "Council", held: 4, last_held: "2026-12-01" })],
      SOURCES,
      TODAY,
    );
    expect(s.quiet).toHaveLength(QUIET_MAX);
  });

  it("handles a source with no meetings and an empty government", () => {
    const s = summarizeMeetings([], SOURCES, TODAY);
    expect(s.bodies).toEqual([]);
    expect(s.quiet).toEqual([]);
    expect(s.sources.map((x) => [x.held, x.last, x.quiet_since])).toEqual([
      [0, null, null],
      [0, null, null],
    ]);
    expect(s.upcoming).toEqual({ count: 0, next_date: null, next_body: null });
  });

  it("counts what is scheduled and carries the next meeting", () => {
    const s = summarizeMeetings(ROCKPORT, SOURCES, TODAY, undefined, {
      date: "2027-01-12",
      body: "City Council",
    });
    expect(s.upcoming).toEqual({ count: 13, next_date: "2027-01-12", next_body: "City Council" });
  });

  it("keeps an unparseable portal address without a host", () => {
    const s = summarizeMeetings([], [{ ...SOURCES[0]!, portal_url: "not a url" }], TODAY);
    expect(s.sources[0]!.host).toBeNull();
  });
});

describe("daysBefore", () => {
  it("crosses months and years", () => {
    expect(daysBefore("2026-01-05", 10)).toBe("2025-12-26");
    expect(daysBefore("2024-03-01", 1)).toBe("2024-02-29");
  });
});

describe("lateNote", () => {
  const today = "2026-12-24";
  it("says when a site was last read, over ten days ago or while a refusal keeps us away", () => {
    const note = "Last read December 13, 2026. New meetings may be missing.";
    expect(lateNote({ read_at: "2026-12-14T00:00:00Z", paused: 0 }, today)).toBeNull();
    expect(lateNote({ read_at: "2026-12-13T23:59:00Z", paused: 0 }, today)).toBe(note);
    expect(lateNote({ read_at: "2026-12-23T06:33:00Z", paused: 1 }, today)).toBe(
      "Last read December 23, 2026. New meetings may be missing.",
    );
    expect(lateNote({ read_at: null, paused: 0 }, today)).toBe("New meetings may be missing.");
  });
});
