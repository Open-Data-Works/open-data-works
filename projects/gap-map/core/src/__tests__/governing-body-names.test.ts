import { describe, expect, it } from "vitest";
import {
  GOVERNING_NAME_EXCLUDES,
  GOVERNING_NAME_INCLUDES,
  MAX_LIKE_PATTERN_BYTES,
  governingBodySql,
  isGoverningBodyName,
  likeMatches,
  orAll,
  normalizedBodyName,
  normalizedNameSql,
} from "../governing-body-names.js";
import { migratedD1 } from "./sqlite-d1.js";

// Body names as the meetings index stores them (production, 2026-12-20).
const GOVERNING = [
  "City Council",
  "Town Council",
  "Village Council",
  "Borough Council",
  "Township Council",
  "Common Council",
  "Council",
  "Council Meeting",
  "Regular Council Meetings",
  "Special Council Meeting",
  "Pre-Council Meeting",
  "Council Work Session",
  "City Council Work Session",
  "City Council Workshop",
  "Council of the Whole",
  "Council of the County of Maui",
  "Metropolitan Council",
  "Parish Council",
  "Mayor & Council",
  "Mayor and Council",
  "Mayor/Council",
  "Board of Supervisors",
  "Board of Commissioners",
  "Board of County Commissioners",
  "County Commission",
  "City Commission",
  "Town Commission",
  "Commission",
  "Commissioners",
  "Commissioners Court",
  "Commissioners' Court",
  "Commissioner's Court",
  "Board of Trustees",
  "Board of Trustee",
  "Village Board of Trustees",
  "Olmsted Township Trustees",
  "Trustees",
  "Village Board",
  "Town Board",
  "Township Board",
  "County Board",
  "DuPage County Board",
  "Board of Selectmen",
  "Board of Selectman",
  "Select Board",
  "Selectboard",
  "Board of Aldermen",
  "Board of Alderman",
  "Board of Mayor & Aldermen",
  "Board of Mayor & Commissioners",
  "Fiscal Court",
  "Quorum Court",
  "Police Jury Meetings",
  "County Legislature",
  "Township Committee",
  "Committee of the Whole",
  "Tallmadge City Council Committee of Whole Meeting (2013-2019)",
  "Tallmadge City Council Regular Business Meeting (2013-2019)",
  "Future Agenda Items City Council",
  "Assembly",
  "  City   Council ",
  "city council",
  // Place names that hold an exclude word (review, 2026-12-20).
  "Rockport City Council",
  "Port Arthur City Council",
  "Davenport City Council",
  "Park City Council",
  "Oak Park Village Board",
  "Highland Park City Council",
  "Clearwater City Council",
  "Watertown Town Council",
  "Bridgewater Township Council",
  "Firestone Board of Trustees",
  "Schoolcraft County Board",
  "Healthville Town Council",
  "Orland Park Board of Trustees",
  "Lone Tree City Council",
  "Water Valley Board of Aldermen",
  // Whitespace and punctuation both readers fold.
  "City\u00a0Council",
  "City\tCouncil",
  "City Council (Regular)",
  "City-Council",
  "Mayor & Council",
  // Variants the 2026-12-20 review of governments with no recognized governing body found.
  "City Council/Public Financing Authority",
  "City Council - Successor Agency - Housing Authority",
  "City Council and Housing Authority",
  "City Council / Planning Agency",
  "City Council and Public Works Authority",
  "Board of Trustees and Fraser Housing Authority",
  "Trustees/Planning",
  "ASSEMBLY REGULAR MEETING",
  "ASSEMBLY SPECIAL MEETING",
  "ASSEMBLY WORK SESSION",
  "Burgess & Commissioners",
  "Board of Warden and Burgesses",
  "Board of Town Commissioners",
  "Legislative Council",
  "Commissioner Court",
  "County Commissioner",
  "County Commissioner & Board of Adjustment",
  "Commissioners Regular Meeting",
  "Commissioner Meetings",
  "Commissioner Board",
  "BCC Tuesday Hearing",
  "BOCC Packets",
  "_Board of Commissioners",
  "Board",
  "Full Board",
  "Regular Board",
  "Board of a Whole",
  "Board Meeting Agendas & Minutes",
  "Regular Session Board Meetings",
  "Board of Directors",
  "Governing Board",
  "Board of Managers",
  "City of Canyon Commission Meetings",
  "COMMISSION AGENDAS & MINUTES",
  "Grant County Court",
  "Voting Session",
  "Business Meetings",
  "Selectboard / Board of Health",
];

const NOT_GOVERNING = [
  null,
  "",
  "   ",
  "Planning Commission",
  "Planning Board",
  "Zoning Board of Appeals",
  "Municipal Court",
  "Cultural Council",
  "Council on Aging",
  "Council On Aging",
  "Environmental Advisory Council",
  "Youth Council",
  "YOUTH COUNCIL",
  "Arts Council",
  "Economic Development Council",
  "Northern Middlesex Council of Governments",
  "City Council Finance Committee",
  "City Council - Public Safety Committee",
  "Town Council: Finance Committee",
  "Town Council Rules of Procedure Subcommittee",
  "Land Information Council",
  "Criminal Justice Coordinating Council",
  "Library Board of Trustees",
  "Board of Library Trustees",
  "Cemetery Board of Trustees",
  "Police Pension Board",
  "Trustees of the Trust Funds",
  "Board of Police Commissioners",
  "Board of Fire Commissioners",
  "Housing Authority Board of Commissioners",
  "Soil and Water Conservation District Board of Supervisors",
  "Supervisors of the Checklist",
  "County Board of Health",
  "Board of Elections",
  "Village Board of Zoning Appeals",
  "Town Board of Assessment Review",
  "Tippecanoe County Board of Finance",
  "City Commission on the Status of Women",
  "Regular HRB Meetings (held the third Monday of each month at 6:00 pm in Council Chambers)",
  "Town Meeting",
  "Convention and Visitor Bureau Board",
  "Port Commission",
  "Park District Board of Commissioners",
  "Park Board",
  "Water Board",
  "Waterworks Board of Trustees",
  "Wastewater Board of Trustees",
  "Tree Board",
  "Park Commission",
  "Board of Water Commissioners",
  "School Board of Trustees",
  "Fire District Board of Trustees",
  "Northern Middlesex Council of Government (NMCOG)",
  // Names a broader shape must still refuse.
  "Planning Board Meeting",
  "School Board Meeting",
  "County Fair Board",
  "City Court Calendar",
  "Housing Authority Board of Commissioners",
  "Planning Commission and City Council Joint Subcommittee",
  "Redevelopment Authority",
  "Airport Board",
  "Library Board of Directors",
  "Parking Authority",
  "Tax Abatement",
  "Zoning Hearing Board",
  "Board of Health",
  "Board of Adjustment",
  "Zoning Administrator",
  "Trustees of the Governor Stoughton Trust",
  "Trustees of Public Funds",
  "Trustees of Soldiers' Memorials",
  "Plan Commission Meeting",
  "Traffic Commission Agendas and Minutes",
  "Shade Tree Commission Agenda",
  "Town of Riverview - Mountain Ambulance Service Commission",
  "Town of East Windsor Charter Revision Commission",
  "Lincoln Apartments, LLC Board of Managers",
  "County Court at Law",
  "County Court at Law No. 2",
  "Board of Trustees of the Development Authority",
  "Trustees Housing Authority",
];

describe("isGoverningBodyName", () => {
  it.each(GOVERNING)("reads %j as a governing body", (name) => {
    expect(isGoverningBodyName(name)).toBe(true);
  });
  it.each(NOT_GOVERNING)("does not read %j as a governing body", (name) => {
    expect(isGoverningBodyName(name)).toBe(false);
  });
});

describe("the registry", () => {
  const all = [
    ...GOVERNING_NAME_INCLUDES.map((s) => s.like),
    ...GOVERNING_NAME_EXCLUDES.flatMap((x) => [x.like, ...(x.unless ?? [])]),
  ];

  it("keeps every LIKE pattern within D1's 50-byte cap", () => {
    for (const p of all) {
      expect(new TextEncoder().encode(p).length, p).toBeLessThanOrEqual(MAX_LIKE_PATTERN_BYTES);
    }
  });

  it("is lower case, with no pattern listed twice and a note on each", () => {
    for (const p of all) expect(p).toBe(p.toLowerCase());
    const shapes = [...GOVERNING_NAME_INCLUDES, ...GOVERNING_NAME_EXCLUDES];
    expect(new Set(shapes.map((s) => s.like)).size).toBe(shapes.length);
    for (const s of shapes) expect(s.note.length).toBeGreaterThan(0);
  });

  it("lets an exclude's `unless` through only where an include matches it", () => {
    for (const x of GOVERNING_NAME_EXCLUDES) {
      for (const u of x.unless ?? []) {
        expect(
          GOVERNING_NAME_INCLUDES.some((i) => i.like === u),
          u,
        ).toBe(true);
      }
    }
  });
});

describe("likeMatches (SQLite LIKE)", () => {
  it("folds ASCII case, reads % and _, and matches the whole value", () => {
    expect(likeMatches("%council%", "CITY COUNCIL")).toBe(true);
    expect(likeMatches("council", "City Council")).toBe(false);
    expect(likeMatches("c_uncil", "Council")).toBe(true);
    expect(likeMatches("%a.b%", "axb")).toBe(false);
    expect(likeMatches("%ÉLU%", "élu")).toBe(false); // SQLite folds ASCII only
  });
  it("normalizes whitespace like the SQL", () => {
    expect(normalizedBodyName("\tCity \n Council  ")).toBe(" City Council ");
    expect(normalizedBodyName("Mayor & Council")).toBe(" Mayor Council ");
    expect(normalizedBodyName("City\u00a0Council")).toBe(" City Council ");
    expect(normalizedBodyName(" - ")).toBe("");
    expect(normalizedBodyName(`City${" ".repeat(40)}Council`)).toBe(" City  Council ");
  });
});

describe("governingBodySql", () => {
  it("agrees with isGoverningBodyName on SQLite (D1's LIKE)", async () => {
    const { sqlite } = await migratedD1();
    sqlite.exec("CREATE TABLE names (body TEXT)");
    const names = [
      ...GOVERNING,
      ...NOT_GOVERNING,
      "City\n\nCouncil",
      `City${" ".repeat(31)}Council`,
      `City${" ".repeat(40)}Council`,
      "Board of Fire Commissioners",
    ];
    for (const n of names) sqlite.prepare("INSERT INTO names (body) VALUES (?)").all(n);
    const rows = sqlite
      .prepare(
        `SELECT body, CASE WHEN ${governingBodySql("nb")} THEN 1 ELSE 0 END AS gov
         FROM (SELECT body, ${normalizedNameSql("body")} AS nb FROM names)`,
      )
      .all() as { body: string | null; gov: number }[];
    expect(rows).toHaveLength(names.length);
    for (const r of rows) expect(r.gov === 1, String(r.body)).toBe(isGoverningBodyName(r.body));
  });
});

/** Upper bound on SQLite's expression-tree depth: nesting plus the operators chained at each level. */
function exprDepth(sql: string): number {
  const walk = (i: number): [number, number] => {
    let ops = 0;
    let child = 0;
    while (i < sql.length && sql[i] !== ")") {
      if (sql[i] === "'") {
        i = sql.indexOf("'", i + 1) + 1;
      } else if (sql[i] === "(") {
        const [d, next] = walk(i + 1);
        child = Math.max(child, d);
        i = next + 1;
      } else {
        if (/^ (OR|AND) /.test(sql.slice(i, i + 5))) ops++;
        i++;
      }
    }
    return [child + ops + 1, i];
  };
  return walk(0)[0];
}

describe("governingBodySql depth", () => {
  it("stays under D1's expression-tree depth limit of 100 (a flat OR chain of the registry would not)", () => {
    const sql = governingBodySql("b.nb");
    expect(exprDepth(sql)).toBeLessThan(60);
    const flat = GOVERNING_NAME_INCLUDES.map((s) => `b.nb LIKE '${s.like}'`).join(" OR ");
    expect(exprDepth(`(${flat})`)).toBeGreaterThan(GOVERNING_NAME_INCLUDES.length - 1);
  });

  it("orAll keeps every term and splits long chains", () => {
    const terms = Array.from({ length: 50 }, (_, i) => `t${i}`);
    const out = orAll(terms);
    for (const t of terms) expect(out).toContain(t);
    expect(exprDepth(out)).toBeLessThan(20);
    expect(orAll(["a", "b"])).toBe("a OR b");
  });
});
