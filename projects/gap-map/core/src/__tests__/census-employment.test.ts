import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  CENSUS_EMPLOYMENT_DISCLAIMER,
  CENSUS_EMPLOYMENT_SOURCES,
  CENSUS_EMPLOYMENT_SOURCE_IDS,
  EMPLOYMENT_FLAGS,
  EMPLOYMENT_FUNCTIONS,
  EmploymentInputError,
  TOTAL_FUNCTION_CODE,
  buildEmploymentRows,
  censusEmploymentStatus,
  employmentFlagKind,
  employmentFlagKindSql,
  explainEmploymentJoin,
  isCensusEmploymentSource,
  isEmploymentFlag,
  parseEmploymentData,
  parseEmploymentIds,
  upsertCensusEmployment,
  validateEmploymentRow,
  type EmploymentFlag,
  type EmploymentRow,
} from "../census-employment.js";
import { SOURCES, isSourceId } from "../sources.js";
import { migratedD1 } from "./sqlite-d1.js";

const readText = readFileSync as unknown as (path: URL, encoding: "utf8") => string;
const fixture = (name: string) =>
  readText(new URL(`./fixtures/census-employment/${name}`, import.meta.url), "utf8");

/** A 22empst.txt record (80 characters): unit id, item code, then value/flag pairs, new id. */
function dataLine(
  unitId: string,
  fn: string,
  values: [number, string, number, string, number, string, number, string],
  pid6: string,
): string {
  const [fte, ftef, ftp, ftpf, pte, ptef, ptp, ptpf] = values;
  return (
    unitId +
    "   " +
    fn +
    String(fte).padStart(10) +
    " " +
    ftef +
    String(ftp).padStart(12) +
    " " +
    ftpf +
    String(pte).padStart(10) +
    " " +
    ptef +
    String(ptp).padStart(12) +
    " " +
    ptpf +
    "  " +
    pid6 +
    "\r"
  );
}

/** A 22empid.txt record (213 characters): unit id, name (64), ..., new id at 208-213. */
function idLine(unitId: string, name: string, pid6: string): string {
  return (unitId + name.padEnd(64) + "3").padEnd(207) + pid6 + "\r";
}

const AUTAUGA = "01100100100000"; // county
const CITY = "01203700300000"; // municipal
const TWP = "35300801000000"; // township
const STATE = "01000000000000"; // state: not kept
const DISTRICT = "01400100100100"; // special district: not kept

describe("parseEmploymentIds", () => {
  it("keeps counties, cities and townships with name and new unit id", () => {
    const ids = parseEmploymentIds(
      [
        idLine(STATE, "Alabama", "226085"),
        idLine(AUTAUGA, "Autauga", "100001"),
        idLine(CITY, "Birmingham", "225038"),
        idLine(DISTRICT, "Some District", "300000"),
        "",
      ].join("\n"),
    );
    expect([...ids.keys()]).toEqual([AUTAUGA, CITY]);
    expect(ids.get(CITY)).toEqual({ unitId: CITY, name: "Birmingham", pid6: "225038" });
  });

  it("throws on a kept unit with a malformed new id or listed twice", () => {
    expect(() => parseEmploymentIds(idLine(AUTAUGA, "Autauga", "10000"))).toThrow(/malformed/);
    expect(() =>
      parseEmploymentIds(
        [idLine(AUTAUGA, "Autauga", "100001"), idLine(AUTAUGA, "Autauga", "100001")].join("\n"),
      ),
    ).toThrow(/listed twice/);
  });
});

describe("parseEmploymentData", () => {
  it("reads values and flags at the tech-doc positions, a blank flag as null, types 1-3 only", () => {
    const recs = parseEmploymentData(
      [
        dataLine(STATE, "000", [1, "R", 2, "R", 3, "R", 4, "R"], "226085"),
        dataLine(AUTAUGA, "000", [232, " ", 730558, " ", 5, "G", 7393, "X"], "100001"),
        dataLine(DISTRICT, "091", [1, "R", 2, "R", 3, "R", 4, "R"], "300000"),
      ].join("\n"),
    );
    expect(recs).toEqual([
      {
        unitId: AUTAUGA,
        pid6: "100001",
        functionCode: "000",
        values: { ft_employees: 232, ft_payroll: 730558, pt_employees: 5, pt_payroll: 7393 },
        flags: { ft_employees: null, ft_payroll: null, pt_employees: "G", pt_payroll: "X" },
      },
    ]);
  });

  it("throws rather than load a wrong number", () => {
    const ok = dataLine(AUTAUGA, "000", [1, "R", 2, "R", 3, "R", 4, "R"], "100001");
    expect(() => parseEmploymentData(ok.replace(" R", " W"))).toThrow(
      /unknown ft_employees flag W/,
    );
    expect(() =>
      parseEmploymentData(dataLine(AUTAUGA, "999", [1, "R", 2, "R", 3, "R", 4, "R"], "100001")),
    ).toThrow(/unknown function code 999/);
    expect(() => parseEmploymentData(ok.replace("         1 R", "        -1 R"))).toThrow(
      /whole number/,
    );
    expect(() => parseEmploymentData(ok.slice(0, 70))).toThrow(/80 characters/);
    expect(() => parseEmploymentData(`${ok}\n${ok}`)).toThrow(/duplicate function 000/);
  });
});

describe("buildEmploymentRows", () => {
  const ids = parseEmploymentIds(idLine(AUTAUGA, "Autauga", "100001"));

  it("refuses data whose unit is missing from the id file or whose new id disagrees", () => {
    const other = parseEmploymentData(
      dataLine(CITY, "000", [1, "R", 2, "R", 3, "R", 4, "R"], "225038"),
    );
    expect(() => buildEmploymentRows(ids, other)).toThrow(/no id record/);
    const wrongPid = parseEmploymentData(
      dataLine(AUTAUGA, "000", [1, "R", 2, "R", 3, "R", 4, "R"], "100002"),
    );
    expect(() => buildEmploymentRows(ids, wrongPid)).toThrow(/100002 in the data, 100001/);
  });

  it("shapes real Census records exactly as an independent parse of the raw lines", () => {
    // Every record of 7 units cut from the real 22empst.txt / 22empid.txt (a county with blank
    // flags, cities, townships, P, Q, X and G flags), plus a state and a special district that
    // must be dropped. expected-2022.json was written by a separate Python parse of the same
    // lines at the tech-doc positions, not by this parser.
    const rows = buildEmploymentRows(
      parseEmploymentIds(fixture("22empid.txt")),
      parseEmploymentData(fixture("22empst.txt")),
    );
    const expected = JSON.parse(fixture("expected-2022.json")) as EmploymentRow[];
    expect(rows).toEqual(expected);
    expect(new Set(rows.map((r) => r.unit_type))).toEqual(
      new Set(["county", "municipal", "township"]),
    );
    for (const r of rows) expect(validateEmploymentRow(r)).toEqual(r);
  });
});

describe("EMPLOYMENT_FLAGS", () => {
  it("maps every tech-doc 2.4 flag: 2.4.1 reported, 2.4.2 imputed, and nothing else", () => {
    const of = (kind: string) =>
      Object.keys(EMPLOYMENT_FLAGS)
        .filter((f) => EMPLOYMENT_FLAGS[f as EmploymentFlag].kind === kind)
        .sort();
    expect(of("reported")).toEqual(["C", "K", "R", "T", "U", "V", "Z"]);
    expect(of("imputed")).toEqual(["A", "B", "D", "G", "J", "P", "Q", "X"]);
    expect(Object.keys(EMPLOYMENT_FLAGS)).toHaveLength(15);
  });

  it("covers every flag counted in the real 2022 file (types 1-3), with blank as unflagged", () => {
    // A letter not in EMPLOYMENT_FLAGS in a future file is refused at parse time
    // (parseEmploymentData: "unknown ... flag"), so it can never be loaded unmapped.
    // ft_employees flags across all 250,052 county, city and township rows of 22empst.txt
    // (counted 2026-12-03); the other three flag columns use the same letters.
    const seen: Record<string, number> = {
      R: 123298,
      G: 66722,
      C: 44257,
      T: 10639,
      " ": 2209,
      Q: 1963,
      X: 920,
      P: 38,
      V: 3,
      B: 2,
      D: 1,
    };
    expect(Object.values(seen).reduce((a, b) => a + b, 0)).toBe(250052);
    for (const flag of Object.keys(seen)) {
      if (flag === " ") expect(employmentFlagKind(null)).toBe("unflagged");
      else expect(isEmploymentFlag(flag)).toBe(true);
    }
    expect(employmentFlagKind("R")).toBe("reported");
    expect(employmentFlagKind("G")).toBe("imputed");
  });

  it("classifies identically in SQL (employmentFlagKindSql) and in code", async () => {
    const { db } = await migratedD1();
    for (const flag of [...Object.keys(EMPLOYMENT_FLAGS), null] as (EmploymentFlag | null)[]) {
      const got = await db
        .prepare(`SELECT ${employmentFlagKindSql("f")} kind FROM (SELECT ? f)`)
        .bind(flag)
        .first<{ kind: string }>();
      expect([flag, got?.kind]).toEqual([flag, employmentFlagKind(flag)]);
    }
  });
});

describe("EMPLOYMENT_FUNCTIONS", () => {
  it("lists the 33 tech-doc 2.3 item codes, the unit total among them", () => {
    const codes = Object.keys(EMPLOYMENT_FUNCTIONS);
    expect(codes).toHaveLength(33);
    expect(codes).toContain(TOTAL_FUNCTION_CODE);
    for (const c of codes) expect(c).toMatch(/^\d{3}$/);
  });
});

describe("validateEmploymentRow", () => {
  const good: EmploymentRow = {
    unit_id: AUTAUGA,
    pid6: "100001",
    unit_type: "county",
    name: "Autauga",
    function_code: "000",
    ft_employees: 1,
    ft_employees_flag: "R",
    ft_payroll: 2,
    ft_payroll_flag: null,
    pt_employees: 3,
    pt_employees_flag: "G",
    pt_payroll: 4,
    pt_payroll_flag: "X",
  };

  it("accepts a well-formed row unchanged", () => {
    expect(validateEmploymentRow(good)).toEqual(good);
  });

  it("rejects ids, types, codes, values and flags that do not fit", () => {
    const bad: [Partial<Record<keyof EmploymentRow, unknown>>, RegExp][] = [
      [{ unit_id: "01000000000000" }, /type 1-3/],
      [{ unit_id: "0110010010000" }, /14 digits/],
      [{ unit_type: "municipal" }, /unit_type must be county/],
      [{ pid6: "10001" }, /pid6/],
      [{ name: " " }, /name/],
      [{ function_code: "999" }, /function_code/],
      [{ ft_payroll: -1 }, /ft_payroll must be a whole number/],
      [{ ft_payroll: 1.5 }, /ft_payroll must be a whole number/],
      [{ pt_employees: "3" }, /pt_employees must be a whole number/],
      [{ ft_employees_flag: "W" }, /ft_employees_flag/],
      [{ ft_employees_flag: "" }, /ft_employees_flag/],
      [{ pt_payroll_flag: undefined }, /pt_payroll_flag/],
    ];
    for (const [patch, msg] of bad) {
      expect(() => validateEmploymentRow({ ...good, ...patch })).toThrow(msg);
    }
    expect(() => validateEmploymentRow(null)).toThrow(EmploymentInputError);
  });
});

describe("explainEmploymentJoin", () => {
  it("joins only on id = PID6 and census_gid = unit id, with a reason for every other unit", () => {
    const report = explainEmploymentJoin(
      [
        { unit_id: AUTAUGA, pid6: "100001" },
        { unit_id: AUTAUGA, pid6: "100001" }, // a second function row of the same unit
        { unit_id: CITY, pid6: "225038" },
        { unit_id: TWP, pid6: "110295" },
        { unit_id: "22200800310000", pid6: "212032" },
      ],
      [
        { id: "100001", census_gid: AUTAUGA },
        { id: "225038", census_gid: "01300100100000" }, // same PID6, other legacy id
        { id: "999999", census_gid: TWP }, // same legacy id, other PID6
      ],
    );
    expect(report.units).toBe(4);
    expect(report.joined).toBe(1);
    expect(report.unjoined).toEqual([
      {
        unit_id: CITY,
        pid6: "225038",
        reason: "pid6_has_other_census_gid",
        detail: "01300100100000",
      },
      { unit_id: "22200800310000", pid6: "212032", reason: "not_in_directory", detail: null },
      { unit_id: TWP, pid6: "110295", reason: "census_gid_on_other_government", detail: "999999" },
    ]);
  });
});

describe("upsertCensusEmployment + censusEmploymentStatus (real SQLite)", () => {
  async function seeded() {
    const { db, sqlite } = await migratedD1();
    sqlite
      .prepare(
        `INSERT INTO source_snapshots (id, source, source_url, r2_key, sha256, bytes, fetched_at)
         VALUES (1, 'census_gus', 'x', 'k1', 's', 1, '2026-10-01'),
                (2, 'census_employment_2022', 'y', 'k2', 't', 2, '2026-12-03')`,
      )
      .all();
    const gov = sqlite.prepare(
      `INSERT INTO governments (id, census_gid, name, gov_type, state, fips_state, population,
         is_active, snapshot_id, updated_at)
       VALUES (?, ?, ?, ?, 'AL', '01', ?, ?, 1, '2026-10-01')`,
    );
    gov.all("100001", AUTAUGA, "AUTAUGA COUNTY", "county", 60000, 1);
    // Same PID6 as the city's rows but another legacy id: must not join.
    gov.all("225038", "01300100100000", "BIRMINGHAM", "municipal", 200000, 1);
    gov.all("110295", TWP, "ESTHERVILLE", "township", 1000, 0); // joins, but inactive
    gov.all("999999", null, "NO EMPLOYMENT CITY", "municipal", 40000, 1);
    return { db, sqlite };
  }
  const r = (
    unit_id: string,
    pid6: string,
    unit_type: EmploymentRow["unit_type"],
    function_code: EmploymentRow["function_code"],
    flags: [EmploymentFlag | null, EmploymentFlag | null],
    ft_employees = 10,
  ): EmploymentRow => ({
    unit_id,
    pid6,
    unit_type,
    name: unit_id,
    function_code,
    ft_employees,
    ft_employees_flag: flags[0],
    ft_payroll: 1000,
    ft_payroll_flag: flags[1],
    pt_employees: 1,
    pt_employees_flag: flags[0],
    pt_payroll: 100,
    pt_payroll_flag: flags[1],
  });

  it("joins only when both ids match, replaces on re-post, and reports join and flag shares", async () => {
    const { db, sqlite } = await seeded();
    const rows = [
      r(AUTAUGA, "100001", "county", "000", ["R", "R"]),
      r(AUTAUGA, "100001", "county", "044", ["R", "C"]),
      r(CITY, "225038", "municipal", "000", ["G", "X"]),
      r(TWP, "110295", "township", "000", [null, null]),
      r(TWP, "110295", "township", "023", ["Q", "Q"]),
    ];
    expect(await upsertCensusEmployment(db, 2, rows)).toEqual({ upserted: 5, joined: 4 });
    const again = await upsertCensusEmployment(db, 2, [
      r(AUTAUGA, "100001", "county", "000", ["R", "T"], 99),
    ]);
    expect(again).toEqual({ upserted: 1, joined: 1 });
    const stored = sqlite
      .prepare(
        `SELECT unit_id, function_code, government_id, ft_employees, ft_payroll_flag
         FROM src_census_employment ORDER BY unit_id, function_code`,
      )
      .all();
    expect(stored).toEqual([
      {
        unit_id: AUTAUGA,
        function_code: "000",
        government_id: "100001",
        ft_employees: 99,
        ft_payroll_flag: "T",
      },
      {
        unit_id: AUTAUGA,
        function_code: "044",
        government_id: "100001",
        ft_employees: 10,
        ft_payroll_flag: "C",
      },
      {
        unit_id: CITY,
        function_code: "000",
        government_id: null,
        ft_employees: 10,
        ft_payroll_flag: "X",
      },
      {
        unit_id: TWP,
        function_code: "000",
        government_id: "110295",
        ft_employees: 10,
        ft_payroll_flag: null,
      },
      {
        unit_id: TWP,
        function_code: "023",
        government_id: "110295",
        ft_employees: 10,
        ft_payroll_flag: "Q",
      },
    ]);

    const status = await censusEmploymentStatus(db);
    expect(status.disclaimer).toEqual(CENSUS_EMPLOYMENT_DISCLAIMER);
    expect(status.snapshots).toHaveLength(1);
    expect(status.snapshots[0]).toMatchObject({
      source: "census_employment_2022",
      year: 2022,
      id: 2,
      rows: 5,
      units: 3,
      joined_units: 2,
      unjoined_units: 1,
      function_codes: 3,
    });
    // Only 000 rows count: Autauga R/T, city G/X, township blank.
    expect(status.snapshots[0]!.total_row_flags[0]).toEqual({
      value: "ft_employees",
      rows: 3,
      reported: 1,
      imputed: 1,
      unflagged: 1,
      reported_pct: 33.3,
      imputed_pct: 33.3,
    });
    expect(status.snapshots[0]!.total_row_flags[1]).toMatchObject({
      value: "ft_payroll",
      reported: 1,
      imputed: 1,
      unflagged: 1,
    });
    // Active governments only: Autauga joins; Birmingham and 999999 do not; the township is
    // inactive.
    expect(status.coverage).toEqual([
      { gov_type: "all", governments: 3, with_employment: 1, pct: 33.3, pop_pct: 20 },
      { gov_type: "county", governments: 1, with_employment: 1, pct: 100, pop_pct: 100 },
      { gov_type: "municipal", governments: 2, with_employment: 0, pct: 0, pop_pct: 0 },
    ]);
  });

  it("refuses a snapshot of another source, an unknown snapshot and duplicate keys", async () => {
    const { db } = await seeded();
    const row = r(AUTAUGA, "100001", "county", "000", ["R", "R"]);
    await expect(upsertCensusEmployment(db, 1, [row])).rejects.toThrow(/census_gus, not one of/);
    await expect(upsertCensusEmployment(db, 7, [row])).rejects.toThrow(/unknown snapshot 7/);
    await expect(upsertCensusEmployment(db, 2, [row, row])).rejects.toThrow(/duplicate/);
    await expect(
      upsertCensusEmployment(db, 2, [row, { ...row, function_code: "044", pid6: "100002" }]),
    ).rejects.toThrow(/disagree on pid6/);
    expect(await upsertCensusEmployment(db, 2, [])).toEqual({ upserted: 0, joined: 0 });
  });

  it("writes more rows than fit in one statement", async () => {
    const { db, sqlite } = await seeded();
    const codes = Object.keys(EMPLOYMENT_FUNCTIONS) as EmploymentRow["function_code"][];
    const rows = codes.map((c) => r(AUTAUGA, "100001", "county", c, ["R", "R"]));
    expect(await upsertCensusEmployment(db, 2, rows)).toEqual({ upserted: 33, joined: 33 });
    expect(sqlite.prepare(`SELECT COUNT(*) n FROM src_census_employment`).all()).toEqual([
      { n: 33 },
    ]);
  });

  it("reports an empty status before any load", async () => {
    const { db } = await seeded();
    expect(await censusEmploymentStatus(db)).toMatchObject({ snapshots: [], coverage: [] });
  });

  it("migration 0029 adds one table and changes no existing table", async () => {
    const before = await migratedD1({ through: "0028_epa_water_systems.sql" });
    const after = await migratedD1({ through: "0029_census_employment.sql" });
    const schema = (s: typeof before) =>
      s.sqlite
        .prepare(`SELECT name, sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY name`)
        .all();
    const old = schema(before);
    const now = schema(after);
    expect(now.filter((t) => !old.some((o) => o.name === t.name)).map((t) => t.name)).toEqual([
      "idx_src_census_employment_government",
      "src_census_employment",
    ]);
    for (const t of old) expect(now).toContainEqual(t);
  });
});

describe("CENSUS_EMPLOYMENT_SOURCES registry", () => {
  it("names every census_employment_* source in SOURCES and nothing else", () => {
    const inSources = Object.keys(SOURCES).filter((id) => id.startsWith("census_employment_"));
    expect([...CENSUS_EMPLOYMENT_SOURCE_IDS].sort()).toEqual(inSources.sort());
    expect(CENSUS_EMPLOYMENT_SOURCE_IDS).toEqual(["census_employment_2022"]);
    for (const id of CENSUS_EMPLOYMENT_SOURCE_IDS) {
      expect(isSourceId(id)).toBe(true);
      expect(isCensusEmploymentSource(id)).toBe(true);
      const { year, files } = CENSUS_EMPLOYMENT_SOURCES[id];
      expect(id).toBe(`census_employment_${year}`);
      expect(SOURCES[id].url).toMatch(
        new RegExp(`^https://www2\\.census\\.gov/programs-surveys/apes/datasets/${year}/`),
      );
      const yy = String(year).slice(2);
      expect(files).toEqual({ data: `${yy}empst.txt`, ids: `${yy}empid.txt` });
    }
    expect(isCensusEmploymentSource("census_finance_2022")).toBe(false);
    expect(isCensusEmploymentSource("toString")).toBe(false);
  });
});

describe("provenance and the Census disclaimer", () => {
  it("docs/data-card.md quotes every statement of the Census disclaimer verbatim", () => {
    const card = readText(new URL("../../../../../docs/data-card.md", import.meta.url), "utf8")
      .replace(/^>\s?(-\s)?/gm, "") // blockquote and list markers
      .replace(/\s+/g, " ");
    for (const statement of CENSUS_EMPLOYMENT_DISCLAIMER) expect(card).toContain(statement);
  });
});
