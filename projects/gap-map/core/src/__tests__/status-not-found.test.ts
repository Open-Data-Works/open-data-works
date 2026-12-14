// The directory headline per rulings/directory-not-found v2, section 4: answered = with a website +
// none (confirmed) + not found after a standard search, on one base of all governments.
import { describe, expect, it } from "vitest";
import { directoryStatus } from "../status.js";
import { migratedD1, seedGovernments } from "./sqlite-d1.js";

describe("directoryStatus: not found and answered", () => {
  it("counts a recent not_found run once, never over a website or a confirmed none", async () => {
    const { db, sqlite } = await migratedD1();
    seedGovernments(sqlite, [
      { id: "1", name: "A", population: 1000 },
      { id: "2", name: "B", population: 100 },
      { id: "3", name: "C", population: 100 },
      { id: "4", name: "D", population: 100 },
      { id: "5", name: "E", population: 100 },
      { id: "6", name: "F", population: 600 },
    ]);
    const recent = new Date(Date.now() - 10 * 86_400_000).toISOString();
    const old = new Date(Date.now() - 400 * 86_400_000).toISOString();
    const run = (id: string, at: string) =>
      `INSERT INTO flow_runs (flow, subject_id, status, ran_at) VALUES ('website_research', '${id}', 'not_found', '${at}');`;
    sqlite.exec(`
      INSERT INTO government_websites (government_id, website_url, status, updated_at)
      VALUES ('1', 'https://a.example/', 'found', '2026-12-01'),
             ('2', NULL, 'confirmed_none', '2026-12-01'),
             ('5', NULL, 'none_found', '2026-12-01');
      ${run("1", recent)} -- found since: a website
      ${run("2", recent)} -- confirmed none: counted once, as none
      ${run("3", recent)} ${run("3", recent)} -- two runs, one government
      ${run("4", old)} -- older than a year: searched again, not answered
      ${run("5", recent)} -- one publisher's none is not an answer; the not found is
    `);
    const all = (await directoryStatus(db)).coverage.find((c) => c.gov_type === "all");
    expect(all).toMatchObject({
      governments: 6,
      found: 1,
      confirmed_none: 1,
      not_found: 2,
      answered: 4,
      answered_pct: 66.7,
      answered_pop_pct: 65,
    });
  });
});
