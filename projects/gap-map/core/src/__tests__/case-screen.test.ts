// The class rule for cases about private people. Every name here is invented.
import { describe, expect, it } from "vitest";
import {
  CASE_BODY_PATTERNS,
  CASE_TITLE_WITHHELD,
  PRIVATE_TITLE_WITHHELD,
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
  itemTextRule,
  maskContacts,
  publicTitleSql,
  screenItemText,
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
    ["Respondent: Quillon Frayne", null], // pr-gate: allow (invented name)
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

describe("names an applicant title can hide (an independent review's probes, invented names)", () => {
  it.each([
    "Variance request c/o Quillon Frayne",
    "Sign permit, 12 Elm Street, dba Corner Shop owner Quillon Frayne",
    "Quillon Frayne Zoning Board decision",
    "Quillon Frayne Bar license",
    "Quillon Frayne Court date",
    "Request Quillon Frayne Park variance",
    "Request of Quillon Frayne Town Planner report",
    "Vu Li, 12 Elm Street, side yard variance",
    "quillon frayne 12 elm st variance",
  ])("%s", (title) => {
    expect(withheldAs(title, { body: "Zoning Board of Appeals" }, false)).toBe("applicant");
  });

  it.each([
    "Case 26-12: Quillon Frayne, 12 Elm St, high grass",
    "Case No. 26-12 - Quillon Frayne, 12 Elm Street",
    "2026-CE-00192 Quillon Frayne 12 Elm St",
    "Abatement of 12 Elm Street, Quillon Frayne",
    "Order to demolish 12 Elm Street, Quillon Frayne",
    "Blight: 12 Elm Street, Quillon Frayne",
  ])("at a council: %s", (title) => {
    expect(withheldAs(title, council, false)).not.toBeNull();
  });

  it.each([
    "Show Cause Hearings",
    "Tall Grass and Weeds",
    "Junk Vehicles",
    "Property Maintenance",
    "Vacant Buildings",
    "Parking Tickets",
    "Citations",
    "Magistrate",
    "Expungements",
    "Truancy Hearings",
  ])("section %s is a docket", (section) => {
    expect(withheldAs("Frayne - 12 Elm St", { ...council, section }, false)).toBe("case");
  });

  it.each(["Board of Revision", "Housing Court", "Show Cause Hearing", "Code Violations Board"])(
    "body %s is a docket",
    (body) => expect(isCaseBody(body)).toBe(true),
  );

  it("reads the meeting title as well as a generic body", () => {
    const ctx = { body: "Boards and Commissions", meetingTitle: "Zoning Board of Appeals" };
    expect(withheldAs("Frayne - 12 Elm St", ctx, false)).toBe("applicant");
  });
});

describe("a case docket's own meeting name", () => {
  it.each([
    ["Special Magistrate Hearing - Quillon Frayne, 12 Elm Street", "Special Magistrate Hearing"],
    ["Dangerous Dog Hearing: Quillon Frayne", "Dangerous Dog Hearing"],
    ["Quillon Frayne - Nuisance Hearing", "Nuisance Hearing"],
    ["Magistrate Quillon Frayne", "Magistrate"],
    ["Quillon Frayne Nuisance Hearing", "Nuisance Hearing"],
    ["12 Elm Street Demolition Hearing", "Demolition Hearing"],
    ["Dangerous Building Hearing for Quillon Frayne", "Dangerous Building Hearing"], // pr-gate: allow (invented name)
    ["Zoning Board of Appeals - Quillon Frayne, 12 Elm Street", "Zoning Board of Appeals"],
    ["Elmville Zoning Board", "Elmville Zoning Board"],
    ["Zoning Board of Appeals Quillon Frayne Variance", "Zoning Board of Appeals"],
    ["Board of Adjustment Hearing Quillon Frayne", "Board of Adjustment Hearing"],
    ["Zebulon County Board of Equalization", "Zebulon County Board of Equalization"],
    ["Elmville Code Enforcement Board", "Elmville Code Enforcement Board"],
    ["Code Enforcement Board - May 3, 2026", "Code Enforcement Board - May 3, 2026"],
  ])("%s shows %s", (name, shown) => {
    expect(screenMeetingName(name)).toBe(shown);
  });

  it("reads the body beside the title", () => {
    expect(screenMeetingName("Frayne - 12 Elm Street", "Special Magistrate")).toBeNull();
    expect(screenMeetingName("Regular Meeting", "Special Magistrate")).toBe("Regular Meeting");
  });

  it("a hearing on a person is not a board named after one", () => {
    const hearing = "Commission hearing, John Zebulon, 12 Elm Street"; // pr-gate: allow (invented name)
    expect(screenMeetingName(hearing)).not.toContain("Zebulon");
  });
});

describe("an item's other text", () => {
  const at = (title: string, body: string, section: string | null = null) =>
    itemTextRule(title, { body, section });

  it("is empty on a docket, and when it is a case or may name an applicant itself", () => {
    const plain = at("Approve the budget", "City Council");
    expect(screenItemText("New Business", at("Adjournment", "Special Magistrate"))).toBeNull();
    expect(screenItemText("New Business", at(CASE_TITLE_WITHHELD, "City Council"))).toBeNull();
    expect(screenItemText("Granted", at("Adjournment", "City Council", "Citations"))).toBeNull();
    expect(screenItemText("New Business", plain)).toBe("New Business");
    expect(screenItemText("CE26-19 Frayne, 12 Elm St", plain)).toBeNull();
    expect(screenItemText("Owner Frayne in violation: variance denied", plain)).toBeNull();
    expect(screenItemText(null, plain)).toBeNull();
  });

  it("at an applicant board shows only what can name nobody", () => {
    const zoning = at("Side yard setback at 12 Elm Street", "Zoning Board of Appeals");
    expect(screenItemText("Granted as submitted", zoning)).toBe("Granted as submitted");
    expect(screenItemText("Grant Frayne as submitted", zoning)).toBeNull();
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
    expect(maskContacts("LICENSE PLATE ABC1234, 555-010-0199x12")).toBe(
      `LICENSE PLATE ${PLATE_MASK}, ${CONTACT_MASK}`,
    );
    for (const t of [
      "License plate fees 2026",
      "Budget NW037-750-555-0199",
      "Parcel 12-555-010-0199-0",
      "Tag 26 of 40",
    ])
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
    expect(screenPublicText("Claim of Gerald Voss")).toBe(`Claim of ${NAME_MASK}`); // pr-gate: allow (invented name)
    expect(screenPublicText(null)).toBeNull();
    const library = "Gerald Voss Public Library Board"; // pr-gate: allow (invented name)
    expect(screenMeetingName(library)).toBe(library);
    expect(screenMeetingName("Special board meeting honoring Gerald Voss")).not.toContain("Voss"); // pr-gate: allow (invented name)
    expect(screenMeetingName(null)).toBeNull();
  });
});

describe("residents' comments and seats that tell of someone's health (invented names)", () => {
  const council = { body: "City Council" };
  it.each([
    ['Hear from a citizen regarding "flooding". (Quillon Frayne)', "Public Comment"], // pr-gate: allow (invented name)
    ['Hear from a group representative regarding "parks"', null],
    ["Letter from a resident about noise", "Correspondence"],
    ["Appointment to the Opioid Settlement Committee: 1. Quillon Frayne", "Appointments"], // pr-gate: allow (invented name)
    ["Lived Experience Member: 1. Quillon Frayne", "Appointments"], // pr-gate: allow (invented name)
    ["Quillon Frayne to the Consumer #1 - West County seat", "Consent"], // pr-gate: allow (invented name)
    ["Reappoint Quillon Frayne to the Behavioral Health Board", null], // pr-gate: allow (invented name)
    ["Mayor's appointment to the Commission for People with Disabilities", null],
    ["Quillon Frayne", "Mental Health Board appointments"], // pr-gate: allow (invented name)
    ["Quillon Frayne to the Drug Abuse Advisory Committee", "Appointments"], // pr-gate: allow (invented name)
    ["Confirm Quillon Frayne to the Commission for Persons with Disabilities", null], // pr-gate: allow (invented name)
    ["Quillon Frayne, 3-year term, Disability Commission", null], // pr-gate: allow (invented name)
    ["Appoint Quillon Frayne to the CMH Board", null], // pr-gate: allow (invented name)
  ])("%s (section %s) is withheld whole, name found or not", (title, section) => {
    const ctx = { ...council, section };
    expect(withheldAs(title, ctx, false)).toBe("private");
    expect(screenItemTitle(title, ctx).titlePublic).toBe(PRIVATE_TITLE_WITHHELD);
    expect(itemTextRule(PRIVATE_TITLE_WITHHELD, ctx).docket).toBe(true);
  });

  it("a health body's meeting name drops who it is about", () => {
    const interview = "Opioid Advisory Board - Interview Quillon Frayne"; // pr-gate: allow (invented name)
    expect(screenMeetingName(interview)).toBe("Opioid Advisory Board");
    const title = "Interview Quillon Frayne"; // pr-gate: allow (invented name)
    expect(screenMeetingName(title, "Opioid Advisory Board") ?? "").not.toContain("Frayne"); // pr-gate: allow (invented name)
    expect(screenMeetingName("Commission on Disabilities")).toBe("Commission on Disabilities");
  });

  it("a vacancy at an opioid committee's own meeting is withheld by the meeting", () => {
    const ctx = { body: "Opioid Advisory Committee", section: null };
    expect(withheldAs("Interview: Quillon Frayne", ctx, false)).toBe("private"); // pr-gate: allow (invented name)
    expect(withheldAs("Budget update - Frayne", ctx, false)).toBe("applicant"); // pr-gate: allow (invented name)
    expect(withheldAs("Budget update", ctx, false)).toBeNull();
  });

  it.each([
    ["Quillon Frayne, 12 Elm St", "PUBLIC COMMENT"], // pr-gate: allow (invented name)
    ["Quillon Frayne - bike lanes", "9:05 AM PUBLIC COMMENTS"], // pr-gate: allow (invented name)
    ["Quillon Frayne", "Citizens' Comments - limited to three (3) minutes"], // pr-gate: allow (invented name)
    ["Public comment - Quillon Frayne", null], // pr-gate: allow (invented name)
    ["Quillon Frayne - Opioid Advisory Committee", null], // pr-gate: allow (invented name)
    ["Hear from Quillon Frayne regarding flooding", null], // pr-gate: allow (invented name)
    ["Quillon Frayne to address the Council", null], // pr-gate: allow (invented name)
    ["Quillon Frayne", "Oral Communications"], // pr-gate: allow (invented name)
    ["Quillon Frayne", "Requests to Speak"], // pr-gate: allow (invented name)
    ["Quillon Frayne", "Persons Wishing to Address the Council"], // pr-gate: allow (invented name)
    ["Quillon Frayne's comment", "7:00 Welcome & Public Comment"], // pr-gate: allow (invented name)
    ["Applicants to fill the Arts Board seat: Quillon Frayne", "Appointments"], // pr-gate: allow (invented name)
    ["Appoint Quillon Frayne, 12 Elmvale Grove, Elmville, Ohio 43000, to the Arts Board", null], // pr-gate: allow (invented name)
    ["Interview of Quillon Frayne for appointment to the Arts Commission", null], // pr-gate: allow (invented name)
    ["Appointments to vacancies on the Ferry Committee, Applicant(s) Quillon Frayne", null], // pr-gate: allow (invented name)
    ["Council interviewing Quillon Frayne to serve on the Arts Committee", null], // pr-gate: allow (invented name)
    ["Letters from Quillon Frayne", null], // pr-gate: allow (invented name)
    ["Appoint Quillon Frayne to the Board of Health", null], // pr-gate: allow (invented name)
  ])("%s (section %s) is withheld when it may name someone", (title, section) => {
    expect(withheldAs(title, { ...council, section }, false)).toBe("applicant");
  });

  it.each([
    ["Public Comment on Items not on the Agenda", "Public Comment"],
    ["Public Comment [Non-action item]", null],
    ["Presentation by representatives of the Water Authority", null],
    ["Update from the Opioid Advisory Committee", null],
    ["Advertise one vacancy on the Opioid Settlement Steering Committee", "Appointments"],
    ["Hear from the District Attorney", null],
    ["Funding to Zebulon House recommended by the Opioid Settlement Committee", null], // pr-gate: allow (invented name)
    ["Contract with Elmvale Partners for opioid treatment services", "Consent"],
    ["Purchase of snow removal machine with accessories", "Adoption of Consent Agenda"],
    ["Contract with Zebulon Paving", "New business - (public comment taken)"], // pr-gate: allow (invented name)
    ["Appoint Quillon Frayne to the Planning Commission", "Appointments"], // pr-gate: allow (invented name)
  ])("%s (section %s) still shows", (title, section) => {
    expect(withheldAs(title, { ...council, section }, false)).toBeNull();
  });
});
