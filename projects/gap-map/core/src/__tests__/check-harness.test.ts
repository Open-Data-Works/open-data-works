import { describe, expect, it } from "vitest";
import {
  CHECK_TYPES,
  MAX_CHECK_SAMPLE,
  PACKET_AGENDA_WINDOW,
  SEED_KEYS,
  SHADOW_RULES,
  TRIAGE_RULES,
  tallyControls,
  triagePacketMinutes,
  type PacketRead,
  asParsedRow,
  benchmarkOf,
  checkSampleProblems,
  checkSampleSql,
  combineVerdicts,
  drawSeeded,
  fetchUrlOf,
  findingSampleOf,
  parseReaderAnswers,
  readerPacket,
  seedKey,
  seedKeySql,
  seedKeyText,
  tallyCheck,
  thirdReadingNeeded,
  triageRow,
  type CheckRow,
  type Triage,
  checkedIdOf,
  checkedIds,
  PACKET_PAGE_END_CHARS,
} from "../check-harness.js";
import { isAccuracyBenchmark } from "../release-v1.js";
import { migratedD1, seedGovernments } from "./sqlite-d1.js";

const IDS = [0, 1, 2, 7, 42, 999, 25_009, 104_215, 852_692, 1_597_694, 40_000_000];

describe("seeded keys", () => {
  it("the SQL and JS twins agree for every kind", async () => {
    const { sqlite } = await migratedD1();
    for (const kind of SEED_KEYS)
      for (const seed of [20261219, 20261220, 1, 999_999_999])
        for (const id of IDS) {
          // Read as BigInt: lcg2 keys run past 2^53, which a JS number would round.
          const stmt = sqlite.prepare(
            `SELECT ${seedKeySql(kind, "x", seed)} AS k FROM (SELECT ? AS x)`,
          ) as unknown as { setReadBigInts(on: boolean): void; get(...a: unknown[]): unknown };
          stmt.setReadBigInts(true);
          // Bound as BigInt: a JS number binds as REAL and the arithmetic would run in floats
          // (the frame SQL runs over INTEGER columns).
          const row = stmt.get(BigInt(id)) as { k: bigint };
          expect(BigInt(row.k), `${kind} ${seed} ${id}`).toBe(seedKey(kind, id, seed));
        }
  });

  it("matches the formulas the earlier checks printed", () => {
    // Essentials 2026-12-20: ((id + seed) * 2654435761) mod 4294967291.
    expect(seedKey("knuth", 25009, 20261220)).toBe(
      ((25009n + 20261220n) * 2654435761n) % 4294967291n,
    );
    expect(seedKeyText("lcg2", "id", 20261221)).toContain("(id*16807 + 20261222)");
    expect(seedKeyText("knuth", "location id", 20261220)).toBe(
      "key ((location id + 20261220) * 2654435761) mod 4294967291",
    );
  });

  it("refuses a bad seed, a negative id or an expression that is not a column", () => {
    expect(() => seedKey("lcg1", 1, 0)).toThrow(/seed/);
    expect(() => seedKey("lcg1", 1, 1.5)).toThrow(/seed/);
    expect(() => seedKey("lcg1", -1, 5)).toThrow(/negative/);
    expect(() => seedKeySql("lcg1", "id); DROP TABLE x; --", 5)).toThrow(/column/);
  });

  it("draws by key then id, leaving out excluded ids", () => {
    const rows = IDS.map((id) => ({ id }));
    const all = drawSeeded(rows, {
      kind: "lcg1",
      seed: 20261218,
      n: IDS.length,
      idOf: (r) => r.id,
    });
    const keys = all.map((r) => seedKey("lcg1", r.id, 20261218));
    expect([...keys].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))).toEqual(keys);
    const first = all[0]!.id;
    const without = drawSeeded(rows, {
      kind: "lcg1",
      seed: 20261218,
      n: 3,
      idOf: (r) => r.id,
      exclude: new Set([first]),
    });
    expect(without.map((r) => r.id)).toEqual(all.slice(1, 4).map((r) => r.id));
    expect(() => drawSeeded(rows, { kind: "lcg1", seed: 1, n: 0, idOf: (r) => r.id })).toThrow();
  });
});

describe("checkSampleProblems", () => {
  it("accepts each type's query and names every problem otherwise", () => {
    expect(checkSampleProblems({ type: "websites", seed: 20261219, n: 100 })).toEqual([]);
    expect(
      checkSampleProblems({ type: "essentials", seed: 20261220, n: 80, category: "meetings" }),
    ).toEqual([]);
    expect(
      checkSampleProblems({ type: "agenda_items", seed: 20261221, n: 60, platform: "legistar" }),
    ).toEqual([]);
    expect(checkSampleProblems({ type: "x", seed: 0, n: MAX_CHECK_SAMPLE + 1 })).toHaveLength(3);
    expect(checkSampleProblems({ type: "essentials", seed: 1, n: 1 })[0]).toMatch(/category/);
    expect(
      checkSampleProblems({ type: "websites", seed: 1, n: 1, category: "meetings" })[0],
    ).toMatch(/essentials only/);
    expect(
      checkSampleProblems({ type: "agenda_items", seed: 1, n: 1, platform: "escribe" })[0],
    ).toMatch(/platform/);
    expect(() => checkSampleSql({ type: "websites", seed: 1, n: 0 })).toThrow(/n must/);
  });
});

async function frameDb() {
  const { db, sqlite } = await migratedD1();
  // The draw reads joins only; candidates and snapshots behind the rows do not matter here.
  sqlite.exec("PRAGMA foreign_keys = OFF");
  const govs = Array.from({ length: 30 }, (_, i) => ({
    id: String(100 + i),
    name: `Town ${i}`,
    status: i % 5 === 0 ? "unresolved" : "found",
  }));
  seedGovernments(sqlite, govs);
  sqlite.prepare(`UPDATE governments SET is_active = 0 WHERE id = '101'`).all();
  sqlite
    .prepare(`UPDATE government_websites SET website_url = 'https://t' || government_id || '.gov/'`)
    .all();
  for (let i = 1; i <= 40; i++) {
    const gid = String(100 + (i % 30));
    sqlite
      .prepare(
        `INSERT INTO essential_locations (id, government_id, website_candidate_id, category, url,
           host_kind, method, verdict, found_at)
         VALUES (?, ?, 1, ?, ?, 'own_site', 'strong_label', 'confirmed', 'x')`,
      )
      .all(i * 37, gid, i % 2 ? "meetings" : "budget_finance", `https://t${gid}.gov/p${i}`);
    sqlite
      .prepare(
        `INSERT OR IGNORE INTO government_essentials (government_id, category, website_candidate_id,
           status, location_id, updated_at) VALUES (?, ?, 1, ?, ?, 'x')`,
      )
      .all(gid, i % 2 ? "meetings" : "budget_finance", i % 7 ? "found" : "none_found", i * 37);
  }
  sqlite
    .prepare(
      `INSERT INTO meeting_sources (id, government_id, website_candidate_id, platform, tenant,
         portal_url, status, created_at) VALUES (1, '102', 1, 'legistar', 'roundrock', 'x', 'active', 'x')`,
    )
    .all();
  sqlite
    .prepare(
      `INSERT INTO meetings (id, meeting_source_id, government_id, platform, vendor_event_id,
         meeting_date, snapshot_id, first_seen_at, updated_at)
       VALUES (5, 1, '102', 'legistar', '9001', '2026-12-01', 1, 'x', 'x')`,
    )
    .all();
  for (let i = 1; i <= 25; i++) {
    sqlite
      .prepare(
        `INSERT INTO agenda_items (id, meeting_id, government_id, platform, vendor_item_id,
           item_number, title, superseded_at, snapshot_id, first_seen_at, updated_at)
         VALUES (?, 5, '102', ?, ?, ?, ?, ?, 1, 'x', 'x')`,
      )
      .all(
        i * 11,
        i % 9 ? "legistar" : "escribe",
        String(500 + i),
        `${i}.`,
        `Item ${i}`,
        i % 6 ? null : "x",
      );
  }
  sqlite
    .prepare(
      `INSERT INTO agenda_item_attachments (agenda_item_id, vendor_attachment_id, snapshot_id, updated_at)
       VALUES (11, '77', 1, 'x'), (11, '78', 1, 'x')`,
    )
    .all();
  return { db, sqlite };
}

async function runSample(db: D1Database, q: Parameters<typeof checkSampleSql>[0]) {
  const { sql, binds } = checkSampleSql(q);
  return (
    await db
      .prepare(sql)
      .bind(...binds)
      .all<CheckRow>()
  ).results;
}

describe("checkSampleSql against the migrations", () => {
  it("reads the ids earlier checks judged from the committed benchmarks", () => {
    const files = [
      { kind: "accuracy", rows: [{ government_id: "7", verdict: "correct" }, null] },
      { kind: "accuracy", rows: [{ government_id: "8", location_id: 80, verdict: "wrong" }] },
      { kind: "accuracy", rows: [{ agenda_item_id: 9 }] },
      { kind: "gate-measure", rows: [{ government_id: "1" }] },
      { kind: "accuracy" },
      null,
    ];
    expect([...checkedIds("websites", files)]).toEqual(["7"]);
    expect([...checkedIds("essentials", files)]).toEqual(["80"]);
    expect([...checkedIds("agenda_items", files)]).toEqual(["9"]);
    expect(checkedIds("rows", files).size).toBe(0);
    // A website is named by its government, never by its row number.
    expect(checkedIdOf("websites", { row_id: 3, government_id: "7" })).toBe("7");
    expect(checkedIdOf("essentials", { row_id: 80, government_id: "7" })).toBe("80");
  });

  it("websites: active governments with a found website, in key order", async () => {
    const { db, sqlite } = await frameDb();
    const frame = sqlite
      .prepare(
        `SELECT g.rowid AS r FROM governments g JOIN government_websites gw ON gw.government_id = g.id
         WHERE g.is_active = 1 AND gw.status = 'found'`,
      )
      .all() as { r: number }[];
    const rows = await runSample(db, { type: "websites", seed: 20261219, n: 10 });
    const expected = drawSeeded(frame, { kind: "lcg2", seed: 20261219, n: 10, idOf: (x) => x.r });
    expect(rows.map((r) => r.row_id)).toEqual(expected.map((x) => x.r));
    expect(rows.every((r) => r["government_id"] !== "101")).toBe(true);
    expect(String(rows[0]?.["url"])).toMatch(/^https:\/\/t\d+\.gov\/$/);
    // The county tells a reader which of two same-named places the row is.
    expect(rows[0]).toHaveProperty("county_name");
    for (const s of [checkSampleSql({ type: "websites", seed: 1, n: 1 }).sql])
      expect(s).not.toMatch(/\b(INSERT|UPDATE|DELETE|DROP|ALTER|CREATE)\b/i);
  });

  it("essentials: the category's published locations, by location id", async () => {
    const { db, sqlite } = await frameDb();
    const frame = sqlite
      .prepare(
        `SELECT location_id AS id FROM government_essentials WHERE status = 'found' AND category = 'meetings'`,
      )
      .all() as { id: number }[];
    const rows = await runSample(db, {
      type: "essentials",
      seed: 20261220,
      n: 100,
      category: "meetings",
    });
    expect(rows.length).toBe(frame.length);
    const expected = drawSeeded(frame, {
      kind: "knuth",
      seed: 20261220,
      n: 100,
      idOf: (x) => x.id,
    });
    expect(rows.map((r) => r.row_id)).toEqual(expected.map((x) => x.id));
    expect(rows.every((r) => r["category"] === "meetings")).toBe(true);
  });

  it("agenda items: live Legistar items with tenant, event and attachment ids", async () => {
    const { db } = await frameDb();
    const rows = await runSample(db, {
      type: "agenda_items",
      seed: 20261221,
      n: 100,
      platform: "legistar",
    });
    const live = Array.from({ length: 25 }, (_, k) => k + 1)
      .filter((i) => i % 9 !== 0 && i % 6 !== 0)
      .map((i) => ({ id: i * 11 }));
    expect(rows.map((r) => r.row_id)).toEqual(
      drawSeeded(live, { kind: "lcg2", seed: 20261221, n: 100, idOf: (x) => x.id }).map(
        (x) => x.id,
      ),
    );
    const eleven = rows.find((r) => r.row_id === 11)!;
    expect(eleven).toMatchObject({
      tenant: "roundrock",
      vendor_event_id: "9001",
      item_number: "1.",
    });
    expect(JSON.parse(String(eleven["attachment_ids"]))).toEqual(["77", "78"]);
    expect(fetchUrlOf("agenda_items", eleven)).toBe(
      "https://webapi.legistar.com/v1/roundrock/events/9001/eventitems?Attachments=1",
    );
  });
});

// ── Triage ──────────────────────────────────────────────────────────────────────────────────

const page = (body: string) => ({ outcome: "fetched", body, contentType: "text/html" });
const legistarRow = (over: Record<string, unknown> = {}): CheckRow => ({
  row_id: 1,
  vendor_item_id: "2",
  item_number: "2.",
  section: null,
  title: "Approve the contract",
  outcome: "passed",
  attachment_ids: JSON.stringify(["10"]),
  ...over,
});
const lrow = (id: number, seq: number, number: string | null, title: string, extra = {}) => ({
  EventItemId: id,
  EventItemAgendaSequence: seq,
  EventItemAgendaNumber: number,
  EventItemTitle: title,
  EventItemMatterId: number ? id * 10 : null,
  ...extra,
});
const FLAT = JSON.stringify([
  lrow(1, 1, "1.", "Call to order"),
  lrow(2, 2, "2.", "Approve the contract", {
    EventItemPassedFlag: 1,
    EventItemPassedFlagName: "Pass",
    EventItemMatterAttachments: [{ MatterAttachmentId: 10, MatterAttachmentName: "Contract" }],
  }),
  lrow(3, 3, "3.", "Adjourn"),
]);
const SECTIONED = JSON.stringify([
  lrow(1, 1, null, "CONSENT AGENDA", { EventItemMatterId: null }),
  lrow(2, 2, "2.", "Approve the contract", {
    EventItemPassedFlag: 1,
    EventItemMatterAttachments: [{ MatterAttachmentId: 10 }],
  }),
  lrow(3, 3, "3.", "Adjourn"),
]);

describe("triageRow", () => {
  const seen = new Set<string>();
  const t = (...args: Parameters<typeof triageRow>): Triage => {
    const r = triageRow(...args);
    if (r.decided) seen.add(r.rule);
    return r;
  };

  it("does not judge what cannot be read, and counts a dead page wrong", () => {
    const row: CheckRow = { row_id: 1, url: "https://x.gov/" };
    for (const o of [
      "robots",
      "wall_403",
      "no_answer",
      "too_large",
      "too_many_redirects",
      "http_500",
    ])
      expect(t("websites", row, { outcome: o })).toEqual({
        decided: true,
        verdict: "not_judged",
        kind: o,
        rule: "nothing_to_read",
      });
    expect(t("essentials", row, { outcome: "http_404" })).toMatchObject({
      verdict: "wrong",
      kind: "dead_404",
    });
    expect(t("websites", row, { outcome: "http_410" })).toMatchObject({ verdict: "wrong" });
    // A finding's platform record that moved is not a wrong finding row.
    expect(t("rows", row, { outcome: "http_404" })).toMatchObject({ verdict: "not_judged" });
    expect(t("agenda_items", legistarRow(), { outcome: "http_404" })).toMatchObject({
      verdict: "not_judged",
    });
    expect(t("websites", row, null)).toMatchObject({ verdict: "not_judged", kind: "not_fetched" });
    expect(t("websites", row, page("<p>hi</p>"))).toEqual({
      decided: false,
      reason: "page to read",
    });
  });

  it("skips Municode while its crawling is paused, and never fetches it", () => {
    const row: CheckRow = { row_id: 1, url: "https://library.municode.com/oh/x" };
    expect(fetchUrlOf("essentials", row)).toBeNull();
    expect(t("essentials", row, null)).toMatchObject({
      verdict: "not_judged",
      kind: "paused_host",
    });
    expect(fetchUrlOf("websites", { row_id: 1, url: "javascript:x" })).toBeNull();
  });

  it("Legistar: an exact row on a flat numbered agenda is right", () => {
    expect(t("agenda_items", legistarRow(), page(FLAT))).toEqual({
      decided: true,
      verdict: "correct",
      kind: "exact_flat",
      rule: "legistar_exact_flat",
    });
  });

  it("Legistar: any difference from the live answer goes to the readers", () => {
    for (const [over, field] of [
      [{ title: "Approve a contract" }, "title"],
      [{ item_number: "B.2" }, "number"],
      [{ outcome: null }, "outcome"],
      [{ attachment_ids: "[]" }, "attachments"],
      [{ attachment_ids: null }, "attachments"],
      [{ section: "CONSENT" }, "section"],
    ] as const) {
      const r = t("agenda_items", legistarRow(over), page(FLAT));
      expect(r.decided).toBe(false);
      if (!r.decided) expect(r.reason).toContain(field);
    }
    // Whitespace alone is no difference.
    expect(
      t("agenda_items", legistarRow({ title: "Approve  the contract " }), page(FLAT)).decided,
    ).toBe(true);
  });

  it("Legistar: a sectioned agenda needs a reader even when every field matches", () => {
    const r = t("agenda_items", legistarRow({ section: "CONSENT AGENDA" }), page(SECTIONED));
    expect(r.decided).toBe(false);
    if (!r.decided) expect(r.reason).toMatch(/sectioned/);
  });

  it("Legistar: a stored row today's parser drops goes to the readers, with a shadow call", () => {
    const heading = legistarRow({
      vendor_item_id: "1",
      title: "CONSENT AGENDA",
      item_number: null,
    });
    // Not certain: the platform may have edited the agenda after our read.
    expect(t("agenda_items", heading, page(SECTIONED))).toMatchObject({
      decided: false,
      shadow: { rule: "legistar_not_an_item", verdict: "wrong" },
    });
  });

  it("Legistar: equal to today's parse is not enough when the parse guessed or cut", () => {
    const flatWith = (extra: Record<string, unknown>) =>
      page(
        JSON.stringify([
          lrow(1, 1, "1.", "Call to order"),
          lrow(2, 2, "2.", "Approve the contract", extra),
        ]),
      );
    // An outcome read from action text ("Motion to deny failed" reads as failed): readers.
    const guessed = t(
      "agenda_items",
      legistarRow({ outcome: "failed", attachment_ids: "[]" }),
      flatWith({ EventItemActionName: "Motion to deny failed" }),
    );
    expect(guessed).toMatchObject({ decided: false, reason: expect.any(String) as string });
    if (!guessed.decided) expect(guessed.reason).toMatch(/verbatim/);
    // A title over the parser's cap: both sides cut the same way, so equality proves nothing.
    const long = "Approve the contract ".repeat(150).trim();
    const capped = triageRow(
      "agenda_items",
      legistarRow({ title: long.slice(0, 2000), outcome: null, attachment_ids: "[]" }),
      flatWith({ EventItemTitle: long }),
    );
    expect(capped.decided).toBe(false);
    // More public attachments than the parser keeps.
    const many = Array.from({ length: 210 }, (_, i) => ({ MatterAttachmentId: i + 1 }));
    const cut = triageRow(
      "agenda_items",
      legistarRow({
        outcome: null,
        attachment_ids: JSON.stringify(many.slice(0, 200).map((a) => String(a.MatterAttachmentId))),
      }),
      flatWith({ EventItemMatterAttachments: many }),
    );
    expect(cut.decided).toBe(false);
  });

  it("Legistar: a row gone from the agenda, or an unreadable answer", () => {
    expect(t("agenda_items", legistarRow({ vendor_item_id: "99" }), page(FLAT))).toMatchObject({
      decided: false,
    });
    expect(t("agenda_items", legistarRow(), page("<html>"))).toMatchObject({
      verdict: "not_judged",
      kind: "unreadable_answer",
    });
  });

  it("Legistar: the shadow rule calls a sectioned row but leaves it to the readers", () => {
    const agenda = page(SECTIONED);
    const right = t("agenda_items", legistarRow({ section: "CONSENT AGENDA" }), agenda);
    expect(right).toMatchObject({
      decided: false,
      shadow: { rule: "legistar_nearest_heading", verdict: "correct" },
    });
    const wrong = t("agenda_items", legistarRow({ section: "OLD BUSINESS" }), agenda);
    // A section that differs from the live parse is a difference first: no call is made.
    expect(wrong).not.toHaveProperty("shadow");
    // A number composed by the parser (not as printed) is no call either.
    const composed = JSON.stringify([
      lrow(1, 1, null, "CONSENT AGENDA", { EventItemMatterId: null }),
      lrow(2, 2, "2.", "Approve the contract", {
        EventItemPassedFlag: 1,
        EventItemMatterAttachments: [{ MatterAttachmentId: 10 }],
      }),
    ]);
    expect(
      t(
        "agenda_items",
        legistarRow({ section: "CONSENT AGENDA", item_number: "B.2" }),
        page(composed),
      ),
    ).not.toHaveProperty("shadow");
    // The nearest row above in lower case (an office or person label, a note) makes no call.
    const lower = JSON.stringify([
      lrow(1, 1, null, "Office of the clerk", { EventItemMatterId: null }),
      lrow(2, 2, "2.", "Approve the contract", {
        EventItemPassedFlag: 1,
        EventItemMatterAttachments: [{ MatterAttachmentId: 10 }],
      }),
    ]);
    const live = triageRow(
      "agenda_items",
      legistarRow({ section: "Office of the clerk" }),
      page(lower),
    );
    expect(live).not.toHaveProperty("shadow");
    // A capitalised notice printed between the heading and the item: no call (it would be wrong).
    const notice = JSON.stringify([
      lrow(1, 1, "A.", "CONSENT AGENDA", { EventItemMatterId: null }),
      lrow(5, 2, null, "NOTICE: SPEAKERS LIMITED TO 3 MINUTES", { EventItemMatterId: null }),
      lrow(2, 3, "A.1", "Approve the contract", {
        EventItemPassedFlag: 1,
        EventItemMatterAttachments: [{ MatterAttachmentId: 10 }],
      }),
    ]);
    const n = triageRow(
      "agenda_items",
      legistarRow({ item_number: "A.1", section: "CONSENT AGENDA" }),
      page(notice),
    );
    expect(n).toMatchObject({ decided: false });
    expect(n).not.toHaveProperty("shadow");
    expect(SHADOW_RULES).toEqual([
      "legistar_nearest_heading",
      "legistar_not_an_item",
      "meeting_record_and_agenda",
    ]);
  });

  it("every rule is exercised (completeness)", () => {
    expect([...seen].sort()).toEqual([...TRIAGE_RULES].sort());
  });
});

describe("asParsedRow (triage --as-parsed)", () => {
  it("judges this branch's parse of the live answer, keeping the row's ids", () => {
    const stored = legistarRow({ section: "OLD BUSINESS", item_number: "9.", title: "Old title" });
    const row = asParsedRow(stored, SECTIONED);
    expect(row).toMatchObject({
      row_id: 1,
      vendor_item_id: "2",
      item_number: "2.",
      section: "CONSENT AGENDA",
      title: "Approve the contract",
      outcome: "passed",
      attachment_ids: ["10"],
      as_parsed: true,
    });
    // Readers see the parse, not the stored row: no difference from the live answer is left.
    const now = triageRow("agenda_items", row, page(SECTIONED));
    const before = triageRow("agenda_items", stored, page(SECTIONED));
    expect(!now.decided && now.reason).toBe("sectioned agenda: section and number need a reader");
    expect(!before.decided && before.reason).toBe(
      "differs from the live answer: title, number, section",
    );
  });

  it("leaves the row as stored when the answer is unreadable or does not list it", () => {
    const stored = legistarRow({ vendor_item_id: "99" });
    expect(asParsedRow(stored, FLAT)).toEqual({ ...stored, as_parsed: false });
    expect(asParsedRow(legistarRow(), "<html>")).toEqual({ ...legistarRow(), as_parsed: false });
  });
});

describe("readerPacket", () => {
  it("extracts a page without the triage or any verdict", () => {
    const html = `<html><head><title>Meetings</title><script>x()</script></head><body><nav>menu</nav>
      <h1>Council meetings</h1><p>Agendas and minutes</p><a href="/a.pdf">Agenda</a></body></html>`;
    const p = readerPacket(
      "essentials",
      3,
      { row_id: 9, url: "https://x.gov/m", category: "meetings" },
      {
        ...page(html),
        finalUrl: "https://x.gov/m",
      },
    );
    expect(p).toMatchObject({
      n: 3,
      title: "Meetings",
      headings: ["Council meetings"],
      links: ["Agenda -> https://x.gov/a.pdf"],
      stored: { url: "https://x.gov/m", category: "meetings" },
    });
    expect(String(p["text"])).not.toContain("menu");
    expect(JSON.stringify(p)).not.toMatch(/row_id|verdict|reason|triage/);
    const pdf = readerPacket(
      "rows",
      1,
      { row_id: 1 },
      { outcome: "fetched", contentType: "application/pdf", file: "pages/3.pdf" },
    );
    expect(pdf).toMatchObject({ document: "application/pdf", file: "pages/3.pdf" });
    // No content type: the saved file's extension or its first bytes decide, not "HTML".
    for (const f of [
      { outcome: "fetched", file: "pages/4.pdf", body: "%PDF-1.4 x" },
      { outcome: "fetched", file: "pages/4.bin", body: "%PDF-1.4 x" },
    ]) {
      const p = readerPacket("essentials", 1, { row_id: 1 }, f);
      expect(p).toMatchObject({ file: f.file });
      expect(p).not.toHaveProperty("text");
    }
  });

  it("shows the page's end with its footer, which the text leaves out", () => {
    const p = readerPacket(
      "websites",
      1,
      { row_id: 1, county_name: "KNOX" },
      page(
        `<body><p>${"a".repeat(900)}</p><footer>Elm St, Knox&nbsp;County</footer><script>x()</script></body>`,
      ),
    );
    expect(String(p["text"])).not.toContain("Elm St");
    expect(String(p["pageEnd"])).toMatch(/a Elm St, Knox County$/);
    expect(String(p["pageEnd"])).toHaveLength(PACKET_PAGE_END_CHARS);
    expect(p).toMatchObject({ stored: { county_name: "KNOX" } });
  });

  it("centres a Legistar window on the judged row", () => {
    const many = Array.from({ length: 200 }, (_, i) =>
      lrow(i + 1, 200 - i, `${i + 1}.`, `Item ${i + 1}`),
    );
    const p = readerPacket(
      "agenda_items",
      1,
      legistarRow({ vendor_item_id: "150" }),
      page(JSON.stringify(many)),
    );
    const agenda = p["agenda"] as { judged: boolean; seq: number }[];
    expect(agenda).toHaveLength(2 * PACKET_AGENDA_WINDOW + 1);
    expect(agenda[PACKET_AGENDA_WINDOW]).toMatchObject({ judged: true });
    // The judged row keeps its attachment ids; the others show a count.
    expect(
      agenda.filter((r) => Array.isArray((r as { attachments?: unknown }).attachments)),
    ).toHaveLength(1);
    // In agenda order (sequence), not the answer's order.
    expect(agenda.map((r) => r.seq)).toEqual([...agenda.map((r) => r.seq)].sort((a, b) => a - b));
  });

  it("keeps every row without a matter above the window, where the item's heading can be", () => {
    const many = Array.from({ length: 120 }, (_, i) => ({
      ...lrow(i + 1, i + 1, `${i + 1}.`, `Item ${i + 1}`),
      EventItemMatterId: 1000 + i,
    }));
    // Two headings far above the judged row: no matter, or the platform's 0.
    Object.assign(many[2]!, { EventItemMatterId: null, EventItemTitle: "CONSENT AGENDA" });
    Object.assign(many[9]!, { EventItemMatterId: 0, EventItemTitle: "Public works" });
    const p = readerPacket(
      "agenda_items",
      1,
      legistarRow({ vendor_item_id: "100" }),
      page(JSON.stringify(many)),
    );
    const agenda = p["agenda"] as { judged: boolean; title: string }[];
    expect(agenda.slice(0, 2).map((r) => r.title)).toEqual(["CONSENT AGENDA", "Public works"]);
    expect(agenda.findIndex((r) => r.judged)).toBe(2 + PACKET_AGENDA_WINDOW);
    // The reader is told how many rows above are not shown: 59 above the window, 2 of them kept.
    expect(p["rowsLeftOutAbove"]).toBe(57);
  });
});

describe("readers and tally", () => {
  const rows = [
    {
      n: 1,
      row_id: 11,
      triage: { decided: true, verdict: "not_judged", kind: "wall_403", rule: "nothing_to_read" },
    },
    {
      n: 2,
      row_id: 12,
      triage: { decided: true, verdict: "wrong", kind: "dead_404", rule: "dead_page" },
    },
    { n: 3, row_id: 13, triage: { decided: false, reason: "page to read" } },
    { n: 4, row_id: 14, triage: { decided: false, reason: "page to read" } },
    { n: 5, row_id: 15, triage: { decided: false, reason: "page to read" } },
    {
      n: 6,
      row_id: 16,
      triage: {
        decided: true,
        verdict: "correct",
        kind: "exact_flat",
        rule: "legistar_exact_flat",
      },
    },
  ] as { n: number; row_id: number; triage: Triage }[];
  const A = parseReaderAnswers(
    [
      { n: 3, verdict: "correct" },
      { n: 4, verdict: "wrong", kind: "narrow" },
      { n: 5, verdict: "correct" },
    ],
    [3, 4, 5],
  );
  const B = parseReaderAnswers(
    [
      { n: 3, verdict: "correct" },
      { n: 4, verdict: "uncertain" },
      { n: 5, verdict: "unreadable" },
    ],
    [3, 4, 5],
  );

  it("checks reader files", () => {
    expect(() => parseReaderAnswers({}, [1])).toThrow(/array/);
    expect(() => parseReaderAnswers([{ n: 1, verdict: "maybe" }], [1])).toThrow(/verdict/);
    expect(() => parseReaderAnswers([{ n: 1, verdict: "correct" }], [1, 2])).toThrow(
      /not answered: 2/,
    );
    expect(() => parseReaderAnswers([{ n: 3, verdict: "correct" }], [])).toThrow(
      /not in the sheet/,
    );
    expect(() =>
      parseReaderAnswers(
        [
          { n: 1, verdict: "correct" },
          { n: 1, verdict: "wrong" },
        ],
        [1],
      ),
    ).toThrow(/twice/);
  });

  it("asks a third reading for disagreements (and failed rows when asked)", () => {
    expect(thirdReadingNeeded(A, B)).toEqual([4, 5]);
    const agreeWrong = [{ n: 3, verdict: "wrong" as const }];
    expect(thirdReadingNeeded(agreeWrong, agreeWrong)).toEqual([]);
    expect(thirdReadingNeeded(agreeWrong, agreeWrong, { onFail: true })).toEqual([3]);
  });

  it("refuses to tally an unsettled disagreement", () => {
    expect(() => combineVerdicts({ rows, readerA: A, readerB: B })).toThrow(/rows: 4, 5/);
  });

  it("tallies rule and reader verdicts and writes a valid benchmark", () => {
    const third = parseReaderAnswers(
      [
        { n: 4, verdict: "wrong", kind: "narrow" },
        { n: 5, verdict: "correct" },
      ],
      [4, 5],
    );
    const v = combineVerdicts({ rows, readerA: A, readerB: B, third });
    expect(v.map((x) => [x.verdict, x.decided_by])).toEqual([
      ["not_judged", "rule:nothing_to_read"],
      ["wrong", "rule:dead_page"],
      ["correct", "readers"],
      ["wrong", "third"],
      ["correct", "third"],
      ["correct", "rule:legistar_exact_flat"],
    ]);
    const t = tallyCheck(v, { a: A, b: B, thirdCount: third.length });
    expect(t).toMatchObject({
      drawn: 6,
      judged: 5,
      correct: 3,
      pct: 60,
      worstCase: { correct: 3, of: 6 },
      failureKinds: { dead_404: 1, narrow: 1 },
      notJudgedKinds: { wall_403: 1 },
      readers: { rows: 3, agreed: 1, disagreed: 2, third_readings: 2 },
      runCard: { rows: 6, reader_rows: 3, reader_rows_before: 6, reader_row_saving_pct: 50 },
    });
    expect(t.runCard.decided_by_rule).toEqual({
      dead_page: 1,
      legistar_exact_flat: 1,
      nothing_to_read: 1,
    });
    expect(t.shadow).toEqual({});
    const withShadow = tallyCheck(v, { a: A, b: B, thirdCount: 2 }, [
      { n: 3, shadow: { rule: "legistar_nearest_heading", verdict: "correct" } },
      { n: 4, shadow: { rule: "legistar_nearest_heading", verdict: "correct" } },
      { n: 1, shadow: { rule: "legistar_nearest_heading", verdict: "correct" } },
    ]);
    // Row 1 was not judged: it neither agrees nor disagrees.
    expect(withShadow.shadow).toEqual({
      legistar_nearest_heading: { called: 2, agreed: 1, disagreed: [4] },
    });
    expect(findingSampleOf(t)).toEqual({
      n: 5,
      agree: 3,
      wilson95: [t.wilson!.low, t.wilson!.high],
    });
    for (const type of CHECK_TYPES) {
      const b = benchmarkOf({
        type,
        seed: 20261222,
        checkedOn: "2026-12-22",
        scope: "test scope",
        source: "docs/audits/x/README.md",
        tally: t,
        verdicts: v,
        idName: "row_id",
      });
      expect(isAccuracyBenchmark(b)).toBe(true);
      expect(b).toMatchObject({ drawn: 6, judged: 5, correct: 3 });
      expect(b.method).toContain("20261222");
      expect(b.method).toContain(`first ${t.drawn}`);
      expect(b.notes).toContain("dead_404 1");
      expect(JSON.stringify(b.rows)).not.toMatch(/narrow page|reason/);
    }
  });

  it("the method says which ids were left out and when the frame ran out", () => {
    const one = [
      { n: 1, row_id: 5, triage: { decided: true, verdict: "correct", kind: "x", rule: "x" } },
    ] as { n: number; row_id: number; triage: Triage }[];
    const v = combineVerdicts({ rows: one, readerA: [], readerB: [] });
    const t = tallyCheck(v, { a: [], b: [], thirdCount: 0 });
    const b = benchmarkOf({
      type: "websites",
      seed: 20261222,
      checkedOn: "2026-12-22",
      scope: "s",
      source: "x.md",
      tally: t,
      verdicts: v,
      idName: "government_id",
      excluded: 3,
      exhausted: true,
    });
    expect(b.method).toContain(
      "leaving out 3 ids drawn by earlier checks, all 1 rows of the frame",
    );
  });

  it("an agreed wrong row keeps the reader's kind; uncertain counts against", () => {
    const one = [{ n: 3, row_id: 1, triage: { decided: false, reason: "x" } as Triage }];
    const v = combineVerdicts({
      rows: one,
      readerA: [{ n: 3, verdict: "uncertain" }],
      readerB: [{ n: 3, verdict: "uncertain", kind: "placeholder" }],
    });
    expect(v[0]).toMatchObject({ verdict: "wrong", kind: "placeholder", decided_by: "readers" });
  });
});

describe("packet_minutes triage", () => {
  const row = { row_id: 1, url: "https://one.example/p?packet=true#page=9" };
  const call = (read: PacketRead, outcome = "fetched") => {
    const t = triagePacketMinutes(row, { outcome }, read);
    return t.decided ? [t.verdict, t.kind] : "readers";
  };
  const pdf = (pages: number, text: string) => ({ pdf: true, pages, texts: [{ page: 9, text }] });

  it("calls a link that no longer opens the page wrong, and an unreadable file not judged", () => {
    expect(call(pdf(20, "Minutes") as PacketRead)).toBe("readers");
    expect(call({ pdf: false })).toEqual(["wrong", "not_a_pdf"]);
    expect(call({ pdf: true, pages: 8, texts: [{ page: 8, text: "x" }] })).toEqual([
      "wrong",
      "page_gone",
    ]);
    expect(call(null, "http_404")).toEqual(["wrong", "dead_404"]);
    expect(call(null)).toEqual(["not_judged", "unreadable_file"]);
    expect(call(pdf(20, "") as PacketRead)).toEqual(["not_judged", "no_text"]);
    expect(call(null, "wall_403")).toEqual(["not_judged", "wall_403"]);
  });

  it("does not count a control no reader was given", () => {
    const answers = [{ n: 1, verdict: "correct" as const }];
    expect(tallyControls(new Set([2]), answers, answers)).toEqual({
      of: 0,
      caught: [0, 0],
      missed: [],
    });
  });
});
