import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import {
  CATEGORY_LABELS,
  MEETINGS_SHOWN,
  MEETINGS_UPCOMING_SHOWN,
  shownMeetings,
  GOVERNMENT_FIELDS,
  SECTION_DOCS,
  SECTION_FIELDS,
  SECTION_IDS,
  displayName,
  indexWords,
  parseQuery,
  publicCoverage,
  UPCOMING_SHOWN,
  UPCOMING_WINDOW_DAYS,
  FINANCE_NOT_LISTED_NOTE,
  exportGovernment,
  noBridges,
  noOpioidPayments,
  governmentMeetings,
  employmentEstimated,
  governmentProfile,
  matchScore,
  queryTrigrams,
  rowsToCsv,
  searchGovernments,
  type BundledFiles,
} from "../public-site.js";
import type { WastewaterBundle } from "../epa-wastewater.js";
import type { GrantBundle } from "../federal-grants.js";
import type { ElectricBundle } from "../city-electric.js";
import type { TransitBundle } from "../city-transit.js";
import type { LibraryBundle } from "../libraries.js";
import type { CaliforniaReturnsBundle } from "../california-returns.js";
import type { CensusPensionBundle } from "../census-pensions.js";
import type { PensionBundle } from "../pensions.js";
import type { PropertyTaxBundle } from "../property-tax.js";
import type { TurnoutBundle } from "../voter-turnout.js";
import type { BridgeBundle } from "../nbi.js";
import { UNOPENED_NOTE } from "../essentials-link-evidence.js";
import { ESSENTIAL_CATEGORIES } from "../essentials-detect.js";
import { buildZip, crc32, ZipError } from "../zip.js";
import { PAGE_EXTRACTOR_VERSION } from "../meetings-page.js";
import { officialSourceUrl } from "../officials-public.js";
import { v1ExportPage } from "../release-v1.js";
import { migratedD1, seedGovernments } from "./sqlite-d1.js";

// The masking test below is for the "names" setting; screen-mode-full.test.ts has the other.
vi.mock("../screen-mode.js", () => ({ SCREEN_MODE: "names" }));

type Sqlite = Awaited<ReturnType<typeof migratedD1>>["sqlite"];
const run = (s: Sqlite, sql: string, ...p: unknown[]) => s.prepare(sql).all(...p);

async function seeded() {
  const { db, sqlite } = await migratedD1();
  seedGovernments(sqlite, [
    { id: "1", name: "City of Daphne", state: "AL", status: "found", population: 28777 },
    { id: "2", name: "DAYTON CITY", state: "OH", status: "found", population: 137000 },
    { id: "3", name: "Town of Dayton", state: "TN", population: 7000 },
    {
      id: "4",
      name: "City of Mammoth Spring",
      state: "AR",
      status: "confirmed_none",
      population: 935,
    },
    { id: "5", name: "City of Gone", state: "AR", population: 10 },
    { id: "6", name: "COUNTY OF PINELLAS", state: "FL", population: 959000 },
    { id: "7", name: "CITY OF ST. PAUL", state: "MN", population: 311000 },
  ]);
  run(sqlite, `UPDATE governments SET is_active = 0 WHERE id = '5'`);
  run(
    sqlite,
    `INSERT INTO website_candidates (id, government_id, url, source, found_at, verdict, verified_at, http_status)
     VALUES (1, '1', 'http://www.daphneal.com/', 'census', '2026-10-01', 'accepted', '2026-10-08T01:00:00Z', 200)`,
  );
  run(
    sqlite,
    `UPDATE government_websites SET website_url = 'http://www.daphneal.com/', candidate_id = 1, checked_at = '2026-10-08' WHERE government_id = '1'`,
  );
  run(
    sqlite,
    `INSERT INTO essential_locations (id, government_id, website_candidate_id, category, url, host_kind, method, verdict, verified_at, found_at)
     VALUES (1, '1', 1, 'meetings', 'http://www.daphneal.com/AgendaCenter', 'own_site', 'module_path', 'confirmed', '2026-10-28', '2026-10-20')`,
  );
  run(
    sqlite,
    `INSERT INTO government_essentials VALUES ('1', 'meetings', 1, 'found', 1, '2026-10-28')`,
  );
  run(
    sqlite,
    `INSERT INTO meeting_sources (id, government_id, website_candidate_id, essential_location_id, platform, tenant, portal_url, created_at, last_fetched_at, last_outcome)
     VALUES (1, '1', 1, 1, 'agendacenter', 'daphneal.com', 'http://www.daphneal.com/AgendaCenter', '2026-10-01', '2026-12-09T00:00:00Z', 'loaded')`,
  );
  const meet = (id: number, date: string, body: string) =>
    run(
      sqlite,
      `INSERT INTO meetings (id, meeting_source_id, government_id, platform, vendor_event_id, body, meeting_date, snapshot_id, first_seen_at, updated_at)
       VALUES (?, 1, '1', 'agendacenter', ?, ?, ?, 1, 'x', 'x')`,
      id,
      `e${id}`,
      body,
      date,
    );
  for (let i = 1; i <= 7; i++) meet(i, `2025-0${i}-10`, "Planning Commission");
  meet(8, "2199-09-09", "Planning Commission"); // a source error: dropped
  meet(9, "2025-07-10", "Planning Commission"); // the same date and body twice: counted once
  meet(10, "2025-08-01", "Cancelled twin"); // cancelled lower id, live higher id: the live one shows
  meet(11, "2025-08-01", "Cancelled twin");
  run(sqlite, `UPDATE meetings SET cancelled = 1 WHERE id = 10`);
  meet(12, "2025-09-01", "Withdrawn"); // withdrawn by the loader: not published
  run(
    sqlite,
    `INSERT INTO meeting_details (meeting_id, last_seen_at, last_seen_snapshot_id, withdrawn_at, updated_at) VALUES (12, 'x', 1, '2026-11-01', 'x')`,
  );
  run(
    sqlite,
    `INSERT INTO officials (id, government_id, display_name, name_key, status, created_at, updated_at)
     VALUES (1, '1', 'Jane Q Person', 'jane person', 'verified', 'x', 'x')`,
  );
  run(
    sqlite,
    `INSERT INTO official_terms (official_id, government_id, office_title, source, updated_at)
     VALUES (1, '1', 'Mayor', 'roster_page', '2026-12-03')`,
  );
  run(
    sqlite,
    `INSERT INTO src_census_finance (snapshot_id, finance_id, government_id, fips_state, unit_type, name, data_year,
       item_count, imputed_item_count, reported_item_count, imputed, total_revenue, total_expenditure, debt_outstanding)
     VALUES (1, 'f1', '1', '01', 'municipal', 'DAPHNE', 2022, 1, 0, 1, 0, 53500, 42000, 100)`,
  );
  run(
    sqlite,
    `INSERT INTO src_census_finance (snapshot_id, finance_id, government_id, fips_state, unit_type, name, data_year,
       item_count, imputed_item_count, reported_item_count, imputed, total_revenue, total_expenditure)
     VALUES (1, 'f4', '4', '05', 'municipal', 'MAMMOTH SPRING', 2022, 1, 0, 1, 0, 51, 0)`,
  );
  return { db, sqlite };
}

/** Insert a row giving every NOT NULL column a plain default, then the given values. */
function fill(s: Sqlite, table: string, values: Record<string, unknown>) {
  const cols = s.prepare(`PRAGMA table_info(${table})`).all() as {
    name: string;
    type: string;
    notnull: number;
    dflt_value: unknown;
  }[];
  const row: Record<string, unknown> = { ...values };
  for (const c of cols) {
    if (c.name in row || !c.notnull || c.dflt_value !== null) continue;
    row[c.name] = /INT|REAL/i.test(c.type) ? 0 : "x";
  }
  const names = Object.keys(row);
  run(
    s,
    `INSERT INTO ${table} (${names.join(",")}) VALUES (${names.map(() => "?").join(",")})`,
    ...names.map((n) => row[n]),
  );
}

describe("searchGovernments", () => {
  it("returns nothing under 3 characters, with or without spaces", async () => {
    const { db } = await seeded();
    expect(await searchGovernments(db, "da")).toEqual([]);
    expect(await searchGovernments(db, "d a")).toEqual([]);
    expect(await searchGovernments(db, "")).toEqual([]);
  });

  it("finds by name regardless of the Census word order, and lists governments with no website", async () => {
    const { db } = await seeded();
    const r = await searchGovernments(db, "dayton");
    expect(r.map((x) => x.id)).toEqual(["2", "3"]); // population order within equal scores
    expect(r[0]).toMatchObject({ label: "Dayton City, Ohio", no_website: false });
    expect(r[1]).toMatchObject({ no_website: true });
    const m = await searchGovernments(db, "mammoth");
    expect(m).toHaveLength(1);
    expect(m[0]).toMatchObject({ id: "4", no_website: true });
  });

  it("finds a government by name plus its type word, in either order, and by St/Saint", async () => {
    const { db } = await seeded();
    expect((await searchGovernments(db, "Pinellas County")).map((x) => x.id)).toEqual(["6"]);
    expect((await searchGovernments(db, "county of pinellas")).map((x) => x.id)).toEqual(["6"]);
    expect((await searchGovernments(db, "Saint Paul")).map((x) => x.id)).toEqual(["7"]);
    expect((await searchGovernments(db, "St Paul city")).map((x) => x.id)).toEqual(["7"]);
    expect((await searchGovernments(db, "pinellas"))[0]?.name).toBe("County of Pinellas");
  });

  it("tolerates a typo and never returns an inactive government", async () => {
    const { db } = await seeded();
    expect((await searchGovernments(db, "mamoth spring")).map((x) => x.id)).toEqual(["4"]);
    expect((await searchGovernments(db, "daphn")).map((x) => x.id)).toEqual(["1"]);
    expect(await searchGovernments(db, "gone")).toEqual([]);
  });

  it("treats LIKE wildcards as plain text and survives hostile input", async () => {
    const { db } = await seeded();
    expect(await searchGovernments(db, "%%%")).toEqual([]);
    expect(await searchGovernments(db, "d_y")).toEqual([]);
    expect(await searchGovernments(db, "'; DROP TABLE governments;--")).toEqual([]);
    expect(await searchGovernments(db, "x".repeat(5000))).toEqual([]);
  });

  it("keeps every trigram LIKE pattern inside D1's 50-byte limit and caps the count", () => {
    const g = queryTrigrams("a very long query about something quite specific indeed");
    expect(g.length).toBeLessThanOrEqual(8);
    for (const t of g) expect(`%${t}%`.length).toBeLessThanOrEqual(50);
  });

  it("ranks exact, then prefix, then near spellings", () => {
    expect(matchScore("daphne", "City of Daphne")).toBe(0);
    expect(matchScore("daph", "City of Daphne")).toBe(1);
    expect(matchScore("daphme", "City of Daphne")).toBeGreaterThan(3);
    expect(matchScore("zzzzzz", "City of Daphne")).toBeNull();
  });

  it("title-cases Census capitals only", () => {
    expect(displayName("DAPHNE CITY")).toBe("Daphne City");
    expect(displayName("COUNTY OF PINELLAS")).toBe("County of Pinellas");
    expect(displayName("City of McKinney")).toBe("City of McKinney");
  });
});

describe("name index (migration 0032)", () => {
  /** Wraps a db to record every SQL text prepared through it. */
  function spy(db: D1Database) {
    const sql: string[] = [];
    const wrapped = {
      prepare: (q: string) => {
        sql.push(q);
        return db.prepare(q);
      },
      batch: (l: Parameters<D1Database["batch"]>[0]) => db.batch(l),
    } as unknown as D1Database;
    return { db: wrapped, sql };
  }

  it("parses a trailing state (code or name) only when words remain", () => {
    expect(parseQuery("dayton oh")).toEqual({ words: ["dayton"], state: "OH" });
    expect(parseQuery("springfield new york")).toEqual({ words: ["springfield"], state: "NY" });
    expect(parseQuery("oh")).toEqual({ words: ["oh"], state: null });
    expect(parseQuery("dayton")).toEqual({ words: ["dayton"], state: null });
  });

  it("asks the index about name words only: no type words, abbreviations, odd characters; at most 4", () => {
    expect(indexWords(["pinellas", "county"])).toEqual(["pinellas"]);
    expect(indexWords(["saint", "paul"])).toEqual(["paul"]);
    expect(indexWords(["city", "of"])).toEqual([]);
    expect(indexWords(['x"y'])).toEqual([]);
    expect(indexWords(["a1", "b2", "c3", "d4", "e5"])).toHaveLength(4);
  });

  it("filters by a state typed after the name", async () => {
    const { db } = await seeded();
    expect((await searchGovernments(db, "dayton tn")).map((x) => x.id)).toEqual(["3"]);
    expect((await searchGovernments(db, "dayton ohio")).map((x) => x.id)).toEqual(["2"]);
    // No Dayton is in Indiana: the state is dropped rather than showing nothing.
    expect((await searchGovernments(db, "dayton in")).map((x) => x.id)).toEqual(["2", "3"]);
  });

  it("answers a strong index match without the scan", async () => {
    const { db: raw, sqlite } = await seeded();
    seedGovernments(
      sqlite,
      Array.from({ length: 6 }, (_, i) => ({
        id: `s${i}`,
        name: `City of Springfield ${i}`,
        state: "IL",
        population: 1000 - i,
      })),
      { snapshot: false },
    );
    const { db, sql } = spy(raw);
    const r = await searchGovernments(db, "springf");
    expect(r).toHaveLength(6);
    expect(sql.some((q) => q.includes("government_name_tokens"))).toBe(true);
    expect(sql.some((q) => q.includes("LIKE"))).toBe(false);
  });

  it("falls back to the scan for a typo the index cannot match", async () => {
    const { db: raw } = await seeded();
    const { db, sql } = spy(raw);
    expect((await searchGovernments(db, "mamoth sprng")).map((x) => x.id)).toEqual(["4"]);
    expect(sql.some((q) => q.includes("LIKE"))).toBe(true);
  });

  it("tokenises names: case, punctuation, apostrophes and hyphens", async () => {
    const { sqlite } = await seeded();
    seedGovernments(
      sqlite,
      [{ id: "9", name: "Town of O'Brien-Smith (East) & Co.", state: "OH" }],
      {
        snapshot: false,
      },
    );
    const tokens = run(
      sqlite,
      `SELECT token FROM government_name_tokens WHERE government_id = '9' ORDER BY token`,
    );
    expect(tokens.map((r) => r["token"])).toEqual(["co", "east", "obrien", "of", "smith", "town"]);
  });

  it("keeps the index in step: rename, delete, and an unchanged upsert", async () => {
    const { db, sqlite } = await seeded();
    const toks = (id: string) =>
      run(
        sqlite,
        `SELECT token FROM government_name_tokens WHERE government_id = ? ORDER BY token`,
        id,
      ).map((r) => r["token"]);
    expect(toks("1")).toEqual(["city", "daphne", "of"]);
    run(sqlite, `UPDATE governments SET name = 'City of Daphnea' WHERE id = '1'`);
    expect((await searchGovernments(db, "daphnea")).map((x) => x.id)).toEqual(["1"]);
    expect(toks("1")).toEqual(["city", "daphnea", "of"]); // the old word left the index
    run(sqlite, `UPDATE governments SET name = name, population = 5 WHERE id = '1'`);
    expect(toks("1")).toEqual(["city", "daphnea", "of"]); // no duplicates
    run(sqlite, `UPDATE governments SET state = 'GA' WHERE id = '1'`);
    expect(
      run(sqlite, `SELECT DISTINCT state FROM government_name_tokens WHERE government_id = '1'`),
    ).toEqual([{ state: "GA" }]);
    run(sqlite, `DELETE FROM governments WHERE id = '5'`);
    expect(toks("5")).toEqual([]);
  });

  it("backfills existing governments when the migration runs", async () => {
    const { sqlite } = await migratedD1({ through: "0031_opioid_payments.sql" });
    seedGovernments(sqlite, [
      { id: "1", name: "City of Daphne", state: "AL" },
      { id: "2", name: "COUNTY OF PINELLAS", state: "FL" },
    ]);
    const sql = (readFileSync as unknown as (u: URL, e: "utf8") => string)(
      new URL("../../../migrations/0032_government_name_tokens.sql", import.meta.url),
      "utf8",
    );
    sqlite.exec(sql);
    expect(run(sqlite, `SELECT COUNT(*) n FROM government_name_tokens`)).toEqual([{ n: 6 }]);
  });

  it("looks words up as prefix ranges on the primary key, not a scan", async () => {
    const { sqlite } = await seeded();
    const plan = run(
      sqlite,
      `EXPLAIN QUERY PLAN SELECT government_id FROM government_name_tokens WHERE token >= ? AND token < ?`,
      "day",
      "day{",
    )
      .map((r) => String(r["detail"]))
      .join(" ");
    expect(plan).toMatch(/SEARCH .*PRIMARY KEY/);
  });

  it("still answers when the index table is missing (migration not applied)", async () => {
    const { db, sqlite } = await seeded();
    for (const t of ["ai", "ad", "au"]) run(sqlite, `DROP TRIGGER government_name_tokens_${t}`);
    run(sqlite, `DROP TABLE government_name_tokens`);
    expect((await searchGovernments(db, "daphne")).map((x) => x.id)).toEqual(["1"]);
  });
});

/** Government 1 has a total; 2 is held; 3 and 4 were not matched. */
const BRIDGES: BridgeBundle = {
  source: "fhwa_nbi",
  source_url: "https://data.transportation.gov/x",
  data_year: 2025,
  fetched_at: "2026-12-23T09:23:36Z",
  sha256: "0",
  bridges: 5,
  matched: 4,
  governments: { "1": [4, 2, 1, 1, 0, 2022, 2025] },
  held: ["2"],
};

const GRANTS: GrantBundle = {
  source: "usaspending_grants",
  source_url: "https://api.usaspending.gov/x",
  fiscal_year: 2025,
  fetched_at: "2026-12-23T10:41:26Z",
  files: [],
  matched: 2,
  programs: { "20.106": ["AIRPORT IMPROVEMENT PROGRAM", "Department of Transportation"] },
  governments: { "1": [1500, 2, [["20.106", 1500]]], "2": [-9, 1, []] },
  in_parts: [],
};

const TURNOUT: TurnoutBundle = {
  source: "eac_eavs",
  source_url: "https://example.gov/eac_eavs",
  election: "2024-11-05",
  fetched_at: "2026-12-23T23:05:00Z",
  files: [],
  governments: { "1": [600, 800, 700, 100, 3, ["X COUNTY"]] },
  combined: {},
  notes: {},
  inside: {},
  merged: {},
  voted_2020: {},
  held: {},
};

const LIBRARIES: LibraryBundle = {
  source: "imls_pls",
  source_url: "https://example.gov/pls",
  year: "2024",
  fetched_at: "2026-12-24T00:39:00Z",
  files: [],
  governments: {
    "1": [["X PUBLIC LIBRARY", "2023-07-01", "2024-06-30", [1, 0, 0], 0, [9, 8, 7, 6, 5, 4, 3, 2]]],
  },
};

const ELECTRIC: ElectricBundle = {
  source: "eia_861",
  source_url: "https://example.gov/eia",
  year: 2025,
  fetched_at: "2026-12-24T00:39:00Z",
  sha256: "0",
  governments: { "1": ["X UTILITIES", 0, [900, 8000, 700_000, 800, 5000, 600_000, 75]] },
};

const PROPERTY_TAX: PropertyTaxBundle = {
  source: "state_property_tax",
  files: {
    CT: [
      {
        filename: "tax.csv",
        source_url: "https://example.gov/tax",
        fetched_at: "2026-12-24T00:39:00Z",
        sha256: "0",
      },
    ],
  },
  latest: { CT: 2027 },
  governments: { "1": ["CT", [2027, null, 30.1], [2026, null, 29.9]] },
};
const PENSIONS: PensionBundle = {
  source: "state_pensions",
  files: PROPERTY_TAX.files,
  latest: { CT: 2023 },
  governments: { "1": ["CT", [2023, [["Town Plan", 90_000, 40_000, null]]]] },
};

const CENSUS_PENSIONS_FILE: CensusPensionBundle = {
  source: "census_aspp",
  files: PROPERTY_TAX.files["CT"]!,
  latest: 2025,
  governments: {
    "1": {
      plans: [{ name: "TOWN PLAN", other: 0, years: [[2025, 90_000, 9_000, 81_000, 6, 5, 7]] }],
    },
  },
};

const CALIFORNIA_RETURNS_FILE: CaliforniaReturnsBundle = {
  source: "state_pensions",
  files: PROPERTY_TAX.files["CT"]!,
  latest: 2024,
  governments: {
    "1": {
      plans: [{ name: "Town Plan", other: 0, years: [[2024, 8, 4, 7, 9, 5, 6, 7.5, 5, 7]] }],
    },
  },
};

const TRANSIT: TransitBundle = {
  source: "fta_ntd",
  year: 2025,
  fetched_at: "2026-12-24T15:45:57Z",
  files: [],
  governments: { "1": [["City of X"], [900, 8000, 700, 80], [800, 850, null], ["Bus"], [], [], 1] },
};

const WASTEWATER: WastewaterBundle = {
  source: "epa_npdes",
  source_url: "https://example.gov/epa_npdes",
  file_date: "2026-12-20",
  fetched_at: "2026-12-23T08:56:00Z",
  sha256: "0",
  build: 1,
  quarters: [
    "20241",
    "20242",
    "20243",
    "20244",
    "20251",
    "20252",
    "20253",
    "20254",
    "20261",
    "20262",
    "20263",
    "20264",
  ],
  governments: { "1": [["XX0000001", "WEST PLANT", "City of X", 3, 1, 0]] },
  others: {},
};

describe("federal grants section", () => {
  it("shows a total, and says why there is none", async () => {
    const { db } = await seeded();
    const s = async (id: string) =>
      (await governmentProfile(db, id, new Date(), { grants: GRANTS }))!.sections.find(
        (x) => x.id === "federal_grants",
      )!;
    expect(await s("1")).toMatchObject({
      status: "data",
      source: "USAspending.gov, fiscal year 2025",
      source_date: "2026-12-23",
      rows: [
        {
          awarded_usd: 1500,
          grants: 2,
          largest_program: "AIRPORT IMPROVEMENT PROGRAM",
          largest_program_usd: 1500,
        },
      ],
    });
    expect((await s("2")).rows[0]).toMatchObject({ awarded_usd: -9, grants: 1 });
    expect((await s("4")).checked).toMatch(/^Not matched\./);
  });
});

describe("bridges section", () => {
  const bridges = async (id: string, files: BundledFiles = { bridges: BRIDGES }) => {
    const { db } = await seeded();
    const p = (await governmentProfile(db, id, new Date(), files))!;
    return { p, s: p.sections.find((x) => x.id === "bridges")! };
  };

  it("shows the counts, the inspection years, and what Poor means", async () => {
    const { p, s } = await bridges("1");
    expect(s).toMatchObject({
      status: "data",
      holding: "read",
      source: "Federal Highway Administration, National Bridge Inventory, 2025",
      source_date: "2026-12-23",
      rows: [
        {
          bridges: 4,
          rated_good: 2,
          rated_fair: 1,
          rated_poor: 1,
          closed_to_traffic: 0,
          first_inspection_year: 2022,
          last_inspection_year: 2025,
        },
      ],
    });
    expect(s.note).toMatch(/"Poor" is the federal rating word: .* 4 or lower out of 9/);
    expect(s.note).toMatch(/does not by itself mean the bridge is unsafe/);
    expect(p.topics.at(-1)!.detail).toBe("federal data");
  });

  it("never says a government we could not match has no bridges", async () => {
    expect((await bridges("2")).s).toMatchObject({
      status: "none",
      rows: [],
      checked: expect.stringMatching(/^Not matched yet\. .* may own bridges\.$/) as string,
    });
    expect((await bridges("4")).s.checked).toMatch(/does not mean it has none/);
    expect(noBridges("state_place_codes", "IL")).toMatch(/^Not matched yet\. .* Illinois's town/);
    expect((await bridges("1", {})).s).toMatchObject({ status: "none", source_date: null });
  });

  it("goes into the export", async () => {
    const { db } = await seeded();
    const x = (await exportGovernment(db, "1", { bridges: BRIDGES }))!;
    const text = new TextDecoder().decode(x.zip);
    expect(text).toContain("bridges,rated_good,rated_fair,rated_poor,closed_to_traffic");
    expect(text).toContain("4,2,1,1,0,2022,2025");
  });
});

describe("publicCoverage", () => {
  it("counts active governments with each kind of data, once each", async () => {
    const { db } = await seeded();
    const c = await publicCoverage(db);
    expect(c.total).toBe(6); // the inactive government is not counted
    const by = Object.fromEntries(c.items.map((i) => [i.key, i.count]));
    expect(by).toEqual({
      website: 2,
      no_website: 1,
      finance: 2,
      site_map: 1,
      water: 0,
      meetings: 1,
      building_permits: 0,
      opioid_payments: 0,
    });
    for (const i of c.items) expect(i.label.length).toBeGreaterThan(0);
  });

  it("site_map equals the DISTINCT count it replaced: several found cells, none, inactive", async () => {
    const { db, sqlite } = await seeded();
    run(sqlite, `PRAGMA foreign_keys = OFF`);
    const cell = (gov: string, category: string, status: string) =>
      run(
        sqlite,
        `INSERT OR REPLACE INTO government_essentials VALUES (?, ?, 1, ?, NULL, '2026-10-28')`,
        gov,
        category,
        status,
      );
    cell("2", "meetings", "found");
    cell("2", "elections", "found"); // counted once
    cell("2", "permits", "none_found");
    cell("3", "meetings", "none_found"); // cells, none found
    cell("5", "meetings", "found"); // inactive
    cell("6", "budget_finance", "unresolved");
    cell("6", "ordinances", "found");
    const [old] = run(
      sqlite,
      `SELECT COUNT(DISTINCT e.government_id) n FROM government_essentials e
       JOIN governments g ON g.id = e.government_id AND g.is_active = 1
       WHERE e.status = 'found'`,
    ) as { n: number }[];
    const c = await publicCoverage(db);
    expect(old?.n).toBe(3); // 1, 2 and 6
    expect(c.items.find((i) => i.key === "site_map")?.count).toBe(old?.n);
  });

  it("does not count a government whose meeting source holds no meeting", async () => {
    const { db, sqlite } = await seeded();
    run(sqlite, `PRAGMA foreign_keys = OFF`); // only the meetings go; what hangs off them is not read here
    run(sqlite, `DELETE FROM meetings`);
    const c = await publicCoverage(db);
    expect(c.items.find((i) => i.key === "meetings")?.count).toBe(0);
  });
});

describe("governmentProfile", () => {
  it("is null for an unknown or inactive government", async () => {
    const { db } = await seeded();
    expect(await governmentProfile(db, "nope")).toBeNull();
    expect(await governmentProfile(db, "5")).toBeNull();
  });

  it("returns every section, each with a source, in the documented order", async () => {
    const { db } = await seeded();
    const p = (await governmentProfile(db, "1"))!;
    // Sewage plants are read from a stored file: without it, nothing on the page mentions them.
    expect(p.sections.map((s) => s.id)).toEqual(SECTION_IDS.filter((s) => s !== "sewage_plants"));
    expect(JSON.stringify(p)).not.toMatch(/sewage/i);
    expect(p).toMatchObject({ name: "City of Daphne", state_name: "Alabama", population: 28777 });
    expect(p.population_source).toBe("Census of Governments");
    for (const s of p.sections) {
      expect(s.source.length).toBeGreaterThan(0);
      // Empty sections say what was checked; full ones do not.
      expect(s.status === "none" ? s.checked : s.checked === null).toBeTruthy();
    }
  });

  it("shows the website, and a site map with all seven essentials", async () => {
    const { db } = await seeded();
    const p = (await governmentProfile(db, "1"))!;
    const web = p.sections.find((s) => s.id === "website")!;
    expect(web.rows[0]).toMatchObject({
      url: "http://www.daphneal.com/",
      http_status: 200,
      verified: "2026-10-08",
      check: "Accepted after a live check (HTTP 200).",
      check_short: "verified",
    });
    const map = p.sections.find((s) => s.id === "site_map")!;
    expect(map.rows.map((r) => r["category"])).toEqual(
      ESSENTIAL_CATEGORIES.map((c) => CATEGORY_LABELS[c]),
    );
    expect(map.rows.find((r) => r["category"] === "Meetings")).toMatchObject({
      status: "found",
      url: "http://www.daphneal.com/AgendaCenter",
      date: "2026-10-28",
    });
    expect(map.rows.filter((r) => r["status"] === "not_found")).toHaveLength(6);
  });

  it("says when it links to a vendor's page that we did not open", async () => {
    const { db, sqlite } = await seeded();
    const meetings = async () =>
      (await governmentProfile(db, "1"))!.sections
        .find((s) => s.id === "site_map")!
        .rows.find((r) => r["category"] === "Meetings");
    run(
      sqlite,
      `UPDATE essential_locations SET method = 'vendor_link', evidence_r2_key = 'own.html'`,
    );
    expect(await meetings()).not.toHaveProperty("note");
    // No stored copy of the page: dated by the page that links to it.
    run(sqlite, `UPDATE essential_locations SET evidence_r2_key = NULL, crawl_id = NULL`);
    expect(await meetings()).toMatchObject({ status: "found", note: UNOPENED_NOTE });
    run(
      sqlite,
      `INSERT INTO essential_crawls (id, government_id, website_candidate_id, site_access, crawled_at)
       VALUES (77, '1', 1, 'ok', '2026-10-20T01:00:00Z')`,
    );
    run(sqlite, `UPDATE essential_locations SET crawl_id = 77`);
    expect(await meetings()).toMatchObject({ date: "2026-10-20" });
    // Opened once, then walled: that is what its date says.
    run(
      sqlite,
      `INSERT INTO flow_runs (flow, subject_id, status, detail, ran_at) SELECT 'essentials_verify', '1',
         'confirmed', json_object('location_id', id, 'reason', 'vendor_page'), '2026-10-25T01:00:00Z'
       FROM essential_locations`,
    );
    expect(await meetings()).toMatchObject({ date: "2026-10-25" });
    expect(await meetings()).not.toHaveProperty("note");
  });

  it("says a site blocks us instead of calling the page verified", async () => {
    const { db, sqlite } = await seeded();
    run(
      sqlite,
      `UPDATE website_candidates SET http_status = 403, reasons = '["registry_owner","blocked:http_403"]' WHERE id = 1`,
    );
    const web = (await governmentProfile(db, "1"))!.sections.find((s) => s.id === "website")!;
    expect(web.rows[0]).toMatchObject({
      check: expect.stringContaining("blocks automated visits") as string,
      check_short: "blocks automated visits, accepted",
    });
    expect(web.source).not.toContain("verified");
  });

  it("shows the last 5 meetings and the true total, without far-future or duplicate rows", async () => {
    const { db } = await seeded();
    const m = (await governmentProfile(db, "1"))!.sections.find((s) => s.id === "meetings")!;
    expect(m.rows).toHaveLength(MEETINGS_SHOWN);
    expect(m.rows.map((r) => r["date"])).toEqual([
      "2025-08-01",
      "2025-07-10",
      "2025-06-10",
      "2025-05-10",
      "2025-04-10",
    ]);
    expect(m.total).toBe(8); // 7 dates + the live twin; not the withdrawn, cancelled or far-future ones
    expect(m.all_url).toBe("http://www.daphneal.com/AgendaCenter");
    expect(m.source_date).toBe("2026-12-09");
  });

  describe("two entries of one board on one day", () => {
    type Entry = {
      title?: string;
      time?: string;
      agenda?: string;
      minutes?: string;
      source?: number;
      cancelled?: number;
    };
    const shown = async (entries: Entry[]) => {
      const { db, sqlite } = await seeded();
      run(
        sqlite,
        `INSERT INTO meeting_sources (id, government_id, website_candidate_id, essential_location_id, platform, tenant, portal_url, created_at)
         VALUES (2, '1', 1, 1, 'civicclerk', 'daphneal', 'https://daphneal.portal.civicclerk.com', '2026-10-01')`,
      );
      entries.forEach((e, i) =>
        run(
          sqlite,
          `INSERT INTO meetings (id, meeting_source_id, government_id, platform, vendor_event_id, body, title, meeting_time, agenda_url, minutes_url, cancelled, meeting_date, snapshot_id, first_seen_at, updated_at)
           VALUES (?, ?, '1', 'x', ?, 'City Council', ?, ?, ?, ?, ?, '2026-03-02', 1, 'x', 'x')`,
          100 + i,
          e.source ?? 1,
          `t${i}`,
          e.title ?? null,
          e.time ?? null,
          e.agenda ? `https://x.example/${e.agenda}` : null,
          e.minutes ? `https://x.example/${e.minutes}` : null,
          e.cancelled ?? 0,
        ),
      );
      const page = (await governmentMeetings(db, "1"))!;
      const profile = (await governmentProfile(db, "1"))!;
      const m = profile.sections.find((x) => x.id === "meetings")!;
      const rows = page.bodies
        .flatMap((b) => b.meetings)
        .filter((r) => r["date"] === "2026-03-02")
        .map((r) => String(r["agenda_url"] ?? "none").replace("https://x.example/", ""));
      expect(m.total, "the count and the list agree").toBe(8 + rows.length);
      return rows;
    };

    it.each<[string, Entry[], string[]]>([
      [
        "sessions at two times are both shown, the later first",
        [
          { time: "15:00", agenda: "a" },
          { time: "18:00", agenda: "b" },
        ],
        ["b", "a"],
      ],
      [
        "an agenda each at one time: both shown",
        [
          { time: "18:00", agenda: "a" },
          { time: "18:00", agenda: "b" },
        ],
        ["b", "a"],
      ],
      [
        "a calendar entry beside the one with the agenda is folded into it",
        [{ time: "18:00" }, { time: "18:00", agenda: "a" }],
        ["a"],
      ],
      [
        "committees listed under one board at one time are all shown",
        [
          { title: "Finance Committee", time: "19:00" },
          { title: "Public Safety Committee", time: "19:00" },
        ],
        ["none", "none"],
      ],
      ["a meeting listed twice is one", [{ time: "18:00" }, { time: "18:00" }], ["none"]],
      [
        "without times, a work session and the regular meeting are both shown",
        [
          { title: "City Council Work Session Agenda", agenda: "w" },
          { title: "City Council Regular Meeting Agenda", agenda: "r" },
          { title: "City Council Special Meeting", agenda: "s" },
          { title: "Council Finance Sub-Committee", agenda: "f" },
        ],
        ["f", "s", "r", "w"],
      ],
      [
        "without times, the documents of one meeting stay one, the one with minutes",
        [
          { title: "City Council Agenda Packet", agenda: "p" },
          { title: "City Council Agenda - REVISED", agenda: "a", minutes: "m" },
        ],
        ["a"],
      ],
      [
        "one meeting on two of the government's sites is one",
        [
          { title: "City Council", agenda: "a", source: 1 },
          { title: "Regular Meeting", time: "18:00", agenda: "b", source: 2 },
        ],
        ["b"],
      ],
      [
        "an entry without a time never hides two sessions of the other site",
        [
          { agenda: "a", minutes: "m", source: 1 },
          { time: "10:00", source: 2 },
          { time: "18:00", source: 2 },
        ],
        ["none", "none"],
      ],
      [
        "a cancelled entry hides nothing",
        [{ time: "18:00", agenda: "a", cancelled: 1 }, { time: "18:00" }],
        ["none"],
      ],
    ])("%s", async (_name, entries, expected) => {
      expect(await shown(entries)).toEqual(expected);
    });
  });

  it("lists recent past meetings first, then at most a few upcoming ones (Rockport)", async () => {
    const { db, sqlite } = await seeded();
    const ahead = (days: number) =>
      new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
    // A platform that schedules a year ahead: the year-ahead rows must not lead the list.
    const future: [number, number][] = [
      [20, 365],
      [21, 30],
      [22, 7],
      [23, 200],
    ];
    for (const [id, days] of future) {
      run(
        sqlite,
        `INSERT INTO meetings (id, meeting_source_id, government_id, platform, vendor_event_id, body, meeting_date, snapshot_id, first_seen_at, updated_at)
         VALUES (?, 1, '1', 'agendacenter', ?, 'Planning and Zoning Commission', ?, 1, 'x', 'x')`,
        id,
        `f${id}`,
        ahead(days),
      );
    }
    const m = (await governmentProfile(db, "1"))!.sections.find((s) => s.id === "meetings")!;
    expect(m.rows.map((r) => r["date"])).toEqual([
      "2025-08-01",
      "2025-07-10",
      "2025-06-10",
      ahead(7),
      ahead(30),
    ]);
    expect(m.rows.every((r) => !("upcoming" in r))).toBe(true);
    expect(m.total).toBe(12); // every published meeting still counts, upcoming ones included
  });

  it("shownMeetings fills with past meetings when fewer are upcoming", () => {
    const row = (date: string, upcoming: number) => ({ date, upcoming });
    expect(
      shownMeetings([row("2026-01-01", 0), row("2026-03-01", 0), row("2027-01-01", 1)]).map(
        (r) => r["date"],
      ),
    ).toEqual(["2026-03-01", "2026-01-01", "2027-01-01"]);
    const many = Array.from({ length: 9 }, (_, i) => row(`2026-0${i + 1}-01`, 0));
    expect(shownMeetings(many)).toHaveLength(MEETINGS_SHOWN);
    const ahead = Array.from({ length: 6 }, (_, i) => row(`2027-0${i + 1}-01`, 1));
    expect(shownMeetings(ahead).map((r) => r["date"])).toEqual(
      ["2027-01-01", "2027-02-01"].slice(0, MEETINGS_UPCOMING_SHOWN),
    );
    expect(shownMeetings([])).toEqual([]);
  });

  it("names officials in their office, with the source and the day it was read", async () => {
    const { db } = await seeded();
    const o = (await governmentProfile(db, "1"))!.sections.find((s) => s.id === "officials")!;
    expect(o.rows).toEqual([
      {
        name: "Jane Q Person",
        office_title: "Mayor",
        body: null,
        governing_body: null,
        term: "current",
        start_date: null,
        end_date: null,
        source: "the government's own roster page",
        source_url: null,
        read: "2026-12-03",
        official_id: 1,
      },
    ]);
    expect(o.source).toBe("The government's own roster page");
    expect(o.source_date).toBe("2026-12-03");
    expect(o.not_from).toContain("may have left office");
  });

  it("links a Legistar term to the one record with only the fields we read, never its email", () => {
    const base = "https://webapi.legistar.com/v1/sampletown/officerecords";
    const url = officialSourceUrl(`${base}/12`)!;
    expect(url.startsWith(`${base}?$filter=OfficeRecordId%20eq%2012&$select=OfficeRecordId,`)).toBe(
      true,
    );
    expect(url).not.toMatch(/email|phone|address/i);
    expect(officialSourceUrl("https://one.example/council")).toBe("https://one.example/council");
    expect(officialSourceUrl(null)).toBeNull();
  });

  it("counts people who sit only on a youth or student council instead of naming them", async () => {
    const { db, sqlite } = await seeded();
    run(
      sqlite,
      `INSERT INTO officials (id, government_id, display_name, name_key, status, created_at, updated_at)
       VALUES (2, '1', 'Sample Student', 'sample student', 'observed', 'x', 'x'),
              (3, '1', 'Sample Liaison', 'sample liaison', 'observed', 'x', 'x'),
              (4, '4', 'Sample Other', 'sample other', 'observed', 'x', 'x')`,
    );
    run(
      sqlite,
      `INSERT INTO official_terms (official_id, government_id, body, office_title, source, updated_at)
       VALUES (2, '1', 'Youth Council', 'Member', 'legistar_officerecords', 'x'),
              (2, '1', 'STUDENT Advisory Board', 'Chair', 'legistar_officerecords', 'x'),
              (3, '1', 'Youth Council', 'Member', 'legistar_officerecords', 'x'),
              (3, '1', 'City Council', 'Member', 'legistar_officerecords', 'x'),
              (4, '4', 'Youth Commission', 'Member', 'legistar_officerecords', 'x')`,
    );
    const officials = async (id: string) =>
      (await governmentProfile(db, id))!.sections.find((s) => s.id === "officials")!;
    const o = await officials("1");
    expect(o.note).toBe("1 youth or student council member not named: they may be under 18.");
    expect(o.rows.map((r) => [r["name"], r["body"]])).toEqual([
      ["Jane Q Person", null],
      ["Sample Liaison", "City Council"],
      ["Sample Liaison", "Youth Council"],
    ]);
    const only = await officials("4");
    expect([only.status, only.checked, only.note]).toEqual(["none", o.note, null]);
    expect((await v1ExportPage(db, "officials", 0, 10)).rows.map((r) => r["official_id"])).toEqual([
      1, 3,
    ]);
    const terms = (await v1ExportPage(db, "official_terms", 0, 10)).rows;
    expect(new Set(terms.map((r) => r["official_id"]))).toEqual(new Set([1, 3]));
  });

  it("labels past, upcoming and vote-only people instead of leaving them out", async () => {
    const { db, sqlite } = await seeded();
    run(
      sqlite,
      `INSERT INTO officials (id, government_id, display_name, name_key, status, created_at, updated_at)
       VALUES (2, '1', 'Sample Member', 'sample member', 'observed', 'x', '2026-12-02'),
              (3, '1', 'Sample Voter', 'sample voter', 'observed', 'x', '2026-12-02'),
              (4, '1', 'Sample Removed', 'sample removed', 'retired', 'x', 'x'),
              (5, '2', 'Sample Elsewhere', 'sample elsewhere', 'verified', 'x', 'x')`,
    );
    run(
      sqlite,
      `INSERT INTO official_terms (official_id, government_id, body, body_kind, office_title,
                                   start_date, end_date, source, updated_at)
       VALUES (2, '1', 'Zoning Board', 'appointed', 'Member', '2020-01-01', '2026-12-10', 'legistar_officerecords', 'x'),
              (2, '1', 'City Council', 'governing', 'Member', '2026-12-10', '2100-01-01', 'legistar_officerecords', 'x'),
              (2, '1', 'Arts Board', 'appointed', 'Member', '2026-12-11', NULL, 'legistar_officerecords', 'x'),
              (4, '1', 'City Council', 'governing', 'Member', '2020-01-01', NULL, 'legistar_officerecords', 'x')`,
    );
    const on = async (d: string) =>
      (await governmentProfile(db, "1", new Date(`${d}T12:00:00Z`)))!.sections
        .find((s) => s.id === "officials")!
        .rows.map((r) => [r["name"], r["body"], r["term"]]);
    // The first and the last day of a term both count as in office.
    expect(await on("2026-12-10")).toEqual([
      ["Sample Member", "City Council", "current"],
      ["Jane Q Person", null, "current"],
      ["Sample Member", "Zoning Board", "current"],
      ["Sample Member", "Arts Board", "upcoming"],
      ["Sample Voter", null, "not_stated"],
    ]);
    expect((await on("2026-12-11")).map((r) => r.slice(1))).toEqual([
      ["City Council", "current"],
      [null, "current"],
      ["Arts Board", "current"],
      ["Zoning Board", "past"],
      [null, "not_stated"],
    ]);
  });

  it("converts Census thousands to dollars; an amount Census does not list is null, never $0", async () => {
    const { db } = await seeded();
    const f = (await governmentProfile(db, "1"))!.sections.find((s) => s.id === "finance")!;
    expect(f.rows[0]).toMatchObject({
      total_revenue_usd: 53_500_000,
      total_expenditure_usd: 42_000_000,
    });
    const z = (await governmentProfile(db, "4"))!.sections.find((s) => s.id === "finance")!;
    expect(z.rows[0]).toMatchObject({
      total_revenue_usd: 51_000,
      total_expenditure_usd: null,
      debt_outstanding_usd: null,
    });
    expect(z.note).toContain(FINANCE_NOT_LISTED_NOTE);
    expect(f.note).toContain(FINANCE_NOT_LISTED_NOTE); // its taxes are not listed
    const zip = new TextDecoder().decode((await exportGovernment(db, "4"))!.zip);
    expect(zip).toMatch(/\r\n,2022,51000,,,no,,,,,1,0\r\n/);
  });

  it("says when the fiscal year ended, not only the survey year", async () => {
    const { db, sqlite } = await seeded();
    run(sqlite, `UPDATE src_census_finance SET fiscal_year_end = '1231' WHERE finance_id = 'f1'`);
    const f = (await governmentProfile(db, "1"))!.sections.find((s) => s.id === "finance")!;
    expect(f.rows[0]).toMatchObject({ fiscal_year_ended: "2021-12-31", data_year: 2022 });
    expect(f.source).toContain("survey year 2022");
  });

  it("takes a county's permits from the county file, whichever loaded last, and sums a split city", async () => {
    const { db, sqlite } = await seeded();
    for (const id of [30, 31, 32])
      run(
        sqlite,
        `INSERT INTO source_snapshots (id, source, source_url, r2_key, sha256, bytes, fetched_at) VALUES (?, 'census_bps', ?, ?, ?, 1, '2026-12-04')`,
        id,
        `u${id}`,
        `k${id}`,
        `s${id}`,
      );
    const bps = (snapshot_id: number, level: string, unit: string, period: string, units: number) =>
      fill(sqlite, "src_census_bps", {
        snapshot_id,
        government_id: "1",
        geo_level: level,
        bps_id: unit,
        period,
        units_1: units,
      });
    bps(30, "county", "005", "2025", 1156);
    bps(31, "place", "990", "2025", 80); // unincorporated part, loaded later
    bps(31, "place", "991", "2025", 20);
    bps(32, "place", "990", "2026-10", 9);
    const permits = async () =>
      (await governmentProfile(db, "1"))!.sections.find((s) => s.id === "building_permits")!;
    const city = await permits();
    const rest = { permit_value_usd: 0, units_in_5_plus: 0, reported_units: null };
    expect(city.rows).toEqual([
      { period: "2025", permitted_units: 100, ...rest },
      { period: "2026-10", permitted_units: 9, ...rest },
    ]);
    expect(city.note).toBeNull();
    run(sqlite, `UPDATE governments SET gov_type = 'county' WHERE id = '1'`);
    const county = await permits();
    expect(county.rows).toEqual([{ period: "2025", permitted_units: 1156, ...rest }]);
    expect(county.note).toMatch(/every city and town in the county/);
  });

  it("says when Census counted the jobs and whether it estimated them", async () => {
    const { db, sqlite } = await seeded();
    run(
      sqlite,
      `INSERT INTO source_snapshots (id, source, source_url, r2_key, sha256, bytes, fetched_at) VALUES (40, 'census_employment_2022', 'e', 'k40', 's40', 1, '2026-12-03')`,
    );
    fill(sqlite, "src_census_employment", {
      snapshot_id: 40,
      government_id: "1",
      function_code: "000",
      ft_employees: 12,
      ft_employees_flag: "R",
      ft_payroll_flag: "R",
      pt_employees_flag: "R",
      pt_payroll_flag: "P",
    });
    const e = (await governmentProfile(db, "1"))!.sections.find((s) => s.id === "employment")!;
    expect(e.source).toBe("Census survey of government employment and payroll, March 2022");
    expect(e.rows[0]).toMatchObject({
      survey_month: "2022-03",
      full_time_employees: 12,
      estimated_by_census: "some figures",
    });
    expect(employmentEstimated(["A", "B", "P", "X"])).toBe("yes");
    expect(employmentEstimated(["R", "C", "Z", "R"])).toBe("no");
    expect(employmentEstimated(["R", null, "R", "R"])).toBeNull();
    expect(employmentEstimated([null, null, null, null])).toBeNull();
  });

  it("an empty section says what we do not know, never that the government has none", async () => {
    const { db } = await seeded();
    const p = (await governmentProfile(db, "4"))!;
    const said = (id: string) => p.sections.find((s) => s.id === id)!.checked;
    expect(said("drinking_water")).toMatch(/have not linked .* does not mean it has no water/);
    expect(said("opioid_payments")).toBe(
      "We hold no payment file for Arkansas, only for Minnesota, New York and Ohio. This government may have been paid.",
    );
    expect(noOpioidPayments("OH")).toMatch(/found no direct payment .* Ohio payment file we hold/);
  });

  it("says what was checked for a government with no website and no data", async () => {
    const { db, sqlite } = await seeded();
    run(
      sqlite,
      `INSERT INTO website_absences (government_id, source, publisher, source_ref, found_at, note)
       VALUES ('4', 'ai', 'research', 'x', '2026-12-05', 'none found')`,
    );
    const p = (await governmentProfile(db, "4"))!;
    const web = p.sections.find((s) => s.id === "website")!;
    expect(web).toMatchObject({ status: "none", source_date: "2026-12-05" });
    expect(web.checked).toMatch(/research/);
    expect(p.sections.find((s) => s.id === "site_map")).toMatchObject({
      status: "none",
      checked: "No website to map.",
    });
    expect(p.sections.find((s) => s.id === "building_permits")).toMatchObject({
      status: "none",
      checked: expect.stringMatching(
        /^We found no permit office .* may issue permits here\.$/,
      ) as string,
    });
  });
});

describe("export", () => {
  it("zips one CSV per section plus a JSON file, with all meetings", async () => {
    const { db } = await seeded();
    const x = (await exportGovernment(db, "1", { wastewater: WASTEWATER }))!;
    expect(x.filename).toBe("city-of-daphne-al.zip");
    const text = new TextDecoder().decode(x.zip);
    for (const id of SECTION_IDS) expect(text).toContain(`city-of-daphne-al/${id}.csv`);
    expect(text).toContain("city-of-daphne-al/government.json");
    // 7 distinct meetings in the CSV, not just the 5 shown.
    expect(text.match(/2025-0\d-10,Planning Commission/g)).toHaveLength(7);
    expect(text).not.toContain("2199-09-09");
    expect(text).toContain("Jane Q Person,Mayor");
    // No email address. Match an address, not a bare "@": the zip's binary headers (DOS time,
    // CRC-32) can hold the byte 0x40, which made a bare /@/ fail at random.
    expect(text).not.toMatch(/[\w.+-]+@[\w-]+\.[\w.-]+/);
    expect(await exportGovernment(db, "nope")).toBeNull();
  });

  it("never publishes a withdrawn meeting, another government's shared portal, or a stale source", async () => {
    const { db, sqlite } = await seeded();
    run(sqlite, `UPDATE meeting_sources SET status = 'shared' WHERE id = 1`);
    const m = (await governmentProfile(db, "1"))!.sections.find((x) => x.id === "meetings")!;
    expect(m).toMatchObject({ status: "none", total: 0, all_url: null });
    run(sqlite, `UPDATE meeting_sources SET status = 'active' WHERE id = 1`);
    run(sqlite, `UPDATE essential_locations SET verdict = 'rejected' WHERE id = 1`);
    const r = (await governmentProfile(db, "1"))!.sections.find((x) => x.id === "meetings")!;
    expect(r.total).toBe(0);
  });

  it("leaves projected opioid amounts out of the payments", async () => {
    const { db, sqlite } = await seeded();
    run(
      sqlite,
      `INSERT INTO source_snapshots (id, source, source_url, r2_key, sha256, bytes, fetched_at) VALUES (9, 'opioid', 'x', 'k9', 's9', 1, '2026-12-01')`,
    );
    const ins = (n: number, kind: string, cents: number) =>
      run(
        sqlite,
        `INSERT INTO src_opioid_payments (snapshot_id, row_no, state, settlement, round_label, round_date, recipient_name, recipient_kind, government_id, match_status, amount_cents, amount_kind) VALUES (9, ?, 'AL', 'x', 'r', '2038-01-01', 'DAPHNE', 'municipal', '1', 'matched', ?, ?)`,
        n,
        cents,
        kind,
      );
    ins(1, "paid", 12345);
    ins(2, "projected", 999);
    const o = (await governmentProfile(db, "1"))!.sections.find((x) => x.id === "opioid_payments")!;
    expect(o.rows).toHaveLength(1);
    expect(o.rows[0]).toMatchObject({ kind: "paid", amount_usd: 123.45 });
  });

  it("exports an empty section as one row saying what was checked", async () => {
    const { db } = await seeded();
    const text = new TextDecoder().decode((await exportGovernment(db, "1"))!.zip);
    expect(text).toContain(
      `status,checked,source,source_date\r\nno data,"${noOpioidPayments("AL")}",Opioid settlement payment tables,`,
    );
  });
});

describe("rowsToCsv", () => {
  it("quotes, doubles quotes, and defuses spreadsheet formulas", () => {
    const csv = rowsToCsv([{ a: 'x,"y"', b: "=1+1", c: null, d: 5 }]);
    expect(csv).toBe('a,b,c,d\r\n"x,""y""",\'=1+1,,5\r\n');
  });
  it("defuses a leading tab or carriage return too", () => {
    expect(rowsToCsv([{ a: "\t=cmd" }])).toBe("a\r\n'\t=cmd\r\n");
    expect(rowsToCsv([{ a: "\r=cmd" }])).toBe('a\r\n"\'\r=cmd"\r\n');
  });
  it("keeps the header when there are no rows", () => {
    expect(rowsToCsv([], ["a", "b"])).toBe("a,b\r\n");
  });
});

describe("buildZip", () => {
  it("writes a valid store-only archive (signatures, counts, crc)", () => {
    const zip = buildZip([
      { name: "a/one.csv", content: "x\r\n1\r\n" },
      { name: "a/two.json", content: '{"é":1}' },
    ]);
    const v = new DataView(zip.buffer);
    expect(v.getUint32(0, true)).toBe(0x04034b50);
    const end = zip.length - 22;
    expect(v.getUint32(end, true)).toBe(0x06054b50);
    expect(v.getUint16(end + 10, true)).toBe(2);
    expect(v.getUint32(14, true)).toBe(crc32(new TextEncoder().encode("x\r\n1\r\n")));
    expect(crc32(new TextEncoder().encode("123456789"))).toBe(0xcbf43926);
  });
  it("refuses traversal, odd names and duplicates", () => {
    expect(() => buildZip([{ name: "../x", content: "" }])).toThrow(ZipError);
    expect(() => buildZip([{ name: "/x", content: "" }])).toThrow(ZipError);
    expect(() => buildZip([{ name: "a b", content: "" }])).toThrow(ZipError);
    expect(() =>
      buildZip([
        { name: "a", content: "" },
        { name: "a", content: "" },
      ]),
    ).toThrow(ZipError);
  });
});

describe("field dictionary", () => {
  it("documents every column a filled section can emit, and nothing else", async () => {
    const { db, sqlite } = await seeded();
    run(
      sqlite,
      `INSERT INTO source_snapshots (id, source, source_url, r2_key, sha256, bytes, fetched_at) VALUES (20, 'dict', 'x', 'k20', 's20', 1, '2026-12-01')`,
    );
    fill(sqlite, "src_census_employment", {
      snapshot_id: 20,
      government_id: "1",
      function_code: "000",
    });
    fill(sqlite, "src_census_bps", {
      snapshot_id: 20,
      government_id: "1",
      period: "2024",
      geo_level: "place",
    });
    fill(sqlite, "src_epa_water_systems", { snapshot_id: 20, government_id: "1" });
    fill(sqlite, "src_opioid_payments", {
      snapshot_id: 20,
      government_id: "1",
      match_status: "matched",
      amount_kind: "paid",
      recipient_kind: "municipal",
    });
    // Connecticut is the one state with both a property tax and a pension file.
    run(sqlite, `UPDATE governments SET state = 'CT' WHERE id = '1'`);
    const p = (await governmentProfile(db, "1", new Date(), {
      bridges: BRIDGES,
      grants: GRANTS,
      turnout: TURNOUT,
      libraries: LIBRARIES,
      electric: ELECTRIC,
      transit: TRANSIT,
      property_tax: PROPERTY_TAX,
      pensions: PENSIONS,
      census_pensions: CENSUS_PENSIONS_FILE,
      california_returns: CALIFORNIA_RETURNS_FILE,
      wastewater: WASTEWATER,
    }))!;
    expect(p.topics.at(-1)!.detail).toBe("federal and state data");
    expect(SECTION_DOCS.map((d) => d.id)).toEqual([...SECTION_IDS]);
    for (const sec of p.sections) {
      expect(sec.status, `${sec.id} filled`).toBe("data");
      const doc = SECTION_DOCS.find((d) => d.id === sec.id)!;
      expect(doc.title).toBe(sec.title);
      const documented = doc.columns.map((c) => c.name);
      const emitted = new Set(sec.rows.flatMap((r) => Object.keys(r)));
      expect(
        documented.filter((c) => !emitted.has(c)),
        `${sec.id} lists unused`,
      ).toEqual([]);
      expect(
        [...emitted].filter((c) => !documented.includes(c)),
        `${sec.id} lacks`,
      ).toEqual([]);
    }
  });

  it("documents the government and section fields the profile carries", async () => {
    const { db } = await seeded();
    const p = (await governmentProfile(db, "1"))!;
    expect(GOVERNMENT_FIELDS.map((f) => f.name).sort()).toEqual(Object.keys(p).sort());
    const meetings = p.sections.find((x) => x.id === "meetings")!;
    expect(SECTION_FIELDS.map((f) => f.name).sort()).toEqual(Object.keys(meetings).sort());
    for (const f of [
      ...GOVERNMENT_FIELDS,
      ...SECTION_FIELDS,
      ...SECTION_DOCS.flatMap((d) => d.columns),
    ])
      expect(f.description.length).toBeGreaterThan(0);
  });
});

describe("meetings from the government's own website", () => {
  const NOW = new Date("2026-12-23T12:00:00Z");
  async function own() {
    const { db, sqlite } = await seeded();
    const doc = (n: string) => `https://daphne.example/${n}.pdf`;
    const add = (date: string, name: string) =>
      run(
        sqlite,
        `INSERT INTO page_meeting_extractions (government_id, essential_location_id, page_url,
           snapshot_id, extractor_version, meeting_date, body, title, agenda_url, date_source, created_at)
         VALUES ('1', 1, 'https://daphne.example/meetings', 1, ?, ?, 'Unchecked Board', 'Unchecked title', ?, 'link_text', 'x')`,
        PAGE_EXTRACTOR_VERSION,
        date,
        doc(name),
      );
    for (let i = 1; i <= 7; i++) add(`2026-0${i}-10`, `a${i}`);
    add("2026-08-10", "dead");
    add("2027-08-10", "far-ahead");
    const link = (name: string, status: string) =>
      run(
        sqlite,
        `INSERT INTO flow_runs (flow, subject_id, status, ran_at) VALUES ('meetings_link_check', ?, ?, '2026-12-02T00:00:00Z')`,
        doc(name),
        status,
      );
    for (const n of ["a1", "a2", "a3", "a4", "a5", "a6", "a7", "far-ahead"]) link(n, "live");
    link("dead", "dead");
    const meetings = async () =>
      (await governmentProfile(db, "1", NOW))!.sections.find((x) => x.id === "meetings")!;
    const noPlatform = () =>
      run(sqlite, `UPDATE meeting_sources SET status = 'shared' WHERE id = 1`);
    return { db, sqlite, meetings, doc, add, link, noPlatform };
  }

  it("shows the latest ones, labelled, when no platform meeting is held", async () => {
    const { sqlite, meetings, doc } = await own();
    expect((await meetings()).own_site).toBeNull(); // platform meetings are held: not both
    run(sqlite, `UPDATE meeting_sources SET status = 'shared' WHERE id = 1`);
    const s = await meetings();
    expect(s.status).toBe("none"); // still nothing from a platform
    expect(s.own_site!.pages).toEqual([
      { url: "https://daphne.example/meetings", read_at: expect.any(String) as string },
    ]);
    expect(s.own_site!.meetings.map((m) => m.date)).toEqual(
      [7, 6, 5, 4, 3].map((n) => `2026-0${n}-10`),
    );
    expect(s.own_site!.meetings[0]).toEqual({
      date: "2026-07-10",
      agenda_url: doc("a7"),
      minutes_url: null,
      video_url: null,
      upcoming: false,
      reading: "document_not_opened",
      links_checked_on: "2026-12-02",
    });
    expect(JSON.stringify(s)).not.toContain("Unchecked");
  });

  it("keeps the public file's rule: a file listed under two dates vouches for neither", async () => {
    const { meetings, add, noPlatform } = await own();
    noPlatform();
    add("2027-06-15", "a7"); // a7.pdf is July 10's agenda too; June is past the 60 days shown
    expect((await meetings()).own_site!.meetings.map((m) => m.date)).toEqual(
      [6, 5, 4, 3, 2].map((n) => `2026-0${n}-10`),
    );
  });

  it("shows past meetings before the next two, and marks those upcoming", async () => {
    const { meetings, add, link, noPlatform } = await own();
    noPlatform();
    for (const d of [4, 11, 18, 25]) {
      add(`2027-01-${String(d).padStart(2, "0")}`, `u${d}`);
      link(`u${d}`, "live");
    }
    expect((await meetings()).own_site!.meetings.map((m) => [m.date, m.upcoming])).toEqual([
      ["2026-07-10", false],
      ["2026-06-10", false],
      ["2026-05-10", false],
      ["2027-01-04", true],
      ["2027-01-11", true],
    ]);
  });

  it("goes past newer rows it may not show", async () => {
    const { meetings, add, noPlatform } = await own();
    noPlatform();
    for (let d = 1; d <= 30; d++) add(`2026-09-${String(d).padStart(2, "0")}`, `x${d}`);
    for (let d = 1; d <= 30; d++) add(`2026-10-${String(d).padStart(2, "0")}`, `y${d}`);
    expect((await meetings()).own_site!.meetings).toHaveLength(5);
  });

  it("leaves out a row whose link carries a sign-in, and still answers", async () => {
    const { sqlite, meetings, noPlatform } = await own();
    noPlatform();
    const bad = "https://user:pw@daphne.example/a7.pdf";
    run(
      sqlite,
      `UPDATE page_meeting_extractions SET agenda_url = ? WHERE meeting_date = '2026-07-10'`,
      bad,
    );
    run(
      sqlite,
      `INSERT INTO flow_runs (flow, subject_id, status, ran_at) VALUES ('meetings_link_check', ?, 'live', '2026-12-02T00:00:00Z')`,
      bad,
    );
    expect((await meetings()).own_site!.meetings[0]!.date).toBe("2026-06-10");
  });

  it("says Read in the topics, and the download holds the same meetings", async () => {
    const { db, noPlatform } = await own();
    noPlatform();
    const p = (await governmentProfile(db, "1", NOW))!;
    expect(p.topics[0]).toEqual({
      id: "meetings",
      label: "Meetings",
      status: "read",
      detail: "its own website",
      section: "meetings",
    });
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    try {
      const zip = new TextDecoder().decode((await exportGovernment(db, "1"))!.zip);
      expect(zip).toContain("date,agenda_url,minutes_url,video_url,upcoming,reading");
      expect(zip).not.toContain("no data,No meetings on a platform we read"); // the CSV
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows nothing read from a website the government no longer has", async () => {
    const { sqlite, meetings } = await own();
    run(sqlite, `UPDATE meeting_sources SET status = 'shared' WHERE id = 1`);
    run(sqlite, `UPDATE government_websites SET status = 'unresolved' WHERE government_id = '1'`);
    expect((await meetings()).own_site).toBeNull();
  });
});

describe("what we have, and from where", () => {
  it("marks meetings Read, located essentials Linked only, the rest Not found yet, federal data Read", async () => {
    const { db } = await seeded();
    const p = (await governmentProfile(db, "1"))!;
    expect(p.topics.map((t) => [t.label, t.status, t.detail, t.section])).toEqual([
      ["Meetings", "read", null, "meetings"],
      ["Budget", "not_found", null, "site_map"],
      ["Ordinances", "not_found", null, "site_map"],
      ["Elections", "not_found", null, "site_map"],
      ["Permits", "not_found", null, "site_map"],
      ["Public records", "not_found", null, "site_map"],
      ["Notices", "not_found", null, "site_map"],
      ["Finance", "read", "federal data", "finance"],
    ]);
  });

  it("says Linked only for a located page we have not read, and nothing for a town with no website", async () => {
    const { db, sqlite } = await seeded();
    run(
      sqlite,
      `INSERT INTO essential_locations (id, government_id, website_candidate_id, category, url, host_kind, method, verdict, verified_at, found_at)
       VALUES (2, '1', 1, 'budget_finance', 'https://daphne.cleargov.com/', 'vendor', 'module_path', 'confirmed', '2026-10-28', '2026-10-20')`,
    );
    run(
      sqlite,
      `INSERT INTO government_essentials VALUES ('1', 'budget_finance', 1, 'found', 2, '2026-10-28')`,
    );
    // No meetings on a platform we read: a located meetings page is Linked only.
    run(sqlite, `UPDATE meeting_sources SET status = 'shared' WHERE id = 1`);
    const p = (await governmentProfile(db, "1"))!;
    const by = Object.fromEntries(p.topics.map((t) => [t.id, t.status]));
    expect(by).toMatchObject({
      meetings: "linked",
      budget_finance: "linked",
      permits_licensing: "not_found",
    });
    const none = (await governmentProfile(db, "3"))!;
    expect(none.topics.every((t) => t.status === "not_found")).toBe(true);
    expect(none.topics.at(-1)).toMatchObject({
      id: "federal",
      label: "Federal data",
      detail: null,
    });
  });

  it("names what each section holds and what it is not", async () => {
    const { db } = await seeded();
    const p = (await governmentProfile(db, "1"))!;
    const by = Object.fromEntries(p.sections.map((x) => [x.id, x]));
    expect(by["finance"]).toMatchObject({ holding: "read" });
    expect(by["finance"]!.not_from).toContain("not the government's own budget");
    expect(by["site_map"]).toMatchObject({ holding: "linked" });
    expect(by["site_map"]!.not_from).toContain("we have not read them");
    expect(by["meetings"]).toMatchObject({ holding: "read", not_from: null });
    expect(by["website"]).toMatchObject({ holding: null, not_from: null });
    // An empty section claims nothing.
    expect(by["employment"]).toMatchObject({ status: "none", holding: null, not_from: null });
  });

  it("groups meetings by board, per source, and counts what is scheduled", async () => {
    const { db, sqlite } = await seeded();
    const next = new Date(Date.now() + 10 * 86_400_000).toISOString().slice(0, 10);
    run(
      sqlite,
      `INSERT INTO meetings (id, meeting_source_id, government_id, platform, vendor_event_id, body, meeting_date, snapshot_id, first_seen_at, updated_at)
       VALUES (20, 1, '1', 'agendacenter', 'e20', 'City Council', ?, 1, 'x', 'x')`,
      next,
    );
    // A placeholder posted far ahead is listed elsewhere but not counted as upcoming.
    const far = new Date(Date.now() + (UPCOMING_WINDOW_DAYS + 30) * 86_400_000)
      .toISOString()
      .slice(0, 10);
    run(
      sqlite,
      `INSERT INTO meetings (id, meeting_source_id, government_id, platform, vendor_event_id, body, meeting_date, snapshot_id, first_seen_at, updated_at)
       VALUES (21, 1, '1', 'agendacenter', 'e21', 'City Council', ?, 1, 'x', 'x')`,
      far,
    );
    const m = (await governmentProfile(db, "1"))!.sections.find((x) => x.id === "meetings")!;
    // The governing body (governing-body-names.ts) comes first, then the most meetings.
    expect(m.bodies!.map((b) => [b.name, b.held, b.upcoming, b.governing])).toEqual([
      ["City Council", 0, 1, true],
      ["Planning Commission", 7, 0, false],
      ["Cancelled twin", 1, 0, false],
    ]);
    expect(m.upcoming).toEqual({
      count: 1,
      window_days: UPCOMING_WINDOW_DAYS,
      next_date: next,
      next_body: "City Council",
    });
    expect(m.sources).toEqual([
      expect.objectContaining({
        platform: "agendacenter",
        platform_name: "AgendaCenter",
        host: "daphneal.com",
        held: 10, // every published meeting, the far placeholder too
        read_at: "2026-12-09",
      }),
    ]);
    // Past meetings lead; the upcoming one follows them (shownMeetings).
    expect(m.rows.map((r) => r["date"]).slice(-2)).toEqual([next, far]);
    expect(m.rows[0]!["date"]).toBe("2025-08-01");
    expect(m.source).toBe("AgendaCenter meeting portal");
  });
});

describe("governmentMeetings", () => {
  it("lists held meetings by board, newest first, and only the next few upcoming", async () => {
    const { db, sqlite } = await seeded();
    const now = new Date("2026-12-20T12:00:00Z");
    for (let i = 0; i < UPCOMING_SHOWN + 3; i++)
      run(
        sqlite,
        `INSERT INTO meetings (id, meeting_source_id, government_id, platform, vendor_event_id, body, meeting_date, snapshot_id, first_seen_at, updated_at)
         VALUES (?, 1, '1', 'agendacenter', ?, 'Planning Commission Agenda', ?, 1, 'x', 'x')`,
        30 + i,
        `u${i}`,
        `2027-0${i + 1}-15`,
      );
    const p = (await governmentMeetings(db, "1", now))!;
    expect(p).toMatchObject({
      id: "1",
      name: "City of Daphne",
      state_name: "Alabama",
      truncated: false,
    });
    expect(p.total).toBe(8 + UPCOMING_SHOWN + 3);
    expect(p.upcoming.shown.map((r) => r["date"])).toEqual(
      Array.from({ length: UPCOMING_SHOWN }, (_, i) => `2027-0${i + 1}-15`),
    );
    expect(p.upcoming.more).toBe(3);
    expect(p.bodies.map((b) => [b.name, b.count])).toEqual([
      ["Cancelled twin", 1],
      ["Planning Commission", 7],
    ]);
    const pc = p.bodies[1]!.meetings.map((r) => r["date"]);
    expect(pc).toEqual([...pc].sort().reverse());
    expect(p.bodies[1]!.meetings[0]).not.toHaveProperty("source_id");
    expect(p.sources).toHaveLength(1);
    // Source counts cover every meeting, as on the town page, not only the rows listed.
    const town = (await governmentProfile(db, "1", now))!.sections.find(
      (x) => x.id === "meetings",
    )!;
    expect(p.sources).toEqual(town.sources);
  });

  describe("a source we have not read lately", () => {
    const both = async (db: Awaited<ReturnType<typeof seeded>>["db"], now: string) => {
      const at = new Date(now);
      const town = (await governmentProfile(db, "1", at))!.sections.find(
        (x) => x.id === "meetings",
      )!;
      const page = (await governmentMeetings(db, "1", at))!;
      expect(page.sources).toEqual(town.sources);
      return { source: town.sources![0]!, sourceDate: town.source_date };
    };
    const NOTE = "Last read December 9, 2026. New meetings may be missing.";

    it("says so after ten days", async () => {
      const { db } = await seeded();
      expect((await both(db, "2026-12-19T12:00:00Z")).source.late_note).toBeNull();
      expect((await both(db, "2026-12-20T12:00:00Z")).source.late_note).toBe(NOTE);
    });

    it("says so at once when the site or the shared host refused us", async () => {
      const { db, sqlite } = await seeded();
      const refused = (flow: string, subject: string) =>
        run(
          sqlite,
          `INSERT INTO flow_runs (flow, subject_id, status, ran_at) VALUES (?, ?, 'refused', '2026-12-10T19:12:19Z')`,
          flow,
          subject,
        );
      run(sqlite, `UPDATE meeting_sources SET tenant = 'https://www.daphneal.com'`);
      refused("client_refusal", "agendacenter:daphneal.com");
      expect((await both(db, "2026-12-10T20:00:00Z")).source.late_note).toBe(NOTE);
      run(sqlite, `UPDATE meeting_sources SET platform = 'legistar', tenant = 'daphne'`);
      expect((await both(db, "2026-12-10T20:00:00Z")).source.late_note).toBeNull();
      refused("platform_refusal", "legistar");
      expect((await both(db, "2026-12-10T20:00:00Z")).source.late_note).toBe(NOTE);
    });

    it("keeps naming a failing source whose meetings are shown, with its last read that worked", async () => {
      const { db, sqlite } = await seeded();
      const load = (status: string, at: string) =>
        run(
          sqlite,
          `INSERT INTO flow_runs (flow, subject_id, status, ran_at) VALUES ('meetings_load', 'meeting_source:1', ?, ?)`,
          status,
          at,
        );
      load("loaded", "2026-12-09T00:00:00Z");
      load("fetch_failed", "2026-12-24T17:00:00Z");
      run(
        sqlite,
        `UPDATE meeting_sources SET status = 'failing', last_outcome = 'fetch_failed', last_fetched_at = '2026-12-24T17:00:00Z'`,
      );
      const { source, sourceDate } = await both(db, "2026-12-24T18:00:00Z");
      expect(source).toMatchObject({ read_at: "2026-12-09", late_note: NOTE });
      expect(sourceDate).toBe("2026-12-09");
      sqlite.exec(`PRAGMA foreign_keys = OFF; DELETE FROM meetings`);
      expect((await governmentMeetings(db, "1"))!.sources).toEqual([]);
    });
  });

  it("is null for an unknown or inactive government, and empty for one with no meetings", async () => {
    const { db } = await seeded();
    expect(await governmentMeetings(db, "nope")).toBeNull();
    expect(await governmentMeetings(db, "5")).toBeNull();
    expect(await governmentMeetings(db, "3")).toMatchObject({
      total: 0,
      bodies: [],
      upcoming: { shown: [], more: 0 },
      sources: [],
    });
  });
});

describe("private names in meeting titles (invented)", () => {
  it("masks a name and a phone in what the page and the export show", async () => {
    const { db, sqlite } = await seeded();
    run(
      sqlite,
      `UPDATE meetings SET body = NULL, title = 'Town hall with Gerald Voss, dial 555-010-0199' -- pr-gate: allow (invented name)
       WHERE id = 7`,
    );
    const text = JSON.stringify(await governmentProfile(db, "1"));
    expect(text).toContain("Town hall with [name withheld], dial [contact withheld]");
    expect(text).not.toMatch(/Voss|010-0199/);
    expect(JSON.stringify(await governmentMeetings(db, "1"))).not.toMatch(/Voss|010-0199/);
  });
});
