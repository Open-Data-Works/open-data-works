import { AGENDA_CHECKS } from "../agenda-crosscheck.js";
import { describe, expect, it } from "vitest";
import {
  V1_AGENDA_ITEMS,
  V1_DIRECTORY,
  V1_MEETINGS,
  V1_MEETING_PAGES,
  V1_SQL_TABLES,
  V1_TABLES,
  V1_VOTES,
  V1ExportError,
  estimateCsvBytes,
  accuracyBenchmarksOf,
  isAccuracyBenchmark,
  missingSchemaColumns,
  parseMigrations,
  renderDataDictionary,
  renderTrustPage,
  shapeMeetingPageRows,
  screenV1Row,
  shapeV1Row,
  v1CountSql,
  v1CsvHeader,
  v1CsvLines,
  v1PageSql,
  v1ExportCount,
  v1ExportPage,
  type MeetingPageItem,
} from "../release-v1.js";
import { renderStoredColumns } from "../data-dictionary.js";
import { packetMinutesLabel } from "../packet-minutes-kind.js";
import { seedDatasets } from "./dataset-rows.js";
import { migratedD1, seedGovernments } from "./sqlite-d1.js";
import { voteReceipt, wilson } from "../trust.js";
import { MEETING_READINGS, type MeetingReading } from "../meetings-links.js";
import { OUTCOME_READINGS, OUTCOME_SOURCES } from "../agenda-outcome.js";

interface Fs {
  readFileSync: (path: URL, enc: "utf8") => string;
  readdirSync: (path: URL) => string[];
}
const fs = async () => (await import(/* @vite-ignore */ "node:fs")) as unknown as Fs;
const repo = (p: string) => new URL(`../../../../../${p}`, import.meta.url);

async function migrationFiles() {
  const { readFileSync, readdirSync } = await fs();
  const dir = repo("projects/gap-map/migrations/");
  return readdirSync(dir)
    .filter((f) => f.endsWith(".sql"))
    .sort()
    .map((name) => ({ name, sql: readFileSync(new URL(name, dir), "utf8") }));
}

async function seeded() {
  const { db, sqlite } = await migratedD1();
  seedGovernments(sqlite, [
    { id: "1", name: "City of One", state: "TX", status: "found" },
    { id: "2", name: "City of Two", state: "TX", status: "found" },
  ]);
  const run = (sql: string, ...p: unknown[]) => sqlite.prepare(sql).all(...p);
  run(
    `INSERT INTO source_snapshots (id, source, source_url, r2_key, sha256, bytes, fetched_at)
     VALUES (2, 'meetings_legistar', 'https://webapi.example/', 'k2', 'h2', 1, '2026-11-01T00:00:00Z')`,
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
  run("UPDATE government_websites SET candidate_id = CAST(government_id AS INTEGER) * 11");
  // A website the government no longer stands behind (layer 1 moved on to candidate 11).
  run(
    `INSERT INTO website_candidates (id, government_id, url, source, found_at, verdict)
     VALUES (12, '1', 'https://old-one.example/', 'manual', '2026-09-01', 'rejected')`,
  );
  const location = (id: number, gov: string, cand: number, verdict: string) =>
    run(
      `INSERT INTO essential_locations (id, government_id, website_candidate_id, category, url,
                                        host_kind, method, verdict, found_at)
       VALUES (?, ?, ?, 'meetings', ?, 'vendor', 'vendor_link', ?, 'x')`,
      id,
      gov,
      cand,
      `https://loc${id}.example/`,
      verdict,
    );
  location(101, "1", 11, "confirmed");
  location(102, "2", 22, "confirmed");
  location(103, "1", 11, "rejected"); // another government's portal, found out later
  location(104, "1", 12, "confirmed");
  run(
    `INSERT INTO meeting_sources (id, government_id, website_candidate_id, essential_location_id,
                                  platform, tenant, portal_url, status, created_at)
     VALUES (1, '1', 11, 101, 'legistar', 'one', 'https://one.example/', 'active', 'x'),
            (2, '2', 22, 102, 'legistar', 'one', 'https://one.example/', 'shared', 'x'),
            (3, '1', 11, 101, 'civicclerk', 'onecc', 'https://cc.example/', 'active', 'x'),
            (4, '1', 11, 103, 'legistar', 'other', 'https://other.example/', 'active', 'x'),
            (5, '1', 12, 104, 'legistar', 'old', 'https://old.example/', 'active', 'x')`,
  );
  const meeting = (id: number, src: number, gid: string, platform: string, agenda: string | null) =>
    run(
      `INSERT INTO meetings (id, meeting_source_id, government_id, platform, vendor_event_id,
                             body, meeting_date, agenda_url, snapshot_id, first_seen_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'City Council, "Regular"', '2026-10-13', ?, 2, 'x', '2026-11-01')`,
      id,
      src,
      gid,
      platform,
      String(100 + id),
      agenda,
    );
  meeting(1, 1, "1", "legistar", "https://one.example/a.pdf"); // in
  meeting(2, 2, "2", "legistar", null); // shared source: out
  meeting(3, 1, "1", "legistar", null); // withdrawn: out
  meeting(4, 3, "1", "civicclerk", "https://cc.example/a.pdf"); // in (meeting); items carry their label
  meeting(5, 4, "1", "legistar", null); // location rejected since: out
  meeting(6, 5, "1", "legistar", null); // website replaced since: out
  run(
    `INSERT INTO meeting_details (meeting_id, last_seen_at, last_seen_snapshot_id, withdrawn_at,
                                  updated_at)
     VALUES (1, 'x', 2, NULL, 'x'), (3, 'x', 2, '2026-11-02', 'x')`,
  );
  const item = (id: number, meetingId: number, platform: string, superseded: string | null) =>
    run(
      `INSERT INTO agenda_items (id, meeting_id, government_id, platform, vendor_item_id, title,
                                 topic_tag_source, snapshot_id, first_seen_at, updated_at,
                                 superseded_at)
       VALUES (?, ?, '1', ?, ?, 'Approve the budget', 'rules-v1', 2, 'x', 'x', ?)`,
      id,
      meetingId,
      platform,
      `i${id}`,
      superseded,
    );
  item(10, 1, "legistar", null); // in
  item(11, 1, "legistar", "2026-11-03"); // superseded: out
  item(12, 3, "legistar", null); // withdrawn meeting: out
  item(13, 4, "civicclerk", null); // in, labelled not_checked
  item(14, 5, "legistar", null); // meeting's location rejected: out
  const vote = (id: number, itemId: number, name: string, attribution: string | null) =>
    run(
      `INSERT INTO agenda_item_votes (id, agenda_item_id, motion_seq, person_name, vote,
                                      snapshot_id, updated_at, attribution)
       VALUES (?, ?, 0, ?, 'yes', 2, 'x', ?)`,
      id,
      itemId,
      name,
      attribution,
    );
  const link = (table: "doc" | "file", id: number, parent: number, url: string | null) =>
    run(
      table === "doc"
        ? `INSERT INTO meeting_documents (id, meeting_id, kind, label, url, format, snapshot_id,
                                          first_seen_at, updated_at)
           VALUES (?, ?, 'agenda', 'Agenda (PDF)', ?, 'pdf', 2, 'x', 'x')`
        : `INSERT INTO agenda_item_attachments (id, agenda_item_id, vendor_attachment_id, label, url,
                                                snapshot_id, updated_at)
           VALUES (?, ?, 'v' || ?1, 'Staff report.pdf', ?, 2, 'x')`,
      id,
      parent,
      url,
    );
  link("doc", 30, 1, "https://one.example/a.pdf"); // in
  link("doc", 31, 1, "javascript:alert(1)"); // in, its link empty
  link("doc", 32, 2, "https://two.example/a.pdf"); // shared source: out
  link("doc", 33, 3, "https://one.example/w.pdf"); // withdrawn meeting: out
  link("doc", 34, 4, "https://cc.example/p.pdf"); // in
  link("file", 40, 10, "https://one.example/r.pdf"); // in
  link("file", 41, 11, "https://one.example/s.pdf"); // superseded item: out
  link("file", 42, 12, "https://one.example/t.pdf"); // withdrawn meeting: out
  link("file", 43, 13, null); // in: the platform names the file and gives no link
  vote(20, 10, "Member A", "direct"); // in
  vote(21, 10, "Member B", null); // in (no attribution recorded)
  vote(22, 10, "Member C", "misattributed"); // out
  vote(23, 11, "Member A", null); // superseded item: out
  vote(24, 13, "Member A", null); // in: votes follow their item
  vote(25, 14, "Member A", null); // item of a gated-out meeting: out
  run(
    `INSERT INTO source_snapshots (id, source, source_url, r2_key, sha256, bytes, fetched_at)
     VALUES (3, 'census_finance_2022', 'https://census.example/', 'k3', 'h3', 1, '2026-11-01T00:00:00Z')`,
  );
  run(
    `INSERT INTO src_census_finance (snapshot_id, finance_id, government_id, fips_state, unit_type, name,
       data_year, item_count, imputed_item_count, reported_item_count, imputed, total_revenue)
     VALUES (3, '48200000001', '1', '48', 'municipal', 'ONE', 2022, 3, 0, 3, 0, 10)`,
  );
  seedDatasets((sql) => sqlite.exec(sql));
  return { db, sqlite, run };
}

const page = async (db: D1Database, table: (typeof V1_SQL_TABLES)[number]["name"]) =>
  (await db.prepare(v1PageSql(table)).bind(0, 1000).all<Record<string, unknown>>()).results;

describe("v1 gates (real SQL on the migrated schema)", () => {
  it("meetings: a source the loader still reads, not withdrawn", async () => {
    const { db } = await seeded();
    const rows = await page(db, "meetings");
    expect(rows.map((r) => r["meeting_id"])).toEqual([1, 4]);
    expect(rows[0]!["source_fetched_at"]).toBe("2026-11-01T00:00:00Z");
    const count = await db.prepare(v1CountSql("meetings")).first<Record<string, number>>();
    expect(count).toEqual({ n: 2, governments: 1 });
  });

  it("meetings: a quorum notice is not a meeting (meeting-notices.ts)", async () => {
    const { db, sqlite } = await seeded();
    sqlite
      .prepare(`UPDATE meetings SET body = 'Notice of Quorum: Chamber Banquet' WHERE id = 4`)
      .all();
    expect((await page(db, "meetings")).map((r) => r["meeting_id"])).toEqual([1]);
    sqlite.prepare(`UPDATE meetings SET body = 'Quorum Court' WHERE id = 4`).all();
    expect((await page(db, "meetings")).map((r) => r["meeting_id"])).toEqual([1, 4]);
  });

  it("agenda items: the api's publishable gate plus a published meeting", async () => {
    const { db } = await seeded();
    const rows = await page(db, "agenda_items");
    expect(rows.map((r) => [r["item_id"], r["agenda_check"]])).toEqual([
      [10, "not_needed"],
      [13, "not_checked"],
    ]);
    expect(Object.keys(rows[0]!)).not.toContain("topic_tag_source");
    const count = await db.prepare(v1CountSql("agenda_items")).first<Record<string, number>>();
    expect(count).toEqual({ n: 2, governments: 1 });
  });

  it("votes: publishable items only, never misattributed", async () => {
    const { db } = await seeded();
    const rows = await page(db, "agenda_item_votes");
    expect(rows.map((r) => r["vote_id"])).toEqual([20, 21, 24]);
    expect(rows[0]).toMatchObject({ item_id: 10, meeting_id: 1, government_id: "1" });
    const count = await db.prepare(v1CountSql("agenda_item_votes")).first<Record<string, number>>();
    expect(count).toEqual({ n: 3, governments: 1 });
  });

  it("packet minutes go out under our label until the platform lists minutes", async () => {
    const { db, run } = await seeded();
    const label = packetMinutesLabel(9);
    const url = "https://one.example/p.pdf?packet=true#page=9";
    run(
      `INSERT INTO meeting_documents (id, meeting_id, kind, label, url, format, snapshot_id,
                                      first_seen_at, updated_at)
       VALUES (35, 1, 'minutes_in_packet', ?, ?, 'pdf', 2, 'x', 'x')`,
      label,
      url,
    );
    run("UPDATE meetings SET minutes_url = NULL WHERE id = 1");
    const ours = async () =>
      (await v1ExportPage(db, "meeting_documents", 0, 10)).rows.filter(
        (r) => r["kind"] === "minutes_in_packet",
      );
    expect(await ours()).toMatchObject([{ document_id: 35, label, document_url: url }]);
    run("UPDATE meetings SET minutes_url = 'https://one.example/m.pdf' WHERE id = 1");
    expect(await ours()).toEqual([]);
    run("UPDATE meetings SET minutes_url = NULL WHERE id = 1");
    run("UPDATE meeting_documents SET kind = 'minutes' WHERE id = 30");
    expect(await ours()).toEqual([]);
  });

  it("documents follow their meeting and attachments their item; a bad link empties one cell", async () => {
    const { db } = await seeded();
    const docs = (await v1ExportPage(db, "meeting_documents", 0, 10)).rows;
    expect(docs.map((r) => [r["document_id"], r["document_url"]])).toEqual([
      [30, "https://one.example/a.pdf"],
      [31, null],
      [34, "https://cc.example/p.pdf"],
    ]);
    expect(docs[0]).toMatchObject({ meeting_id: 1, government_id: "1", label: "Agenda (PDF)" });
    const files = (await v1ExportPage(db, "agenda_item_attachments", 0, 10)).rows;
    expect(files.map((r) => [r["attachment_id"], r["item_id"], r["attachment_url"]])).toEqual([
      [40, 10, "https://one.example/r.pdf"],
      [43, 13, null],
    ]);
    for (const [t, n] of [
      ["meeting_documents", 3],
      ["agenda_item_attachments", 2],
    ] as const)
      expect(await db.prepare(v1CountSql(t)).first()).toEqual({ n, governments: 1 });
    // Pages walk the links in id order: no sort, and no scan of the meetings or items.
    for (const t of ["meeting_documents", "agenda_item_attachments"] as const) {
      const plan = await db
        .prepare(`EXPLAIN QUERY PLAN ${v1PageSql(t)}`)
        .bind(0, 10)
        .all<{ detail: string }>();
      const steps = plan.results.map((r) => r.detail).join("; ");
      expect(steps).toMatch(/SEARCH l USING INTEGER PRIMARY KEY/);
      expect(steps).not.toMatch(/TEMP B-TREE FOR ORDER BY|SCAN (m|i)\b/);
    }
  });

  it("officials: people by name, their terms, and the votes that link to them", async () => {
    const { db, sqlite } = await seeded();
    const none = await page(db, "agenda_item_votes");
    expect(none.length).toBeGreaterThan(0);
    expect(none.every((r) => r["official_id"] === null)).toBe(true);
    const [voter] = sqlite
      .prepare("SELECT person_name p FROM agenda_item_votes WHERE id = 20")
      .all() as { p: string }[];
    sqlite.exec(`
      INSERT INTO source_snapshots (id, source, source_url, r2_key, sha256, bytes, fetched_at)
        VALUES (90, 'legistar_officerecords', 'https://o.example/', 'k90', 'h90', 1, '2026-12-03T12:00:00Z');
      INSERT INTO officials (id, government_id, display_name, name_key, status, created_at, updated_at)
        VALUES (7, '1', 'Sample Member', 'sample member', 'verified', 'x', 'y'),
               (8, '1', 'Sample Voter', 'sample voter', 'observed', 'x', 'y'),
               (9, '1', 'Sample Removed', 'sample removed', 'retired', 'x', 'y');
      INSERT INTO official_terms (id, official_id, government_id, body, body_kind, office_title,
                                  start_date, end_date, source, source_url, snapshot_id, updated_at)
        VALUES (70, 7, '1', 'City Council', 'governing', 'Mayor', '2020-01-01', '2026-12-02',
                'legistar_officerecords', 'https://webapi.legistar.com/v1/one/officerecords/1', 90, 'y'),
               (71, 7, '1', 'City Council', 'governing', NULL, NULL, NULL, 'roster_page', NULL, 90, 'y'),
               (72, 9, '1', 'City Council', 'governing', 'Clerk', NULL, NULL, 'roster_page', NULL, 90, 'y')`);
    const people = (await v1ExportPage(db, "officials", 0, 10)).rows;
    expect(
      people.map((r) => [r["official_id"], r["name"], r["status"], r["stated_terms"]]),
    ).toEqual([
      [7, "Sample Member", "verified", 2],
      [8, "Sample Voter", "observed", 0],
    ]);
    const terms = (await v1ExportPage(db, "official_terms", 0, 10)).rows;
    expect(terms.map((r) => [r["term_id"], r["office_title"], r["term_when_read"]])).toEqual([
      [70, "Mayor", "past"],
      [71, null, "current"],
    ]);
    expect(terms[0]!["source_url"]).toContain(
      "officerecords?$filter=OfficeRecordId%20eq%201&$select=",
    );
    for (const t of ["officials", "official_terms"] as const)
      expect(await db.prepare(v1CountSql(t)).first()).toEqual({ n: 2, governments: 1 });

    const link = (official: number, tenant: string) =>
      sqlite
        .prepare(
          `INSERT OR REPLACE INTO official_vote_names (government_id, platform, tenant, person_name,
             official_id, match_rule, updated_at) VALUES ('1', 'legistar', ?, ?, ?, 'vendor_id', 'y')`,
        )
        .all(tenant, voter!.p, official);
    const linked = async () => (await page(db, "agenda_item_votes"))[0]!["official_id"];
    link(7, "another-site");
    expect(await linked()).toBeNull(); // the same name on another site is not this voter
    link(7, "one");
    expect(await linked()).toBe(7);
    expect((await voteReceipt(db, 20))!.vote.officialId).toBe(7);
    link(9, "one");
    expect(await linked()).toBeNull(); // taken down on request
  });

  it("pages by id: after and limit are honoured", async () => {
    const { db } = await seeded();
    const rows = (
      await db.prepare(v1PageSql("agenda_item_votes")).bind(20, 1).all<Record<string, unknown>>()
    ).results;
    expect(rows.map((r) => r["vote_id"])).toEqual([21]);
  });

  it("every SQL column is a declared column and the other way round", async () => {
    const { db, sqlite } = await seeded();
    sqlite.exec(`
      INSERT INTO officials (id, government_id, display_name, name_key, status, created_at, updated_at)
        VALUES (7, '1', 'Sample Member', 'sample member', 'observed', 'x', 'y');
      INSERT INTO official_terms (id, official_id, government_id, source, updated_at)
        VALUES (70, 7, '1', 'roster_page', 'y')`);
    for (const t of V1_SQL_TABLES) {
      const row = { ...(await page(db, t.name))[0]! };
      // The page cursor of a table with no id column is a paging aid, not an exported column.
      delete row["cursor"];
      // Checked into document_url / attachment_url (publicLinkOrNull).
      delete row["url"];
      // Read to decide whether the motion may show; not exported.
      delete row["shown_title"];
      delete row["item_section"];
      delete row["meeting_names"];
      delete row["outcome_reading"];
      // Exported with a field list added, so it is a computed column.
      if (t.name === "official_terms") delete row["source_url"];
      const declared = t.columns
        .filter((c) => c.name !== "receipt" && !c.compute)
        .map((c) => c.name);
      expect(Object.keys(row).sort(), t.name).toEqual([...declared].sort());
    }
  });
});

describe("outcome_reading", () => {
  const shape = (outcome: string | null, action: string | null) =>
    shapeV1Row(V1_AGENDA_ITEMS, { item_id: 1, outcome, action }, "test");
  const read = (outcome: string | null, action: string | null) =>
    shape(outcome, action)["outcome_reading"];

  it("says what the outcome tells about the item, and leaves the outcome alone", () => {
    expect(read("passed", "Denied")).toBe("against");
    expect(read("passed", "refer")).toBe("put_off");
    expect(read("passed", "Amended")).toBe("subsidiary");
    expect(read("passed", "FAILED")).toBe("contradicts");
    expect(read("passed", "Approved")).toBe("plain");
    expect(read("passed", null)).toBe("plain");
    expect(shape("passed", "Denied")["outcome"]).toBe("passed");
  });

  it("is empty unless the outcome is passed or failed", () => {
    for (const o of [null, "", "other"]) expect(read(o, "Denied")).toBeNull();
  });

  it("its note explains every value", () => {
    const c = V1_AGENDA_ITEMS.columns.find((x) => x.name === "outcome_reading")!;
    for (const r of OUTCOME_READINGS) expect(c.derived).toContain(`\`${r}\`:`);
  });
});

describe("outcome_from", () => {
  it("its note explains every value", () => {
    const c = V1_AGENDA_ITEMS.columns.find((x) => x.name === "outcome_from")!;
    for (const v of OUTCOME_SOURCES) expect(c.derived).toContain(`\`${v}\`:`);
  });

  it("a denial with no motion result is not read as a motion to deny that failed", () => {
    const raw = { item_id: 1, outcome: "failed", action: "Denied", outcome_from: "action" };
    const row = shapeV1Row(V1_AGENDA_ITEMS, screenV1Row("agenda_items", raw), "test");
    expect(V1_AGENDA_ITEMS.columns.at(-1)!.name).toBe("outcome_from");
    expect(row).toMatchObject({
      outcome: "failed",
      outcome_reading: "plain",
      outcome_from: "action",
    });
  });
});

describe("agenda_check", () => {
  it("its note explains every label", () => {
    const c = V1_AGENDA_ITEMS.columns.find((x) => x.name === "agenda_check")!;
    for (const [label, meaning] of Object.entries(AGENDA_CHECKS))
      expect(c.derived).toContain(`\`${label}\`: ${meaning}`);
  });
});

describe("shapeV1Row", () => {
  it("types, nulls, receipts and quoting", async () => {
    const { db } = await seeded();
    const raw = (await page(db, "meetings"))[0]!;
    const row = shapeV1Row(V1_MEETINGS, raw, "test");
    expect(row).toMatchObject({
      meeting_id: 1,
      cancelled: 0,
      title: null,
      receipt: "/receipts/meeting/1",
    });
    const csv = v1CsvHeader(V1_MEETINGS) + v1CsvLines(V1_MEETINGS, [row]);
    expect(csv).toContain('"City Council, ""Regular"""');
    expect(csv.split("\r\n")).toHaveLength(3);
  });

  it("labels a calendar entry that is no meeting, last in the row", () => {
    const base = { meeting_id: 1, government_id: "1", platform: "civicclerk", body: null };
    const entry = (o: object) => shapeV1Row(V1_MEETINGS, { ...base, ...o }, "t")["entry"];
    expect(entry({ title: "City Offices - CLOSED" })).toBe("office_closed");
    expect(entry({ title: "Food Truck Festival" })).toBe("event");
    expect(entry({ title: "Food Truck Festival", agenda_url: "https://a.gov/1.pdf" })).toBeNull();
    expect(entry({ title: "Council Meeting" })).toBeNull();
    expect(V1_MEETINGS.columns.at(-1)?.name).toBe("entry");
  });

  it("refuses a non-http URL, user info and a non-integer id", () => {
    const base = {
      meeting_id: 1,
      government_id: "1",
      platform: "legistar",
      meeting_date: "2026-10-13",
    };
    expect(() =>
      shapeV1Row(V1_MEETINGS, { ...base, agenda_url: "mailto:clerk@example.gov" }, "t"),
    ).toThrow(V1ExportError);
    expect(() =>
      shapeV1Row(V1_MEETINGS, { ...base, video_url: "https://u:p@example.gov/v" }, "t"),
    ).toThrow(/user info/);
    expect(() => shapeV1Row(V1_MEETINGS, { ...base, meeting_id: "1.5" }, "t")).toThrow(/integer/);
  });
});

describe("shapeMeetingPageRows", () => {
  const item = (
    id: number,
    reading: MeetingReading | null,
    over: { date?: string; agenda?: string; government?: string } = {},
  ): MeetingPageItem => ({
    id,
    government_id: over.government ?? "1",
    page_url: "https://one.example/meetings",
    snapshot_id: 2,
    extractor_version: "page-v14",
    meeting_date: over.date ?? "2026-10-13",
    agenda_url: over.agenda ?? "https://one.example/a.pdf",
    public_body: "Archived City Council",
    public_title: "October 13,  2026",
    publish: {
      ...(reading ? { reading, linksCheckedOn: "2026-12-01" } : {}),
      agendaUrl: over.agenda ?? "https://one.example/a.pdf",
      minutesUrl: null, // dropped by the gate
      videoUrl: null,
    },
  });
  const ids = (...items: MeetingPageItem[]) =>
    shapeMeetingPageRows(items, "TX").map((r) => r["extraction_id"]);

  it("keeps labelled rows with the gate's kept links, its board and its link text", () => {
    const rows = shapeMeetingPageRows([item(1, "document_read"), item(2, null)], "TX");
    expect(rows).toEqual([
      {
        extraction_id: 1,
        government_id: "1",
        page_url: "https://one.example/meetings",
        meeting_date: "2026-10-13",
        agenda_url: "https://one.example/a.pdf",
        minutes_url: null,
        video_url: null,
        extractor_version: "page-v14",
        snapshot_id: 2,
        reading: "document_read",
        links_checked_on: "2026-12-01",
        body: "City Council",
        page_title: "October 13, 2026",
      },
    ]);
  });
  it("leaves out an unopened row that repeats another, or shares its file with another date", () => {
    const n = "document_not_opened";
    expect(ids(item(1, n), item(2, n))).toEqual([1]);
    expect(ids(item(1, n), item(2, n, { date: "2026-10-27" }))).toEqual([]);
    // The document was read: it vouches for its own row, not for the other date.
    expect(ids(item(1, "document_read"), item(2, n, { date: "2026-10-27" }))).toEqual([1]);
    // A withheld row's date counts too: the page still lists the file under it.
    expect(ids(item(1, n), item(2, null, { date: "2026-10-27" }))).toEqual([]);
    // Two files on one date, and two governments with one file, are not repeats.
    expect(ids(item(1, n), item(2, n, { agenda: "https://one.example/b.pdf" }))).toEqual([1, 2]);
    expect(ids(item(1, n), item(2, n, { government: "2", date: "2026-10-27" }))).toEqual([1, 2]);
  });
  it("leaves out a link with a sign-in, an email address or a token, and keeps the rest", () => {
    const read = (id: number, path: string) =>
      item(id, "document_read", { agenda: `https://${path}` });
    expect(
      ids(
        read(1, "www.@one.example/a.pdf"),
        read(2, "one.example/scanner@one.example_1.pdf"),
        read(3, "one.example/a.pdf?access_token=abc"),
        read(4, "one.example/2026/@May%2014%202026%20Agenda.pdf"),
        read(5, "one.example/b.pdf?t=202601"),
      ),
    ).toEqual([4, 5]);
  });
  it("counts the dates of rows not handed in, when told of them", () => {
    const [a, b] = [item(1, "document_not_opened"), item(2, null, { date: "2026-10-27" })];
    expect(shapeMeetingPageRows([a], "TX")).toHaveLength(1);
    expect(shapeMeetingPageRows([a], "TX", [a, b])).toHaveLength(0);
  });
  it("says in the dictionary what each label means and how the check came out", () => {
    const note = V1_MEETING_PAGES.columns.find((c) => c.name === "reading")!.derived!;
    for (const r of MEETING_READINGS) expect(note).toContain(`\`${r}\``);
    expect(note).toContain("126 of 132 were right (95% interval 90% to 98%); 6 more");
    expect(note).toContain("75 of 76 were right and 4 could not be settled");
    const body = V1_MEETING_PAGES.columns.find((c) => c.name === "body")!.derived!;
    expect(body).toContain("55 of 58 names were right (95% interval 86% to 98%)");
  });
  it("an empty page is no rows", () => {
    expect(shapeMeetingPageRows([], "TX")).toEqual([]);
  });
});

describe("estimateCsvBytes", () => {
  it("scales the sample's average line and counts the header once", () => {
    const rows = [{ vote_id: 1 }, { vote_id: 22 }];
    const est = estimateCsvBytes(V1_VOTES, rows, 1000);
    const header = v1CsvHeader(V1_VOTES).length;
    const body = v1CsvLines(V1_VOTES, rows).length;
    expect(est).toEqual({ rows: 1000, sampleRows: 2, csvBytes: header + (body / 2) * 1000 });
    expect(estimateCsvBytes(V1_VOTES, [], 0).csvBytes).toBe(header);
  });
});

describe("parseMigrations", () => {
  it("applies CREATE, ADD COLUMN, DROP COLUMN in order and keeps comments", () => {
    const s = parseMigrations([
      {
        name: "1.sql",
        sql: `CREATE TABLE t (
  id   INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,  -- the name
  gone TEXT,
  ref  INTEGER REFERENCES other(id), -- a pointer
  UNIQUE (name)
);`,
      },
      {
        name: "2.sql",
        sql: "ALTER TABLE t ADD COLUMN extra TEXT; -- added\nALTER TABLE t DROP COLUMN gone;",
      },
    ]);
    const t = s.get("t")!;
    expect([...t.keys()]).toEqual(["id", "name", "ref", "extra"]);
    expect(t.get("name")).toMatchObject({ type: "TEXT", notNull: true, comment: "the name" });
    expect(t.get("ref")).toMatchObject({ references: "other.id", comment: "a pointer" });
    expect(t.get("id")!.notNull).toBe(true);
    expect(t.get("extra")!.comment).toBe("added");
  });

  it("the real migrations hold every column the v1 files export", async () => {
    const schema = parseMigrations(await migrationFiles());
    expect(missingSchemaColumns(schema, [V1_DIRECTORY, ...V1_TABLES])).toEqual([]);
    expect(schema.get("agenda_items")?.has("superseded_at")).toBe(true);
    expect(schema.get("governments")?.has("website_url")).toBe(false); // dropped in 0010
  });

  it("names a column that does not exist", () => {
    const schema = parseMigrations([
      { name: "x", sql: "CREATE TABLE meetings (\n  id INTEGER\n);" },
    ]);
    expect(missingSchemaColumns(schema, [V1_MEETINGS])).toContain(
      "odw-meetings.government_id <- meetings.government_id",
    );
    expect(() => renderDataDictionary(schema)).toThrow(V1ExportError);
  });
});

describe("release/v1 documents do not drift", () => {
  it("DATA-DICTIONARY.md is what the generator writes", async () => {
    const { readFileSync } = await fs();
    const want = renderDataDictionary(parseMigrations(await migrationFiles()));
    const have = readFileSync(repo("release/v1/DATA-DICTIONARY.md"), "utf8");
    // Regenerate with: node projects/gap-map/scripts/release-v1-docs.mjs
    expect(have).toBe(want);
  });

  it("stored-columns.ts is what the generator writes", async () => {
    const { readFileSync } = await fs();
    const want = renderStoredColumns(parseMigrations(await migrationFiles()));
    // Regenerate with: node projects/gap-map/scripts/release-v1-docs.mjs
    expect(readFileSync(repo("projects/gap-map/core/src/stored-columns.ts"), "utf8")).toBe(want);
  });

  it("describes the directory answer columns by their own values, not a source column's", async () => {
    const doc = renderDataDictionary(parseMigrations(await migrationFiles()));
    const line = (c: string) => doc.split("\n").find((l) => l.startsWith(`| \`${c}\` |`)) ?? "";
    expect(line("directory_status")).toContain("website \\| none \\| not_found \\| not_searched");
    expect(line("directory_status")).not.toMatch(/unresolved|INTEGER|TEXT/);
    expect(line("not_found_record")).not.toMatch(/INTEGER|NOT NULL/);
    expect(line("not_found_searched_at")).not.toMatch(/TEXT|NOT NULL/);
  });

  it("the dictionary covers every exported column of every file", async () => {
    const doc = renderDataDictionary(parseMigrations(await migrationFiles()));
    for (const t of [V1_DIRECTORY, ...V1_TABLES]) {
      expect(doc).toContain(`## \`${t.file}\``);
      for (const c of t.columns) expect(doc, `${t.file}.${c.name}`).toContain(`| \`${c.name}\` |`);
    }
  });
});

describe("renderTrustPage", () => {
  const bench = {
    kind: "accuracy",
    dataset: "meetings",
    scope: "self-hosted pages, page-v14, 23 states",
    measure: "date + links",
    sample: "all23-page-v14-2026-12-seed20261206",
    checked_on: "2026-12-05",
    drawn: 100,
    judged: 91,
    correct: 89,
    bar: 0.95,
    method: "seeded draw",
    source: "D1 meeting_checks",
  };
  it("computes accuracy and the Wilson interval from the counts", () => {
    const page = renderTrustPage([{ file: "m.json", json: bench }]);
    expect(page).toContain("| 89 / 91 | 97.8% | 92.3–99.4 | 9 | 95% |");
    expect(page).toContain("point passes, lower bound below the bar");
  });
  it("skips files that are not accuracy benchmarks and names unchecked datasets", () => {
    const page = renderTrustPage([
      { file: "m.json", json: bench },
      { file: "data-wonder.json", json: { tableRows: {} } },
    ]);
    expect(page).not.toContain("data-wonder");
    expect(page).toContain("**Website directory**: no check in docs/benchmarks yet.");
    expect(page).not.toContain("**Meetings**: no check");
  });
  it("a superseded check is listed under methods but not in the table", () => {
    const page = renderTrustPage([
      { file: "a.json", json: { ...bench, correct: 80, superseded_by: "b.json" } },
    ]);
    expect(page).not.toContain("| 80 / 91 |");
    expect(page).toContain("(superseded)");
    expect(page).toContain("**Meetings**: no check");
  });
  it("states the directory coverage by count and population when given, else points to the manifest", () => {
    const page = renderTrustPage([{ file: "m.json", json: bench }], {
      governments: 38736,
      active: 38630,
      resolved: 29148,
      resolved_share_by_count: 0.754543,
      population_active: 569732339,
      population_resolved: 564838144,
      resolved_share_by_population: 0.99141,
    });
    expect(page).toContain("29,148 of 38,630 (75.5%) by count");
    expect(page).toContain("564,838,144 of 569,732,339 (99.1%) by population");
    expect(page).toContain("overlapping");
    const near = renderTrustPage([{ file: "m.json", json: bench }], {
      governments: 38736,
      active: 38630,
      resolved: 38615,
      resolved_share_by_count: 38615 / 38630,
      population_active: 10,
      population_resolved: 10,
      resolved_share_by_population: 1,
    });
    expect(near).toContain("(99.9%) by count");
    expect(near).toContain("(100.0%) by population");
    expect(renderTrustPage([{ file: "m.json", json: bench }])).toContain(
      "is counted in the export's",
    );
  });
  it("below the bar is said plainly; bad files are refused", () => {
    const page = renderTrustPage([{ file: "m.json", json: { ...bench, correct: 80 } }]);
    expect(page).toContain("**below the bar**");
    expect(isAccuracyBenchmark({ ...bench, correct: 92 })).toBe(false);
    expect(isAccuracyBenchmark({ ...bench, dataset: "other" })).toBe(false);
  });
  it("every v1 table and the directory are described", () => {
    expect(V1_TABLES.map((t) => t.file)).toEqual([
      "odw-meetings",
      "odw-meeting-pages",
      "odw-agenda-items",
      "odw-votes",
      "odw-finance",
      "odw-officials",
      "odw-official-terms",
      "odw-meeting-documents",
      "odw-item-attachments",
      "odw-jobs",
      "odw-permits",
      "odw-water",
      "odw-opioid-payments",
    ]);
    expect(V1_AGENDA_ITEMS.columns.map((c) => c.name)).not.toContain("topic_tag_source");
  });
});

describe("v1ExportPage / v1ExportCount", () => {
  it("pages to the end with next_after, shaped rows", async () => {
    const { db } = await seeded();
    const first = await v1ExportPage(db, "agenda_item_votes", 0, 1);
    expect(first.rows.map((r) => r["vote_id"])).toEqual([20]);
    expect(first.next_after).toBe(20);
    const second = await v1ExportPage(db, "agenda_item_votes", 20, 1);
    expect(second.rows.map((r) => r["vote_id"])).toEqual([21]);
    expect(second.next_after).toBe(21);
    const third = await v1ExportPage(db, "agenda_item_votes", 24, 1);
    expect(third).toMatchObject({ rows: [], next_after: null });
    const items = await v1ExportPage(db, "agenda_items", 0, 1000);
    expect(items.rows[0]).toMatchObject({ item_id: 10, receipt: "/receipts/agenda-item/10" });
    expect(items.next_after).toBeNull();
  });
  it("counts and samples", async () => {
    const { db } = await seeded();
    const c = await v1ExportCount(db, "meetings");
    expect(c).toMatchObject({ table: "meetings", rows: 2, governments: 1 });
    expect(c.sample).toHaveLength(2);
  });
  it("refuses an unknown table", async () => {
    const { db } = await seeded();
    await expect(v1ExportPage(db, "governments", 0, 10)).rejects.toThrow(V1ExportError);
  });
});

describe("accuracyBenchmarksOf: the directory-v1 benchmark file", () => {
  it("reads both checks from the real file, and the computed interval matches the file's own", async () => {
    const { readFileSync } = await fs();
    const json: unknown = JSON.parse(
      readFileSync(repo("docs/benchmarks/directory-v1-2026-12-05.json"), "utf8"),
    );
    const got = accuracyBenchmarksOf(json);
    expect(got.map((b) => b.scope)).toEqual([
      "Official website (odw-governments website_url), v1 directory audit",
      "No website (website_status confirmed_none), v1 directory audit",
    ]);
    const file = json as {
      accuracy: { summary: { judged: number; pass: number; wilson95: number[] } };
      confirmed_none: { summary: { wilson95: number[] } };
    };
    expect(got[0]).toMatchObject({
      judged: file.accuracy.summary.judged,
      correct: file.accuracy.summary.pass,
    });
    // The website check is superseded by a later re-check (listed under methods, not in the
    // table), so check its interval directly against the file's own.
    expect(got[0]!.superseded_by).toMatch(/^directory-websites-found-recheck-2026-12-15\.json /);
    const [lo, hi] = file.accuracy.summary.wilson95;
    const wci = wilson(got[0]!.correct, got[0]!.judged)!;
    expect([wci.low.toFixed(1), wci.high.toFixed(1)]).toEqual([lo!.toFixed(1), hi!.toFixed(1)]);
    const page = renderTrustPage([{ file: "directory-v1-2026-12-05.json", json }]);
    expect(page).toContain(
      "Official website (odw-governments website_url), v1 directory audit (superseded)",
    );
    // The confirmed_none spot check is superseded (listed under methods, not in the table), so
    // check its interval directly against the file's own.
    const [clo, chi] = file.confirmed_none.summary.wilson95;
    const ci = wilson(got[1]!.correct, got[1]!.judged)!;
    expect([ci.low.toFixed(1), ci.high.toFixed(1)]).toEqual([clo!.toFixed(1), chi!.toFixed(1)]);
  });
  it("an accuracy file is itself; other shapes hold nothing", () => {
    expect(accuracyBenchmarksOf({ benchmark: "data-wonder" })).toEqual([]);
    expect(accuracyBenchmarksOf({ benchmark: "directory-v1", date: "2026-12-05" })).toEqual([]);
    expect(
      accuracyBenchmarksOf({
        benchmark: "directory-v1",
        date: "2026-12-05",
        accuracy: { n: 10, summary: { judged: 11, pass: 9 } }, // judged > drawn: refused
      }),
    ).toEqual([]);
    // An empty superseded_by is ignored, so the website check stays current.
    const [current] = accuracyBenchmarksOf({
      benchmark: "directory-v1",
      date: "2026-12-05",
      accuracy: { n: 10, superseded_by: "", summary: { judged: 9, pass: 9 } },
    });
    expect(current?.superseded_by).toBeUndefined();
  });
});

describe("spot checks", () => {
  it("confirmed_none is a spot check: interval shown, no bar, no pass/fail", async () => {
    const { readFileSync } = await fs();
    const json: unknown = JSON.parse(
      readFileSync(repo("docs/benchmarks/directory-v1-2026-12-05.json"), "utf8"),
    );
    // The real file's spot check is folded into a later combined check; render it unsuperseded.
    const raw = json as { confirmed_none: Record<string, unknown> };
    const spot = { ...raw.confirmed_none };
    delete spot["superseded_by"];
    const alone: unknown = { ...raw, confirmed_none: spot };
    const none = accuracyBenchmarksOf(alone)[1]!;
    expect(none).toMatchObject({ bar: null, intended_bar: 0.97 });
    expect(none.superseded_by).toBeUndefined();
    const page = renderTrustPage([{ file: "d.json", json: alone }]);
    const row = page.split("\n").find((l) => l.includes("confirmed_none") && l.startsWith("|"))!;
    expect(row).toContain("| - | spot check, not gated |");
    expect(row).not.toContain("below the bar");
    expect(page).toContain("a larger sample is needed before it is gated against 97%");
    expect(page).toContain("Even 30 / 30 correct would have a lower bound of 88.6%");
  });
  it("the spot check is superseded by the combined none-check, itself by the 2026-12-14 re-check", async () => {
    const { readFileSync } = await fs();
    const read = (f: string): unknown =>
      JSON.parse(readFileSync(repo(`docs/benchmarks/${f}`), "utf8"));
    const dir = read("directory-v1-2026-12-05.json");
    const combinedFile = "none-check-combined-2026-12-07.json";
    const recheckFile = "directory-confirmed-none-recheck-2026-12-14.json";
    expect((read(combinedFile) as { superseded_by?: string }).superseded_by).toMatch(
      new RegExp(`^${recheckFile.replace(/\./g, "\\.")} `),
    );
    expect(accuracyBenchmarksOf(dir)[1]?.superseded_by).toBe(combinedFile);
    const page = renderTrustPage([
      { file: "directory-v1-2026-12-05.json", json: dir },
      { file: "none-check-2026-12-07.json", json: read("none-check-2026-12-07.json") },
      { file: combinedFile, json: read(combinedFile) },
      { file: recheckFile, json: read(recheckFile) },
    ]);
    const rows = page.split("\n").filter((l) => l.includes("confirmed_none") && l.startsWith("|"));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toContain("| 100 / 100 | 100.0% | 96.3–100 |");
    expect(page).toContain(
      "### Website directory: No website (website_status confirmed_none), both checks combined (superseded)",
    );
    expect(page).not.toContain("a larger sample is needed before it is gated");
  });
});
