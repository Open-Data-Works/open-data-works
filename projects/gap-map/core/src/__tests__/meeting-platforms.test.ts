import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  MEETING_PLATFORM_REGISTRY,
  MEETING_PLATFORM_STATUSES,
  READ_PLATFORM_IDS,
  TABLE_ONLY_PLATFORM_NAMES,
  avoidedWordsIn,
  locatedMeetingPlatforms,
  longDate,
  meetingPlatformDocs,
  meetingPlatformOf,
  placeMeetingPlatform,
  placePlatformLine,
  platformPortal,
} from "../meeting-platforms.js";
import { UNCHECKED_MEETING_PLATFORMS } from "../meetings.js";
import { UNREAD_MEETING_PLATFORMS } from "../meetings-rediscover.js";
import { releaseExportPage } from "../release-export.js";
import { governmentProfile } from "../public-site.js";
import { VENDOR_FINGERPRINTS } from "../vendors.js";
import values from "./fixtures/meeting-platform-values.json";
import { migratedD1, seedGovernments } from "./sqlite-d1.js";

const readText = readFileSync as unknown as (path: URL, encoding: "utf8") => string;
const ids = MEETING_PLATFORM_REGISTRY.map((p) => p.id);
const known = new Set([...ids, ...MEETING_PLATFORM_REGISTRY.flatMap((p) => p.labels)]);

describe("the registry is complete", () => {
  it("has every platform value the data holds (fixture: re-query it when a vendor is added)", () => {
    for (const v of [
      ...Object.keys(values.location_vendor),
      ...Object.keys(values.source_platform),
    ])
      expect(known, v).toContain(v);
  });
  it("has every platform the code can name: loader, detector, re-discovery", () => {
    for (const v of VENDOR_FINGERPRINTS.meetings) expect(known, v.label).toContain(v.label);
    for (const v of UNREAD_MEETING_PLATFORMS) expect(known, v.label).toContain(v.label);
    const read = MEETING_PLATFORM_REGISTRY.filter((p) => p.status === "read").map((p) => p.id);
    expect(read.sort()).toEqual([...READ_PLATFORM_IDS].sort());
    // A platform whose reader passes its check must change here too, or the site says otherwise.
    const inCheck = MEETING_PLATFORM_REGISTRY.filter((p) => p.status === "in_check");
    expect(inCheck.map((p) => p.id).sort()).toEqual([...UNCHECKED_MEETING_PLATFORMS].sort());
  });
  it("lists each once, by name, with known statuses, all of them in use", () => {
    expect(new Set(ids).size).toBe(ids.length);
    const names = MEETING_PLATFORM_REGISTRY.map((p) => p.name.toLowerCase());
    expect(names).toEqual([...names].sort());
    expect(new Set(MEETING_PLATFORM_REGISTRY.map((p) => p.status))).toEqual(
      new Set(MEETING_PLATFORM_STATUSES),
    );
  });
});

describe("every reason is dated and plain", () => {
  it("has a real date and a source on every entry, and the date in every reason", () => {
    for (const p of MEETING_PLATFORM_REGISTRY) {
      expect(p.checked_on, p.id).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(new Date(`${p.checked_on}T00:00:00Z`).toISOString().slice(0, 10)).toBe(p.checked_on);
      expect(p.source, p.id).not.toBe("");
      if (p.reason !== null) expect(p.reason, p.id).toContain(longDate(p.checked_on));
    }
  });
  it("gives a reason for every platform but the ones we read", () => {
    for (const p of MEETING_PLATFORM_REGISTRY)
      expect(p.reason === null, p.id).toBe(p.status === "read");
  });
  it("uses none of the avoided words, on any public surface", () => {
    for (const p of MEETING_PLATFORM_REGISTRY)
      expect(avoidedWordsIn(`${placePlatformLine(p)} ${p.source}`), p.id).toEqual([]);
    const site = new URL("../../../workers/site/public/", import.meta.url);
    const data = readText(new URL("data.html", site), "utf8");
    const section = /<h2 id="meeting-platforms">[\s\S]*?(?=<h2 )/.exec(data)?.[0] ?? "";
    expect(section).toContain("robots.txt");
    expect(avoidedWordsIn(section)).toEqual([]);
    const cut = (file: string, name: string) =>
      new RegExp(`function ${name}\\([\\s\\S]*?\\n}`).exec(
        readText(new URL(file, site), "utf8"),
      )?.[0] ?? "";
    for (const [file, name] of [
      ["app.js", "platformLine"],
      ["pages.js", "meetingPlatforms"],
    ] as const) {
      expect(cut(file, name), name).not.toBe("");
      expect(avoidedWordsIn(cut(file, name)), name).toEqual([]);
    }
  });
  it("the word check catches a word in any form, and not a harmless neighbour", () => {
    expect(avoidedWordsIn("The site refuses and blocked us; it hides them.")).toEqual([
      "refus",
      "block",
      "hid(?:e|es|ing|den)",
    ]);
    expect(avoidedWordsIn("Children in urban areas; a robots.txt badge.")).toEqual([]);
  });
});

describe("meetingPlatformOf", () => {
  it.each([
    ["https://x.civicweb.net/Portal/", "civicweb"],
    ["https://public.destinyhosted.com/46639/agenda/", "agendaquick"],
    ["https://destinyhosted.com/agenda_publish.cfm?id=1", "agendaquick"],
    ["https://x.community.highbond.com/Portal/", "diligent"],
    ["https://x.community.diligentoneplatform.com/portal/", "diligent"],
    ["https://x.diligent.community/Portal/", "diligent"],
    ["https://x.new.swagit.com/views/1", "swagit"],
    ["https://meetings.boardbook.org/Public/Organization/1", "boardbook"],
    ["https://x.legistar.com/Calendar.aspx", "legistar"],
    ["https://x.portal.civicclerk.com/", "civicclerk"],
    ["https://www.x.example/AgendaCenter", "agendacenter"],
    // A city's leaving-site page names the platform only inside its link.
    [
      "https://www.x.example/?splash=https%3a%2f%2fx.granicus.com%2fViewPublisher.php%3fview_id%3d1&____isexternal=true",
      "granicus",
    ],
  ])("%s is %s", (url, id) => expect(meetingPlatformOf(url)?.id).toBe(id));
  it.each([
    "https://www.x.example/meetings",
    // A government's own host running the vendor's software: we read no robots.txt there.
    "http://video.x.example/ViewPublisher.php?view_id=7",
    "https://notcivicweb.net/",
    "https://swagit.com.evil.example/",
    "https://library.municode.com/fl/x/munidocs/munidocs",
    "mailto:clerk@x.example",
    "not a url",
  ])("%s is on no platform we list", (url) => expect(meetingPlatformOf(url)).toBeNull());
});

describe("platformPortal: the portal, never one item or someone else's", () => {
  const at = (
    url: string,
    name = "CITY OF ELMWOOD",
    label: string | null = "Agendas",
    website_url = "https://www.elmwood.example/",
  ) =>
    platformPortal(
      { url, label, website_url, method: "strong_label", found_on_url: website_url },
      name,
    )?.url ?? null;
  it.each([
    [
      "https://elmwoodtx.new.swagit.com/views/333/live#x",
      "https://elmwoodtx.new.swagit.com/views/333",
    ],
    [
      "https://elmwoodtx.new.swagit.com/views/744/%22",
      "https://elmwoodtx.new.swagit.com/views/744",
    ],
    ["http://elmwoodtx.swagit.com/live", "http://elmwoodtx.swagit.com/"],
    ["http://elmwoodtx.swagit.com/city-council", "http://elmwoodtx.swagit.com/city-council"],
    ["https://elmwoodtx.swagit.com/play/06152023-535", "https://elmwoodtx.swagit.com/"],
    [
      "https://elmwood.primegov.com/viewer/preview?id=1",
      "https://elmwood.primegov.com/public/portal",
    ],
    ["https://x.primegov.com/public/committees", "https://x.primegov.com/public/committees"],
    ["https://portal-x.primegov.com/", "https://portal-x.primegov.com/"],
    ["https://x.primegov.com/portal/search#tabs", "https://x.primegov.com/public/portal"],
    [
      "https://x.iqm2.com/Citizens/calendar.aspx?From=1/1/2025",
      "https://x.iqm2.com/Citizens/Default.aspx",
    ],
    [
      "https://x.diligent.community/Portal/DocumentLibrary.aspx?id=1",
      "https://x.diligent.community/Portal/",
    ],
    [
      "https://x.civicweb.net/filepro/documents/1021/",
      "https://x.civicweb.net/filepro/documents/1021/",
    ],
  ])("%s -> %s", (from, to) => expect(at(from)).toBe(to));
  it("gives nothing for one video or document on a portal not named for the government", () => {
    expect(at("http://lakecountyil.swagit.com/play/05122016-1134")).toBeNull();
  });
  it.each([
    ["https://x.civicweb.net/document/12345", "https://elmwoodtx.civicweb.net/document/12345"],
    [
      "https://x.iqm2.com/Citizens/Detail_Meeting.aspx?ID=1",
      "https://elmwoodtx.iqm2.com/Citizens/Detail_Meeting.aspx?ID=1",
    ],
    [
      "https://x.novusagenda.com/agendapublic/DisplayAgendaPDF.ashx?MeetingID=12",
      "https://elmwood.novusagenda.com/agendapublic/DisplayAgendaPDF.ashx?MeetingID=12",
    ],
    [
      "https://x.civicweb.net/Portal/MeetingInformation.aspx?Id=1",
      "https://elmwoodtx.civicweb.net/Portal/MeetingInformation.aspx?Id=1",
    ],
    [
      "https://x.civicweb.net/filepro/document/1/a",
      "https://elmwoodtx.civicweb.net/filepro/document/1/a",
    ],
    [
      "https://x.primegov.com/Public/CompiledDocument?meetingTemplateId=1",
      "https://elmwoodtx.primegov.com/Public/CompiledDocument?meetingTemplateId=1",
    ],
    ["https://x.new.swagit.com/events/123", "https://elmwoodtx.new.swagit.com/events/123"],
  ])("one item: %s gives nothing, the government's own portal its front page", (other, own) => {
    expect(at(other)).toBeNull();
    expect(at(own)).toMatch(
      /^https:\/\/elmwood[^/]*\/(?:Portal\/|Citizens\/Default\.aspx|public\/portal|agendapublic\/)?$/,
    );
  });
  it("gives nothing for a platform held back from place pages", () => {
    expect(MEETING_PLATFORM_REGISTRY.filter((p) => p.perPlace === false).map((p) => p.id)).toEqual([
      "boarddocs",
    ]);
    expect(at("https://go.boarddocs.com/tx/elmwood/Board.nsf/Public")).toBeNull();
  });
  it.each([
    "https://elmwood.granicus.com/MediaPlayer.php?view_id=1&clip_id=22",
    "https://www.granicus.com/",
    "https://www.boarddocs.com/",
    "https://www.swagit.com/",
    "https://www.agendaquick.com/",
  ])("%s is no portal", (url) => expect(at(url)).toBeNull());
  it("keeps an AgendaCenter on the government's own www. address", () => {
    const url = "https://www.elmwood.gov/AgendaCenter";
    expect(at(url)).toBe(url);
  });
  it("names the platforms the download never fills in, on the Data page too", () => {
    expect(TABLE_ONLY_PLATFORM_NAMES).toEqual(["BoardDocs", "HeyGov"]);
    const page = readText(
      new URL("../../../workers/site/public/data.html", import.meta.url),
      "utf8",
    );
    expect(page).toContain(`not filled in for ${TABLE_ONLY_PLATFORM_NAMES.join(" or ")}`);
  });
  it("gives nothing for a school board's portal", () => {
    const url = "https://x.civicweb.net/Portal/";
    expect(at(url, "COUNTY OF X", "Board of Education")).toBeNull();
    expect(at(url, "TOWN OF Y", "X County Schools")).toBeNull();
    expect(at(url, "COUNTY OF X", null)).not.toBeNull();
  });
});

describe("platformPortal: other owners and earlier years", () => {
  const at = (url: string, website_url: string, label = "Agendas") =>
    platformPortal(
      { url, label, website_url, method: "strong_label", found_on_url: website_url },
      "VILLAGE OF ELMWOOD",
    )?.url ?? null;
  const county = "https://coashwi.civicweb.net/Portal/";
  it("gives nothing for the county's portal when the website is a page on the county's site", () => {
    expect(at(county, "https://www.co.ash.example/towns/elmwood/")).toBeNull();
    const own = "https://elmwoodwi.civicweb.net/Portal/";
    expect(at(own, "https://www.co.ash.example/towns/elmwood/")).toBe(own);
    // A homepage kept at a path is still a homepage.
    for (const w of ["https://www.vow.example/", "https://www.vow.example/Main/Home"])
      expect(at(county, w)).toBe(county);
  });
  it("gives nothing for a link to earlier years only", () => {
    const w = "https://www.elmwood.example/";
    for (const label of ["Meetings - Portal (Old)", "Archived Agendas", "2025 or Prior Agendas"])
      expect(at(county, w, label), label).toBeNull();
    expect(at(county, w, "Watch Past Public Meetings")).toBe(county);
    const url = "https://oldlyme.civicweb.net/Portal/";
    const lyme = (label: string) =>
      platformPortal(
        { url, label, website_url: w, method: "strong_label", found_on_url: w },
        "TOWN OF OLD LYME",
      );
    expect(lyme("Old Lyme Agendas")?.url).toBe(url);
    expect(lyme("Old Lyme Old Agendas")).toBeNull();
  });
});

describe("platformPortal: only a portal the government's own site points at", () => {
  const at = (found_on_url: string | null, method = "strong_label") =>
    platformPortal(
      {
        url: "https://elmwood.civicweb.net/Portal/",
        label: "Agendas",
        website_url: "https://www.elmwood.example/",
        method,
        found_on_url,
      },
      "CITY OF ELMWOOD",
    );
  it.each(["/", "", "/index.php", "/27/Government", "/departments/city-clerk", "/City-Hall"])(
    "a link on %s counts",
    (path) => expect(at(`https://www.elmwood.example${path}`)).not.toBeNull(),
  );
  it.each(["/Departments/GeneralServices.aspx", "/document_center/index.php", "/239/Police"])(
    "a link on %s does not",
    (path) => expect(at(`https://www.elmwood.example${path}`)).toBeNull(),
  );
  it("a portal found by a web search, or with no page that links it, does not", () => {
    expect(at("https://www.elmwood.example/", "research")).toBeNull();
    expect(at(null)).toBeNull();
    expect(at("sitemap")).not.toBeNull();
  });
});

async function seeded() {
  const { db, sqlite } = await migratedD1();
  const run = (sql: string, ...p: unknown[]) => sqlite.prepare(sql).all(...p);
  const govs = [
    ["1", "CITY OF ONE"], // crawl found a CivicWeb link we could not open
    ["2", "CITY OF TWO"], // confirmed Swagit page
    ["3", "CITY OF THREE"], // Legistar read, and an old Municode link
    ["4", "CITY OF FOUR"], // own page confirmed, an iQM2 link beside it
    ["5", "CITY OF FIVE"], // CivicWeb link from a website it no longer has
    ["6", "CITY OF SIX"], // rejected CivicWeb link
    ["7", "CITY OF SEVEN"], // Legistar located, shared, so not read here
  ] as const;
  seedGovernments(
    sqlite,
    govs.map(([id, name]) => ({ id, name, state: "TX", status: "found" })),
  );
  for (const [id] of govs)
    run(
      `INSERT INTO website_candidates (id, government_id, url, source, found_at, verdict, verified_at)
       VALUES (?, ?, 'https://x.example/', 'manual', 'x', 'accepted', '2026-10-02')`,
      Number(id),
      id,
    );
  run(
    `INSERT INTO website_candidates (id, government_id, url, source, found_at, verdict)
     VALUES (55, '5', 'https://old.example/', 'manual', 'x', 'rejected')`,
  );
  run(
    `UPDATE government_websites SET candidate_id = CAST(government_id AS INTEGER), website_url = 'https://x.example/'`,
  );
  const loc = (
    id: number,
    gov: string,
    cand: number,
    url: string,
    verdict: string,
    found = false,
  ) => {
    run(
      `INSERT INTO essential_locations (id, government_id, website_candidate_id, category, url,
         host_kind, method, label, score, verdict, found_at, found_on_url)
       VALUES (?, ?, ?, 'meetings', ?, 'vendor', 'strong_label', 'Agendas', 0.8, ?, 'x', 'https://x.example/')`,
      id,
      gov,
      cand,
      url,
      verdict,
    );
    if (found)
      run(
        `INSERT INTO government_essentials VALUES (?, 'meetings', ?, 'found', ?, 'x')`,
        gov,
        cand,
        id,
      );
  };
  loc(1, "1", 1, "https://one.civicweb.net/Portal/", "unreadable");
  loc(2, "2", 2, "https://two.new.swagit.com/views/9/live", "confirmed", true);
  loc(3, "3", 3, "https://three.municodemeetings.com/", "confirmed", true);
  loc(33, "3", 3, "https://three.legistar.com/Calendar.aspx", "confirmed");
  loc(4, "4", 4, "https://x.example/meetings", "confirmed", true);
  loc(44, "4", 4, "https://four.iqm2.com/Citizens/", "unreadable");
  loc(5, "5", 55, "https://five.civicweb.net/Portal/", "unreadable");
  loc(6, "6", 6, "https://six.civicweb.net/Portal/", "rejected");
  loc(7, "7", 7, "https://seven.legistar.com/Calendar.aspx", "confirmed", true);
  for (const [id, gov, l, status] of [
    [1, "3", 33, "active"],
    [2, "7", 7, "shared"],
  ] as const)
    run(
      `INSERT INTO meeting_sources (id, government_id, website_candidate_id, essential_location_id,
         platform, tenant, portal_url, status, created_at)
       VALUES (?, ?, ?, ?, 'legistar', ?, 'https://x.legistar.com/', ?, 'x')`,
      id,
      gov,
      Number(gov),
      l,
      `t${gov}`,
      status,
    );
  return { db, sqlite };
}

describe("what each government gets", () => {
  it("place line: only for a located page on a platform we do not read", async () => {
    const { db } = await seeded();
    expect(await placeMeetingPlatform(db, "1")).toMatchObject({
      platform: "civicweb",
      url: "https://one.civicweb.net/Portal/",
      checked_on: "2026-12-23",
    });
    expect(await placeMeetingPlatform(db, "2")).toMatchObject({
      platform: "swagit",
      url: "https://two.new.swagit.com/views/9",
    });
    for (const id of ["3", "4", "5", "6", "7", "none"])
      expect(await placeMeetingPlatform(db, id), id).toBeNull();
  });

  it("directory column: the platform we read first, then the located page's", async () => {
    const { db } = await seeded();
    const found = await locatedMeetingPlatforms(db, ["1", "2", "3", "4", "5", "6", "7"]);
    const want = { 1: "civicweb", 2: "swagit", 3: "legistar", 7: "legistar" };
    expect(Object.fromEntries([...found].map(([id, l]) => [id, l.platform.id]))).toEqual(want);
    const page = await releaseExportPage(db, "", 100);
    expect(
      Object.fromEntries(
        page.rows
          .filter((r) => r["meetings_platform"] !== null)
          .map((r) => [r["government_id"], r["meetings_platform"]]),
      ),
    ).toEqual(want);
  });

  it("a source whose last load failed still counts as read: its meetings stay published", async () => {
    const { db, sqlite } = await seeded();
    sqlite.prepare("UPDATE meeting_sources SET status = 'failing' WHERE id = 1").all();
    expect((await locatedMeetingPlatforms(db, ["3"])).get("3")).toMatchObject({ reading: true });
    expect((await governmentProfile(db, "3"))!.meetings_platform).toBeNull();
  });

  it("profile: carries the line, and calls meetings linked, not missing", async () => {
    const { db } = await seeded();
    const one = (await governmentProfile(db, "1"))!;
    expect(one.meetings_platform?.line).toContain("is on CivicWeb. On December 23, 2026,");
    expect(one.topics.find((t) => t.id === "meetings")).toMatchObject({
      status: "linked",
      section: "meetings",
    });
    const six = (await governmentProfile(db, "6"))!;
    expect(six.meetings_platform).toBeNull();
    expect(six.topics.find((t) => t.id === "meetings")?.status).toBe("not_found");
  });

  it("the Data page's list carries every platform", () => {
    expect(meetingPlatformDocs().map((p) => p.id)).toEqual(ids);
  });
});
