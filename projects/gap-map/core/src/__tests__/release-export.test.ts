import { describe, expect, it } from "vitest";
import { ESSENTIAL_CATEGORIES } from "../essentials-detect.js";
import { ESSENTIAL_STATUSES } from "../essentials-crawl.js";
import {
  RELEASE_COLUMNS,
  RELEASE_ESSENTIAL_STATUSES,
  RELEASE_PAGE_MAX,
  ReleaseExportError,
  buildReleaseManifest,
  checkReleaseRow,
  countRelease,
  emptyWarnings,
  mergeReleaseRows,
  releaseColumnType,
  releaseCoverage,
  releaseExportPage,
  shapeReleaseRows,
  toReleaseCsv,
} from "../release-export.js";
import type { ReleaseGovernmentRow, ReleaseRow } from "../release-export.js";
import { migratedD1, seedGovernments } from "./sqlite-d1.js";

const gov = (over: Partial<ReleaseGovernmentRow> = {}): ReleaseGovernmentRow => ({
  government_id: "100",
  census_gid: "39001",
  name: "Union Township",
  gov_type: "township",
  state: "OH",
  county_name: "ADAMS",
  fips_state: "39",
  fips_county: "001",
  fips_place: null,
  population: 6000,
  is_active: 1,
  website_status: "found",
  website_url: "https://union.gov/",
  candidate_source: "cisa_dotgov",
  candidate_verdict: "accepted",
  candidate_verified_at: "2026-10-02T03:04:05Z",
  ...over,
});

describe("RELEASE_COLUMNS", () => {
  it("has three columns per essential category, generated from ESSENTIAL_CATEGORIES", () => {
    for (const c of ESSENTIAL_CATEGORIES)
      expect(RELEASE_COLUMNS).toEqual(
        expect.arrayContaining([`${c}_status`, `${c}_url`, `${c}_last_verified`]),
      );
    expect(new Set(RELEASE_COLUMNS).size).toBe(RELEASE_COLUMNS.length);
    expect(RELEASE_COLUMNS.length).toBe(15 + 3 * ESSENTIAL_CATEGORIES.length);
  });

  it("carries no private provenance or contact columns", () => {
    for (const c of RELEASE_COLUMNS) expect(c).not.toMatch(/source_ref|evidence|email|phone/);
    // government_id is the one id column, and it is the public Census id.
    expect(RELEASE_COLUMNS.filter((c) => c.endsWith("_id"))).toEqual(["government_id"]);
  });

  it("types population and is_active as integers, everything else as text", () => {
    expect(RELEASE_COLUMNS.filter((c) => releaseColumnType(c) === "integer")).toEqual([
      "population",
      "is_active",
    ]);
  });

  it("folds stale into unresolved: every other essential status is exportable", () => {
    expect(RELEASE_ESSENTIAL_STATUSES).toEqual(ESSENTIAL_STATUSES.filter((s) => s !== "stale"));
  });
});

describe("shapeReleaseRows", () => {
  it("fills website fields and essentials for a found website", () => {
    const [row] = shapeReleaseRows(
      [gov()],
      [
        {
          government_id: "100",
          category: "meetings",
          status: "found",
          location_url: "https://union.gov/agendas",
          location_verified_at: "2026-11-01T00:00:00Z",
        },
        {
          government_id: "100",
          category: "budget_finance",
          status: "confirmed_none",
          location_url: null,
          location_verified_at: null,
        },
        {
          government_id: "100",
          category: "elections",
          status: "stale",
          location_url: null,
          location_verified_at: null,
        },
      ],
    );
    expect(row).toMatchObject({
      website_url: "https://union.gov/",
      website_source: "cisa_dotgov",
      website_last_verified: "2026-10-02T03:04:05Z",
      meetings_status: "found",
      meetings_url: "https://union.gov/agendas",
      meetings_last_verified: "2026-11-01T00:00:00Z",
      budget_finance_status: "confirmed_none",
      budget_finance_url: null,
      elections_status: "unresolved",
      // No row at all: unresolved.
      permits_licensing_status: "unresolved",
    });
    expect(Object.keys(row as ReleaseRow)).toEqual(RELEASE_COLUMNS);
    expect(() => checkReleaseRow(row, "r")).not.toThrow();
  });

  it("leaves website and essentials empty when no website is found", () => {
    const [row] = shapeReleaseRows(
      [gov({ website_status: "none_found", website_url: "https://old.example/" })],
      [],
    );
    expect(row?.website_url).toBeNull();
    expect(row?.website_source).toBeNull();
    expect(row?.website_last_verified).toBeNull();
    for (const c of ESSENTIAL_CATEGORIES) expect(row?.[`${c}_status`]).toBeNull();
    expect(() => checkReleaseRow(row, "r")).not.toThrow();
  });

  it("reports a found website whose candidate is not accepted", () => {
    const w = emptyWarnings();
    shapeReleaseRows([gov({ candidate_verdict: "inconclusive" })], [], w);
    expect(w.found_not_accepted).toEqual(["100"]);
  });

  it("downgrades a found essential with no confirmed location and reports it", () => {
    const w = emptyWarnings();
    const [row] = shapeReleaseRows(
      [gov()],
      [
        {
          government_id: "100",
          category: "meetings",
          status: "found",
          location_url: null,
          location_verified_at: null,
        },
      ],
      w,
    );
    expect(row?.meetings_status).toBe("unresolved");
    expect(w.essential_found_without_location).toEqual(["100:meetings"]);
  });

  it("returns nothing for an empty page", () => {
    expect(shapeReleaseRows([], [])).toEqual([]);
  });
});

describe("checkReleaseRow", () => {
  const good = () => shapeReleaseRows([gov()], [])[0] as ReleaseRow;

  it.each([
    ["mailto:clerk@union.gov", /only http/],
    ["javascript:alert(1)", /only http/],
    ["https://user:name.removed@union.gov/", /user info/],
    ["not a url", /not a URL/],
  ])("refuses the website URL %s", (url, msg) => {
    expect(() => checkReleaseRow({ ...good(), website_url: url }, "r")).toThrow(msg);
  });

  it("refuses an unsafe essential URL", () => {
    const row = { ...good(), meetings_status: "found", meetings_url: "mailto:name.removed@b.gov" };
    expect(() => checkReleaseRow(row, "r")).toThrow(ReleaseExportError);
  });

  it("refuses missing, extra and mistyped columns", () => {
    const missing: Record<string, unknown> = { ...good() };
    delete missing.name;
    expect(() => checkReleaseRow(missing, "r")).toThrow(/missing column name/);
    expect(() => checkReleaseRow({ ...good(), email: "x" }, "r")).toThrow(/unexpected/);
    expect(() => checkReleaseRow({ ...good(), population: "6000" }, "r")).toThrow(/wrong type/);
    expect(() => checkReleaseRow({ ...good(), population: 1.5 }, "r")).toThrow(/wrong type/);
  });

  it("refuses unknown statuses and a url without found", () => {
    expect(() => checkReleaseRow({ ...good(), website_status: "maybe" }, "r")).toThrow(/unknown/);
    expect(() => checkReleaseRow({ ...good(), meetings_status: "stale" }, "r")).toThrow(/valid/);
    expect(() => checkReleaseRow({ ...good(), meetings_url: "https://union.gov/m" }, "r")).toThrow(
      /exactly when/,
    );
    expect(() =>
      checkReleaseRow({ ...good(), website_status: "none_found", website_url: null }, "r"),
    ).toThrow(/not valid here/);
  });
});

describe("mergeReleaseRows", () => {
  it("merges pages sorted by id and refuses a duplicate government", () => {
    const a = shapeReleaseRows([gov({ government_id: "200" })], []);
    const b = shapeReleaseRows([gov({ government_id: "100" })], []);
    expect(mergeReleaseRows([a, b]).map((r) => r.government_id)).toEqual(["100", "200"]);
    expect(() => mergeReleaseRows([a, a])).toThrow(/twice/);
  });
});

describe("toReleaseCsv", () => {
  it("writes a header and quotes commas, quotes and non-ASCII safely", () => {
    const rows = shapeReleaseRows(
      [gov({ name: 'Café, "Old" Town', website_status: "unresolved", website_url: null })],
      [],
    );
    const csv = toReleaseCsv(rows);
    const [header, line, end] = csv.split("\r\n");
    expect(header).toBe(RELEASE_COLUMNS.join(","));
    expect(line).toContain('"Café, ""Old"" Town"');
    expect(end).toBe("");
    expect(toReleaseCsv([])).toBe(`${RELEASE_COLUMNS.join(",")}\r\n`);
  });
});

describe("countRelease and buildReleaseManifest", () => {
  it("counts active governments only, essentials only for found websites", () => {
    const rows = shapeReleaseRows(
      [
        gov({ government_id: "1" }),
        gov({ government_id: "2", website_status: "confirmed_none", website_url: null }),
        gov({ government_id: "3", is_active: 0 }),
      ],
      [
        {
          government_id: "1",
          category: "meetings",
          status: "found",
          location_url: "https://union.gov/m",
          location_verified_at: null,
        },
      ],
    );
    const counts = countRelease(rows);
    expect(counts.governments).toBe(3);
    expect(counts.active).toBe(2);
    expect(counts.website_status).toEqual({
      unresolved: 0,
      found: 1,
      none_found: 0,
      confirmed_none: 1,
    });
    expect(counts.essentials.meetings).toEqual({
      found: 1,
      none_found: 0,
      confirmed_none: 0,
      unresolved: 0,
    });
    expect(counts.essentials.budget_finance?.unresolved).toBe(1);

    const manifest = buildReleaseManifest({
      version: "2026.12-preview",
      generatedAt: "2026-12-01T00:00:00Z",
      rows,
      files: [{ name: "governments.csv", bytes: 10, sha256: "ab" }],
      warnings: { found_not_accepted: ["9"], essential_found_without_location: [] },
    });
    expect(manifest).toMatchObject({
      version: "2026.12-preview",
      counts,
      warnings: { found_not_accepted: 1, essential_found_without_location: 0 },
      files: [{ name: "governments.csv", bytes: 10, sha256: "ab", rows: 3 }],
    });
    expect((manifest.columns as unknown[]).length).toBe(RELEASE_COLUMNS.length);
    expect(manifest["coverage"]).toEqual(releaseCoverage(rows));
  });

  it("covers active governments only, by count and by population", () => {
    const rows = shapeReleaseRows(
      [
        gov({ government_id: "1", population: 6000 }),
        gov({
          government_id: "2",
          website_status: "confirmed_none",
          website_url: null,
          population: 3000,
        }),
        gov({
          government_id: "3",
          website_status: "none_found",
          website_url: null,
          population: 1000,
        }),
        gov({
          government_id: "4",
          website_status: "unresolved",
          website_url: null,
          population: null,
        }),
        gov({ government_id: "5", population: 99999, is_active: 0 }),
      ],
      [],
    );
    expect(releaseCoverage(rows)).toEqual({
      active: 4,
      resolved: 2,
      resolved_share_by_count: 0.5,
      population_active: 10000,
      population_resolved: 9000,
      resolved_share_by_population: 0.9,
    });
  });

  it("has no share for an empty export", () => {
    expect(releaseCoverage([]).resolved_share_by_count).toBeNull();
  });
});

describe("releaseExportPage (real SQLite with the migrations)", () => {
  async function seeded() {
    const { db, sqlite } = await migratedD1();
    seedGovernments(sqlite, [
      { id: "100", name: "Union Township", status: "found" },
      { id: "200", name: "Moved Township", status: "found" },
      { id: "300", name: "No Site Township", status: "confirmed_none" },
      { id: "400", name: "Unknown Township" },
    ]);
    const run = (sql: string, ...p: unknown[]) => sqlite.prepare(sql).all(...p);
    const cand = (id: number, gid: string, url: string) =>
      run(
        `INSERT INTO website_candidates (id, government_id, url, source, source_ref, found_at,
                                         verdict, verified_at)
         VALUES (?, ?, ?, 'ai', 'https://claude.ai/code/session_redacted02', '2026-10-01',
                 'accepted', '2026-10-02')`,
        id,
        gid,
        url,
      );
    cand(11, "100", "https://union.gov/");
    cand(21, "200", "https://old-moved.example/");
    cand(22, "200", "https://moved.gov/");
    run(
      `UPDATE government_websites SET website_url = 'https://union.gov/', candidate_id = 11
       WHERE government_id = '100'`,
    );
    run(
      `UPDATE government_websites SET website_url = 'https://moved.gov/', candidate_id = 22
       WHERE government_id = '200'`,
    );
    const loc = (id: number, gid: string, cid: number, cat: string, url: string, v: string) =>
      run(
        `INSERT INTO essential_locations (id, government_id, website_candidate_id, category, url,
           host_kind, method, verdict, verified_at, evidence_r2_key, source_ref, found_at)
         VALUES (?, ?, ?, ?, ?, 'own_site', 'strong_label', ?, '2026-11-02', 'private/key',
                 'https://claude.ai/code/session_redacted02', '2026-11-01')`,
        id,
        gid,
        cid,
        cat,
        url,
        v,
      );
    const ess = (gid: string, cat: string, cid: number, status: string, locId: number | null) =>
      run(
        `INSERT INTO government_essentials (government_id, category, website_candidate_id,
           status, location_id, updated_at) VALUES (?, ?, ?, ?, ?, '2026-11-02')`,
        gid,
        cat,
        cid,
        status,
        locId,
      );
    loc(1, "100", 11, "meetings", "https://union.gov/meetings", "confirmed");
    ess("100", "meetings", 11, "found", 1);
    ess("100", "budget_finance", 11, "confirmed_none", null);
    // 200's essentials were mapped on its old website: stale by construction.
    loc(2, "200", 21, "meetings", "https://old-moved.example/m", "confirmed");
    ess("200", "meetings", 21, "found", 2);
    return db;
  }

  it("reads, shapes and pages every government once, and the rows pass the checks", async () => {
    const db = await seeded();
    const first = await releaseExportPage(db, "", 3);
    expect(first.rows.map((r) => r.government_id)).toEqual(["100", "200", "300"]);
    expect(first.next_after).toBe("300");
    const second = await releaseExportPage(db, first.next_after ?? "", 3);
    expect(second.rows.map((r) => r.government_id)).toEqual(["400"]);
    expect(second.next_after).toBeNull();

    const rows = mergeReleaseRows([first.rows, second.rows]);
    const [union, moved, none, unknown] = rows;
    expect(union).toMatchObject({
      website_url: "https://union.gov/",
      website_source: "ai",
      website_last_verified: "2026-10-02",
      meetings_status: "found",
      meetings_url: "https://union.gov/meetings",
      meetings_last_verified: "2026-11-02",
      budget_finance_status: "confirmed_none",
      elections_status: "unresolved",
    });
    expect(moved).toMatchObject({ meetings_status: "unresolved", meetings_url: null });
    expect(none).toMatchObject({ website_status: "confirmed_none", meetings_status: null });
    expect(unknown).toMatchObject({ website_status: "unresolved", website_url: null });
    expect(JSON.stringify(rows)).not.toMatch(/session_private|private\/key/);
    expect(first.warnings).toEqual(emptyWarnings());
  });

  it("clamps the page size", async () => {
    const db = await seeded();
    expect((await releaseExportPage(db, "", 0)).rows).toHaveLength(4);
    expect((await releaseExportPage(db, "", 1)).rows).toHaveLength(1);
    expect(RELEASE_PAGE_MAX).toBe(1000);
  });

  it("returns an empty last page after the final id", async () => {
    const db = await seeded();
    expect(await releaseExportPage(db, "400", 10)).toEqual({
      rows: [],
      warnings: emptyWarnings(),
      next_after: null,
    });
  });
});
