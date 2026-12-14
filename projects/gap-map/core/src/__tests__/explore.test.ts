import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import {
  CHECKED_BANDS,
  EXPLORE_PARAMS,
  PLATFORMS,
  SECTIONS,
  EXPLORE_WEBSITE_STATUSES,
  buildWhere,
  countMatches,
  exploreOptions,
  fetchRows,
  filtersToQuery,
  outputColumns,
  parseExploreFilters,
  renderRows,
  type ExploreFilters,
} from "../explore.js";
import { ESSENTIAL_CATEGORIES } from "../essentials-detect.js";
import { migratedD1, seedGovernments } from "./sqlite-d1.js";

const parse = (q: string): ExploreFilters => {
  const r = parseExploreFilters(new URLSearchParams(q));
  if (!r.ok) throw new Error(r.error);
  return r.filters;
};
const NOW = new Date("2026-12-14T12:00:00Z");

async function seeded() {
  const { db, sqlite } = await migratedD1();
  seedGovernments(sqlite, [
    {
      id: "1",
      name: "City of Daphne",
      state: "AL",
      county: "BALDWIN",
      status: "found",
      population: 28777,
    },
    {
      id: "2",
      name: "Dayton",
      state: "OH",
      county: "MONTGOMERY",
      status: "found",
      population: 137000,
    },
    { id: "3", name: "Town of Dayton", state: "TN", county: "RHEA", population: 7000 },
    {
      id: "4",
      name: "Mammoth Spring",
      state: "AR",
      county: "FULTON",
      status: "confirmed_none",
      population: 935,
    },
    {
      id: "5",
      name: "Tiny Twp",
      state: "AL",
      county: "BALDWIN",
      status: "none_found",
      population: 50,
    },
  ]);
  const w = (id: string, url: string, checked: string | null) =>
    sqlite
      .prepare(
        `UPDATE government_websites SET website_url = ?, checked_at = ? WHERE government_id = ?`,
      )
      .all(url, checked, id);
  w("1", "https://www.daphneal.com/", "2026-12-10T00:00:00Z");
  w("2", "https://www.daytonohio.gov:8443/about", "2026-09-01T00:00:00Z");
  sqlite.prepare(`UPDATE governments SET gov_type = 'municipal' WHERE id IN ('1','2','4')`).all();
  sqlite
    .prepare(
      `INSERT INTO website_candidates (id, government_id, url, source, found_at) VALUES (1, '1', 'https://www.daphneal.com/', 'census', 'x'), (2, '2', 'https://www.daytonohio.gov/', 'census', 'x')`,
    )
    .all();
  sqlite
    .prepare(
      `INSERT INTO essential_locations (id, government_id, website_candidate_id, category, url, host_kind, vendor, method, verdict, found_at)
       VALUES (1, '1', 1, 'meetings', 'https://daphneal.com/AgendaCenter', 'own_site', 'civicplus', 'vendor_link', 'confirmed', 'x'),
              (2, '2', 2, 'meetings', 'https://dayton.legistar.com/', 'vendor', 'legistar', 'vendor_link', 'confirmed', 'x'),
              (3, '2', 2, 'budget_finance', 'https://dayton.gov/budget', 'own_site', NULL, 'url_path', 'confirmed', 'x')`,
    )
    .all();
  sqlite
    .prepare(
      `INSERT INTO government_essentials VALUES ('1','meetings',1,'found',1,'x'),('2','meetings',2,'found',2,'x'),('2','budget_finance',2,'found',3,'x')`,
    )
    .all();
  return { db, sqlite };
}
const ids = async (db: D1Database, q: string) =>
  (await fetchRows(db, parse(q), { limit: 100, now: NOW })).map((r) => r.id);

describe("parseExploreFilters", () => {
  it("accepts every documented parameter and canonicalises", () => {
    const f = parse(
      "state=al,oh&county=Baldwin&type=Municipal&pop_min=100&pop_max=5000&website=found&essentials=meetings&platform=civicplus&gov=yes&checked=within_30&sections=essentials&format=json",
    );
    expect(f).toMatchObject({
      states: ["AL", "OH"],
      types: ["municipal"],
      popMin: 100,
      popMax: 5000,
      gov: true,
      format: "json",
      sections: ["essentials"],
    });
    expect(filtersToQuery(f, { withOutput: true })).toBe(
      "state=AL%2COH&county=Baldwin&type=municipal&pop_min=100&pop_max=5000&website=found&essentials=meetings&platform=civicplus&gov=yes&checked=within_30&sections=essentials&format=json",
    );
    // The canonical query parses back to the same filters.
    expect(parse(filtersToQuery(f, { withOutput: true }))).toEqual(f);
  });

  it("defaults to csv with the website section", () => {
    expect(parse("")).toMatchObject({ format: "csv", sections: ["website"], states: [] });
  });

  it("refuses unknown values and parameters, with the valid list in the message", () => {
    const bad = (q: string) => {
      const r = parseExploreFilters(new URLSearchParams(q));
      expect(r.ok).toBe(false);
      return r.ok ? "" : r.error;
    };
    expect(bad("state=ZZ")).toContain("Unknown state");
    expect(bad("type=village")).toContain("county, municipal, township");
    expect(bad("website=maybe")).toContain("found");
    expect(bad("essentials=parks")).toContain("meetings");
    expect(bad("platform=nope")).toContain("civicplus");
    expect(bad("checked=today")).toContain("within_7");
    expect(bad("gov=maybe")).toContain("yes");
    expect(bad("format=xml")).toContain("csv");
    expect(bad("pop_min=-1")).toContain("whole number");
    expect(bad("pop_min=10&pop_max=5")).toContain("more than");
    expect(bad("sort=name")).toContain(EXPLORE_PARAMS.join(", "));
    expect(bad(`county=${"x".repeat(61)}`)).toContain("at most");
  });

  it("refuses a filter that would bind too many parameters", () => {
    const counties = Array.from({ length: 99 }, (_, i) => `c${i}`).join(",");
    const r = parseExploreFilters(new URLSearchParams(`county=${counties}`));
    expect(r.ok).toBe(false);
  });
});

describe("registries", () => {
  it("covers every essential category, website status and band in options", () => {
    const o = exploreOptions();
    expect(o.essentials.map((e) => e.key)).toEqual(ESSENTIAL_CATEGORIES);
    expect(o.website.map((w) => w.key)).toEqual(Object.keys(EXPLORE_WEBSITE_STATUSES));
    expect(o.checked.map((c) => c.key)).toEqual(Object.keys(CHECKED_BANDS));
    expect(o.platforms).toEqual(PLATFORMS);
    expect(PLATFORMS).toContain("legistar");
    expect(o.states).toHaveLength(Object.keys(o.states).length);
    expect(o.states.find((s) => s.code === "AL")?.name).toBe("Alabama");
  });

  it("every section's columns have a select and appear in outputColumns", () => {
    const all = outputColumns(Object.keys(SECTIONS) as (keyof typeof SECTIONS)[]);
    for (const s of Object.values(SECTIONS)) for (const c of s.columns) expect(all).toContain(c);
    expect(new Set(all).size).toBe(all.length);
  });
});

describe("site sitemap", () => {
  it("links /explore?state=XX for every state the filter accepts, and no other", () => {
    const xml = (readFileSync as unknown as (u: URL, e: "utf8") => string)(
      new URL("../../../workers/site/public/sitemap.xml", import.meta.url),
      "utf8",
    );
    const inMap = [...xml.matchAll(/explore\?state=([A-Z]{2})</g)].map((m) => m[1]).sort();
    const codes = exploreOptions()
      .states.map((s) => s.code)
      .sort();
    expect(inMap).toEqual(codes);
  });
});

describe("explore SQL", () => {
  it("binds every user value; none appears in the SQL text", () => {
    const f = parse("state=AL&county=O'Brien%27;DROP&platform=legistar&checked=within_7");
    const { where, params } = buildWhere(f, NOW);
    expect(where).not.toContain("DROP");
    expect(params).toContain("AL");
    expect(params.some((p) => typeof p === "string" && p.includes("drop"))).toBe(true);
  });

  it("filters by state, county (with or without 'County'), type and population", async () => {
    const { db } = await seeded();
    expect(await ids(db, "state=AL")).toEqual(["1", "5"]);
    expect(await ids(db, "state=AL,OH")).toEqual(["1", "2", "5"]);
    expect(await ids(db, "county=baldwin")).toEqual(["1", "5"]);
    expect(await ids(db, "county=Baldwin County")).toEqual(["1", "5"]);
    expect(await ids(db, "type=municipal")).toEqual(["1", "2", "4"]);
    expect(await ids(db, "type=township")).toEqual(["3", "5"]);
    expect(await ids(db, "pop_min=1000&pop_max=30000")).toEqual(["1", "3"]);
    expect(await ids(db, "pop_min=137000")).toEqual(["2"]);
  });

  it("filters by website status, including never-checked rows with no layer-1 row", async () => {
    const { db } = await seeded();
    expect(await ids(db, "website=found")).toEqual(["1", "2"]);
    expect(await ids(db, "website=confirmed_none")).toEqual(["4"]);
    expect(await ids(db, "website=none_found")).toEqual(["5"]);
    expect(await ids(db, "website=unresolved")).toEqual(["3"]);
    expect(await ids(db, "website=found,unresolved")).toEqual(["1", "2", "3"]);
  });

  it("filters .gov by the host, not the path, and handles a port", async () => {
    const { db, sqlite } = await seeded();
    expect(await ids(db, "gov=yes")).toEqual(["2"]); // daytonohio.gov:8443
    expect(await ids(db, "gov=no")).toEqual(["1"]); // daphneal.com
    // A .gov in the path of a non-.gov site is not a .gov site.
    sqlite
      .prepare(
        `UPDATE government_websites SET website_url = 'https://daphneal.com/a.gov' WHERE government_id = '1'`,
      )
      .all();
    expect(await ids(db, "gov=yes")).toEqual(["2"]);
    expect(await ids(db, "gov=no")).toEqual(["1"]);
  });

  it("filters by essentials found (all listed) and by platform", async () => {
    const { db } = await seeded();
    expect(await ids(db, "essentials=meetings")).toEqual(["1", "2"]);
    expect(await ids(db, "essentials=meetings,budget_finance")).toEqual(["2"]);
    expect(await ids(db, "platform=civicplus")).toEqual(["1"]);
    expect(await ids(db, "platform=civicplus,legistar")).toEqual(["1", "2"]);
    expect(await ids(db, "essentials=elections")).toEqual([]);
  });

  it("filters by last checked", async () => {
    const { db } = await seeded();
    expect(await ids(db, "checked=within_7")).toEqual(["1"]);
    expect(await ids(db, "checked=within_90")).toEqual(["1"]);
    expect(await ids(db, "checked=older_90")).toEqual(["2"]);
    expect(await ids(db, "checked=never")).toEqual(["3", "4", "5"]);
  });

  it("excludes inactive governments from count and rows", async () => {
    const { db, sqlite } = await seeded();
    sqlite.prepare(`UPDATE governments SET is_active = 0 WHERE id = '3'`).all();
    expect(await countMatches(db, parse(""), NOW)).toBe(4);
    expect(await ids(db, "")).not.toContain("3");
  });

  it("count equals the rows returned and combines filters with AND", async () => {
    const { db } = await seeded();
    for (const q of ["", "state=AL", "state=AL&website=found", "type=municipal&pop_max=1000"]) {
      expect(await countMatches(db, parse(q), NOW)).toBe((await ids(db, q)).length);
    }
    expect(await ids(db, "state=AL&website=found")).toEqual(["1"]);
  });

  it("pages by keyset on id", async () => {
    const { db } = await seeded();
    const f = parse("");
    const a = await fetchRows(db, f, { limit: 2, now: NOW });
    const b = await fetchRows(db, f, { limit: 2, afterId: String(a[1]!.id), now: NOW });
    expect([...a, ...b].map((r) => r.id)).toEqual(["1", "2", "3", "4"]);
  });
});

describe("rendering", () => {
  it("renders CSV with the section columns even when empty, and JSON as rows", async () => {
    const { db } = await seeded();
    const f = parse("sections=website,essentials,census&state=AL");
    const rows = await fetchRows(db, f, { limit: 10, now: NOW });
    const csv = renderRows(rows, f);
    expect(csv.split("\r\n")[0]).toBe(outputColumns(f.sections).join(","));
    expect(csv).toContain("https://daphneal.com/AgendaCenter");
    expect(renderRows([], f).trim()).toBe(outputColumns(f.sections).join(","));
    const j = parse("format=json&state=AL");
    expect(JSON.parse(renderRows(await fetchRows(db, j, { limit: 10, now: NOW }), j))).toHaveLength(
      2,
    );
  });

  it("neutralises spreadsheet formulas in names", async () => {
    const { db, sqlite } = await seeded();
    sqlite.prepare(`UPDATE governments SET name = '=HYPERLINK("x")' WHERE id = '1'`).all();
    const f = parse("state=AL");
    const csv = renderRows(await fetchRows(db, f, { limit: 10, now: NOW }), f);
    expect(csv).toContain(`"'=HYPERLINK(""x"")"`);
  });
});

vi.useRealTimers();
