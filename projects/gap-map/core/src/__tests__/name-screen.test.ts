import { describe, expect, it, vi } from "vitest";
import { agendaCheckSql } from "../agenda-crosscheck.js";
import {
  NAME_MASK,
  maskContacts,
  officialNameKeys,
  publicTitleSql,
  screenItemTitle,
  screenMeetingName,
  screenPublicText,
  screenTitle,
} from "../name-screen.js";

// These rules are for the "names" setting, whichever one ships (screen-mode.ts).
vi.mock("../screen-mode.js", () => ({ SCREEN_MODE: "names" }));

const mask = (t: string, officials?: string[]) =>
  screenTitle(t, officials ? officialNameKeys(officials) : undefined).masked;

describe("screenTitle: masks a private person's name (invented names only)", () => {
  it.each([
    ["Appeal of Gerald Voss", `Appeal of ${NAME_MASK}`],
    ["Claim of Marlene Tiptree for damages", `Claim of ${NAME_MASK} for damages`],
    ["APPEAL OF GERALD VOSS", `APPEAL OF ${NAME_MASK}`],
    ["Variance request: Ottilie Brandt, Owner", `Variance request: ${NAME_MASK}, Owner`],
    ["Proclamation honoring Hollis Brantley", `Proclamation honoring ${NAME_MASK}`],
    ["Applicant: Ottilie Brandt", `Applicant: ${NAME_MASK}`],
    ["In memory of Harlan Pruitt", `In memory of ${NAME_MASK}`],
    [
      "Communication from Maddie regarding fences",
      `Communication from ${NAME_MASK} regarding fences`,
    ],
    ["Proclamation honoring Mr. Quillon Frayne", `Proclamation honoring Mr. ${NAME_MASK}`],
    ["Conditional use permit for John Q. Zindel", `Conditional use permit for ${NAME_MASK}`],
    [
      "Rezoning request by Wilhelmina Oakes and Torvald Oakes",
      `Rezoning request by ${NAME_MASK} and ${NAME_MASK}`,
    ],
    ["Easement for John and Jane Quarrel", `Easement for ${NAME_MASK}`],
    ["Gerald Plimpton - Variance", `${NAME_MASK} - Variance`],
  ])("%s", (title, expected) => {
    const r = screenTitle(title);
    expect(r.flagged).toBe(true);
    expect(r.masked).toBe(expected);
  });

  it("masks a SURNAME, FIRST respondent prefix", () => {
    const r = screenTitle("QUARRELL, JANE & JOHN: nuisance abatement");
    expect(r.flagged).toBe(true);
    expect(r.masked).not.toMatch(/QUARRELL|JANE|JOHN/);
  });
});

describe("screenTitle: leaves public wording alone", () => {
  it.each([
    "Approve minutes of the regular meeting",
    "Appeal of the Planning Commission decision",
    "Resolution 2026-14 authorizing a contract with Acme Paving LLC",
    "Variance request for 123 Main Street",
    "Presentation by Hollis Creek Homeowners Association",
    "Update on the Mount Pleasant Trail project",
    "Public hearing on the Harbor View Estates subdivision",
    "Claim against the City",
    "Discussion of Ice Cream Social",
    "Appeal of Smithfield Partners",
  ])("%s", (title) => {
    const r = screenTitle(title);
    expect(r.masked).toBe(title);
    expect(r.flagged).toBe(false);
  });

  it("is idempotent on masked output", () => {
    const once = screenTitle("Appeal of Gerald Voss").masked;
    expect(screenTitle(once).masked).toBe(once);
  });
});

describe("officials are public", () => {
  it("leaves an official's name, matched by roster or roll-call name", () => {
    const officials = ["Hollis Brantley", "Wanda R. Ferris"];
    expect(mask("Proclamation honoring Hollis Brantley", officials)).toBe(
      "Proclamation honoring Hollis Brantley",
    );
    expect(mask("Appointment of Wanda Ferris to the board", officials)).toBe(
      "Appointment of Wanda Ferris to the board",
    );
  });

  it("leaves a name right behind an official title", () => {
    expect(mask("Proclamation honoring Mayor Orville Pembrook")).toBe(
      "Proclamation honoring Mayor Orville Pembrook",
    );
  });

  it("still masks a private name next to an official's", () => {
    expect(mask("Appeal of Gerald Voss", ["Hollis Brantley"])).toBe(`Appeal of ${NAME_MASK}`);
  });
});

describe("publicTitleSql", () => {
  it("fails closed for unscreened rows and rejects odd aliases", () => {
    const sql = publicTitleSql("i");
    expect(sql).toContain("[title under review]");
    expect(sql).toContain("i.name_screen IN ('names-v2', 'names-v3', 'names-v4')");
    expect(() => publicTitleSql("i; DROP")).toThrow();
  });
});

describe("published surfaces read the screened title", () => {
  it("the release export's item SQL never selects the raw title", async () => {
    const { v1PageSql, v1CountSql } = await import("../release-v1.js");
    const sql = v1PageSql("agenda_items");
    expect(sql).toContain(publicTitleSql("i"));
    const rawTitle = /\bi\.title\b/;
    // agendaCheckSql compares the title with a verdict's misses; it gives a label only.
    const rest = sql.split(publicTitleSql("i")).join("").split(agendaCheckSql("i")).join("");
    expect(rest).not.toMatch(rawTitle);
    expect(v1CountSql("agenda_items")).not.toMatch(rawTitle);
  });
});

describe("precision rules from the benchmark's false positives (invented wording)", () => {
  it.each([
    "Consider the appointment of Gerald Voss to the Library Board",
    "Update from Gerald Voss, Executive Director",
    "Update from the Harbor Office on Weather Siren Funding",
    "Approve payment of the invoice from Acme Sales, LLC in the amount of $14.00",
    "Resolution authorizing a permit at 1109 Orchard Avenue",
    "11:30 A.M. - Presentations",
    "Request for Waiver of Town Code Section 18-237",
  ])("leaves %s", (title) => {
    expect(screenTitle(title).masked).toBe(title);
  });
});

describe("review findings", () => {
  it("masks accented names whole", () => {
    expect(mask("Appeal of Gerald Muñoz")).toBe(`Appeal of ${NAME_MASK}`);
    expect(mask("Appeal of José Núñez")).toBe(`Appeal of ${NAME_MASK}`);
    expect(mask("Claim of Zoë Vandermeer for damages")).toBe(`Claim of ${NAME_MASK} for damages`);
  });

  it("never drops a span that overlaps a masked one", () => {
    const out = mask("Claim of Gerald Russell and Jane Quarrel");
    expect(out).not.toMatch(/Russell|Quarrel|Jane|Gerald/);
  });

  it("masks a private name joined to an official's", () => {
    expect(mask("Claim of Gerald Voss and Marlene Tiptree", ["Gerald Voss"])).toBe(
      `Claim of Gerald Voss and ${NAME_MASK}`,
    );
  });

  it("masks a name with a double particle", () => {
    expect(mask("Appeal of Gerald de la Voss")).toBe(`Appeal of ${NAME_MASK}`);
  });
});

describe("screenTitle names-v2: applicants, letter writers, payroll lines (invented names only)", () => {
  it.each([
    [
      "Add Torvald Oakes to the payroll as a part-time Deputy, rate of pay $15.00 per hour, effective May 4, 2026.",
      `Add ${NAME_MASK} to the payroll as a part-time Deputy, rate of pay $15.00 per hour, effective May 4, 2026.`,
    ],
    [
      "Add to the payroll Wilhelmina Quarrel Oakes as full-time Correction Officer, rate of pay $17.48 per hour",
      `Add to the payroll ${NAME_MASK} as full-time Correction Officer, rate of pay $17.48 per hour`,
    ],
    [
      "Remove Gerald Plimpton Jr. from the payroll, effective January 15, 2026, due to his death.",
      `Remove ${NAME_MASK} from the payroll, effective January 15, 2026, due to his death.`,
    ],
    [
      "Add the following to the payroll as part-time Deputies at $15.00 per hour: Torvald Oakes, effective February 05, 2026, and Ottilie Brandt, effective March 1, 2026.",
      `Add the following to the payroll as part-time Deputies at $15.00 per hour: ${NAME_MASK}, effective February 05, 2026, and ${NAME_MASK}, effective March 1, 2026.`,
    ],
    [
      "Z-33-2026 12 East Elm Street (Applicant: Frayne Quillon ET AL Map Trust and Frayne Zina ET AL Map Trust)", // pr-gate: allow (invented name)
      `Z-33-2026 12 East Elm Street (Applicant: ${NAME_MASK} ET AL Map Trust and ${NAME_MASK} ET AL Map Trust)`,
    ],
    [
      "Variance/Frayne - Section 12, Webster Township", // pr-gate: allow (invented name)
      `Variance/${NAME_MASK} - Section 12, Webster Township`,
    ],
    [
      "Quarrel, S, Special Use Permit - 6 Virgil for Vaping in N-3C zone (Hrg 12/1/26)",
      `${NAME_MASK}, Special Use Permit - 6 Virgil for Vaping in N-3C zone (Hrg 12/1/26)`,
    ],
    [
      "Frayne, Q - Special Use Permit - 462 Niagara for Open Air Market", // pr-gate: allow (invented name)
      `${NAME_MASK} - Special Use Permit - 462 Niagara for Open Air Market`,
    ],
    [
      "R Frayne, Special Use Permit - 299 Jefferson for Cannabis Establishment", // pr-gate: allow (invented name)
      `${NAME_MASK}, Special Use Permit - 299 Jefferson for Cannabis Establishment`,
    ],
    [
      "Letter from Wilhelmina Oakes regarding the proposed data center",
      `Letter from ${NAME_MASK} regarding the proposed data center`,
    ],
    [
      "Email from Torvald Oakes opposing the rezoning on Quarry Road",
      `Email from ${NAME_MASK} opposing the rezoning on Quarry Road`,
    ],
    [
      "Consider a request from Torvald Oakes and Ottilie Oakes for a special use permit at 757 Woodland Drive",
      `Consider a request from ${NAME_MASK} and ${NAME_MASK} for a special use permit at 757 Woodland Drive`,
    ],
    [
      "Torvald and Ottilie Oakes are requesting a three foot variance to the rear building line at 12 Elm Lane.",
      `${NAME_MASK} are requesting a three foot variance to the rear building line at 12 Elm Lane.`,
    ],
    [
      "Oakes - Petition for Change: Making it Easier to Run for Office",
      `${NAME_MASK} - Petition for Change: Making it Easier to Run for Office`,
    ],
    [
      "Brandt - Letter Requesting an Update on Winter Preparedness",
      `${NAME_MASK} - Letter Requesting an Update on Winter Preparedness`,
    ],
    [
      "26.50 Pruitt - Driveway Setback Variance - 1256 Pinecrest Circle",
      `26.50 ${NAME_MASK} - Driveway Setback Variance - 1256 Pinecrest Circle`,
    ],
    [
      "Conditional Use Permit/Quarrel - Section 3, Webster Township",
      `Conditional Use Permit/${NAME_MASK} - Section 3, Webster Township`,
    ],
    [
      "Voss Residence Coastal Development Permit (PA2025-0240) Site Location: 2200 Pacific Drive",
      `${NAME_MASK} Residence Coastal Development Permit (PA2025-0240) Site Location: 2200 Pacific Drive`,
    ],
    [
      "(Ottilie Brandt) Rezoning Case Z-936 Appeal Request",
      `(${NAME_MASK}) Rezoning Case Z-936 Appeal Request`,
    ],
    [
      "Motion to approve the resignation of Torvald Oakes, effective August 18, 2026, and remove from Animal Shelter payroll.",
      `Motion to approve the resignation of ${NAME_MASK}, effective August 18, 2026, and remove from Animal Shelter payroll.`,
    ],
    [
      "Leave of Absence for Wilhelmina Montes-Smith from the position of Office Assistant",
      `Leave of Absence for ${NAME_MASK} from the position of Office Assistant`,
    ],
    [
      "Quitclaim Deed To Torvald Oakes (PPIN 020604, Sycamore Street)",
      `Quitclaim Deed To ${NAME_MASK} (PPIN 020604, Sycamore Street)`,
    ],
    [
      "DENY claim filed by Ottilie Brandt for Decedent Gerald Voss.",
      `DENY claim filed by ${NAME_MASK} for Decedent ${NAME_MASK}.`,
    ],
    [
      "Proclaim April as Reading Month, Presented to Wilhelmina Oakes and the Library",
      `Proclaim April as Reading Month, Presented to ${NAME_MASK} and the Library`,
    ],
    [
      "CE26-00192: QUARREL, GERALD, 162 E LAKE AVE. Violation: LDC",
      `CE26-00192: ${NAME_MASK}, 162 E LAKE AVE. Violation: LDC`,
    ],
    ["5:10pm Wilhelmina Oakes", `5:10pm ${NAME_MASK}`],
    ["Gerald Pruitt", NAME_MASK],
    [
      "Mayor Torvald Oakes and Ottilie Brandt are requesting a budget workshop",
      `Mayor Torvald Oakes and ${NAME_MASK} are requesting a budget workshop`,
    ],
    [
      "Hollis Library and Gerald Pruitt are requesting a grant",
      `Hollis Library and ${NAME_MASK} are requesting a grant`,
    ],
    ["ROE-26-1: ROE, JOHN, 12 Elm St", `ROE-26-1: ${NAME_MASK}, 12 Elm St`],
    ["Appeal of Jane Roe and Torvald Oakes.", `Appeal of ${NAME_MASK} and ${NAME_MASK}.`],
    [
      "Torvald Oakes, Police Chief, and Ottilie Brandt are requesting a grant",
      `Torvald Oakes, Police Chief, and ${NAME_MASK} are requesting a grant`,
    ],
  ])("%s", (title, expected) => {
    const r = screenTitle(title);
    expect(r.flagged).toBe(true);
    expect(r.masked).toBe(expected);
  });

  it.each([
    "Accounts Payable and Payroll Check Registers",
    "Approve Bills, Payroll, Salary Adjustments and New Hires",
    "Approval of Payroll Paydate: November 25, 2026 - $1,033,722.59",
    "Authorize the Comptroller to make General Journal entries in the Payroll account totaling $41.58",
    "Letter from the Mayor with his recommendation of setting the tax rate",
    "Letter from the Department of Transportation about the Hollis Creek bridge",
    "Request from Acme Paving LLC to modify an easement",
    "Request from Engineering Division to prohibit parking on Vista Avenue",
    "Variance/Standard for State Aid Operation, Improvement Project 12",
    "Applicant: City of Springfield",
    "Z-31-2026 2850 East Barton Street (Applicant: Lone Projects, LLC)",
    "Consider the 2026 Budget, Special Use Permit Process and Zoning Review",
    "Public Comment",
    "Accept resignation of Councilmember Ottilie Brandt and remove from payroll",
    "Appointment of Michael Oakes as Fire Chief; add to payroll at $90,000 annually",
    "Hire Michael Oakes as Police Chief, salary $120,000 annually",
    "Hire Tetra Tech to perform engineering services, salary not to exceed $40,000",
    "Add Holiday Pay to the Salary Schedule",
    "Remove Fluoride Testing from salary budget",
    "Statements of Net Position",
    "Letter from Verizon Wireless regarding tower",
    "Correspondence from Duke Energy regarding rates",
    "Letter from Governor Torvald Oakes",
    "Letter from Senator Oakes regarding funding",
    "Testimony of Torvald Oakes, Police Chief",
    "Request from Boy Scouts Troop 12",
    "Bid awarded to Granite Rock for Bridge Repair",
    "Walmart - Site Plan Review",
    "Comcast - Letter of Intent",
    "Kensington Residence",
    "Cypress Pointe",
    "Juneteenth Celebration",
    "(Ward Four) Rezoning",
    "Exhibit, A - Variance",
    "B Building, Variance",
    "Opioid Settlement with Purdue Pharma et al",
    "Settlement Agreement - Teva Pharmaceuticals et al",
    "Hollis Creek",
    "A Resolution - Special Use Permit Process",
    "Petition - Letter Requesting Budget Update",
    "Quitclaim Deed to the City of Hollis",
    "Leave of Absence Policy for Employees",
    "Conditional Use Permit/Zoning Hearing Procedures - Section 3",
  ])("leaves public wording alone: %s", (title) => {
    const r = screenTitle(title);
    expect(r.masked).toBe(title);
    expect(r.flagged).toBe(false);
  });

  it("does not mask an official named on a payroll line", () => {
    const off = officialNameKeys(["Torvald Oakes"]);
    expect(screenTitle("Add Torvald Oakes to the payroll as Clerk", off).flagged).toBe(false);
  });

  it("reports the new reasons", () => {
    expect(screenTitle("Add Torvald Oakes to the payroll as a Deputy").reasons).toContain(
      "payroll",
    );
  });
});

describe("names-v4: a docket's own fields and lines (invented names only)", () => {
  it.each([
    [
      "CASE #26 Owner(s): Quillon Frayne Site Address: 12 Elm Street", // pr-gate: allow (invented name)
      "CASE #26 Owner(s): [name withheld] Site Address: 12 Elm Street",
    ],
    [
      "PARCEL: 07 ~ OWNER: FRAYNE, QUILLON R & ZINA ~ ASSESSMENT: $5", // pr-gate: allow (invented name)
      "PARCEL: 07 ~ OWNER: [name withheld] ~ ASSESSMENT: $5",
    ],
    [
      "Liquor license, Elm Grill LLC • Agent: Quillon Frayne Class A Beer", // pr-gate: allow (invented name)
      "Liquor license, Elm Grill LLC • Agent: [name withheld] Class A Beer",
    ],
    [
      "(AB), Quillon Frayne, 12 Elm Street 42-23 Debris", // pr-gate: allow (invented name)
      "(AB), [name withheld], [address withheld] 42-23 Debris",
    ],
    ["10:30am - Quillon Frayne - 12 Elm Street", "10:30am - [name withheld] - [address withheld]"], // pr-gate: allow (invented name)
    [
      "UC-26-0059-FRAYNE, QUILLON: USE PERMIT for a shed", // pr-gate: allow (invented name)
      "UC-26-0059-[name withheld]: USE PERMIT for a shed",
    ],
    [
      "Lawsuit styled Frayne v. City of Elmville", // pr-gate: allow (invented name)
      "Lawsuit styled [name withheld] v. City of Elmville",
    ],
    [
      "1. QUILLON FRAYNE 2. JANE ROE 3. ZEB OAKES", // pr-gate: allow (invented name)
      "1. [name withheld] 2. [name withheld] 3. [name withheld]",
    ],
    [
      "COA-26-000123 Quillon Frayne Request 1. A fence", // pr-gate: allow (invented name)
      "COA-26-000123 [name withheld] Request 1. A fence",
    ],
    [
      "Appeal of Jane Roe at 12 Elm Street, 555-010-0199", // pr-gate: allow (invented name)
      "Appeal of [name withheld] at [address withheld], [contact withheld]",
    ],
  ])("%s", (title, shown) => {
    expect(screenItemTitle(title).titlePublic).toBe(shown);
  });

  it.each([
    "CASE #26 CODE OFFICER J FRAYNE Owner(s): Elm Shoppes LLC Site Address: 12 Elm Street", // pr-gate: allow (invented name)
    "Applicant: Elm Grill LLC Representative: Land Design & Development Case Manager: Jane Roe, Planner II", // pr-gate: allow (invented name)
    "Rezoning at 12 Elm Street. Staff Contact: Jane Roe, 555-010-0199", // pr-gate: allow (invented name)
    "Presenters: Jane Roe, Behavioral Health Bureau Chief", // pr-gate: allow (invented name)
    "Agency designated representatives: Quillon Frayne", // pr-gate: allow (invented name)
    "Questions: email clerk@elmville.example or call 555-010-0199",
    "City of Elmville v. United States",
    "Location: 312 E Hollis Ave Owner: Elm Properties Limited",
    "Exterior alterations (Project Manager, Jane Roe)", // pr-gate: allow (invented name)
    "RT-12 Streetscape Action Plan Update",
    "01-23-2026 Auto Debit Paylist",
    "WS-25-0764-ELM INTERNATIONAL INVEST, LTD: WAIVERS for a shed",
    "Contract of $388,625 for the floating dock at Elm Harbor",
    "Variance for a garage at 12 Elm Street, Case No. 26-114",
  ])("leaves %s", (title) => {
    expect(screenItemTitle(title).titlePublic).toBeNull();
  });

  it("masks a contact only beside a masked name, and a plate anywhere", () => {
    expect(maskContacts("Call 555-010-0199")).toBe("Call 555-010-0199");
    expect(maskContacts(`${NAME_MASK} (555) 010-0199, a.b@mail.example`)).toBe(
      `${NAME_MASK} [contact withheld], [contact withheld]`,
    );
    expect(maskContacts(`${NAME_MASK} j.roe@elmville.gov`)).toContain("j.roe@elmville.gov"); // pr-gate: allow (invented name)
    expect(maskContacts("Tow of license plate ABC 1234")).toBe(
      "Tow of license plate [plate withheld]",
    );
  });

  it("a board named after someone keeps its name", () => {
    const board = "Gerald Voss Public Library Board"; // pr-gate: allow (invented name)
    expect(screenMeetingName(board)).toBe(board);
    expect(screenMeetingName("Hearing for Gerald Voss, 12 Elm Street")).not.toContain("Voss"); // pr-gate: allow (invented name)
    expect(screenPublicText(null)).toBeNull();
  });
});
