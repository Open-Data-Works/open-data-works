import { describe, expect, it, vi } from "vitest";
import {
  AGENDA_KEYWORDS,
  AGENDA_LIKE_PATTERNS,
  AGENDA_SCAN_IDS,
  FACT_KINDS,
  FACT_QUERIES,
  FACT_REJECT_REASONS,
  FACT_REST_FACTOR,
  KIND_PROFILES,
  ODD_AGENDA_TERMS,
  isNamedThing,
  placeName,
  sameSizePairs,
  NOT_RUN,
  LEAD_90TH_MAX_PLAUSIBLE_MG_L,
  US_STATE_TILES,
  censusThousandsToDollars,
  displayGovName,
  findFacts,
  isGoverningBodyName,
  isLeadUnitError,
  isRecentLeadSample,
  narrationWordCount,
  personalInfoReasons,
  pickFacts,
  scrubAgendaTitle,
  spokenMoney,
  displayMoney,
  type Fact,
  boardName,
} from "../fact-finder.js";
import { directoryPopulationYear } from "../directory-population.js";
import { LEAD_ACTION_LEVEL_MG_L } from "../epa-water.js";
import { migratedD1 } from "./sqlite-d1.js";

describe("guards", () => {
  it("Census finance amounts are thousands of dollars", () => {
    expect(censusThousandsToDollars(25_815_510)).toBe(25_815_510_000);
    expect(censusThousandsToDollars(0)).toBe(0);
  });

  it("a lead 90th percentile above the plausible ceiling is a unit error", () => {
    expect(LEAD_90TH_MAX_PLAUSIBLE_MG_L).toBeGreaterThan(LEAD_ACTION_LEVEL_MG_L);
    expect(isLeadUnitError(1.2)).toBe(true); // American Samoa, 1,200 ppb
    expect(isLeadUnitError(0.47)).toBe(true);
    expect(isLeadUnitError(0.11)).toBe(true);
    expect(isLeadUnitError(0.1)).toBe(false);
    expect(isLeadUnitError(0.0257)).toBe(false);
    expect(isLeadUnitError(0)).toBe(false);
  });

  it("a lead sample counts only within five years of the snapshot and not past its year end", () => {
    expect(isRecentLeadSample("2026-06-30", "2026-12-03T11:23:24Z")).toBe(true);
    expect(isRecentLeadSample("2026-12-31", "2026-12-03T11:23:24Z")).toBe(true); // period end
    expect(isRecentLeadSample("2027-01-01", "2026-12-03T11:23:24Z")).toBe(false);
    expect(isRecentLeadSample("2021-12-02", "2026-12-03T11:23:24Z")).toBe(false);
    expect(isRecentLeadSample("1992-12-31", "2026-12-03T11:23:24Z")).toBe(false);
    expect(isRecentLeadSample(null, "2026-12-03T11:23:24Z")).toBe(false);
    expect(isRecentLeadSample("garbage", "2026-12-03T11:23:24Z")).toBe(false);
  });

  it("money is spoken without symbols", () => {
    expect(spokenMoney(25_815_510_000)).toBe("25.8 billion dollars");
    expect(spokenMoney(1_254_244_000)).toBe("1.3 billion dollars");
    expect(spokenMoney(380_000)).toBe("380 thousand dollars");
    expect(spokenMoney(31_668)).toBe("31,668 dollars");
    expect(spokenMoney(10_630_000_000_00 / 100)).toBe("10.6 billion dollars");
    expect(spokenMoney(2_500_000)).toBe("2.5 million dollars");
    // On screen a round-looking figure keeps its decimal: $6.02 billion is not "$6 billion".
    expect(displayMoney(6_019_212_517)).toBe("$6.0 billion");
    expect(displayMoney(975_000_000)).toBe("$975.0 million");
    expect(spokenMoney(6_019_212_517)).toBe("6 billion dollars");
  });

  it("Census names read as titles", () => {
    expect(displayGovName("CITY AND COUNTY OF SAN FRANCISCO")).toBe(
      "City and County of San Francisco",
    );
    expect(displayGovName("METROPOLITAN GOVERNMENT OF NASHVILLE-DAVIDSON COUNTY")).toBe(
      "Metropolitan Government of Nashville-Davidson County",
    );
    expect(displayGovName("Celina")).toBe("Celina");
    expect(displayGovName("CITY OF WASHINGTON DC")).toBe("City of Washington DC");
    expect(displayGovName("TOWN OF MOUNT ST. JOSEPH")).toBe("Town of Mount St. Joseph");
  });
});

describe("agenda titles: no private individuals", () => {
  const flagged: [string, string][] = [
    ["GEISTER, TERRY & THERESA, 971 ALAMEDA DR. Violation: backyard chickens", "surname_first"],
    ["Consideration for Rafael & Iris Marrero, to allow three goats", "name_pair"],
    ["Cline Living Trust, care of Woodhull Expediting, requests goats", "trust_or_estate"],
    ["Claim of John Smith for damages", "claim_or_case"],
    ["Smith v. City of Monroe settlement", "claim_or_case"],
    ["Recognize Mr. Jones for 30 years of service", "honorific"],
    ["Food truck at 8599 Gaillard Avenue", "street_address"],
    ["Call (407) 665-7465 about the coop", "phone"],
    ["Email agates@example.gov about pickleball", "email"],
    ["Applicant: Jorge Mora Brandt — food truck", "applicant_label"],
    ["UC-26-0322-PONCE, ROSA MARLENE MARIN: USE PERMIT for chickens", "surname_first"],
    ["ZONING-26-000039 – ORDINANCE – Gura: chicken coop setback", "zoning_case_name"],
    ["In memory of Jeff White, Code Enforcement Officer", "in_memory"],
    ["Chicken license - 86 Floss Ave. (Lov)", "street_address"],
    ["Pickleball Above the Clouds Presentation (Presenter: Robert Browning)", "applicant_label"],
    ["Riley Streit, representing Cannon Development, requests a site plan", "representing"],
    ["Pickleball tournament hosted by Randy Sams", "presented_by"],
    ["Update on National Opioid Settlements - Andy Albarado", "trailing_name"],
    // Names with no label around them (review): two capitalized words neither of which is a
    // known civic word read as a possible name, in Title or ALL CAPS.
    ["Request from John Smith to keep backyard chickens at his residence", "possible_name"],
    ["Approval of pickleball court for Maria Gonzalez", "possible_name"],
    ["CHICKEN COOP VARIANCE - JOHN SMITH", "possible_name"],
    ["Bid: court renovation at Charles P. Toner Park", "possible_name"],
    ["Case Manager: Kaitlin Dever, AICP, Planner II", "applicant_label"],
    // A first name alone after "from" (2026-12 live run).
    ["Communication from Maddie regarding Ice Cream", "from_person"],
  ];
  for (const [title, reason] of flagged) {
    it(`flags ${reason}: ${title.slice(0, 40)}`, () => {
      expect(personalInfoReasons(title)).toContain(reason);
    });
  }

  it("passes titles that name no one", () => {
    for (const t of [
      "Discuss revision of current chicken ordinance",
      "Approve pickleball court resurfacing contract",
      "Resolution accepting opioid settlement funds from the State of Ohio",
      "Ordinance amending Chapter 14 to allow backyard chickens in R-1 zones",
      "Goat Grazing Initiative award",
      "Opioid Spending Update",
      "Subject: Informational update on the Memorial Park Pickleball Pilot Program",
    ]) {
      expect(personalInfoReasons(t)).toEqual([]);
    }
  });

  it("a board is named without the party some meetings add to it", () => {
    const hearing = "Zoning Board of Appeals - Quillon Frayne, 12 Elm St"; // pr-gate: allow (invented name)
    expect(boardName(hearing)).toBe("Zoning Board of Appeals");
    expect(boardName("America 250 Commission")).toBe("America 250 Commission");
    expect(boardName(null)).toBeNull();
  });

  it("a withheld title is never the item a fact shows", () => {
    for (const t of ["[case title withheld]", "[title withheld: may name a private person]"])
      expect(personalInfoReasons(t)).toContain("name_screen");
  });

  it("scrubbing removes applicant labels, contacts and leading names; what is left still passes the check", () => {
    const raw =
      "CHICKEN TENDER WORLD - PRE-APPLICATION Proposed food truck Project Manager: Angi Gates (407) 665-7465 (agates@example.gov) Applicant: Jorge Mora Brandt (954) 853-0947 Consultant: N/A";
    const scrubbed = scrubAgendaTitle(raw);
    expect(scrubbed).not.toMatch(/Angi|Gates|Jorge|Brandt|665|853|@/);
    expect(scrubbed).toContain("Proposed food truck");
    expect(scrubAgendaTitle("GEISTER, TERRY & THERESA: backyard chickens")).toBe(
      "backyard chickens",
    );
  });
});

describe("registries", () => {
  it("every fact kind has a query", () => {
    expect(Object.keys(FACT_QUERIES).sort()).toEqual([...FACT_KINDS].sort());
  });

  it("the state tile map covers 50 states and DC on distinct tiles", () => {
    const codes = Object.keys(US_STATE_TILES);
    expect(codes).toHaveLength(51);
    const tiles = new Set(Object.values(US_STATE_TILES).map((t) => `${t.col},${t.row}`));
    expect(tiles.size).toBe(51);
  });
});

// ---- End to end on a real SQLite database with the migrations ----

async function seeded() {
  const { db, sqlite } = await migratedD1();
  const run = (sql: string, ...p: unknown[]) => sqlite.prepare(sql).all(...p);
  // Meetings need a meeting source and a website candidate; not this test's subject.
  run("PRAGMA foreign_keys = OFF");
  // row_count is set when a load finishes; null = a load still running or stopped part way.
  const snap = (id: number, source: string, url: string, rowCount: number | null = 1) =>
    run(
      `INSERT INTO source_snapshots (id, source, source_url, r2_key, sha256, bytes, fetched_at,
         row_count)
       VALUES (?, ?, ?, ?, 's', 1, '2026-12-03T00:00:00Z', ?)`,
      id,
      source,
      url,
      `sources/${source}/2026-12-03/f${id}`,
      rowCount,
    );
  snap(1, "census_gus", "https://example.test/gus.zip");
  snap(10, "census_finance_2022", "https://example.test/fin.zip");
  snap(20, "census_employment_2022", "https://example.test/emp.zip");
  snap(30, "census_bps", "https://example.test/so2025a.txt");
  snap(40, "epa_sdwa", "https://example.test/sdwa.zip");
  snap(50, "opioid_dashboard_distributor_janssen", "https://example.test/dash.pdf");
  snap(60, "agenda_legistar", "https://example.test/events");
  const gov = (id: string, name: string, state: string, pop: number, type = "municipal") =>
    run(
      `INSERT INTO governments (id, name, gov_type, state, snapshot_id, population, updated_at)
       VALUES (?, ?, ?, ?, 1, ?, '2026-10-01')`,
      id,
      name,
      type,
      state,
      pop,
    );
  gov("100", "CITY OF BIGDEBT", "GA", 500_000);
  gov("101", "CITY OF MIDDLE", "OH", 200_000);
  gov("102", "CITY OF TINY", "TX", 900); // small denominator
  gov("103", "CITY OF GUESSED", "CA", 300_000); // imputed finance
  gov("104", "CITY OF LEADVILLE", "IL", 180_000);
  gov("105", "CITY OF BADUNITS", "OH", 140_000);
  for (const [id, debt, imputed] of [
    ["100", 9_000_000, 0],
    ["101", 1_000_000, 0],
    ["102", 5_000_000, 0],
    ["103", 50_000_000, 1],
  ] as const) {
    run(
      `INSERT INTO src_census_finance (snapshot_id, finance_id, government_id, fips_state,
         unit_type, name, data_year, item_count, imputed_item_count, reported_item_count,
         imputed, long_term_debt_outstanding)
       VALUES (10, ?, ?, '13', 'municipal', 'x', 2024, 10, ?, ?, ?, ?)`,
      `f${id}`,
      id,
      imputed ? 10 : 0,
      imputed ? 0 : 10,
      imputed,
      debt,
    );
  }
  for (const [id, ft, flag] of [
    ["100", 20_000, "R"],
    ["101", 3_000, "R"],
    ["103", 60_000, "A"], // imputed: never a fact
  ] as const) {
    run(
      `INSERT INTO src_census_employment (snapshot_id, unit_id, pid6, government_id, unit_type,
         name, function_code, ft_employees, ft_employees_flag, ft_payroll, pt_employees, pt_payroll)
       VALUES (20, ?, ?, ?, 'municipal', 'x', '000', ?, ?, 1, 0, 0)`,
      `u${id}`,
      id,
      id,
      ft,
      flag,
    );
  }
  for (const [id, name, pop, units, place, joinOn] of [
    ["100", "Bigdebt city", 500_000, 5_000, "01000", "place"],
    ["101", "Middle city", 200_000, 9_000, "02000", "place"],
    // County-issued permits: the file's population is the unincorporated part only.
    ["104", "Leadville County", 100_000, 20_000, null, "county"],
    ["104", "Leadville County unincorporated", 100_000, 30_000, "99990", "county"],
    // One government reported in parts (as New York City's five boroughs are): 6,000 + 6,000.
    ["105", "North borough", 70_000, 6_000, null, "mcd"],
    ["105", "South borough", 70_000, 6_000, null, "mcd"],
  ] as const) {
    run(
      `INSERT INTO src_census_bps (snapshot_id, period, geo_level, fips_state, fips_county, bps_id, fips_place,
         name, population, government_id, join_on, months_reported,
         bldgs_1, units_1, value_1, bldgs_2, units_2, value_2, bldgs_3_4, units_3_4, value_3_4,
         bldgs_5p, units_5p, value_5p)
       VALUES (30, '2025', 'place', '13', '001', ?, ?, ?, ?, ?, ?, 12, 1, ?, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0)`,
      `b${name}`,
      place,
      name,
      pop,
      id,
      joinOn,
      units,
    );
  }
  const water = (
    pwsid: string,
    state: string,
    gid: string | null,
    pop: number,
    health: number,
    lead: number | null,
    leadDate: string | null,
  ) =>
    run(
      `INSERT INTO src_epa_water_systems (snapshot_id, pwsid, name, state, owner_type,
         population_served, is_wholesaler, violations_5y, health_violations_5y,
         open_health_violations, lead_copper_violations_5y, lead_90th_mg_l, lead_90th_date,
         lead_exceedances_5y, government_id, match_reason)
       VALUES (40, ?, ?, ?, 'L', ?, 0, ?, ?, 0, 0, ?, ?, 0, ?, 'matched')`,
      pwsid,
      `${pwsid} WATER`,
      state,
      pop,
      health,
      health,
      lead,
      leadDate,
      gid,
    );
  for (let i = 0; i < 4; i++) water(`TX${i}`, "TX", null, 500, i < 3 ? 1 : 0, null, null);
  for (let i = 0; i < 4; i++) water(`WA${i}`, "WA", null, 500, i < 1 ? 1 : 0, null, null);
  // A territory: every system in violation, but the fact is about states.
  for (let i = 0; i < 4; i++) water(`PR${i}`, "PR", null, 500, 1, null, null);
  water("IL1", "IL", "104", 183_000, 0, 0.0257, "2026-06-30");
  water("OH1", "OH", "105", 141_000, 0, 0.47, "2026-12-31"); // unit error
  water("OH2", "OH", "101", 150_000, 0, 0.03, "1992-12-31"); // stale
  water("GA1", "GA", "100", 50_000, 0, 0.021, "2026-12-31"); // monitoring period still open
  for (const [state, paid] of [
    ["California", 575_323_650_00],
    ["Ohio", 100_000_000_00],
  ] as const) {
    for (const s of ["distributors", "janssen"]) {
      run(
        `INSERT INTO src_opioid_state_payments (snapshot_id, settlement, state_name, as_of,
           beneficiaries_eligible, beneficiaries_paid, total_allocated_cents, total_paid_cents)
         VALUES (50, ?, ?, '2026-09-01', 1, 1, ?, ?)`,
        s,
        state,
        paid,
        paid,
      );
    }
  }
  // Every government with a meeting has the source it was read from, as on live.
  sqlite.exec(`CREATE TRIGGER meeting_has_source AFTER INSERT ON meetings BEGIN
    INSERT OR IGNORE INTO meeting_sources
      (government_id, website_candidate_id, platform, tenant, portal_url, created_at)
    VALUES (NEW.government_id, 1, NEW.platform, 't' || NEW.government_id, 'x', 'x'); END`);
  // Agenda items: pickleball in three governments (one title names a person).
  const meeting = (id: number, gid: string, date: string) =>
    run(
      `INSERT INTO meetings (id, meeting_source_id, government_id, platform, vendor_event_id,
         meeting_date, snapshot_id, first_seen_at, updated_at)
       VALUES (?, 1, ?, 'legistar', 'e' || ?, ?, 60, '2026-10-01', '2026-10-01')`,
      id,
      gid,
      id,
      date,
    );
  meeting(1, "100", "2026-10-01");
  meeting(2, "101", "2026-10-15");
  meeting(3, "104", "2026-11-20");
  const item = (id: number, mid: number, gid: string, title: string) =>
    run(
      `INSERT INTO agenda_items (id, meeting_id, government_id, platform, vendor_item_id, title,
         name_screen, snapshot_id, first_seen_at, updated_at)
       VALUES (?, ?, ?, 'legistar', ?, ?, 'names-v3', 60, '2026-10-01', '2026-10-01')`,
      id,
      mid,
      gid,
      String(id),
      title,
    );
  item(1, 1, "100", "Approve pickleball court resurfacing contract");
  item(2, 2, "101", "Pickleball noise complaint ordinance discussion");
  item(3, 3, "104", "Request of Rafael & Iris Marrero to build a pickleball court");
  // One title, two keywords: counts once under each (as the per-keyword queries did).
  item(4, 1, "100", "Ordinance on backyard chickens and goats");
  item(5, 2, "101", "Chickens and goats in R-1 zones");
  item(6, 3, "104", "Goats and chickens: animal ordinance");
  return { db, sqlite, run, snap };
}

function byKind(facts: Fact[], kind: string) {
  return facts.filter((f) => f.kind === kind);
}

describe("findFacts on the migrated schema", () => {
  it("finds cited facts of every kind and applies every guard", async () => {
    const { db } = await seeded();
    const { facts, rejected } = await findFacts(db, {
      asOf: "2026-12-05",
      thresholds: { waterStateSystems: 3 },
    });

    for (const f of facts) {
      expect(f.sources.length).toBeGreaterThan(0);
      for (const s of f.sources) {
        expect(s.source_url).toMatch(/^https:\/\//);
        expect(s.r2_key).toMatch(/^sources\//);
      }
      expect(f.sql).toBe(FACT_QUERIES[f.kind].sql);
      expect(f.narration.length).toBeGreaterThan(0);
      expect(f.source_line).toMatch(/Source:/);
    }

    const debt = byKind(facts, "finance_debt_per_resident");
    expect(debt[0]?.subject).toBe("City of Bigdebt");
    // 9,000,000 thousand / 500,000 people = $18,000 per resident (Census thousands x 1000)
    expect(debt[0]?.value).toBe(18_000);
    // The year comes from the data, not from code: the latest file may be any survey year.
    expect(debt[0]?.narration.join(" ")).toContain("Census Bureau's 2024 ");
    expect(debt[0]?.narration.join(" ")).not.toContain("2022");
    expect(debt[0]?.bars_title).toContain("2024");
    expect(debt.map((f) => f.subject)).not.toContain("City of Tiny");
    expect(debt.map((f) => f.subject)).not.toContain("City of Guessed");

    const emp = byKind(facts, "employment_per_resident");
    expect(emp[0]?.subject).toBe("City of Bigdebt");
    expect(emp.map((f) => f.subject)).not.toContain("City of Guessed");

    const permits = byKind(facts, "permits_most_homes");
    // Parts of one government add up (12,000 beats 9,000); county-wide rows never count.
    expect(permits.map((f) => f.subject)).toEqual([
      "City of Badunits",
      "City of Middle",
      "City of Bigdebt",
    ]);
    expect(permits[0]?.value).toBe(12_000);

    const lead = byKind(facts, "water_lead_above_action_level");
    expect(lead.map((f) => f.subject)).toEqual(["City of Leadville", "City of Bigdebt"]);
    expect(lead[0]?.narration.join(" ")).toContain("ended June 30, 2026");
    // A period ending after as_of is still running: never "ended" in the future.
    expect(lead[1]?.narration.join(" ")).toContain("runs through December 31, 2026");
    expect(rejected).toContainEqual(expect.objectContaining({ reason: "unit_error" }));
    expect(rejected).toContainEqual(expect.objectContaining({ reason: "stale" }));

    const water = byKind(facts, "water_health_violation_share");
    expect(water[0]?.state).toBe("TX");
    expect(water.map((f) => f.state)).not.toContain("PR");
    expect(water[0]?.headline).toMatch(/3 in 4|75%/);

    const opioid = byKind(facts, "opioid_paid_national");
    expect(opioid).toHaveLength(1);
    expect(opioid[0]?.value).toBe(2 * (575_323_650 + 100_000_000)); // dollars

    const states = byKind(facts, "opioid_paid_state");
    expect(states[0]?.state).toBe("CA");

    const agenda = byKind(facts, "agenda_keyword");
    for (const key of ["chickens", "goats"]) {
      expect(agenda.find((f) => f.key === key)?.value).toBe(3);
    }
    const pickle = agenda.find((f) => f.key === "pickleball");
    expect(pickle?.value).toBe(3);
    const all = JSON.stringify(pickle);
    expect(all).not.toContain("Marrero");
    expect(all).not.toContain("Rafael");

    for (const r of rejected) expect(FACT_REJECT_REASONS).toContain(r.reason);
  });

  it("rejects a fact whose snapshot is not registered (no source, no fact)", async () => {
    const { db, sqlite } = await seeded();
    // Agenda facts cite the snapshot of the item they show; drop that registration.
    sqlite.prepare("DELETE FROM source_snapshots WHERE id = 60").all();
    const { facts, rejected } = await findFacts(db, {
      asOf: "2026-12-05",
      thresholds: { waterStateSystems: 3 },
    });
    expect(byKind(facts, "agenda_keyword")).toEqual([]);
    expect(rejected).toContainEqual(
      expect.objectContaining({ kind: "agenda_keyword", reason: "no_source" }),
    );
  });

  it("narration fits a 30 to 60 second read", async () => {
    const { db } = await seeded();
    const { facts } = await findFacts(db, {
      asOf: "2026-12-05",
      thresholds: { waterStateSystems: 3 },
    });
    for (const f of facts) {
      const words = narrationWordCount(f);
      expect(words, f.id).toBeGreaterThanOrEqual(55);
      expect(words, f.id).toBeLessThanOrEqual(150);
    }
  });

  it("runs only the kinds asked for", async () => {
    const { db } = await seeded();
    const { facts } = await findFacts(db, {
      asOf: "2026-12-05",
      kinds: ["opioid_paid_national"],
    });
    expect(new Set(facts.map((f) => f.kind))).toEqual(new Set(["opioid_paid_national"]));
  });
});

describe("findFacts: complete, current rows only (review findings)", () => {
  it("skips a load in progress, a file loaded twice, superseded items and cancelled meetings", async () => {
    const { db, run, snap } = await seeded();
    // A finance load still running (row_count null): its rows must not be ranked.
    snap(11, "census_finance_2024", "https://example.test/fin2024.zip", null);
    run(
      `INSERT INTO src_census_finance (snapshot_id, finance_id, government_id, fips_state,
         unit_type, name, data_year, item_count, imputed_item_count, reported_item_count,
         imputed, long_term_debt_outstanding)
       VALUES (11, 'f101', '101', '13', 'municipal', 'x', 2024, 10, 0, 10, 0, 900000000)`,
    );
    // The same permits file loaded again: the newer complete copy replaces the older one.
    snap(31, "census_bps", "https://example.test/so2025a.txt");
    run(
      `INSERT INTO src_census_bps SELECT 31, period, geo_level, fips_state, bps_id, fips_county,
         fips_place, fips_mcd, name, population, government_id, join_on, months_reported,
         source_code, footnote_code, footnote, bldgs_1, units_1, value_1, bldgs_2, units_2,
         value_2, bldgs_3_4, units_3_4, value_3_4, bldgs_5p, units_5p, value_5p, rep_bldgs_1,
         rep_units_1, rep_value_1, rep_bldgs_2, rep_units_2, rep_value_2, rep_bldgs_3_4,
         rep_units_3_4, rep_value_3_4, rep_bldgs_5p, rep_units_5p, rep_value_5p
       FROM src_census_bps WHERE snapshot_id = 30`,
    );
    // A superseded pickleball item and one on a cancelled meeting: neither counts.
    run(
      `INSERT INTO meetings (id, meeting_source_id, government_id, platform, vendor_event_id,
         meeting_date, cancelled, snapshot_id, first_seen_at, updated_at)
       VALUES (9, 1, '105', 'legistar', 'e9', '2026-11-01', 1, 60, '2026-10-01', '2026-10-01')`,
    );
    run(
      `INSERT INTO agenda_items (id, meeting_id, government_id, platform, vendor_item_id, title,
         snapshot_id, first_seen_at, updated_at)
       VALUES (9, 9, '105', 'legistar', '9', 'Pickleball courts', 60, '2026-10-01', '2026-10-01')`,
    );
    run(
      `INSERT INTO agenda_items (id, meeting_id, government_id, platform, vendor_item_id, title,
         snapshot_id, first_seen_at, updated_at, superseded_at)
       VALUES (10, 1, '100', 'legistar', '10', 'Pickleball heading', 60, '2026-10-01',
               '2026-10-01', '2026-11-01')`,
    );
    const opts = { asOf: "2026-12-05", thresholds: { waterStateSystems: 3 } };
    const { facts } = await findFacts(db, opts);

    const debt = byKind(facts, "finance_debt_per_resident");
    expect(debt[0]?.subject).toBe("City of Bigdebt");
    expect(debt.flatMap((f) => f.snapshot_ids)).not.toContain(11);

    const permits = byKind(facts, "permits_most_homes");
    expect(permits[0]?.value).toBe(12_000); // not 24,000
    expect(permits[0]?.snapshot_ids).toEqual([31]);

    const pickle = byKind(facts, "agenda_keyword").find((f) => f.key === "pickleball");
    expect(pickle?.value).toBe(3);
    expect(pickle?.narration[0]).toContain(" 3 agenda items");
    // The parameters printed in the manifest re-run the query.
    expect(pickle?.params).toEqual(expect.arrayContaining(["pickleball"]));
    expect(pickle?.params).toHaveLength(
      AGENDA_KEYWORDS.length * 4 + AGENDA_LIKE_PATTERNS.length + 2,
    );
  });

  it("finds plausible lead results even when many unit errors rank above them", async () => {
    const { db, run } = await seeded();
    for (let i = 0; i < 30; i++) {
      run(
        `INSERT INTO src_epa_water_systems (snapshot_id, pwsid, name, state, owner_type,
           population_served, is_wholesaler, violations_5y, health_violations_5y,
           open_health_violations, lead_copper_violations_5y, lead_90th_mg_l, lead_90th_date,
           lead_exceedances_5y, government_id, match_reason)
         VALUES (40, ?, 'X', 'OH', 'L', 50000, 0, 0, 0, 0, 0, 0.5, '2026-06-30', 0, '105',
                 'matched')`,
        `OHX${i}`,
      );
    }
    const { facts, rejected } = await findFacts(db, { asOf: "2026-12-05" });
    const lead = byKind(facts, "water_lead_above_action_level");
    expect(lead.map((f) => f.subject)).toContain("City of Leadville");
    expect(rejected.filter((r) => r.reason === "unit_error").length).toBeGreaterThan(0);
  });

  it("does not claim who paid or what permits include beyond the data", async () => {
    const { db } = await seeded();
    const { facts } = await findFacts(db, { asOf: "2026-12-05" });
    const all = JSON.stringify(facts);
    expect(all).not.toContain("Drug makers and distributors");
    expect(all).not.toContain("estimates for missing months");
  });
});

describe("findFacts in production conditions (live 500, 2026-12-05)", () => {
  /** The migrated db, but every statement that reads agenda_items fails with `message`. */
  function failingAgenda(db: D1Database, message: string): { db: D1Database; asked: string[] } {
    const asked: string[] = [];
    const wrapped = {
      ...db,
      prepare: (sql: string) => {
        asked.push(sql);
        if (!sql.includes("agenda_items")) return db.prepare(sql);
        const fail = () => Promise.reject(new Error(message));
        const stmt = { all: fail, first: fail, run: fail, bind: () => stmt };
        return stmt;
      },
    } as unknown as D1Database;
    return { db: wrapped, asked };
  }

  it("one kind failing never fails the others: its error is returned beside the facts", async () => {
    const { db } = await seeded();
    const { db: flaky } = failingAgenda(db, "D1_ERROR: malformed");
    const res = await findFacts(flaky, {
      asOf: "2026-12-05",
      thresholds: { waterStateSystems: 3 },
    });
    expect(byKind(res.facts, "finance_debt_per_resident").length).toBeGreaterThan(0);
    expect(byKind(res.facts, "agenda_keyword")).toEqual([]);
    // Every kind that reads agenda_items reports its own error; the place kinds share one pass.
    const agendaKinds = FACT_KINDS.filter((k) => KIND_PROFILES[k].table === "agenda_items");
    expect(res.errors).toEqual(
      agendaKinds.map((kind) => ({
        kind,
        error: "D1_ERROR: malformed",
      })),
    );
  });

  // Live, 2026-12-23: the first agenda kind overloaded D1, every other kind was tried after it,
  // and the public site, on the same database, failed with them.
  it("asks nothing more once D1 is overloaded, and keeps the facts found before", async () => {
    const { db } = await seeded();
    for (const strained of [
      "D1_ERROR: D1 DB is overloaded. Too many resources consumed within a 10 second window",
      "D1_ERROR: D1 DB exceeded its CPU time limit and was reset.",
    ]) {
      const { db: flaky, asked } = failingAgenda(db, strained);
      const res = await findFacts(flaky, {
        asOf: "2026-12-05",
        kinds: [
          "opioid_paid_national",
          "agenda_odd_item",
          "agenda_close_vote",
          "opioid_paid_state",
        ],
      });
      expect(byKind(res.facts, "opioid_paid_national")).toHaveLength(1);
      expect(res.errors).toEqual([
        { kind: "agenda_odd_item", error: strained },
        { kind: "agenda_close_vote", error: NOT_RUN },
        { kind: "opioid_paid_state", error: NOT_RUN },
      ]);
      expect(asked.filter((sql) => sql.includes("agenda_items"))).toHaveLength(1);
      expect(asked.at(-1)).toContain("agenda_items");
    }
  });

  it("one failed look for the newest item does not fail the agenda kinds after it", async () => {
    const { db } = await seeded();
    let failed = false;
    const once = {
      ...db,
      prepare: (sql: string) => {
        if (failed || !sql.includes("MAX(id)")) return db.prepare(sql);
        failed = true;
        return { bind: () => ({ all: () => Promise.reject(new Error("D1_ERROR: network")) }) };
      },
    } as unknown as D1Database;
    const res = await findFacts(once, {
      asOf: "2026-12-05",
      kinds: ["agenda_close_vote", "agenda_keyword"],
    });
    expect(res.errors).toEqual([{ kind: "agenda_close_vote", error: "D1_ERROR: network" }]);
    expect(byKind(res.facts, "agenda_keyword").length).toBeGreaterThan(0);
  });

  it("rests after each statement, by how long it took, and never runs two at once", async () => {
    const { db } = await seeded();
    let clock = 0;
    let running = 0;
    const waits: number[] = [];
    const now = vi.spyOn(Date, "now").mockImplementation(() => clock);
    const slow = {
      ...db,
      prepare: (sql: string) => ({
        bind: (...p: unknown[]) => ({
          all: async () => {
            expect(++running).toBe(1);
            const res = await db
              .prepare(sql)
              .bind(...p)
              .all();
            clock += sql.includes("MAX(id)") ? 60_000 : 200;
            running--;
            return res;
          },
        }),
      }),
    } as unknown as D1Database;
    await findFacts(slow, {
      asOf: "2026-12-05",
      kinds: ["agenda_close_vote", "agenda_keyword"],
      sleep: (ms) => {
        expect(running).toBe(0);
        waits.push(ms);
        return Promise.resolve();
      },
    });
    now.mockRestore();
    expect(waits[0]).toBe(60_000 * FACT_REST_FACTOR);
    expect(waits.length).toBeGreaterThan(1);
    for (const w of waits.slice(1)) expect(w).toBe(200 * FACT_REST_FACTOR);
  });

  it("a failed source lookup cites nothing, so it yields no facts, and is reported", async () => {
    const { db } = await seeded();
    const noSources = {
      ...db,
      prepare: (sql: string) => {
        if (!sql.includes("SELECT id, source, source_url")) return db.prepare(sql);
        const fail = () => Promise.reject(new Error("D1_ERROR: overloaded"));
        const stmt = { all: fail, first: fail, run: fail, bind: () => stmt };
        return stmt;
      },
    } as unknown as D1Database;
    const res = await findFacts(noSources, { asOf: "2026-12-05", kinds: ["opioid_paid_national"] });
    expect(res.facts).toEqual([]);
    expect(res.errors).toEqual([{ kind: "sources", error: "D1_ERROR: overloaded" }]);
    expect(res.rejected).toContainEqual(expect.objectContaining({ reason: "no_source" }));
  });

  it("no errors when every kind runs", async () => {
    const { db } = await seeded();
    const res = await findFacts(db, { asOf: "2026-12-05", thresholds: { waterStateSystems: 3 } });
    expect(res.errors).toEqual([]);
  });

  it("every agenda scan reads each item once, in steps, and finds what one scan would", async () => {
    const { db, run } = await seeded();
    const opts = { asOf: "2026-12-05", kinds: ["agenda_keyword" as const] };
    const before = await findFacts(db, opts);
    // The newest item far above the others, past a step's bound, on it, and just after it.
    for (const id of [AGENDA_SCAN_IDS, AGENDA_SCAN_IDS + 1, 2 * AGENDA_SCAN_IDS + 5])
      run(
        `INSERT INTO agenda_items (id, meeting_id, government_id, platform, vendor_item_id, title,
           snapshot_id, first_seen_at, updated_at)
         SELECT ?, meeting_id, government_id, platform, 'far' || ?, title, snapshot_id, 'x', 'x'
         FROM agenda_items WHERE title LIKE '%pickleball%' LIMIT 1`,
        id,
        id,
      );
    const bounds: unknown[][] = [];
    const counting = {
      ...db,
      prepare: (sql: string) => {
        const stmt = db.prepare(sql);
        if (!sql.includes("a.id > ?")) return stmt;
        return {
          bind: (...p: unknown[]) => {
            bounds.push(p.slice(-2));
            return stmt.bind(...p);
          },
        };
      },
    } as unknown as D1Database;
    const after = await findFacts(counting, opts);
    const last = 2 * AGENDA_SCAN_IDS + 5;
    expect(bounds).toEqual([
      [0, AGENDA_SCAN_IDS],
      [AGENDA_SCAN_IDS, 2 * AGENDA_SCAN_IDS],
      [2 * AGENDA_SCAN_IDS, last],
    ]);
    const items = (r: typeof after) =>
      byKind(r.facts, "agenda_keyword").find((f) => f.key === "pickleball")!;
    // The cited statement, run once over the whole range, gives the same rows.
    const cited = items(after);
    expect(cited.params.slice(-2)).toEqual([0, last]);
    const once = await db
      .prepare(cited.sql)
      .bind(...cited.params)
      .all<{ key: string }>();
    const n = once.results.filter((r) => r.key === "pickleball").length;
    const was = await db
      .prepare(cited.sql)
      .bind(...items(before).params)
      .all<{ key: string }>();
    expect(n).toBe(was.results.filter((r) => r.key === "pickleball").length + 3);
  });
});

// ---- Place-specific kinds (task odw-fact-video-variety) ----

async function seededPlaces() {
  const base = await seeded();
  const { run } = base;
  const gov = (id: string, name: string, state: string, pop: number) =>
    run(
      `INSERT INTO governments (id, name, gov_type, state, snapshot_id, population, updated_at)
       VALUES (?, ?, 'municipal', ?, 1, ?, '2026-10-01')`,
      id,
      name,
      state,
      pop,
    );
  gov("200", "CITY OF BONDVILLE", "KY", 10_000);
  gov("201", "CITY OF TWINA", "TX", 20_000);
  gov("202", "CITY OF TWINB", "TX", 21_000);
  gov("203", "CITY OF HOSPITALTOWN", "MO", 4_500);
  gov("204", "CITY OF HOMINYISH", "OK", 3_261);
  gov("205", "CITY OF SUBTOWN", "MO", 126_000);
  gov("206", "CITY OF LAKEPORT", "WA", 4_400);
  gov("207", "CITY OF ZIPVILLE", "CA", 58_000);
  gov("208", "TOWN OF QUIET ISLAND", "FL", 822);
  gov("209", "BOROUGH OF BLOWERTON", "PA", 18_600);
  gov("210", "COUNTY OF GOATLAND", "FL", 385_000);
  for (const [id, debt] of [
    ["200", 1_500_000], // $150,000 per resident: more than Bigdebt's $18,000
    ["201", 200_000], // $10,000 per resident
    ["202", 2_100], // $100 per resident: the same size as Twina, a hundredth the debt
  ] as const) {
    run(
      `INSERT INTO src_census_finance (snapshot_id, finance_id, government_id, fips_state,
         unit_type, name, data_year, item_count, imputed_item_count, reported_item_count,
         imputed, long_term_debt_outstanding)
       VALUES (10, ?, ?, '21', 'municipal', 'x', 2024, 10, 0, 10, 0, ?)`,
      `f${id}`,
      id,
      debt,
    );
  }
  for (const [id, ft] of [
    ["203", 2_500],
    ["201", 1_000],
    ["202", 21],
  ] as const) {
    run(
      `INSERT INTO src_census_employment (snapshot_id, unit_id, pid6, government_id, unit_type,
         name, function_code, ft_employees, ft_employees_flag, ft_payroll, pt_employees, pt_payroll)
       VALUES (20, ?, ?, ?, 'municipal', 'x', '000', ?, 'R', 1, 0, 0)`,
      `u${id}`,
      id,
      id,
      ft,
    );
  }
  // Hospitaltown runs a hospital: most of its staff are in function 040.
  run(
    `INSERT INTO src_census_employment (snapshot_id, unit_id, pid6, government_id, unit_type,
       name, function_code, ft_employees, ft_employees_flag, ft_payroll, pt_employees, pt_payroll)
     VALUES (20, 'u203', '203', '203', 'municipal', 'x', '040', 2400, 'R', 1, 0, 0)`,
  );
  run(
    `INSERT INTO src_epa_water_systems (snapshot_id, pwsid, name, state, owner_type,
       population_served, is_wholesaler, violations_5y, health_violations_5y,
       open_health_violations, lead_copper_violations_5y, lead_exceedances_5y, government_id,
       match_reason)
     VALUES (40, 'OK1021306', 'HOMINYISH', 'OK', 'L', 2584, 0, 170, 161, 0, 2, 0, '204', 'matched')`,
  );
  let meetingId = 100;
  let itemId = 100;
  const item = (gid: string, date: string, title: string, outcome: string | null = null) => {
    meetingId++;
    itemId++;
    run(
      `INSERT INTO meetings (id, meeting_source_id, government_id, platform, vendor_event_id,
         meeting_date, snapshot_id, first_seen_at, updated_at)
       VALUES (?, 1, ?, 'legistar', 'e' || ?, ?, 60, '2026-10-01', '2026-10-01')`,
      meetingId,
      gid,
      meetingId,
      date,
    );
    run(
      `INSERT INTO agenda_items (id, meeting_id, government_id, platform, vendor_item_id, title,
         outcome, name_screen, snapshot_id, first_seen_at, updated_at)
       VALUES (?, ?, ?, 'legistar', ?, ?, ?, 'names-v3', 60, '2026-10-01', '2026-10-01')`,
      itemId,
      meetingId,
      gid,
      String(itemId),
      title,
      outcome,
    );
    return itemId;
  };
  const votes = (id: number, yes: number, no: number, attribution: string | null = null) => {
    for (let i = 0; i < yes + no; i++) {
      run(
        `INSERT INTO agenda_item_votes (agenda_item_id, motion_seq, person_name, vote, snapshot_id,
           updated_at, attribution)
         VALUES (?, 0, ?, ?, 60, '2026-10-01', ?)`,
        id,
        `Member Votername${i}`,
        i < yes ? "yes" : "no",
        attribution,
      );
    }
  };
  // A submarine three times in one city, once elsewhere: recurring there, odd overall.
  item("205", "2026-06-24", "Submarine Update");
  item("205", "2026-08-26", "Submarine update");
  item("205", "2026-09-23", "Submarine Update");
  item("206", "2026-11-10", "Easement for the Submarine Water Line Project", "passed");
  // A zipline decided by one vote, in the only government that had one.
  votes(
    item(
      "207",
      "2026-08-10",
      "Recommendation regarding the reinstallation of the zipline playground amenity at two parks",
      "passed",
    ),
    3,
    2,
  );
  // Leaf blowers: 5 to 0 in a tiny town (a misattributed no vote never counts), and elsewhere.
  const blowers = item(
    "208",
    "2026-05-19",
    "Ordinance No. 421 - Repealing Ordinance No. 403 and Permitting Gas Powered Leaf Blowers",
    "passed",
  );
  votes(blowers, 5, 0);
  run(
    `INSERT INTO agenda_item_votes (agenda_item_id, motion_seq, person_name, vote, snapshot_id,
       updated_at, attribution)
     VALUES (?, 0, 'Other Item Voter', 'no', 60, '2026-10-01', 'misattributed')`,
    blowers,
  );
  item("209", "2026-10-14", "Discussion on gas-powered leaf blowers");
  // A close vote on an ordinary item: still a close vote (any subject), ranked below the zipline.
  votes(item("209", "2026-09-01", "Amendment to the communications policy", "failed"), 2, 3);
  // A title naming a private person: never shown, never a fact.
  votes(
    item("210", "2026-01-06", "Request of Rafael & Iris Marrero to keep four goats", "passed"),
    5,
    0,
  );
  item("100", "2026-03-10", "Goat grazing services contract amendment", "passed");
  return { ...base, item, votes };
}

describe("place-specific kinds: a surprise about one real place", () => {
  async function placeFacts() {
    const { db } = await seededPlaces();
    return findFacts(db, { asOf: "2026-12-05", thresholds: { waterStateSystems: 3 } });
  }

  it("place names read the way people say them", () => {
    expect(placeName("CITY OF HANFORD")).toEqual({ name: "Hanford", type: "city" });
    expect(placeName("COUNTY OF MARION")).toEqual({ name: "Marion County", type: "county" });
    expect(placeName("PARISH OF ASCENSION")).toEqual({ name: "Ascension Parish", type: "parish" });
    expect(placeName("TOWNSHIP OF LOWER MERION")).toEqual({
      name: "Lower Merion Township",
      type: "township",
    });
    expect(placeName("CITY AND COUNTY OF SAN FRANCISCO").name).toBe("San Francisco");
    expect(placeName("METRO GOVERNMENT OF LOUISVILLE-JEFFERSON COUNTY").type).toBe("government");
    // Alaska's boroughs are counties; a Pennsylvania borough is a town.
    expect(placeName("BOROUGH OF NORTH SLOPE", "AK").name).toBe("North Slope Borough");
    expect(placeName("BOROUGH OF WEST CHESTER", "PA").name).toBe("West Chester");
  });

  it("an odd term inside a street, team or business name is not the thing (2026-12 live run)", () => {
    for (const [title, needle] of [
      ["Request for a height variance at the 1200 Block of Ice Cream Way", "ice cream"],
      ["Approve LG220 Application for Exempt Permit for Faribault Ducks Unlimited", "ducks"],
      ["Recognition of Pirates 12U", "pirate"],
      ["New Tenant at 2301 Meridian, The Zombie Stop", "zombie"],
      ["Discussion and action on Erath county Intervention on Dinosaur-Longshore", "dinosaur"],
      ["Alcoholic Beverage License, R&M LLC d/b/a Roosters Cafe", "roosters"],
      ["Discuss and Approve of Terms in Bison Baseball Agreement", "bison"],
    ] as const) {
      expect(isNamedThing(title, needle), title).toBe(true);
    }
    for (const [title, needle] of [
      ["Ordinance permitting gas powered leaf blowers", "leaf blower"],
      ["Submarine Update", "submarine"],
      ["Approval of a proposal to provide hot dogs, buns, condiments", "hot dog"],
      ["Ice cream truck ordinance; Ice Cream Way repaving", "ice cream"],
      ["Haunted Trail", "haunted"],
    ] as const) {
      expect(isNamedThing(title, needle), title).toBe(false);
    }
  });

  it("every new kind finds its fact, with the hook naming the place first", async () => {
    const { facts, errors } = await placeFacts();
    expect(errors).toEqual([]);
    const expected: [string, string][] = [
      ["agenda_recurring_item", "Subtown"],
      ["agenda_odd_item", "Lakeport"],
      ["agenda_only_one", "Zipville"],
      ["agenda_close_vote", "Zipville"],
      ["agenda_unanimous_vote", "Quiet Island"],
      ["small_town_debt_per_resident", "Bondville"],
      ["small_town_employees_per_resident", "Hospitaltown"],
      ["town_vs_town_debt", "Twina"],
      ["town_vs_town_employees", "Twina"],
      ["water_small_town_violations", "Hominyish"],
    ];
    for (const [kind, place] of expected) {
      const f = byKind(facts, kind).find((x) => x.narration[0]?.includes(place));
      expect(f, kind).toBeDefined();
      expect(f?.narration[0], kind).toContain(place);
      expect(f?.headline, kind).toContain(place);
      expect(f?.shape).toBe(KIND_PROFILES[f!.kind].shape);
      expect(f?.table).toBe(KIND_PROFILES[f!.kind].table);
    }
  });

  it("roll calls are counted, never named, and misattributed votes never count", async () => {
    const { facts } = await placeFacts();
    const close = byKind(facts, "agenda_close_vote")[0];
    expect(close?.narration[0]).toBe(
      "One vote decided it: Zipville, California voted 3 to 2 on a zipline.",
    );
    const closes = byKind(facts, "agenda_close_vote");
    expect(closes.map((f) => f.subject)).toEqual(["City of Zipville", "Borough of Blowerton"]);
    expect(closes[1]?.narration[0]).toBe(
      "One vote decided it: Blowerton, Pennsylvania voted 2 to 3.",
    );
    expect(closes[1]?.narration).toContain("It failed.");
    expect(closes[0]?.headline).toBe("3 to 2: one vote decided it in Zipville");
    const unanimous = byKind(facts, "agenda_unanimous_vote")[0];
    expect(unanimous?.narration[0]).toContain("voted 5 to 0 on leaf blowers");
    const all = JSON.stringify(facts);
    expect(all).not.toContain("Votername");
    expect(all).not.toContain("Other Item Voter");
    expect(all).not.toContain("Marrero");
  });

  it("a vote to deny, table or amend an item is never told as a vote on the item", async () => {
    for (const action of ["Denied", "table", "amend", "FAILED"]) {
      const { db, run } = await seededPlaces();
      run("UPDATE agenda_items SET action = ? WHERE government_id IN ('207', '208')", action);
      const { facts } = await findFacts(db, {
        asOf: "2026-12-05",
        thresholds: { waterStateSystems: 3 },
      });
      const closes = byKind(facts, "agenda_close_vote").map((f) => f.subject);
      expect(closes, action).toEqual(["Borough of Blowerton"]);
      expect(byKind(facts, "agenda_unanimous_vote"), action).toEqual([]);
      const told = facts.filter((f) => /Zipville|Quiet Island/.test(f.subject));
      expect(told.flatMap((f) => f.narration).join(" "), action).not.toMatch(/It (passed|failed)/);
    }
  });

  it("on CivicClerk the votes told are the recorded action's, never another motion's", async () => {
    // Item 207's stored votes (3 to 2) become its first motion; the recorded action is the second.
    const closesWith = async (action: string, second: [yes: number, no: number] | null) => {
      const { db, run } = await seededPlaces();
      run(
        "UPDATE agenda_items SET platform = 'civicclerk', action = ? WHERE government_id = '207'",
        action,
      );
      run(`UPDATE agenda_item_votes SET motion = 'Amend' WHERE agenda_item_id IN
             (SELECT id FROM agenda_items WHERE government_id = '207')`);
      const [yes, no] = second ?? [0, 0];
      for (let i = 0; i < yes + no; i++)
        run(
          `INSERT INTO agenda_item_votes (agenda_item_id, motion_seq, motion, person_name, vote,
             snapshot_id, updated_at)
           SELECT id, 1, 'Approve', ?, ?, 60, '2026-10-01' FROM agenda_items
           WHERE government_id = '207'`,
          `Member Votername${i}`,
          i < yes ? "yes" : "no",
        );
      const { facts } = await findFacts(db, {
        asOf: "2026-12-05",
        thresholds: { waterStateSystems: 3 },
      });
      return byKind(facts, "agenda_close_vote").find((f) => f.subject === "City of Zipville");
    };
    // The deciding motion was unanimous: the amendment's 3 to 2 is not the item's vote.
    expect(await closesWith("Approve", [5, 0])).toBeUndefined();
    // Its own count is told, not the first motion's.
    expect((await closesWith("Approve", [4, 3]))?.narration[0]).toContain("voted 4 to 3");
    // The recorded action has no votes of its own: no count at all.
    expect(await closesWith("Approve", null)).toBeUndefined();
  });

  it("an odd item's CivicClerk count is the recorded action's too", async () => {
    // The leaf blowers' 5 to 0 becomes a first motion; the recorded action went 6 to 0.
    const { db, run } = await seededPlaces();
    run(
      "UPDATE agenda_items SET platform = 'civicclerk', action = 'Approve' WHERE government_id = '208'",
    );
    for (let i = 0; i < 6; i++)
      run(
        `INSERT INTO agenda_item_votes (agenda_item_id, motion_seq, motion, person_name, vote,
           snapshot_id, updated_at)
         SELECT id, 1, 'Approve', ?, 'yes', 60, '2026-10-01' FROM agenda_items
         WHERE government_id = '208'`,
        `Member Votername${i}`,
      );
    const { facts } = await findFacts(db, {
      asOf: "2026-12-05",
      thresholds: { waterStateSystems: 3 },
    });
    const told = JSON.stringify(facts.filter((f) => f.subject.includes("Quiet Island")));
    expect(told).toContain("6 to 0");
    expect(told).not.toContain("5 to 0");
  });

  it("a recurring item counts meetings; odd and only-one count governments read", async () => {
    const { facts } = await placeFacts();
    const rec = byKind(facts, "agenda_recurring_item").find((f) => f.key.startsWith("submarine"));
    expect(rec?.narration[0]).toContain("at 3 different meetings since June 2026");
    const odd = byKind(facts, "agenda_odd_item").find((f) => f.subject === "City of Lakeport");
    expect(odd?.narration.join(" ")).toMatch(/Only 2 of the \d+ local governments/);
    const only = byKind(facts, "agenda_only_one").find((f) => f.key === "zipline");
    expect(only?.narration[0]).toMatch(/only one has put a zipline on an agenda: Zipville/);
    // Goats: the only showable item is in a big county; the named one is never shown.
    const goats = facts.filter((f) => JSON.stringify(f).includes("oat"));
    for (const g of goats) expect(g.narration.join(" ")).not.toContain("four goats");
  });

  it("only one in a state, when the term is in more than one place nationally", async () => {
    const { db } = await seededPlaces();
    const { facts } = await findFacts(db, {
      asOf: "2026-12-05",
      kinds: ["agenda_only_one"],
      thresholds: { onlyOneMinStateGovernments: 2 },
    });
    const blowers = facts.find((f) => f.key.startsWith("leaf_blowers:"));
    expect(blowers?.key).toBe("leaf_blowers:FL");
    expect(blowers?.narration[0]).toBe(
      "Of the 2 Florida local governments whose agendas Open Data Works reads, only one has put leaf blowers on an agenda: Quiet Island, Florida.",
    );
    // With the default floor (10 read in the state) a two-government state says nothing.
    const strict = await findFacts(db, { asOf: "2026-12-05", kinds: ["agenda_only_one"] });
    expect(strict.facts.find((f) => f.key.startsWith("leaf_blowers:"))).toBeUndefined();
  });

  it("small towns are held to the big-city leader, with a population floor", async () => {
    const { facts, rejected } = await placeFacts();
    const debt = byKind(facts, "small_town_debt_per_resident")[0];
    expect(debt?.value).toBe(150_000);
    expect(debt?.narration[1]).toContain("more than Bigdebt");
    expect(byKind(facts, "small_town_debt_per_resident").map((f) => f.subject)).not.toContain(
      "City of Tiny",
    );
    expect(rejected.every((r) => r.kind !== "small_town_debt_per_resident" || r.reason)).toBe(true);
    const emp = byKind(facts, "small_town_employees_per_resident")[0];
    expect(emp?.narration[1]).toContain("one employee for every 1.8 residents");
    // Most of the staff work in a hospital the town runs: said, not the generic line.
    expect(emp?.narration[3]).toBe(
      "2,400 of those full-time employees work in hospitals, the Census Bureau's count shows, so the government runs a hospital.",
    );
    // Populations are the directory's, and the narration says so.
    expect(emp?.narration[0]).toContain("government directory lists 4,500 residents");
  });

  it("town vs town pairs same-size places in one state, furthest apart", async () => {
    const { facts } = await placeFacts();
    const debt = byKind(facts, "town_vs_town_debt")[0];
    expect(debt?.subject).toBe("Twina vs Twinb");
    expect(debt?.value).toBe(100);
    expect(debt?.bars.map((b) => b.display)).toEqual(["$10,000", "$100"]);
    const emp = byKind(facts, "town_vs_town_employees")[0];
    expect(emp?.value).toBe(50);
  });

  it("sameSizePairs never pairs across states, beyond the size ratio, or below the floor", () => {
    const row = (key: string, state: string, population: number, v: number) => ({
      key,
      state,
      population,
      v,
    });
    const rows = [
      row("a", "TX", 10_000, 100),
      row("b", "TX", 11_000, 1),
      row("c", "OK", 10_500, 0.5),
      row("d", "TX", 30_000, 0.01),
      row("e", "TX", 10_200, 0.5),
    ];
    const pairs = sameSizePairs(rows, (r) => Number(r["v"]), 0.4, 1.15);
    expect(pairs.map((p) => [p.hi["key"], p.lo["key"], p.ratio])).toEqual([["a", "e", 200]]);
  });

  it("the five agenda place kinds share one pass over agenda_items", async () => {
    const { db } = await seededPlaces();
    let scans = 0;
    const counting = {
      ...db,
      prepare: (sql: string) => {
        if (sql.includes("FROM agenda_items")) scans++;
        return db.prepare(sql);
      },
    } as unknown as D1Database;
    await findFacts(counting, {
      asOf: "2026-12-05",
      kinds: FACT_KINDS.filter((k) => k.startsWith("agenda_") && k !== "agenda_keyword"),
    });
    // The newest id, the odd-term pass, its roll calls, the governments read, and the close votes'
    // look at each item (one step: the ids are few).
    expect(scans).toBe(4);
  });

  it("steps give each item once, roll calls are asked for every item kept, as cited", async () => {
    const { db, run, item, votes } = await seededPlaces();
    // More odd items than one roll-call lookup takes; the last ones carry the votes.
    for (let i = 0; i < 100; i++)
      item("206", "2026-09-01", `Cornhole league number ${i} permit renewal`);
    votes(item("208", "2026-09-02", "Permit for a cornhole league at the pier", "passed"), 7, 0);
    // Ids far apart, so the same items fall in several steps.
    run("PRAGMA foreign_keys = OFF");
    run("UPDATE agenda_item_votes SET agenda_item_id = agenda_item_id * 1000");
    run("UPDATE agenda_items SET id = id * 1000");
    const seen = new Map<string, number[]>();
    let looked = 0;
    const watching = {
      ...db,
      prepare: (sql: string) => ({
        bind: (...p: unknown[]) => ({
          all: async () => {
            const res = await db
              .prepare(sql)
              .bind(...p)
              .all<{ id: number }>();
            const scan = /MATERIALIZED/.test(sql) ? "odd" : /^WITH v AS/.test(sql) ? "close" : null;
            if (scan) seen.set(scan, [...(seen.get(scan) ?? []), ...res.results.map((r) => r.id)]);
            if (sql.includes("a.id IN (")) looked += p.length;
            return res;
          },
        }),
      }),
    } as unknown as D1Database;
    const { facts } = await findFacts(watching, {
      asOf: "2026-12-05",
      kinds: FACT_KINDS.filter((k) => k.startsWith("agenda_") && k !== "agenda_keyword"),
    });
    for (const scan of ["odd", "close"]) {
      const ids = seen.get(scan)!;
      expect(ids.length, scan).toBeGreaterThan(1);
      expect(new Set(ids).size, scan).toBe(ids.length);
    }
    expect(looked).toBeGreaterThan(100);
    const all = byKind(facts, "agenda_unanimous_vote");
    const league = all.find((f) => f.headline.includes("cornhole"))!;
    expect(league.narration[0]).toContain("voted 7 to 0");
    // What the fact cites gives its roll call.
    const cited = league.sql.split(";\n");
    const tally = await db.prepare(cited[1]!).bind(league.params.at(-1)).first();
    expect(tally).toMatchObject({ yes: 7, no: 0 });
    const hits = await db
      .prepare(cited[0]!)
      .bind(...league.params.slice(0, -1))
      .all<{ id: number }>();
    expect(hits.results.map((r) => r.id)).toContain(league.params.at(-1));
  });

  it("guards hold on every place kind (review: names, superseded, cancelled, consent, headers)", async () => {
    const { db, run, item, votes } = await seededPlaces();
    // A named person on a close vote and on an odd item: never shown.
    votes(item("206", "2026-10-01", "Request of John Smith to keep peacocks", "failed"), 2, 3);
    // A superseded and a cancelled odd item: never counted, never shown.
    const sup = item("206", "2026-10-02", "Peafowl management plan update");
    run("UPDATE agenda_items SET superseded_at = '2026-11-01' WHERE id = ?", sup);
    const can = item("206", "2026-10-03", "Peacocks in the park discussion item");
    run(
      "UPDATE meetings SET cancelled = 1 WHERE id = (SELECT meeting_id FROM agenda_items WHERE id = ?)",
      can,
    );
    // A procedural header with a split vote: not a close-vote fact.
    votes(item("204", "2026-10-04", "Committee Reports"), 3, 2);
    // A shared consent vote (inherited) is not a vote on the item: no unanimous fact from it.
    votes(
      item("204", "2026-10-05", "Approve backyard chicken coop permits program", "passed"),
      6,
      0,
      "inherited",
    );
    const { facts } = await findFacts(db, {
      asOf: "2026-12-05",
      thresholds: { waterStateSystems: 3 },
    });
    const all = JSON.stringify(facts);
    for (const text of [
      "John Smith",
      "Peafowl management",
      "Peacocks in the park",
      "Committee Reports",
    ]) {
      expect(all).not.toContain(text);
    }
    expect(
      byKind(facts, "agenda_unanimous_vote").find((f) =>
        f.narration.join(" ").includes("chicken coop"),
      ),
    ).toBeUndefined();
    // Headlines claim only the agendas read, never "anywhere".
    for (const f of byKind(facts, "agenda_only_one")) {
      expect(f.headline).toMatch(/^Only one of \d+/);
      expect(f.headline).not.toContain("anywhere");
    }
  });

  it("the small-town yardstick is a city, never a county", async () => {
    const { db, run } = await seededPlaces();
    run(
      `INSERT INTO governments (id, name, gov_type, state, snapshot_id, population, updated_at)
       VALUES ('299', 'COUNTY OF HUGEDEBT', 'county', 'NY', 1, 900000, '2026-10-01')`,
    );
    run(
      `INSERT INTO src_census_finance (snapshot_id, finance_id, government_id, fips_state,
         unit_type, name, data_year, item_count, imputed_item_count, reported_item_count,
         imputed, long_term_debt_outstanding)
       VALUES (10, 'f299', '299', '36', 'county', 'x', 2024, 10, 0, 10, 0, 90000000)`,
    );
    const { facts } = await findFacts(db, {
      asOf: "2026-12-05",
      kinds: ["small_town_debt_per_resident"],
    });
    const f = byKind(facts, "small_town_debt_per_resident")[0];
    expect(f?.narration[1]).toContain("more than Bigdebt");
    expect(JSON.stringify(f)).not.toContain("Hugedebt");
    // The cited parameters re-run both statements (?1, ?2 and the yardstick's ?3).
    expect(f?.params).toEqual([2_500, 25_000, 250_000]);
  });

  it("holds a debt figure that moved more than 2x since the last survey, or has none to compare", async () => {
    const { db, run, snap } = await seededPlaces();
    snap(9, "census_finance_2022", "https://example.test/fin2022.zip");
    const prior = (id: string, debt: number) =>
      run(
        `INSERT INTO src_census_finance (snapshot_id, finance_id, government_id, fips_state,
           unit_type, name, data_year, item_count, imputed_item_count, reported_item_count,
           imputed, long_term_debt_outstanding)
         VALUES (9, ?, ?, '21', 'municipal', 'x', 2022, 10, 0, 10, 0, ?)`,
        `f${id}`,
        id,
        debt,
      );
    const holdOf = async (kind: "small_town_debt_per_resident" | "town_vs_town_debt") =>
      (await findFacts(db, { asOf: "2026-12-05", kinds: [kind] })).facts[0]?.hold;
    expect(await holdOf("small_town_debt_per_resident")).toContain("Bondville: no debt figure");
    prior("200", 0); // stored 0 is "not listed", not a figure
    expect(await holdOf("small_town_debt_per_resident")).toContain("Bondville: no debt figure");
    run("DELETE FROM src_census_finance WHERE snapshot_id = 9");
    prior("200", 750_000); // exactly 2x: not more than 2x
    expect(await holdOf("small_town_debt_per_resident")).toBeUndefined();
    run("UPDATE src_census_finance SET long_term_debt_outstanding = 500000 WHERE snapshot_id = 9");
    const hold = await holdOf("small_town_debt_per_resident");
    expect(hold).toContain("Bondville: debt is 3.00 times the 2022 survey's figure");
    run("UPDATE src_census_finance SET long_term_debt_outstanding = 4500000 WHERE snapshot_id = 9");
    expect(await holdOf("small_town_debt_per_resident")).toContain("0.33 times");
    // Either side of a contrast holds it.
    prior("201", 200_000);
    prior("202", 100);
    const pair = await holdOf("town_vs_town_debt");
    expect(pair).toContain("Twinb: debt is 21.00 times");
    expect(pair).not.toContain("Twina");
    // A held fact is still listed, and never picked.
    const { facts } = await findFacts(db, { asOf: "2026-12-05", kinds: ["town_vs_town_debt"] });
    expect(facts).toHaveLength(1);
    expect(pickFacts(facts, 1)).toEqual([]);
  });

  it("per-resident facts say the year of the population they divide by", async () => {
    const { facts } = await placeFacts();
    const per = facts.filter((f) => f.unit.includes("resident"));
    expect(new Set(per.map((f) => f.kind)).size).toBe(6);
    for (const f of per) {
      expect(`${f.narration.join(" ")} ${f.caveat}`, f.id).toMatch(/as of 2021|for 2021/);
    }
    expect(directoryPopulationYear("110213")).toBe(2021);
    expect(directoryPopulationYear("183701")).toBe(2020); // Honolulu
  });

  it("names the board that voted unless it is the governing body, and holds an unnamed one", async () => {
    const { db, run } = await seededPlaces();
    const at = async (body: string | null) => {
      run("UPDATE meetings SET body = ? WHERE government_id IN ('206', '207', '208')", body);
      const { facts } = await findFacts(db, { asOf: "2026-12-05" });
      const one = (kind: string) => facts.find((f) => f.kind === kind && f.state !== "PA");
      return {
        close: one("agenda_close_vote"),
        unanimous: one("agenda_unanimous_vote"),
        only: byKind(facts, "agenda_only_one").find((f) => f.subject === "City of Zipville"),
      };
    };
    const board = await at("America 250 Commission");
    expect(board.unanimous?.narration[0]).toBe(
      "Not a single no vote: the America 250 Commission of Quiet Island, Florida voted 5 to 0 on leaf blowers.",
    );
    expect(board.close?.narration[0]).toContain("the America 250 Commission of Zipville");
    expect(board.only?.narration.join(" ")).toContain(
      "It passed 3 to 2. The vote was by the America 250 Commission.",
    );
    expect(board.close?.hold).toBeUndefined();
    const council = await at("City Council Regular Meeting");
    expect(council.close?.narration[0]).toContain(": Zipville, California voted");
    expect(council.only?.narration.join(" ")).not.toContain("The vote was by");
    const none = await at(null);
    expect(none.close?.hold).toContain("does not say which board voted");
    expect(none.unanimous?.hold).toContain("does not say which board voted");
    // No passed or failed result: nobody can say what the tie decided.
    run("UPDATE agenda_items SET outcome = 'other' WHERE government_id = '207'");
    expect((await at("City Council")).close?.hold).toContain("no passed or failed result");
  });

  it("only the elected board's own names count as the governing body", () => {
    for (const b of [
      "City Council",
      "City Council - Regular Meeting",
      "City Council Work Session",
      "Special City Council",
      "Board of Aldermen",
      "County Commissioners",
      "Board of Supervisors",
      "Mayor and Council",
    ])
      expect(isGoverningBodyName(b), b).toBe(true);
    for (const b of [
      "America 250 Commission",
      "Planning Commission",
      "City Council Finance Committee",
      "Library Board of Trustees",
      "Board of Public Works",
      "Board of Water and Sewer Commissioners",
      "Zoning Board",
    ])
      expect(isGoverningBodyName(b), b).toBe(false);
  });

  it("odd terms are lower case with at most three needles each", () => {
    for (const t of ODD_AGENDA_TERMS) {
      expect(t.needles.length).toBeGreaterThan(0);
      expect(t.needles.length).toBeLessThanOrEqual(3);
      for (const n of t.needles) expect(n).toBe(n.toLowerCase());
    }
  });

  it("place narration fits a 30 to 60 second read", async () => {
    const { facts } = await placeFacts();
    for (const f of facts.filter((x) => KIND_PROFILES[x.kind].shape !== "ranking")) {
      const words = narrationWordCount(f);
      expect(words, f.id).toBeGreaterThanOrEqual(45);
      expect(words, f.id).toBeLessThanOrEqual(150);
    }
  });
});

describe("pickFacts", () => {
  const f = (kind: string, n: number) => ({ id: `${kind}:${n}`, kind }) as unknown as Fact;
  const facts = [f("a", 1), f("a", 2), f("a", 3), f("b", 1), f("c", 1), f("c", 2)];

  it("rotates across kinds before repeating one", () => {
    expect(pickFacts(facts, 4).map((x) => x.id)).toEqual(["a:1", "b:1", "c:1", "a:2"]);
  });

  it("skips facts already used", () => {
    expect(pickFacts(facts, 2, new Set(["a:1", "b:1"])).map((x) => x.id)).toEqual(["a:2", "c:1"]);
  });

  it("returns what exists when asked for more", () => {
    expect(pickFacts(facts, 50)).toHaveLength(6);
  });
});
