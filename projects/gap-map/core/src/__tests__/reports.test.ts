import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { SECTION_IDS } from "../public-site.js";
import {
  REPORT_HONEYPOT_FIELD,
  REPORT_KINDS,
  REPORT_KIND_LABELS,
  REPORT_NOTE_MAX,
  REPORT_OPEN_STATUSES,
  REPORT_PUBLIC_NOTE_MAX,
  REPORT_RESOLVED_STATUSES,
  REPORT_SECTIONS,
  REPORT_STATUS_LABELS,
  REPORT_URL_MAX,
  USER_REPORT_STATUSES,
  adminReports,
  cleanReportUrl,
  median,
  parseReport,
  parseReportUpdate,
  publicReports,
  recordReport,
  reportsOnDay,
  reportsSummary,
  updateReport,
  type NewReport,
} from "../reports.js";
import { migratedD1, seedGovernments } from "./sqlite-d1.js";

const good = { government_id: "1", section: "meetings", kind: "missing" };

describe("parseReport", () => {
  it("accepts the four kinds, an optional note and an http(s) link", () => {
    for (const kind of REPORT_KINDS) {
      const r = parseReport({
        ...good,
        kind,
        note: "  Council agendas are on CivicClerk ",
        url: "https://x.gov/a",
      });
      expect(r).toEqual({
        ok: true,
        honeypot: false,
        report: {
          governmentId: "1",
          section: "meetings",
          kind,
          note: "Council agendas are on CivicClerk",
          url: "https://x.gov/a",
        },
      });
    }
    expect(parseReport(good)).toMatchObject({ ok: true, report: { note: null, url: null } });
    expect(parseReport({ ...good, note: "   ", url: "" })).toMatchObject({
      ok: true,
      report: { note: null, url: null },
    });
  });

  it("answers a filled honeypot as a success with nothing to store", () => {
    expect(parseReport({ ...good, [REPORT_HONEYPOT_FIELD]: "http://spam" })).toEqual({
      ok: true,
      report: null,
      honeypot: true,
    });
    expect(parseReport({ ...good, [REPORT_HONEYPOT_FIELD]: "" })).toMatchObject({
      honeypot: false,
    });
  });

  it.each([
    [null, "JSON object"],
    [[], "JSON object"],
    ["text", "JSON object"],
    [{ ...good, kind: "spam" }, "kind must be"],
    [{ ...good, section: "elsewhere" }, "section must be"],
    [{ ...good, government_id: "../etc" }, "Unknown government"],
    [{ ...good, government_id: 12 }, "Unknown government"],
    [{ ...good, government_id: null }, "names a government"],
    [{ kind: "wrong", section: "site", government_id: "1" }, "names a government"],
    [{ ...good, note: "x".repeat(REPORT_NOTE_MAX + 1) }, "under"],
    [{ ...good, note: 5 }, "note must be text"],
    [{ ...good, url: 5 }, "url must be text"],
    [{ ...good, url: "javascript:alert(1)" }, "web address"],
    [{ ...good, url: "data:text/html,hi" }, "web address"],
    [{ ...good, url: "x.gov" }, "web address"],
    [{ ...good, url: "https://user:pw@x.gov/" }, "web address"], // credentials in a URL are refused; pr-gate: allow
    [{ ...good, url: `https://x.gov/${"a".repeat(REPORT_URL_MAX)}` }, "web address"],
  ])("refuses %j", (body, msg) => {
    const r = parseReport(body);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain(msg);
  });

  it("takes a site-wide report with no government", () => {
    expect(parseReport({ section: "site", kind: "wrong" })).toMatchObject({
      ok: true,
      report: { governmentId: null, section: "site" },
    });
  });

  it("drops control characters but keeps line breaks", () => {
    const r = parseReport({ ...good, note: "a\u0000b\nc\u0007" });
    expect(r).toMatchObject({ report: { note: "ab\nc" } });
  });

  it("accepts every town page section, the page, the sources block and the meetings list", () => {
    for (const section of SECTION_IDS)
      expect(parseReport({ ...good, section }).ok, section).toBe(true);
    for (const section of ["page", "sources", "meetings_list"])
      expect(parseReport({ ...good, section }).ok, section).toBe(true);
  });
});

describe("cleanReportUrl", () => {
  it("normalizes an http(s) address", () => {
    expect(cleanReportUrl("HTTPS://Example.gov")).toBe("https://example.gov/");
    expect(cleanReportUrl("ftp://x.gov/")).toBeNull();
  });
});

describe("vocabularies (completeness)", () => {
  it("labels every kind and status, and splits statuses into open and resolved exactly", () => {
    expect(Object.keys(REPORT_KIND_LABELS)).toEqual([...REPORT_KINDS]);
    expect(Object.keys(REPORT_STATUS_LABELS)).toEqual([...USER_REPORT_STATUSES]);
    expect([...REPORT_OPEN_STATUSES, ...REPORT_RESOLVED_STATUSES].sort()).toEqual(
      [...USER_REPORT_STATUSES].sort(),
    );
    expect(REPORT_OPEN_STATUSES).toEqual(["new", "triaged", "fixing"]);
  });

  it("the migration's comments list exactly the code-owned vocabularies", () => {
    const readText = readFileSync as unknown as (path: URL, encoding: "utf8") => string;
    const sql = readText(new URL("../../../migrations/0036_reports.sql", import.meta.url), "utf8");
    expect(sql).toContain(`-- ${REPORT_KINDS.join(" | ")}`);
    expect(sql).toContain(`-- ${USER_REPORT_STATUSES.join(" | ")}`);
  });

  it("every status the admin update accepts is in the vocabulary, and 'new' is filing only", () => {
    for (const s of USER_REPORT_STATUSES)
      expect(parseReportUpdate({ status: s }).ok, s).toBe(s !== "new");
    expect(parseReportUpdate({ status: "closed" }).ok).toBe(false);
  });

  it("every section is a known page place", () => {
    expect(REPORT_SECTIONS).toEqual([...SECTION_IDS, "page", "sources", "meetings_list", "site"]);
  });
});

describe("parseReportUpdate", () => {
  it("takes a status, a public note, or both; clears the note with empty or null", () => {
    expect(parseReportUpdate({ status: "fixed", public_note: " Loaded CivicClerk. " })).toEqual({
      ok: true,
      update: { status: "fixed", public_note: "Loaded CivicClerk." },
    });
    expect(parseReportUpdate({ public_note: "" })).toEqual({
      ok: true,
      update: { public_note: null },
    });
    expect(parseReportUpdate({ public_note: null })).toEqual({
      ok: true,
      update: { public_note: null },
    });
    expect(parseReportUpdate({}).ok).toBe(false);
    expect(parseReportUpdate({ public_note: 3 }).ok).toBe(false);
    expect(parseReportUpdate({ public_note: "x".repeat(REPORT_PUBLIC_NOTE_MAX + 1) }).ok).toBe(
      false,
    );
    expect(parseReportUpdate([]).ok).toBe(false);
  });
});

describe("median", () => {
  it("is null for none, the middle for odd, the mean of the middle two for even", () => {
    expect(median([])).toBeNull();
    expect(median([5, 1, 3])).toBe(3);
    expect(median([4, 1, 3, 2])).toBe(2.5);
  });
});

async function seeded() {
  const { db, sqlite } = await migratedD1();
  seedGovernments(sqlite, [
    { id: "1", name: "CITY OF ROCKPORT", state: "TX", status: "found", population: 10436 },
    { id: "2", name: "City of Gone", state: "AR", population: 10 },
  ]);
  sqlite.prepare(`UPDATE governments SET is_active = 0 WHERE id = '2'`).all();
  return { db, sqlite };
}

const report = (over: Partial<NewReport> = {}): NewReport => ({
  governmentId: "1",
  section: "meetings",
  kind: "missing",
  note: "Council agendas moved",
  url: "https://rockporttx.portal.civicclerk.com/",
  ...over,
});

const at = (s: string) => new Date(s);

describe("recordReport and the public view", () => {
  it("stores a report with its filing event; refuses an unknown or inactive government", async () => {
    const { db, sqlite } = await seeded();
    const r = await recordReport(db, report(), at("2026-12-20T10:00:00Z"));
    expect(r).toEqual({ ok: true, id: 1 });
    expect(sqlite.prepare(`SELECT * FROM report_events`).all()).toEqual([
      {
        id: 1,
        report_id: 1,
        at: "2026-12-20T10:00:00.000Z",
        from_status: null,
        to_status: "new",
        public_note: null,
      },
    ]);
    expect(await recordReport(db, report({ governmentId: "2" }))).toEqual({
      ok: false,
      error: "unknown_government",
    });
    expect(await recordReport(db, report({ governmentId: "999" }))).toEqual({
      ok: false,
      error: "unknown_government",
    });
    const site = await recordReport(db, report({ governmentId: null, section: "site" }));
    expect(site).toEqual({ ok: true, id: 2 });
    // The second filing event points at the second report.
    expect(sqlite.prepare(`SELECT report_id FROM report_events ORDER BY id`).all()).toEqual([
      { report_id: 1 },
      { report_id: 2 },
    ]);
  });

  it("never shows the reporter's note or link publicly", async () => {
    const { db } = await seeded();
    await recordReport(db, report(), at("2026-12-20T10:00:00Z"));
    const list = await publicReports(db);
    expect(list).toHaveLength(1);
    const text = JSON.stringify(list);
    expect(text).not.toContain("Council agendas moved");
    expect(text).not.toContain("civicclerk");
    expect(list[0]).toEqual({
      id: 1,
      government_id: "1",
      government_name: "City of Rockport", // Census capitals tidied, as on the town page
      state: "TX",
      section: "meetings",
      kind: "missing",
      status: "new",
      filed: "2026-12-20",
      days_to_first_response: null,
      days_to_resolution: null,
      public_note: null,
    });
  });

  it("filters by government, newest first, and caps the list", async () => {
    const { db } = await seeded();
    await recordReport(db, report(), at("2026-12-01T00:00:00Z"));
    await recordReport(
      db,
      report({ governmentId: null, section: "site" }),
      at("2026-12-02T00:00:00Z"),
    );
    await recordReport(db, report({ kind: "wrong" }), at("2026-12-03T00:00:00Z"));
    expect((await publicReports(db)).map((r) => r.id)).toEqual([3, 2, 1]);
    expect((await publicReports(db, { governmentId: "1" })).map((r) => r.id)).toEqual([3, 1]);
    expect((await publicReports(db, { limit: 1 })).map((r) => r.id)).toEqual([3]);
    expect((await publicReports(db, { limit: -5 })).map((r) => r.id)).toEqual([3]);
  });

  it("refuses past the day's cap inside the insert, and writes no orphan event", async () => {
    const { db, sqlite } = await seeded();
    const day = at("2026-12-20T10:00:00Z");
    expect(await recordReport(db, report(), day, 2)).toEqual({ ok: true, id: 1 });
    expect(await recordReport(db, report(), day, 2)).toEqual({ ok: true, id: 2 });
    expect(await recordReport(db, report(), day, 2)).toEqual({ ok: false, error: "daily_cap" });
    expect(sqlite.prepare(`SELECT report_id FROM report_events ORDER BY id`).all()).toEqual([
      { report_id: 1 },
      { report_id: 2 },
    ]);
    // A new UTC day starts a new count.
    expect(await recordReport(db, report(), at("2026-12-21T00:00:01Z"), 2)).toEqual({
      ok: true,
      id: 3,
    });
  });

  it("counts reports per UTC day", async () => {
    const { db } = await seeded();
    await recordReport(db, report(), at("2026-12-19T23:59:59Z"));
    await recordReport(db, report(), at("2026-12-20T00:00:00Z"));
    await recordReport(db, report(), at("2026-12-20T23:59:59Z"));
    expect(await reportsOnDay(db, "2026-12-20")).toBe(2);
    expect(await reportsOnDay(db, "2026-12-31")).toBe(0);
  });
});

describe("updateReport, history and response times", () => {
  it("sets triaged_at once, resolved_at on resolving, clears it on reopening, logs each change", async () => {
    const { db, sqlite } = await seeded();
    await recordReport(db, report(), at("2026-12-01T00:00:00Z"));
    // A note alone does not count as a response.
    let r = await updateReport(db, 1, { public_note: "Looking" }, at("2026-12-01T12:00:00Z"));
    expect(r).toMatchObject({ status: "new", triaged_at: null, public_note: "Looking" });
    r = await updateReport(db, 1, { status: "triaged" }, at("2026-12-02T00:00:00Z"));
    expect(r).toMatchObject({ status: "triaged", triaged_at: "2026-12-02T00:00:00.000Z" });
    r = await updateReport(db, 1, { status: "fixing" }, at("2026-12-03T00:00:00Z"));
    expect(r!.triaged_at).toBe("2026-12-02T00:00:00.000Z");
    r = await updateReport(
      db,
      1,
      { status: "fixed", public_note: "Council meetings now read from CivicClerk." },
      at("2026-12-05T00:00:00Z"),
    );
    expect(r).toMatchObject({ status: "fixed", resolved_at: "2026-12-05T00:00:00.000Z" });
    // Re-sending the same status with a new note keeps the resolution time.
    r = await updateReport(
      db,
      1,
      { status: "fixed", public_note: "Done." },
      at("2026-12-06T00:00:00Z"),
    );
    expect(r!.resolved_at).toBe("2026-12-05T00:00:00.000Z");
    r = await updateReport(db, 1, { status: "triaged" }, at("2026-12-07T00:00:00Z"));
    expect(r).toMatchObject({ resolved_at: null, triaged_at: "2026-12-02T00:00:00.000Z" });
    expect(
      sqlite
        .prepare(`SELECT from_status, to_status, public_note FROM report_events ORDER BY id`)
        .all(),
    ).toEqual([
      { from_status: null, to_status: "new", public_note: null },
      { from_status: "new", to_status: "new", public_note: "Looking" },
      { from_status: "new", to_status: "triaged", public_note: null },
      { from_status: "triaged", to_status: "fixing", public_note: null },
      {
        from_status: "fixing",
        to_status: "fixed",
        public_note: "Council meetings now read from CivicClerk.",
      },
      { from_status: "fixed", to_status: "fixed", public_note: "Done." },
      { from_status: "fixed", to_status: "triaged", public_note: null },
    ]);
    expect(await updateReport(db, 99, { status: "fixed" })).toBeNull();
  });

  it("shows days to first response and resolution, and our public note", async () => {
    const { db } = await seeded();
    await recordReport(db, report(), at("2026-12-01T00:00:00Z"));
    await updateReport(db, 1, { status: "triaged" }, at("2026-12-02T12:00:00Z"));
    await updateReport(
      db,
      1,
      { status: "no_change", public_note: "The link is right." },
      at("2026-12-04T00:00:00Z"),
    );
    expect((await publicReports(db))[0]).toMatchObject({
      status: "no_change",
      days_to_first_response: 1.5,
      days_to_resolution: 3,
      public_note: "The link is right.",
    });
  });

  it("summarizes counts by status and the medians over the last 90 days", async () => {
    const { db } = await seeded();
    const now = at("2026-12-20T00:00:00Z");
    // Old: outside the window, counted by status only.
    await recordReport(db, report(), at("2026-08-01T00:00:00Z"));
    await updateReport(db, 1, { status: "fixed" }, at("2026-08-10T00:00:00Z"));
    // In the window: responses after 1, 2 and 4 days; one resolved after 6 days; one waiting.
    for (const [i, d] of [1, 2, 4].entries()) {
      await recordReport(db, report(), at(`2026-12-0${i + 1}T00:00:00Z`));
      await updateReport(db, i + 2, { status: "triaged" }, at(`2026-12-0${i + 1 + d}T00:00:00Z`));
    }
    await updateReport(db, 2, { status: "fixed" }, at("2026-12-07T00:00:00Z"));
    await recordReport(db, report(), at("2026-12-19T00:00:00Z"));
    const s = await reportsSummary(db, now);
    expect(s).toEqual({
      by_status: { new: 1, triaged: 2, fixing: 0, fixed: 2, no_change: 0, duplicate: 0 },
      total: 5,
      window_days: 90,
      filed_in_window: 4,
      median_days_to_first_response: 2,
      median_days_to_resolution: 6,
      waiting_in_window: 1,
    });
    const one = await reportsSummary(db, now, { governmentId: "9" });
    expect(one).toMatchObject({ total: 0, median_days_to_first_response: null });
  });

  it("lists for triage oldest first, by status or all open, with the private columns", async () => {
    const { db } = await seeded();
    await recordReport(db, report(), at("2026-12-01T00:00:00Z"));
    await recordReport(db, report({ kind: "wrong" }), at("2026-12-02T00:00:00Z"));
    await recordReport(db, report({ kind: "outdated" }), at("2026-12-03T00:00:00Z"));
    await updateReport(db, 2, { status: "fixed" }, at("2026-12-04T00:00:00Z"));
    await updateReport(db, 3, { status: "fixing" }, at("2026-12-04T00:00:00Z"));
    expect((await adminReports(db, { status: "new" })).map((r) => r.id)).toEqual([1]);
    expect((await adminReports(db, { status: "open" })).map((r) => r.id)).toEqual([1, 3]);
    const all = await adminReports(db);
    expect(all.map((r) => r.id)).toEqual([1, 2, 3]);
    expect(all[0]).toMatchObject({
      note: "Council agendas moved",
      url: "https://rockporttx.portal.civicclerk.com/",
      government_name: "CITY OF ROCKPORT",
    });
    expect(await adminReports(db, { limit: 1 })).toHaveLength(1);
  });
});
