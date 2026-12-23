// The class rule for cases about private people. Every name here is invented.
import { describe, expect, it } from "vitest";
import {
  CASE_BODY_PATTERNS,
  CASE_TITLE_WITHHELD,
  PROCEDURAL_TITLES,
  caseBodySql,
  isCaseBody,
  possiblePerson,
  proceduralSql,
  titleClass,
  withheldAs,
} from "../case-screen.js";
import {
  CONTACT_MASK,
  NAME_MASK,
  PLATE_MASK,
  maskContacts,
  publicTitleSql,
  screenItemTitle,
  screenMeetingName,
  screenPublicText,
} from "../name-screen.js";
import { migratedD1 } from "./sqlite-d1.js";

const council = { body: "City Council" };

describe("case-hearing bodies", () => {
  it.each([
    "Code Enforcement Board",
    "CODE COMPLIANCE MAGISTRATE",
    "Special Magistrate Hearing",
    "Nuisance Abatement Board",
    "Hearing Examiner",
    "Unsafe Structures Board",
    "Board of Equalization",
    "Assessment Appeals Board",
    "Building Standards Commission",
  ])("%s withholds everything but an exact procedural title", (body) => {
    expect(withheldAs("Quillon Frayne, 12 Elm St", { body }, false)).toBe("case");
    expect(withheldAs("26-095 HI 12 Elm St", { body }, false)).toBe("case");
    expect(withheldAs("Minutes of May 3, 2026", { body }, false)).toBe("case");
    expect(withheldAs("  APPROVAL OF MINUTES. ", { body }, false)).toBeNull();
    expect(withheldAs("Call to order: Quillon Frayne", { body }, false)).toBe("case");
  });

  it("reads the meeting title when the body is missing, and leaves ordinary boards alone", () => {
    expect(isCaseBody(null, "Code Enforcement Hearing - May")).toBe(true);
    for (const b of ["City Council", "Planning Commission", "Library Board", null, ""])
      expect(isCaseBody(b)).toBe(false);
  });
});

describe("cases at ordinary boards", () => {
  it.each([
    ["Frayne, 12 Elm St", "Code Enforcement Cases"],
    ["Quillon Frayne", "Claims Against the City"],
    ["Quillon Frayne", "Legislative Hearings"],
    ["CE26-00192: Frayne, 12 Elm St", null],
    ["Case No. 26-114, 12 Elm St, Quillon Frayne, fence violation", null],
    ["Respondent: Quillon Frayne", null],
    ["Appeal hearing on the dog named Biscuit", null],
    ["OBJ: 1176 ~ PARCEL: 07 ~ OWNER: FRAYNE", null],
  ])("%s (section %s) is a case", (title, section) => {
    expect(withheldAs(title, { ...council, section }, false)).toBe("case");
  });

  it.each([
    ["Variance request, Frayne, 12 Elm St", null],
    ["Frayne Residence driveway", null],
    ["Liquor license, Elm Grill LLC, agent: Quillon Frayne", null],
    ["Frayne v. City of Elm Hollow", null],
    ["Municipal lien on 12 Elm St, owned by FRAYNE QUILLON", null],
    ["Quillon Frayne new hire", "Personnel"],
    ["Accept the resignation of Frayne", null],
    ["Tax refund, Frayne", null],
  ])("%s (section %s) names an applicant", (title, section) => {
    expect(withheldAs(title, { ...council, section }, false)).toBe("applicant");
  });

  it("shows an applicant-class title that names nobody", () => {
    for (const t of [
      "Variance request to reduce the side setback at 12 Elm Street",
      "Special use permit for Elm Grill LLC",
      "Approve payroll for the period ending October 30, 2026",
    ])
      expect(withheldAs(t, council, false)).toBeNull();
    // The name rules found a name: withheld whole, not masked in part.
    expect(withheldAs("Variance request at 12 Elm Street", council, true)).toBe("applicant");
  });

  it("leaves ordinary legislation alone", () => {
    for (const t of [
      "Approve a contract with Frayne Paving for street repair",
      "Ordinance amending Chapter 12, Zoning",
      "Budget amendment for the library",
    ])
      expect(titleClass(t, { ...council, section: "New Business" })).toBe("other");
  });
});

describe("possiblePerson", () => {
  it("knows streets, businesses and the government's own place", () => {
    expect(possiblePerson("Variance at 12 Quillon Frayne Road")).toBe(false);
    expect(possiblePerson("Permit for Quillon Holdings LLC")).toBe(false);
    expect(possiblePerson("Appeal in Zindelton", { government: "City of Zindelton" })).toBe(false);
    expect(possiblePerson("Appeal in Zindelton")).toBe(true);
    // A comma ends a business name, so the person before it still counts.
    expect(possiblePerson("Permit for Frayne, Elm Grill LLC")).toBe(true);
    expect(possiblePerson("Variance for ZINK residence")).toBe(true); // a short surname
  });
});

describe("the SQL half agrees with the code", () => {
  it("on every body pattern and procedural title, in any case and with trimmed ends", async () => {
    const { sqlite } = await migratedD1();
    sqlite.exec("PRAGMA foreign_keys = OFF");
    const bodies = [...CASE_BODY_PATTERNS.map((p) => `The ${p.toUpperCase()} x`), "City Council"];
    const titles = [
      ...PROCEDURAL_TITLES.map((t) => `\t ${t.toUpperCase()}.:\n`),
      "Minutes of May 3",
      "",
      "Élection of officers",
    ];
    const one = (sql: string, ...v: (string | number)[]) =>
      (sqlite.prepare(sql).get(...v) as { r: number }).r;
    sqlite.exec(`INSERT INTO meetings (id, meeting_source_id, government_id, platform,
      vendor_event_id, body, meeting_date, snapshot_id, first_seen_at, updated_at)
      VALUES (1, 1, 'g', 'legistar', 'e', '', '2026-01-01', 1, 'x', 'x')`);
    for (const b of bodies) {
      sqlite.prepare("UPDATE meetings SET body = ?").all(b);
      expect(one(`SELECT ${caseBodySql("i")} r FROM (SELECT 1 meeting_id) i`), b).toBe(
        isCaseBody(b) ? 1 : 0,
      );
    }
    for (const t of titles)
      expect(one(`SELECT ${proceduralSql("i")} r FROM (SELECT ? title) i`, t), t).toBe(
        withheldAs(t, { body: "Magistrate" }, false) === null ? 1 : 0,
      );
  });

  it("stays shallow enough for D1's expression depth limit of 100", () => {
    // An OR chain of n terms is n deep: no chain at one level may come near 100.
    for (const part of publicTitleSql("i").split(/[()]/))
      expect(part.split(" OR ").length).toBeLessThan(60);
    expect(caseBodySql("i").split(/\)\s+OR/).length).toBeLessThan(60);
  });
});

describe("contacts, plates and other public text", () => {
  it("masks phones, emails and plates but not budget or parcel numbers", () => {
    expect(maskContacts("Call (555) 010-0199 or a.b@example.org.")).toBe(
      `Call ${CONTACT_MASK} or ${CONTACT_MASK}.`,
    );
    expect(maskContacts("Call 555-010-0199")).toBe(`Call ${CONTACT_MASK}`);
    expect(maskContacts("Tow of license plate ABC 1234")).toBe(
      `Tow of license plate ${PLATE_MASK}`,
    );
    for (const t of ["Budget NW037-750-555-0199", "Parcel 12-555-010-0199-0", "Tag 26 of 40"])
      expect(maskContacts(t)).toBe(t);
  });

  it("screens a whole item: withheld, masked, or left as it is", () => {
    expect(screenItemTitle("Quillon Frayne", { body: "Magistrate" })).toMatchObject({
      titlePublic: CASE_TITLE_WITHHELD,
      withheld: "case",
    });
    expect(screenItemTitle("Questions: 555-010-0199", council)).toMatchObject({
      titlePublic: `Questions: ${CONTACT_MASK}`,
      contacts: true,
    });
    expect(screenItemTitle("Approve the budget", council).titlePublic).toBeNull();
  });

  it("screens sections, motions and meeting titles, and keeps a board's own name", () => {
    expect(screenPublicText("Claim of Gerald Voss")).toBe(`Claim of ${NAME_MASK}`);
    expect(screenPublicText(null)).toBeNull();
    expect(screenMeetingName("Gerald Voss Public Library Board")).toBe(
      "Gerald Voss Public Library Board",
    );
    expect(screenMeetingName("Special board meeting honoring Gerald Voss")).not.toContain("Voss");
    expect(screenMeetingName(null)).toBeNull();
  });
});
