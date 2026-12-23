import { describe, expect, it } from "vitest";
import { recordFlowRun } from "../flow-runs.js";
import {
  PAGE_EXTRACTOR_VERSION,
  extractStateMeetingPages,
  listPageExtractions,
} from "../meetings-page.js";
import {
  SUBPAGE_KINDS,
  SUBPAGE_READ_STATUSES,
  listUndatedPages,
  meetingSubpages,
  parseSubpageRead,
  recordSubpageRead,
} from "../meetings-subpages.js";
import { migratedD1 } from "./sqlite-d1.js";

const PAGE = "https://www.town.gov/government/meetings";
const NOW = new Date("2026-12-23T00:00:00Z");
const pick = (html: string, max = 10, page = PAGE) =>
  meetingSubpages(html, page, NOW, max).map((p) => [p.kind, p.url]);

describe("meetingSubpages", () => {
  it("takes the newest year first, two pages by default", () => {
    const html = `<a href="/m/2024">2024 Minutes</a><a href="/m/2026">2026 Minutes</a>
      <a href='/m/2025'>2025</a><a href=/m/2027>2027 Agendas</a>`;
    expect(meetingSubpages(html, PAGE, NOW).map((p) => p.url)).toEqual([
      "https://www.town.gov/m/2026",
      "https://www.town.gov/m/2025",
    ]);
    expect(pick(html).at(-1)).toEqual(["next_year", "https://www.town.gov/m/2027"]);
  });

  it("orders every kind as SUBPAGE_KINDS lists them", () => {
    const html = `
      <a href="/government/meetings/planning">Planning Commission</a>
      <a href="/post/1">March 3, 2026 Agenda</a>
      <a href="/a/2027">2027 Agendas</a>
      <a href="/government/meetings/all">Agendas and Minutes</a>
      <a href="/government/meetings/council">Town Council</a>
      <a href="/a/2026">2026 Agendas</a>`;
    expect(pick(html).map(([k]) => k)).toEqual([...SUBPAGE_KINDS]);
  });

  it("never leaves the site, opens a file, a sign-in or the page itself", () => {
    const html = `
      <a href="https://other.gov/2026-agendas">2026 Agendas</a>
      <a href="/files/2026-minutes.pdf">2026 Minutes</a>
      <a href="/login?next=/minutes">2026 Minutes</a>
      <a href="${PAGE}#2026">2026 Minutes</a>
      <a href="mailto:clerk">2026 Minutes</a>
      <a href="/minutes/clerk%40town.gov">2026 Minutes</a>
      <a href="javascript:void(0)">2026 Minutes</a>
      <a href="http://[bad">2026 Minutes</a>
      <a href="https://town.gov/ok">2026 Minutes</a>`;
    expect(pick(html)).toEqual([["year", "https://town.gov/ok"]]);
  });

  it("leaves pages about something else", () => {
    const html = `<a href="/x1">2026 Budget Meeting</a><a href="/x2">Meeting Calendar</a>
      <a href="/x3">2026 Meeting Schedule</a><a href="/x4">Parks</a><a href="/x5">2026 Fair</a>`;
    expect(pick(html)).toEqual([]);
  });

  it("follows a menu entry only when it is a year's list", () => {
    const html = `<nav><a href="/council">Council Agendas</a><a href="/y">2026 Agendas</a></nav>
      <navigation-menu></navigation-menu><script>var a='<a href="/s">2026 Agendas</a>'</script>`;
    expect(pick(html)).toEqual([["year", "https://www.town.gov/y"]]);
  });

  it("stays fast on hostile markup", () => {
    const start = Date.now();
    pick("<a ".repeat(200_000));
    pick("<script".repeat(100_000));
    pick('<a href="/m">'.repeat(50_000));
    expect(Date.now() - start).toBeLessThan(5_000);
  });
});

describe("listUndatedPages", () => {
  it("lists the pages read without a dated meeting, for governments that have none", async () => {
    const { db, sqlite } = await migratedD1();
    const at = "2026-12-20T00:00:00Z";
    sqlite.exec(`INSERT INTO source_snapshots (id, source, source_url, r2_key, sha256, bytes, fetched_at)
      VALUES (1, 'census_gus', 'x', 'k1', 's', 1, '${at}')`);
    const add = (id: string, loc: number) => {
      sqlite.exec(`
        INSERT INTO governments (id, name, gov_type, state, population, snapshot_id, updated_at)
          VALUES ('${id}', 'TOWN OF ${id}', 'township', 'WI', 900, 1, '${at}');
        INSERT INTO website_candidates (id, government_id, url, source, verdict, found_at)
          VALUES (${loc}, '${id}', 'https://t${id}.gov', 'manual', 'accepted', '${at}');
        INSERT INTO government_websites (government_id, status, website_url, candidate_id, updated_at)
          VALUES ('${id}', 'found', 'https://t${id}.gov', ${loc}, '${at}');
        INSERT INTO essential_locations (id, government_id, website_candidate_id, category, url,
            host_kind, method, score, verdict, found_at)
          VALUES (${loc}, '${id}', ${loc}, 'meetings', 'https://t${id}.gov/m', 'own_site',
            'link_text', 1, 'confirmed', '${at}');`);
    };
    const run = (id: string, loc: number, status: string, method = PAGE_EXTRACTOR_VERSION) =>
      recordFlowRun(db, {
        flow: "meetings_page_extract",
        subjectId: id,
        status,
        method,
        detail: { location_id: loc, document_links: 4 },
      });
    for (const [id, loc] of [
      ["1", 11],
      ["2", 12],
      ["3", 13],
      ["4", 14],
    ] as const)
      add(id, loc);
    await run("1", 11, "no_meetings");
    await run("2", 12, "extracted");
    await run("3", 13, "no_meetings", "page-v1");
    await run("4", 14, "no_evidence");
    const items = await listUndatedPages(db, { state: "WI" });
    expect(items).toEqual([
      {
        location_id: 11,
        government_id: "1",
        name: "TOWN OF 1",
        population: 900,
        url: "https://t1.gov/m",
        document_links: 4,
      },
    ]);
    expect(await listUndatedPages(db, { state: "WI", afterId: 11 })).toEqual([]);
    expect(await listUndatedPages(db, { state: "PA" })).toEqual([]);
  });
});

describe("recordSubpageRead", () => {
  const AT = "2026-12-23T10:00:00Z";
  const list = (...dates: string[]) =>
    dates.map((d) => `<a href="/files/${d}.pdf">${d} Agenda</a><br>`).join("");
  const read = (over: Record<string, unknown> = {}) => ({
    location_id: 11,
    fetched_at: AT,
    pages: [
      { url: "https://www.t1.gov/m", html: '<a href="/m/2026">2026</a>' },
      { url: "https://t1.gov/m/2026", html: list("2026-10-06", "2026-11-03") },
      { url: "https://t1.gov/m/2025", html: list("2025-12-02") },
    ],
    ...over,
  });
  async function setup() {
    const { db, sqlite } = await migratedD1();
    sqlite.exec(`
      INSERT INTO source_snapshots (id, source, source_url, r2_key, sha256, bytes, fetched_at)
        VALUES (1, 'census_gus', 'x', 'k1', 's', 1, '${AT}');
      INSERT INTO governments (id, name, gov_type, state, population, snapshot_id, updated_at)
        VALUES ('1', 'TOWN OF 1', 'township', 'WI', 900, 1, '${AT}');
      INSERT INTO website_candidates (id, government_id, url, source, verdict, found_at)
        VALUES (5, '1', 'https://t1.gov', 'manual', 'accepted', '${AT}');
      INSERT INTO government_websites (government_id, status, website_url, candidate_id, updated_at)
        VALUES ('1', 'found', 'https://t1.gov', 5, '${AT}');
      INSERT INTO essential_locations (id, government_id, website_candidate_id, category, url,
          host_kind, method, score, verdict, found_at)
        VALUES (11, '1', 5, 'meetings', 'https://t1.gov/m', 'own_site', 'link_text', 1,
          'confirmed', '${AT}');`);
    const files = new Map<string, unknown>();
    const bucket = {
      put: async (key: string, data: Uint8Array) => {
        files.set(key, JSON.parse(new TextDecoder().decode(data)));
      },
    } as unknown as R2Bucket;
    const store = (body: unknown) => {
      const p = parseSubpageRead(body);
      if (!p.ok) throw new Error(p.error);
      return recordSubpageRead(db, bucket, p.input, NOW);
    };
    const current = async () =>
      (await listPageExtractions(db, { state: "WI" })).map((r) => [r.meeting_date, r.page_url]);
    return { db, bucket, sqlite, files, store, current };
  }

  it("stores a visit as one snapshot, with every page's rows current", async () => {
    const { files, store, current } = await setup();
    const out = await store(read());
    expect(out).toMatchObject({ status: "extracted", rows: 3, inserted: 3 });
    expect([...files.values()]).toEqual([{ url: "https://t1.gov/m", ...read() }]);
    expect(await current()).toEqual(
      expect.arrayContaining([
        ["2026-11-03", "https://t1.gov/m/2026"],
        ["2025-12-02", "https://t1.gov/m/2025"],
      ]),
    );
    expect(await store(read())).toMatchObject({ rows: 3, inserted: 0 }); // posted twice
    expect(await current()).toHaveLength(3);
  });

  it("replaces the last visit's rows with the next one's, but not with a read of nothing", async () => {
    const { store, current } = await setup();
    await store(read());
    const page = (html: string) => [read().pages[0], { url: "https://t1.gov/m/2026", html }];
    await store(read({ fetched_at: "2026-12-30T10:00:00Z", pages: page(list("2026-12-01")) }));
    expect(await current()).toEqual([["2026-12-01", "https://t1.gov/m/2026"]]);
    const none = await store(
      read({ fetched_at: "2027-01-06T10:00:00Z", pages: page("<p>hi</p>") }),
    );
    expect(none.status).toBe("no_meetings");
    expect(await current()).toHaveLength(1);
    expect(SUBPAGE_READ_STATUSES).toContain(none.status);
  });

  it("stores nothing when the page now answers from another site", async () => {
    const { files, store, current } = await setup();
    const out = await store(
      read({ pages: [{ url: "https://county.gov/m", html: list("2026-10-06") }] }),
    );
    expect(out.status).toBe("other_site");
    expect(files.size).toBe(0);
    expect(await current()).toEqual([]);
  });

  it("makes one row of a meeting two pages list, and stores a visit whole or not at all", async () => {
    const { sqlite, store, current } = await setup();
    const both = `<tr><td>October 6, 2026</td><td><a href="/files/2026-10-06.pdf">Agenda</a></td>
      <td><a href="/files/min-2026-10-06.pdf">Minutes</a></td></tr>`;
    const pages = [
      { url: "https://t1.gov/m", html: list("2026-10-06") },
      { url: "https://t1.gov/m/2026", html: `<table>${both}</table>` },
    ];
    expect(await store(read({ pages }))).toMatchObject({ rows: 1, inserted: 1 });
    const [row] = sqlite
      .prepare("SELECT agenda_url, minutes_url, page_url FROM page_meeting_extractions")
      .all();
    expect(row).toEqual({
      agenda_url: "https://t1.gov/files/2026-10-06.pdf",
      minutes_url: "https://t1.gov/files/min-2026-10-06.pdf",
      page_url: "https://t1.gov/m",
    });
    sqlite.exec(`CREATE TRIGGER full BEFORE INSERT ON page_meeting_extractions
      WHEN NEW.meeting_date = '2025-12-02' BEGIN SELECT RAISE(ABORT, 'full'); END;`);
    await expect(store(read({ fetched_at: "2026-12-30T10:00:00Z" }))).rejects.toThrow();
    expect(await current()).toHaveLength(1);
  });

  it("keeps the state re-extract from replacing them with the page's own few", async () => {
    const { db, bucket, sqlite, store, current } = await setup();
    const again = () =>
      extractStateMeetingPages(
        db,
        bucket,
        { state: "WI", afterId: 0, limit: 10, dryRun: true },
        NOW,
      );
    expect(await again()).toMatchObject({ scanned: 1, bySubpages: 0 });
    await store(read());
    expect(await again()).toMatchObject({ scanned: 0, bySubpages: 1 });
    expect(await current()).toHaveLength(3);
    sqlite.exec(`UPDATE flow_runs SET method = 'page-v1'`); // a new version reads the page again
    expect(await again()).toMatchObject({ scanned: 1, bySubpages: 0 });
  });

  it("stores nothing for a location that no longer stands", async () => {
    const { sqlite, files, store } = await setup();
    sqlite.exec(`UPDATE government_websites SET status = 'unresolved'`);
    expect((await store(read())).status).toBe("stale_location");
    expect(files.size).toBe(0);
  });

  it("refuses another site's page, a private address and a read without a page", () => {
    const [home, sub] = read().pages;
    for (const bad of [
      null,
      read({ location_id: 0 }),
      read({ fetched_at: "today" }),
      read({ pages: [] }),
      read({ pages: [home, sub, sub, sub] }),
      read({ pages: [home, { url: "https://other.gov/m", html: "" }] }),
      read({ pages: [home, { url: "https://t1.gov/m?email=a@b.test", html: "" }] }),
      read({ pages: [home, { url: "ftp://t1.gov/m", html: "" }] }),
      read({ pages: [home, { url: "https://t1.gov/m" }] }),
    ])
      expect(parseSubpageRead(bad).ok).toBe(false);
  });
});
