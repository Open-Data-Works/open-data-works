import { describe, expect, it } from "vitest";
import {
  EVIDENCE_ROLES,
  PACKET_DOC_CHARS,
  liveMeeting,
  meetingDifferences,
  meetingEvidence,
  meetingPacket,
  meetingRecordAndAgenda,
  meetingSourceEvidence,
  meetingSourcePacket,
  type EvidencePage,
} from "../check-meetings.js";
import {
  benchmarkOf,
  checkSampleProblems,
  checkSampleSql,
  combineVerdicts,
  drawSeeded,
  evidencePacket,
  evidenceUrlsOf,
  tallyCheck,
  triageEvidence,
  type CheckRow,
} from "../check-harness.js";
import { migratedD1, seedGovernments } from "./sqlite-d1.js";

const SINCE = "2026-12-21T08:00:00Z";

const EVENT = {
  id: 55,
  eventName: "City Council Regular Meeting",
  categoryName: "City Council",
  startDateTime: "2026-11-03T18:00:00Z",
  publishedFiles: [{ type: "Agenda", name: "Agenda", fileId: 9, url: "stream/X/a.pdf" }],
};
const clerk = (over: Record<string, unknown> = {}): CheckRow => ({
  row_id: 1,
  name: "CITY OF EXAMPLE",
  state: "FL",
  gov_type: "municipal",
  platform: "civicclerk",
  tenant: "examplefl",
  portal_url: "https://examplefl.portal.civicclerk.com/",
  vendor_event_id: "55",
  body: "City Council",
  title: "City Council Regular Meeting",
  meeting_date: "2026-11-03",
  meeting_time: "18:00",
  agenda_url:
    "https://examplefl.api.civicclerk.com/v1/Meetings/GetMeetingFileStream(fileId=9,plainText=false)",
  minutes_url: null,
  ...over,
});
const got = (role: EvidencePage["role"], over: Partial<EvidencePage> = {}): EvidencePage => ({
  role,
  url: `https://x.test/${role}`,
  outcome: "fetched",
  contentType: "application/json",
  ...over,
});
const record = got("record", { body: JSON.stringify(EVENT) });
const agenda = got("agenda", {
  contentType: "application/pdf",
  file: "pages/1.pdf",
  pdfText: "City of Example\nCity Council Regular Meeting\nNovember 3, 2026 6:00 PM\nAGENDA",
});

describe("evidence pages", () => {
  it("a source: the portal through the loader's API, the own site and one agenda", () => {
    const row = clerk({ website_url: "https://example.test/", latest_date: "2026-12-09" });
    const e = meetingSourceEvidence(row);
    expect(e.map((x) => x.role)).toEqual(["portal", "site", "agenda"]);
    expect(e[0]!.url).toMatch(/^https:\/\/examplefl\.api\.civicclerk\.com\/v1\/Events\?/);
    expect(decodeURIComponent(e[0]!.url)).toContain("2026-10-25");
    const ac = clerk({
      platform: "agendacenter",
      portal_url: "https://t.test/AgendaCenter",
      agenda_url: null,
      website_url: null,
    });
    expect(meetingSourceEvidence(ac)).toEqual([
      { role: "portal", url: "https://t.test/AgendaCenter" },
    ]);
  });

  it("a meeting: the platform's record, then what its links open", () => {
    expect(meetingEvidence(clerk({ minutes_url: "https://m.test/1" })).map((x) => x.role)).toEqual([
      "record",
      "agenda",
      "minutes",
    ]);
    const first = (over: Record<string, unknown>) => meetingEvidence(clerk(over))[0]?.url;
    expect(first({})).toBe("https://examplefl.api.civicclerk.com/v1/Events/55");
    expect(first({ platform: "legistar" })).toBe(
      "https://webapi.legistar.com/v1/examplefl/events/55",
    );
    expect(first({ platform: "agendacenter" })).toBe("https://examplefl.portal.civicclerk.com/");
    expect(first({ platform: "escribe", detail_url: "https://e.test/Meeting.aspx?Id=1" })).toBe(
      "https://e.test/Meeting.aspx?Id=1",
    );
    // Never a javascript: or relative link; an unknown platform has no record.
    expect(meetingEvidence(clerk({ platform: "other", agenda_url: "javascript:void(0)" }))).toEqual(
      [],
    );
  });
});

describe("the live record", () => {
  it("reads one event and names the stored fields that differ", () => {
    const live = liveMeeting(clerk(), record.body!)!;
    expect(meetingDifferences(clerk(), live)).toEqual([]);
    expect(meetingDifferences(clerk({ meeting_date: "2026-11-04", body: null }), live)).toEqual([
      "body",
      "meeting_date",
    ]);
    expect(liveMeeting(clerk({ vendor_event_id: "56" }), record.body!)).toBeNull();
    expect(liveMeeting(clerk(), "<html>")).toBeNull();
  });

  it("the shadow rule needs an equal record, a fitting agenda and no minutes link", () => {
    expect(meetingRecordAndAgenda(clerk(), [record, agenda])).toBe(true);
    expect(meetingRecordAndAgenda(clerk({ title: "Other" }), [record, agenda])).toBe(false);
    expect(
      meetingRecordAndAgenda(clerk({ minutes_url: "https://m.test/1" }), [record, agenda]),
    ).toBe(false);
    const other = { ...agenda, pdfText: "City Council Agenda for October 6, 2026 regular meeting" };
    expect(meetingRecordAndAgenda(clerk(), [record, other])).toBe(false);
    expect(meetingRecordAndAgenda(clerk(), [record, { ...agenda, pdfText: "" }])).toBe(false);
    expect(meetingRecordAndAgenda(clerk(), [record])).toBe(false);
  });
});

describe("triage and packets", () => {
  it("decides only when nothing could be read; a dead link goes to the readers", () => {
    const wall = got("record", { outcome: "wall_403" });
    expect(triageEvidence("meetings", clerk(), [])).toMatchObject({ rule: "not_fetched" });
    expect(triageEvidence("meetings", clerk(), [wall])).toMatchObject({
      verdict: "not_judged",
      kind: "wall_403",
      rule: "nothing_to_read",
    });
    const dead = got("agenda", { outcome: "http_404" });
    expect(triageEvidence("meetings", clerk(), [wall, dead])).toMatchObject({ decided: false });
    expect(triageEvidence("meetings", clerk(), [record, agenda])).toMatchObject({
      decided: false,
      shadow: { rule: "meeting_record_and_agenda", verdict: "correct" },
    });
    expect(triageEvidence("meeting_sources", clerk(), [record, agenda])).not.toHaveProperty(
      "shadow",
    );
  });

  it("a meeting packet shows our row, the record and page 1, never the shadow call", () => {
    const long = { ...agenda, pdfText: "x".repeat(5000) };
    const scan = got("minutes", {
      contentType: "application/pdf",
      file: "pages/2.pdf",
      pdfText: "",
    });
    const p = evidencePacket("meetings", 7, clerk(), [record, long, scan]);
    const views = p["pages"] as Record<string, unknown>[];
    expect(views[0]!["event"]).toMatchObject({ eventName: EVENT.eventName });
    expect(String(views[1]!["page1"])).toHaveLength(PACKET_DOC_CHARS);
    expect(views[2]).toMatchObject({ file: "pages/2.pdf" });
    expect(String(views[2]!["note"])).toMatch(/open the saved file/);
    expect(p["stored"]).not.toHaveProperty("row_id");
    expect(JSON.stringify(p)).not.toMatch(/shadow|meeting_record_and_agenda/);
  });

  it("an AgendaCenter packet shows the listing's own row, not a longer id's", () => {
    const li = (id: string, title: string) =>
      `<tr class="catAgendaRow"><td><p><a href="/AgendaCenter/ViewFile/Agenda/_11032026-${id}">${title}</a></p></td></tr>`;
    const html = `<h2 aria-controls="category-panel-3">Town Board</h2><span id="section3">${li("121", "Wrong")}${li("12", "Regular Meeting")}</span>`;
    const row = clerk({
      platform: "agendacenter",
      tenant: "https://t.test",
      vendor_event_id: "12",
    });
    const p = meetingPacket(1, row, [got("record", { contentType: "text/html", body: html })]);
    const [view] = p["pages"] as Record<string, unknown>[];
    expect(view!["row"]).toBe("Regular Meeting");
    expect(view!["board"]).toBe("Town Board");
  });

  it("a source packet shows the portal's events, the site's head, foot and meeting links", () => {
    const html = `<html><head><title>Example FL</title></head><body><h1>Welcome</h1>
      <p>${"word ".repeat(400)}</p><a href="https://examplefl.portal.civicclerk.com/">Watch</a>
      <a href="/parks">Parks</a><p>1 Main St, Example, FL</p></body></html>`;
    const p = meetingSourcePacket(2, clerk(), [
      got("portal", { body: JSON.stringify({ value: [EVENT] }) }),
      got("site", { contentType: "text/html", body: html }),
      got("agenda", { outcome: "robots" }),
    ]);
    const [portal, site, doc] = p["pages"] as Record<string, unknown>[];
    expect(portal!["events"]).toEqual([expect.objectContaining({ eventName: EVENT.eventName })]);
    expect(site!["foot"]).toContain("1 Main St");
    expect(site!["links"]).toEqual(["Watch -> https://examplefl.portal.civicclerk.com/"]);
    expect(doc).toEqual({ role: "agenda", url: "https://x.test/agenda", outcome: "robots" });
    expect(EVIDENCE_ROLES).toContain(site!["role"]);
  });

  it("the other check types keep their one page", () => {
    const row = { row_id: 1, url: "https://a.test/" };
    expect(evidenceUrlsOf("websites", row)).toEqual([{ role: "record", url: row.url }]);
    expect(evidenceUrlsOf("websites", { row_id: 1 })).toEqual([]);
  });
});

describe("the draws", () => {
  it("need a platform and a since, which the other types refuse", () => {
    const q = { type: "meetings", seed: 1, n: 5, platform: "escribe", since: SINCE };
    expect(checkSampleProblems(q)).toEqual([]);
    expect(checkSampleProblems({ ...q, since: undefined })[0]).toMatch(/since must/);
    expect(checkSampleProblems({ ...q, since: "yesterday' OR 1" })[0]).toMatch(/since must/);
    expect(checkSampleProblems({ ...q, platform: "granicus" })[0]).toMatch(/platform must/);
    expect(checkSampleProblems({ type: "websites", seed: 1, n: 5, since: SINCE })[0]).toMatch(
      /since is for/,
    );
  });

  it("take active sources first loaded since then, and their meetings still listed", async () => {
    const { db, sqlite } = await migratedD1();
    sqlite.exec("PRAGMA foreign_keys = OFF");
    seedGovernments(sqlite, [{ id: "100", name: "Town A", status: "found" }]);
    const source = sqlite.prepare(
      `INSERT INTO meeting_sources (id, government_id, website_candidate_id, platform, tenant,
         portal_url, status, created_at) VALUES (?, '100', 1, ?, ?, 'https://p.test/', ?, 'x')`,
    );
    const meeting = sqlite.prepare(
      `INSERT INTO meetings (id, meeting_source_id, government_id, platform, vendor_event_id, body,
         meeting_date, agenda_url, snapshot_id, first_seen_at, updated_at)
       VALUES (?, ?, '100', 'civicclerk', ?, 'Council', ?, ?, 1, ?, 'x')`,
    );
    const NEW = "2026-12-21T09:00:00.000Z";
    // 1 and 2 are new; 3 has an old meeting; 4 is shared; 5 is another platform; 6 holds nothing.
    for (const [id, platform, status] of [
      [1, "civicclerk", "active"],
      [2, "civicclerk", "active"],
      [3, "civicclerk", "active"],
      [4, "civicclerk", "shared"],
      [5, "legistar", "active"],
      [6, "civicclerk", "active"],
    ] as const) {
      source.all(id, platform, `t${id}`, status);
      if (id === 6) continue;
      for (let k = 0; k < 4; k++)
        meeting.all(id * 10 + k, id, `e${k}`, `2026-0${k + 1}-01`, `https://a.test/${k}`, NEW);
    }
    meeting.all(39, 3, "old", "2020-01-01", null, "2026-11-01T00:00:00.000Z");
    sqlite
      .prepare(
        `INSERT INTO meeting_details (meeting_id, last_seen_at, last_seen_snapshot_id, withdrawn_at,
           updated_at) VALUES (11, 'x', 1, 'x', 'x'), (12, 'x', 1, NULL, 'x')`,
      )
      .all();
    const draw = async (type: "meeting_sources" | "meetings") => {
      const { sql, binds } = checkSampleSql({
        type,
        seed: 20261222,
        n: 50,
        platform: "civicclerk",
        since: SINCE,
      });
      expect(sql).not.toMatch(/\b(INSERT|UPDATE|DELETE|DROP|ALTER|CREATE)\b/i);
      return (
        await db
          .prepare(sql)
          .bind(...binds)
          .all<CheckRow>()
      ).results;
    };
    const order = (ids: number[]) =>
      drawSeeded(
        ids.map((id) => ({ id })),
        { kind: "lcg2", seed: 20261222, n: 50, idOf: (x) => x.id },
      ).map((x) => x.id);
    const sources = await draw("meeting_sources");
    expect(sources.map((r) => r.row_id)).toEqual(order([1, 2]));
    expect(sources[0]).toMatchObject({
      meetings: 4,
      latest_date: "2026-04-01",
      bodies: '["Council"]',
      agenda_url: "https://a.test/3",
    });
    // 11 is withdrawn.
    expect((await draw("meetings")).map((r) => r.row_id)).toEqual(
      order([10, 12, 13, 20, 21, 22, 23]),
    );
  });

  it("the benchmark's method names the frame's start and the strata", () => {
    const rows = [{ n: 1, row_id: 3, triage: { decided: false as const, reason: "x" } }];
    const a = [{ n: 1, verdict: "correct" as const }];
    const verdicts = combineVerdicts({ rows, readerA: a, readerB: a });
    const b = benchmarkOf({
      type: "meeting_sources",
      seed: 20261222,
      checkedOn: "2026-12-22",
      scope: "s",
      source: "p",
      tally: tallyCheck(verdicts, { a, b: a, thirdCount: 0 }),
      verdicts,
      idName: "source_id",
      since: SINCE,
      strata: { escribe: 1 },
    });
    expect(b.method).toContain(`first seen since ${SINCE}`);
    expect(b.method).toContain("escribe 1; the platforms' shares");
    expect(b.dataset).toBe("meetings");
  });
});
