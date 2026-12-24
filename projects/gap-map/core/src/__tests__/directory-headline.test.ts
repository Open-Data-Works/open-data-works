// rulings/directory-not-found v2, sections 4 to 6, on real SQLite with the migrations: the status
// page's counts, the not_found receipt, the directory readme and TRUST.md's coverage text.
import { describe, expect, it } from "vitest";
import { answerSplit } from "../directory-answers.js";
import {
  countRelease,
  releaseCoverage,
  renderDirectoryReadme,
  shapeReleaseRows,
  type ReleaseGovernmentRow,
} from "../release-export.js";
import { renderTrustPage } from "../release-v1.js";
import { SEARCH_STEP_MAX_URLS, searchReceipt, searchRecordOf, trustStatus } from "../trust.js";
import { migratedD1, seedGovernments } from "./sqlite-d1.js";

const NOW = new Date("2026-12-09T00:00:00Z");

async function seeded() {
  const { db, sqlite } = await migratedD1();
  seedGovernments(sqlite, [
    { id: "1", name: "Site Township", status: "found", population: 1000 },
    { id: "2", name: "None Township", status: "confirmed_none", population: 100 },
    { id: "3", name: "Searched Township", status: "none_found", population: 10 },
    { id: "4", name: "Open Township", population: 1 },
    { id: "5", name: "Dissolved Township", population: 0 },
    { id: "6", name: "Meetings No Site Township", population: 5 },
  ]);
  sqlite.exec(`
    UPDATE governments SET is_active = 0 WHERE id = '5';
    INSERT INTO source_snapshots (id, source, source_url, r2_key, sha256, bytes, fetched_at)
    VALUES (5, 'website_research', 'https://claude.ai/code/session_redacted02', 'sources/r/x.json',
            'e', 10, '2026-12-01');
    INSERT INTO flow_runs (id, flow, subject_id, status, detail, ran_at) VALUES
      (7, 'website_research', '3', 'not_found',
       '{"snapshot_id":5,"searched_at":"2026-11-30T09:00:00.000Z","version":"standard-search-v1","queries":4}',
       '2026-12-01T00:00:00.000Z'),
      (8, 'website_research', '4', 'not_found', NULL, '2025-10-01T00:00:00.000Z'),
      (9, 'website_research', '1', 'not_found', NULL, '2026-12-01T00:00:00.000Z'),
      (10, 'website_verify', '4', 'not_found', NULL, '2026-12-01T00:00:00.000Z');
  `);
  return { db, sqlite };
}

describe("trustStatus: the directory's answers on one base", () => {
  it("counts every government, dissolved ones included, by the four answers", async () => {
    const { db } = await seeded();
    const s = await trustStatus(db, NOW);
    expect(s.directory).toEqual({
      governments: { website: 1, none: 1, not_found: 1, not_searched: 2, dissolved: 1 },
      population: { website: 1000, none: 100, not_found: 10, not_searched: 6, dissolved: 0 },
    });
    // The status page's other numbers stay on active governments.
    expect(s.totals.governments).toBe(5);
  });

  it("counts a later layer only for governments with a website", async () => {
    const { db, sqlite } = await seeded();
    sqlite.exec(`
      INSERT INTO website_candidates (id, government_id, url, source, found_at)
      VALUES (1, '1', 'https://a.gov/', 'cisa_dotgov', '2026-10-01');
      INSERT INTO meeting_sources (id, government_id, website_candidate_id, platform, tenant,
                                   portal_url, created_at)
      VALUES (1, '1', 1, 'legistar', 'a', 'https://a.legistar.com/', '2026-11-01'),
             (2, '6', 1, 'legistar', 'b', 'https://b.legistar.com/', '2026-11-01');
      INSERT INTO meetings (id, government_id, meeting_source_id, platform, vendor_event_id,
                            meeting_date, snapshot_id, first_seen_at, updated_at)
      VALUES (1, '1', 1, 'legistar', 'm1', '2026-11-01', 1, '2026-11-01', '2026-11-01'),
             (2, '6', 2, 'legistar', 'm2', '2026-11-01', 1, '2026-11-01', '2026-11-01');
    `);
    const s = await trustStatus(db, NOW);
    const meetings = s.datasets.find((d) => d.key === "meetings");
    expect(meetings).toMatchObject({ governments: 2, governmentsWithWebsite: 1 });
    expect(s.datasets.find((d) => d.key === "websites")?.governmentsWithWebsite).toBeNull();
  });
});

describe("searchReceipt", () => {
  it("reads a not_found run with its government, date, version and answer today", async () => {
    const { db } = await seeded();
    const r = await searchReceipt(db, 7, NOW);
    expect(r).toMatchObject({
      runId: 7,
      government: { id: "3", name: "Searched Township", govType: "township", county: "ADAMS" },
      searchedAt: "2026-11-30T09:00:00.000Z",
      recordedAt: "2026-12-01T00:00:00.000Z",
      version: "standard-search-v1",
      queryCount: 4,
      currentAnswer: "not_found",
      counts: true,
      snapshot: { id: 5, r2Key: "sources/r/x.json" },
    });
  });

  it("says when a search is over a year old, or a website was found since", async () => {
    const { db } = await seeded();
    expect(await searchReceipt(db, 8, NOW)).toMatchObject({
      counts: false,
      currentAnswer: "not_searched",
      searchedAt: "2025-10-01T00:00:00.000Z",
      version: null,
      queryCount: null,
      snapshot: null,
    });
    expect((await searchReceipt(db, 9, NOW))?.currentAnswer).toBe("website");
  });

  it("is only for website_research not_found runs", async () => {
    const { db } = await seeded();
    expect(await searchReceipt(db, 10, NOW)).toBeNull();
    expect(await searchReceipt(db, 999, NOW)).toBeNull();
  });
});

describe("searchRecordOf", () => {
  const many = Array.from({ length: SEARCH_STEP_MAX_URLS + 5 }, (_, k) => `https://x.example/${k}`);
  const file = {
    session: "https://claude.ai/code/session_redacted02",
    not_found: [
      {
        government_id: "3",
        searched_at: "2026-11-30T09:00:00.000Z",
        version: "standard-search-v1",
        queries: ["a", 7, "b"],
        steps: {
          registries: {
            checked: 4,
            answered: 2,
            naming: ["https://county.example/towns", "Jane Roe, clerk", "javascript:alert(1)"],
            walls: ["https://walled.example/"],
            gaps: ["Wikipedia article not found"],
          },
          web_search: {
            checked: 4,
            answered: 40,
            naming: many,
            walls: [],
            gaps: [],
            note: "PRIVATE STEP NOTE about Jane Roe",
            results: [{ title: "Jane Roe, resident", url: "https://news.example/" }],
          },
          hosting_platforms: "free text from an older file",
        },
        note: "PRIVATE NOTE",
      },
    ],
  };

  it("keeps only counts, web addresses and queries: no session, note or free text", () => {
    const r = searchRecordOf(file, "3");
    expect(r?.queries).toEqual(["a", "b"]);
    expect(r?.steps).toEqual([
      {
        step: "registries",
        checked: 4,
        answered: 2,
        naming: ["https://county.example/towns"],
        walls: ["https://walled.example/"],
        gaps: 1,
      },
      {
        step: "web_search",
        checked: 4,
        answered: 40,
        naming: many.slice(0, SEARCH_STEP_MAX_URLS),
        walls: [],
        gaps: 0,
      },
      { step: "hosting_platforms", checked: null, answered: null, naming: [], walls: [], gaps: 0 },
    ]);
    expect(JSON.stringify(r)).not.toMatch(
      /session_private|PRIVATE|Jane Roe|javascript|news\.example/,
    );
  });

  it("returns null for another government or a file of another shape", () => {
    expect(searchRecordOf(file, "4")).toBeNull();
    expect(searchRecordOf({ items: [] }, "3")).toBeNull();
    expect(searchRecordOf(null, "3")).toBeNull();
    expect(searchRecordOf([file], "3")).toBeNull();
  });
});

describe("the directory readme and TRUST.md", () => {
  const g = (id: string, over: Partial<ReleaseGovernmentRow>): ReleaseGovernmentRow => ({
    government_id: id,
    census_gid: null,
    name: id,
    gov_type: "township",
    state: "OH",
    county_name: null,
    fips_state: null,
    fips_county: null,
    fips_place: null,
    population: 100,
    is_active: 1,
    website_status: "unresolved",
    website_url: null,
    candidate_source: null,
    candidate_verdict: null,
    candidate_verified_at: null,
    candidate_reasons: null,
    candidate_http_status: null,
    not_found_run_id: null,
    not_found_searched_at: null,
    ...over,
  });
  const rows = shapeReleaseRows(
    [
      g("1", {
        website_status: "found",
        website_url: "https://a.gov/",
        candidate_verdict: "accepted",
      }),
      g("2", { website_status: "confirmed_none" }),
      g("3", { not_found_run_id: 7, not_found_searched_at: "2026-11-30T09:00:00.000Z" }),
      g("4", { is_active: 0 }),
    ],
    [],
  );
  const counts = countRelease(rows);
  const coverage = releaseCoverage(rows);

  it("states the headline, a counts table matching it, the search and the later layers' base", () => {
    const md = renderDirectoryReadme({
      version: "2026.12",
      generatedAt: "2026-12-09T00:00:00Z",
      counts,
      coverage,
    });
    expect(md).toContain(
      "Answered 75.0% (3 of 4 governments): with a website 25.0% (1), none (source says so) 25.0% (1), " +
        "not found after a standard search 25.0% (1). Dissolved or merged since the Census: 25.0% (1).",
    );
    expect(md).toContain("| `not_found` |");
    expect(md).toContain("| `not_searched` | not yet answered by the standard search | 0 | 0.0% |");
    expect(md).toMatch(/\| `dissolved` \| dissolved or merged[^|]+\| 1 \| 25\.0% \|/);
    expect(md).toContain("| **all** | | **4** | 100.0% | **400** | 100.0% |");
    expect(md).toContain("including\n1 since dissolved or merged, counted as `dissolved`");
    expect(md).toContain("4. **Web search**: four fixed queries");
    expect(md).toContain("No blind check of not_found results is recorded for this export.");
    expect(md).toContain("**1 governments with a website** in this export");
    // Every status in the table adds up to the base.
    const split = answerSplit(counts.directory_status);
    expect(split.base).toBe(rows.length);
  });

  it("cites the latest blind check and says when a batch failed", () => {
    const md = (sitesFound: number) =>
      renderDirectoryReadme({
        version: "v",
        generatedAt: "t",
        counts,
        coverage,
        blindCheck: { checkedOn: "2026-12-10", sampled: 20, sitesFound, source: "docs/x.md" },
      });
    expect(md(1)).toContain("found an official site for 1. The batch passed");
    expect(md(2)).toContain("The batch **failed**");
  });

  it("TRUST.md prints the answered split when the manifest has it, the old text otherwise", () => {
    const withSplit = renderTrustPage([], { governments: rows.length, ...coverage });
    expect(withSplit).toContain("Answered 75.0% (3 of 4 governments)");
    expect(withSplit).toContain("measured\n  against the 1 governments with a website");
    const old: Record<string, unknown> = { ...coverage };
    delete old["answered_by_count"];
    delete old["answered_by_population"];
    const without = renderTrustPage([], {
      governments: rows.length,
      ...(old as Omit<typeof coverage, "answered_by_count" | "answered_by_population">),
    });
    expect(without).toContain("A government is *resolved*");
    expect(without).not.toContain("Answered");
  });
});
