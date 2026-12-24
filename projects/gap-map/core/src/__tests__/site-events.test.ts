import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import {
  EVENTS_PER_REQUEST,
  EVENT_TYPES,
  EXPORT_KINDS,
  EVENT_TYPE_NAMES,
  FRUSTRATION_SIGNALS,
  REDACTED,
  REPORT_FLOW,
  REPORT_STATUSES,
  SITE_EVENT_RETENTION_DAYS,
  buildDailyReport,
  cleanupSiteEvents,
  isQuietDay,
  normalizePage,
  parseEvent,
  parseEventBatch,
  recordSiteEvents,
  redactText,
  renderReport,
  retentionCutoff,
  runDailyReport,
  siteEventsOnDay,
  type EventType,
  type ReportStatus,
} from "../site-events.js";
import { addTakedown } from "../takedowns.js";
import { NAME, publicTextDb } from "./public-reads.js";
import { migratedD1 } from "./sqlite-d1.js";

const TAB = "0123456789abcdef0123456789abcdef";

// One valid sample per event type. Typed as a Record so adding a type to EVENT_TYPES without a
// sample here fails type-check (golden-path: every registry needs a completeness test).
const SAMPLES: Record<EventType, Record<string, unknown>> = {
  view: { type: "view", page: "/g/161097", value: "Alabama" },
  search: { type: "search", page: "/", text: "Daphne", n: 3 },
  filter: { type: "filter", page: "/", name: "state", value: "Alabama" },
  export: { type: "export", page: "/g/161097", name: "government" },
  outbound: { type: "outbound", page: "/g/161097", value: "cityofdaphne.com" },
  report: { type: "report", page: "/g/161097", name: "wrong_website" },
  error: { type: "error", page: "/", name: "js_error", text: "x is not defined" },
  frustration: { type: "frustration", page: "/", name: "repeat_search" },
};

describe("event registry", () => {
  it("has a valid sample for every event type, and every sample is accepted", () => {
    expect(Object.keys(SAMPLES).sort()).toEqual([...EVENT_TYPE_NAMES].sort());
    for (const t of EVENT_TYPE_NAMES) expect(parseEvent(SAMPLES[t]), t).not.toBeNull();
  });

  it("is described on the Privacy page: every type's sentence is in privacy.html", () => {
    const read = readFileSync as unknown as (p: URL, enc: "utf8") => string;
    const html = read(
      new URL("../../../workers/site/public/privacy.html", import.meta.url),
      "utf8",
    ).replace(/\s+/g, " ");
    // The page and EVENT_TYPES[*].privacy say the same thing, in the words below.
    const words: Record<EventType, RegExp> = {
      view: /Which pages you open/,
      search: /What you type in the search box/,
      filter: /Which filters you use/,
      export: /When you start an export/,
      outbound: /When you follow a link to another website/,
      report: /When you open a Report form/,
      error: /Errors in your browser/,
      frustration: /Signs that something was hard/,
    };
    for (const t of EVENT_TYPE_NAMES) {
      expect(EVENT_TYPES[t].privacy.length, t).toBeGreaterThan(0);
      expect(html, t).toMatch(words[t]);
    }
    expect(html).toContain(`${SITE_EVENT_RETENTION_DAYS} days`);
    expect(html).toMatch(/No cookies, no IP address/);
  });
});

describe("parseEvent", () => {
  it("rejects unknown types, prototype keys and non-objects", () => {
    for (const bad of [
      null,
      "x",
      5,
      [],
      { type: "nope" },
      { type: "toString" },
      { type: "__proto__" },
    ]) {
      expect(parseEvent(bad)).toBeNull();
    }
  });

  it("keeps a search with its text and count; needs both", () => {
    expect(parseEvent({ type: "search", text: "  St.   Paul ", n: 0, page: "/" })).toMatchObject({
      type: "search",
      text: "St. Paul",
      n: 0,
    });
    expect(parseEvent({ type: "search", text: "x" })).toBeNull();
    expect(parseEvent({ type: "search", n: 2 })).toBeNull();
    expect(parseEvent({ type: "search", text: "x", n: -1 })).toBeNull();
    expect(parseEvent({ type: "search", text: "x", n: 1.5 })).toBeNull();
  });

  it("cuts long text and strips control characters; non-ASCII text survives", () => {
    const e = parseEvent({ type: "search", text: `Ñoño\n${"a".repeat(200)}`, n: 1 });
    expect(e?.text?.length).toBe(60);
    expect(e?.text).toMatch(/^Ñoño a/);
  });

  it("redacts what looks personal instead of storing it", () => {
    expect(redactText("jane@example.com")).toBe(REDACTED);
    expect(redactText("call 555 123 4567")).toBe(REDACTED);
    expect(redactText("https://x.org/a?token=1")).toBe(REDACTED);
    expect(redactText("Route 66 township")).toBe("Route 66 township");
    expect(parseEvent({ type: "search", text: "me@x.org", n: 0 })?.text).toBe(REDACTED);
    expect(parseEvent({ type: "error", name: "js_error", text: "bad 12345678" })?.text).toBe(
      REDACTED,
    );
  });

  it("accepts only the known frustration signals and a plain host for outbound", () => {
    for (const name of FRUSTRATION_SIGNALS) {
      expect(parseEvent({ type: "frustration", name })).not.toBeNull();
    }
    expect(parseEvent({ type: "frustration", name: "angry" })).toBeNull();
    expect(parseEvent({ type: "outbound", value: "https://x.gov/path?q=1" })).toBeNull();
    expect(parseEvent({ type: "outbound", value: "Example.GOV" })?.value).toBe("example.gov");
  });

  it("needs a name for export, report, error and filter (and a value for filter)", () => {
    expect(parseEvent({ type: "export" })).toBeNull();
    // Only the kind, never which file.
    expect(parseEvent({ type: "export", name: "odw-directory-csv.zip" })).toBeNull();
    for (const name of Object.keys(EXPORT_KINDS))
      expect(parseEvent({ type: "export", name })?.name).toBe(name);
    expect(parseEvent({ type: "report", name: "Bad Name!" })).toBeNull();
    expect(parseEvent({ type: "error" })).toBeNull();
    expect(parseEvent({ type: "filter", name: "state" })).toBeNull();
  });

  it("normalizes the page: no query or hash, government ids folded, odd paths to /other", () => {
    expect(normalizePage("/g/161097?x=1#y")).toBe("/g/:id");
    expect(normalizePage("/g/161097/")).toBe("/g/:id");
    expect(normalizePage("/privacy/")).toBe("/privacy");
    expect(normalizePage("/")).toBe("/");
    expect(normalizePage("/a b<script>")).toBe("/other");
    expect(normalizePage("https://evil.example/")).toBe("/other");
    expect(normalizePage("")).toBeNull();
    expect(normalizePage(5)).toBeNull();
  });
});

describe("parseEventBatch", () => {
  const ok = { tab: TAB, device: "phone", events: [SAMPLES.view] };

  it("accepts a good batch and counts dropped events", () => {
    const r = parseEventBatch({ ...ok, events: [SAMPLES.view, { type: "nope" }] });
    expect(r.ok && r.batch).toMatchObject({ tab: TAB, device: "phone", rejected: 1 });
    expect(r.ok && r.batch.events).toHaveLength(1);
  });

  it("rejects a bad envelope", () => {
    for (const bad of [
      null,
      "x",
      { ...ok, tab: "short" },
      { ...ok, tab: "G".repeat(32) },
      { ...ok, device: "tv" },
      { ...ok, events: [] },
      { ...ok, events: "no" },
      { ...ok, events: Array.from({ length: EVENTS_PER_REQUEST + 1 }, () => SAMPLES.view) },
      { ...ok, events: [{ type: "nope" }] },
    ]) {
      expect(parseEventBatch(bad).ok).toBe(false);
    }
  });
});

describe("storage, roll-up and cleanup (real SQLite)", () => {
  const batch = (day: string, tab: string, events: Record<string, unknown>[], device = "phone") => {
    const r = parseEventBatch({ tab, device, events });
    if (!r.ok) throw new Error(r.error);
    return recordSiteEvents(dbHolder.db, r.batch, new Date(`${day}T10:00:00Z`));
  };
  const dbHolder = {} as { db: D1Database };

  async function setup() {
    const { db } = await migratedD1();
    dbHolder.db = db;
    return db;
  }

  it("stores an event with the server's time and day and nothing else about the visitor", async () => {
    const db = await setup();
    await batch("2026-12-10", TAB, [SAMPLES.search]);
    const row = await db.prepare("SELECT * FROM site_events").first<Record<string, unknown>>();
    expect(row).toMatchObject({
      day: "2026-12-10",
      tab: TAB,
      device: "phone",
      type: "search",
      text: "Daphne",
      n: 3,
    });
    expect(Object.keys(row!).sort()).toEqual(
      ["at", "day", "device", "id", "n", "name", "page", "tab", "text", "type", "value"].sort(),
    );
    expect(await siteEventsOnDay(db, "2026-12-10")).toBe(1);
  });

  it("rolls days older than 90 into daily counts, deletes them, keeps recent days", async () => {
    const db = await setup();
    const now = new Date("2026-12-14T06:07:00Z");
    const old = retentionCutoff(now); // first day kept
    expect(old).toBe("2026-09-15");
    await batch("2026-09-14", TAB, [SAMPLES.view, SAMPLES.search, { ...SAMPLES.search, n: 0 }]);
    await batch("2026-09-14", "f".repeat(32), [SAMPLES.view, SAMPLES.export], "desktop");
    await batch("2026-09-15", TAB, [SAMPLES.view]);
    const r = await cleanupSiteEvents(db, now);
    expect(r).toMatchObject({ days: 1, deleted: 5, more: false });
    const left = await db.prepare("SELECT day FROM site_events").all<{ day: string }>();
    expect(left.results.map((x) => x.day)).toEqual(["2026-09-15"]);
    const daily = await db
      .prepare("SELECT type, name, device, count FROM site_event_daily ORDER BY type, name, device")
      .all();
    expect(daily.results).toEqual([
      { type: "export", name: "government", device: "desktop", count: 1 },
      { type: "search", name: "", device: "phone", count: 1 },
      { type: "search", name: "zero_result", device: "phone", count: 1 },
      { type: "view", name: "", device: "desktop", count: 1 },
      { type: "view", name: "", device: "phone", count: 1 },
      { type: "visit", name: "", device: "desktop", count: 1 },
      { type: "visit", name: "", device: "phone", count: 1 },
    ]);
    // Search text is not kept in the roll-up.
    expect(JSON.stringify(daily.results)).not.toContain("Daphne");
    // Nothing old is left, so a second run does nothing.
    expect(await cleanupSiteEvents(db, now)).toMatchObject({ days: 0, deleted: 0, more: false });
  });

  it("drains a backlog over several runs and reports that more remains", async () => {
    const db = await setup();
    for (let d = 1; d <= 9; d++) await batch(`2026-06-0${d}`, TAB, [SAMPLES.view]);
    const now = new Date("2026-12-14T06:07:00Z");
    expect(await cleanupSiteEvents(db, now)).toMatchObject({ days: 7, more: true });
    expect(await cleanupSiteEvents(db, now)).toMatchObject({ days: 2, more: false });
    const n = await db
      .prepare("SELECT COUNT(*) n FROM site_event_daily WHERE type='visit'")
      .first();
    expect(n).toEqual({ n: 9 });
  });
});

describe("daily report", () => {
  async function seeded() {
    const { db } = await migratedD1();
    const put = async (tab: string, device: string, events: Record<string, unknown>[]) => {
      const r = parseEventBatch({ tab, device, events });
      if (!r.ok) throw new Error(r.error);
      await recordSiteEvents(db, r.batch, new Date("2026-12-13T15:00:00Z"));
    };
    const A = "a".repeat(32);
    const B = "b".repeat(32);
    await put(A, "phone", [
      { type: "view", page: "/" },
      { type: "search", page: "/", text: "Daphne", n: 2 },
      { type: "search", page: "/", text: "daphne", n: 2 },
      { type: "search", page: "/", text: "xyzzy", n: 0 },
      { type: "view", page: "/g/1", value: "Alabama" },
      { type: "export", page: "/g/1", name: "government" },
      { type: "frustration", page: "/", name: "repeat_search" },
    ]);
    await put(B, "desktop", [
      { type: "view", page: "/g/2", value: "Alabama" },
      { type: "view", page: "/g/3", value: "Ohio" },
      { type: "filter", page: "/", name: "state", value: "Ohio" },
      { type: "outbound", page: "/g/2", value: "x.gov" },
      { type: "report", page: "/g/2", name: "wrong_website" },
      { type: "error", page: "/", name: "api_503", text: "/v1/search" },
    ]);
    // Another day's event must not count.
    const r = parseEventBatch({ tab: A, device: "phone", events: [{ type: "view", page: "/" }] });
    if (r.ok) await recordSiteEvents(db, r.batch, new Date("2026-12-12T15:00:00Z"));
    return db;
  }

  it("counts what the email reports, for that UTC day only", async () => {
    const db = await seeded();
    const r = await buildDailyReport(db, "2026-12-13");
    expect(r).toMatchObject({
      events: 13,
      visits: 2,
      pageviews: 4,
      exports: 1,
      exportKinds: [{ label: "government", count: 1 }],
      outbound: 1,
      reports: 1,
      nightly: null,
    });
    expect(r.devices).toEqual([
      { label: "desktop", count: 1 },
      { label: "phone", count: 1 },
    ]);
    expect(r.topSearches[0]).toEqual({ label: "daphne", count: 2 });
    expect(r.zeroResultSearches).toEqual([{ label: "xyzzy", count: 1 }]);
    expect(r.topStates).toEqual([
      { label: "Alabama", count: 2 },
      { label: "Ohio", count: 2 },
    ]);
    expect(r.topFilters).toEqual([{ label: "state: Ohio", count: 1 }]);
    expect(r.errors).toEqual([{ label: "api_503", count: 1 }]);
    expect(r.frustration).toEqual([{ label: "repeat_search", count: 1 }]);
    expect(isQuietDay(r)).toBe(false);
  });

  it("says how the nightly public files went", async () => {
    const db = await seeded();
    const nightly = { status: "published", note: "2026-12-14", problem: false };
    const text = renderReport(await buildDailyReport(db, "2026-12-13", [], nightly));
    expect(text).toContain("Nightly public files: published (2026-12-14)");
    expect(text).toContain("Exports started: 1 (one government 1)");
    expect(text).toContain("2 × daphne");
    expect(text).toContain("Searches with no result:\n  1 × xyzzy");
  });

  it("goes out on a day with no events when the nightly files need a look, and only then", async () => {
    const { db } = await migratedD1();
    const at = new Date("2026-12-14T13:00:00Z");
    const sent: string[] = [];
    const send = (_subject: string, text: string) => Promise.resolve(void sent.push(text));
    const fine = { status: "published", note: "2026-12-14", problem: false };
    const stuck = { status: "NOT FINISHED", note: "at publish", problem: true };
    expect(isQuietDay(await buildDailyReport(db, "2026-12-13", [], fine))).toBe(true);
    expect(await runDailyReport(db, send, at, [], stuck)).toMatchObject({ status: "sent" });
    expect(sent[0]).toContain("Nightly public files: NOT FINISHED (at publish)");
  });
});

describe("a stored file the site cannot show", () => {
  it("is in the report, which then goes out even on a day with no events", async () => {
    const { db } = await migratedD1();
    const at = new Date("2026-12-14T13:00:00Z");
    const sent: string[] = [];
    const send = (_subject: string, text: string) => Promise.resolve(void sent.push(text));
    expect(await runDailyReport(db, send, at, ["wastewater: missing"])).toMatchObject({
      status: "sent",
    });
    expect(sent[0]).toContain("hides its card (ops-admin skill):\n  wastewater: missing");
  });
});

describe("runDailyReport", () => {
  const at = new Date("2026-12-14T13:00:00Z");
  async function withEvent(n = 1) {
    const { db } = await migratedD1();
    for (let i = 0; i < n; i++) {
      const r = parseEventBatch({
        tab: TAB,
        device: "phone",
        events: [{ type: "view", page: "/" }],
      });
      if (r.ok) await recordSiteEvents(db, r.batch, new Date("2026-12-13T10:00:00Z"));
    }
    return db;
  }
  const rows = async (db: D1Database) =>
    (
      await db
        .prepare("SELECT status, subject_id FROM flow_runs WHERE flow = ? ORDER BY id")
        .bind(REPORT_FLOW)
        .all<{ status: string; subject_id: string }>()
    ).results;

  it("raises a removed name that shows again, by id only, even on a day with no events", async () => {
    const db = await publicTextDb();
    await addTakedown(db, { meetingId: 1, words: [`Zelmira ${NAME}`] });
    const send = vi.fn((_subject: string, _text: string) => Promise.resolve());
    expect((await runDailyReport(db, send, at)).status).toBe("quiet");
    await db
      .prepare("UPDATE agenda_items SET title = ?1 WHERE id = 3")
      .bind(`Claim of zelmira ${NAME.toLowerCase()}`)
      .run();
    const r = await runDailyReport(db, send, new Date("2026-12-15T13:00:00Z"));
    expect(r).toMatchObject({ status: "sent", takedowns: [{ meeting_id: 1, missed: 1 }] });
    const text = send.mock.calls[0]![1];
    expect(text).toContain("meeting 1: 1 texts still show it");
    expect(text.toLowerCase()).not.toContain(NAME.toLowerCase());
  });

  it("sends yesterday's report once and records it", async () => {
    const db = await withEvent();
    const send = vi.fn(() => Promise.resolve());
    expect(await runDailyReport(db, send, at)).toMatchObject({ status: "sent", day: "2026-12-13" });
    expect(send).toHaveBeenCalledWith(
      "Open Data Works site report 2026-12-13",
      expect.stringContaining("Visits (tabs): 1"),
    );
    // A later tick in the window does not send again.
    expect((await runDailyReport(db, send, new Date("2026-12-14T13:01:00Z"))).status).toBe(
      "already_done",
    );
    expect(send).toHaveBeenCalledTimes(1);
    expect(await rows(db)).toEqual([{ status: "sent", subject_id: "2026-12-13" }]);
  });

  it("sends nothing on a day without activity", async () => {
    const { db } = await migratedD1();
    const send = vi.fn(() => Promise.resolve());
    expect((await runDailyReport(db, send, at)).status).toBe("quiet");
    expect(send).not.toHaveBeenCalled();
    expect(await rows(db)).toEqual([{ status: "quiet", subject_id: "2026-12-13" }]);
  });

  it("records not_configured when no destination is wired, never a silent skip", async () => {
    const db = await withEvent();
    expect((await runDailyReport(db, null, at)).status).toBe("not_configured");
    expect(await rows(db)).toEqual([{ status: "not_configured", subject_id: "2026-12-13" }]);
  });

  it("surfaces a failed send, records it, and tries again on the next tick", async () => {
    const db = await withEvent();
    const boom = vi.fn(() => Promise.reject(new Error("destination not verified")));
    const r = await runDailyReport(db, boom, at);
    expect(r).toMatchObject({ status: "failed", error: "destination not verified" });
    const ok = vi.fn(() => Promise.resolve());
    expect((await runDailyReport(db, ok, new Date("2026-12-14T13:01:00Z"))).status).toBe("sent");
    expect((await rows(db)).map((x) => x.status)).toEqual(["failed", "sent"]);
  });

  it("only emits statuses the registry lists", async () => {
    const seen = new Set<ReportStatus>();
    const db0 = (await migratedD1()).db;
    seen.add((await runDailyReport(db0, null, at)).status); // quiet
    const db1 = await withEvent();
    seen.add((await runDailyReport(db1, null, at)).status); // not_configured
    seen.add((await runDailyReport(db1, null, at)).status); // already_done
    const db2 = await withEvent();
    seen.add((await runDailyReport(db2, () => Promise.reject(new Error("x")), at)).status);
    const db3 = await withEvent();
    seen.add((await runDailyReport(db3, () => Promise.resolve(), at)).status);
    expect([...seen].sort()).toEqual([...REPORT_STATUSES].sort());
  });
});
