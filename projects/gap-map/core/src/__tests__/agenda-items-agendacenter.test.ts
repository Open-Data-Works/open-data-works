// AgendaCenter agenda PDFs through recordAgendaResponse and listAgendaMeetings (core/src/agenda-items.ts,
// core/src/agenda-pdf.ts): the loader reads the PDF (readAgendaPdf) and posts its reading, which
// is stored (R2 + source_snapshots) before it is shaped; only the meeting's own agenda_url is
// accepted, a malformed reading is refused before anything is stored, and a scan or a notice is a
// recorded parse failure.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  AGENDA_ITEMS_FLOW,
  AGENDA_ITEM_PLATFORMS,
  AGENDA_PDF_POST_FORMAT,
  AGENDA_SNAPSHOT_SOURCES,
  AgendaInputError,
  agendaItemsUrl,
  checkAgendaPdfPost,
  isReshapePlatform,
  itemsUrlMatchesMeeting,
  AGENDA_PDF_RECHECK_DAYS,
  AGENDA_PDF_REFUSALS_STAND,
  listAgendaMeetings,
  parseAgendaItems,
  recordAgendaResponse,
} from "../agenda-items.js";
import {
  AGENDA_PDF_CHECKED_PARSERS,
  agendaCheckSql,
  agendaItemPublishableSql,
} from "../agenda-crosscheck.js";
import { AGENDA_PDF_PARSER_VERSION, readAgendaPdf } from "../agenda-pdf.js";
import { WONDER_QUERIES, WONDER_TABLE_ROWS_SQL } from "../data-wonder.js";
import { FACT_QUERIES, KIND_PROFILES } from "../fact-finder.js";
import { V1_AGENDA_ITEMS } from "../release-v1.js";
import { migratedD1, seedGovernments } from "./sqlite-d1.js";

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), "fixtures", "agenda-pdf");
const pdf = (name: string) => new Uint8Array(readFileSync(join(FIXTURES, name)));
const AGENDA = "https://www.coalvillecity.gov/AgendaCenter/ViewFile/Agenda/_11092026-114";
const NOTICE = "https://www.coalvillecity.gov/AgendaCenter/ViewFile/Agenda/_10202026-836";
const SCANNED = new TextEncoder().encode(
  "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n" +
    "2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n" +
    "3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]>>endobj\n" +
    "trailer<</Root 1 0 R>>\n%%EOF\n",
);

async function seeded() {
  const { db, sqlite } = await migratedD1();
  seedGovernments(sqlite, [
    { id: "1", name: "Coalville City", state: "UT", status: "found" },
    { id: "2", name: "City of Round Rock", state: "TX", status: "found" },
  ]);
  const run = (sql: string, ...p: unknown[]) => sqlite.prepare(sql).all(...p);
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
     VALUES (1, '1', 11, 'agendacenter', 'https://www.coalvillecity.gov',
             'https://www.coalvillecity.gov/AgendaCenter', 'active', '2026-11-01'),
            (2, '2', 22, 'legistar', 'roundrock', 'https://portal.example/', 'active', '2026-11-01')`,
  );
  const meeting = (
    id: number,
    src: number,
    gid: string,
    platform: string,
    ev: string,
    url: string | null,
  ) =>
    run(
      `INSERT INTO meetings (id, meeting_source_id, government_id, platform, vendor_event_id,
                             meeting_date, agenda_url, snapshot_id, first_seen_at, updated_at)
       VALUES (?, ?, ?, ?, ?, '2026-11-09', ?, 1, '2026-11-01', '2026-11-01')`,
      id,
      src,
      gid,
      platform,
      ev,
      url,
    );
  meeting(1, 1, "1", "agendacenter", "114", AGENDA);
  meeting(2, 1, "1", "agendacenter", "836", NOTICE);
  meeting(3, 1, "1", "agendacenter", "200", null);
  meeting(4, 2, "2", "legistar", "3430", null);
  return { db, sqlite };
}

function bucket() {
  const puts: { key: string; bytes: number }[] = [];
  return {
    puts,
    r2: {
      put: (key: string, data: ArrayBuffer) => {
        puts.push({ key, bytes: data.byteLength });
        return Promise.resolve(null);
      },
    } as unknown as R2Bucket,
  };
}

/** A one-page PDF with these text lines at [x, y]: an invented agenda in CivicPlus's outline form. */
const textPdf = (lines: [number, number, string][]) => {
  const text = lines.map(([x, y, t]) => `BT /F1 12 Tf ${x} ${y} Td (${t}) Tj ET`).join("\n");
  return new TextEncoder().encode(
    "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n" +
      "2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n" +
      "3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents 4 0 R" +
      "/Resources<</Font<</F1 5 0 R>>>>>>endobj\n" +
      `4 0 obj<</Length ${text.length}>>stream\n${text}\nendstream endobj\n` +
      "5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj\n" +
      "trailer<</Root 1 0 R>>\n%%EOF\n",
  );
};
const AGENDA_PDF = () =>
  textPdf([
    [72, 720, "1. Call To Order"],
    [72, 692, "2. Harbor Bond Hearing"],
    [90, 678, "Documents:"],
    [108, 664, "HARBOR BOND NOTICE.PDF"],
    [72, 636, "3. Appointment Of Trustees"],
    [80, 608, "3.I. Resolution 2026-04 Appointing Trustees"],
    [72, 580, "4. Adjournment"],
  ]);

/** What the loader posts for a meeting: its own reading of the PDF, as JSON. */
const post = async (meetingId: number, url: string, bytes: Uint8Array) => ({
  meetingId,
  kind: "items" as const,
  url,
  contentType: "application/json",
  body: JSON.stringify(await readAgendaPdf(bytes)),
});
const raw = (meetingId: number, body: string) => ({
  meetingId,
  kind: "items" as const,
  url: AGENDA,
  contentType: "application/json",
  body,
});
const SHA = "a".repeat(64);
const reading = (over: Record<string, unknown> = {}) =>
  JSON.stringify({
    format: AGENDA_PDF_POST_FORMAT,
    parser: "test",
    pdf: { sha256: SHA, bytes: 10, pages: 1 },
    items: [{ id: "1", number: "1", section: null, title: "Call to order" }],
    dropped: 0,
    error: null,
    ...over,
  });

describe("AgendaCenter is an agenda-item platform", () => {
  it("is listed, read from agenda_url only, and its stored answer is the JSON reading", () => {
    expect(AGENDA_ITEM_PLATFORMS).toContain("agendacenter");
    expect(() => agendaItemsUrl("agendacenter", "https://x.gov", "1")).toThrow(/agenda_url/);
    expect(itemsUrlMatchesMeeting("agendacenter", "https://x.gov", "1", AGENDA, AGENDA)).toBe(true);
    expect(itemsUrlMatchesMeeting("agendacenter", "https://x.gov", "1", AGENDA, null)).toBe(false);
    expect(
      itemsUrlMatchesMeeting("agendacenter", "https://x.gov", "1", `${AGENDA}?x=1`, AGENDA),
    ).toBe(false);
    // The api never reads a PDF: raw PDF bytes are not an answer.
    expect(() => parseAgendaItems("agendacenter", "https://x.gov", "%PDF-")).toThrow(
      AgendaInputError,
    );
    expect(AGENDA_SNAPSHOT_SOURCES).toContain("agenda_items_agendacenter");
    // Its stored answer is a reading, not the PDF: a parser fix reaches rows by re-running the loader.
    expect(isReshapePlatform("agendacenter")).toBe(false);
  });
});

describe("readAgendaPdf: the loader's reading", () => {
  it("records the PDF's hash, size, pages and the parser, and only outline fields", async () => {
    const bytes = AGENDA_PDF();
    const r = await readAgendaPdf(bytes);
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes.slice()));
    expect(r.pdf).toEqual({
      sha256: [...digest].map((b) => b.toString(16).padStart(2, "0")).join(""),
      bytes: bytes.byteLength,
      pages: 1,
    });
    expect(r).toMatchObject({ format: AGENDA_PDF_POST_FORMAT, parser: AGENDA_PDF_PARSER_VERSION });
    expect(r.error).toBeNull();
    expect(r.items).toHaveLength(5);
    for (const it of r.items)
      expect(Object.keys(it).sort()).toEqual(["id", "number", "section", "title"]);
    expect(() => checkAgendaPdfPost(JSON.stringify(r))).not.toThrow();
  });

  it("a scan, a notice and bytes that are not a PDF are readings with an error and no items", async () => {
    expect((await readAgendaPdf(SCANNED)).error).toMatch(/no text layer/);
    expect((await readAgendaPdf(pdf("cancelled-notice-ut.pdf"))).error).toBe("no numbered items");
    const junk = await readAgendaPdf(new TextEncoder().encode("<html>404</html>"));
    expect(junk.items).toEqual([]);
    expect(junk.error).toMatch(/not a readable PDF/);
    expect(junk.pdf.pages).toBeNull();
  });
});

describe("recordAgendaResponse: AgendaCenter readings", () => {
  it("stores the reading, then writes its items with sections and tags", async () => {
    const { db, sqlite } = await seeded();
    const b = bucket();
    const bytes = AGENDA_PDF();
    const input = await post(1, AGENDA, bytes);
    const size = new TextEncoder().encode(input.body).byteLength;
    const out = await recordAgendaResponse(db, b.r2, input);
    expect(out).toMatchObject({ outcome: "loaded", items: 5, inserted: 5, superseded: 0 });
    expect(b.puts).toHaveLength(1);
    expect(b.puts[0]!.key).toMatch(
      /^sources\/agenda_items_agendacenter\/\d{4}-\d{2}-\d{2}\/www\.coalvillecity\.gov-114-\d{6}\.json$/,
    );
    expect(b.puts[0]!.bytes).toBe(size);
    const snap = sqlite
      .prepare(`SELECT source, source_url, bytes FROM source_snapshots WHERE id = ?`)
      .get(out.snapshotId) as { source: string; source_url: string; bytes: number };
    expect(snap).toEqual({
      source: "agenda_items_agendacenter",
      source_url: AGENDA,
      bytes: size,
    });
    const rows = sqlite
      .prepare(
        `SELECT platform, vendor_item_id, item_number, sequence, section, title, item_type,
                topic, snapshot_id, outcome FROM agenda_items WHERE meeting_id = 1 ORDER BY sequence`,
      )
      .all();
    expect(rows.map((r) => [r.vendor_item_id, r.section])).toEqual([
      ["1", null],
      ["2", null],
      ["3", null],
      ["3.I", "Appointment Of Trustees"],
      ["4", null],
    ]);
    for (const r of rows) {
      expect(r.platform).toBe("agendacenter");
      expect(r.snapshot_id).toBe(out.snapshotId);
      expect(r.outcome).toBeNull();
      expect(r.item_type).not.toBeNull();
    }
    expect(rows[2]!.item_type).toBe("appointment"); // "Appointing Board Of Trustees"
    const run = sqlite
      .prepare(`SELECT status, method, subject_id FROM flow_runs WHERE flow = ?`)
      .get(AGENDA_ITEMS_FLOW);
    expect(run).toEqual({ status: "loaded", method: "items", subject_id: "meeting:1" });
  });

  it("publishes only what a reader that passed its check read last, labelled read_from_pdf", async () => {
    const { db, sqlite } = await seeded();
    const load = (parser: string) =>
      recordAgendaResponse(db, bucket().r2, raw(1, reading({ parser })));
    const published = () =>
      sqlite
        .prepare(
          `SELECT ${agendaCheckSql("i")} label FROM agenda_items i WHERE ${agendaItemPublishableSql("i")}`,
        )
        .all()
        .map((r) => (r as { label: string }).label);
    const [checked] = AGENDA_PDF_CHECKED_PARSERS;
    await load("agenda-pdf/2099-01-01.1");
    expect(published()).toEqual([]);
    sqlite
      .prepare(`UPDATE flow_runs SET detail = json_set(detail, '$.parser', 'ai:agenda-items/p1/m')`)
      .all();
    expect(published()).toEqual([]);
    await load(checked);
    expect(published()).toEqual(["read_from_pdf"]);
    // The town links another PDF: what we read is no longer the agenda.
    sqlite.prepare(`UPDATE meetings SET agenda_url = agenda_url || '?v=2' WHERE id = 1`).all();
    expect(published()).toEqual([]);
    sqlite.prepare(`UPDATE meetings SET agenda_url = ? WHERE id = 1`).all(AGENDA);
    expect(published()).toEqual(["read_from_pdf"]);
    // No answer says nothing about the items.
    sqlite
      .prepare(
        `INSERT INTO flow_runs (flow, subject_id, status, method, ran_at)
         VALUES (?, 'meeting:1', 'fetch_failed', 'items', 'x')`,
      )
      .all(AGENDA_ITEMS_FLOW);
    expect(published()).toEqual(["read_from_pdf"]);
    // A PDF changed at the same address that we now refuse: the old items may be gone from it.
    await recordAgendaResponse(
      db,
      bucket().r2,
      raw(1, reading({ parser: checked, items: [], error: "layout not read: x" })),
    );
    expect(published()).toEqual([]);
    await load(checked);
    expect(published()).toEqual(["read_from_pdf"]);
    await load("agenda-pdf/2099-01-01.1");
    expect(published()).toEqual([]);
  });

  it("reading the same PDF again re-uses its snapshot and changes nothing", async () => {
    const { db, sqlite } = await seeded();
    const b = bucket();
    const first = await recordAgendaResponse(db, b.r2, await post(1, AGENDA, AGENDA_PDF()));
    const again = await recordAgendaResponse(db, b.r2, await post(1, AGENDA, AGENDA_PDF()));
    expect(again).toMatchObject({ duplicate: true, inserted: 0, updated: 0, superseded: 0 });
    expect(again.snapshotId).toBe(first.snapshotId);
    const live = sqlite
      .prepare(`SELECT COUNT(*) n FROM agenda_items WHERE meeting_id = 1 AND superseded_at IS NULL`)
      .get() as { n: number };
    expect(live.n).toBe(5);
  });

  it("a scan is a recorded parse failure, stored first", async () => {
    const { db, sqlite } = await seeded();
    const b = bucket();
    const out = await recordAgendaResponse(db, b.r2, await post(1, AGENDA, SCANNED));
    expect(out).toMatchObject({ outcome: "parse_failed", items: 0 });
    expect(out.error).toMatch(/no text layer/);
    expect(out.snapshotId).not.toBeNull();
    expect(b.puts).toHaveLength(1);
    const run = sqlite
      .prepare(`SELECT status, failure_reason FROM flow_runs WHERE flow = ?`)
      .get(AGENDA_ITEMS_FLOW) as { status: string; failure_reason: string };
    expect(run.status).toBe("parse_failed");
    expect(run.failure_reason).toMatch(/no text layer/);
    expect(sqlite.prepare(`SELECT COUNT(*) n FROM agenda_items`).get()).toEqual({ n: 0 });
  });

  it("a notice with no numbered items is a parse failure, not an empty agenda", async () => {
    const { db } = await seeded();
    const out = await recordAgendaResponse(
      db,
      bucket().r2,
      await post(2, NOTICE, pdf("cancelled-notice-ut.pdf")),
    );
    expect(out).toMatchObject({ outcome: "parse_failed", error: "no numbered items" });
  });

  it("refuses another URL and a meeting with no agenda file, storing nothing", async () => {
    const { db } = await seeded();
    const b = bucket();
    const bytes = AGENDA_PDF();
    await expect(recordAgendaResponse(db, b.r2, await post(1, NOTICE, bytes))).rejects.toThrow(
      /not meeting 1's agenda/,
    );
    await expect(recordAgendaResponse(db, b.r2, await post(3, AGENDA, bytes))).rejects.toThrow(
      AgendaInputError,
    );
    expect(b.puts).toEqual([]);
  });

  it("refuses a malformed reading with AgendaInputError before anything is stored", async () => {
    const { db } = await seeded();
    const b = bucket();
    const bad = [
      "%PDF-1.4 raw bytes",
      "[]",
      reading({ format: "other/1" }),
      reading({ parser: "" }),
      reading({ pdf: { sha256: "xyz", bytes: 10, pages: 1 } }),
      reading({ pdf: { sha256: SHA, bytes: 0, pages: 1 } }),
      reading({ dropped: -1 }),
      reading({ items: "1. Call to order" }),
      reading({ items: [{ id: "1", number: "1", section: null, title: "  " }] }),
      reading({ items: [{ id: "has space", number: "1", section: null, title: "x" }] }),
      reading({ items: [{ id: "1", number: 1, section: null, title: "x" }] }),
      reading({ items: [{ id: "1", number: "1", section: null, title: "x".repeat(2001) }] }),
      reading({
        items: [
          { id: "1", number: "1", section: null, title: "a" },
          { id: "1", number: "1", section: null, title: "b" },
        ],
      }),
      reading({ error: "no text layer" }), // an error with items
      reading({ items: [], error: "" }), // an error with no reason
      reading({ items: [{ id: "1", number: "", section: null, title: "x" }] }),
      reading({
        items: Array.from({ length: 1001 }, (_, i) => ({
          id: String(i),
          number: null,
          section: null,
          title: "x",
        })),
      }),
    ];
    for (const body of bad) {
      await expect(recordAgendaResponse(db, b.r2, raw(1, body)), body.slice(0, 80)).rejects.toThrow(
        AgendaInputError,
      );
    }
    expect(b.puts).toEqual([]);
  });

  it("takes only outline fields: votes, outcomes or links in a post are never written", async () => {
    const { db, sqlite } = await seeded();
    const body = reading({
      items: [
        {
          id: "1",
          number: "1",
          section: null,
          title: "Approve the contract",
          outcome: "passed",
          votes: [{ name: "X", vote: "yes" }],
          attachments: [{ name: "a", url: "https://evil.example/" }],
        },
      ],
    });
    const out = await recordAgendaResponse(db, bucket().r2, raw(1, body));
    expect(out).toMatchObject({ outcome: "loaded", items: 1, votes: 0, attachments: 0 });
    const row = sqlite
      .prepare(`SELECT outcome, title FROM agenda_items WHERE meeting_id = 1`)
      .get();
    expect(row).toEqual({ outcome: null, title: "Approve the contract" });
    expect(sqlite.prepare(`SELECT COUNT(*) n FROM agenda_item_attachments`).get()).toEqual({
      n: 0,
    });
  });

  it("a reading with an error, or with no items, is recorded parse_failed with its reason", async () => {
    const { db } = await seeded();
    const scan = await recordAgendaResponse(
      db,
      bucket().r2,
      raw(1, reading({ items: [], error: "no text layer (a scan)" })),
    );
    expect(scan).toMatchObject({ outcome: "parse_failed", error: "no text layer (a scan)" });
    const empty = await recordAgendaResponse(db, bucket().r2, raw(1, reading({ items: [] })));
    expect(empty).toMatchObject({ outcome: "parse_failed", error: "no numbered items" });
  });
});

describe("listAgendaMeetings: AgendaCenter", () => {
  it("lists AgendaCenter meetings that have an agenda file, with its URL", async () => {
    const { db } = await seeded();
    const rows = await listAgendaMeetings(db, {
      platform: "agendacenter",
      state: null,
      since: "2026-10-01",
      until: "2026-12-31",
      pendingOnly: false,
      afterId: 0,
      limit: 100,
    });
    expect(rows.map((r) => [r.meetingId, r.agendaUrl])).toEqual([
      [1, AGENDA],
      [2, NOTICE],
    ]);
  });
});

describe("listAgendaMeetings: which AgendaCenter PDFs need not be read again", () => {
  const V = "agenda-pdf/now";
  const list = async (
    db: D1Database,
    now: string,
    over: Partial<Parameters<typeof listAgendaMeetings>[1]> = {},
  ) =>
    (
      await listAgendaMeetings(db, {
        platform: "agendacenter",
        state: null,
        since: "2026-10-01",
        until: "2026-12-31",
        pendingOnly: true,
        pdfParser: { version: V, now: new Date(now) },
        afterId: 0,
        limit: 100,
        ...over,
      })
    ).map((r) => r.meetingId);
  // Meetings 1 and 2 are held 2026-11-09.
  const read = async (db: D1Database, sqlite: Sqlite, at: string, over: object) => {
    await recordAgendaResponse(db, bucket().r2, raw(1, reading({ parser: V, ...over })));
    sqlite
      .prepare(`UPDATE flow_runs SET ran_at = ? WHERE id = (SELECT MAX(id) FROM flow_runs)`)
      .all(at);
  };
  const REFUSED = { items: [], error: "layout not read: x" };
  type Sqlite = Awaited<ReturnType<typeof seeded>>["sqlite"];

  it("one this parser refused after the meeting is done; a new parser asks again", async () => {
    const { db, sqlite } = await seeded();
    await read(db, sqlite, "2026-11-11T08:00:00.000Z", REFUSED);
    expect(await list(db, "2026-12-20T00:00:00Z")).toEqual([2]);
    const next = { pdfParser: { version: "agenda-pdf/next", now: new Date("2026-12-20") } };
    expect(await list(db, "2026-12-20T00:00:00Z", next)).toEqual([1, 2]);
    // Without the option, as before: a failed read never settles a meeting.
    expect(await list(db, "2026-12-20T00:00:00Z", { pdfParser: undefined })).toEqual([1, 2]);
  });

  it("a refusal the later parser cannot lift stands: a scan, not a layout", async () => {
    const { db, sqlite } = await seeded();
    const [[later, { parsers, except }]] = Object.entries(AGENDA_PDF_REFUSALS_STAND) as [
      [string, { parsers: [string]; except: string[] }],
    ];
    const earlier = parsers[0];
    expect(later).toBe(AGENDA_PDF_PARSER_VERSION);
    expect(except.some((e) => REFUSED.error.startsWith(e))).toBe(true);
    await read(db, sqlite, "2026-11-11T08:00:00.000Z", {
      items: [],
      error: "no text layer (scanned PDF)",
      parser: earlier,
    });
    const by = (version: string) => ({ pdfParser: { version, now: new Date("2026-12-20") } });
    expect(await list(db, "2026-12-20T00:00:00Z", by(later))).toEqual([2]);
    expect(await list(db, "2026-12-20T00:00:00Z", by(earlier))).toEqual([2]);
    expect(await list(db, "2026-12-20T00:00:00Z", by("agenda-pdf/next"))).toEqual([1, 2]);
    await read(db, sqlite, "2026-11-12T08:00:00.000Z", { ...REFUSED, parser: earlier });
    sqlite.prepare(`DELETE FROM flow_runs WHERE failure_reason LIKE 'no text layer%'`).all();
    expect(await list(db, "2026-12-20T00:00:00Z", by(later))).toEqual([1, 2]);
    expect(await list(db, "2026-12-20T00:00:00Z", by(earlier))).toEqual([2]);
  });

  it("an old parser's late refusal puts no gap before the new parser's read", async () => {
    const { db, sqlite } = await seeded();
    await read(db, sqlite, "2026-12-19T08:00:00.000Z", { ...REFUSED, parser: "agenda-pdf/old" });
    expect(await list(db, "2026-12-19T09:00:00Z", { retryOn: "2026-12-19" })).toEqual([1, 2]);
    expect(
      await list(db, "2026-12-19T09:00:00Z", { retryOn: "2026-12-19", pdfParser: undefined }),
    ).toEqual([2]);
  });

  it("one loaded after the meeting is done for any parser, before AGENDA_SETTLE_DAYS too", async () => {
    const { db, sqlite } = await seeded();
    await read(db, sqlite, "2026-11-11T08:00:00.000Z", { parser: "agenda-pdf/old" });
    expect(await list(db, "2026-12-20T00:00:00Z")).toEqual([2]);
  });

  it("one read before the meeting is asked for again after AGENDA_PDF_RECHECK_DAYS", async () => {
    const { db, sqlite } = await seeded();
    expect(AGENDA_PDF_RECHECK_DAYS).toBe(3);
    await read(db, sqlite, "2026-11-05T08:00:00.000Z", {});
    expect(await list(db, "2026-11-08T07:00:00Z")).toEqual([2]);
    expect(await list(db, "2026-11-08T09:00:00Z")).toEqual([1, 2]);
  });

  it("one refused before the meeting too; and an evening run in UTC is not yet after it", async () => {
    const { db, sqlite } = await seeded();
    await read(db, sqlite, "2026-11-10T01:00:00.000Z", REFUSED);
    // 17:00 on the 9th in California, before the meeting.
    expect(await list(db, "2026-11-12T00:00:00Z")).toEqual([2]);
    expect(await list(db, "2026-11-13T02:00:00Z")).toEqual([1, 2]);
  });

  it("another agenda file recorded for the meeting is read", async () => {
    const { db, sqlite } = await seeded();
    await read(db, sqlite, "2026-11-11T08:00:00.000Z", REFUSED);
    sqlite.prepare(`UPDATE meetings SET agenda_url = agenda_url || '0' WHERE id = 1`).all();
    expect(await list(db, "2026-12-20T00:00:00Z")).toEqual([1, 2]);
  });

  it("only small governments, and only those with no current item", async () => {
    const { db, sqlite } = await seeded();
    sqlite.prepare(`UPDATE governments SET population = 1509 WHERE id = '1'`).all();
    const all = { pdfParser: undefined, pendingOnly: false };
    const at = "2026-12-20T00:00:00Z";
    expect(await list(db, at, { ...all, maxPopulation: 1509 })).toEqual([1, 2]);
    expect(await list(db, at, { ...all, maxPopulation: 1508 })).toEqual([]);
    expect(await list(db, at, { ...all, withoutItems: true })).toEqual([1, 2]);
    await read(db, sqlite, "2026-11-11T08:00:00.000Z", {});
    expect(await list(db, at, { ...all, withoutItems: true })).toEqual([]);
    sqlite.prepare(`UPDATE agenda_items SET superseded_at = '2026-12-01'`).all();
    expect(await list(db, at, { ...all, withoutItems: true, maxPopulation: 1509 })).toEqual([1, 2]);
  });
});

describe("PDF-read items stay out of the facts", () => {
  // The fact finder and the data-wonder census say "only N governments"; an agenda we may not have
  // read whole cannot support that, so each statement over agenda_items leaves them out.
  const EXCLUDES = /platform <> 'agendacenter'/;

  it("every fact query over agenda_items excludes AgendaCenter", () => {
    const kinds = Object.entries(KIND_PROFILES).filter(([, p]) => p.table === "agenda_items");
    expect(kinds.length).toBeGreaterThan(3);
    for (const [kind] of kinds) {
      expect(FACT_QUERIES[kind as keyof typeof FACT_QUERIES].sql, kind).toMatch(EXCLUDES);
    }
  });

  it("every data-wonder statement over agenda_items excludes AgendaCenter", () => {
    const families = Object.entries(WONDER_QUERIES).filter(([id]) =>
      id.startsWith("agenda_items:"),
    );
    expect(families.length).toBeGreaterThan(1);
    for (const [id, sql] of families) expect(sql, id).toMatch(EXCLUDES);
    const counts = WONDER_TABLE_ROWS_SQL.split(",\n").find((s) => / AS agenda_items$/.test(s));
    expect(counts).toMatch(EXCLUDES);
  });

  it("the v1 release card says the agenda may list more than an AgendaCenter reading", () => {
    expect(V1_AGENDA_ITEMS.gate).toMatch(/AgendaCenter.*the agenda may list more/);
  });
});
