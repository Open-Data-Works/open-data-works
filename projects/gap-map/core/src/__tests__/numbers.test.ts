import { describe, expect, it } from "vitest";
import { CENSUS_EMPLOYMENT_DISCLAIMER } from "../census-employment.js";
import { CENSUS_FINANCE_CAUTION } from "../census-finance.js";
import { EPA_WATER_AS_OF } from "../epa-water.js";
import type { PermitRecord, PlantRecord } from "../epa-wastewater.js";
import type { GrantTotals } from "../federal-grants.js";
import type { StoredElectric } from "../city-electric.js";
import type { StoredTransit } from "../city-transit.js";
import type { StoredLibrary } from "../libraries.js";
import type { TurnoutBundle, TurnoutTuple } from "../voter-turnout.js";
import type { BridgeTotals } from "../nbi.js";
import {
  NUMBER_BASIS,
  NUMBER_DATASETS,
  numberStatements,
  periodText,
  permitsBasis,
  placeWord,
  readNumbers,
  shortUsd,
  type NumberDataset,
  type NumberPlace,
} from "../numbers.js";
import { SECTION_IDS, type BundledFiles } from "../profile-section.js";
import { SECTION_DOCS } from "../public-site.js";

const city: NumberPlace = { id: "1", name: "City of Daphne", gov_type: "municipal", state: "AL" };
const county: NumberPlace = { id: "2", name: "County of Wright", gov_type: "county", state: "MN" };
const file = (source: string) => ({
  source,
  source_url: `https://example.gov/${source}`,
  bytes: 4_267_040,
  fetched_at: "2026-12-03T11:23:24.000Z",
});

const FINANCE = {
  ...file("census_finance_2024"),
  data_year: 2024,
  fiscal_year_end: "1231",
  item_count: 45,
  imputed_item_count: 0,
  reported_item_count: 45,
  imputed: 0,
  total_revenue: 1_308_150,
  taxes: 564_572,
  property_tax: 400_685,
  intergovernmental_revenue: 261_914,
  total_expenditure: 1_182_578,
  capital_outlay: 80_917,
  debt_outstanding: 831_445,
};
const JOBS = {
  ...file("census_employment_2022"),
  ft_employees: 773,
  ft_payroll: 4_820_675,
  pt_employees: 28,
  pt_payroll: 77_436,
  ft_employees_flag: "R",
  ft_payroll_flag: "R",
  pt_employees_flag: "R",
  pt_payroll_flag: "R",
};
const PERMITS = {
  ...file("census_bps"),
  period: "2025",
  units: 412,
  big: 300,
  value: 117_899_490,
  reported: 412,
  months: 12,
  most_months: 12,
};
const WATER = {
  ...file("epa_sdwa"),
  name: "Daphne",
  pwsid: "AL0000001",
  population_served: 425_300,
  violations_5y: 1,
  health_violations_5y: 0,
  open_health_violations: 0,
  lead_90th_mg_l: 0.002,
  lead_90th_date: "2024-12-31",
  match_method: "exact_name",
};
const OPIOID = {
  ...file("opioid_mn_ag_payments"),
  settlement: "distributors",
  round_label: "Payment 1 (April 2022)",
  round_date: "2022-04",
  amount_kind: "computed_from_notice",
  amount_cents: 100_000_00,
};

/** One dataset read from rows, as the profile's batch would hand them over. */
function read(id: string, place: NumberPlace, ...rows: object[][]) {
  const d = NUMBER_DATASETS.find((x) => x.id === id)!;
  const out = d.read(
    rows.map((results) => ({ results })),
    place,
    {},
  );
  return { ...out, text: JSON.stringify(out.card) };
}
const value = (r: ReturnType<typeof read>, label: RegExp) =>
  r.card!.details.find((x) => label.test(x.label))?.value;

describe("the dataset registry", () => {
  it("gives every dataset its own id and a documented section, in section order", () => {
    expect(new Set(NUMBER_DATASETS.map((d) => d.id)).size).toBe(NUMBER_DATASETS.length);
    const sections = NUMBER_DATASETS.map((d) => d.section);
    expect(SECTION_IDS.slice(-sections.length)).toEqual(sections);
    for (const s of sections) expect(SECTION_DOCS.some((x) => x.id === s)).toBe(true);
  });

  it("a new entry is enough: its queries run, its section and card appear, the others keep theirs", () => {
    const extra: NumberDataset = {
      ...NUMBER_DATASETS[1]!,
      id: "extra",
      label: "Another dataset",
      statements: () => ["a", "b"] as unknown as D1PreparedStatement[],
      read: (results, place) => {
        expect(results).toEqual(["ra", "rb"]);
        return { ...NUMBER_DATASETS[1]!.read([{ results: [JOBS] }], place, {}) };
      },
    };
    const db = {
      prepare: () => ({ bind: () => "x" }),
    } as unknown as D1Database;
    const all = [...NUMBER_DATASETS, extra];
    const n = numberStatements(db, city, all).length;
    const empty = Array.from({ length: n - 2 }, () => ({ results: [] }));
    const { sections, numbers } = readNumbers(db, city, [...empty, "ra", "rb"], {}, all);
    // A dataset whose stored file is absent leaves no trace.
    const present = NUMBER_DATASETS.filter((d) => !d.storedFile);
    expect(present.length).toBeLessThan(NUMBER_DATASETS.length);
    expect(sections).toHaveLength(present.length + 1);
    expect(numbers.cards.map((c) => c.id)).toEqual(["extra"]);
    expect(numbers.missing.map((m) => m.id)).toEqual(present.map((d) => d.id));
    for (const m of numbers.missing) expect(m.why.length).toBeGreaterThan(20);
    expect(numbers.intro).toContain("the city's own books");
    expect(numbers.source_cautions).toHaveLength(1);
  });

  it("carries Census's cautions word for word with the cards they belong to", () => {
    const caution = (id: string) => NUMBER_DATASETS.find((d) => d.id === id)!.source_caution;
    expect(caution("money")!.statements).toEqual(CENSUS_FINANCE_CAUTION);
    expect(caution("jobs")!.statements).toEqual(CENSUS_EMPLOYMENT_DISCLAIMER);
  });
});

describe("words", () => {
  it("shortens dollars without a wrong unit at the edges", () => {
    expect(
      [84_000, 5_155_000, 99_960_000, 196_673_000, 999_600_000, 1_308_150_000, -2_500_000].map(
        shortUsd,
      ),
    ).toEqual([
      "$84,000",
      "$5.2 million",
      "$100 million",
      "$197 million",
      "$1.00 billion",
      "$1.31 billion",
      "-$2.5 million",
    ]);
  });
  it("writes periods and names places by their own word", () => {
    expect(["2023-12-31", "2026-03", "2023"].map(periodText)).toEqual([
      "Dec 31, 2023",
      "Mar 2026",
      "2023",
    ]);
    const word = (name: string, gov_type: string) => placeWord({ name, gov_type });
    expect(word("Town of Monroe", "township")).toBe("the town");
    expect(word("City and County of Denver", "county")).toBe("the county");
    expect(word("Dayton", "municipal")).toBe("the government");
  });
});

describe("money", () => {
  it("says what came in and went out, when the year ended and where it is from", () => {
    const r = read("money", city, [FINANCE]);
    expect(r.card).toMatchObject({
      basis: "reported",
      headline: "Took in $1.31 billion, spent $1.18 billion",
      period: "Year ended Dec 31, 2023",
      source: { label: "U.S. Census (zip, 4 MB)" }, // pr-gate: allow
    });
    expect(r.card!.citation).toMatch(
      /^City of Daphne took in \$1,308,150,000 and spent \$1,182,578,000 in the year ended Dec 31, 2023\. Source: /,
    );
    expect(r.section.rows[0]).toMatchObject({ taxes_usd: 564_572_000, items: 45 });
  });
  it("never shows a missing amount as $0", () => {
    const r = read("money", city, [{ ...FINANCE, debt_outstanding: 0, total_expenditure: 0 }]);
    expect(value(r, /^Debt/)).toBe("None listed");
    expect(r.card!.headline).toBe("Took in $1.31 billion; no spending listed");
    expect(r.text).toMatch(/may be zero, or it may be missing/);
    expect(r.text).not.toMatch(/\$0\b/);
  });
  it("tags what Census estimated, in part or in full, or took from elsewhere", () => {
    const basis = (o: object) => read("money", city, [{ ...FINANCE, ...o }]);
    const all = basis({ imputed_item_count: 45, reported_item_count: 0 });
    expect(all.card!.basis).toBe("estimated");
    expect(all.text).toMatch(/all 45 figures/);
    expect(all.card!.citation).toContain("(Census estimate)");
    expect(basis({ imputed_item_count: 2 }).text).toMatch(/estimated 2 of the 45/);
    expect(basis({ reported_item_count: 0 }).card!.basis).toBe("census_record");
  });
  it("treats a record with no amounts as missing, with the reason", () => {
    const r = read("money", city, [{ ...FINANCE, item_count: 0, imputed_item_count: 0 }]);
    expect(r.card).toBeNull();
    expect(r.why).toMatch(/gives no amounts/);
  });
});

describe("public jobs", () => {
  it("adds full and part time and their one-month payroll", () => {
    const r = read("jobs", county, [JOBS]);
    expect(r.card).toMatchObject({
      basis: "reported",
      headline: "801 public jobs, 773 full time",
      period: "March 2022",
    });
    expect(value(r, /^Payroll/)).toBe("$4,898,111");
  });
  it("tags estimates, unflagged figures and places with no jobs", () => {
    const j = (o: object) => read("jobs", city, [{ ...JOBS, ...o }]).card!;
    expect(j({ pt_payroll_flag: "P" }).basis).toBe("partly_estimated");
    expect(j({ ft_employees_flag: null }).basis).toBe("census_record");
    expect(j({ ft_employees: 0, pt_employees: 9 }).headline).toBe("9 public jobs, all part time");
    expect(j({ ft_employees: 0, pt_employees: 0 }).headline).toBe("No public jobs counted");
  });
});

describe("new housing permits", () => {
  it("counts a whole county, and the part outside its cities, from two files", () => {
    const r = read(
      "permits",
      county,
      [{ ...PERMITS, units: 1156, reported: 1122, months: null, most_months: null }],
      [{ ...PERMITS, period: "2026-10", units: 76, reported: 73, months: null }],
      [{ ...PERMITS, units: 80, source_url: "https://example.gov/place" }],
    );
    expect(r.card!.headline).toBe("1,156 new homes approved across the whole county");
    expect(r.card!.basis).toBe("partly_estimated");
    expect(r.text).toMatch(/1,122 of these homes were reported\. Census estimated the other 34/);
    expect(value(r, /^Newest month, October 2026/)).toBe("76 homes");
    expect(r.card!.details.at(-1)).toMatchObject({ value: "80", url: "https://example.gov/place" });
  });
  it("does not call an unreported zero reported", () => {
    const b = (units: number, reported: number | null, months: number | null, most = months) =>
      permitsBasis({ units, reported, months, most_months: most });
    expect(b(0, 0, 0)).toBe("estimated");
    expect(b(3, 0, 0, 12)).toBe("estimated"); // a place Census splits: one part silent
    expect(b(15, 8, 7)).toBe("partly_estimated");
    expect(b(0, 0, 12)).toBe("reported");
    expect(b(0, 0, null)).toBe("census_record"); // a county file does not say
    expect(b(9, null, null)).toBe("census_record"); // a month
    const r = read("permits", city, [
      { ...PERMITS, units: 0, reported: 0, months: 0, most_months: 0 },
    ]);
    expect(r.card!.headline).toBe("No new homes approved");
    expect(r.text).toMatch(/sent Census no reports for 2025/);
  });
  it("falls back to the newest month, and shows no month older than the year", () => {
    const month = { ...PERMITS, period: "2025-06", reported: null, months: null };
    expect(read("permits", city, [], [month], []).card!.period).toBe("June 2025");
    expect(value(read("permits", city, [PERMITS], [month], []), /^Newest/)).toBeUndefined();
  });
});

describe("drinking water", () => {
  it("dates the five years by the quarter the EPA file runs to", () => {
    expect(EPA_WATER_AS_OF["2026-12-03"]).toBe("2026-09-30");
    const r = read("water", city, [WATER]);
    expect(r.card).toMatchObject({
      headline: "1 violation in five years, none health-based",
      period: "Oct 2021 to Sep 2026",
    });
    const unknown = read("water", city, [{ ...WATER, fetched_at: "2027-04-01" }]);
    expect(unknown.card!.period).toBe("Five years to the EPA file of Apr 1, 2027");
  });
  it("warns about open violations and high or old lead results", () => {
    const r = read("water", city, [
      {
        ...WATER,
        violations_5y: 0,
        open_health_violations: 1,
        lead_90th_mg_l: 0.0172,
        lead_90th_date: "1998-12-31",
      },
    ]);
    expect(r.card!.headline).toBe("No violations in five years, 1 older one still open");
    expect(r.text).toMatch(/above the level where EPA requires action/);
    expect(r.text).toMatch(/period ended Dec 31, 1998/);
    const none = read("water", city, [{ ...WATER, lead_90th_mg_l: null, lead_90th_date: null }]);
    expect(value(none, /^Lead/)).toBe("No result on file");
    expect(none.text).not.toMatch(/0\.015/);
  });
  it("adds up several systems and lists each with its EPA page", () => {
    const r = read("water", county, [
      WATER,
      { ...WATER, name: "North", pwsid: "AL0000002", violations_5y: 3, health_violations_5y: 2 },
    ]);
    expect(r.card!.headline).toBe("4 violations in five years, 2 health-based");
    const heads = r.card!.details.filter((d) => d.heading);
    expect(heads.map((h) => h.url)).toEqual([
      expect.stringContaining("AL0000001"),
      expect.stringContaining("AL0000002"),
    ]);
  });
});

describe("opioid settlement money", () => {
  it("adds the payments per settlement, largest first", () => {
    const r = read("opioid", county, [
      { ...OPIOID, settlement: "teva", round_date: "2026-03", amount_cents: 50_000_50 },
      OPIOID,
      { ...OPIOID, round_date: "2023-07", amount_cents: 100_000_00 },
    ]);
    expect(r.card).toMatchObject({
      basis: "calculated",
      headline: "$250,001 in payments so far",
      period: "Apr 2022 to Mar 2026",
    });
    expect(r.card!.details.map((d) => d.label)).toEqual(["Total", "Distributors", "Teva"]);
  });
  it("calls a state's single payment the first payment, not a total so far", () => {
    const ny = read("opioid", city, [{ ...OPIOID, ...file("opioid_ny_ag_initial_payments") }]);
    expect(ny.card).toMatchObject({ basis: "reported", headline: "$100,000 in the first payment" });
    expect(ny.text).toMatch(/does not show later payments/);
  });
});

it("every basis has a word for its tag", () => {
  for (const w of Object.values(NUMBER_BASIS)) expect(w.length).toBeGreaterThan(0);
});

describe("sewage plants", () => {
  const files = (plants: PlantRecord[], others: PermitRecord[] = []): BundledFiles => ({
    wastewater: {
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
      governments: plants.length ? { [city.id]: plants } : {},
      others: others.length ? { [city.id]: others } : {},
    },
  });
  const read = (f: BundledFiles, place = city) =>
    NUMBER_DATASETS.find((d) => d.id === "sewage")!.read([], place, f);

  it("counts quarters over a limit, with late reports on their own line", () => {
    const { card, section } = read(files([["XX0000001", "WEST PLANT", "City of X", 5, 2, 0]]));
    expect(card).toMatchObject({
      headline: "Sewage plant over a pollution limit in 5 of 12 quarters",
      period: "Oct 2023 to Sep 2026",
      basis: "epa_record",
    });
    expect(card!.details.slice(-3)).toEqual([
      { label: "Permit holder", value: "City of X" },
      { label: "Quarters over a pollution limit", value: "5 of 12" },
      { label: "Quarters with a late or missing report", value: "2 of 12" },
    ]);
    expect(card!.cautions.join(" ")).toMatch(/paperwork violation/);
    expect(section.rows).toEqual([
      {
        plant: "WEST PLANT",
        permit_id: "XX0000001",
        permit_holder: "City of X",
        relation: "holder",
        quarters_over_limit: 5,
        quarters_late_report: 2,
        first_month: "2023-10",
        last_month: "2026-09",
      },
    ]);
  });

  it("puts the worst of several plants in the headline", () => {
    const { card } = read(
      files([
        ["XX0000001", "WEST PLANT", "City of X", 5, 0, 0],
        ["XX0000002", "EAST PLANT", "", 0, 0, 1],
        ["XX0000003", "X UTILITIES PLANT", "X Utilities Board", 0, 0, 2],
      ]),
    );
    expect(card!.headline).toBe(
      "1 of 3 sewage plants over a pollution limit, the worst in 5 of 12 quarters",
    );
    const said = card!.cautions.join(" ");
    expect(said).toMatch(/may be a separate body/);
    expect(said).toMatch(/matched it by the name of the plant or place/);
    expect(said).not.toMatch(/paperwork/);
  });

  it("never calls a plant with nothing on record clean", () => {
    const { card } = read(files([["XX0000001", "WEST PLANT", "", 0, 0, 1]]));
    expect(card!.headline).toBe("Sewage plant with no result over a pollution limit on record");
    expect(card!.cautions.join(" ")).toMatch(/clean plant, or a record that never reached EPA/);
  });

  it("lists a county's other permits apart from its own, holders as published", () => {
    const others: PermitRecord[] = Array.from({ length: 7 }, (_, i) => [
      `XX000001${i}`,
      `PARK ${i}`,
      "J DOE",
      7 - i,
      0,
    ]);
    const county = { ...city, gov_type: "county" };
    const { card, section } = read(
      files([["XX0000001", "WEST PLANT", "X County", 1, 0, 0]], others),
      county,
    );
    expect(card!.headline).toBe("Sewage plant over a pollution limit in 1 of 12 quarters");
    expect(card!.details).toContainEqual({
      label: "Permits not matched to a government",
      value: "7",
    });
    expect(card!.details.filter((d) => d.value === "J DOE")).toHaveLength(5);
    expect(section.rows).toHaveLength(8);
    expect(section.rows[1]).toMatchObject({ relation: "other", permit_holder: "J DOE" });
    const only = read(files([], others), county).card!;
    expect(only.headline).toBe(
      "7 sewage permits in the county not matched to a government, 7 over a pollution limit at least once",
    );
    expect(only.cautions[0]).toMatch(/^We matched none of these permits to the county itself/);
  });

  it("never says a government without a match has no sewage plant", () => {
    const { card, section } = read(files([]));
    expect(card).toBeNull();
    expect(section.checked).toMatch(/^Not matched\. .*does not mean it has no sewer service/);
    expect(read({}).section.checked).toMatch(/could not read/);
  });
});

describe("federal grants", () => {
  const files = (totals: GrantTotals): BundledFiles => ({
    grants: {
      source: "usaspending_grants",
      source_url: "https://example.gov",
      fiscal_year: 2025,
      fetched_at: "2026-12-23T00:00:00Z",
      files: [],
      matched: 1,
      programs: { "20.106": ["AIRPORT IMPROVEMENT PROGRAM", "Department of Transportation"] },
      governments: { [city.id]: totals },
      in_parts: [],
    },
  });
  const read = (f: BundledFiles, place = city) =>
    NUMBER_DATASETS.find((d) => d.id === "grants")!.read([], place, f);

  it("says awarded, direct only, with the year and the largest programs", () => {
    const { card, section } = read(files([4_212_345, 7, [["20.106", 4_000_000]]]));
    expect(card).toMatchObject({
      headline: "Awarded $4.2 million in direct federal grants",
      period: "Oct 2024 to Sep 2025",
      basis: "federal_record",
    });
    expect(card!.details).toEqual([
      { label: "Awarded, net of cuts", value: "$4,212,345" },
      { label: "Grants with a change in the year", value: "7" },
      { label: "Program: AIRPORT IMPROVEMENT PROGRAM", value: "$4,000,000" },
    ]);
    expect(card!.cautions[0]).toMatch(/passed through the state is not included/);
    expect(card!.citation).toContain("$4,212,345 in direct federal grants");
    expect(section.rows[0]).toMatchObject({ awarded_usd: 4_212_345, grants: 7 });
  });

  const withHud = (f: BundledFiles, dollars: number[], group: 0 | 1 = 0): BundledFiles => ({
    ...f,
    hud: {
      source: "hud_cpd_formula",
      source_url: "https://example.gov",
      fiscal_year: 2026,
      fetched_at: "2026-12-24T00:00:00Z",
      sha256: "0",
      governments: { [city.id]: [dollars, group] },
    },
  });

  it("puts HUD's next-year money under the total, never in it", () => {
    const f = withHud(files([4_212_345, 7, []]), [600_000, 300_000, 0, 50_000, 0, 0]);
    const { card, section } = read(f);
    expect(card!.headline).toBe("Awarded $4.2 million in direct federal grants");
    expect(card!.details.slice(2)).toEqual([
      { label: "HUD community grants set aside for fiscal 2026", value: "$950,000" },
      { label: "HUD 2026: Community Development Block Grant", value: "$600,000" },
      { label: "HUD 2026: HOME, for affordable housing", value: "$300,000" },
      { label: "HUD 2026: Housing for people with AIDS", value: "$50,000" },
    ]);
    const cautions = card!.cautions.join(" ");
    expect(cautions).toContain("another year and are not part of the total");
    expect(cautions).toContain("whole metro area");
    expect(cautions).not.toMatch(/group of governments|smaller places that take part/);
    expect(section.rows[0]).toMatchObject({
      awarded_usd: 4_212_345,
      hud_set_aside_usd: 950_000,
      hud_block_grant_usd: 600_000,
    });
    const county = read(withHud(f, [1, 2, 0, 0, 0, 0], 1), { ...city, gov_type: "county" }).card!;
    expect(county.cautions.join(" ")).toMatch(/group of governments.*smaller places/);
  });

  it("shows HUD's money alone when no grant was matched, and says so", () => {
    const f = withHud(files([1, 1, []]), [187_918, 0, 0, 0, 0, 0]);
    f.grants!.governments = {};
    const { card, section } = read(f);
    expect(card).toMatchObject({
      headline: "$187,918 set aside by HUD for 2026",
      period: "Oct 2025 to Sep 2026",
    });
    expect(card!.cautions.at(-1)).toMatch(
      /^We matched no direct federal grant of fiscal year 2025/,
    );
    expect(section.rows[0]).toMatchObject({ awarded_usd: null, hud_set_aside_usd: 187_918 });
  });

  it("marks a group's money in the headline, the citation, the line and the row", () => {
    const f = withHud(files([1, 1, []]), [0, 681_137, 0, 0, 0, 0], 1);
    f.grants!.governments = {};
    const all = read(f);
    expect(all.card!.headline).toBe("$681,137 set aside by HUD for 2026, for a group it leads");
    expect(all.card!.citation).toContain("2026, for a group of governments it leads. Source");
    expect(all.card!.details[1]!.label).toMatch(/HOME.*\(for a group it leads\)$/);
    expect(all.section.rows[0]!.hud_group_home_usd).toBe(681_137);
    const part = withHud(f, [50, 70, 0, 0, 0, 0], 1);
    expect(read(part).card!.headline).toBe("$120 set aside by HUD for 2026");
    expect(read(part).card!.citation).toContain("2026, $70 of it for a group of governments");
    const own = read(withHud(f, [50, 70, 0, 0, 0, 0]));
    expect(own.card!.citation).not.toContain("group");
    expect(own.section.rows[0]!.hud_group_home_usd).toBeNull();
  });

  it("names both sources, and HUD's own year when a place is not on its list", () => {
    const f = withHud(files([1, 1, []]), [1, 0, 0, 0, 0, 0]);
    expect(read(f).section.source).toMatch(/USAspending.*2025; HUD.*2026/);
    f.hud!.fiscal_year = 2027;
    f.hud!.governments = {};
    expect(read(f).card!.cautions.join(" ")).toContain("fiscal year 2027 does not name");
  });

  it("never says a place that is not on HUD's list gets nothing", () => {
    const f = withHud(files([1, 1, []]), [1, 0, 0, 0, 0, 0]);
    f.hud!.governments = {};
    expect(read(f).card!.cautions.join(" ")).toMatch(
      /through their state.*does not mean it gets none/,
    );
    f.grants!.governments = {};
    expect(read(f).card).toBeNull();
    expect(read(f).section.checked).toMatch(/^Not matched\. .*does not mean it gets none/);
  });

  it("explains programs that add up to more than the total, and the District", () => {
    const { card } = read(files([58_691, 2, [["20.106", 700_000]]]));
    expect(card!.cautions.join(" ")).toMatch(
      /more than the total, because other programs came out below zero/,
    );
    const even = read(files([700_000, 1, [["20.106", 700_000]]])).card!;
    expect(even.cautions.join(" ")).not.toMatch(/more than the total|District/);
    const dc = read(files([9, 1, []]), { ...city, state: "DC" }).card!;
    expect(dc.cautions.join(" ")).toMatch(/also treated as a state/);
  });

  it("shows a net of zero or less plainly, and says why it happens", () => {
    const below = read(files([-30_214_878, 2, []]));
    expect(below.card!.headline).toBe(
      "$30.2 million more in direct federal grants was taken back than awarded",
    );
    expect(below.card!.details[0]!.value).toBe("-$30,214,878");
    expect(below.card!.cautions[0]).toMatch(
      /^A total below zero can mean .*cut by the federal agency.*does not know which/,
    );
    expect(below.card!.citation).toContain("$30,214,878 more in direct federal grants taken back");
    expect(below.section.rows[0]).toMatchObject({ awarded_usd: -30_214_878 });
    expect(below.card!.cautions.join(" ")).not.toMatch(/largest programs/);
    const zero = read(files([0, 2, []])).card!;
    expect(zero.headline).toBe("Net $0 in direct federal grants");
    expect(zero.cautions[0]).toMatch(/^A net of \$0 can mean/);
    expect(read(files([5, 2, []])).card!.cautions.join(" ")).not.toMatch(/can mean/);
  });

  it("never says a government without a match has no grants", () => {
    const other = read(files([1, 1, []]), { ...city, id: "999999" });
    expect(other.card).toBeNull();
    expect(other.section.checked).toMatch(/^Not matched\. .*does not mean it has none/);
    expect(read({}).section.checked).toMatch(/could not read/);
  });
});

describe("bridges", () => {
  const files = (total: BridgeTotals): BundledFiles => ({
    bridges: {
      source: "fhwa_nbi",
      source_url: "https://data.transportation.gov/x",
      data_year: 2025,
      fetched_at: "2026-12-23T09:23:36Z",
      sha256: "0",
      bridges: 9,
      matched: 8,
      governments: { "1": total, "2": total, "4": total },
      held: ["3", "4"],
    },
  });
  const card = (place: NumberPlace, total: BridgeTotals) =>
    NUMBER_DATASETS.find((d) => d.id === "bridges")!.read([], place, files(total));

  it("says how many, how many are poor, when inspected, and what Poor means", () => {
    const { card: c, section } = card(city, [1204, 1000, 200, 4, 1, 2022, 2025]);
    expect(c).toMatchObject({
      basis: "federal_record",
      headline: "Owns 1,204 bridges, 4 rated poor",
      period: "Last inspected 2022 to 2025",
      // The dataset's page, never the 186 MB file.
      source: { url: "https://data.transportation.gov/d/pced-83j4" },
    });
    expect(c!.citation).toMatch(
      /^The federal bridge inventory of 2025 lists 1,204 bridges owned by City of Daphne, 4 rated poor\. Source: .*https:/,
    );
    expect(c!.cautions.join(" ")).toMatch(/not by itself mean the bridge is unsafe/);
    expect(c!.cautions.join(" ")).toMatch(
      /owned by the city\. A few may be missing, or belong to a neighbor/,
    );
    expect(section.rows).toHaveLength(1);
  });

  it("reads right for one bridge, no poor ones, one year or no usable date", () => {
    const one = card(county, [1, 1, 0, 0, 0, 2024, 2024]).card!;
    expect(one.headline).toBe("Owns 1 bridge, none rated poor");
    expect(one.period).toBe("Last inspected 2024");
    expect(one.cautions.join(" ")).toMatch(/county highway agency, which in some states/);
    const undated = card(city, [1, 1, 0, 0, 0, null, null]).card!;
    expect(undated.period).toBe("2025 inventory");
    expect(undated.details.at(-1)).toEqual({ label: "Newest inspection", value: "None listed" });
  });

  it("says matched so far, with the reason, when some bridges here were not matched", () => {
    const some = card({ ...city, id: "4" }, [165, 100, 53, 12, 0, 2023, 2025]);
    expect(some.card!.headline).toBe("165 bridges matched so far, 12 rated poor");
    expect(some.card!.citation).toContain(
      "lists 165 bridges owned by City of Daphne that could be matched so far, 12 rated poor",
    );
    expect(some.card!.cautions[0]).toMatch(/only the bridges we could match.* are probably higher/);
    expect(some.section.rows[0]).toMatchObject({ bridges: 165, all_matched: "no" });
    const none = card({ ...city, id: "4" }, [2, 2, 0, 0, 0, 2023, 2025]).card!;
    expect(none.headline).toBe("2 bridges matched so far, none of those rated poor");
  });

  it("puts a government we could not match under missing, never as zero", () => {
    const held = card({ ...city, id: "3" }, [1, 1, 0, 0, 0, null, null]);
    expect(held.card).toBeNull();
    expect(held.section.checked).toMatch(/^Not matched yet\./);
  });
});

describe("voters and turnout", () => {
  const file = (
    t: TurnoutTuple,
    more: Partial<
      Pick<TurnoutBundle, "held" | "combined" | "notes" | "inside" | "merged" | "voted_2020">
    > = {},
  ): BundledFiles => ({
    turnout: {
      source: "eac_eavs",
      source_url: "https://example.gov/x",
      election: "2024-11-05",
      fetched_at: "2026-12-23T23:05:00Z",
      files: [],
      governments: { "1": t },
      combined: {},
      notes: {},
      inside: {},
      merged: {},
      voted_2020: {},
      held: {},
      ...more,
    },
  });
  const place = { id: "1", name: "Autauga County", gov_type: "county", state: "AL" };
  const read = (f: BundledFiles, p = place) =>
    NUMBER_DATASETS.find((d) => d.id === "turnout")!.read([], p, f);
  const of = (card: { details: { label: string; value: string | null }[] }, label: string) =>
    card.details.find((d) => d.label === label)?.value;
  const FULL: TurnoutTuple = [28388, 46292, 41817, 4475, "blank", ["AUTAUGA COUNTY"]];

  it("shows both counts, and each share with what it is a share of", () => {
    const { card, section } = read(file(FULL));
    expect(card).toMatchObject({
      basis: "reported",
      headline: "28,388 people voted, 46,292 registered",
      period: "General election of Nov 5, 2024",
    });
    expect(of(card!, "Voted, as a share of all registered")).toBe("61.3%");
    expect(of(card!, "Voted, as a share of active registered")).toBe("67.9%");
    expect(of(card!, "Reported for")).toBe("AUTAUGA COUNTY");
    expect(section.rows[0]).toMatchObject({ voted: 28388, registered: 46292 });
    expect(card!.cautions.join(" ")).toContain("including its cities and towns");
    expect(JSON.stringify(card)).not.toMatch(/\b(high|low|higher|lower|rank|average)\b/i);
  });

  it("gives no share when more voted than were registered, or the counts are missing", () => {
    const over = read(file([620, 600, 600, "na", "blank", ["X TOWN"]]));
    expect(over.card!.details.some((d) => d.label.includes("share"))).toBe(false);
    expect(over.card!.cautions.join(" ")).toContain("More people voted than the file lists");
    const nd = read(file([5000, "na", "na", "na", "blank", ["X COUNTY"]]), {
      ...place,
      state: "ND",
    });
    expect(nd.card!.headline).toBe("5,000 people voted");
    expect(of(nd.card!, "Registered voters")).toBe('Not reported ("does not apply")');
    expect(nd.card!.cautions.join(" ")).toContain("does not register voters");
    expect(nd.section.rows[0]).toMatchObject({ registered: null });
  });

  it("does not show a count that does not fit, and says so", () => {
    const { card, section } = read(file(FULL, { held: { "1": ["registered"] } }));
    expect(card!.headline).toBe("28,388 people voted");
    expect(JSON.stringify([card, section])).not.toMatch(/46,?292|41,?817|4,?475/);
    expect(card!.cautions[0]).toContain("does not fit");
    const v = read(file(FULL, { held: { "1": ["voted"] } }));
    expect(v.card!.headline).toBe("46,292 registered voters");
    expect(JSON.stringify(v)).not.toMatch(/28,?388/);
    // Nothing to show: a card that says so, with the survey's link and none of the numbers.
    for (const [held, state, words] of [
      [["voted", "registered"], "AL", "do not fit this place's size"],
      [["row"], "VT", "17 Vermont towns"],
    ] as const) {
      const r = read(file(FULL, { held: { "1": [...held] } }), { ...place, state });
      expect(r.card).toMatchObject({ headline: "Not shown" });
      expect(r.card!.source.url).toContain("eac.gov");
      expect(r.card!.cautions[0]).toContain(words);
      expect(r.section.rows).toEqual([]);
      expect(JSON.stringify(r)).not.toMatch(/28,?388|46,?292|mistake|wrong/i);
    }
  });

  it("puts the 2020 count beside one that differs much from it, and says that it does", () => {
    const { card, section } = read(file(FULL, { voted_2020: { "1": 17993 } }));
    expect(of(card!, "People who voted on Nov 3, 2020")).toBe("17,993");
    expect(card!.cautions[0]).toMatch(/surveys of 2020 and 2024 give quite different counts/);
    expect(section.note).toContain(card!.cautions[0]);
    const usual = read(file(FULL)).card!;
    expect(of(usual, "People who voted on Nov 3, 2020")).toBeUndefined();
    expect(usual.cautions.join(" ")).not.toContain("surveys of 2020");
  });

  it("says where a row covers more or less than the government", () => {
    const wards = read(file([1, 2, 2, "na", "blank", ["K 01", "K 02"]]), {
      ...place,
      gov_type: "municipal",
      state: "NH",
    });
    expect(of(wards.card!, "Reported for")).toBe("2 rows added up: K 01 to K 02");
    expect(wards.card!.headline).toBe("1 person voted, 2 registered");
    const joint = read(file(FULL, { combined: { "1": "NUMBERS INCLUDE EDMUNDS TWP" } }));
    expect(joint.card!.cautions.join(" ")).toContain("NUMBERS INCLUDE EDMUNDS TWP");
    const noted = read(file(FULL, { notes: { "1": "WE ARE ABOUT 3,000 OFF." } }));
    expect(noted.card!.cautions).toContain(
      'The election office wrote in the file: "WE ARE ABOUT 3,000 OFF."',
    );
    const none = read(
      file(["na", "na", "na", "na", "blank", ["N PLT"]], {
        combined: { "1": "NUMBERS INCLUDED WITH PORTAGE LAKE" },
      }),
    );
    expect(none.card).toBeNull();
    expect(none.section.checked).toContain("NUMBERS INCLUDED WITH PORTAGE LAKE");
  });

  it("says when a merged city's counts include other cities, and sends those to its page", () => {
    const f = file(FULL, { merged: { "1": ["CITY OF INDIANAPOLIS", 23] }, inside: { "2": "1" } });
    const city = { ...place, gov_type: "municipal", state: "IN" };
    expect(read(f, city).card!.cautions.join(" ")).toContain("23 other cities and towns inside it");
    expect(read(f, { ...city, id: "2" }).section.checked).toContain(
      "The numbers are on the page of City of Indianapolis",
    );
  });

  it("shows no parts that add up to more than the total", () => {
    // Grundy County, Illinois repeats its total as "other".
    const { card, section } = read(file([26815, 38854, 35856, 2998, 38854, ["GRUNDY COUNTY"]]));
    expect(of(card!, "Of those, active")).toContain("Not shown");
    expect(of(card!, "Of those, other")).toBeUndefined();
    expect(of(card!, "Voted, as a share of active registered")).toBeUndefined();
    expect(of(card!, "Voted, as a share of all registered")).toBe("69.0%");
    expect(section.rows[0]).toMatchObject({ registered: 38854, registered_active: null });
  });

  it("does not say a Virginia county's counts include cities", () => {
    const va = read(file(FULL), { ...place, state: "VA" }).card!.cautions.join(" ");
    expect(va).toContain("not part of a county");
    expect(va).not.toContain("including its cities");
  });

  it("points to the pages that have the numbers, and never says nobody voted", () => {
    const why = (gov_type: string, state: string) =>
      read(file(FULL), { id: "2", name: "X", gov_type, state }).section.checked;
    expect(why("municipal", "OH")).toContain("Ohio answers the federal election survey by county");
    expect(why("county", "WI")).toContain("by city and town");
    expect(why("municipal", "VT")).toContain("Not matched");
    expect(why("county", "AK")).toContain("whole state");
    expect(read({}, place).card).toBeNull();
  });
});

describe("public transit", () => {
  const place = { id: "1", name: "Elm", gov_type: "municipal", state: "OH" };
  const FULL: StoredTransit = [
    ["City of Elm, dba: Elm Rides"],
    [1_234_567, 9_876_543, 0, 45_678],
    [1_000_000, 1_100_000, 1_200_000],
    ["Bus", "Demand Response"],
    [],
    [],
    1,
  ];
  const read = (row: StoredTransit | null) =>
    NUMBER_DATASETS.find((d) => d.id === "transit")!.read([], place, {
      transit: {
        source: "fta_ntd",
        year: 2025,
        fetched_at: "2026-12-24T15:45:57Z",
        files: [],
        governments: row ? { "1": row } : {},
      },
    });
  const with_ = (over: Record<number, StoredTransit[number]>): StoredTransit =>
    Object.assign([...FULL], over) as StoredTransit;

  it("shows the agency's own name and the numbers unrounded", () => {
    const { card, section } = read(FULL);
    expect(card).toMatchObject({ headline: "1,234,567 transit trips in 2025", period: "2025" });
    expect(card!.details.map((d) => d.value)).toEqual([
      "City of Elm, dba: Elm Rides",
      "1,234,567",
      "$9,876,543",
      "$0",
      "$8.00",
      "45,678",
      "Bus, Demand Response",
      "1,000,000",
      "1,100,000",
      "1,200,000",
    ]);
    expect(card!.citation).toContain(
      "City of Elm, dba: Elm Rides (Elm, Ohio) reported 1,234,567 transit trips for 2025. Source: ",
    );
    expect(card!.cautions).toHaveLength(5);
    // New York City files its ferry only: the subway is an authority's.
    expect(card!.cautions.join(" ")).toContain("Others, such as a regional authority, may run");
    expect(section.rows[0]).toMatchObject({ trips_2023: 1_100_000, questionable: null });
  });

  it("tells a zero from a missing number", () => {
    const none = read(with_({ 1: [null, null, null, null], 2: [null, null, null] })).card!;
    expect(none.headline).toBe("No trips reported for 2025");
    expect(none.details.filter((d) => d.value === "No clear number")).toHaveLength(7);
    expect(none.cautions.join(" ")).toContain("Do not read it as zero");
    const zero = read(with_({ 1: [0, 5000, 0, 12] })).card!;
    expect(zero.headline).toBe("0 transit trips in 2025");
    expect(JSON.stringify(zero)).not.toMatch(/Cost per trip|Infinity/);
    expect(zero.cautions.join(" ")).toMatch(/The 0 is what the file says\. Trips changed a lot/);
  });

  it("points out a jump, the federal marks and reports added up", () => {
    const said = (over: Record<number, StoredTransit[number]>) =>
      read(with_(over)).card!.cautions.join(" ");
    expect(said({ 2: [null, null, 411_523] })).not.toContain("changed a lot");
    expect(said({ 2: [null, null, 411_522] })).toContain("Trips changed a lot from 2024");
    expect(said({ 4: ["fares", "hours", "trips 2023"] })).toContain(
      "questionable: fares, hours of service, trips in 2023.",
    );
    expect(said({ 5: ["cost"] })).toContain(
      "marks these numbers, or a part of them, as waived: cost.",
    );
    expect(said({ 6: 11 })).toContain("in the federal database 11 times. We added the reports up");
  });

  it("says why there is no card, and never that a place has no transit", () => {
    expect(read(null).card).toBeNull();
    expect(read(null).section.checked).toMatch(/^Not matched\..*may run transit here\.$/);
  });
});

describe("electric utility", () => {
  const place = { id: "1", name: "Elm", gov_type: "municipal", state: "OH" };
  type Numbers = StoredElectric[2];
  const FULL: Numbers = [3270, 168_839, 14_633_000, 2577, 31_966, 4_216_000, 75.5];
  const read = (numbers: Numbers | null, form: StoredElectric[1] = 0) =>
    NUMBER_DATASETS.find((d) => d.id === "electric")!.read([], place, {
      electric: {
        source: "eia_861",
        source_url: "https://example.gov/eia",
        year: 2025,
        fetched_at: "2026-12-24T00:39:00Z",
        sha256: "0",
        governments: numbers ? { "1": ["City of Elm - (OH)", form, numbers] } : {},
      },
    });

  it("shows customers, the average home bill, prices and time without power", () => {
    const { card, section } = read(FULL);
    expect(card).toMatchObject({ headline: "3,270 electricity customers in 2025", period: "2025" });
    expect(card!.details.map((d) => d.value)).toEqual([
      "City of Elm - (OH)",
      "3,270",
      "2,577",
      "$136.33",
      "13.19",
      "8.67",
      "168,839",
      "$14,633,000",
      "76",
    ]);
    expect(card!.citation).toContain(
      "City of Elm - (OH) (Elm, Ohio) had 3,270 customers and an average home bill of $136.33 a month in 2025",
    );
    expect(card!.citation).toContain("EIA-861, 2025 (October 2026), https://www.eia.gov/");
    expect(section.rows[0]).toMatchObject({ home_bill_usd_month: 136.33, short_form: "no" });
  });

  it("gives a small utility no home bill, and says why", () => {
    const { card, section } = read([80, 652, 456_300, null, null, null, null], 1);
    expect(card!.details.map((d) => d.label)).toEqual([
      "Utility",
      "Customers",
      "Average price for all customers, cents per kilowatt-hour",
      "Power sold, megawatt-hours",
      "Paid for power by all customers",
    ]);
    expect(card!.cautions.join(" ")).toMatch(/short form/);
    expect(section.rows[0]).toMatchObject({ home_customers: null, all_cents_per_kwh: 69.98 });
  });

  it("gives no price where another company bills for delivery", () => {
    const { card, section } = read(FULL, 2);
    expect(JSON.stringify(card!.details)).not.toContain("price for all customers");
    expect(card!.cautions.join(" ")).toContain("not their whole bill");
    expect(section.rows[0]!.all_cents_per_kwh).toBeNull();
  });

  it("points out a price that is hard to believe, and never rounds a minute to none", () => {
    const low = read([504, 73_948, 1_063_000, null, null, null, null], 1).card!;
    expect(low.cautions.join(" ")).toContain("unusually low");
    const minutes = (m: number) =>
      read([...FULL.slice(0, 6), m]).card!.details.find((d) => /^Minutes/.test(d.label))!.value;
    expect([minutes(0.117), minutes(0), minutes(1)]).toEqual(["Less than 1", "0", "1"]);
  });

  it("gives no average bill for a handful of homes", () => {
    const { card } = read([1608, 9000, 700_000, 73, 100, 40_000, null]);
    expect(card!.details.find((d) => d.label === "Homes among them")!.value).toBe("73");
    expect(JSON.stringify(card)).not.toMatch(/home bill/);
  });

  it("tells a zero from a missing number, and never says a place has no power", () => {
    const zero = read([0, 0, 0, 0, 0, 0, 110.9]).card!;
    expect(zero.headline).toBe("0 electricity customers in the file");
    expect(zero.cautions.join(" ")).toContain("other companies sell the power");
    const none = read([null, null, null, null, null, null, null], 1).card!;
    expect(none.headline).toBe("No numbers reported for 2025");
    expect(none.details.map((d) => d.value).slice(1)).toEqual(Array(3).fill("Not reported"));
    expect(none.citation).toContain("gave no numbers for 2025");
    expect(none.cautions.join(" ")).toContain("Missing is not zero");
    expect(read(FULL).card!.cautions.join(" ")).toMatch(
      /worked out from the utility's yearly totals.*own report. It counts major storms/,
    );
    expect(read(null).card).toBeNull();
    expect(read(null).section.checked).toMatch(/^Not matched\. We did not match .*Many places/);
  });
});

describe("public libraries", () => {
  const FULL: StoredLibrary = [
    "ELM PUBLIC LIBRARY",
    "2023-07-01",
    "2024-06-30",
    [1, 2, 1],
    0,
    [28350, 41000, 900, 5200, 7800, 412000, 398000, 14100],
  ];
  const place = { id: "1", name: "Elm", gov_type: "municipal", state: "OH" };
  const read = (libraries: StoredLibrary[], p = place) =>
    NUMBER_DATASETS.find((d) => d.id === "libraries")!.read([], p, {
      libraries: {
        source: "imls_pls",
        source_url: "https://example.gov/pls",
        year: "2024",
        fetched_at: "2026-12-24T00:39:00Z",
        files: [],
        governments: { "1": libraries },
      },
    });
  const with_ = (more: Record<number, StoredLibrary[5][number]>): StoredLibrary =>
    [...FULL.slice(0, 5), FULL[5].map((v, i) => more[i] ?? v)] as StoredLibrary;

  it("shows what the library reported, for its own year", () => {
    const card = read([FULL]).card!;
    expect(card).toMatchObject({
      basis: "reported",
      headline: "28,350 library visits",
      period: "Jul 1, 2023 to Jun 30, 2024",
    });
    expect(card.details.map((d) => d.value)).toEqual([
      "ELM PUBLIC LIBRARY",
      "1 main library, 2 branches, 1 bookmobile",
      "28,350",
      "41,000",
      "900",
      "5,200",
      "7,800",
      "$412,000",
      "$398,000",
    ]);
    expect(card.citation).toContain(
      "ELM PUBLIC LIBRARY (Elm, Ohio) reported 28,350 visits, 41,000 physical items lent, $412,000 to run the library",
    );
    expect(card.cautions.join(" ")).toContain("Its service area holds 14,100 people");
  });

  it("never shows the survey's own estimate, or a missing number as zero", () => {
    const { card, section } = read([with_({ 0: "estimated", 1: "missing" })]);
    expect(card!.headline).toBe("$412,000 to run the library");
    expect(card!.details[2]!.value).toBe("Not reported");
    expect(section.rows[0]).toMatchObject({ visits: null, visits_estimated: null });
    expect(card!.cautions.join(" ")).toContain("We do not show those");
    const closed = read([with_({ 0: "closed", 1: "closed", 5: "closed" })]).card!;
    expect(closed.headline).toBe("No numbers reported");
    expect(closed.cautions.join(" ")).toContain('marks this library "temporarily closed"');
    expect(closed.citation).toContain("gave no numbers for visits, lending or spending");
  });

  it("does not headline a zero, and says what it can mean", () => {
    const card = read([with_({ 0: "missing", 1: 0 })]).card!;
    expect(card.headline).toBe("$412,000 to run the library");
    expect(card.details[3]!.value).toBe("0");
    expect(card.citation).not.toContain("0 physical items");
    expect(card.cautions.join(" ")).toContain("counts it as an answer, not as a blank");
    const none = [...FULL] as StoredLibrary;
    none[3] = null;
    expect(read([none]).section.rows[0]).toMatchObject({ main_libraries: null, branches: null });
  });

  it("says when the library estimated its visits itself", () => {
    const guess = [...FULL] as StoredLibrary;
    guess[4] = 1;
    const card = read([guess]).card!;
    expect(card.headline).toBe("About 28,350 library visits");
    expect(card.cautions.join(" ")).toContain("typical weeks");
  });

  it("adds several libraries up, and leaves a total out when one part is missing", () => {
    const { card, section } = read([FULL, with_({ 1: "missing" })]);
    expect(card!.headline).toBe("56,700 library visits");
    expect(card!.cautions[0]).toContain("2 libraries added up");
    // They can serve the same people: no sum of service areas.
    expect(section.rows[0]!.service_area_population).toBeNull();
    expect(card!.cautions.join(" ")).toContain("Their service areas can differ from this place");
    expect(card!.cautions.join(" ")).not.toContain("by the survey");
    expect(section.rows[0]).toMatchObject({ physical_items_lent: null, branches: 4 });
  });

  it("does not say there is no library where we matched none", () => {
    const { card, section } = read([FULL], { ...place, id: "2" });
    expect(card).toBeNull();
    expect(section.checked).toContain("there may still be one here");
  });
});
