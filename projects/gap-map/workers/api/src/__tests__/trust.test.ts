import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it } from "vitest";
import {
  CHECK_PHRASES,
  LIVE_CHECK_PHRASES,
  PILOT_EVIDENCE_FILES,
  RESEARCH_TOPICS,
  SCREEN_MODE,
  buildPilotEvidence,
  csvRecords,
  type PilotEvidence,
  type ResearchTopic,
} from "@gap-map/core";
import { app, type Env } from "../index.js";
import {
  parseByteRange,
  pilotSummaries,
  resetTrustStatusCache,
  safeContentType,
} from "../routes/trust.js";
import pilotJson from "../data/pilot-evidence.json";
import { TEST_ADMIN_KEY, TEST_ADMIN_KEY_SHA256 } from "./admin-key.js";

/** Whether private names are masked at all, or text shows as published (screen-mode.ts). */
const MASKS = SCREEN_MODE === "names";
const AUTH = { Authorization: `Bearer ${TEST_ADMIN_KEY}` };
type Row = Record<string, unknown>;

/** D1 stand-in: a statement answers with the rows of the first pattern its SQL matches. */
function fakeDb(answers: [RegExp, Row[]][] = []) {
  let queries = 0;
  const answer = (sql: string) => answers.find(([re]) => re.test(sql))?.[1] ?? [];
  const stmt = (sql: string) => ({
    sql,
    bind: () => stmt(sql),
    all: () => {
      queries++;
      return Promise.resolve({ results: answer(sql) });
    },
    first: () => {
      queries++;
      return Promise.resolve(answer(sql)[0] ?? null);
    },
    run: () => Promise.resolve({ meta: { changes: 0 } }),
  });
  const db = {
    prepare: (sql: string) => stmt(sql),
    batch: (stmts: { sql: string }[]) => {
      queries += stmts.length;
      return Promise.resolve(stmts.map((s) => ({ results: answer(s.sql) })));
    },
  } as unknown as D1Database;
  return { db, queries: () => queries };
}

/** R2 stand-in holding one object. */
function fakeR2(key: string, bytes: Uint8Array) {
  return {
    head: (k: string) => Promise.resolve(k === key ? { size: bytes.length } : null),
    get: (k: string, opts?: { range?: { offset: number; length: number } }) => {
      if (k !== key) return Promise.resolve(null);
      const r = opts?.range;
      const body = r ? bytes.slice(r.offset, r.offset + r.length) : bytes;
      return Promise.resolve({
        body: new Response(body).body,
        size: bytes.length,
        text: () => new Response(body).text(),
      });
    },
  } as unknown as R2Bucket;
}

function env(over: Partial<Env> = {}, answers: [RegExp, Row[]][] = []): Env {
  return {
    ADMIN_KEY_SHA256: TEST_ADMIN_KEY_SHA256,
    GAPMAP_DB: fakeDb(answers).db,
    SOURCES: {} as R2Bucket,
    ...over,
  };
}

const SNAP: Row = {
  s_id: 9,
  s_source: "agenda_items_legistar",
  s_source_url: "https://webapi.legistar.com/v1/x/events/1/eventitems",
  s_r2_key: "sources/agenda_items_legistar/2026-12-01/x.json",
  s_sha256: "c".repeat(64),
  s_bytes: 100,
  s_fetched_at: "2026-12-01T00:00:00Z",
};
const MEETING: Row = {
  m_id: 5,
  m_platform: "legistar",
  m_body: "City Council",
  m_title: "Regular <script>alert(1)</script>",
  m_date: "2026-11-02",
  m_time: "18:00",
  m_cancelled: 0,
  m_agenda: "https://x.legistar.com/a.pdf",
  m_minutes: "javascript:alert(1)",
  m_detail: "https://x.legistar.com/MeetingDetail.aspx?ID=5",
  m_first_seen: "2026-11-01T00:00:00Z",
  m_updated: "2026-11-03T00:00:00Z",
  g_id: "100",
  g_name: "CITY OF X",
  g_state: "CO",
  g_population: 1234,
  ...SNAP,
};
const ITEM: Row = {
  ...MEETING,
  i_id: 3,
  i_platform: "civicclerk",
  i_number: "4.A",
  i_title: "Approve the <b>contract</b>",
  i_action: "approved",
  i_outcome: "passed",
  i_first_seen: "2026-11-01T00:00:00Z",
  i_updated: "2026-11-02T00:00:00Z",
  publishable: 1,
  agenda_check: "not_matched",
  crosscheck: "mismatch|2026-12-03T08:08:26Z",
};

beforeEach(() => resetTrustStatusCache());

describe("trust pages gate", () => {
  it("is closed without the admin key by default", async () => {
    const res = await app.request("/receipts/meeting/5", {}, env());
    expect(res.status).toBe(401);
    expect(res.headers.get("X-Robots-Tag")).toBe("noindex, nofollow");
    expect((await app.request("/status", {}, env())).status).toBe(401);
  });

  it("is 404 when no admin key is configured, instead of open", async () => {
    const e = env({ ADMIN_KEY_SHA256: "" });
    expect((await app.request("/status", {}, e)).status).toBe(404);
    expect((await app.request("/receipts/evidence/dc-0001", {}, e)).status).toBe(404);
  });

  it("opens to the admin key, and only to 'public' without one", async () => {
    const answers: [RegExp, Row[]][] = [[/FROM meetings m/, [MEETING]]];
    expect(
      (await app.request("/receipts/meeting/5", { headers: AUTH }, env({}, answers))).status,
    ).toBe(200);
    expect(
      (await app.request("/receipts/meeting/5", {}, env({ TRUST_PAGES: "yes" }, answers))).status,
    ).toBe(401);
    const pub = await app.request(
      "/receipts/meeting/5",
      {},
      env({ TRUST_PAGES: "public" }, answers),
    );
    expect(pub.status).toBe(200);
    expect(pub.headers.get("X-Robots-Tag")).toBeNull();
  });

  it("does not gate the rest of the api", async () => {
    const res = await app.request("/health", {}, env({ GAPMAP_DB: fakeDb().db }));
    expect(res.status).toBe(200);
    const admin = await app.request("/admin/status", {}, env());
    expect(admin.status).toBe(401); // admin's own guard, unchanged
  });
});

describe("GET /receipts/meeting/:id", () => {
  it("says how packet minutes were found, and how often such finds were right", async () => {
    const label =
      "Minutes found inside the packet of a later meeting (page 9). Found by our software; the platform does not label them.";
    const url = "https://x.gov/ViewFile/Agenda/_7?packet=true#page=9";
    const res = await app.request(
      "/receipts/meeting/5",
      { headers: AUTH },
      env({}, [
        [/FROM meetings m/, [{ ...MEETING, m_minutes: null }]],
        [/FROM meeting_documents/, [{ kind: "minutes_in_packet", label, url }]],
      ]),
    );
    const body = (await res.text()).replace(/\s+/g, " ");
    expect(body).toContain(label);
    expect(body).toContain(`href="${url}"`);
    expect(body).toContain("74 of 76 such finds were right (97%)");
    expect(body).not.toContain("Documents the platform lists");
  });

  it("renders the claim, the official link and the stored copy, escaped", async () => {
    const res = await app.request(
      "/receipts/meeting/5",
      { headers: AUTH },
      env({}, [[/FROM meetings m/, [MEETING]]]),
    );
    expect(res.headers.get("Content-Type")).toMatch(/text\/html/);
    const body = (await res.text()).replace(/\s+/g, " ");
    expect(body).toContain("CITY OF X listed a City Council meeting on 2026-11-02");
    expect(body).toContain("Regular &lt;script&gt;alert(1)&lt;/script&gt;");
    expect(body).not.toContain("<script>");
    expect(body).not.toContain('href="javascript:');
    expect(body).toContain('href="https://x.legistar.com/MeetingDetail.aspx?ID=5"');
    expect(body).toContain('href="/receipts/snapshot/9"');
    expect(body).toContain('href="/receipts/snapshot/9?bytes=0-65535"');
    expect(body).toContain("c".repeat(64));
    expect(body).toContain("not in a sample we checked");
    expect(body).toContain("Report a problem");
  });

  it("rejects a bad id and answers 404 for a missing one", async () => {
    expect((await app.request("/receipts/meeting/abc", { headers: AUTH }, env())).status).toBe(400);
    expect(
      (await app.request("/receipts/meeting/12345678901", { headers: AUTH }, env())).status,
    ).toBe(400);
    const res = await app.request("/receipts/meeting/7", { headers: AUTH }, env());
    expect(res.status).toBe(404);
    expect(await res.text()).toContain("No meeting 7");
  });
});

describe("GET /receipts/agenda-item/:id", () => {
  it("shows the item, its gate and cross-check, and links votes", async () => {
    const e = env({}, [
      [/FROM agenda_items i/, [ITEM]],
      [
        /FROM agenda_item_votes/,
        [{ id: 11, person_name: "Ann Lee", vote: "yes", motion_seq: 0, attribution: "direct" }],
      ],
    ]);
    const res = await app.request("/receipts/agenda-item/3", { headers: AUTH }, e);
    expect(res.status).toBe(200);
    const body = (await res.text()).replace(/\s+/g, " ");
    expect(body).toContain("Approve the &lt;b&gt;contract&lt;/b&gt;");
    expect(body).toContain("passes");
    expect(body).toContain("mismatch");
    expect(body).toContain("<code>not_matched</code>: compared with the published agenda");
    expect(body).toContain('href="/receipts/vote/11"');
    expect(body).toContain('href="/receipts/meeting/5"');
  });

  it("tallies each motion apart and never counts a misattributed vote", async () => {
    const vote = (id: number, motion_seq: number, vote: string, attribution: string | null) => ({
      id,
      person_name: `P${id}`,
      vote,
      motion_seq,
      attribution,
    });
    const e = env({}, [
      [/FROM agenda_items i/, [ITEM]],
      [
        /FROM agenda_item_votes/,
        [
          vote(1, 0, "yes", "direct"),
          vote(2, 0, "no", "direct"),
          vote(3, 1, "yes", null),
          vote(4, 0, "yes", "misattributed"),
        ],
      ],
    ]);
    const body = (
      await (await app.request("/receipts/agenda-item/3", { headers: AUTH }, e)).text()
    ).replace(/\s+/g, " ");
    expect(body).toContain("motion 1: yes 1, no 1; motion 2: yes 1");
    expect(body).toContain("P4 (yes, not counted)");
  });

  it("shows a cross-check of an older tree as needing a fresh check, not a match", async () => {
    const e = env({}, [
      [/FROM agenda_items i/, [{ ...ITEM, crosscheck: "stale|2026-12-01T00:00:00Z" }]],
    ]);
    const body = await (await app.request("/receipts/agenda-item/3", { headers: AUTH }, e)).text();
    expect(body).toContain("needs a fresh check");
    expect(body).not.toContain('class="ok"\n');
  });

  it("AgendaCenter: names our own rules only for a published item, and says the PDF is not kept", async () => {
    const receipt = async (publishable: number) => {
      const row = {
        ...ITEM,
        i_platform: "agendacenter",
        agenda_check: "read_from_pdf",
        publishable,
      };
      const e = env({}, [[/FROM agenda_items i/, [{ ...row, crosscheck: null }]]]);
      return (await app.request("/receipts/agenda-item/3", { headers: AUTH }, e)).text();
    };
    const published = await receipt(1);
    expect(published).toContain("by our own rules");
    expect(published).toContain("the agenda may list more");
    // Held back: it may be an AI reader's, so the receipt does not say whose rules read it.
    const held = await receipt(0);
    expect(held).toContain("held back");
    expect(held).not.toContain("by our own rules");
    for (const body of [published, held]) {
      expect(body).toContain("We do not keep the PDF");
      expect(body).not.toContain("The platform's answer we read this item from");
    }
  });

  it("marks a superseded item", async () => {
    const e = env({}, [
      [/FROM agenda_items i/, [{ ...ITEM, i_superseded_at: "2026-12-02T00:00:00Z" }]],
    ]);
    const body = await (await app.request("/receipts/agenda-item/3", { headers: AUTH }, e)).text();
    expect(body).toContain("no longer lists this item");
  });
});

describe("GET /receipts/vote/:id", () => {
  it("explains the attribution", async () => {
    const e = env({}, [
      [
        /FROM agenda_item_votes v/,
        [
          {
            ...ITEM,
            v_id: 11,
            v_person: "Ann Lee",
            v_vote: "no",
            v_raw: "Nay",
            v_attr: "misattributed",
            v_source_item: "77",
            v_updated: "2026-12-01",
            v_official: 5,
          },
        ],
      ],
    ]);
    const res = await app.request("/receipts/vote/11", { headers: AUTH }, e);
    expect(res.status).toBe(200);
    const body = (await res.text()).replace(/\s+/g, " ");
    expect(body).toContain("Ann Lee voted no");
    expect(body).toContain("left out of every count");
    expect(body).toContain('href="/receipts/agenda-item/3"');
    expect(body).toContain('#official-5"');
  });
});

describe("GET /receipts/evidence/:rowId", () => {
  const rows = pilotJson as unknown as {
    id: string;
    copies: { snapshotId: number | null; sha256: string | null }[];
    agendaItemIds: number[];
  }[];
  const stored = rows.find(
    (r) => r.copies.length > 0 && r.copies[0]!.snapshotId !== null && r.agendaItemIds.length > 0,
  )!;

  it("renders a pilot row with its stored copy and agenda items", async () => {
    const copy = stored.copies[0]!;
    const e = env({}, [
      [
        /FROM source_snapshots WHERE id IN/,
        [
          {
            id: copy.snapshotId,
            source: "s",
            source_url: "https://s",
            r2_key: "k.json",
            sha256: copy.sha256,
            bytes: 5,
            fetched_at: "2026-12-02T06:00:00Z",
          },
        ],
      ],
    ]);
    const res = await app.request(`/receipts/evidence/${stored.id}`, { headers: AUTH }, e);
    expect(res.status).toBe(200);
    const body = (await res.text()).replace(/\s+/g, " ");
    expect(body).toContain(`/receipts/snapshot/${copy.snapshotId}`);
    expect(body).toContain("matches the evidence file");
    expect(body).toContain(`/receipts/agenda-item/${stored.agendaItemIds[0]}`);
    expect(body).toContain("README.md");
  });

  it("flags a stored copy whose sha256 differs from the evidence file", async () => {
    const copy = stored.copies[0]!;
    const e = env({}, [
      [
        /FROM source_snapshots WHERE id IN/,
        [
          {
            id: copy.snapshotId,
            source: "s",
            source_url: "https://s",
            r2_key: "k",
            sha256: "0".repeat(64),
            bytes: 5,
            fetched_at: "x",
          },
        ],
      ],
    ]);
    const body = await (
      await app.request(`/receipts/evidence/${stored.id}`, { headers: AUTH }, e)
    ).text();
    expect(body).toContain("differs from the sha256 the evidence file records");
  });

  it("names each topic by its reader-facing label", async () => {
    for (const [id, label] of [
      ["ai-0001", "Local AI policies"],
      ["nb-0001", "No-bid and emergency contracts"],
      ["hz-0001", "Housing and zoning"],
    ]) {
      const res = await app.request(`/receipts/evidence/${id}`, { headers: AUTH }, env());
      expect(res.status).toBe(200);
      expect((await res.text()).replace(/\s+/g, " ")).toContain(`Receipt · ${label} · ${id}`);
    }
  });

  it("rejects a malformed id and 404s an unknown one", async () => {
    expect((await app.request("/receipts/evidence/..%2Fx", { headers: AUTH }, env())).status).toBe(
      400,
    );
    expect((await app.request("/receipts/evidence/zz-9999", { headers: AUTH }, env())).status).toBe(
      404,
    );
  });
});

describe("GET /receipts/snapshot/:id", () => {
  const key = "sources/meetings_civicplus/2026-12-01/page.html";
  const bytes = new TextEncoder().encode("<html><script>x()</script></html>");
  const snapEnv = () =>
    env({ SOURCES: fakeR2(key, bytes) }, [
      [
        /FROM source_snapshots WHERE id = \?1/,
        [
          {
            id: 4,
            source: "s",
            source_url: "u",
            r2_key: key,
            sha256: "d".repeat(64),
            bytes: bytes.length,
            fetched_at: "t",
          },
        ],
      ],
    ]);

  it("serves the stored bytes as inert text", async () => {
    const res = await app.request("/receipts/snapshot/4", { headers: AUTH }, snapEnv());
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("text/plain; charset=utf-8");
    expect(res.headers.get("Content-Security-Policy")).toContain("sandbox");
    expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(res.headers.get("X-Snapshot-Sha256")).toBe("d".repeat(64));
    expect(await res.text()).toBe("<html><script>x()</script></html>");
  });

  it("is never shared-cacheable, and needs the key even when the pages are public", async () => {
    const closed = await app.request("/receipts/snapshot/4", { headers: AUTH }, snapEnv());
    expect(closed.headers.get("Cache-Control")).toBe("private, no-store");
    const pub = { ...snapEnv(), TRUST_PAGES: "public" };
    expect((await app.request("/receipts/snapshot/4", {}, pub)).status).toBe(401);
    const keyed = await app.request("/receipts/snapshot/4", { headers: AUTH }, pub);
    expect(keyed.status).toBe(200);
    expect(keyed.headers.get("Cache-Control")).toBe("private, no-store");
  });

  it("ignores a Range header it cannot serve and sends the whole file", async () => {
    for (const range of ["bytes=0-1,4-5", "items=0-3", "bytes=9-2"]) {
      const res = await app.request(
        "/receipts/snapshot/4",
        { headers: { ...AUTH, Range: range } },
        snapEnv(),
      );
      expect(res.status).toBe(200);
      expect(await res.text()).toBe("<html><script>x()</script></html>");
    }
  });

  it("serves one byte range from the query or a Range header", async () => {
    const q = await app.request("/receipts/snapshot/4?bytes=0-5", { headers: AUTH }, snapEnv());
    expect(q.status).toBe(206);
    expect(q.headers.get("Content-Range")).toBe(`bytes 0-5/${bytes.length}`);
    expect(await q.text()).toBe("<html>");
    const h = await app.request(
      "/receipts/snapshot/4",
      { headers: { ...AUTH, Range: "bytes=-7" } },
      snapEnv(),
    );
    expect(h.status).toBe(206);
    expect(await h.text()).toBe("</html>");
    const tail = await app.request(
      "/receipts/snapshot/4?bytes=30-999",
      { headers: AUTH },
      snapEnv(),
    );
    expect(tail.headers.get("Content-Range")).toBe(`bytes 30-${bytes.length - 1}/${bytes.length}`);
  });

  it("refuses bad and unsatisfiable ranges", async () => {
    expect(
      (await app.request("/receipts/snapshot/4?bytes=9-2", { headers: AUTH }, snapEnv())).status,
    ).toBe(400);
    expect(
      (await app.request("/receipts/snapshot/4?bytes=abc", { headers: AUTH }, snapEnv())).status,
    ).toBe(400);
    const r = await app.request("/receipts/snapshot/4?bytes=500-", { headers: AUTH }, snapEnv());
    expect(r.status).toBe(416);
    expect(r.headers.get("Content-Range")).toBe(`bytes */${bytes.length}`);
  });

  it("404s an unknown snapshot or a missing object", async () => {
    expect((await app.request("/receipts/snapshot/5", { headers: AUTH }, env())).status).toBe(404);
    const gone = env({ SOURCES: fakeR2("other", bytes) }, [
      [/FROM source_snapshots WHERE id = \?1/, [{ id: 4, r2_key: key, sha256: "d", bytes: 1 }]],
    ]);
    expect((await app.request("/receipts/snapshot/4", { headers: AUTH }, gone)).status).toBe(404);
  });
});

describe("helpers", () => {
  it("parses byte ranges", () => {
    expect(parseByteRange("0-9")).toEqual({ offset: 0, length: 10 });
    expect(parseByteRange("5-")).toEqual({ offset: 5 });
    expect(parseByteRange("-3")).toEqual({ suffix: 3 });
    expect(parseByteRange("-")).toBeNull();
    expect(parseByteRange("3-1")).toBeNull();
    expect(parseByteRange("1-2,4-5")).toBeNull();
  });

  it("never serves a stored file as active content", () => {
    expect(safeContentType("a/b.pdf")).toBe("application/pdf");
    expect(safeContentType("a/b.HTML")).toBe("text/plain; charset=utf-8");
    expect(safeContentType("a/b.svg")).toBe("application/octet-stream");
    expect(safeContentType("a/noext")).toBe("application/octet-stream");
  });

  it("summarizes every pilot from the bundle", () => {
    // Cast into a const: the bundle's JSON import types as any[] now that it is large.
    const all = pilotJson as Parameters<typeof pilotSummaries>[0];
    const s = pilotSummaries(all);
    expect(s.reduce((a, p) => a + p.rows, 0)).toBe((pilotJson as unknown[]).length);
    for (const p of s) expect(p.checks.reduce((a, [, n]) => a + n, 0)).toBe(p.rows);
  });
});

describe("GET /status", () => {
  const answers: [RegExp, Row[]][] = [
    [
      /FROM governments g LEFT JOIN government_websites/,
      [
        {
          state: "CO",
          n: 10,
          pop: 1000,
          found: 5,
          resolved: 6,
          found_pop: 800,
          updated: "2026-12-01",
        },
      ],
    ],
    [/FROM meetings\s+GROUP BY government_id/, [{ state: "CO", govs: 2, pop: 700, meetings: 30 }]],
    [
      /FROM meeting_checks/,
      [
        {
          sample: "co-page-v1",
          target: "meeting_pages",
          n: 50,
          correct: 47,
          wrong: 3,
          dead: 0,
          unclear: 0,
          first_at: "2026-12-01T03:00:00Z",
          last_at: "2026-12-01T03:43:22Z",
        },
        {
          sample: "co-page-v0-old",
          target: "meeting_pages",
          n: 20,
          correct: 10,
          wrong: 10,
          dead: 0,
          unclear: 0,
          first_at: "2026-11-30T03:00:00Z",
          last_at: "2026-11-30T03:43:22Z",
        },
        {
          sample: "co-page-v1-dropped-x",
          target: "meeting_pages",
          n: 7,
          correct: 0,
          wrong: 7,
          dead: 0,
          unclear: 0,
          first_at: "2026-11-30T03:00:00Z",
          last_at: "2026-11-30T04:00:00Z",
        },
      ],
    ],
    [
      /substr\(first_seen_at, 1, 7\) month, COUNT\(\*\) n FROM meetings/,
      [
        { month: "2026-11", n: 10 },
        { month: "2026-12", n: 20 },
      ],
    ],
  ];

  it("renders live counts, hand checks with their sample size and date, and tracker links", async () => {
    const res = await app.request("/status", { headers: AUTH }, env({}, answers));
    expect(res.status).toBe(200);
    const body = (await res.text()).replace(/\s+/g, " ");
    expect(body).toContain("counts the 10 active governments");
    expect(body).toContain("co-page-v1");
    expect(body).toContain("94.0%");
    expect(body).toContain("2026-12-01");
    expect(body).toMatch(/83\.\d–97\.\d%/);
    expect(body).toContain("docs/research/datacenter-pilot/README.md");
    expect(body).toContain("30 <small>+20</small>");
    expect(body).toContain("10 <small>+10</small>");
    expect(body).toContain("<b>94.0%</b> correct of 50 checked");
    expect(body).toContain("the true rate is very likely between these two numbers");
    // The latest run leads; the older run and the drop audit sit under "Earlier checks".
    const [lead, earlier] = body.split("Measured accuracy")[1]!.split("Earlier checks (2)");
    expect(lead).toContain("co-page-v1</code>");
    expect(lead).not.toContain("0.0%");
    expect(earlier).toContain("Replaced by</b> Meeting pages, page-v1, CO");
    expect(earlier).toContain("Here “wrong” means the removal was right");
    expect(earlier).toContain("<b>0.0%</b> correct of 7");
  });

  it("counts template trees apart from the cross-check's match rate", async () => {
    const withCrosscheck: [RegExp, Row[]][] = [
      ...answers,
      [
        /THEN 'unchecked'/,
        [
          { k: "match", n: 30 },
          { k: "mismatch", n: 10 },
          { k: "template", n: 7 },
        ],
      ],
    ];
    const res = await app.request("/status", { headers: AUTH }, env({}, withCrosscheck));
    const body = (await res.text()).replace(/\s+/g, " ");
    expect(body).toContain("30 of 40 meetings match (75.0%)");
    expect(body).toContain("7 more are the platform's unedited agenda template");
  });

  it("counts the running total back from today's total, so older rows are not dropped", async () => {
    const older: [RegExp, Row[]][] = [
      [
        /FROM meetings\s+GROUP BY government_id/,
        [{ state: "CO", govs: 2, pop: 700, meetings: 100 }],
      ],
      [
        /substr\(first_seen_at, 1, 7\) month, COUNT\(\*\) n FROM meetings/,
        [{ month: "2026-12", n: 20 }],
      ],
    ];
    const body = (
      await (await app.request("/status", { headers: AUTH }, env({}, older))).text()
    ).replace(/\s+/g, " ");
    expect(body).toContain("100 <small>+20</small>");
  });

  it("reuses one read for the cache window", async () => {
    const db = fakeDb(answers);
    const e = env({ GAPMAP_DB: db.db });
    await app.request("/status", { headers: AUTH }, e);
    const after = db.queries();
    await app.request("/status", { headers: AUTH }, e);
    expect(db.queries()).toBe(after);
  });
});

describe("private individuals (rulings/odw-no-private-names)", () => {
  const SECRET = "Jane Roe";
  const bytesKey = "sources/agenda_items_legistar/2026-12-01/answer.json";
  const bytes = new TextEncoder().encode(`{"EventItemTitle":"Settlement with ${SECRET}"}`);
  const snapRow = {
    id: 4,
    source: "agenda_items_legistar",
    source_url: "https://webapi.legistar.com/v1/x/events/1/eventitems",
    r2_key: bytesKey,
    sha256: "e".repeat(64),
    bytes: bytes.length,
    fetched_at: "2026-12-01T00:00:00Z",
  };
  const pub = (over: Partial<Env> = {}, answers: [RegExp, Row[]][] = []) =>
    env({ SOURCES: fakeR2(bytesKey, bytes), TRUST_PAGES: "public", ...over }, [
      ...answers,
      [/FROM source_snapshots WHERE id/, [snapRow]],
    ]);

  it("keeps every stored copy's bytes behind the admin key, public pages or not", async () => {
    for (const init of [
      {},
      { headers: { Range: "bytes=0-9" } },
      { method: "HEAD" },
    ] as RequestInit[]) {
      for (const path of ["/receipts/snapshot/4", "/receipts/snapshot/4?bytes=0-9"]) {
        const res = await app.request(path, init, pub());
        expect(res.status).toBe(401);
        expect(res.headers.get("X-Robots-Tag")).toBe("noindex, nofollow");
        expect(await res.text()).not.toContain(SECRET);
      }
    }
    const admin = await app.request("/receipts/snapshot/4", { headers: AUTH }, pub());
    expect(admin.status).toBe(200);
    expect(admin.headers.get("Cache-Control")).toBe("private, no-store");
    expect(await admin.text()).toContain(SECRET);
  });

  it("answers 404 for stored bytes when no admin key is configured", async () => {
    for (const TRUST_PAGES of ["public", "closed"]) {
      const res = await app.request(
        "/receipts/snapshot/4",
        {},
        pub({ ADMIN_KEY_SHA256: "", TRUST_PAGES }),
      );
      expect(res.status).toBe(404);
    }
  });

  it("no public route serves raw stored bytes, with or without admin keys configured", async () => {
    // Every stored key answers with the secret, every query with a snapshot-shaped row: whatever
    // a route reads, a public request without the key must not get those bytes back.
    const anyR2 = {
      head: () => Promise.resolve({ size: bytes.length }),
      get: () =>
        Promise.resolve({
          body: new Response(bytes).body,
          size: bytes.length,
          text: () => Promise.resolve(new TextDecoder().decode(bytes)),
          arrayBuffer: () => Promise.resolve(bytes.slice().buffer),
        }),
      list: () => Promise.resolve({ objects: [], truncated: false }),
    } as unknown as R2Bucket;
    const sweepEnv = (over: Partial<Env>) =>
      env({ SOURCES: anyR2, TRUST_PAGES: "public", ...over }, [
        [/./, [{ ...MEETING, ...ITEM, ...snapRow }]],
      ]);
    const routes = (app as unknown as { routes: { method: string; path: string }[] }).routes;
    const paths = [
      ...new Set(
        routes
          .filter((r) => r.method === "GET" || r.method === "ALL")
          .map((r) =>
            r.path
              .replace(/:rowId\b/g, "ps-0001")
              .replace(/:[A-Za-z_]+(\{[^}]*\})?/g, "4")
              .replace(/\*/g, "4"),
          ),
      ),
    ];
    // The fakes do reach raw bytes: the key gets them from both stored-bytes routes.
    for (const path of ["/receipts/snapshot/4", "/admin/agenda-items/snapshot/4"]) {
      expect(paths).toContain(path);
      const keyed = await app.request(path, { headers: AUTH }, sweepEnv({}));
      expect(await keyed.text()).toContain(SECRET);
    }
    // And the sweep renders the public receipts, not only errors.
    const rendered = await app.request("/receipts/evidence/ps-0001", {}, sweepEnv({}));
    expect(rendered.status).toBe(200);
    for (const keys of [TEST_ADMIN_KEY_SHA256, ""]) {
      const e = sweepEnv({ ADMIN_KEY_SHA256: keys });
      const leaks: string[] = [];
      for (const path of paths) {
        for (const method of ["GET", "HEAD"]) {
          const res = await app.request(path, { method }, e);
          const text = await res.text().catch(() => "");
          if (text.includes(SECRET))
            leaks.push(`${method} ${path} ${res.status} keys=${keys !== ""}`);
        }
      }
      expect(leaks).toEqual([]);
    }
  });

  it("gives a public receipt the copy's facts and how to ask, never a bytes link", async () => {
    const row = (pilotJson as unknown as PilotEvidence[]).find(
      (r) => r.copies[0]?.snapshotId !== null && r.copies.length > 0,
    )!;
    const res = await app.request(
      `/receipts/evidence/${row.id}`,
      {},
      pub({}, [
        [/FROM source_snapshots WHERE id IN/, [{ ...snapRow, id: row.copies[0]!.snapshotId }]],
      ]),
    );
    expect(res.status).toBe(200);
    const body = (await res.text()).replace(/\s+/g, " ");
    expect(body).not.toContain("/receipts/snapshot/");
    expect(body).toContain("available to verified researchers on request");
    expect(body).toContain("e".repeat(64));
    expect(body).toContain(`${bytes.length} bytes`);
    expect(body).toContain("2026-12-01T00:00:00Z");
    expect(body).toContain("https://webapi.legistar.com/v1/x/events/1/eventitems");
    for (const path of ["/receipts/meeting/5", "/receipts/agenda-item/3", "/receipts/vote/11"]) {
      const e = pub({}, [
        [/FROM agenda_item_votes v/, [{ ...ITEM, v_id: 11, v_person: "Ann Lee", v_vote: "yes" }]],
        [/FROM (meetings m|agenda_items i)/, [ITEM]],
      ]);
      const page = (await (await app.request(path, {}, e)).text()).replace(/\s+/g, " ");
      expect(page).not.toContain("/receipts/snapshot/");
      expect(page).toContain("verified researchers on request");
    }
  });

  it("gives the admin the bytes links while the pages are closed", async () => {
    const body = await (
      await app.request(
        "/receipts/meeting/5",
        { headers: AUTH },
        env({}, [[/FROM meetings m/, [MEETING]]]),
      )
    ).text();
    expect(body).toContain("Admin only");
    expect(body).toContain('href="/receipts/snapshot/9"');
  });

  it("shows an outcome as the motion's result, also on an item a pilot row cites", async () => {
    const page = async (row: Row, id: number) => {
      const res = await app.request(
        `/receipts/agenda-item/${id}`,
        {},
        pub({}, [[/FROM agenda_items i/, [row]]]),
      );
      return (await res.text()).replace(/\s+/g, " ");
    };
    expect(await page(ITEM, 3)).toContain("The motion passed");
    expect(await page({ ...ITEM, i_action: "denied" }, 3)).toContain(
      "The motion passed, and it was a motion to deny or reject",
    );
    // Our loader's own reading: never a motion's result, never the platform's word.
    const ours = await page(
      { ...ITEM, i_action: "Denied", i_outcome: "failed", i_outcome_raw: "action: Denied" },
      3,
    );
    expect(ours).toContain("The platform gives no motion result. We read the recorded action as");
    expect(ours).not.toContain("(platform:");
    const held = await page({ ...named, i_action: `deny claim of ${SECRET}` }, cited);
    expect(held).toContain("The motion passed, and it was a motion to deny or reject");
    expect(held.includes(SECRET)).toBe(!MASKS);
  });

  // ps-0001 cites agenda item 489155; its platform title names the people the quote removed.
  const ps = (pilotJson as unknown as PilotEvidence[]).find((r) => r.id === "ps-0001")!;
  const cited = ps.agendaItemIds[0]!;
  const named: Row = {
    ...ITEM,
    i_id: cited,
    i_title: `Estate of ${SECRET} v. City and County of Denver`,
    i_matter_file: `21-cv-02160 ${SECRET}`,
    i_action: `approve payment to ${SECRET}`,
    i_outcome_raw: `Paid ${SECRET}`,
    i_section: `Claim of ${SECRET}`,
  };

  it("prints the redacted pilot quote on an agenda item a pilot row cites (names mode)", async () => {
    expect(ps.quote).toContain("[name removed]");
    for (const headers of [{}, AUTH]) {
      const e = pub({ TRUST_PAGES: headers === AUTH ? "closed" : "public" }, [
        [/FROM agenda_items i/, [named]],
        [
          /FROM agenda_item_votes/,
          [{ id: 11, person_name: "Ann Lee", vote: "yes", motion_seq: 0, attribution: "direct" }],
        ],
      ]);
      const res = await app.request(`/receipts/agenda-item/${cited}`, { headers }, e);
      expect(res.status).toBe(200);
      const body = (await res.text()).replace(/\s+/g, " ");
      if (MASKS) {
        expect(body).not.toContain(SECRET);
        expect(body).toContain("Estate of [name removed] v. City and County of Denver");
        expect(body).toContain('href="/receipts/evidence/ps-0001"');
      } else expect(body).toContain(`Estate of ${SECRET} v. City and County of Denver`);
      expect(body).toContain("Ann Lee (yes)");
    }
  });

  it("prints the redacted pilot quote on a vote on a cited item (names mode)", async () => {
    const e = pub({}, [
      [
        /FROM agenda_item_votes v/,
        [{ ...named, v_id: 11, v_person: "Ann Lee", v_vote: "yes", v_motion: `Pay ${SECRET}` }],
      ],
    ]);
    const res = await app.request("/receipts/vote/11", {}, e);
    expect(res.status).toBe(200);
    const body = (await res.text()).replace(/\s+/g, " ");
    if (MASKS) {
      expect(body).not.toContain(SECRET);
      expect(body).toContain("[name removed]");
    } else expect(body).toContain(`Pay ${SECRET}`);
    expect(body).toContain("Ann Lee voted yes");
  });

  it("leaves an agenda item no pilot row cites as it was", async () => {
    const e = pub({}, [
      [/FROM agenda_items i/, [{ ...ITEM, i_title: "Approve the paving contract" }]],
    ]);
    const body = await (await app.request("/receipts/agenda-item/3", {}, e)).text();
    expect(body).toContain("<blockquote>Approve the paving contract</blockquote>");
    expect(body).toContain("approved");
  });
});

describe("pilot-evidence.json", () => {
  it("carries the stored document an energy-siting quote was checked against", () => {
    const es = (
      pilotJson as unknown as {
        id: string;
        copies: { label: string; snapshotId: number | null }[];
      }[]
    ).find((r) => r.id === "es-0001")!;
    expect(es.copies.map((c) => c.label)).toEqual(["platform answer", "source document"]);
    expect(es.copies[1]!.snapshotId).toBe(108123);
  });

  it("has plain words for every check code it carries (add new codes to CHECK_PHRASES)", () => {
    const rows = pilotJson as unknown as { storedCheck: string | null; liveCheck: string | null }[];
    const stored = new Set(rows.flatMap((r) => (r.storedCheck ?? "").split(/\s+/).filter(Boolean)));
    const live = new Set(rows.map((r) => r.liveCheck).filter((c): c is string => c !== null));
    expect([...stored].filter((c) => !(c in CHECK_PHRASES))).toEqual([]);
    expect([...live].filter((c) => !(c in LIVE_CHECK_PHRASES))).toEqual([]);
  });

  // The pilots remove private individuals' names from their evidence files ("[name removed]").
  // A receipt must never show a name the file removed, so every bundled quote is the committed
  // quote exactly, and no other column of the file is copied into the bundle as text.
  describe("keeps the pilots' redactions", () => {
    const research = new URL("../../../../../../docs/research/", import.meta.url);
    const bundled = pilotJson as { id: string; topic: string; quote: string }[];
    const csvRows = (topic: ResearchTopic) =>
      csvRecords(
        readFileSync(
          fileURLToPath(
            new URL(`${RESEARCH_TOPICS[topic].pilot}/${PILOT_EVIDENCE_FILES[topic]}`, research)
              .href,
          ),
          "utf8",
        ),
      );

    it("bundles each quote exactly as committed, redactions included", () => {
      for (const topic of Object.keys(PILOT_EVIDENCE_FILES) as ResearchTopic[]) {
        const committed = new Map(csvRows(topic).map((r) => [r["row_id"], r["quote"]?.trim()]));
        const mine = bundled.filter((r) => r.topic === topic);
        expect(mine.length, topic).toBe(committed.size);
        for (const r of mine) expect(r.quote, r.id).toBe(committed.get(r.id));
        const removed = (q: string | undefined) => (q ?? "").split("[name removed]").length - 1;
        expect(
          mine.reduce((n, r) => n + removed(r.quote), 0),
          topic,
        ).toBe([...committed.values()].reduce((n, q) => n + removed(q), 0));
      }
    });

    // The name lists stay out of the repository (committing them would republish the names).
    // Point PILOT_REDACT_NAMES at one, a name per line, to check the bundle against it.
    const namesFile = process.env["PILOT_REDACT_NAMES"];
    it.skipIf(!namesFile)("contains none of the names on the out-of-repo redaction list", () => {
      const names = readFileSync(namesFile!, "utf8")
        .split("\n")
        .map((n) => n.trim().toLowerCase())
        .filter((n) => n.length >= 4);
      const text = JSON.stringify(pilotJson).toLowerCase();
      expect(names.filter((n) => text.includes(n))).toEqual([]);
    });
  });

  it("matches the CSVs in docs/research (re-run scripts/trust-evidence.mjs)", () => {
    const research = new URL("../../../../../../docs/research/", import.meta.url);
    const rows = buildPilotEvidence((folder, file) => {
      const path = fileURLToPath(new URL(`${folder}/${file}`, research).href);
      return existsSync(path) ? readFileSync(path, "utf8") : null;
    });
    expect(pilotJson).toEqual(JSON.parse(JSON.stringify(rows)));
  });
});

describe("the directory headline on /status (rulings/directory-not-found v2)", () => {
  const answers: [RegExp, Row[]][] = [
    [
      /gov_not_found/,
      [
        {
          n: 1000,
          gov_website: 600,
          gov_none: 100,
          gov_not_found: 50,
          gov_not_searched: 240,
          gov_dissolved: 10,
          pop_website: 900000,
          pop_none: 5000,
          pop_not_found: 1000,
          pop_not_searched: 94000,
        },
      ],
    ],
    [
      /FROM meetings\s+GROUP BY government_id/,
      [{ state: "CO", govs: 310, pop: 700, meetings: 30, web_govs: 300 }],
    ],
  ];

  it("shows answered and its split on one base, counts beside every percentage", async () => {
    const res = await app.request("/status", { headers: AUTH }, env({}, answers));
    expect(res.status).toBe(200);
    const body = (await res.text()).replace(/\s+/g, " ");
    expect(body).toContain(
      "Answered 75.0% (750 of 1,000 governments): with a website 60.0% (600), none (source says so) " +
        "10.0% (100), not found after a standard search 5.0% (50).",
    );
    expect(body).toContain("Answered 90.6% (906,000 of 1,000,000 people)");
    expect(body).toContain("240 governments not yet searched");
    expect(body).toContain("Dissolved or merged since the Census: 1.0% (10).");
    expect(body).toContain("Dissolved or merged since the Census: 10, counted on the base");
    expect(body).toContain("including 10 since dissolved or merged");
    // Later layers: against governments with a website, the all-governments share beside it.
    expect(body).toContain(
      "Found for 300 of the 600 governments with a website (50.0%); 30.0% of all 1,000 governments.",
    );
    expect(body).toContain("600 governments with a website (60.0% of all 1,000)");
    expect(body).not.toContain("governments resolved");
    // One base, stated once in words.
    expect(body).toContain("The directory's base is all 1,000 general-purpose governments");
  });
});

describe("GET /receipts/search/:id", () => {
  const KEY = "sources/website_research/2026-12-01/results.json";
  const RUN: Row = {
    f_id: 7,
    f_ran_at: "2026-12-01T00:00:00.000Z",
    f_searched_at: "2026-11-30T09:00:00.000Z",
    f_version: "standard-search-v1",
    f_queries: 4,
    g_id: "100",
    g_name: "Union <Township>",
    g_state: "OH",
    g_population: 900,
    g_type: "township",
    g_county: "ADAMS",
    g_active: 1,
    website_status: "none_found",
    nf_subject: "100",
    s_id: 5,
    s_source: "website_research",
    s_source_url: "https://claude.ai/code/session_redacted02",
    s_r2_key: KEY,
    s_sha256: "d".repeat(64),
    s_bytes: 10,
    s_fetched_at: "2026-12-01T00:00:00.000Z",
  };
  const file = {
    session: "https://claude.ai/code/session_redacted02",
    source: "ai",
    items: [],
    none: [],
    not_found: [
      { government_id: "999", searched_at: "x", version: "v", queries: [], steps: {} },
      {
        government_id: "100",
        searched_at: "2026-11-30T09:00:00.000Z",
        version: "standard-search-v1",
        queries: ["Union Township OH", "<script>alert(1)</script> clerk"],
        steps: {
          registries: { checked: 3, answered: 1, naming: [], walls: [], gaps: [] },
          parent_pages: {
            checked: 2,
            answered: 2,
            naming: ["https://adams.example/towns"],
            walls: ["https://walled.example/"],
            gaps: ["county sitemap"],
          },
          address_probes: { checked: 12, answered: 0, naming: [], walls: [], gaps: [] },
          web_search: {
            checked: 4,
            answered: 40,
            naming: [],
            walls: [],
            gaps: [],
            note: "STEP NOTE naming Jane Roe",
          },
          hosting_platforms: { checked: 6, answered: 0, naming: [], walls: [], gaps: [] },
        },
        note: "PRIVATE NOTE",
      },
    ],
  };
  const r2 = fakeR2(KEY, new TextEncoder().encode(JSON.stringify(file)));
  const answers: [RegExp, Row[]][] = [[/FROM flow_runs f JOIN governments g/, [RUN]]];

  it("shows the date, the queries and every step, never the session link or the note", async () => {
    const res = await app.request(
      "/receipts/search/7",
      { headers: AUTH },
      env({ SOURCES: r2 }, answers),
    );
    expect(res.status).toBe(200);
    const body = (await res.text()).replace(/\s+/g, " ");
    expect(body).toContain(
      "No official website found for Union &lt;Township&gt;, OH (searched 2026-11-30)",
    );
    expect(body).toContain("standard-search-v1");
    expect(body).toContain("Union Township OH");
    expect(body).toContain("&lt;script&gt;alert(1)&lt;/script&gt; clerk");
    for (const step of [
      "registries",
      "parent_pages",
      "address_probes",
      "web_search",
      "hosting_platforms",
    ])
      expect(body).toContain(`<summary> ${step}:`);
    expect(body).toContain("parent_pages: 2 checked, 2 answered, 1 could not be looked at");
    expect(body).toContain("https://adams.example/towns");
    expect(body).toContain("not found after a standard search");
    expect(body).not.toContain("session_private");
    expect(body).not.toContain("PRIVATE NOTE");
    expect(body).not.toContain("Jane Roe");
    expect(body).toContain("https://walled.example/");
    expect(body).not.toContain("<script>");
  });

  it("still answers when the stored file is missing, saying why", async () => {
    const res = await app.request(
      "/receipts/search/7",
      { headers: AUTH },
      env({ SOURCES: fakeR2("other", new Uint8Array()) }, answers),
    );
    expect(res.status).toBe(200);
    const body = (await res.text()).replace(/\s+/g, " ");
    expect(body).toContain("its stored research file is missing");
    expect(body).toContain("recorded 4 web searches");
    expect(body).not.toContain("session_private");
  });

  it("says when a website has been found since", async () => {
    const res = await app.request(
      "/receipts/search/7",
      { headers: AUTH },
      env({ SOURCES: r2 }, [
        [/FROM flow_runs f JOIN governments g/, [{ ...RUN, website_status: "found" }]],
      ]),
    );
    expect((await res.text()).replace(/\s+/g, " ")).toContain("with a website");
  });

  it("says when the government has been dissolved since", async () => {
    const res = await app.request(
      "/receipts/search/7",
      { headers: AUTH },
      env({ SOURCES: r2 }, [[/FROM flow_runs f JOIN governments g/, [{ ...RUN, g_active: 0 }]]]),
    );
    expect((await res.text()).replace(/\s+/g, " ")).toContain(
      "dissolved or merged since the Census",
    );
  });

  it("404s an unknown run and 400s a bad id, behind the same gate as every receipt", async () => {
    expect((await app.request("/receipts/search/8", { headers: AUTH }, env())).status).toBe(404);
    expect((await app.request("/receipts/search/x", { headers: AUTH }, env())).status).toBe(400);
    expect((await app.request("/receipts/search/7", {}, env({}, answers))).status).toBe(401);
  });
});
