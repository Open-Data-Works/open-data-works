import { describe, expect, it } from "vitest";
import { NAME_MASK, officialNameKeys, publicTitleSql, screenTitle } from "../name-screen.js";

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
    expect(sql).toContain("i.name_screen = 'names-v1'");
    expect(() => publicTitleSql("i; DROP")).toThrow();
  });
});

describe("published surfaces read the screened title", () => {
  it("the release export's item SQL and the trust receipt never select the raw title", async () => {
    const { v1PageSql, v1CountSql } = await import("../release-v1.js");
    const sql = v1PageSql("agenda_items");
    expect(sql).toContain(publicTitleSql("i"));
    const rawTitle = /\bi\.title\b/;
    expect(sql.split(publicTitleSql("i")).join("")).not.toMatch(rawTitle);
    expect(v1CountSql("agenda_items")).not.toMatch(rawTitle);
    // node types are not part of this package: import fs by computed name, as sqlite-d1 does.
    const { readFileSync } = (await import(/* @vite-ignore */ `node:${"fs"}`)) as {
      readFileSync: (path: URL, enc: "utf8") => string;
    };
    const trust = readFileSync(new URL("../trust.ts", import.meta.url), "utf8");
    expect(trust).toContain('publicTitleSql("i")');
    expect(trust.split('${publicTitleSql("i")}').join("")).not.toMatch(rawTitle);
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
