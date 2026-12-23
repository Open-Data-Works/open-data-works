import { readFileSync } from "node:fs";
import { NUMBER_DRAFTS } from "@gap-map/core";
import { describe, expect, it } from "vitest";
import { MAX_SHOWN_IDS } from "../routes/numbers-check.js";
import { bundledFiles, bundledFilesWithDrafts } from "../bundled-files.js";
import { app, type Env } from "../index.js";
import { TEST_ADMIN_KEY, TEST_ADMIN_KEY_SHA256 } from "./admin-key.js";

const AUTH = { Authorization: `Bearer ${TEST_ADMIN_KEY}` };

/** A real SQLite database with the migrations and one county's finance record. */
async function env(): Promise<Env> {
  const path = "../../../../scripts/lib/local-d1.mjs"; // plain JS, no types
  const { localD1 } = (await import(/* @vite-ignore */ path)) as {
    localD1: () => { db: D1Database; sqlite: { exec(sql: string): void } };
  };
  const { db, sqlite } = localD1();
  sqlite.exec(`PRAGMA foreign_keys = OFF;
    INSERT INTO source_snapshots (id, source, source_url, r2_key, sha256, bytes, fetched_at)
      VALUES (1, 'census_finance_2024', 'https://example.gov/f.zip', 'k', 'x', 5000000, '2026-12-03');
    INSERT INTO governments (id, name, gov_type, state, fips_state, fips_county, population,
                             snapshot_id, updated_at, is_active)
      VALUES ('150000', 'COUNTY OF WRIGHT', 'county', 'MN', '27', '171', 1, 1, '2026-10-01', 1),
             ('207957', 'CITY OF INDIANAPOLIS', 'municipal', 'IN', '18', '097', 1, 1, '2026-10-01', 1);
    INSERT INTO src_census_finance (snapshot_id, finance_id, government_id, fips_state, unit_type, name, data_year,
        fiscal_year_end, item_count, imputed_item_count, reported_item_count, imputed,
        total_revenue, taxes, property_tax, intergovernmental_revenue, total_expenditure,
        capital_outlay, debt_outstanding)
      VALUES (1, 'f', '150000', '27', 'county', 'WRIGHT', 2024, '1231', 30, 0, 30, 0, 1000, 400, 300, 90, 1100, 70, 0);`);
  return { ADMIN_KEY_SHA256: TEST_ADMIN_KEY_SHA256, GAPMAP_DB: db, SOURCES: {} as R2Bucket };
}
const get = async (path: string, headers: Record<string, string> = AUTH) => {
  const res = await app.request(`/admin/numbers-check/${path}`, { headers }, await env());
  return { status: res.status, body: await res.json<Record<string, unknown>>() };
};

describe("GET /admin/numbers-check", () => {
  it("needs the admin key", async () => {
    expect((await get("draw?dataset=money&seed=20261223", {})).status).toBe(401);
    expect((await get("shown?dataset=money&ids=150000", {})).status).toBe(401);
  });

  it("draws the governments of each kind", async () => {
    const { status, body } = await get("draw?dataset=money&seed=20261223");
    expect(status).toBe(200);
    expect(body).toMatchObject({ dataset: "money", seed: 20261223 });
    expect((body["rows"] as { stratum: string }[]).map((r) => r.stratum)).toEqual([
      "any",
      "zero or missing debt",
      "fiscal year end",
    ]);
  });

  it("reads a draft's file, which the public profile is never given", async () => {
    for (const [dataset, words] of [
      ["property_tax", "We hold no property tax file for Minnesota."],
      ["pensions", "We hold no pension file for Minnesota."],
    ]) {
      const { status, body } = await get(`shown?dataset=${dataset}&ids=150000`);
      expect(status).toBe(200);
      expect(body["shown"]).toMatchObject({ "150000": { card: null, rows: [] } });
      const files = await bundledFilesWithDrafts();
      const place = { id: "150000", name: "X", gov_type: "county", state: "MN" };
      const { section } = NUMBER_DRAFTS.find((d) => d.id === dataset)!.read([], place, files);
      expect(section.checked).toBe(words);
    }
    expect(Object.keys(await bundledFiles())).toEqual(["bridges", "grants"]);
  });

  it("names each file as the local check will look it up", async () => {
    const path = "../../../../scripts/lib/local-numbers.mjs"; // plain JS, no types
    const { bundledFileNames } = (await import(/* @vite-ignore */ path)) as {
      bundledFileNames: (source: string) => Record<string, string>;
    };
    const source = readFileSync(new URL("../bundled-files.ts", import.meta.url).pathname, "utf8");
    expect(Object.keys(bundledFileNames(source)).sort()).toEqual(
      Object.keys(await bundledFilesWithDrafts()).sort(),
    );
  });

  it("answers what the page shows, and leaves out a government we do not have", async () => {
    const { body } = await get("shown?dataset=money&ids=150000,999999");
    const shown = body["shown"] as Record<string, { place: object; card: object }>;
    expect(Object.keys(shown)).toEqual(["150000"]);
    expect(shown["150000"]).toMatchObject({
      place: { name: "County of Wright", state: "MN" },
      card: { id: "money", period: "Year ended Dec 31, 2023" },
      rows: [{ total_revenue_usd: 1_000_000 }],
    });
  });

  it("draws and shows a dataset that ships as a file", async () => {
    const { body } = await get("draw?dataset=bridges&seed=20261223");
    const kinds = (body["rows"] as { stratum: string }[]).map((r) => r.stratum);
    expect(kinds).toContain("merged city and county");
    const shown = (await get("shown?dataset=bridges&ids=207957")).body["shown"];
    expect(shown).toMatchObject({ "207957": { card: { id: "bridges" } } });
  });

  it("refuses an unknown dataset, a bad seed and bad or too many ids", async () => {
    const unknown = await get("draw?dataset=nope&seed=1");
    expect(unknown.status).toBe(400);
    expect(String(unknown.body["error"])).toContain("money");
    for (const seed of ["", "0", "1;DROP", "99999999999"])
      expect((await get(`draw?dataset=money&seed=${seed}`)).status).toBe(400);
    const many = Array.from({ length: MAX_SHOWN_IDS + 1 }, (_, i) => i + 1).join(",");
    for (const ids of ["", "a", "1'", many])
      expect((await get(`shown?dataset=money&ids=${ids}`)).status).toBe(400);
  });
});
