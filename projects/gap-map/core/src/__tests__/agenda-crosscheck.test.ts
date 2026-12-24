import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  AGENDA_CROSSCHECK_FLOW,
  AGENDA_CROSSCHECK_STATUSES,
  AGENDA_CROSSCHECK_VERDICTS,
  MAX_CROSSCHECK_PDF_BYTES,
  agendaCrosscheckStatus,
  AGENDA_CHECKS,
  agendaCheckSql,
  agendaItemPublishableSql,
  crosscheckAgenda,
  hasTemplateBlank,
  isTemplateTree,
  listCrosscheckMeetings,
  normalizeAgendaText,
  parseCrosscheckPost,
  recordAgendaCrosscheck,
  recordAgendaCrosscheckFailure,
  sectionOnlyTopics,
  templateVerdict,
  TEMPLATE_MIN_MEETINGS,
  type CrosscheckItem,
  type CrosscheckTree,
} from "../agenda-crosscheck.js";
import { migratedD1, seedGovernments } from "./sqlite-d1.js";

const readText = readFileSync as unknown as (path: URL, encoding: "utf8") => string;
// Amarillo TX's council agenda of 2026-10-13 (CivicClerk GetMeetingFileStream fileId 7967,
// fetched 2026-12-02 through check-fetch.mjs), as pdftotext gives it, trimmed to the title and
// items 1 to 6.3.
const AMARILLO = readText(
  new URL("./fixtures/agenda-items/civicclerk-amarillo-agenda.txt", import.meta.url),
  "utf8",
);

// The same meeting's live CivicClerk items (titles as stored, D1 2026-12-02; long ones cut, as
// only their first words are compared), for the part the fixture keeps.
const TREE: CrosscheckItem[] = (
  [
    ["1", "Executive Session"],
    ["1.1", "Section 551.087 - Discussion regarding commercial or financial information received"],
    ["1.1.1", "Project # 22-05-01 (Manufacturing)"],
    ["1.1.2", "Project # 25-05-04 (Petroleum Refineries)"],
    ["1.1.3", "Project # 25-08-01 (Manufacturing)"],
    ["1.1.4", "Project # 26-01-01 (Scientific Services)"],
    ["1.2", "Section 551.074 - Discuss the appointment, employment, evaluation, duties, and"],
    ["1.2.1", "Interim City Manager"],
    ["2", "Ceremonial Items"],
    ["2.1", "Invocation"],
    ["2.2", "Pledge of Allegiance"],
    ["2.3", "The Texas Pledge"],
    ["2.4", 'Proclamation: "National Chiropractic Health Month"'],
    ["2.5", 'Proclamation: "National Disability Employment Awareness Month"'],
    ["2.6", 'Proclamation: "Domestic Violence Survivor Day"'],
    ["3", "Announcements"],
    ["4", "Discussion Items - City Council will discuss or receive reports on the following"],
    ["4.1", "Recommendation from Animal Management and Welfare Advisory Board for Possible"],
    ["4.2", "Forensic Audit Update"],
    ["4.3", "Request future agenda items and reports from City Manager"],
    ["5", "Public Comment - The public will be permitted to offer public comment on agenda"],
    ["6", "Consent Agenda - It is recommended that the following items be approved and"],
    ["6.1", "Consider Approval of Minutes. This item is to consider approval of minutes for"],
    ["6.2", "Consider Approval - SPS/Xcel Energy Electric Easement on Airport Property. This"],
    [
      "6.3",
      "Consider Approval - Interlocal Agreement between City of Amarillo and City of Dallas .",
    ],
  ] as const
).map(([itemNumber, title]) => ({ itemNumber, title }));

const swap = (n: string, item: Partial<CrosscheckItem>) =>
  TREE.map((i) => (i.itemNumber === n ? { ...i, ...item } : i));

describe("crosscheckAgenda", () => {
  it("matches a tree that is the published agenda (Amarillo)", () => {
    const r = crosscheckAgenda(TREE, AMARILLO);
    expect(r).toEqual({
      verdict: "match",
      items: TREE.length,
      found: TREE.length,
      missing: [],
      pdfNumbersNotInTree: [],
    });
  });

  it("refuses an item the PDF numbers differently (Palm Beach: tree 24, PDF 10)", () => {
    const r = crosscheckAgenda(swap("6.2", { itemNumber: "24" }), AMARILLO);
    expect(r.verdict).toBe("mismatch");
    expect(r.missing.map((m) => [m.itemNumber, m.title.slice(0, 25), m.reason])).toEqual([
      ["24", "Consider Approval - SPS/X", "number"],
    ]);
    // The PDF's 6.2 is now an item the tree does not have.
    expect(r.pdfNumbersNotInTree).toEqual(["6.2"]);
  });

  it("refuses a template row the published agenda does not have (San Juan Co WA)", () => {
    const r = crosscheckAgenda(
      [...TREE, { itemNumber: null, title: "APPROVAL OF MINUTES: MONTH DD, YYYY" }],
      AMARILLO,
    );
    expect(r.verdict).toBe("mismatch");
    expect(r.missing.map((m) => m.reason)).toEqual(["title"]);
    expect(r.found).toBe(TREE.length);
  });

  it("refuses a tree that leaves out an item the PDF prints", () => {
    const r = crosscheckAgenda(
      TREE.filter((i) => i.itemNumber !== "4.2"),
      AMARILLO,
    );
    expect(r).toMatchObject({ verdict: "mismatch", missing: [], pdfNumbersNotInTree: ["4.2"] });
  });

  it("counts a printed section the tree holds as a stem; flags any other numbered line, ALL CAPS or not", () => {
    // "4." over "4.1" is a section in some trees (no item of its own). An ALL-CAPS line is not
    // excused: CivicClerk items are often ALL CAPS, and empty sections come from the raw tree.
    const text = `${AMARILLO}\n7. OLD BUSINESS\n9. Adjourn\n`;
    const r = crosscheckAgenda(
      TREE.filter((i) => i.itemNumber !== "4"),
      text,
    );
    expect(r.pdfNumbersNotInTree).toEqual(["7", "9"]);
    expect(crosscheckAgenda(TREE, text, ["7", "9"]).verdict).toBe("match");
  });

  it("accepts a letter printed alone for a nested number (4.A printed as 'A.')", () => {
    const text = `${"Council agenda ".repeat(20)}\n4. NEW BUSINESS\nA. Consider the street\nlighting contract\nB. Consider the budget`;
    const items = [
      { itemNumber: "4.A", title: "Consider the street lighting contract" },
      { itemNumber: "4.B", title: "Consider the budget" },
    ];
    expect(crosscheckAgenda(items, text).verdict).toBe("match");
    // The same title after another letter is not a match.
    expect(
      crosscheckAgenda([{ itemNumber: "4.C", title: "Consider the budget" }], text).missing,
    ).toEqual([{ itemNumber: "4.C", title: "Consider the budget", reason: "number" }]);
  });

  it("reads through line-end hyphenation and spacing the tree adds ('Co nsider')", () => {
    const text = `${"Council agenda ".repeat(20)}\n1. Public Hearing on an Ordi-\nnance Amending Chapter 8\n2. Consider Award - Fire Marshal Office`;
    const items = [
      { itemNumber: "1", title: "Public Hearing on an Ordinance Amending Chapter 8" },
      { itemNumber: "2", title: "Co nsider Award - Fire Marshal Office" },
    ];
    expect(crosscheckAgenda(items, text)).toMatchObject({ verdict: "match", found: 2 });
  });

  it("reads numbers printed relative to their section ('1.' under 'II.' for II.1), as pdftotext -layout lays them out", () => {
    // Chemung Co NY's budget committee agenda, 2026-11-02 (pdftotext -layout).
    const text = [
      "Monday, November 2, 2026 - 7:00 PM ".repeat(8),
      "I.           COMMUNICATIONS",
      "       1.    2025 Audit Communication",
      "II.          RESOLUTIONS, MOTIONS, AND NOTICES",
      "       1.    Resolution authorizing review of the 2027 Tentative Chemung County",
      "             Budget, Capital Program, Budget Message",
      "       2.    Resolution calling for a public hearing on the 2027 Tentative",
    ].join("\n");
    const items = [
      { itemNumber: "I.1", title: "2025 Audit Communication" },
      {
        itemNumber: "II.1",
        title: "Resolution authorizing review of the 2027 Tentative Chemung County Budget",
      },
    ];
    // The PDF prints a 2. under II. that the tree does not have: flagged until the tree has II.2.
    expect(crosscheckAgenda(items, text)).toMatchObject({
      verdict: "mismatch",
      found: 2,
      pdfNumbersNotInTree: ["2"],
    });
    expect(
      crosscheckAgenda(
        [...items, { itemNumber: "II.2", title: "Resolution calling for a public hearing" }],
        text,
      ).verdict,
    ).toBe("match");
  });

  it("does not take a number inside a longer one, or a last part another number prints (Palm Beach class)", () => {
    const pad = "Council agenda ".repeat(20);
    const text = `${pad}\n6. Consent\n6.12) Approve the Budget Amendment for Parks\n7.2 Hire a Planner\n12. Call to Order`;
    const r = crosscheckAgenda(
      [
        { itemNumber: "6.2", title: "Approve the Budget Amendment for Parks" },
        { itemNumber: "6.3", title: "Hire a Planner" },
        { itemNumber: "2", title: "Call to Order" },
      ],
      text,
      ["6", "6.2", "6.12", "7.2", "12"],
    );
    expect(r.missing.map((m) => m.itemNumber)).toEqual(["6.2", "6.3", "2"]);
    expect(r.verdict).toBe("mismatch");
  });

  it("takes a last part printed alone only under its parent, and never from body prose", () => {
    const pad = "Council agenda ".repeat(20);
    const text = [
      pad,
      "6.    CONSENT",
      "      1.   Approve the Minutes",
      "7.    NEW BUSINESS",
      "      1.   Hire a Planner",
      "      2.   Approve the Parks contract",
      "           with Acme",
      "8.    Pursuant to item 3 Approve the Budget for 2027",
    ].join("\n");
    const r = crosscheckAgenda(
      [
        { itemNumber: "6.1", title: "Approve the Minutes" },
        { itemNumber: "7.1", title: "Hire a Planner" },
        // Filed under 6 in the tree, printed under 7.
        { itemNumber: "6.2", title: "Approve the Parks contract with Acme" },
        // Only body prose prints "3" before it.
        { itemNumber: "3", title: "Approve the Budget for 2027" },
      ],
      text,
      ["6", "6.1", "6.2", "7", "7.1", "7.2", "8", "3"],
    );
    expect(r.missing.map((m) => [m.itemNumber, m.reason])).toEqual([
      ["6.2", "number"],
      ["3", "number"],
    ]);
    // Roman numerals under letters, by indentation (Bristol CT: "i." under "a.").
    const bristol = [
      pad,
      "8.   Old Business",
      "     a.   Chief Morello",
      "          i.   Tuttle Road Light Timing",
    ].join("\n");
    expect(
      crosscheckAgenda(
        [
          { itemNumber: "8.a", title: "Chief Morello" },
          { itemNumber: "8.a.i", title: "Tuttle Road Light Timing" },
        ],
        bristol,
        ["8"],
      ).verdict,
    ).toBe("match");
  });

  it("does not take a number inside a longer one ('4' in '14.')", () => {
    const text = `${"Council agenda ".repeat(20)}\n14. Forensic Audit Update`;
    expect(
      crosscheckAgenda([{ itemNumber: "4", title: "Forensic Audit Update" }], text).verdict,
    ).toBe("mismatch");
  });

  it("calls a PDF with (almost) no text unreadable: a scan is not a mismatch", () => {
    expect(crosscheckAgenda(TREE, "  \f\n 3 \n").verdict).toBe("unreadable");
    expect(crosscheckAgenda([], AMARILLO).verdict).toBe("mismatch");
  });

  it("normalises case, accents, quotes and punctuation", () => {
    expect(normalizeAgendaText("  Café “Downtown” — Phase-2.  ")).toBe("cafe downtown phase 2");
  });

  it("writes only statuses its vocabulary lists", () => {
    const seen = new Set<string>([
      crosscheckAgenda(TREE, AMARILLO).verdict,
      crosscheckAgenda(swap("6.2", { itemNumber: "24" }), AMARILLO).verdict,
      crosscheckAgenda(TREE, "").verdict,
      // recordAgendaCrosscheck's last step: a template tree.
      templateVerdict(
        [{ itemNumber: "1", title: "Held on ____" }],
        crosscheckAgenda([{ itemNumber: "1", title: "Held on ____" }], AMARILLO),
        new Set(),
      ),
    ]);
    expect([...seen].sort()).toEqual([...AGENDA_CROSSCHECK_VERDICTS].sort());
    expect(AGENDA_CROSSCHECK_STATUSES).toEqual([...AGENDA_CROSSCHECK_VERDICTS, "fetch_failed"]);
  });
});

// ── D1 ──────────────────────────────────────────────────────────────────────────────────────

const AGENDA_URL =
  "https://amarillotx.api.civicclerk.com/v1/Meetings/GetMeetingFileStream(fileId=7967,plainText=false)";
const PDF = new TextEncoder().encode("%PDF-1.7\n% a stand-in for the agenda file\n%%EOF\n");

async function seeded() {
  const { db, sqlite } = await migratedD1();
  seedGovernments(sqlite, [
    { id: "1", name: "City of Amarillo", state: "TX", status: "found" },
    { id: "2", name: "City of Round Rock", state: "TX", status: "found" },
  ]);
  const run = (sql: string, ...p: unknown[]) => sqlite.prepare(sql).all(...p);
  run(
    `INSERT INTO source_snapshots (id, source, source_url, r2_key, sha256, bytes, fetched_at)
     VALUES (2, 'agenda_items_civicclerk', 'https://x.example/', 'k2', 'h2', 1, '2026-11-01')`,
  );
  for (const g of ["1", "2"]) {
    run(
      `INSERT INTO website_candidates (id, government_id, url, source, found_at, verdict)
       VALUES (?, ?, ?, 'manual', '2026-10-01', 'accepted')`,
      Number(g) * 11,
      g,
      `https://gov${g}.example/`,
    );
  }
  run(
    `INSERT INTO meeting_sources (id, government_id, website_candidate_id, platform, tenant,
                                  portal_url, status, created_at)
     VALUES (1, '1', 11, 'civicclerk', 'amarillotx', 'https://portal.example/', 'active', 'x'),
            (2, '2', 22, 'legistar', 'roundrock', 'https://portal.example/', 'active', 'x')`,
  );
  const meeting = (
    id: number,
    src: number,
    gid: string,
    platform: string,
    date: string,
    url: string | null,
  ) =>
    run(
      `INSERT INTO meetings (id, meeting_source_id, government_id, platform, vendor_event_id,
                             meeting_date, agenda_url, snapshot_id, first_seen_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 1, 'x', 'x')`,
      id,
      src,
      gid,
      platform,
      String(3000 + id),
      date,
      url,
    );
  meeting(1, 1, "1", "civicclerk", "2026-10-13", AGENDA_URL);
  meeting(2, 1, "1", "civicclerk", "2026-10-20", null); // no published agenda
  meeting(3, 1, "1", "civicclerk", "2027-01-20", "https://amarillotx.api.civicclerk.com/f3"); // ahead
  meeting(4, 2, "2", "legistar", "2026-10-13", "https://roundrock.example/a.pdf");
  TREE.forEach((item, k) =>
    run(
      `INSERT INTO agenda_items (meeting_id, government_id, platform, vendor_item_id, item_number,
                                 sequence, title, snapshot_id, first_seen_at, updated_at)
       VALUES (1, '1', 'civicclerk', ?, ?, ?, ?, 2, 'x', 'x')`,
      `c${k}`,
      item.itemNumber,
      k,
      item.title,
    ),
  );
  for (const m of [2, 3]) {
    run(
      `INSERT INTO agenda_items (meeting_id, government_id, platform, vendor_item_id, title,
                                 snapshot_id, first_seen_at, updated_at)
       VALUES (?, '1', 'civicclerk', 'x1', 'An item', 2, 'x', 'x')`,
      m,
    );
  }
  run(
    `INSERT INTO agenda_items (meeting_id, government_id, platform, vendor_item_id, title,
                               snapshot_id, first_seen_at, updated_at)
     VALUES (4, '2', 'legistar', 'l1', 'A Legistar item', 2, 'x', 'x')`,
  );
  return { db, sqlite, run };
}

function bucket(files: Record<string, string> = {}) {
  const puts: string[] = [];
  return {
    puts,
    r2: {
      put: (key: string) => {
        puts.push(key);
        return Promise.resolve(null);
      },
      get: (key: string) =>
        Promise.resolve(key in files ? { text: () => Promise.resolve(files[key]!) } : null),
    } as unknown as R2Bucket,
  };
}

/** Live items per public label (agendaCheckSql) among those the gate lets through. */
const labels = (sqlite: { prepare(sql: string): { all(): Record<string, unknown>[] } }) =>
  Object.fromEntries<unknown>(
    sqlite
      .prepare(
        `SELECT ${agendaCheckSql("i")} k, COUNT(*) n FROM agenda_items i
         WHERE ${agendaItemPublishableSql("i")} GROUP BY 1 ORDER BY 1`,
      )
      .all()
      .map((r) => [String(r.k), r.n]),
  );
/** Items known to match, or needing no check, by platform. */
const publishable = (sqlite: { prepare(sql: string): { all(): Record<string, unknown>[] } }) =>
  sqlite
    .prepare(
      `SELECT i.platform, COUNT(*) n FROM agenda_items i
       WHERE ${agendaItemPublishableSql("i")} AND ${agendaCheckSql("i")} IN ('matched', 'not_needed')
       GROUP BY i.platform ORDER BY i.platform`,
    )
    .all();

describe("crosscheckAgenda v2: printing styles (matcher-v2)", () => {
  const pad = "Board of Commissioners regular meeting agenda ".repeat(8);
  const check = (items: CrosscheckItem[], lines: string[], tree: string[] = []) =>
    crosscheckAgenda(items, [pad, ...lines].join("\n"), tree);

  it("reads numbers in parentheses (Ascension Parish LA: '(1)')", () => {
    const lines = [
      "(1)   Call To Order",
      "(2)   GENERAL BUSINESS",
      "      a.     Approval of Task 01",
    ];
    const items = [
      { itemNumber: "1", title: "Call To Order" },
      { itemNumber: "2.a", title: "Approval of Task 01" },
    ];
    expect(check(items, lines, ["1", "2", "2.a"]).verdict).toBe("match");
    // A tree that numbers the task 3.a is still refused.
    expect(
      check([items[0]!, { itemNumber: "3.a", title: "Approval of Task 01" }], lines).verdict,
    ).toBe("mismatch");
  });

  it("reads '4.a' with no closing dot, and '4a' as 4.a (Marquette MI, Brookline MA)", () => {
    const lines = [
      "4. Consent Items",
      "     4.a Approve the minutes",
      "     4b. Approve the bills",
    ];
    const items = [
      { itemNumber: "4.a", title: "Approve the minutes" },
      { itemNumber: "4b", title: "Approve the bills" },
    ];
    expect(check(items, lines, ["4"]).verdict).toBe("match");
    expect(check([{ itemNumber: "4.b", title: "Approve the minutes" }], lines, ["4"]).verdict).toBe(
      "mismatch",
    );
  });

  it("takes a number at the start of a column, whole only (Burlington VT's packet table)", () => {
    const lines = [
      "1. Adopt the Agenda",
      "2. Adopt Minutes",
      "   Subject               2.1. Adopt Minutes",
    ];
    const ok = check([{ itemNumber: "2.1", title: "Adopt Minutes" }], lines, ["1", "2", "2.1"]);
    expect(ok.verdict).toBe("match");
    // A last part alone in a column is not taken: "1." there could be anything.
    const alone = check(
      [{ itemNumber: "3.1", title: "Adopt Minutes" }],
      ["1. Adopt the Agenda", "   Subject               1. Adopt Minutes"],
      ["1", "3", "3.1"],
    );
    expect(alone.missing.map((m) => m.reason)).toEqual(["number"]);
  });

  it("skips a file number before the title, and reads the title column beside a presenter column", () => {
    const lines = [
      "4.         Approval of Minutes",
      "           4.a. 2027-107 Approval of Minutes",
      "5.   Proclamations",
      "     a.   Proclamation —                       Mayor Pro Tem Smith",
      "          Veterans Day",
    ];
    const items = [
      { itemNumber: "4.a", title: "Approval of Minutes" },
      { itemNumber: "5.a", title: "Proclamation — Veterans Day" },
    ];
    expect(check(items, lines, ["4", "5"]).verdict).toBe("match");
    // A date that starts the title is the title, not a file number (Sweet Home OR).
    expect(
      check(
        [{ itemNumber: "1", title: "2026-07-22 Committee Minutes" }],
        ["1.  2026-07-22 Committee Minutes"],
      ).verdict,
    ).toBe("match");
  });

  it("takes a section printed with no number over its items (Delta Co CO), but only that section", () => {
    const lines = [
      "8:30 AM   PLEDGE OF ALLEGIANCE",
      "          COUNTY CLERK - TERI STEPHENSON",
      "           1.          Consideration of the Minutes",
      "          COMMISSIONER BUSINESS",
      "           1.          Ratify Warrants",
    ];
    const ok = check(
      [
        {
          itemNumber: "E.1",
          title: "Consideration of the Minutes",
          section: "COUNTY CLERK - TERI STEPHENSON",
        },
        { itemNumber: "F.1", title: "Ratify Warrants", section: "COMMISSIONER BUSINESS" },
      ],
      lines,
      ["E", "F"],
    );
    expect(ok.verdict).toBe("match");
    // An outer name before the section's own (withOuterHeadings): the PDF line prints its own. Only
    // the raw tree tells it from a colon the clerk typed.
    const missed = (section: string, names: string[]) =>
      crosscheckAgenda(
        [{ itemNumber: "E.1", title: "Consideration of the Minutes", section }],
        [pad, ...lines].join("\n"),
        ["E"],
        { rows: names.map((title) => ({ number: null, title })) },
      ).missing.length;
    const clerk = "COUNTY CLERK - TERI STEPHENSON";
    expect(missed(`Regular Agenda: ${clerk}`, ["Regular Agenda:", clerk])).toBe(0);
    expect(missed(`A: Regular Agenda: ${clerk}`, ["A", "Regular Agenda", clerk])).toBe(0);
    expect(missed(`Regular Agenda: ${clerk}`, [`Regular Agenda: ${clerk}`])).toBe(1);
    expect(missed(`${clerk}: PLANNING`, [clerk, "PLANNING"])).toBe(1);
    // Filed under the wrong section in the tree: the nearest heading above is not its section, and
    // nothing else names it.
    const wrong = check(
      [{ itemNumber: "E.1", title: "Ratify Warrants", section: "PLANNING" }],
      lines,
      ["E"],
    );
    expect(wrong.missing.map((m) => m.reason)).toEqual(["number"]);
  });

  it("passes over a sibling printed less indented (Ascension 'e.'), and reads VII. over E. (Jo Daviess)", () => {
    const lines = [
      "(6)   GENERAL BUSINESS",
      "      d.     Approval of Renewal of Master Services Contract",
      "         e.      Approval of Renewal of CEA",
      "VII. FY2027 Budget Workshop",
      "       D.     Review of Expense Increases",
      "E.   Consideration of General Fund Target Amounts",
    ];
    const r = check(
      [
        { itemNumber: "6.d", title: "Approval of Renewal of Master Services Contract" },
        { itemNumber: "6.e", title: "Approval of Renewal of CEA" },
        { itemNumber: "VII.D", title: "Review of Expense Increases" },
        { itemNumber: "VII.E", title: "Consideration of General Fund Target Amounts" },
      ],
      lines,
      ["6", "VII"],
    );
    expect(r.missing).toEqual([]);
    // A tree that files e. under 5 is still refused.
    expect(
      check([{ itemNumber: "5.e", title: "Approval of Renewal of CEA" }], lines, [
        "5",
        "6",
      ]).missing.map((m) => m.reason),
    ).toEqual(["number"]);
  });

  it("does not publish a numbered tree against a PDF that prints no numbers (Spearfish SD)", () => {
    // Title-only reading was tried for matcher v2 and dropped: with no numbers, nothing proves the
    // tree covers the agenda (plain lines, bullets that a short name "covers", numbers the parser
    // cannot read). Such a PDF holds the tree back, as before.
    const lines = [
      "Roll Call",
      "Approval of Consent Agenda Items",
      "   • Minutes of previous meeting",
      "   • Financial report and bills",
      "Action Items",
      "   • Approve procedure for remodel closures",
    ];
    const r = check(
      [
        { itemNumber: "3.A", title: "Minutes of previous meeting" },
        { itemNumber: "3.B", title: "Financial report and bills" },
      ],
      lines,
      ["3", "3.A", "3.B"],
    );
    expect(r.verdict).toBe("mismatch");
    expect(r.missing.map((m) => m.reason)).toEqual(["number", "number"]);
  });

  // Found by the independent review of matcher v2: each was a false match before its fix.
  it("never passes over a parent-level line as a sibling ('12.' printed under '7.' is not 6.12)", () => {
    const lines = [
      "6.  PUBLIC HEARINGS",
      "     1.   Hearing on zoning variance for Elm Street",
      "7.  CONSENT AGENDA",
      "     1.   Approve minutes of the regular meeting",
      "     12.  Approve contract with Acme Paving Company",
    ];
    const r = check(
      [
        { itemNumber: "6.1", title: "Hearing on zoning variance for Elm Street" },
        { itemNumber: "7.1", title: "Approve minutes of the regular meeting" },
        { itemNumber: "6.12", title: "Approve contract with Acme Paving Company" },
      ],
      lines,
      ["6", "6.1", "6.12", "7", "7.1"],
    );
    expect(r.verdict).toBe("mismatch");
    expect(r.missing.map((m) => m.itemNumber)).toEqual(["6.12"]);
  });

  it("checks numbers printed with no dot, and flags such a line the tree leaves out", () => {
    const lines = [
      "1    Call to Order",
      "2    Approve minutes of the regular meeting",
      "10   Resolution adopting the annual budget",
      "11   Resolution on parks",
      "12   Adjournment",
    ];
    const r = check(
      [
        { itemNumber: "1", title: "Call to Order" },
        { itemNumber: "2", title: "Approve minutes of the regular meeting" },
        { itemNumber: "24", title: "Resolution adopting the annual budget" },
        { itemNumber: "25", title: "Adjournment" },
      ],
      lines,
      ["1", "2", "24", "25"],
    );
    expect(r.verdict).toBe("mismatch");
    expect(r.pdfNumbersNotInTree).toEqual(["10", "11", "12"]);
  });

  it("flags '(3)' and '4c.' lines the tree leaves out", () => {
    const paren = check(
      [
        { itemNumber: "1", title: "Call to order" },
        { itemNumber: "2", title: "Approve minutes" },
        { itemNumber: "4", title: "Adjourn" },
      ],
      [
        "(1) Call to order",
        "(2) Approve minutes",
        "(3) Resolution levying the millage",
        "(4) Adjourn",
      ],
      ["1", "2", "4"],
    );
    expect(paren.pdfNumbersNotInTree).toEqual(["3"]);
    const runOn = check(
      [
        { itemNumber: "4.a", title: "Approve minutes" },
        { itemNumber: "4.b", title: "Approve bills" },
      ],
      ["4. Consent", "  4a. Approve minutes", "  4b. Approve bills", "  4c. Award paving bid"],
      ["4", "4.a", "4.b"],
    );
    expect(runOn.pdfNumbersNotInTree).toEqual(["4.c"]);
  });

  it("takes an unnumbered section line only when it is the nearest heading, and only its name", () => {
    const lines = [
      "Consent Agenda items are routine and enacted by one motion.",
      "  E.  CONSENT AGENDA",
      "  1.  Approve payroll",
      "  F.  NEW BUSINESS",
      "  1.  Hire a consultant for the park study",
      "  2.  Approve minutes of the regular meeting",
    ];
    const r = check(
      [
        {
          itemNumber: "E.2",
          title: "Approve minutes of the regular meeting",
          section: "Consent Agenda",
        },
      ],
      lines,
      ["E", "E.2", "F"],
    );
    expect(r.missing.map((m) => m.reason)).toEqual(["number"]);
  });

  it("reads a PDF of plain unnumbered lines by numbers as before (nothing to check coverage on)", () => {
    const r = check(
      [
        { itemNumber: "1", title: "Call to Order" },
        { itemNumber: "7", title: "Approve the budget" },
      ],
      ["Call to Order", "Approve minutes", "Approve the budget", "Adjourn"],
    );
    expect(r.verdict).toBe("mismatch");
  });

  it("does not pass over a less indented section as a sibling when siblings sit at the item's indent (2. over 3. is not 1.3)", () => {
    const lines = [
      "1.  CALL TO ORDER",
      "      1. Pledge of Allegiance",
      "2.  CONSENT AGENDA",
      "      1. Approve minutes",
      "      2. Approve payroll",
      "      3. Approve contract with Acme Paving Company",
    ];
    const r = check(
      [{ itemNumber: "1.3", title: "Approve contract with Acme Paving Company" }],
      lines,
      ["1", "2", "1.3"],
    );
    expect(r.missing.map((m) => m.reason)).toEqual(["number"]);
    const letters = check(
      [{ itemNumber: "A.c", title: "Approve contract with Acme Paving Company" }],
      [
        "A.  CALL TO ORDER",
        "      a. Pledge",
        "B.  CONSENT",
        "      a. Minutes",
        "      b. Payroll",
        "      c. Approve contract with Acme Paving Company",
      ],
      ["A", "B", "A.c"],
    );
    expect(letters.missing.map((m) => m.reason)).toEqual(["number"]);
  });

  it("takes only the section's exact name for an unnumbered heading ('PUBLIC HEARINGS CONTINUED ...' is not it)", () => {
    const r = check(
      [
        {
          itemNumber: "E.1",
          title: "Approve the sale of surplus land",
          section: "Public Hearings",
        },
      ],
      ["  PUBLIC HEARINGS CONTINUED FROM OCTOBER", "     1.  Approve the sale of surplus land"],
      ["E", "E.1"],
    );
    expect(r.missing.map((m) => m.reason)).toEqual(["number"]);
  });
});

describe("crosscheckAgenda: numbers at the start of wrapped prose lines (prose-numbers)", () => {
  const pad = "Board of Commissioners regular meeting agenda ".repeat(8);
  const check = (items: CrosscheckItem[], lines: string[], tree: string[] = []) =>
    crosscheckAgenda(items, [pad, ...lines].join("\n"), tree);
  const ITEMS: CrosscheckItem[] = [
    { itemNumber: "1", title: "Call to Order" },
    { itemNumber: "2", title: "Public Comment" },
    { itemNumber: "3", title: "Adjournment" },
  ];
  const TREE = ["1", "2", "3"];
  const agenda = (prose: string[]) => [
    "1.  Call to Order",
    "2.  Public Comment",
    ...prose,
    "3.  Adjournment",
  ];

  // Lines as pdftotext -layout printed them in live CivicClerk agendas (2026-12-03).
  it("does not take a count in parentheses that wraps to the line start for an item ('(15) minutes')", () => {
    const r = check(
      ITEMS,
      agenda([
        "    The Public Comment Session shall last no longer than fifteen",
        "    (15) minutes and individual presentations are limited to three (3) minutes per speaker.",
        "    The Chairperson shall serve for a term of one",
        "    (1) year or until a successor has been elected.",
        "    Consulting that includes (1) an introductory presentation, (2) small group activities, and",
        "    (3) surveys designed to help the Town understand what uses you envision.",
        "    The public comment period for regular and special meetings shall be limited to twenty",
        "    (20) minutes. The board will not take action on any item not on the agenda.",
      ]),
      TREE,
    );
    expect(r.pdfNumbersNotInTree).toEqual([]);
    expect(r.verdict).toBe("match");
  });

  it("does not take a code section cited at a wrapped line's start ('3.07.03.C. to determining', Flagler Co FL)", () => {
    const r = check(
      ITEMS,
      agenda([
        "           sitting in an appellate capacity as it relates to this matter. It is limited by LDC Section",
        "           3.07.03.C. to determining whether:",
      ]),
      TREE,
    );
    expect(r.pdfNumbersNotInTree).toEqual([]);
  });

  it("does not take the rest of a parenthesis opened on the line above ('(District' / '4) and')", () => {
    const r = check(
      ITEMS,
      agenda([
        // The first line of a page (form feed) is on the same page as the line under it.
        "\f      2. General Business: Consideration of the request by Ald. Shelton (District",
        "         4) and Co-Sponsor Ald. Ridderbush (District 8) to consider traffic-calming measures",
        "    contract to build the Holly Springs Amphitheatre (RFQ #2025-",
        "    01) to adjust the final contract and ratify the signature of the City Manager",
      ]),
      TREE,
    );
    expect(r.pdfNumbersNotInTree).toEqual([]);
  });

  it("still flags an item line under a finished sentence, a heading or a colon", () => {
    const r = check(
      ITEMS,
      agenda([
        "    Items on the consent agenda are approved by one motion.",
        "    4. approve the purchase of a dump truck",
        "    NEW BUSINESS",
        "    5. award the paving bid",
        "    The applicant requests, within the R-4 District, Ward #1:",
        "    6. a Variance to allow a driveway wider than 20 feet",
      ]),
      TREE,
    );
    expect(r.pdfNumbersNotInTree).toEqual(["4", "5", "6"]);
    expect(r.verdict).toBe("mismatch");
  });

  it("still flags a capitalised item line under an unfinished line, and one less indented than the prose", () => {
    const r = check(
      ITEMS,
      agenda([
        "    The board may discuss the following and",
        "    4. Resolution approving the annual budget",
        "           green area; and",
        "        5. a Variance from Ordinance 2601.P.4 to allow a wider driveway",
        "    the contract with Acme (see",
        "    6) Approve the bid of Acme Paving",
      ]),
      TREE,
    );
    expect(r.pdfNumbersNotInTree).toEqual(["4", "5", "6"]);
  });

  it("still flags a nested item under a heading, a footer, a page break or a time column (review)", () => {
    const flagged = (prose: string[]) => check(ITEMS, agenda(prose), TREE).pdfNumbersNotInTree;
    // A Title-Case parent over a deeper-indented lowercase child the tree lacks.
    expect(
      flagged(["2.  Public Hearings", "      2.4  an ordinance rezoning 12 acres on Main Street"]),
    ).toEqual(["2.4"]);
    expect(
      flagged([
        "2.  Public Hearings on the following ordinances for second reading at",
        "        2.4  an ordinance rezoning 12 acres on Main Street",
      ]),
    ).toEqual(["2.4"]);
    // A running footer, then a page break.
    expect(flagged(["Agenda December 3, 2026", "\f8.  e-Verify compliance resolution"])).toEqual([
      "8",
    ]);
    expect(
      flagged([
        "The Village Board meets in the Council Chambers at the Village Hall, and",
        "",
        "\f",
        "8.  e-Verify compliance resolution",
      ]),
    ).toEqual(["8"]);
    // A time column: the line above is short and its text starts elsewhere.
    expect(
      flagged(["6:00 PM   Public Hearings", "          8.  ordinance rezoning 12 acres"]),
    ).toEqual(["8"]);
    // A heading in capitals with a lowercase word, long enough to pass the length test.
    expect(
      flagged([
        "PUBLIC HEARINGS (cont'd) ON THE McDONALD ROAD ANNEXATION AND",
        "8.  ordinance rezoning 12 acres",
      ]),
    ).toEqual(["8"]);
  });

  it("never excuses a plain number under a long unpunctuated line: a hanging-indent sub-item (review 2)", () => {
    const flagged = (prose: string[]) => check(ITEMS, agenda(prose), TREE).pdfNumbersNotInTree;
    expect(
      flagged([
        "2.  Public hearing and second reading of the following zoning ordinances",
        "    2.4  an ordinance rezoning 12 acres on Main Street",
      ]),
    ).toEqual(["2.4"]);
    expect(
      flagged([
        "2.  Public hearing and second reading",
        "    Staff recommends approval of each of the following zoning ordinances",
        "    2.4  an ordinance rezoning 12 acres on Main Street",
      ]),
    ).toEqual(["2.4"]);
    expect(
      flagged([
        "The Board will hear public comment on each of the following ordinances",
        "8.  an ordinance rezoning 12 acres on Main Street",
      ]),
    ).toEqual(["8"]);
    // A count whose word the line above does not end with, and a citation with no citation word.
    expect(
      flagged([
        "The Board will hear public comment on each of the following ordinances",
        "(8) an ordinance rezoning 12 acres on Main Street",
        "The Board will hear public comment on each of the following ordinances",
        "9.1.2. an ordinance rezoning 12 acres on Main Street",
      ]),
    ).toEqual(["8", "9.1.2"]);
  });

  it("takes a count's word only as the last word, and a citation only under 'Section' in a citation's shape (review 3)", () => {
    const flagged = (prose: string[]) => check(ITEMS, agenda(prose), TREE).pdfNumbersNotInTree;
    expect(
      flagged([
        "2.  Public hearing on amendments to the Unified Development Code",
        "    2.4  an amendment to the sign regulations",
        "    The following ordinances amend the City of Springfield Municipal Code",
        "    2.5.1  an amendment to the fence regulations",
        "    The following ordinances amend the zoning rules in Section",
        "    2.6  an amendment to the parking regulations",
      ]),
    ).toEqual(["2.4", "2.5.1", "2.6"]);
    expect(
      flagged([
        "    Approve the minutes of the October 14 regular meeting as written",
        "    (10) amendments to the sign regulations",
        "    Variance requests concerning the maximum permitted fence height",
        "    (8) a variance for 412 Elm Street",
        "    The Board will consider the request (see the staff report and",
        "    9) a variance for 414 Elm Street",
      ]),
    ).toEqual(["10", "8", "9"]);
    // The real shapes still pass: "twenty five" as two words, and "§" before a citation.
    expect(
      flagged([
        "    Each speaker is allowed to address the Council for no more than twenty five",
        "    (25) minutes in total, and the Mayor may extend that time.",
        "    The variance is requested from the dimensional requirements of Zoning Code §",
        "    2103.A.4 to allow a wider driveway on the corner lot.",
      ]),
    ).toEqual([]);
  });

  it("still reads a wrapped prose number as an item when the tree has that number (nothing excused twice)", () => {
    const r = check(
      [...ITEMS, { itemNumber: "15", title: "Budget hearing" }],
      agenda([
        "    shall last no longer than fifteen",
        "    (15) minutes per speaker.",
        "15. Budget hearing",
      ]),
      [...TREE, "15"],
    );
    expect(r.verdict).toBe("match");
  });
});

describe("crosscheckAgenda: numbered lists outside the agenda and in the tree's own text (packet-sublists)", () => {
  const pad = "Board of Commissioners regular meeting agenda ".repeat(8);
  // `text`: the description of row `on` (default: the second row).
  const tree = (rows: [string | null, string][], text = "", on = 1): CrosscheckTree => ({
    rows: rows.map(([number, title], k) => ({ number, title, text: k === on ? text : "" })),
  });
  const check = (items: CrosscheckItem[], lines: string[], t: CrosscheckTree | null) =>
    crosscheckAgenda(
      items,
      [pad, ...lines].join("\n"),
      t?.rows.flatMap((r) => (r.number ? [r.number] : [])) ?? [],
      t,
    );
  // Prescott AZ's study sessions (2026-11, live): four rows, Adjournment last.
  const ROWS: [string | null, string][] = [
    ["1", "CALL TO ORDER"],
    ["2", "ROLL CALL"],
    ["3", "DISCUSSION"],
    ["3.A", "Presentation & Discussion Regarding the PFAS Roadmap Draft Final Report."],
    ["4", "ADJOURNMENT"],
  ];
  const ITEMS: CrosscheckItem[] = [
    { itemNumber: "3.A", title: "Presentation & Discussion Regarding the PFAS Roadmap Draft" },
  ];
  const AGENDA = [
    "1.   CALL TO ORDER",
    "2.   ROLL CALL",
    "3.   DISCUSSION",
    "     A.   Presentation & Discussion Regarding the PFAS Roadmap Draft Final Report.",
    "4.   ADJOURNMENT",
  ];

  it("excuses notices printed after the adjournment and call-in steps before the call to order", () => {
    const lines = [
      "Members of the public may join by phone:",
      "     1. Dial 1-872-242-7646",
      "     2. Enter Conference ID: 175 594 090#",
      ...AGENDA,
      "The Council may go into executive session for the following purposes:",
      "(5) Discussion or consultation with designated representatives of the city to consider its",
      "(6) Discussion, consultation or consideration for negotiations by the city or its designated",
      "\f   STAFF REPORT",
      "   1. The plan meets all applicable standards.",
    ];
    expect(check(ITEMS, lines, tree(ROWS))).toMatchObject({
      verdict: "match",
      pdfNumbersNotInTree: [],
    });
    // Without the raw tree's rows nothing is excused.
    expect(check(ITEMS, lines, null).pdfNumbersNotInTree).toEqual(
      expect.arrayContaining(["1", "2", "5", "6"]),
    );
  });

  it("still holds an item after the adjournment that continues the agenda's numbers in its style", () => {
    const r = check(
      ITEMS,
      [...AGENDA, "5.   EXECUTIVE SESSION: discussion of pending litigation"],
      tree(ROWS),
    );
    expect(r).toMatchObject({ verdict: "mismatch", pdfNumbersNotInTree: ["5"] });
  });

  it("still holds a number before the opening row's own number", () => {
    const rows: [string | null, string][] = [
      ["2", "CALL TO ORDER"],
      ["3", "DISCUSSION"],
      ["3.A", ROWS[3]![1]],
      ["4", "ADJOURNMENT"],
    ];
    const r = check(
      ITEMS,
      ["1.   PLEDGE OF ALLEGIANCE", "2.   CALL TO ORDER", ...AGENDA.slice(2)],
      tree(rows),
    );
    expect(r.pdfNumbersNotInTree).toEqual(["1"]);
  });

  it("bounds nothing when the tree does not open with an act, ends elsewhere, or adjourns to a session", () => {
    const after = ["(5) Discussion or consultation with designated representatives of the city"];
    // Truncated: the tree's last row is not the adjournment, so "4." is not the end.
    const cut = ROWS.slice(0, 4);
    expect(check(ITEMS, [...AGENDA, ...after], tree(cut)).pdfNumbersNotInTree).toContain("4");
    expect(check(ITEMS, [...AGENDA, ...after], tree(cut)).pdfNumbersNotInTree).toContain("5");
    const toSession: [string | null, string][] = [
      ...ROWS.slice(0, 4),
      ["4", "Adjourn to Closed Session"],
    ];
    const lines = [...AGENDA.slice(0, 4), "4.   Adjourn to Closed Session", ...after];
    expect(check(ITEMS, lines, tree(toSession)).pdfNumbersNotInTree).toEqual(["5"]);
    // Not opened by an act: lines before the first row stay unaccounted.
    const noAct: [string | null, string][] = [["1", "PROCLAMATIONS"], ...ROWS.slice(2)];
    const pre = ["     1. Dial 1-872-242-7646", "1.   PROCLAMATIONS", ...AGENDA.slice(2)];
    expect(check(ITEMS, pre, tree(noAct)).pdfNumbersNotInTree).toEqual([]);
    const pre2 = ["     2. Enter Conference ID: 175 594 090#", ...pre.slice(1)];
    expect(check(ITEMS, pre2, tree(noAct)).pdfNumbersNotInTree).toEqual(["2"]);
  });

  it("takes as the end only an adjournment printed after every other row", () => {
    // A notice that mentions "Adjournment" at a line start before the agenda's last row.
    const lines = [
      ...AGENDA.slice(0, 3),
      "Adjournment of the study session may follow the discussion.",
      "(7) Discussion or consultation with designated representatives of the city",
      ...AGENDA.slice(3),
    ];
    expect(check(ITEMS, lines, tree(ROWS)).pdfNumbersNotInTree).toEqual(["7"]);
  });

  it("excuses a list the tree holds in an item's text, and a row it prints with no number", () => {
    // Abington PA: the item's own text lists the topics; Highland Park IL: a variance list.
    const rows: [string | null, string][] = [
      [null, "CALL TO ORDER"],
      [null, "PRESENTATION"],
      ["a", "1. Approval of October meeting minutes 2. General Items 3. Guest Comments"],
      [null, "CLOSED SESSION PURSUANT TO GOVERNMENT CODE SECTION 54957"],
      [null, "ADJOURNMENT"],
    ];
    const text =
      "Request for: 1. a Variance from Ordinance §2103.A.Use A-22.1 to allow 2 stories and greater";
    const items: CrosscheckItem[] = [
      { itemNumber: "a", title: rows[2]![1] },
      { itemNumber: null, title: rows[3]![1] },
    ];
    const lines = [
      "CALL TO ORDER",
      "PRESENTATION",
      "a.   1. Approval of October meeting minutes",
      "         2. General Items",
      "         3. Guest Comments",
      "            1. a Variance from Ordinance §2103.A.Use A-22.1 to allow 2 stories and",
      "   1) CLOSED SESSION PURSUANT TO GOVERNMENT CODE SECTION 54957",
      "ADJOURNMENT",
    ];
    // The variance list is item a.'s own description: a is the row printed above it.
    expect(check(items, lines, tree(rows, text, 2))).toMatchObject({
      verdict: "match",
      pdfNumbersNotInTree: [],
    });
    // The same words in another row's text excuse nothing (review 3: quoted minutes).
    expect(check(items, lines, tree(rows, text, 1)).pdfNumbersNotInTree).toEqual(["1"]);
  });

  it("still holds a real sub-item the tree does not hold, and a short line it holds with no number", () => {
    // Heber City UT: the PDF lists items under a section the tree leaves empty.
    const rows: [string | null, string][] = [
      ["I", "Call To Order/Roll Call"],
      ["VI", "General Business"],
      ["VII", "Adjournment"],
    ];
    const lines = [
      "I.     Call To Order/Roll Call",
      "VI.    General Business",
      "       1. Balloon Saso Proposal (Adam Bunker, Airport Manager)",
      "       2. Grants",
      "VII.   Adjournment",
    ];
    // "Grants" is in the tree's text, but not after its number: short lines need the number.
    const r = check([], lines, tree(rows, "Grants are reviewed yearly"));
    expect(r.pdfNumbersNotInTree).toEqual(["1", "2"]);
  });

  it("lets one place in the tree's text account for one printed line only", () => {
    const rows: [string | null, string][] = [
      [null, "Call to Order"],
      [null, "Approval of the minutes of the regular meeting"],
      [null, "Adjournment"],
    ];
    const lines = [
      "Call to Order",
      "   1. Approval of the minutes of the regular meeting of October 5",
      "   2. Approval of the minutes of the regular meeting of October 19",
      "Adjournment",
    ];
    const items: CrosscheckItem[] = [{ itemNumber: null, title: rows[1]![1] }];
    expect(check(items, lines, tree(rows)).pdfNumbersNotInTree).toEqual(["2"]);
  });

  it("ends the agenda only at a line that is wholly an adjournment (review: A, A2)", () => {
    const rows: [string | null, string][] = [
      ["1", "Call to Order"],
      ["2", "Approval of Minutes"],
      ["3", "Adjourn to Closed Session"],
      ["5", "Adjourn"],
    ];
    const items: CrosscheckItem[] = [
      { itemNumber: "2", title: "Approval of Minutes" },
      { itemNumber: "3", title: "Adjourn to Closed Session" },
      { itemNumber: "5", title: "Adjourn" },
    ];
    const a = [
      "1.   Call to Order",
      "2.   Approval of Minutes",
      "3.   Adjourn to Closed Session",
      "4.   Closed Session: conference with legal counsel on pending litigation",
      "5.   Adjourn",
    ];
    expect(check(items, a, tree(rows)).pdfNumbersNotInTree).toEqual(["4"]);
    const a2 = [
      "1.   Call to Order",
      "2.   Approval of Minutes",
      "     Adjourned hearing from October 5 continued to this date",
      "4.   Ordinance 2026-14 amending the zoning code",
      "5.   Adjourn",
    ];
    const rows2: [string | null, string][] = [rows[0]!, rows[1]!, ["5", "Adjourn"]];
    expect(check(items.slice(0, 1), a2, tree(rows2)).pdfNumbersNotInTree).toEqual(["4"]);
  });

  it("opens the agenda only at an act printed before every other row (review: B)", () => {
    const rows: [string | null, string][] = [
      [null, "Call to Order"],
      ["1", "Approval of Minutes"],
      ["3", "Adjournment"],
    ];
    const lines = [
      "6:00 PM   CALL TO ORDER",
      "1.   Approval of Minutes",
      "2.   Resolution awarding the paving contract to ABC Paving",
      "3.   Adjournment",
      "\fMINUTES OF OCTOBER 5",
      "Call to Order: Mayor Smith called the meeting to order at 6:00 PM.",
    ];
    const items: CrosscheckItem[] = [{ itemNumber: "1", title: "Approval of Minutes" }];
    expect(check(items, lines, tree(rows)).pdfNumbersNotInTree).toEqual(["2"]);
    // An unnumbered opening act in an agenda numbered in digits excuses no digits before it.
    const early = ["2.   Closed session at 5 PM", "Call to Order", ...lines.slice(1, 4)];
    expect(check(items, early, tree(rows)).pdfNumbersNotInTree).toEqual(["2"]);
  });

  it("holds a number past the tree's own after an unnumbered adjournment (review: E)", () => {
    const rows: [string | null, string][] = [
      ["1", "Call to Order"],
      ["2", "Minutes"],
      [null, "Adjournment"],
    ];
    const lines = [
      "1.   Call to Order",
      "2.   Minutes",
      "Adjournment",
      "3.   Executive session on pending litigation",
      "Public comment may be sent in advance:",
      "     1. Email the clerk at least a day before the meeting",
    ];
    const items: CrosscheckItem[] = [{ itemNumber: "2", title: "Minutes" }];
    expect(check(items, lines, tree(rows)).pdfNumbersNotInTree).toEqual(["3"]);
  });

  it("does not take words in a description for a row, nor a sibling of the tree's own rows (review: C, D, G)", () => {
    const rows: [string | null, string][] = [
      ["1", "Call to Order"],
      ["2", "Contract award"],
      ["4", "Adjournment"],
    ];
    const items: CrosscheckItem[] = [{ itemNumber: "2", title: "Contract award" }];
    const memo =
      "Staff recommends a resolution approving contract with ABC Paving for road work, and prepares for the public hearing on the 2027 budget.";
    const c = [
      "1.   Call to Order",
      "2.   Contract award",
      "3.   Resolution approving contract with ABC",
      "     Paving for road work",
      "4.   Adjournment",
    ];
    expect(check(items, c, tree(rows, memo)).pdfNumbersNotInTree).toEqual(["3"]);
    const g = [...c.slice(0, 2), "3.   Public Hearing on the 2027 Budget", c[4]!];
    expect(check(items, g, tree(rows, memo)).pdfNumbersNotInTree).toEqual(["3"]);
    // Even printed after its number in a description, "3" between the tree's 2 and 4 is a row
    // it lacks.
    const listed = "3. Public Hearing on the 2027 Budget";
    expect(check(items, g, tree(rows, listed)).pdfNumbersNotInTree).toEqual(["3"]);
    // A consent agenda whose children the tree numbers: a 6.3 it lacks is held, listed or not.
    const consent: [string | null, string][] = [
      ["1", "Call to Order"],
      ["6", "Consent Agenda"],
      ["6.1", "Minutes of October 5"],
      ["6.2", "Payment of bills"],
      ["7", "Adjournment"],
    ];
    const d = [
      "1.   Call to Order",
      "6.   Consent Agenda",
      "     6.1  Minutes of October 5",
      "     6.2  Payment of bills",
      "     6.3  Contract with Smith Engineering for bridge design",
      "7.   Adjournment",
    ];
    const desc = "6.1 Minutes 6.2 Bills 6.3 Contract with Smith Engineering for bridge design";
    const consentItems: CrosscheckItem[] = [
      { itemNumber: "6.1", title: "Minutes of October 5" },
      { itemNumber: "6.2", title: "Payment of bills" },
    ];
    expect(check(consentItems, d, tree(consent, desc)).pdfNumbersNotInTree).toEqual(["6.3"]);
  });

  it("holds a child the tree lacks under a roman or lettered parent, listed or not (review 2: 1)", () => {
    const rows: [string | null, string][] = [
      ["I", "Call to Order"],
      ["VI", "Consent Agenda"],
      ["VI.1", "Minutes of October 5"],
      ["VI.2", "Payment of bills"],
      ["VII", "Adjournment"],
    ];
    const lines = [
      "I.   Call to Order",
      "VI.  Consent Agenda",
      "     1. Minutes of October 5",
      "     2. Payment of bills",
      "     3. Contract with Smith Engineering for bridge design",
      "VII. Adjournment",
    ];
    const items: CrosscheckItem[] = [
      { itemNumber: "VI.1", title: "Minutes of October 5" },
      { itemNumber: "VI.2", title: "Payment of bills" },
    ];
    const desc =
      "1. Minutes of October 5 2. Payment of bills 3. Contract with Smith Engineering for bridge design";
    expect(check(items, lines, tree(rows, desc)).pdfNumbersNotInTree).toEqual(["3"]);
  });

  it("lets one place account for one line even when phrases nest (review 2: 2)", () => {
    const rows: [string | null, string][] = [
      [null, "Call to Order"],
      [null, "Approval of the Minutes of October 19 Special Meeting"],
      [null, "Adjournment"],
    ];
    const lines = [
      "Call to Order",
      "   1. Approval of the Minutes",
      "   2. Approval of the Minutes of October 19 Special Meeting",
      "Adjournment",
    ];
    const items: CrosscheckItem[] = [{ itemNumber: null, title: rows[1]![1] }];
    expect(check(items, lines, tree(rows)).pdfNumbersNotInTree).toHaveLength(1);
  });

  it("takes a number in running text for no list number (review 2: 3)", () => {
    const rows: [string | null, string][] = [
      ["I", "Call To Order/Roll Call"],
      ["VI", "General Business"],
      ["VII", "Adjournment"],
    ];
    const lines = [
      "I.     Call To Order/Roll Call",
      "VI.    General Business",
      "       2. Grants",
      "VII.   Adjournment",
    ];
    const memo = "See Attachment 2 Grants spreadsheet for detail";
    expect(check([], lines, tree(rows, memo)).pdfNumbersNotInTree).toEqual(["2"]);
    // As a list number it is the row's own list.
    const list = "Topics: 1. Budget 2. Grants 3. Staffing";
    expect(check([], lines, tree(rows, list)).pdfNumbersNotInTree).toEqual([]);
  });

  it("holds a numbered line above a numbered call to order (review 2: 4)", () => {
    const rows: [string | null, string][] = [
      ["1", "Call to Order"],
      ["2", "Minutes"],
      ["3", "Adjournment"],
    ];
    const lines = [
      "5:30 PM CLOSED SESSION",
      "2.   Conference with real property negotiators for 100 Main Street",
      "1.   Call to Order",
      "2.   Minutes",
      "3.   Adjournment",
      "Notice: 7.1 of the rules applies.",
      "     7.1  Speakers sign in at the door",
    ];
    const items: CrosscheckItem[] = [{ itemNumber: "2", title: "Minutes" }];
    // "2" is one of the tree's numbers (printed), so the pre line is caught by the item check
    // elsewhere; a number the tree lacks above the call to order is held.
    const r = check(
      items,
      ["4.   Conference with real property negotiators", ...lines.slice(2)],
      tree(rows),
    );
    expect(r.pdfNumbersNotInTree).toEqual(["4"]);
    // After the adjournment, a sub-number whose parent the tree lacks is a notice.
    expect(check(items, lines.slice(2), tree(rows)).pdfNumbersNotInTree).toEqual([]);
  });

  it("holds a lettered child the tree lacks beside its lettered siblings (review 3: 1)", () => {
    const rows: [string | null, string][] = [
      ["1", "Call to Order"],
      ["4", "Consent"],
      ["4.a", "Minutes of October 5"],
      ["4.b", "Budget amendment to fund the Contract with Smith Engineering for bridge design"],
      ["5", "Adjournment"],
    ];
    const lines = [
      "1.   Call to Order",
      "4.   Consent",
      "     4.a  Minutes of October 5",
      "     4.b  Budget amendment to fund the Contract with Smith Engineering for bridge design",
      "     4.c  Contract with Smith Engineering for bridge design",
      "5.   Adjournment",
    ];
    const items: CrosscheckItem[] = [
      { itemNumber: "4.a", title: rows[2]![1] },
      { itemNumber: "4.b", title: rows[3]![1] },
    ];
    expect(check(items, lines, tree(rows)).pdfNumbersNotInTree).toEqual(["4.c"]);
  });

  it("does not let quoted minutes in another row excuse a line (review 3: 2)", () => {
    const rows: [string | null, string][] = [
      ["1", "Call to Order"],
      ["2", "Approval of Minutes"],
      ["7", "New Business"],
      ["8", "Adjournment"],
    ];
    const minutes =
      "Minutes of October 5: 7.1 Award bid for Main Street paving to ABC Paving. Carried.";
    const lines = [
      "1.   Call to Order",
      "2.   Approval of Minutes",
      "7.   New Business",
      "     7.1  Award bid for Main Street paving to ABC Paving",
      "8.   Adjournment",
    ];
    const items: CrosscheckItem[] = [{ itemNumber: "2", title: "Approval of Minutes" }];
    expect(check(items, lines, tree(rows, minutes, 1)).pdfNumbersNotInTree).toEqual(["7.1"]);
    // Row 7's own text listing it is that row's list.
    expect(check(items, lines, tree(rows, minutes, 2)).pdfNumbersNotInTree).toEqual([]);
  });

  it("lets no part of a row's name account for two lines (review 3: 3)", () => {
    const rows: [string | null, string][] = [
      [null, "Call to Order"],
      [null, "Public Hearing on Ordinance 2026-14 Amending the Zoning Code for Short Term Rentals"],
      [null, "Adjournment"],
    ];
    const lines = [
      "Call to Order",
      "   1. Public Hearing on Ordinance 2026-14",
      "   2. Amending the Zoning Code for Short Term Rentals",
      "   3. Ordinance 2026-14 Amending the Zoning Code",
      "Adjournment",
    ];
    const r = check([{ itemNumber: null, title: rows[1]![1] }], lines, tree(rows));
    expect(r.pdfNumbersNotInTree).toEqual(["3"]);
  });

  it("never excuses a line whose words open a numbered row's title (Clovis CA: two permits, one row)", () => {
    const title =
      "Consider Approval, Res. 26-___, CUP2026-009, Adopting a Class 1 Categorical Exemption";
    const rows: [string | null, string][] = [
      [null, "Call to Order"],
      [null, "Public Hearings"],
      ["2", title],
      [null, "Adjournment"],
    ];
    const lines = [
      "Call to Order",
      "Public Hearings",
      "     2.     Consider Approval, Res. 26-___, CUP2026-007, Adopting a Class 32 Categorical",
      "     3.     Consider Approval, Res. 26-___, CUP2026-009, Adopting a Class 1 Categorical",
      "Adjournment",
    ];
    const r = check([{ itemNumber: "2", title }], lines, tree(rows));
    expect(r.pdfNumbersNotInTree).toEqual(["3"]);
    expect(r.verdict).toBe("mismatch");
  });
});

describe("recordAgendaCrosscheck and the publishing gate", () => {
  it("stores the PDF raw, records a match for the current tree, and lets that tree through", async () => {
    const { db, sqlite } = await seeded();
    const b = bucket();
    // Before any check: CivicClerk items are held, other platforms pass.
    expect(publishable(sqlite)).toEqual([{ platform: "legistar", n: 1 }]);
    const out = await recordAgendaCrosscheck(db, b.r2, {
      meetingId: 1,
      url: AGENDA_URL,
      contentType: "application/pdf",
      pdf: PDF,
      text: AMARILLO,
    });
    expect(out).toMatchObject({
      verdict: "match",
      found: TREE.length,
      treeKey: `${TREE.length}:0:x`,
    });
    expect(b.puts[0]).toMatch(
      /^sources\/agenda_pdf_civicclerk\/\d{4}-\d{2}-\d{2}\/amarillotx-3001\.pdf$/,
    );
    expect(
      sqlite
        .prepare(`SELECT source, source_url FROM source_snapshots WHERE id = ?`)
        .get(out.snapshotId),
    ).toEqual({ source: "agenda_pdf_civicclerk", source_url: AGENDA_URL });
    const run = sqlite
      .prepare(`SELECT status, subject_id, detail FROM flow_runs WHERE flow = ?`)
      .get(AGENDA_CROSSCHECK_FLOW)!;
    expect(run.status).toBe("match");
    expect(run.subject_id).toBe("meeting:1");
    expect(JSON.parse(String(run.detail))).toMatchObject({
      snapshotId: out.snapshotId,
      treeKey: `${TREE.length}:0:x`,
    });
    expect(publishable(sqlite)).toEqual([
      { platform: "civicclerk", n: TREE.length },
      { platform: "legistar", n: 1 },
    ]);
  });

  it("holds a tree that changed after its match, and a tree whose latest verdict is a mismatch", async () => {
    const { db, sqlite, run } = await seeded();
    const input = { meetingId: 1, url: AGENDA_URL, contentType: "", pdf: PDF, text: AMARILLO };
    await recordAgendaCrosscheck(db, bucket().r2, input);
    // A re-read (even one whose response repeats an earlier file, deduplicated to an old
    // snapshot): the match was for the tree before it.
    run(
      `INSERT INTO flow_runs (flow, subject_id, status, method, detail, ran_at)
       VALUES ('agenda_items_load', 'meeting:1', 'loaded', 'items', '{"snapshotId":2}', 'x')`,
    );
    expect(publishable(sqlite)).toEqual([{ platform: "legistar", n: 1 }]);
    expect(await agendaCrosscheckStatus(db, new Date("2026-12-02T12:00:00Z"))).toMatchObject({
      stale: 1,
      unchecked: 0,
      match: 0,
    });
    // Checked again: a match for the new tree.
    await recordAgendaCrosscheck(db, bucket().r2, input);
    expect(publishable(sqlite)[0]).toEqual({ platform: "civicclerk", n: TREE.length });
    // A read that rewrote an item but failed before recording its run still moves the key.
    run(
      `UPDATE agenda_items SET title = title || ' (rev)', updated_at = 'y' WHERE vendor_item_id = 'c5'`,
    );
    expect(publishable(sqlite)).toEqual([{ platform: "legistar", n: 1 }]);
    run(`UPDATE agenda_items SET title = substr(title, 1, length(title) - 6), updated_at = 'x'
         WHERE vendor_item_id = 'c5'`);
    expect(publishable(sqlite)[0]).toEqual({ platform: "civicclerk", n: TREE.length });
    // An item marked superseded changes the tree too.
    run(`UPDATE agenda_items SET superseded_at = 'x' WHERE vendor_item_id = 'c0'`);
    expect(publishable(sqlite)).toEqual([{ platform: "legistar", n: 1 }]);
    run(`UPDATE agenda_items SET superseded_at = NULL WHERE vendor_item_id = 'c0'`);
    // The meeting now links to a revised agenda: the match was for the old PDF.
    run(`UPDATE meetings SET agenda_url = ? WHERE id = 1`, `${AGENDA_URL}2`);
    expect(publishable(sqlite)).toEqual([{ platform: "legistar", n: 1 }]);
    expect(
      (await listCrosscheckMeetings(db, { afterId: 0, limit: 9, pendingOnly: true, tenant: null }))
        .length,
    ).toBe(1);
    run(`UPDATE meetings SET agenda_url = ? WHERE id = 1`, AGENDA_URL);
    expect(publishable(sqlite)[0]).toEqual({ platform: "civicclerk", n: TREE.length });
    // A later mismatch (the tree renumbered upstream) holds it again; a fetch failure after a
    // match changes nothing.
    run(`UPDATE agenda_items SET item_number = '24' WHERE vendor_item_id = 'c23'`);
    const mis = await recordAgendaCrosscheck(db, bucket().r2, input);
    expect(mis.verdict).toBe("mismatch");
    expect(publishable(sqlite)[0]).toEqual({ platform: "civicclerk", n: TREE.length - 1 });
    run(`UPDATE agenda_items SET item_number = '6.2' WHERE vendor_item_id = 'c23'`);
    await recordAgendaCrosscheck(db, bucket().r2, input);
    await recordAgendaCrosscheckFailure(db, { meetingId: 1, url: AGENDA_URL, reason: "http_500" });
    expect(publishable(sqlite)[0]).toEqual({ platform: "civicclerk", n: TREE.length });
  });

  it("publishes every CivicClerk item with its label, and never a template", async () => {
    const { db, sqlite, run } = await seeded();
    const input = { meetingId: 1, url: AGENDA_URL, contentType: "", pdf: PDF, text: AMARILLO };
    const live = Number(
      sqlite.prepare(`SELECT COUNT(*) n FROM agenda_items WHERE superseded_at IS NULL`).get()!.n,
    );
    const others = live - TREE.length - 1; // other CivicClerk meetings' items, never checked
    const want = (label: string) => {
      const w: Record<string, number> = { not_needed: 1, not_checked: others };
      w[label] = (w[label] ?? 0) + TREE.length;
      return Object.fromEntries(Object.entries(w).filter(([, n]) => n > 0));
    };
    expect(labels(sqlite)).toEqual(want("not_checked"));
    await recordAgendaCrosscheck(db, bucket().r2, input);
    expect(labels(sqlite)).toEqual(want("matched"));
    // The agenda is revised: the match was for the old one.
    run(`UPDATE meetings SET agenda_url = ? WHERE id = 1`, `${AGENDA_URL}2`);
    expect(labels(sqlite)).toEqual(want("not_checked"));
    run(`UPDATE meetings SET agenda_url = ? WHERE id = 1`, AGENDA_URL);
    run(`UPDATE agenda_items SET item_number = '24' WHERE vendor_item_id = 'c23'`);
    await recordAgendaCrosscheck(db, bucket().r2, input);
    // One item off: it is not_matched, the others are.
    const oneOff = { matched: TREE.length - 1, not_checked: others, not_matched: 1, not_needed: 1 };
    expect(labels(sqlite)).toEqual(
      Object.fromEntries(Object.entries(oneOff).filter(([, n]) => n > 0)),
    );
    // A verdict that names only some of its misses cannot tell the items apart.
    run(`UPDATE flow_runs SET detail = json_set(detail, '$.missingCount', 11)
         WHERE flow = 'agenda_crosscheck'`);
    expect(labels(sqlite)).toEqual(want("not_matched"));
    // A scan says nothing about the items; a template keeps them out, even once it is stale.
    run(`UPDATE flow_runs SET status = 'unreadable' WHERE flow = 'agenda_crosscheck'`);
    expect(labels(sqlite)).toEqual(want("not_checked"));
    run(`UPDATE flow_runs SET status = 'template' WHERE flow = 'agenda_crosscheck'`);
    const without = Object.fromEntries(
      Object.entries({ not_checked: others, not_needed: 1 }).filter(([, n]) => n > 0),
    );
    expect(labels(sqlite)).toEqual(without);
    // A later agenda that is a scan clears nothing.
    run(`INSERT INTO flow_runs (flow, subject_id, status, method, detail, ran_at)
         VALUES ('agenda_crosscheck', 'meeting:1', 'unreadable', 'pdf', '{}', 'x')`);
    expect(labels(sqlite)).toEqual(without);
    run(`UPDATE agenda_items SET updated_at = 'z' WHERE vendor_item_id = 'c5'`);
    expect(labels(sqlite)).toEqual(without);
  });

  it("has a meaning for every label the SQL can give", () => {
    const given = [...agendaCheckSql("i").matchAll(/(?:THEN|ELSE|agenda_url\),) '(\w+)'/g)].map(
      (m) => m[1]!,
    );
    expect([...new Set(given)].sort()).toEqual(Object.keys(AGENDA_CHECKS).sort());
  });

  it("reads the PDF's numbered lines against the raw tree the latest items read stored", async () => {
    const { db, run } = await seeded();
    // The agenda also prints "7. Call to Order", a section the tree holds with nothing under it
    // (the parser keeps no item for it): known from the raw tree, not from the stored items.
    const text = `${AMARILLO}\n7. Call to Order\n`;
    const input = { meetingId: 1, url: AGENDA_URL, contentType: "", pdf: PDF, text };
    const first = await recordAgendaCrosscheck(db, bucket().r2, input);
    expect(first).toMatchObject({ verdict: "mismatch", pdfNumbersNotInTree: ["7"] });
    run(
      `INSERT INTO source_snapshots (id, source, source_url, r2_key, sha256, bytes, fetched_at)
       VALUES (70, 'agenda_items_civicclerk', 'https://x.example/', 'tree.json', 'h70', 1, 'x')`,
    );
    run(
      `INSERT INTO flow_runs (flow, subject_id, status, method, detail, ran_at)
       VALUES ('agenda_items_load', 'meeting:1', 'loaded', 'items', '{"snapshotId":70}', 'x')`,
    );
    const tree = JSON.stringify({
      items: [
        {
          agendaObjectItemOutlineNumber: "7.",
          agendaObjectItemName: "Call to Order",
          childItems: [],
        },
        { agendaObjectItemOutlineNumber: "8.", isDeleted: true, childItems: [] },
      ],
    });
    const second = await recordAgendaCrosscheck(db, bucket({ "tree.json": tree }).r2, input);
    expect(second).toMatchObject({ verdict: "match", pdfNumbersNotInTree: [] });
    // An unreadable raw file falls back to the items' numbers: held, never let through.
    const third = await recordAgendaCrosscheck(db, bucket({ "tree.json": "{" }).r2, input);
    expect(third.verdict).toBe("mismatch");
  });

  it("excuses a list the raw tree holds in a row's description, read from R2", async () => {
    const { db, run } = await seeded();
    const input = {
      meetingId: 1,
      url: AGENDA_URL,
      contentType: "",
      pdf: PDF,
      text: `${AMARILLO}\nWORK SESSION\n   27.4. Grant Opportunities for the leased space and the trails\n`,
    };
    run(
      `INSERT INTO source_snapshots (id, source, source_url, r2_key, sha256, bytes, fetched_at)
       VALUES (71, 'agenda_items_civicclerk', 'https://x.example/', 'tree.json', 'h71', 1, 'x')`,
    );
    run(
      `INSERT INTO flow_runs (flow, subject_id, status, method, detail, ran_at)
       VALUES ('agenda_items_load', 'meeting:1', 'loaded', 'items', '{"snapshotId":71}', 'x')`,
    );
    const raw = (description: string) =>
      JSON.stringify({
        items: [
          {
            agendaObjectItemOutlineNumber: "",
            agendaObjectItemName: "Work Session",
            agendaObjectItemDescription: description,
            childItems: [],
          },
        ],
      });
    const heldAgain = await recordAgendaCrosscheck(
      db,
      bucket({ "tree.json": raw("<p>Topics to be set.</p>") }).r2,
      input,
    );
    expect(heldAgain).toMatchObject({ verdict: "mismatch", pdfNumbersNotInTree: ["27.4"] });
    const excused = await recordAgendaCrosscheck(
      db,
      bucket({
        "tree.json": raw(
          "<ol><li>Trails</li></ol><p>27.4 Grant Opportunities for the leased space and the trails</p>",
        ),
      }).r2,
      input,
    );
    expect(excused).toMatchObject({ verdict: "match", pdfNumbersNotInTree: [] });
  });

  it("refuses a URL that is not the meeting's agenda, a non-CivicClerk meeting and a non-PDF", async () => {
    const { db } = await seeded();
    const base = { meetingId: 1, url: AGENDA_URL, contentType: "", pdf: PDF, text: AMARILLO };
    await expect(
      recordAgendaCrosscheck(db, bucket().r2, { ...base, url: `${AGENDA_URL}x` }),
    ).rejects.toThrow(/published agenda/);
    await expect(
      recordAgendaCrosscheck(db, bucket().r2, {
        ...base,
        meetingId: 4,
        url: "https://roundrock.example/a.pdf",
      }),
    ).rejects.toThrow(/only CivicClerk/);
    await expect(
      recordAgendaCrosscheck(db, bucket().r2, { ...base, pdf: new TextEncoder().encode("<html>") }),
    ).rejects.toThrow(/not a PDF/);
    await expect(
      recordAgendaCrosscheck(db, bucket().r2, { ...base, meetingId: 99 }),
    ).rejects.toThrow(/unknown meeting/);
    await expect(
      recordAgendaCrosscheckFailure(db, { meetingId: 1, url: AGENDA_URL, reason: "a b" }),
    ).rejects.toThrow(/short token/);
  });
});

describe("crosscheck-v2: printing styles read from the backfill's mismatches", () => {
  const pad = "Board of Commissioners regular meeting agenda ".repeat(8);
  const check = (items: CrosscheckItem[], lines: string[], tree: string[] = []) =>
    crosscheckAgenda(items, [pad, ...lines].join("\n"), tree);

  it("skips a time printed between the number and the title (Mitchell SD)", () => {
    const lines = [
      "1.   5:15 PM Call to Order",
      "2.   Library - Roll Call",
      "3.   10:30 a.m. Approval of Agenda",
    ];
    const items = [
      { itemNumber: "1", title: "Call to Order" },
      { itemNumber: "2", title: "Library - Roll Call" },
      { itemNumber: "3", title: "Approval of Agenda" },
    ];
    expect(check(items, lines, ["1", "2", "3"]).verdict).toBe("match");
    // Only a time: "1. 2026 Budget" is not "Budget", and the number must still be the item's.
    expect(check([{ itemNumber: "1", title: "Budget" }], ["1.   2026 Budget"], ["1"]).verdict).toBe(
      "mismatch",
    );
    expect(
      check(
        [
          { itemNumber: "2", title: "Call to Order" },
          { itemNumber: "1", title: "Library - Roll Call" },
        ],
        lines.slice(0, 2),
        ["1", "2"],
      ).missing,
    ).toHaveLength(2);
  });

  it("skips a file number that opens with letters and a hyphen (Abington PA: BOC-01-010826)", () => {
    const lines = [
      "CONSENT AGENDA",
      "   a.   BOC-01-010826    Motion to approve the Minutes from the Board of Commissioners",
      "                         Regular Meeting of December 11, 2025.",
      "FINANCE COMMITTEE",
      "   a.   FC-01-010826    Motion to approve the November 2025 expenditures",
    ];
    const items = [
      { itemNumber: "a", title: "Motion to approve the Minutes from the Board of Commissioners" },
      { itemNumber: "a", title: "Motion to approve the November 2025 expenditures" },
    ];
    expect(check(items, lines, ["a"]).verdict).toBe("match");
    // A wrong letter is still refused.
    expect(
      check([{ ...items[0]!, itemNumber: "b" }], lines, ["a", "b"]).missing.map((m) => m.reason),
    ).toEqual(["number"]);
  });

  it("reads a number restarting per committee behind its abbreviation (Brecksville OH: 'B&G 1.')", () => {
    const lines = [
      "BUILDING & GROUNDS COMMITTEE",
      "     B&G 1. Committee Meeting Minutes Buildings & Grounds",
      "     B&G 2. Remove from the Table - Motion to remove Resolution 5755",
      "FINANCE COMMITTEE",
      "     FIN 1.     Committee Meeting Minutes Finance",
    ];
    const items = [
      { itemNumber: "1", title: "Committee Meeting Minutes Buildings & Grounds" },
      { itemNumber: "2", title: "Remove from the Table - Motion to remove Resolution 5755" },
      { itemNumber: "1", title: "Committee Meeting Minutes Finance" },
    ];
    expect(check(items, lines, ["1", "2"]).verdict).toBe("match");
    // The number must still be the item's own: "FIN 1." is not item 2.
    expect(
      check([{ itemNumber: "2", title: "Committee Meeting Minutes Finance" }], lines, ["1", "2"])
        .missing,
    ).toHaveLength(1);
    // Only a short capitalised abbreviation: a sentence's words before a number are not one.
    expect(
      check(
        [{ itemNumber: "1", title: "Committee Meeting Minutes Finance" }],
        ["     The Board 1. Committee Meeting Minutes Finance"],
        ["1"],
      ).verdict,
    ).toBe("mismatch");
  });

  it("reads a flat child under its flat parent below a less indented grandparent (Pinehurst NC)", () => {
    const lines = [
      "4.   Motion to Approve Consent Agenda",
      "     A.   Approval of Village Council Meeting Minutes",
      "",
      "     1.   March 24, 2026, Regular Meeting Minutes",
      "",
      "     2.   March 24, 2026, Work Session Minutes",
    ];
    const items = [
      { itemNumber: "4.A.1", title: "March 24, 2026, Regular Meeting Minutes" },
      { itemNumber: "4.A.2", title: "March 24, 2026, Work Session Minutes" },
    ];
    const tree = ["4", "4.A", "4.A.1", "4.A.2"];
    expect(check(items, lines, tree).verdict).toBe("match");
    // Under another grandparent ("5." over "A."), or another parent ("B."), it is not 4.A.1.
    const under5 = ["5." + lines[0]!.slice(2), ...lines.slice(1)];
    expect(check(items, under5, ["5", "5.A", ...tree]).missing).toHaveLength(2);
    const underB = [lines[0]!, lines[1]!.replace("A.", "B."), ...lines.slice(2)];
    expect(check(items, underB, [...tree, "4.B"]).missing).toHaveLength(2);
  });

  it("never takes a list's first entry for a bare number's title when the list goes on (review)", () => {
    const head = ["1. Call to Order", "2. Approval of the Minutes of October", "3."];
    const items = [
      { itemNumber: "1", title: "Call to Order" },
      { itemNumber: "2", title: "Approval of the Minutes of October" },
      { itemNumber: "3", title: "Resolution approving contract with Acme Paving" },
      { itemNumber: "4", title: "Adjournment" },
    ];
    for (const [a, b] of [
      ["a.", "b."],
      ["1.", "2."],
    ]) {
      const lines = [
        ...head,
        `   ${a} Resolution approving contract with Acme Paving`,
        `   ${b} Resolution approving contract with Zenith Roofing`,
        "4. Adjournment",
      ];
      expect(check(items, lines, ["1", "2", "3", "4"]).verdict, a).toBe("mismatch");
    }
    // Whatever the list's indent against the bare number's (review 2).
    for (const [n, a, b] of [
      ["3.", "a. ", "b. "],
      ["      3.", "   a. ", "   b. "],
      ["3.", "   a. ", "b. "],
    ] as const) {
      const lines = [
        ...head.slice(0, 2),
        n,
        `${a}Resolution approving contract with Acme Paving`,
        `${b}Resolution approving contract with Zenith Roofing`,
        "4. Adjournment",
      ];
      expect(check(items, lines, ["1", "2", "3", "4"]).verdict, JSON.stringify(n + a)).toBe(
        "mismatch",
      );
    }
  });

  it("holds an abbreviated line the tree lacks, and a capitalised word used once (review)", () => {
    const lines = [
      "BUILDING & GROUNDS COMMITTEE",
      "     B&G 1. Committee Meeting Minutes Buildings & Grounds",
      "     B&G 2. Remove from the Table - Motion to remove Resolution 5755",
      "     B&G 3. Approve purchase of a new mower for the parks department",
      "FINANCE COMMITTEE",
      "     FIN 1.     Committee Meeting Minutes Finance",
    ];
    const items = [
      { itemNumber: "1", title: "Committee Meeting Minutes Buildings & Grounds" },
      { itemNumber: "2", title: "Remove from the Table - Motion to remove Resolution 5755" },
      { itemNumber: "1", title: "Committee Meeting Minutes Finance" },
    ];
    const r = check(items, lines, ["1", "2"]);
    expect(r.verdict).toBe("mismatch");
    expect(r.pdfNumbersNotInTree).toEqual(["B&G 3"]);
    // A column start on an abbreviated line does not claim it (review 2).
    const col = check(
      [
        { itemNumber: "1", title: "Committee Meeting Minutes Buildings & Grounds" },
        { itemNumber: "7", title: "Budget amendment for fire dept" },
      ],
      [
        "B&G 1. Committee Meeting Minutes Buildings & Grounds",
        "B&G 2. Approve purchase of a new mower for parks      7. Budget amendment for fire dept",
      ],
      ["1", "7"],
    );
    expect(col.pdfNumbersNotInTree).toEqual(["B&G 2"]);
    // A capitalised word and a number with no closing dot is a date or a room, not a number.
    expect(
      check(
        [
          { itemNumber: "1", title: "Call to Order" },
          { itemNumber: "2", title: "Approval of Minutes" },
        ],
        [
          "JUNE 10 2026 REGULAR MEETING",
          "ROOM 201 City Hall",
          "1. Call to Order",
          "2. Approval of Minutes",
        ],
        ["1", "2"],
      ).verdict,
    ).toBe("match");
    // One abbreviation printed once is a word, not a numbering scheme.
    expect(
      check(
        [{ itemNumber: "3", title: "Approve the budget amendment for fire" }],
        ["NOTE 3. Approve the budget amendment for fire"],
        ["3"],
      ).verdict,
    ).toBe("mismatch");
  });

  it("reads a number printed alone on its line over the title (Hamden CT)", () => {
    const lines = [
      "3.   APPROVAL OF PREVIOUS MEETING MINUTES",
      "      1.",
      "              1. May 13th, 2026",
      "",
      "      2.",
      "              1. June 10th,2026",
      "",
      "4.   SPECIAL AGENDA",
      "      1.",
      "           MAYOR ADAM SENDROFF'S PRESENTATION OF THE FY26/27 PROPOSED",
      "           BUDGET.",
      "",
      "      2. RECEIVE MAYOR'S PROPOSED BUDGET FOR THE FISCAL YEAR 26/27.",
    ];
    const items = [
      { itemNumber: "3.1", title: "May 13th, 2026" },
      { itemNumber: "3.2", title: "June 10th,2026" },
      {
        itemNumber: "4.1",
        title: "MAYOR ADAM SENDROFF'S PRESENTATION OF THE FY26/27 PROPOSED BUDGET.",
      },
      { itemNumber: "4.2", title: "RECEIVE MAYOR'S PROPOSED BUDGET FOR THE FISCAL YEAR 26/27." },
    ];
    expect(check(items, lines, ["3", "3.1", "3.2", "4", "4.1", "4.2"]).verdict).toBe("match");
    // The wrong number is still refused: 3.2's title is printed under the bare "2.", not "1.".
    const swapped = [
      { itemNumber: "3.1", title: "June 10th,2026" },
      { itemNumber: "3.2", title: "May 13th, 2026" },
      ...items.slice(2),
    ];
    expect(check(swapped, lines, ["3", "3.1", "3.2", "4", "4.1", "4.2"]).missing).toHaveLength(2);
    // A bare number over a line that starts with another item's number is not that title's.
    expect(
      check(
        [{ itemNumber: "1", title: "Budget hearing" }],
        ["      1.", "      2. Budget hearing"],
        ["1", "2"],
      ).verdict,
    ).toBe("mismatch");
  });
});

describe("template trees and section-only topics (crosscheck-v2)", () => {
  it("knows a template's blanks: underscores standing for a word, date placeholders", () => {
    for (const t of [
      "This meeting will be held on ____ at ____. Location: Council Chambers, 149 Main Street",
      "______",
      "APPROVAL OF MINUTES: MONTH DD, YYYY",
      "Approval of the minutes of XX/XX/XXXX",
      "Minutes of the __/__/2026 meeting",
    ]) {
      expect(hasTemplateBlank(t), t).toBe(true);
    }
    for (const t of [
      // Clovis CA prints the blank itself: a resolution number to be assigned, not a template.
      "Consider Approval, Res. 26-___, CUP2026-001",
      "Approval of Minutes",
      "Ord. 2026_04 adopting the budget",
      "Month-end report",
      "",
    ]) {
      expect(hasTemplateBlank(t), t).toBe(false);
    }
  });

  const watertown: CrosscheckItem[] = [
    { itemNumber: "1.A", title: "This meeting will be held on ____ at ____. Location: Council" },
    { itemNumber: "1.B", title: "Public may comment through email: clerk@example.gov" },
    { itemNumber: "1.C", title: "Please Visit the Traffic Commission Website here" },
  ];
  const res = (verdict: "match" | "mismatch", found: number) => ({ verdict, found });

  it("calls a tree a template only when nothing of it is printed and every row is a template row", () => {
    const repeated = new Set(watertown.slice(1).map((i) => i.title));
    expect(isTemplateTree(watertown, res("mismatch", 0), repeated)).toBe(true);
    // The repeated rows alone (no blank) still make a template when none is printed.
    expect(isTemplateTree(watertown.slice(1), res("mismatch", 0), repeated)).toBe(true);
    // One row that is neither repeated nor blank: a real tree (or the wrong PDF), not a template.
    expect(isTemplateTree(watertown, res("mismatch", 0), new Set([watertown[1]!.title]))).toBe(
      false,
    );
    // Rows of it are printed and none holds a blank: a mismatch to read, not a template.
    expect(isTemplateTree(watertown.slice(1), res("mismatch", 1), repeated)).toBe(false);
    // With a blank row unfilled, the printed rows are the template's standing text (Watertown's
    // email line): still the template.
    expect(isTemplateTree(watertown, res("mismatch", 2), repeated)).toBe(true);
    expect(isTemplateTree([], res("mismatch", 0), repeated)).toBe(false);
  });

  it("never turns a match into a template (review: a standing agenda with one blank)", () => {
    const repeated = new Set(watertown.slice(1).map((i) => i.title));
    // A tree that matches its PDF is the published agenda, blanks and all: held only by mismatch.
    expect(isTemplateTree(watertown, res("match", 3), repeated)).toBe(false);
    // Standing rows that repeat every meeting and are all printed: a real agenda.
    const standing = watertown.slice(1);
    expect(isTemplateTree(standing, res("match", 2), repeated)).toBe(false);
    // A blank in one row of a tree with real rows: not a template.
    expect(
      isTemplateTree(
        [watertown[0]!, { itemNumber: "2", title: "Award of the paving contract" }],
        res("match", 2),
        repeated,
      ),
    ).toBe(false);
  });

  it("lists the numbered topics the tree holds with nothing under them and no item", () => {
    const tree: CrosscheckTree = {
      rows: [
        { number: "1", title: "Call to Order", kids: 0 },
        { number: "4", title: "Consent Agenda", kids: 2 },
        { number: "4.A", title: "Minutes", kids: 0 },
        { number: "4.B", title: "Claims", kids: 0 },
        { number: "5", title: "Discussion of and action on appointment to fill vacancy", kids: 0 },
        { number: null, title: "Adjournment", kids: 0 },
        { number: "6", title: "Old row read before kids were counted" },
        { number: "7", title: "______", kids: 0 },
      ],
    };
    const items = [
      { itemNumber: "4.A", title: "Minutes" },
      { itemNumber: "4.B", title: "Claims" },
    ];
    expect(sectionOnlyTopics(items, tree)).toEqual([
      { number: "1", title: "Call to Order" },
      { number: "5", title: "Discussion of and action on appointment to fill vacancy" },
    ]);
    // A Parker-style tree whose numbered rows are its items lists none.
    expect(
      sectionOnlyTopics([{ itemNumber: "1", title: "Call to Order" }], {
        rows: [{ number: "1", title: "Call to Order", kids: 0 }],
      }),
    ).toEqual([]);
    expect(sectionOnlyTopics(items, null)).toEqual([]);
  });

  it("records a template verdict (never publishable, counted apart) and section-only topics", async () => {
    const { db, sqlite, run } = await seeded();
    // A PDF that prints nothing of the tree.
    const other = "Notice of a special meeting of the parks board. ".repeat(10);
    const input = { meetingId: 1, url: AGENDA_URL, contentType: "", pdf: PDF, text: other };
    const first = await recordAgendaCrosscheck(db, bucket().r2, input);
    expect(first).toMatchObject({ verdict: "mismatch", found: 0 });
    // The same titles live in TEMPLATE_MIN_MEETINGS other meetings of the tenant: a template.
    for (let k = 0; k < TEMPLATE_MIN_MEETINGS; k++) {
      const id = 10 + k;
      run(
        `INSERT INTO meetings (id, meeting_source_id, government_id, platform, vendor_event_id,
                               meeting_date, agenda_url, snapshot_id, first_seen_at, updated_at)
         VALUES (?, 1, '1', 'civicclerk', ?, '2026-09-01', NULL, 1, 'x', 'x')`,
        id,
        `t${id}`,
      );
      TREE.forEach((item, j) =>
        run(
          `INSERT INTO agenda_items (meeting_id, government_id, platform, vendor_item_id,
                                     title, snapshot_id, first_seen_at, updated_at)
           VALUES (?, '1', 'civicclerk', ?, ?, 2, 'x', 'x')`,
          id,
          `t${id}-${j}`,
          item.title,
        ),
      );
      // Before the last copy, fewer than TEMPLATE_MIN_MEETINGS others hold them: a mismatch.
      if (k === TEMPLATE_MIN_MEETINGS - 2) {
        expect((await recordAgendaCrosscheck(db, bucket().r2, input)).verdict).toBe("mismatch");
      }
    }
    const second = await recordAgendaCrosscheck(db, bucket().r2, input);
    expect(second.verdict).toBe("template");
    const latest = sqlite
      .prepare(`SELECT status FROM flow_runs WHERE flow = ? ORDER BY id DESC LIMIT 1`)
      .get(AGENDA_CROSSCHECK_FLOW)!;
    expect(latest.status).toBe("template");
    expect(publishable(sqlite)).toEqual([{ platform: "legistar", n: 1 }]);
    expect(await agendaCrosscheckStatus(db, new Date("2026-12-02T12:00:00Z"))).toMatchObject({
      template: 1,
      mismatch: 0,
      match: 0,
    });
    // A template is a verdict for the tree: not pending again until the tree or agenda changes.
    expect(
      await listCrosscheckMeetings(db, { afterId: 0, limit: 9, pendingOnly: true, tenant: null }),
    ).toEqual([]);
    // Another tenant's copies do not count.
    run(`UPDATE meetings SET meeting_source_id = 2 WHERE id >= 10`);
    expect((await recordAgendaCrosscheck(db, bucket().r2, input)).verdict).toBe("mismatch");
  });

  it("records the raw tree's section-only topics with a match", async () => {
    const { db, sqlite, run } = await seeded();
    run(
      `INSERT INTO source_snapshots (id, source, source_url, r2_key, sha256, bytes, fetched_at)
       VALUES (72, 'agenda_items_civicclerk', 'https://x.example/', 'tree.json', 'h72', 1, 'x')`,
    );
    run(
      `INSERT INTO flow_runs (flow, subject_id, status, method, detail, ran_at)
       VALUES ('agenda_items_load', 'meeting:1', 'loaded', 'items', '{"snapshotId":72}', 'x')`,
    );
    const tree = JSON.stringify({
      items: [
        {
          agendaObjectItemOutlineNumber: "7.",
          agendaObjectItemName: "Call to Order",
          childItems: [],
        },
      ],
    });
    const out = await recordAgendaCrosscheck(db, bucket({ "tree.json": tree }).r2, {
      meetingId: 1,
      url: AGENDA_URL,
      contentType: "",
      pdf: PDF,
      text: `${AMARILLO}\n7. Call to Order\n`,
    });
    expect(out.verdict).toBe("match");
    const detail = JSON.parse(
      String(
        sqlite
          .prepare(`SELECT detail FROM flow_runs WHERE flow = ? ORDER BY id DESC LIMIT 1`)
          .get(AGENDA_CROSSCHECK_FLOW)!.detail,
      ),
    ) as Record<string, unknown>;
    expect(detail).toMatchObject({
      sectionOnly: [{ number: "7", title: "Call to Order" }],
      sectionOnlyCount: 1,
    });
  });
});

describe("listCrosscheckMeetings", () => {
  const now = new Date("2026-12-02T12:00:00Z");
  const q = { afterId: 0, limit: 100, pendingOnly: true, tenant: null };

  it("lists held CivicClerk meetings with items and an agenda; pending drops checked trees and recent failures", async () => {
    const { db, sqlite } = await seeded();
    const ids = async (over = {}) =>
      (await listCrosscheckMeetings(db, { ...q, ...over }, now)).map((m) => m.meetingId);
    expect(await listCrosscheckMeetings(db, q, now)).toEqual([
      {
        meetingId: 1,
        tenant: "amarillotx",
        vendorEventId: "3001",
        meetingDate: "2026-10-13",
        agendaUrl: AGENDA_URL,
        treeKey: `${TREE.length}:0:x`,
      },
    ]);
    await recordAgendaCrosscheck(db, bucket().r2, {
      meetingId: 1,
      url: AGENDA_URL,
      contentType: "",
      pdf: PDF,
      text: "",
    });
    // An unreadable verdict is still a verdict for this tree.
    expect(await ids()).toEqual([]);
    expect(await ids({ pendingOnly: false })).toEqual([1]);
    expect(await ids({ pendingOnly: false, tenant: "other" })).toEqual([]);
    // By latest verdict: what a matcher change re-reads (--verdict mismatch).
    expect(await ids({ pendingOnly: false, verdict: "unreadable" })).toEqual([1]);
    expect(await ids({ pendingOnly: false, verdict: "mismatch" })).toEqual([]);
    sqlite.prepare(`DELETE FROM flow_runs`).all();
    await recordAgendaCrosscheckFailure(db, { meetingId: 1, url: AGENDA_URL, reason: "robots" });
    expect(await ids()).toEqual([]);
    // Eight days later the failure, recorded at the real time, is retried.
    expect(
      (await listCrosscheckMeetings(db, q, new Date(Date.now() + 8 * 86_400_000))).map(
        (m) => m.meetingId,
      ),
    ).toEqual([1]);
  });
});

describe("agendaCrosscheckStatus", () => {
  it("counts verdicts for the current trees, failures and publishable items", async () => {
    const { db } = await seeded();
    await recordAgendaCrosscheck(db, bucket().r2, {
      meetingId: 1,
      url: AGENDA_URL,
      contentType: "",
      pdf: PDF,
      text: AMARILLO,
    });
    await recordAgendaCrosscheckFailure(db, {
      meetingId: 3,
      url: "https://amarillotx.api.civicclerk.com/f3",
      reason: "too_large",
    });
    // The gate also lets through two items never compared (meetings 2 and 3).
    // Meeting 3 is still ahead: not one the cross-check reads, so not counted as unchecked.
    expect(await agendaCrosscheckStatus(db, new Date("2026-12-02T12:00:00Z"))).toEqual({
      meetings: 1,
      match: 1,
      mismatch: 0,
      template: 0,
      unreadable: 0,
      stale: 0,
      unchecked: 0,
      fetchFailed: { too_large: 1 },
      publishableItems: { civicclerk: TREE.length + 2, legistar: 1 },
    });
  });
});

describe("parseCrosscheckPost", () => {
  it("accepts a PDF post and a failure post; refuses the rest", () => {
    const b64 = Buffer.from(PDF).toString("base64");
    const ok = parseCrosscheckPost({ meeting_id: 1, url: AGENDA_URL, pdf_base64: b64, text: "t" });
    expect(ok).toMatchObject({ ok: true, kind: "pdf", input: { meetingId: 1, text: "t" } });
    expect(ok.ok && ok.kind === "pdf" && Buffer.from(ok.input.pdf).equals(Buffer.from(PDF))).toBe(
      true,
    );
    expect(
      parseCrosscheckPost({ meeting_id: 1, url: AGENDA_URL, failure: "robots" }),
    ).toMatchObject({
      ok: true,
      kind: "failure",
    });
    for (const bad of [
      null,
      [],
      { meeting_id: 0, url: AGENDA_URL, failure: "x" },
      { meeting_id: 1, url: "http://x.example/", failure: "x" },
      { meeting_id: 1, url: AGENDA_URL },
      { meeting_id: 1, url: AGENDA_URL, pdf_base64: "%%%", text: "t" },
      { meeting_id: 1, url: AGENDA_URL, pdf_base64: b64 },
      {
        meeting_id: 1,
        url: AGENDA_URL,
        pdf_base64: "A".repeat(MAX_CROSSCHECK_PDF_BYTES * 2),
        text: "",
      },
    ]) {
      expect(parseCrosscheckPost(bad).ok, JSON.stringify(bad)?.slice(0, 80)).toBe(false);
    }
  });
});

describe("held recovery: layouts read from the mismatches v2 still held", () => {
  const pad = "Board of Commissioners regular meeting agenda ".repeat(8);
  const check = (items: CrosscheckItem[], lines: string[], tree: string[] = []) =>
    crosscheckAgenda(items, [pad, ...lines].join("\n"), tree);

  it("takes no line indented under a sibling for a sibling or a flat parent (Hancock Co MS)", () => {
    const lines = [
      "7. Departmental Agendas",
      "F) Sheriff",
      "  1. Motion to approve the purchase of radios",
      "  2. Motion to approve travel to the annual conference",
      "  7. Motion to approve the inmate medical contract",
      "  8. Motion to approve the purchase of a patrol vehicle",
      "G) Planning and Zoning",
      "  1. Motion to approve the Planning Commission Meeting Minutes",
    ];
    const items = [
      { itemNumber: "7", title: "Departmental Agendas" },
      { itemNumber: "7.F", title: "Sheriff" },
      { itemNumber: "7.F.1", title: "Motion to approve the purchase of radios" },
      { itemNumber: "7.F.2", title: "Motion to approve travel to the annual conference" },
      { itemNumber: "7.F.7", title: "Motion to approve the inmate medical contract" },
      { itemNumber: "7.F.8", title: "Motion to approve the purchase of a patrol vehicle" },
      { itemNumber: "7.G", title: "Planning and Zoning" },
      { itemNumber: "7.G.1", title: "Motion to approve the Planning Commission Meeting Minutes" },
    ];
    const tree = items.map((i) => i.itemNumber);
    expect(check(items, lines, tree).verdict).toBe("match");
    // A sibling's own list may run to "8." (the parent's next number): still its list.
    // Under another flat parent ("8." over "G)") it is not 7.G (its "1." is checked against
    // "G)" alone, as every child's parent line is).
    const under8 = [...lines.slice(0, 6), "8. Elected Agendas", ...lines.slice(6)];
    expect(check(items, under8, [...tree, "8"]).missing.map((m) => m.itemNumber)).toEqual(["7.G"]);
  });

  it("reads a sibling chain across indent drift and a page break (Tahlequah OK, Windsor CO, Prescott AZ)", () => {
    const tahlequah = [
      "5.   Consent Agenda",
      "     t)   Approve the contract for services with Oklahoma Production Center",
      "     u)   Approve the 2026-2027 contract with Quillon Frayne for greens maintenance",
      "                                                       7/6/2026 Agenda-City Council",
      "\f        v)    Approve the Contract for Services with Tahlequah Main Street Association",
      "        w) Approve the proposal from Revver Software and Services, in the amount of",
    ];
    const items = [
      {
        itemNumber: "5.t",
        title: "Approve the contract for services with Oklahoma Production Center",
      },
      {
        itemNumber: "5.u",
        title: "Approve the 2026-2027 contract with Quillon Frayne for greens maintenance",
      },
      {
        itemNumber: "5.v",
        title: "Approve the Contract for Services with Tahlequah Main Street Association",
      },
      {
        itemNumber: "5.w",
        title: "Approve the proposal from Revver Software and Services , in the amount of",
      },
    ];
    const tree = ["5", ...items.map((i) => i.itemNumber)];
    expect(check(items, tahlequah, tree).verdict).toBe("match");
    // The chain must run unbroken to the parent: with "u)" missing, "t)" is not "v)"'s sibling.
    const broken = tahlequah.filter((l) => !l.includes("u)"));
    expect(
      check(
        items.filter((i) => i.itemNumber !== "5.u"),
        broken,
        tree,
      ).missing.map((m) => m.itemNumber),
    ).toEqual(["5.v", "5.w"]);

    // A wrapped line opening with a number ("368 LLC") is not a sibling.
    const windsor = [
      "C. BOARD ACTION",
      "  1. Public Hearing - Final Major Subdivision - Overland 368 Subdivision",
      "  2. Recommendation to Town Board - Final Subdivision - Overland",
      "     368 LLC, Ottilie Brandt, owner; Gerald Voss, applicant", // pr-gate: allow (invented name)
      "    3. Public Hearing - Preliminary-Final Major Subdivision - Windsor Industrial Park",
    ];
    const windsorItems = [
      {
        itemNumber: "C.1",
        title: "Public Hearing - Final Major Subdivision - Overland 368 Subdivision",
      },
      { itemNumber: "C.2", title: "Recommendation to Town Board - Final Subdivision - Overland" },
      {
        itemNumber: "C.3",
        title: "Public Hearing - Preliminary-Final Major Subdivision - Windsor Industrial Park",
      },
    ];
    expect(check(windsorItems, windsor, ["C", "C.1", "C.2", "C.3"]).verdict).toBe("match");

    const prescott = [
      "9.   REGULAR AGENDA",
      "     A.     Adoption of Resolution No. 2026-2005 Declaring City-Owned Property",
      "       B.    Adoption of Ordinance No. 2026-1960 Approving the Purchase",
      "             1) City Contract No. 2027-057, a Purchase Agreement Between the City",
      "             NO. 2027-057, A LAND PURCHASE AGREEMENT BETWEEN THE CITY OF",
      "       C.    CONTINUED ITEM: Approval of City Contract No. 2027-044, with Fann",
    ];
    const prescottItems = [
      {
        itemNumber: "9.A",
        title: "Adoption of Resolution No. 2026-2005 Declaring City-Owned Property",
      },
      { itemNumber: "9.B", title: "Adoption of Ordinance No. 2026-1960 Approving the Purchase" },
      {
        itemNumber: "9.C",
        title: "CONTINUED ITEM: Approval of City Contract No. 2027-044, with Fann",
      },
    ];
    expect(check(prescottItems, prescott, ["9", "9.A", "9.B", "9.B.1", "9.C"]).verdict).toBe(
      "match",
    );
    // Under another parent ("10." between "B." and "C.") it is not 9.C.
    const under10 = [...prescott.slice(0, 5), "10.  NEW BUSINESS", prescott[5]!];
    expect(
      check(prescottItems, under10, ["9", "9.A", "9.B", "9.B.1", "9.C", "10"]).missing.map(
        (m) => m.itemNumber,
      ),
    ).toEqual(["9.C"]);
  });

  it("follows a lettered list past z into doubled letters (Tahlequah OK: 'z)', 'aa)', 'cc)')", () => {
    const lines = [
      "5.   Consent Agenda",
      "     y)   Authorize the Mayor to enter into an agreement with the Sports League",
      "                                                       7/6/2026 Agenda-City Council",
      "\f        z)    Approve construction lease for a hangar in space FM-2",
      "        aa) Approve the Dedication of Drainage and Stormwater Easement",
      "        bb) Approve the public utility easement from the Brantley Trust",
      "        cc) Approve a 60-day extension for Captain Torvald Oakes to use excess PTO",
      "        dd) Promote Hollis Andrew Brantley to Foreman",
      "        ee) Approve the purchase of two mowers",
      "        ff) Approve the fireworks display contract",
      "        gg) Approve the library roof repair",
      "        hh) Approve the annual software maintenance renewal",
      "        ii) Approve the hangar lease with Pat and Marlene Tiptree", // pr-gate: allow (invented name)
      "        jj) Promote Firefighter Gerald Plimpton to Lieutenant",
    ];
    const items = [
      {
        itemNumber: "5.y",
        title: "Authorize the Mayor to enter into an agreement with the Sports League",
      },
      { itemNumber: "5.z", title: "Approve construction lease for a hangar in space FM-2" },
      { itemNumber: "5.aa", title: "Approve the Dedication of Drainage and Stormwater Easement" },
      {
        itemNumber: "5.bb",
        title: "Approve the public utility easement from the Brantley Trust",
      },
      {
        itemNumber: "5.cc",
        title: "Approve a 60-day extension for Captain Torvald Oakes to use excess PTO",
      },
      { itemNumber: "5.dd", title: "Promote Hollis Andrew Brantley to Foreman" },
      { itemNumber: "5.ee", title: "Approve the purchase of two mowers" },
      { itemNumber: "5.ff", title: "Approve the fireworks display contract" },
      { itemNumber: "5.gg", title: "Approve the library roof repair" },
      { itemNumber: "5.hh", title: "Approve the annual software maintenance renewal" },
      { itemNumber: "5.ii", title: "Approve the hangar lease with Pat and Marlene Tiptree" }, // pr-gate: allow (invented name)
      { itemNumber: "5.jj", title: "Promote Firefighter Gerald Plimpton to Lieutenant" },
    ];
    const tree = ["5", ...items.map((i) => i.itemNumber)];
    expect(check(items, lines, tree).verdict).toBe("match");
    // A skipped entry breaks the chain back over the page break: without "bb)", "cc)" and every
    // entry after it are held.
    const noBb = lines.filter((l) => !l.includes("bb)"));
    expect(
      check(
        items.filter((i) => i.itemNumber !== "5.bb"),
        noBb,
        tree,
      ).missing.map((m) => m.itemNumber),
    ).toEqual(["5.cc", "5.dd", "5.ee", "5.ff", "5.gg", "5.hh", "5.ii", "5.jj"]);
  });

  it("reads roman children printed flat beside their letter parent (Greenwood Village CO, New Berlin WI)", () => {
    const lines = [
      "7. PUBLIC HEARINGS",
      "   A. Greenwood Village Open Space at the Arapahoe Station",
      "   i.   PZ-26-00002; Site Development Plan Amendment; Greenwood Village Open Space",
      "   ii. PZ-26-00004; Special Use Permit; Greenwood Village Open Space",
      "   iii. PZ-26-00005; Minor Subdivision - Final Plat; Greenwood Village",
    ];
    const items = [
      { itemNumber: "7.A", title: "Greenwood Village Open Space at the Arapahoe Station" },
      {
        itemNumber: "7.A.i",
        title: "PZ-26-00002; Site Development Plan Amendment; Greenwood Village Open Space",
      },
      {
        itemNumber: "7.A.ii",
        title: "PZ-26-00004; Special Use Permit; Greenwood Village Open Space",
      },
      {
        itemNumber: "7.A.iii",
        title: "PZ-26-00005; Minor Subdivision - Final Plat; Greenwood Village",
      },
    ];
    const tree = ["7", ...items.map((i) => i.itemNumber)];
    expect(check(items, lines, tree).verdict).toBe("match");
    // Beside another letter ("B."), they are not A's.
    const underB = lines.map((l) => l.replace("   A. ", "   B. "));
    expect(check(items.slice(1), underB, [...tree, "7.B"]).missing).toHaveLength(3);
  });

  it("skips a name or file number set off by dashes before the title (Ontario Co NY, Smithtown NY)", () => {
    const ontario = [
      "3.      Public Health:",
      "           A. Kate Ott - Resolution - Authorization to Accept the STOP-DWI HVEC Grant Funding",
      "           B. Kate Ott - Resolution - Award of Bid B26084 to Viken Detection Corporation",
    ];
    const items = [
      { itemNumber: "3.A", title: "Authorization to Accept the STOP-DWI HVEC Grant Funding" },
      { itemNumber: "3.B", title: "Award of Bid B26084 to Viken Detection Corporation" },
    ];
    expect(check(items, ontario, ["3", "3.A", "3.B"]).verdict).toBe("match");
    expect(
      check(
        [
          {
            itemNumber: "2",
            title: "The Award of Bid #25-105 for the Installation of a New Water Main",
          },
        ],
        ["     2.    4166 - The Award of Bid #25-105 for the Installation of a New Water Main"],
        ["2"],
      ).verdict,
    ).toBe("match");
    // Only a label set off by " - ": words in a sentence before the title are not one, and the
    // number must still be the item's.
    expect(
      check(
        [items[0]!],
        [
          "3.  Public Health:",
          "    A. Kate Ott presents Authorization to Accept the STOP-DWI HVEC Grant Funding",
        ],
        ["3", "3.A"],
      ).verdict,
    ).toBe("mismatch");
    expect(
      check([{ ...items[0]!, itemNumber: "3.B" }], ontario.slice(0, 2), ["3", "3.B"]).verdict,
    ).toBe("mismatch");
    // A label is short: a long sentence ending in " - " is not one.
    expect(
      check(
        [{ itemNumber: "1", title: "Approve the minutes" }],
        [
          "1. The board will consider at this regular meeting several items including - Approve the minutes",
        ],
        ["1"],
      ).verdict,
    ).toBe("mismatch");
  });

  it("skips a SUBJECT: label, on the number's line or under a department line (Oxnard CA)", () => {
    const lines = [
      "D.        APPOINTMENT ITEMS (5:30 PM)",
      "          1.    Public Works Department",
      "                SUBJECT: Ventura County Transportation Commission's Update.",
      "F.        CEREMONIAL ITEMS",
      "          1.    SUBJECT: Presentation of a Proclamation Designating the month of October",
    ];
    const items = [
      { itemNumber: "D.1", title: "Ventura County Transportation Commission's Update." },
      {
        itemNumber: "F.1",
        title: "Presentation of a Proclamation Designating the month of October",
      },
    ];
    expect(check(items, lines, ["D", "D.1", "F", "F.1"]).verdict).toBe("match");
    // The label must open the title: a SUBJECT: in the text under another item is not it.
    expect(
      check(
        [{ itemNumber: "1", title: "Ventura County Transportation Commission's Update." }],
        [
          "1.    Approval of the Minutes of the Regular Meeting of the City Council",
          "      of the City of Oxnard held on the fifth day of August in the year",
          "      SUBJECT: Ventura County Transportation Commission's Update.",
        ],
        ["1"],
      ).verdict,
    ).toBe("mismatch");
  });

  it("reads a number with a letter run on printed alone over its title (Clallam Co WA: '1e')", () => {
    const lines = [
      "CONSENT AGENDA",
      "    1d Resolution appointing Lindsey Sehmel and Roger Magee to the Park Board",
      "    1e",
      "         Resolution reappointing Gordon Gibbs and appointing John Teichert",
      "CONTRACTS AND AGREEMENTS",
      "    2a",
      "         Agreement with Washington State University for solid waste assistance",
    ];
    const items = [
      {
        itemNumber: "1.d",
        title: "Resolution appointing Lindsey Sehmel and Roger Magee to the Park Board",
      },
      {
        itemNumber: "1.e",
        title: "Resolution reappointing Gordon Gibbs and appointing John Teichert",
      },
      {
        itemNumber: "2.a",
        title: "Agreement with Washington State University for solid waste assistance",
      },
    ];
    expect(check(items, lines, ["1", "1.d", "1.e", "2", "2.a"]).verdict).toBe("match");
    // A bare number with no letter ("12", a page number) is still no item's number.
    expect(
      check(
        [
          {
            itemNumber: "12",
            title: "Agreement with Washington State University for solid waste assistance",
          },
        ],
        [
          "    12",
          "         Agreement with Washington State University for solid waste assistance",
        ],
        ["12"],
      ).verdict,
    ).toBe("mismatch");
  });

  it("reads a roman numeral of seven letters or more (Jackson Co IL: XXXVIII)", () => {
    expect(
      check(
        [{ itemNumber: "XXXVIII", title: "Open Appointments for January 2026 (21)" }],
        ["XXXVIII. 2026-71    Open Appointments for January 2026 (21)"],
        ["XXXVIII"],
      ).verdict,
    ).toBe("match");
  });
  it("refuses what the review's false matches printed (review: roman, SUBJECT, dash label, shifted parent)", () => {
    // 1. "ii." beside "C." is not B's: a single roman letter counts only next in line.
    const flatRoman = [
      "B. Parks Department",
      "i. Mow the north field grass today",
      "C. Roads Department",
      "ii. Pave the downtown parking lot surface",
    ];
    const romanItems = [
      { itemNumber: "B", title: "Parks Department" },
      { itemNumber: "B.i", title: "Mow the north field grass today" },
      { itemNumber: "C", title: "Roads Department" },
      { itemNumber: "B.ii", title: "Pave the downtown parking lot surface" },
    ];
    expect(
      check(romanItems, flatRoman, ["B", "B.i", "C", "B.ii"]).missing.map((m) => m.itemNumber),
    ).toEqual(["B.ii"]);
    // ... and a letter parent that is a roman letter ("C.") is still a parent.
    expect(
      check(
        [
          { itemNumber: "C", title: "Roads Department" },
          { itemNumber: "C.i", title: "Mow the north field grass today" },
          { itemNumber: "C.ii", title: "Pave the downtown parking lot surface" },
        ],
        [
          "C. Roads Department",
          "i. Mow the north field grass today",
          "ii. Pave the downtown parking lot surface",
        ],
        ["C", "C.i", "C.ii"],
      ).verdict,
    ).toBe("match");

    // 2. The next item's SUBJECT (its number printed alone) is not this item's title.
    expect(
      check(
        [{ itemNumber: "1", title: "Approve the paving contract for Main Street" }],
        [
          "1.   Public Works Department",
          "2.",
          "     SUBJECT: Approve the paving contract for Main Street",
        ],
        ["1", "2"],
      ).verdict,
    ).toBe("mismatch");

    // 3. Another item's title before the dash is that item's text, not a label: swapped titles.
    expect(
      check(
        [
          { itemNumber: "1", title: "Approve the paving contract" },
          { itemNumber: "2", title: "Approve minutes" },
        ],
        [
          "1.   Approve minutes - Approve the paving contract",
          "2.   Approve the paving contract - Approve minutes",
        ],
        ["1", "2"],
      ).verdict,
    ).toBe("mismatch");

    // 4. A parent-level number shifted right ("    4." between "a." and "b.") still ends 3's list.
    expect(
      check(
        [
          { itemNumber: "3", title: "Parks Department" },
          { itemNumber: "3.a", title: "Mow the north field grass today" },
          { itemNumber: "4", title: "Roads Department" },
          { itemNumber: "3.b", title: "Pave the downtown parking lot surface" },
        ],
        [
          "3. Parks Department",
          "a. Mow the north field grass today",
          "    4. Roads Department",
          "b. Pave the downtown parking lot surface",
        ],
        ["3", "3.a", "4", "3.b"],
      ).missing.map((m) => m.itemNumber),
    ).toEqual(["3.b"]);

    // 5. In an unpunctuated list, an out-of-order sibling at the item's indent still breaks the
    // chain back to a less indented sibling.
    expect(
      check(
        [{ itemNumber: "A.3", title: "Approve the paving contract" }],
        [
          "A. Contracts",
          "  2. Something else first",
          "     5 Bar association dues",
          "     3 Approve the paving contract",
        ],
        ["A", "A.2", "A.3", "A.5"],
      ).verdict,
    ).toBe("mismatch");

    // 6. An exhibit label "4A" printed alone is no list number.
    expect(
      check(
        [{ itemNumber: "4.a", title: "Agreement with Washington State University" }],
        ["    4A", "         Agreement with Washington State University"],
        ["4", "4.a"],
      ).verdict,
    ).toBe("mismatch");
  });
  it("refuses the second review's false matches (dash label shape, uppercase I, restarted child list)", () => {
    // A title before the dash is no label even when the tree lacks that item.
    expect(
      check(
        [
          { itemNumber: "1", title: "Approve the paving contract" },
          { itemNumber: "2", title: "Adjournment of the meeting tonight" },
        ],
        [
          "1.   Approve minutes - Approve the paving contract",
          "2.   Adjournment of the meeting tonight",
        ],
        ["1", "2"],
      ).verdict,
    ).toBe("mismatch");
    // "I." in an uppercase letter list is a letter parent, not roman "i" before "ii.".
    expect(
      check(
        [
          { itemNumber: "B", title: "Parks Department" },
          { itemNumber: "I", title: "Roads Department" },
          { itemNumber: "B.ii", title: "Pave the downtown parking lot surface" },
        ],
        ["B. Parks Department", "I. Roads Department", "ii. Pave the downtown parking lot surface"],
        ["B", "I", "B.ii"],
      ).missing.map((m) => m.itemNumber),
    ).toEqual(["B.ii"]);
    // A child list restarting at the parent's own number ("     1." under "a." under "2.") does
    // not stand in for parent "1.".
    expect(
      check(
        [
          { itemNumber: "1", title: "Parks Department" },
          { itemNumber: "1.a", title: "Mow the north field grass today" },
          { itemNumber: "2", title: "Roads Department" },
          { itemNumber: "2.a", title: "Fill potholes on Elm Street now" },
          { itemNumber: "2.a.1", title: "Buy cold patch asphalt mix" },
          { itemNumber: "1.b", title: "Pave the downtown parking lot surface" },
        ],
        [
          "1. Parks Department",
          "a. Mow the north field grass today",
          "2. Roads Department",
          "a. Fill potholes on Elm Street now",
          "     1. Buy cold patch asphalt mix",
          "b. Pave the downtown parking lot surface",
        ],
        ["1", "1.a", "2", "2.a", "2.a.1", "1.b"],
      ).missing.map((m) => m.itemNumber),
    ).toEqual(["1.b"]);
  });
});

// tasks/odw-agenda-lettered-lines follow-up: West Bloomfield MI 388658 (stored PDF, snapshot
// 183908, pdftotext -layout). Its a), b), c) lines wrap back under the parent's text, and one wrap
// opens "26 of the Charter Township ...": a sentence's run-on, not an outline number.
describe("wrapped prose that opens with a number, above a lettered line (West Bloomfield MI)", () => {
  const pad = "Board of Trustees regular meeting agenda ".repeat(8);
  const check = (items: CrosscheckItem[], lines: string[], tree: string[] = []) =>
    crosscheckAgenda(items, [pad, ...lines].join("\n"), tree);
  const lines = [
    "10. Unfinished Business",
    "",
    "   1.   Consideration of Approval for the Planned Development District Level 5, a",
    "        Credit Union, located at Parcel numbers 18-19-326-012 and 18-19-326-013,",
    "        northeast corner of Haggerty and Walnut Lake Road, by applicant Jason",
    "        Longhurst, P.E., Nowak and Fraus Engineering",
    "            a) Approval of Adoption of the Ordinance PZR24-0001 to Amend Chapter",
    "        26 of the Charter Township of West Bloomfield Code of Ordinances to Rezone",
    "        Parcel Numbers 18-19-326-012 and 18-19-326-013 from I-OP Industrial Office-",
    "        Park District to PDD Planned Development District",
    "            b) Approval of Preliminary and Final Development Site Plan (PZR24-0001),",
    "        Storm Water Management Plan, and Environmental Use Permit (PWT25-2693)",
    "            c) Approval of the CFCU Walnut Lake-Haggerty Planned Development",
    "        District Agreement",
    "",
    "11. New Business",
  ];
  const items = [
    { itemNumber: "10", title: "Unfinished Business" },
    {
      itemNumber: "10.1",
      title:
        "Consideration of Approval for the Planned Development District Level 5, a Credit Union",
    },
    {
      itemNumber: "10.1.a",
      title: "Approval of Adoption of the Ordinance PZR24-0001 to Amend Chapter 26 of the Charter",
    },
    {
      itemNumber: "10.1.b",
      title: "Approval of Preliminary and Final Development Site Plan (PZR24-0001), Storm Water",
    },
    {
      itemNumber: "10.1.c",
      title: "Approval of the CFCU Walnut Lake-Haggerty Planned Development",
    },
    { itemNumber: "11", title: "New Business" },
  ];
  const tree = ["10", "10.1", "11"];

  it("climbs past the wrapped '26 of the ...' to the lettered lines' parent", () => {
    const r = check(items, lines, tree);
    expect(r.missing).toEqual([]);
    expect(r.verdict).toBe("match");
  });

  it("still stops at a numbered line that does not run on from a sentence", () => {
    // The line above ends a sentence: "26 of the ..." is then a line of its own.
    const ended = lines.map((l) =>
      l.startsWith("            a) Approval of Adoption")
        ? "            a) Approval of Adoption of the Ordinance PZR24-0001."
        : l,
    );
    expect(check(items, ended, tree).missing.map((m) => m.itemNumber)).toContain("10.1.b");
    // A capitalised word after the number is a title, not a run-on ("26 Main Street ...").
    const titled = lines.map((l) =>
      l.startsWith("        26 of the") ? "        26 Main Street Rezoning Request" : l,
    );
    expect(check(items, titled, tree).missing.map((m) => m.itemNumber)).toContain("10.1.b");
    // A punctuated number is an outline number wherever it is printed.
    const punctuated = lines.map((l) =>
      l.startsWith("        26 of the") ? "        26. of the Charter Township" : l,
    );
    expect(check(items, punctuated, tree).missing.map((m) => m.itemNumber)).toContain("10.1.b");
  });

  it("keeps an unpunctuated outline's own lines as numbers (review)", () => {
    const plain = [
      "1 call to order",
      "2 new business",
      "    a) Approve the budget amendment",
      "    b) Approve the road contract",
      "3 adjournment",
    ];
    const right = [
      { itemNumber: "1", title: "call to order" },
      { itemNumber: "2", title: "new business" },
      { itemNumber: "2.a", title: "Approve the budget amendment" },
      { itemNumber: "2.b", title: "Approve the road contract" },
      { itemNumber: "3", title: "adjournment" },
    ];
    expect(check(right, plain, ["1", "2", "3"]).verdict).toBe("match");
    const wrong = [
      { itemNumber: "1", title: "call to order" },
      { itemNumber: "1.a", title: "Approve the budget amendment" },
      { itemNumber: "1.b", title: "Approve the road contract" },
      { itemNumber: "3", title: "adjournment" },
    ];
    expect(check(wrong, plain, ["1", "3"]).verdict).toBe("mismatch");
    const mixed = [
      "1. Call to Order",
      "2. Consent agenda, items",
      "3 public hearings",
      "    a) Rezoning case one",
      "    b) Rezoning case two",
    ];
    const under2 = [
      { itemNumber: "1", title: "Call to Order" },
      { itemNumber: "2", title: "Consent agenda, items" },
      { itemNumber: "2.a", title: "Rezoning case one" },
      { itemNumber: "2.b", title: "Rezoning case two" },
    ];
    expect(check(under2, mixed, ["1", "2"]).verdict).toBe("mismatch");
    // Left of a lettered line above, but the next number of its own column: a number.
    const next = [
      "2 new business",
      "    a) Approve the budget",
      "3 adjournment",
      "    a) Approve the road contract",
    ];
    const nextWrong = [
      { itemNumber: "2", title: "new business" },
      { itemNumber: "2.a", title: "Approve the budget" },
      { itemNumber: "2.b", title: "Approve the road contract" },
    ];
    expect(check(nextWrong, next, ["2"]).missing.map((m) => m.itemNumber)).toContain("2.b");
  });
});

describe("matcher fixes from the 77 mismatches (tasks/odw-crosscheck-matcher-fixes)", () => {
  const pad = "City Council regular meeting agenda of the governing body ".repeat(6);
  const check = (
    items: CrosscheckItem[],
    lines: string[],
    numbers: string[],
    t: CrosscheckTree | null = null,
  ) => crosscheckAgenda(items, [pad, ...lines].join("\n"), numbers, t);

  describe("a platform token in the tree (Clovis CA: [AGENDA_OFFICIAL_BODY])", () => {
    const LINES = [
      "1.     Call to Order",
      "3.      Administration - Approval - Minutes from the December 15, 2025, Council Meeting.",
    ];
    const rows = (title: string): CrosscheckTree => ({
      rows: [
        { number: "1", title: "Call to Order", text: "", kids: 0 },
        { number: "3", title, text: "", kids: 0 },
      ],
    });
    const RAW = "Minutes from the December 15, 2025 [AGENDA_OFFICIAL_BODY] Meeting.";

    it("reads the token's place as the body's name the PDF prints, title stripped or not", () => {
      for (const title of [RAW, "Minutes from the December 15, 2025 Meeting."]) {
        const r = check(
          [
            { itemNumber: "1", title: "Call to Order" },
            { itemNumber: "3", title },
          ],
          LINES,
          ["1", "3"],
          rows(RAW),
        );
        expect(r.verdict, title).toBe("match");
      }
    });

    it("takes up to four words for it, and the words around it must still be printed", () => {
      const long = [
        "1.     Call to Order",
        "3.      Minutes from the December 15, 2025, Council Special Joint Budget Study Meeting.",
      ];
      const items = [
        { itemNumber: "1", title: "Call to Order" },
        { itemNumber: "3", title: "Minutes from the December 15, 2025 Meeting." },
      ];
      expect(check(items, long, ["1", "3"], rows(RAW)).verdict).toBe("mismatch");
      const otherDate = [
        "1.     Call to Order",
        "3.      Minutes from the December 16, 2025, Council Meeting.",
      ];
      expect(check(items, otherDate, ["1", "3"], rows(RAW)).verdict).toBe("mismatch");
    });

    it("leaves a title with no token in the tree as it was: every word must be printed", () => {
      const items = [
        { itemNumber: "1", title: "Call to Order" },
        { itemNumber: "3", title: "Minutes from the December 15, 2025 Meeting." },
      ];
      expect(
        check(items, LINES, ["1", "3"], rows("Minutes from the December 15, 2025 Meeting."))
          .verdict,
      ).toBe("mismatch");
    });

    it("finds the number before a title that opens with the token", () => {
      const tree: CrosscheckTree = {
        rows: [{ number: "2", title: "[AGENDA_OFFICIAL_BODY] Reports and Comments", text: "" }],
      };
      const lines = ["2.     City Council Reports and Comments"];
      const ok = check([{ itemNumber: "2", title: "Reports and Comments" }], lines, ["2"], tree);
      expect(ok.verdict).toBe("match");
      const wrongNumber = ["4.     City Council Reports and Comments"];
      expect(
        check([{ itemNumber: "2", title: "Reports and Comments" }], wrongNumber, ["2"], tree)
          .missing,
      ).toHaveLength(1);
    });
  });

  describe("a sole row printed with no number under its parent (Prescott AZ: 4. / notice / A.)", () => {
    const LINES = [
      "3.     CALL TO ENTER EXECUTIVE SESSION",
      "4.     LEGAL MATTERS",
      "             Pursuant to A.R.S. § 38-431.02, notice is hereby given to the members of the",
      "             Prescott City Council and to the general public that the Prescott City Council will",
      "             hold a Meeting at 9:00 AM on Tuesday, January 27, 2026. The agenda is as follows:",
      "",
      "             A. Discuss & Consult with the City’s Attorneys for Legal Advice Regarding the",
      "             Landfill Exception, Pursuant to A.R.S. § 38-431.03(A)(3 and 4).",
      "",
      "             B. Discuss & Consult with the City's Attorneys for Legal Advice Regarding Claims",
      "5.     ADJOURNMENT",
    ];
    // The row's name is the whole notice, as the tree holds it: the lines under it take it for
    // their section.
    const NOTICE =
      "Pursuant to A.R.S. § 38-431.02, notice is hereby given to the members of the Prescott City " +
      "Council and to the general public that the Prescott City Council will hold a Meeting";
    const ITEMS: CrosscheckItem[] = [
      { itemNumber: "4.A", title: NOTICE, section: "LEGAL MATTERS" },
      {
        itemNumber: "4.A.A",
        title: "Discuss & Consult with the City’s Attorneys for Legal Advice Regarding the",
        section: NOTICE,
      },
      {
        itemNumber: "4.A.B",
        title: "Discuss & Consult with the City's Attorneys for Legal Advice Regarding Claims",
        section: NOTICE,
      },
    ];
    const NUMBERS = ["1", "2", "3", "4", "4.A", "5"];
    // The raw tree read (the only-child rule needs it: the items alone lack its other rows).
    const raw = (numbers: string[]): CrosscheckTree => ({
      rows: numbers.map((number) => ({ number, title: "", text: "" })),
    });

    it("matches the row and the lines it folds in", () => {
      expect(check(ITEMS, LINES, NUMBERS, raw(NUMBERS)).verdict).toBe("match");
    });

    it("not when the row has a sibling: then its own letter is information the PDF left out", () => {
      const r = check(ITEMS, LINES, [...NUMBERS, "4.B"], raw([...NUMBERS, "4.B"]));
      expect(r.missing.map((m) => m.itemNumber)).toEqual(["4.A", "4.A.A", "4.A.B"]);
    });

    it("not when the row is printed under another number, nor apart from its parent's line", () => {
      const under3 = check(
        ITEMS.slice(0, 1),
        [LINES[1]!, LINES[0]!, ...LINES.slice(2)],
        NUMBERS,
        raw(NUMBERS),
      );
      expect(under3.missing.map((m) => m.itemNumber)).toEqual(["4.A"]);
      const apart = [
        LINES[0]!,
        LINES[1]!,
        "             Executive session notice.",
        ...LINES.slice(2),
      ];
      expect(
        check(ITEMS.slice(0, 1), apart, NUMBERS, raw(NUMBERS)).missing.map((m) => m.itemNumber),
      ).toEqual(["4.A"]);
    });

    it("not a lettered line under a different printed number", () => {
      const moved = [...LINES.slice(0, 2), "5.     ADJOURNMENT", ...LINES.slice(2, -1)];
      const r = check(ITEMS.slice(1), moved, NUMBERS, raw(NUMBERS));
      expect(r.missing.map((m) => m.itemNumber)).toEqual(["4.A.A", "4.A.B"]);
    });
  });

  describe("a section printed with no number at the items' own indent (Shady Shores TX)", () => {
    const LINES = [
      "PROCLAMATIONS, PRESENTATIONS AND AWARDS",
      "",
      "COUNCILMEMBER/COMMITTEE/STAFF REPORTS:",
      "",
      "1. Roads, Drainage, Capital Improvements Report (Engineering)",
      "2. Community Relations Reports (Klein)",
      "3. Animal Control/Code Enforcement Reports (Belton)",
      "CONSENT AGENDA",
      "Each item listed on the consent agenda is considered to be routine by the Town Council and will",
      "be enacted by one motion.",
      "",
      "1. Contract Renewal- Consider and act on approval of renewing a contract for legal counsel",
      "2. Minutes- Consider and act on approval of the minutes of the December 2025 meeting.",
      "CITIZENS COMMENTS",
    ];
    const REPORTS = "COUNCILMEMBER/COMMITTEE/STAFF REPORTS: ";
    const ITEMS: CrosscheckItem[] = [
      {
        itemNumber: "5.1",
        title: "Roads, Drainage, Capital Improvements Report",
        section: REPORTS,
      },
      { itemNumber: "5.2", title: "Community Relations Reports (Klein)", section: REPORTS },
      { itemNumber: "5.3", title: "Animal Control/Code Enforcement Reports", section: REPORTS },
      {
        itemNumber: "6.1",
        title: "Contract Renewal- Consider and act on",
        section: "CONSENT AGENDA",
      },
      {
        itemNumber: "6.2",
        title: "Minutes- Consider and act on approval",
        section: "CONSENT AGENDA",
      },
    ];
    const NUMBERS = ["4", "5", "5.1", "5.2", "5.3", "6", "6.1", "6.2", "7"];

    it("matches each item under its own section's line", () => {
      expect(check(ITEMS, LINES, NUMBERS).verdict).toBe("match");
    });

    it("not under another section's line", () => {
      const swapped = ITEMS.map((i) =>
        i.itemNumber === "6.1" ? { ...i, section: "REGULAR AGENDA ITEMS" } : i,
      );
      const r = check(swapped, [...LINES, "REGULAR AGENDA ITEMS"], NUMBERS);
      expect(r.missing.map((m) => m.itemNumber)).toEqual(["6.1"]);
    });

    it("not when the list's numbers break between the item and the section's line", () => {
      const gap = LINES.filter((l) => !l.startsWith("2. Community"));
      const r = check(ITEMS.slice(2, 3), gap, NUMBERS);
      expect(r.missing.map((m) => m.itemNumber)).toEqual(["5.3"]);
      // A numbered line between the section's line and the list's first number ends the search.
      const between = [...LINES];
      between.splice(3, 0, "9. Something else");
      expect(check(ITEMS.slice(0, 1), between, NUMBERS).missing).toHaveLength(1);
    });
  });

  describe("a number printed after a wrapped citation on its line (Erath Co TX: '551.0411. 1.')", () => {
    const LINES = [
      "MEETING RESCHEDULED TO 9:00 A.M. THURSDAY, JANUARY 29TH, 2026, PER GOVERNMENT CODE CHAPTER",
      "551.0411. 1. Pledge of Allegiance.",
      "",
      "           2.   Invocation",
    ];
    const ITEMS = [
      { itemNumber: "1", title: "Pledge of Allegiance." },
      { itemNumber: "2", title: "Invocation" },
    ];

    it("reads the number after the citation", () => {
      expect(check(ITEMS, LINES, ["1", "2"]).verdict).toBe("match");
    });

    it("not after a blank line, a word, or several words", () => {
      for (const line of [
        "551.0411. 1. Pledge of Allegiance.",
        "Item. 1. Pledge of Allegiance.",
        "Chapter 551.0411. 1. Pledge of Allegiance.",
      ]) {
        const lines = line.startsWith("551") ? ["", line] : [LINES[0]!, line];
        const r = check(ITEMS.slice(0, 1), lines, ["1"]);
        expect(
          r.missing.map((m) => m.itemNumber),
          line,
        ).toEqual(["1"]);
      }
    });
  });

  describe("review cases", () => {
    it("does not reach past another heading to the section's line (review 1)", () => {
      const lines = [
        "CONSENT AGENDA",
        "None.",
        "REGULAR AGENDA",
        "1. Contract Renewal for legal counsel services",
      ];
      const r = check(
        [
          {
            itemNumber: "5.1",
            title: "Contract Renewal for legal counsel services",
            section: "CONSENT AGENDA",
          },
        ],
        lines,
        ["5", "5.1", "6", "6.1", "6.2"],
      );
      expect(r.missing.map((m) => m.itemNumber)).toEqual(["5.1"]);
    });

    it("does not take a short title after a leading token for any words (review 3)", () => {
      const tree: CrosscheckTree = {
        rows: [{ number: "9", title: "[AGENDA_OFFICIAL_BODY] Comments", text: "" }],
      };
      const r = check(
        [{ itemNumber: "9", title: "Comments" }],
        ["9.  Public Comments"],
        ["9"],
        tree,
      );
      expect(r.verdict).toBe("mismatch");
    });

    it("reads a token's place only for the row of that number (review 4)", () => {
      const tree: CrosscheckTree = {
        rows: [
          { number: "3", title: "Approve [AGENDA_OFFICIAL_BODY] Minutes", text: "" },
          { number: "4", title: "Approve Minutes", text: "" },
        ],
      };
      const r = check(
        [
          { itemNumber: "3", title: "Approve Minutes" },
          { itemNumber: "4", title: "Approve Minutes" },
        ],
        ["3.  Approve Council Minutes", "4.  Approve Planning Commission Minutes"],
        ["3", "4"],
        tree,
      );
      expect(r.missing.map((m) => m.itemNumber)).toEqual(["4"]);
    });

    it("does not take a row for an only child when the raw tree could not be read", () => {
      const lines = [
        "4.     LEGAL MATTERS",
        "       Discuss the landfill exception with counsel",
        "5.  Adjourn",
      ];
      const r = crosscheckAgenda(
        [{ itemNumber: "4.A", title: "Discuss the landfill exception with counsel" }],
        [pad, ...lines].join("\n"),
        [],
        null,
      );
      expect(r.missing.map((m) => m.itemNumber)).toEqual(["4.A"]);
    });
  });
});
