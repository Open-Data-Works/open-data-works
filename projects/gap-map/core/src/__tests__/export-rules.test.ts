// The nightly job skips a pack whose stored rows did not change, so a changed export rule (a query,
// a gate, a computed column) reaches the public files only when a rule version changes with it.
// This test exports a small fixed database, hashes the queries and the rows, and compares them with
// the hash recorded for the pack's current versions in export-rules.lock.json.
//
// It sees a rule only through the queries it runs and the cases seeded below: when a rule gains a
// case, add a row that shows it.
import { describe, expect, it } from "vitest";
import { PAGE_EXTRACTOR_VERSION, listPageExtractions } from "../meetings-page.js";
import { MEETINGS_LINK_CHECK_FLOW, withPublishDecisions } from "../meetings-links.js";
import { MEETINGS_DOC_TEXT_FLOW } from "../meetings-doc-text.js";
import { AGENDA_CHECKS } from "../agenda-crosscheck.js";
import { FINANCE_MEASURE_KEYS } from "../census-finance.js";
import { NAME_SCREEN_VERSION, screenTitle } from "../name-screen.js";
import {
  NIGHTLY_FINGERPRINT_SOURCES,
  NIGHTLY_PACKS,
  type NightlyPackId,
} from "../nightly-fingerprint.js";
import { releaseExportPage } from "../release-export.js";
import { V1_TABLES, isV1SqlTable, shapeMeetingPageRows, v1ExportPage } from "../release-v1.js";
import { SCREEN_MODE } from "../screen-mode.js";
import { sha256Hex } from "../sources.js";
import { FORMS } from "./outcome-forms.js";
import { seedDatasets } from "./dataset-rows.js";
import { migratedD1, seedGovernments } from "./sqlite-d1.js";
import lock from "./export-rules.lock.json";

/** The lock's key for a pack: files with platform text have one entry per setting of screen-mode.ts. */
const lockKey = (pack: NightlyPackId) =>
  pack === "meetings" || pack === "links" ? (`${pack}_${SCREEN_MODE}` as const) : pack;

const NOW = new Date("2026-12-01T00:00:00Z");
const RULE_SQL = /^SELECT 0 AS n, '([^']+)' AS latest$/;

/** The rule versions in a pack's change check, as "key=version key=version". */
function ruleVersions(pack: NightlyPackId): string {
  return NIGHTLY_FINGERPRINT_SOURCES[pack]
    .flatMap((s) => {
      const version = RULE_SQL.exec(s.sql)?.[1];
      return version ? [`${s.key}=${version}`] : [];
    })
    .sort()
    .join(" ");
}

const OUTCOMES = ["passed", "failed", "other", null];
const ACTIONS = [null, ...Object.values(FORMS).flat()];
// Invented people, for the name screen.
const [ROE, ROE_Q, DOE, MR_ROE] = ["Jane Roe", "Jane Q. Roe", "John Doe", "Mr. Richard Roe"]; // pr-gate: allow
const TITLES = [
  "Approve the budget",
  `Appeal of ${ROE_Q}, 12 Oak Street`,
  `Applicant: ${DOE} (Owner), variance`,
  `Proclamation in memory of ${MR_ROE}`,
  `Code enforcement case 26-0001, ${ROE}`,
  `Appointment of ${DOE} to the Library Board`,
  "Main Street Bridge repair",
  `Public comment: ${ROE}, 555-0100, jane@example.com`,
];

/** Real migrations, a few rows on each side of every gate. */
async function seeded() {
  const { db, sqlite } = await migratedD1();
  const run = (sql: string, ...p: unknown[]) => sqlite.prepare(sql).all(...p);
  seedGovernments(sqlite, [
    { id: "1", name: "City of One", state: "TX", status: "found" },
    { id: "2", name: "City of Two", state: "TX", status: "found" },
    { id: "3", name: "City of Three", state: "TX" },
    { id: "4", name: "City of Four", state: "TX", status: "no_website" },
  ]);
  sqlite.exec(`
    INSERT INTO source_snapshots (id, source, source_url, r2_key, sha256, bytes, fetched_at)
      VALUES (2, 'meetings_legistar', 'https://a.example/', 'k2', 'h2', 1, '2026-11-01T00:00:00Z'),
             (3, 'census_finance_2024', 'https://b.example/', 'k3', 'h3', 1, '2026-11-01T00:00:00Z'),
             (4, 'census_finance_2024', 'https://b.example/', 'k4', 'h4', 1, '2026-11-02T00:00:00Z');
    INSERT INTO website_candidates (id, government_id, url, source, found_at, verdict, verified_at)
      VALUES (11, '1', 'https://one.example/', 'manual', '2026-10-01', 'accepted', '2026-10-02'),
             (12, '1', 'https://old.example/', 'manual', '2026-09-01', 'rejected', '2026-10-02'),
             (22, '2', 'https://two.example/', 'manual', '2026-10-01', 'accepted', '2026-10-02');
    UPDATE government_websites SET candidate_id = CAST(government_id AS INTEGER) * 11,
      website_url = 'https://site.example/' || government_id WHERE status = 'found';
    INSERT INTO essential_locations (id, government_id, website_candidate_id, category, url,
                                     host_kind, method, verdict, found_at, verified_at)
      VALUES (101, '1', 11, 'meetings', 'https://one.example/m', 'vendor', 'vendor_link', 'confirmed', 'x', 'y'),
             (102, '2', 22, 'meetings', 'https://two.example/m', 'vendor', 'vendor_link', 'confirmed', 'x', 'y'),
             (103, '1', 11, 'meetings', 'https://no.example/m', 'vendor', 'vendor_link', 'rejected', 'x', 'y'),
             (104, '1', 12, 'budget_finance', 'https://old.example/b', 'own_site', 'manual', 'confirmed', 'x', 'y');
    INSERT INTO government_essentials (government_id, category, website_candidate_id, status, location_id, updated_at)
      VALUES ('1', 'meetings', 11, 'found', 101, 'x'), ('1', 'budget_finance', 12, 'found', 104, 'x'),
             ('1', 'permits_licensing', 11, 'stale', NULL, 'x'), ('2', 'meetings', 22, 'found', NULL, 'x');
    INSERT INTO flow_runs (flow, subject_id, status, detail, ran_at)
      VALUES ('website_research', '3', 'not_found', '{"searched_at":"2026-11-20"}', '2026-11-21T00:00:00Z');
    INSERT INTO meeting_sources (id, government_id, website_candidate_id, essential_location_id,
                                 platform, tenant, portal_url, status, created_at)
      VALUES (1, '1', 11, 101, 'legistar', 'one', 'https://one.example/', 'active', 'x'),
             (2, '2', 22, 102, 'legistar', 'two', 'https://two.example/', 'shared', 'x'),
             (3, '1', 11, 101, 'civicclerk', 'cc', 'https://cc.example/', 'active', 'x'),
             (4, '1', 11, 103, 'legistar', 'no', 'https://no.example/', 'active', 'x');`);
  const meetings: [number, number, string, string, string | null][] = [
    [1, 1, "legistar", "City Council", "Regular meeting"],
    [2, 2, "legistar", "City Council", null], // shared portal
    [3, 1, "legistar", "City Council", null], // withdrawn below
    [4, 3, "civicclerk", "Planning Commission", null],
    [5, 4, "legistar", "City Council", null], // location rejected
    [6, 1, "legistar", "Code Enforcement Board", `Hearing of ${ROE}`],
    // CivicClerk meetings whose agenda comparison ended each way (4 was never compared).
    [8, 3, "civicclerk", "City Council", "match"],
    [9, 3, "civicclerk", "City Council", "mismatch"],
    [10, 3, "civicclerk", "City Council", "template"],
    [11, 3, "civicclerk", "City Council", "unreadable"],
    [7, 1, "legistar", "Notice of possible quorum", "Notice of possible quorum"],
  ];
  for (const [id, source, platform, body, title] of meetings)
    run(
      `INSERT INTO meetings (id, meeting_source_id, government_id, platform, vendor_event_id, body,
                             title, meeting_date, agenda_url, snapshot_id, first_seen_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, '2026-10-13', 'https://one.example/a.pdf', 2, 'x', 'y')`,
      id,
      source,
      source === 2 ? "2" : "1",
      platform,
      `e${id}`,
      body,
      title,
    );
  run(`INSERT INTO meeting_details (meeting_id, meeting_type, last_seen_at, last_seen_snapshot_id,
                                    withdrawn_at, updated_at)
       VALUES (1, 'Regular', 'x', 2, NULL, 'x'), (3, NULL, 'x', 2, '2026-11-02', 'x')`);

  let id = 0;
  const item = (
    meeting: number,
    title: string,
    o: { action?: string | null; outcome?: string | null; superseded?: string } = {},
  ) => {
    id++;
    run(
      `INSERT INTO agenda_items (id, meeting_id, government_id, platform, vendor_item_id, title,
                                 section, matter_file, action, outcome, topic_tag_source,
                                 snapshot_id, first_seen_at, updated_at, superseded_at)
       VALUES (?, ?, '1', ?, ?, ?, 'Hearings', '26-0001', ?, ?, 'rules-v1', 2, 'x', 'y', ?)`,
      id,
      meeting,
      meeting === 4 || meeting >= 8 ? "civicclerk" : "legistar",
      `i${id}`,
      title,
      o.action ?? null,
      o.outcome ?? null,
      o.superseded ?? null,
    );
    run(
      `UPDATE agenda_items SET name_screen = ?, title_public = ? WHERE id = ?`,
      NAME_SCREEN_VERSION,
      screenTitle(title).masked,
      id,
    );
    for (const [n, attribution] of [null, "direct", "misattributed"].entries())
      run(
        `INSERT INTO agenda_item_votes (agenda_item_id, motion_seq, motion, person_name, vote,
                                        snapshot_id, updated_at, attribution)
         VALUES (?, 0, ?, ?, 'yes', 2, 'y', ?)`,
        id,
        `Motion on the appeal of ${ROE}`,
        `Member ${n}`,
        attribution,
      );
  };
  // Every meeting has a document; every item gets an attachment below.
  run(`INSERT INTO meeting_documents (meeting_id, kind, label, url, snapshot_id, first_seen_at, updated_at)
       SELECT id, 'agenda', 'Agenda', 'https://one.example/' || id, 2, 'x', 'y' FROM meetings`);
  for (const outcome of OUTCOMES)
    for (const action of ACTIONS) item(1, "Approve the budget", { action, outcome });
  for (const title of TITLES) for (const meeting of [1, 6]) item(meeting, title);
  for (const meeting of [2, 3, 4, 5]) item(meeting, "Approve the budget");
  item(1, "Approve the budget", { superseded: "2026-11-03" });
  item(1, "Approve the budget");
  run("UPDATE agenda_items SET name_screen = NULL WHERE id = ?", id); // not screened yet

  for (const [meeting, verdict] of [
    [8, "match"],
    [9, "mismatch"],
    [10, "template"],
    [11, "unreadable"],
  ] as const) {
    item(meeting, "Approve the budget");
    run(
      `INSERT INTO flow_runs (flow, subject_id, status, detail, ran_at)
       VALUES ('agenda_crosscheck', ?, ?, ?, '2026-11-20')`,
      `meeting:${meeting}`,
      verdict,
      JSON.stringify({
        treeKey: "1:0:y",
        url: "https://one.example/a.pdf",
        missing: verdict === "mismatch" ? [{ number: null, title: "Approve the budget" }] : [],
        missingCount: verdict === "mismatch" ? 1 : 0,
      }),
    );
  }

  run(`INSERT INTO agenda_item_attachments (agenda_item_id, vendor_attachment_id, label, url,
                                            snapshot_id, updated_at)
       SELECT id, 'v', 'Report', CASE WHEN id % 2 THEN 'https://one.example/f' || id END, 2, 'y'
       FROM agenda_items`);

  const measures = FINANCE_MEASURE_KEYS.join(", ");
  const finance = (snapshot: number, unit: string, gov: string | null, amount: number) =>
    run(
      `INSERT INTO src_census_finance (snapshot_id, finance_id, government_id, fips_state,
         unit_type, name, data_year, item_count, imputed_item_count, reported_item_count, imputed,
         ${measures})
       VALUES (?, ?, ?, '48', 'municipal', 'ONE', 2024, 3, 0, 3, 0,
         ${FINANCE_MEASURE_KEYS.map((_, i) => amount * (i + 1)).join(", ")})`,
      snapshot,
      unit,
      gov,
    );
  finance(3, "48200000001", "1", 5); // replaced by the reissued file
  finance(4, "48200000001", "1", 7);
  finance(4, "48200000002", "2", 0);
  finance(4, "48200000003", null, 7); // no government

  // Officials: in office, past, known from votes only, and taken down. One voter's name is linked.
  for (const [n, status] of ["verified", "observed", "observed", "retired"].entries())
    run(
      `INSERT INTO officials (id, government_id, display_name, name_key, status, created_at, updated_at)
       VALUES (?, '1', ?, ?, ?, 'x', 'y')`,
      n + 1,
      `Official ${n}`,
      `official ${n}`,
      status,
    );
  for (const [official, start, end] of [
    [1, "2025-01-01", "2100-01-01"],
    [1, "2020-01-01", "2024-12-31"],
    [2, "2027-01-01", null],
    [2, null, null],
    [4, "2025-01-01", null],
  ])
    run(
      `INSERT INTO official_terms (official_id, government_id, body, body_kind, office_title,
         start_date, end_date, source, source_url, snapshot_id, updated_at)
       VALUES (?, '1', 'City Council', 'governing', 'Member', ?, ?, 'legistar_officerecords',
               'https://one.example/o', 2, 'y')`,
      official,
      start,
      end,
    );
  run(`INSERT INTO official_vote_names (government_id, platform, tenant, person_name, official_id,
                                        match_rule, updated_at)
       VALUES ('1', 'legistar', 'one', 'Member 0', 1, 'vendor_id', 'y'),
              ('1', 'legistar', 'one', 'Member 1', 4, 'vendor_id', 'y')`);
  seedDatasets((sql) => run(sql));

  // Page meetings: [link check, checked at, document text].
  const pages: [string | null, string, string | null][] = [
    ["live", "2026-11-30T00:00:00Z", "CITY OF ONE CITY COUNCIL AGENDA NOVEMBER 10, 2026"],
    ["live", "2026-11-30T00:00:00Z", "CITY OF ONE CITY COUNCIL AGENDA MARCH 3, 2025"],
    ["live", "2026-11-30T00:00:00Z", null],
    ["live", "2025-01-01T00:00:00Z", "CITY OF ONE CITY COUNCIL AGENDA NOVEMBER 10, 2026"],
    ["dead", "2026-11-30T00:00:00Z", null],
    [null, "", null],
    // Not opened, last checked more than 90 days ago.
    ["live", "2026-08-01T00:00:00Z", null],
  ];
  for (const [n, [status, checked, text]] of pages.entries()) {
    const url = `https://one.example/doc${n}.pdf`;
    run(
      `INSERT INTO page_meeting_extractions (government_id, essential_location_id, page_url,
         snapshot_id, extractor_version, meeting_date, agenda_url, body, title,
         date_source, created_at)
       VALUES ('1', 101, 'https://one.example/m', 2, ?, '2026-11-10', ?,
         'Archived Town Board', 'Agenda', 'link_text', 'x')`,
      PAGE_EXTRACTOR_VERSION,
      url,
    );
    const flow = (name: string, s: string, detail: string | null) =>
      run(
        `INSERT INTO flow_runs (flow, subject_id, status, detail, ran_at) VALUES (?, ?, ?, ?, ?)`,
        name,
        url,
        s,
        detail,
        checked,
      );
    if (status) flow(MEETINGS_LINK_CHECK_FLOW, status, null);
    if (text) flow(MEETINGS_DOC_TEXT_FLOW, "read", JSON.stringify({ snapshot_id: n + 10, text }));
  }
  // The published row also has a dead minutes link, which is dropped.
  run(
    "UPDATE page_meeting_extractions SET minutes_url = 'https://one.example/doc4.pdf' WHERE id = 1",
  );
  return db;
}

/** What a table exports from the fixed database: every query it ran, and the rows. */
async function exported(source: D1Database, table: string) {
  const queries: string[] = [];
  const db = {
    prepare: (sql: string) => {
      queries.push(sql.replace(/--.*$/gm, "").replace(/\s+/g, " ").trim());
      return source.prepare(sql);
    },
  } as unknown as D1Database;
  let rows: unknown[];
  if (table === "governments") rows = (await releaseExportPage(db, "", 1000, NOW)).rows;
  else if (table === "meeting_pages")
    rows = shapeMeetingPageRows(
      await withPublishDecisions(db, await listPageExtractions(db, { state: "TX" }), NOW),
      "TX",
    );
  else if (isV1SqlTable(table)) rows = (await v1ExportPage(db, table, 0, 1000)).rows;
  else throw new Error(`no export for ${String(table)}: add it here`);
  return { queries, rows };
}

const hash = async (v: unknown) =>
  (await sha256Hex(new Uint8Array(new TextEncoder().encode(JSON.stringify(v))).buffer)).slice(
    0,
    16,
  );

const HOW = (pack: string, key: string, tables: string[], now: unknown) =>
  `The public "${pack}" files would change (${tables.join(", ")}), but its rule versions have not, ` +
  "so the nightly job would keep the old files. Bump the version of the rule you changed " +
  "(OUTCOME_READING_VERSION, NAME_SCREEN_VERSION, FINANCE_BLANK_VERSION, AGENDA_CHECK_VERSION; for anything else " +
  `NIGHTLY_EXPORT_RULES.${pack}), then put this in export-rules.lock.json. Do not update the lock ` +
  `alone, unless you only added a case to this test.\n${JSON.stringify({ [key]: now }, null, 2)}`;

describe("a changed export rule changes its pack's rule version", () => {
  it("seeds both sides of the gates, so a gate change shows", async () => {
    const db = await seeded();
    const count = async (t: string) => (await exported(db, t)).rows.length;
    expect(await count("governments")).toBe(4);
    expect(await count("meetings")).toBe(7);
    expect(await count("meeting_pages")).toBe(2); // one read, one not opened
    expect(await count("agenda_items")).toBe(OUTCOMES.length * ACTIONS.length + 21);
    expect(await count("agenda_item_votes")).toBe(2 * (OUTCOMES.length * ACTIONS.length + 21));
    const items = (await exported(db, "agenda_items")).rows as Record<string, unknown>[];
    expect(new Set(items.map((r) => r["agenda_check"]))).toEqual(
      new Set(Object.keys(AGENDA_CHECKS)),
    );
    expect(await count("meeting_documents")).toBe(7);
    expect(await count("agenda_item_attachments")).toBe(OUTCOMES.length * ACTIONS.length + 21);
    expect(await count("census_finance")).toBe(2);
    expect(await count("officials")).toBe(3);
    expect(await count("official_terms")).toBe(4);
    for (const [t, n] of [
      ["census_employment", 3],
      ["census_building_permits", 3],
      ["epa_water_systems", 2],
      ["opioid_payments", 3],
    ] as const)
      expect(await count(t), t).toBe(n);
  });

  it("every published table is in a pack", () => {
    const packed = NIGHTLY_PACKS.flatMap((p) => [...p.tables]).sort();
    expect(packed).toEqual(["governments", ...V1_TABLES.map((t) => t.name)].sort());
  });

  it.each(NIGHTLY_PACKS.map((p) => p.id))("%s", async (pack) => {
    const db = await seeded();
    const tables: Record<string, string> = {};
    for (const t of NIGHTLY_PACKS.find((p) => p.id === pack)!.tables)
      tables[t] = await hash(await exported(db, t));
    const key = lockKey(pack);
    const now = { rules: ruleVersions(pack), tables };
    const recorded: { rules: string; tables: Record<string, string> } = lock[lockKey(pack)];
    const changed = Object.keys(tables).filter((t) => tables[t] !== recorded.tables[t]);
    if (now.rules === recorded.rules) {
      expect(changed, HOW(pack, key, changed, now)).toEqual([]);
    }
    const entry = JSON.stringify({ [key]: now }, null, 2);
    expect(now, `Record the new version in export-rules.lock.json:\n${entry}`).toEqual(recorded);
  });
});
