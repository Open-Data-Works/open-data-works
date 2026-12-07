import { describe, expect, it } from "vitest";
import {
  COUNTY_OFFICE_METHOD,
  COUNTY_OFFICE_SCORE,
  TOWN_RUN_ELECTION_STATES,
  isCountyOfficePage,
  proposeCountyElections,
} from "../essentials-county.js";
import { refreshEssentials } from "../essentials-crawl.js";
import { checkPage } from "../essentials-verify.js";
import { migratedD1, seedGovernments } from "./sqlite-d1.js";

const COUNTY_URL = "https://adamscounty.gov/elections";

/**
 * Adams County (OH, 39/001) with a confirmed elections page, and towns in it:
 * 10 publishes nothing about elections (read in full); 11 has its own page; 12's crawl was
 * partial; 13 is in another county; 14 is a Michigan township (its clerk runs elections).
 */
async function world() {
  const { db, sqlite } = await migratedD1();
  seedGovernments(sqlite, [
    { id: "1", name: "Adams County", status: "found", state: "OH" },
    { id: "10", name: "Union Township", status: "found", state: "OH" },
    { id: "11", name: "Sharon Township", status: "found", state: "OH" },
    { id: "12", name: "Partial Village", status: "found", state: "OH" },
    { id: "13", name: "Elsewhere Township", status: "found", state: "OH" },
    { id: "14", name: "Bedford Township", status: "found", state: "MI" },
    { id: "2", name: "Calhoun County", status: "found", state: "MI" },
  ]);
  const set = (id: string, type: string, fs: string, fc: string) =>
    sqlite
      .prepare(`UPDATE governments SET gov_type = ?, fips_state = ?, fips_county = ? WHERE id = ?`)
      .all(type, fs, fc, id);
  set("1", "county", "39", "001");
  set("10", "township", "39", "001");
  set("11", "township", "39", "001");
  set("12", "municipal", "39", "001");
  set("13", "township", "39", "003");
  set("14", "township", "26", "025");
  set("2", "county", "26", "025");
  const site = (gid: string) => {
    const cid = Number(gid) * 10;
    sqlite
      .prepare(
        `INSERT INTO website_candidates (id, government_id, url, source, found_at, verdict)
         VALUES (?, ?, ?, 'manual', '2026-10-01', 'accepted')`,
      )
      .all(cid, gid, `https://g${gid}.gov/`);
    sqlite
      .prepare(
        `UPDATE government_websites SET website_url = ?, candidate_id = ? WHERE government_id = ?`,
      )
      .all(`https://g${gid}.gov/`, cid, gid);
    sqlite
      .prepare(
        `INSERT INTO essential_crawls (government_id, website_candidate_id, site_access, pages_fetched, crawled_at)
         VALUES (?, ?, ?, 3, '2026-10-14')`,
      )
      .all(gid, cid, gid === "12" ? "partial" : "ok");
    // An ok crawl that proposed no elections page records a crawl absence (a partial one none).
    if (gid !== "12")
      sqlite
        .prepare(
          `INSERT INTO essential_absences (government_id, website_candidate_id, category, publisher, recorded_at)
           VALUES (?, ?, 'elections', 'crawl', '2026-10-14')`,
        )
        .all(gid, cid);
    return cid;
  };
  for (const g of ["1", "10", "11", "12", "13", "14", "2"]) site(g);
  const loc = (gid: string, url: string, verdict: string) =>
    Number(
      sqlite
        .prepare(
          `INSERT INTO essential_locations (government_id, website_candidate_id, category, url,
             host_kind, method, score, verdict, found_at)
           VALUES (?, ?, 'elections', ?, 'own_site', 'strong_label', 0.85, ?, '2026-10-14') RETURNING id`,
        )
        .get(gid, Number(gid) * 10, url, verdict)?.id,
    );
  const countyLoc = loc("1", COUNTY_URL, "confirmed");
  loc("2", "https://calhoun.gov/elections", "confirmed");
  loc("11", "https://g11.gov/voting", "pending");
  for (const g of ["1", "2", "11"]) await refreshEssentials(db, g, Number(g) * 10, "2026-10-14");
  return { db, sqlite, countyLoc };
}

describe("proposeCountyElections", () => {
  it("proposes the county's confirmed page, pending, with the county's location as provenance", async () => {
    const { db, sqlite, countyLoc } = await world();
    const out = await proposeCountyElections(db, { reason: "county-elections" });
    expect(out).toEqual({ proposed: 1, skipped: 0, next: null });
    const rows = sqlite
      .prepare(`SELECT * FROM essential_locations WHERE method = ?`)
      .all(COUNTY_OFFICE_METHOD);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      government_id: "10",
      website_candidate_id: 100,
      category: "elections",
      url: COUNTY_URL,
      host_kind: "other_site",
      score: COUNTY_OFFICE_SCORE,
      label: "Adams County elections",
      source_ref: `essential_locations/${countyLoc}`,
      verdict: "pending",
    });
    const run = sqlite
      .prepare(`SELECT status, method, detail FROM flow_runs WHERE flow = 'essentials_county'`)
      .get();
    expect(run).toMatchObject({ status: "proposed", method: "county-elections" });
    expect(JSON.parse(String(run?.detail))).toMatchObject({
      county_id: "1",
      county_location_id: countyLoc,
    });
  });

  it("is idempotent and pages by government id", async () => {
    const { db } = await world();
    expect(await proposeCountyElections(db, { reason: "r", limit: 1 })).toEqual({
      proposed: 1,
      skipped: 0,
      next: "10",
    });
    expect(await proposeCountyElections(db, { reason: "r", afterId: "10" })).toEqual({
      proposed: 0,
      skipped: 0,
      next: null,
    });
    // A pending county proposal is the town's live location: it is not proposed twice.
    expect(await proposeCountyElections(db, { reason: "r" })).toMatchObject({ proposed: 0 });
  });

  it("leaves towns with their own page, a partial crawl, another county or town-run elections", async () => {
    expect(TOWN_RUN_ELECTION_STATES.has("MI")).toBe(true);
    const { db, sqlite } = await world();
    await proposeCountyElections(db, { reason: "r" });
    const towns = sqlite
      .prepare(`SELECT government_id FROM essential_locations WHERE method = ?`)
      .all(COUNTY_OFFICE_METHOD)
      .map((r) => r.government_id);
    expect(towns).toEqual(["10"]);
  });

  it("does not read a blank crawl (ok, but nothing recorded) as silence on elections", async () => {
    const { db, sqlite } = await world();
    sqlite.prepare(`DELETE FROM essential_absences WHERE government_id = '10'`).all();
    expect(await proposeCountyElections(db, { reason: "r" })).toMatchObject({ proposed: 0 });
  });

  it("re-derives the town's status: a live guess holds it at none_found, never confirmed_none", async () => {
    const { db, sqlite } = await world();
    await refreshEssentials(db, "10", 100, "2026-10-14");
    expect(
      sqlite
        .prepare(
          `SELECT status FROM government_essentials WHERE government_id = '10' AND category = 'elections'`,
        )
        .get(),
    ).toEqual({ status: "none_found" });
    await proposeCountyElections(db, { reason: "r" });
    expect(
      sqlite
        .prepare(
          `SELECT updated_at FROM government_essentials WHERE government_id = '10' AND category = 'elections'`,
        )
        .get()?.updated_at,
    ).not.toBe("2026-10-14");
  });

  it("does not propose a county page that is not confirmed, or is the county's link elsewhere", async () => {
    const { db, sqlite, countyLoc } = await world();
    sqlite
      .prepare(`UPDATE essential_locations SET host_kind = 'vendor' WHERE id = ?`)
      .all(countyLoc);
    expect(await proposeCountyElections(db, { reason: "r" })).toMatchObject({ proposed: 0 });
    sqlite
      .prepare(
        `UPDATE essential_locations SET host_kind = 'own_site', verdict = 'rejected' WHERE id = ?`,
      )
      .all(countyLoc);
    await refreshEssentials(db, "1", 10, "2026-10-15");
    expect(await proposeCountyElections(db, { reason: "r" })).toMatchObject({ proposed: 0 });
  });

  it("a confirmed proposal makes the town's elections found; its own page outranks it later", async () => {
    const { db, sqlite } = await world();
    await proposeCountyElections(db, { reason: "r" });
    const county = sqlite
      .prepare(`SELECT id FROM essential_locations WHERE method = ?`)
      .get(COUNTY_OFFICE_METHOD)?.id;
    // Verification judges the county page like any other.
    expect(
      checkPage({
        category: "elections",
        url: COUNTY_URL,
        access: "ok",
        status: 200,
        body: "<title>Elections | Adams County</title><h1>Board of Elections</h1>",
        method: COUNTY_OFFICE_METHOD,
        hostKind: "other_site",
      }).verdict,
    ).toBe("confirmed");
    sqlite.prepare(`UPDATE essential_locations SET verdict = 'confirmed' WHERE id = ?`).all(county);
    await refreshEssentials(db, "10", 100, "2026-10-16");
    const status = () =>
      sqlite
        .prepare(
          `SELECT status, location_id FROM government_essentials
           WHERE government_id = '10' AND category = 'elections'`,
        )
        .get();
    expect(status()).toEqual({ status: "found", location_id: county });
    const own = Number(
      sqlite
        .prepare(
          `INSERT INTO essential_locations (government_id, website_candidate_id, category, url,
             host_kind, method, score, verdict, found_at)
           VALUES ('10', 100, 'elections', 'https://g10.gov/elections.pdf', 'own_site', 'sitemap_path',
             0.07, 'confirmed', '2026-10-17') RETURNING id`,
        )
        .get()?.id,
    );
    await refreshEssentials(db, "10", 100, "2026-10-17");
    expect(status()).toEqual({ status: "found", location_id: own });
  });
});

describe("isCountyOfficePage", () => {
  it("passes on the election office's page, not one event, result or form", () => {
    for (const [url, label] of [
      ["https://www.monroecounty.gov/elections", "Board of Elections"],
      [
        "https://dekalbcounty.org/departments/county-clerk-recorder/",
        "County Clerk / Recorder / Elections",
      ],
      [
        "https://washingtonco.illinois.gov/county-clerk-and-recorder/voter-registration/",
        "Voter Registration",
      ],
      ["https://acmoelections.org/", "Atchison County Elections"],
      ["https://www.blaircountypa.gov/departments/elections-voter-registration", null],
    ] as const)
      expect(isCountyOfficePage(url, label), url).toBe(true);
    for (const [url, label] of [
      ["https://washingtoncountyks.gov/calendar-event/post-election-audit/", "Post Election Audit"],
      [
        "https://www.co.armstrong.pa.us/index.php/resourses-m/past-election-results-m",
        "Past Election Results",
      ],
      ["https://portercountyin.gov/1111/Early-Voting", "Early Voting"],
      ["https://www.pulaskigov.com/ballot-request-directions/", null],
      ["https://x.gov/uploads/elections.pdf", "Elections"],
      ["https://x.gov/departments/clerk", "Clerk"],
      ["https://www.cookcountyil.gov/service/election-judges", "Election Judges- Cook County"],
      [
        "https://www.dividecountynd.org/how_do_i_/get_information/voting_districts",
        "Voting Districts",
      ],
      ["https://x.gov/%E0%A4%A", "Elections"],
    ] as const)
      expect(isCountyOfficePage(url, label), url).toBe(false);
  });

  it("does not pass a narrow county page on to its towns", async () => {
    const { db, sqlite, countyLoc } = await world();
    sqlite
      .prepare(`UPDATE essential_locations SET url = ?, label = 'Early Voting' WHERE id = ?`)
      .all("https://adamscounty.gov/early-voting", countyLoc);
    expect(await proposeCountyElections(db, { reason: "r" })).toEqual({
      proposed: 0,
      skipped: 1,
      next: null,
    });
  });
});
