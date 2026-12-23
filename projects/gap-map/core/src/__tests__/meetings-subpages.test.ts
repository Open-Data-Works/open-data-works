import { describe, expect, it } from "vitest";
import { recordFlowRun } from "../flow-runs.js";
import { PAGE_EXTRACTOR_VERSION } from "../meetings-page.js";
import { SUBPAGE_KINDS, listUndatedPages, meetingSubpages } from "../meetings-subpages.js";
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
