import { describe, expect, it } from "vitest";
import {
  MAX_ROSTER_PAGE_BYTES,
  decodePage,
  ROSTER_PAGES,
  ROSTER_PAGE_SHAPE_STATUSES,
  ROSTER_PAGE_SOURCE,
  RosterPageInputError,
  matchRosterPage,
  nameMatchForm,
  nameOnPage,
  normalizeOfficialName,
  onWebsite,
  parseRosterPagePost,
  rosterPageFor,
  rosterPageText,
  rosterTermSpan,
  shapeRosterPageTerms,
  storeRosterPage,
  verifyOfficials,
  verifyTermOf,
  VERIFYING_TERM_SOURCES,
} from "../index.js";
import { migratedD1, seedGovernments } from "./sqlite-d1.js";

// Green Bay WI: a real registry entry, used as the fixture government.
const GB = "177090";
const GB_PAGE = rosterPageFor(GB)!;

// ── Registry ───────────────────────────────────────────────────────────────────────────────

describe("ROSTER_PAGES (completeness)", () => {
  it("one entry per government, each a well-formed reviewed page", () => {
    const ids = ROSTER_PAGES.map((p) => p.governmentId);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ROSTER_PAGES.length).toBeGreaterThan(0);
    for (const p of ROSTER_PAGES) {
      expect(p.governmentId).toMatch(/^\d{6}$/);
      const u = new URL(p.url);
      expect(u.protocol).toBe("https:");
      expect(u.hash).toBe("");
      expect(p.body.trim()).toBe(p.body);
      expect(p.body.length).toBeGreaterThan(0);
      expect(p.meetingBodies.length).toBeGreaterThan(0);
      expect(new Set(p.meetingBodies).size).toBe(p.meetingBodies.length);
      for (const b of p.meetingBodies) expect(b.trim()).toBe(b);
      expect(p.reviewed).toMatch(/^\d{4}-\d{2}-\d{2}, task /);
    }
  });

  it("rosterPageFor finds an entry, and nothing for an unknown government", () => {
    expect(rosterPageFor(GB)?.meetingBodies).toEqual(["Common Council"]);
    expect(rosterPageFor("000000")).toBeUndefined();
  });

  it("roster pages verify; shape statuses are a closed list", () => {
    expect(VERIFYING_TERM_SOURCES).toContain(ROSTER_PAGE_SOURCE);
    expect(ROSTER_PAGE_SHAPE_STATUSES).toEqual(["shaped", "not_stored", "unreadable"]);
  });
});

describe("onWebsite", () => {
  it("same host, www or not, and subdomains either way", () => {
    expect(onWebsite("https://www.x.gov/a", "https://x.gov/")).toBe(true);
    expect(onWebsite("https://x.gov/a", "https://www.x.gov/")).toBe(true);
    expect(onWebsite("https://citycouncil.columbiasc.gov/", "https://columbiasc.gov/")).toBe(true);
    expect(
      onWebsite("https://springfield-ma.gov/cos/x", "https://www.springfield-ma.gov/cos/"),
    ).toBe(true);
  });

  it("refuses another site, a lookalike suffix, and non-web schemes", () => {
    expect(onWebsite("https://evil.example/x.gov", "https://x.gov/")).toBe(false);
    expect(onWebsite("https://notx.gov/", "https://x.gov/")).toBe(false);
    expect(onWebsite("ftp://x.gov/", "https://x.gov/")).toBe(false);
    expect(onWebsite("not a url", "https://x.gov/")).toBe(false);
    // Never a parent domain of the website.
    expect(onWebsite("https://ca.gov/x", "https://www.sanramon.ca.gov/")).toBe(false);
    expect(onWebsite("https://mi.us/x", "https://co.muskegon.mi.us/")).toBe(false);
  });
});

// ── Page text and names ────────────────────────────────────────────────────────────────────

describe("rosterPageText", () => {
  it("keeps visible words and image alt text, drops scripts, styles, comments and tags", () => {
    const t = rosterPageText(
      `<html><head><style>.a{}</style><script>var x = "Hidden Person";</script></head>
       <body><!-- Old Member --><h2>Council&nbsp;Member <b>Jane</b> Doe</h2>
       <img src="a.jpg" alt="Photo of Ron Antonneau"><p>District&#160;3 &amp; O&rsquo;Brien</p>
       <svg><title>Icon Person</title></svg></body></html>`,
    );
    expect(t).toContain(" council member jane doe ");
    expect(t).toContain(" photo of ron antonneau ");
    expect(t).toContain(" district 3 o'brien ");
    expect(t).not.toContain("hidden");
    expect(t).not.toContain("old member");
    expect(t).not.toContain("icon person");
  });

  it("decodes numeric and named entities, keeps diacritics, and is NFC", () => {
    const t = rosterPageText("Jos&eacute; N&#250;&#x00F1;ez and José Ruiz");
    expect(t).toContain(" josé núñez ");
    expect(t).toContain(" josé ruiz ");
    expect(rosterPageText("")).toBe(" ");
  });
});

describe("rosterPageText: entry boundaries and linear time", () => {
  it("never joins two list entries, cells or paragraphs into one name", () => {
    const list = rosterPageText("<ul><li>Mary Smith</li><li>John Lee</li></ul>");
    expect(nameOnPage(list, "john smith")).toBe(false); // "Smith" + "John" across entries
    expect(nameOnPage(list, "mary smith")).toBe(true);
    const initial = rosterPageText("<td>Council Jane</td><td>A Doe</td>");
    expect(nameOnPage(initial, "jane doe")).toBe(false);
    const para = rosterPageText("<p>Ward 2: Mary</p><p>Smith Park opens</p>");
    expect(nameOnPage(para, "mary smith")).toBe(false);
    const br = rosterPageText("Doe<br>Jane");
    expect(nameOnPage(br, "jane doe")).toBe(false);
  });

  it("joins words across inline tags only", () => {
    const t = rosterPageText(
      '<p>Council Member <span class="first">Jane</span> <b>Doe</b></p><a href="/x">Tim <em>Lee</em></a>',
    );
    expect(nameOnPage(t, "jane doe")).toBe(true);
    expect(nameOnPage(t, "tim lee")).toBe(true);
  });

  it("an unclosed comment, tag or hidden element ends the text; a self-closed one does not", () => {
    expect(rosterPageText("Jane Doe <!-- Tim Lee")).toBe(" jane doe ");
    expect(rosterPageText("Jane Doe <script>Tim Lee")).toBe(" jane doe ");
    expect(rosterPageText("Jane Doe <a href='x' Tim Lee")).toBe(" jane doe ");
    expect(nameOnPage(rosterPageText("<svg/>Jane Doe"), "jane doe")).toBe(true);
    expect(rosterPageText("<SCRIPT>x</SCRIPT >Jane Doe")).toContain(" jane doe ");
  });

  it("reads past a <head> with no end tag and does not take </header> for </head>", () => {
    expect(rosterPageText("<head><title>t</title><body><p>Jane Doe</p>")).toContain(" jane doe ");
    expect(
      rosterPageText("<head><title>t</title></head><header>Nav</header><p>Jane Doe</p>"),
    ).toContain(" jane doe ");
    expect(rosterPageText("<title>Tim Lee</titles><p>x</p></title>Jane Doe")).not.toContain("x");
  });

  it("finds end tags in place: a character that lengthens when lowercased shifts nothing", () => {
    const t = rosterPageText(`${"İ".repeat(12)}<script>x</script>Jane Doe<p>Tim Lee</p>`);
    expect(nameOnPage(t, "jane doe")).toBe(true);
    expect(t).not.toContain(" x ");
  });

  it("an open script with an unquoted src ending in / stays hidden; <!--> is an empty comment", () => {
    expect(rosterPageText("<script src=/a/>var x = 'Tim Lee';</script><p>Jane Doe</p>")).toBe(
      " | jane doe | ",
    );
    expect(rosterPageText("<!-->Jane Doe<!-- c -->")).toContain(" jane doe ");
    expect(rosterPageText("<!--->Jane Doe")).toContain(" jane doe ");
  });

  it("stays linear on hostile pages (thousands of unclosed comments, tags and scripts)", () => {
    const n = 150_000;
    for (const html of [
      "<!--".repeat(n) + "x".repeat(200_000),
      "a <".repeat(n),
      "<script>".repeat(n),
      "<img alt='".repeat(n),
      "<p".repeat(n) + ">",
      // Closed tags, then long runs that reach the name-form step.
      "<p>a" + "-".repeat(300_000) + "b</p>" + "<p>x'</p>".repeat(n / 10),
      "a" + "'".repeat(300_000) + "b",
      "<img " + "alt='".repeat(n) + ">",
      "<div>" + "</scrip".repeat(n) + "<script>" + "</scrip".repeat(n),
    ]) {
      const t0 = Date.now();
      rosterPageText(html);
      expect(Date.now() - t0, html.slice(0, 12)).toBeLessThan(1_500);
    }
  });
});

describe("nameOnPage", () => {
  const page = rosterPageText(
    `<li>Mayor Eric Genrich</li><li>Alder Jennifer Grant, District 4</li>
     <li>Stanley T. Grot, Clerk</li><li>Casali, Lisa - Trustee</li>
     <li>Ronnie Harvey Jr., District A</li><li>Monique Williams-Johns</li><li>Tim O’Brien</li>`,
  );
  it("matches the full name as whole words", () => {
    expect(nameOnPage(page, "eric genrich")).toBe(true);
    expect(nameOnPage(page, "jennifer grant")).toBe(true);
    expect(nameOnPage(page, "monique williams-johns")).toBe(true);
    expect(nameOnPage(page, "tim o'brien")).toBe(true);
    expect(nameOnPage(page, "ronnie harvey jr")).toBe(true);
  });

  it("allows one middle initial the vote name left out, and directory order", () => {
    expect(nameOnPage(page, "stanley grot")).toBe(true);
    expect(nameOnPage(page, "lisa casali")).toBe(true);
  });

  it("never matches part of a word, another first name, or a single word", () => {
    expect(nameOnPage(page, "eric genric")).toBe(false);
    expect(nameOnPage(page, "ric genrich")).toBe(false);
    expect(nameOnPage(page, "rick genrich")).toBe(false);
    expect(nameOnPage(page, "genrich")).toBe(false);
    expect(nameOnPage(page, "monique williams")).toBe(false); // the hyphenated name is another
    expect(nameOnPage(page, "ronnie harvey sr")).toBe(false); // suffixes keep people apart
    expect(nameOnPage(page, "")).toBe(false);
  });

  it("treats regex characters in a name as text", () => {
    expect(nameOnPage(nameMatchForm("a (b) c+ d"), "a (b) c+ d")).toBe(true);
    expect(nameOnPage(page, "e.* genrich")).toBe(false);
  });
});

describe("matchRosterPage", () => {
  it("lists full names it finds; skips surname-only and initials-only names", () => {
    const page = rosterPageText("<p>Jane Doe</p><p>Commissioner Smith</p><p>J. R. Roe</p>");
    const m = matchRosterPage(page, [
      { id: 1, nameKey: normalizeOfficialName("Jane Doe").key, displayName: "Jane Doe" },
      { id: 2, nameKey: "smith", displayName: "Smith" },
      { id: 3, nameKey: "j r roe", displayName: "J. R. Roe" },
      { id: 4, nameKey: "mark bone", displayName: "Mark Bone" },
    ]);
    expect(m.listed.map((o) => o.id)).toEqual([1]);
    expect(m.skipped).toBe(2);
  });
});

// ── Store and shape (real SQLite with the migrations) ──────────────────────────────────────

function memBucket() {
  const raw = new Map<string, { bytes: Uint8Array; contentType: string }>();
  /** Stored objects as UTF-8 text, for assertions. */
  const objects = {
    get: (key: string) => {
      const o = raw.get(key);
      return o && new TextDecoder().decode(o.bytes);
    },
    delete: (key: string) => raw.delete(key),
    get size() {
      return raw.size;
    },
  };
  return {
    raw,
    objects,
    r2: {
      get: (key: string) => {
        const o = raw.get(key);
        return Promise.resolve(
          o === undefined
            ? null
            : {
                httpMetadata: { contentType: o.contentType },
                arrayBuffer: () => Promise.resolve(o.bytes.slice().buffer),
              },
        );
      },
      head: (key: string) => Promise.resolve(raw.has(key) ? {} : null),
      put: (key: string, data: ArrayBuffer, opts?: { httpMetadata?: { contentType?: string } }) => {
        raw.set(key, {
          bytes: new Uint8Array(data.slice(0)),
          contentType: opts?.httpMetadata?.contentType ?? "",
        });
        return Promise.resolve({});
      },
    } as unknown as R2Bucket,
  };
}

const b64 = (text: string) => Buffer.from(text, "utf8").toString("base64");

const PAGE = `<h1>Common Council</h1><ul><li>Mayor Eric Genrich</li>
  <li>District 4 - Jennifer Grant</li><li>District 7 - Jim Ridderbush</li></ul>`;

async function seeded(website: string | null = "https://www.greenbaywi.gov/") {
  const { db, sqlite } = await migratedD1();
  seedGovernments(sqlite, [{ id: GB, name: "City of Green Bay", status: "found" }]);
  const run = (sql: string, ...p: unknown[]) => sqlite.prepare(sql).all(...p);
  if (website)
    run(`UPDATE government_websites SET website_url = ? WHERE government_id = ?`, website, GB);
  const official = (id: number, name: string, status = "observed") =>
    run(
      `INSERT INTO officials (id, government_id, display_name, name_key, status, created_at,
                              updated_at)
       VALUES (?, ?, ?, ?, ?, 'x', 'x')`,
      id,
      GB,
      name,
      normalizeOfficialName(name).key,
      status,
    );
  return { db, sqlite, run, official };
}

const post = (over: Record<string, unknown> = {}) => ({
  government_id: GB,
  url: GB_PAGE.url,
  content_type: "text/html; charset=utf-8",
  body_base64: b64(PAGE),
  ...over,
});

describe("decodePage", () => {
  const cp1252 = Uint8Array.from([...Buffer.from("<p>Jos", "latin1"), 0xe9, 0x20, 0x4c]); // José L
  it("uses the Content-Type charset, else a <meta> charset, else UTF-8", () => {
    expect(decodePage(cp1252, "text/html; charset=windows-1252")).toBe("<p>José L");
    const meta = Uint8Array.from([
      ...Buffer.from('<meta charset="windows-1252">', "latin1"),
      ...cp1252,
    ]);
    expect(decodePage(meta, "text/html")).toContain("José L");
    expect(decodePage(Buffer.from("<p>José</p>"), undefined)).toBe("<p>José</p>");
    expect(decodePage(cp1252, "text/html; charset=no-such-charset")).toContain("Jos\uFFFD");
  });

  it("a byte-order mark wins over a header that disagrees", () => {
    const bom = Uint8Array.from([0xef, 0xbb, 0xbf, ...Buffer.from("José")]);
    expect(decodePage(bom, "text/html; charset=windows-1252")).toBe("José");
  });
});

describe("parseRosterPagePost", () => {
  it("accepts the reviewed URL of a registered government", () => {
    expect(parseRosterPagePost(post())).toMatchObject({ governmentId: GB, url: GB_PAGE.url });
  });

  it("refuses an unregistered government, another URL, a missing body, a non-object", () => {
    const err = (b: unknown) => {
      try {
        parseRosterPagePost(b);
      } catch (e) {
        expect(e).toBeInstanceOf(RosterPageInputError);
        return (e as RosterPageInputError).status;
      }
      throw new Error("accepted");
    };
    expect(err(post({ government_id: "999999" }))).toBe(404);
    expect(err(post({ url: `${GB_PAGE.url}?x=1` }))).toBe(400);
    expect(err(post({ body_base64: "" }))).toBe(400);
    expect(err(post({ body_base64: "not base64!" }))).toBe(400);
    expect(err(post({ body: PAGE, body_base64: undefined }))).toBe(400);
    expect(err(post({ government_id: "../x" }))).toBe(400);
    expect(err([])).toBe(400);
    expect(err(null)).toBe(400);
  });
});

describe("storeRosterPage", () => {
  it("stores every fetch raw in R2 and source_snapshots, an unchanged page too, never overwriting", async () => {
    const s = await seeded();
    const b = memBucket();
    const now = new Date("2026-12-03T22:00:00Z");
    const a = await storeRosterPage(s.db, b.r2, parseRosterPagePost(post()), now);
    expect(a.duplicate).toBe(false);
    expect(b.objects.get(a.r2Key)).toBe(PAGE);
    expect(a.r2Key).toBe(`sources/roster_page/2026-12-03/${GB}-220000.html`);
    expect(
      s.run(
        `SELECT source, source_url, fetched_at FROM source_snapshots WHERE id = ?`,
        a.snapshotId,
      ),
    ).toEqual([{ source: "roster_page", source_url: GB_PAGE.url, fetched_at: now.toISOString() }]);
    // The same bytes again (the same second, even): a new snapshot with its own date and key.
    const again = await storeRosterPage(s.db, b.r2, parseRosterPagePost(post()), now);
    expect(again.duplicate).toBe(true);
    expect(again.snapshotId).not.toBe(a.snapshotId);
    expect(again.r2Key).not.toBe(a.r2Key);
    const third = await storeRosterPage(s.db, b.r2, parseRosterPagePost(post()), now);
    expect(new Set([a.r2Key, again.r2Key, third.r2Key]).size).toBe(3);
    // Changed bytes the same second: a new object beside the first, never an overwrite.
    const c = await storeRosterPage(
      s.db,
      b.r2,
      parseRosterPagePost(post({ body_base64: b64(`${PAGE} `) })),
      now,
    );
    expect(c.duplicate).toBe(false);
    expect(c.r2Key).not.toBe(a.r2Key);
    expect(b.objects.get(a.r2Key)).toBe(PAGE);
  });

  it("refuses a government with no accepted website, a page off its site, and an oversize page", async () => {
    const none = await seeded(null);
    await expect(
      storeRosterPage(none.db, memBucket().r2, parseRosterPagePost(post())),
    ).rejects.toMatchObject({ status: 404 });
    const other = await seeded("https://www.example.org/");
    await expect(
      storeRosterPage(other.db, memBucket().r2, parseRosterPagePost(post())),
    ).rejects.toThrow(/is not on/);
    const s = await seeded();
    const big = b64("x".repeat(MAX_ROSTER_PAGE_BYTES + 1));
    await expect(
      storeRosterPage(s.db, memBucket().r2, parseRosterPagePost(post({ body_base64: big }))),
    ).rejects.toMatchObject({ status: 413 });
  });

  it("keeps the bytes as sent (a windows-1252 page), and shaping reads them in that charset", async () => {
    const s = await seeded();
    const b = memBucket();
    s.official(1, "José Núñez");
    // "<p>José Núñez</p>" in windows-1252: é = 0xE9, ú = 0xFA, ñ = 0xF1; not valid UTF-8.
    const bytes = Uint8Array.from([
      ...Buffer.from("<p>Jos", "latin1"),
      0xe9,
      ...Buffer.from(" N", "latin1"),
      0xfa,
      0xf1,
      ...Buffer.from("ez</p>", "latin1"),
    ]);
    const st = await storeRosterPage(
      s.db,
      b.r2,
      parseRosterPagePost(
        post({
          content_type: "text/html; charset=windows-1252",
          body_base64: Buffer.from(bytes).toString("base64"),
        }),
      ),
    );
    expect([...b.raw.get(st.r2Key)!.bytes]).toEqual([...bytes]);
    expect(st.bytes).toBe(bytes.byteLength);
    const out = await shapeRosterPageTerms(s.db, b.r2, GB);
    expect(out.listedNames).toEqual(["José Núñez"]);
  });
});

describe("shapeRosterPageTerms", () => {
  it("not_stored before any page; unknown government refused", async () => {
    const s = await seeded();
    const out = await shapeRosterPageTerms(s.db, memBucket().r2, GB);
    expect(out.status).toBe("not_stored");
    await expect(shapeRosterPageTerms(s.db, memBucket().r2, "999999")).rejects.toMatchObject({
      status: 404,
    });
  });

  it("dry run counts and writes nothing; a write adds one governing term per listed official", async () => {
    const s = await seeded();
    const b = memBucket();
    s.official(1, "Eric Genrich");
    s.official(2, "Jennifer Grant");
    s.official(3, "Planning Person"); // voted, not on the page
    s.official(4, "Grant"); // surname only: never matched
    s.official(5, "Jim Ridderbush", "retired"); // retired: never judged
    const st = await storeRosterPage(s.db, b.r2, parseRosterPagePost(post()));

    const dry = await shapeRosterPageTerms(s.db, b.r2, GB);
    expect(dry).toMatchObject({
      status: "shaped",
      dryRun: true,
      snapshotId: st.snapshotId,
      officials: 4,
      listed: 2,
      skipped: 1,
      termsInserted: 2,
    });
    expect(dry.listedNames).toEqual(["Eric Genrich", "Jennifer Grant"]);
    expect(s.run(`SELECT count(*) n FROM official_terms`)).toEqual([{ n: 0 }]);

    const real = await shapeRosterPageTerms(s.db, b.r2, GB, { dryRun: false });
    expect(real.termsInserted).toBe(2);
    expect(
      s.run(
        `SELECT official_id, body, body_kind, source, source_url, snapshot_id, start_date, end_date,
                office_title FROM official_terms ORDER BY official_id`,
      ),
    ).toEqual(
      [1, 2].map((id) => ({
        official_id: id,
        body: GB_PAGE.body,
        body_kind: "governing",
        source: "roster_page",
        source_url: GB_PAGE.url,
        snapshot_id: st.snapshotId,
        start_date: null,
        end_date: null,
        office_title: null,
      })),
    );
    expect(s.run(`SELECT count(*) n FROM officials`)).toEqual([{ n: 5 }]); // none created

    // A re-run changes nothing; a newer page moves listed terms to it and keeps the rest as they were.
    const again = await shapeRosterPageTerms(s.db, b.r2, GB, { dryRun: false });
    expect(again).toMatchObject({ termsInserted: 0, termsUpdated: 0, termsUnchanged: 2 });
    const newer = await storeRosterPage(
      s.db,
      b.r2,
      parseRosterPagePost(post({ body_base64: b64("<p>Eric Genrich</p>") })),
      new Date("2027-01-10T00:00:00Z"),
    );
    const moved = await shapeRosterPageTerms(s.db, b.r2, GB, { dryRun: false });
    expect(moved).toMatchObject({ listed: 1, termsUpdated: 1, termsInserted: 0 });
    expect(
      s.run(`SELECT official_id, snapshot_id FROM official_terms ORDER BY official_id`),
    ).toEqual([
      { official_id: 1, snapshot_id: newer.snapshotId },
      { official_id: 2, snapshot_id: st.snapshotId },
    ]);
  });

  it("unreadable when the stored object is missing from R2", async () => {
    const s = await seeded();
    const b = memBucket();
    const st = await storeRosterPage(s.db, b.r2, parseRosterPagePost(post()));
    b.objects.delete(st.r2Key);
    expect((await shapeRosterPageTerms(s.db, b.r2, GB)).status).toBe("unreadable");
  });
});

// ── Verify ─────────────────────────────────────────────────────────────────────────────────

describe("rosterTermSpan", () => {
  it("from the first vote in the body to the page's date", () => {
    expect(rosterTermSpan("2026-01-20", "2026-12-03T22:00:00Z")).toEqual({
      startDate: "2026-01-20",
      endDate: "2026-12-03",
    });
    expect(rosterTermSpan("2026-12-03", "2026-12-03T22:00:00Z").startDate).toBe("2026-12-03");
  });

  it("covers nothing with no vote in the body, a vote after the page, or an unreadable date", () => {
    for (const first of [null, "2026-12-04", "12/01/2026"]) {
      expect(rosterTermSpan(first, "2026-12-03T22:00:00Z")).toEqual({
        startDate: null,
        endDate: "2026-12-03",
      });
    }
  });
});

describe("verifyTermOf", () => {
  const t = {
    id: 9,
    government_id: GB,
    source: "roster_page",
    start_date: null,
    end_date: null,
    fetched_at: "2026-12-03T22:00:00Z",
  };
  it("reads a roster term through the registry's meeting bodies", () => {
    const first = new Map([
      ["Common Council", "2026-02-03"],
      ["Finance Committee", "2026-01-12"],
    ]);
    expect(verifyTermOf(t, first)).toEqual({
      id: 9,
      startDate: "2026-02-03",
      endDate: "2026-12-03",
    });
  });

  it("meeting labels match exactly: another casing is another body (conservative)", () => {
    const first = new Map([["common council", "2026-02-03"]]);
    expect(verifyTermOf(t, first).startDate).toBeNull();
  });

  it("covers nothing without a registry entry, a snapshot date, or a vote in the body", () => {
    const first = new Map([["Common Council", "2026-02-03"]]);
    expect(verifyTermOf({ ...t, government_id: "999999" }, first).startDate).toBeNull();
    expect(verifyTermOf({ ...t, fetched_at: null }, first).startDate).toBeNull();
    expect(verifyTermOf(t, new Map([["Finance Committee", "2026-01-12"]])).startDate).toBeNull();
    expect(verifyTermOf(t, undefined).startDate).toBeNull();
  });

  it("an office-record term keeps its stated dates", () => {
    expect(
      verifyTermOf(
        { ...t, source: "legistar_officerecords", start_date: "2024-01-01", end_date: null },
        undefined,
      ),
    ).toEqual({ id: 9, startDate: "2024-01-01", endDate: null });
  });
});

describe("verifyOfficials with roster pages", () => {
  async function world() {
    const s = await seeded();
    const b = memBucket();
    s.run(
      `INSERT INTO website_candidates (id, government_id, url, source, found_at, verdict)
       VALUES (1, ?, 'https://www.greenbaywi.gov/', 'manual', '2026-10-01', 'accepted')`,
      GB,
    );
    s.run(
      `INSERT INTO meeting_sources (id, government_id, website_candidate_id, platform, tenant,
                                    portal_url, created_at)
       VALUES (1, ?, 1, 'civicclerk', 'greenbaywi', 'https://p.example/', '2026-11-01')`,
      GB,
    );
    s.run(
      `INSERT INTO source_snapshots (id, source, source_url, r2_key, sha256, bytes, fetched_at)
       VALUES (50, 'agenda_items_civicclerk', 'u', 'k50', 's', 1, '2026-11-03')`,
    );
    let n = 0;
    const vote = (date: string, body: string, names: string[]) => {
      n++;
      s.run(
        `INSERT INTO meetings (id, meeting_source_id, government_id, platform, vendor_event_id,
                               body, meeting_date, snapshot_id, first_seen_at, updated_at)
         VALUES (?, 1, ?, 'civicclerk', ?, ?, ?, 50, 'x', 'x')`,
        n,
        GB,
        `e${n}`,
        body,
        date,
      );
      s.run(
        `INSERT INTO agenda_items (id, meeting_id, government_id, platform, vendor_item_id, title,
                                   snapshot_id, first_seen_at, updated_at)
         VALUES (?, ?, ?, 'civicclerk', ?, 'Item', 50, 'x', 'x')`,
        n,
        n,
        GB,
        `i${n}`,
      );
      for (const name of names) {
        s.run(
          `INSERT INTO agenda_item_votes (agenda_item_id, person_name, vote, snapshot_id, updated_at)
           VALUES (?, ?, 'yes', 50, 'x')`,
          n,
          name,
        );
      }
    };
    const link = (id: number, name: string) => {
      s.official(id, name);
      s.run(
        `INSERT INTO official_vote_names (government_id, platform, tenant, person_name, official_id,
                                          match_rule, updated_at)
         VALUES (?, 'civicclerk', 'greenbaywi', ?, ?, 'exact_name', 'x')`,
        GB,
        name,
        id,
      );
    };
    // Grant: council votes from Feb, a committee vote after: verified.
    link(1, "Jennifer Grant");
    // Genrich: a committee vote in January, before his first council vote: vote_before_term.
    link(2, "Eric Genrich");
    // Ridderbush: on the page, but votes only on a committee: no term covers anything.
    link(3, "Jim Ridderbush");
    // Pat Plan: votes on the council but is not on the page: no governing term.
    link(4, "Pat Plan");
    vote("2026-01-12", "Finance Committee", ["Eric Genrich"]);
    vote("2026-02-03", "Common Council", ["Jennifer Grant", "Eric Genrich", "Pat Plan"]);
    vote("2026-03-09", "Finance Committee", ["Jennifer Grant", "Jim Ridderbush"]);
    vote("2026-11-17", "Common Council", ["Jennifer Grant", "Eric Genrich"]);
    await storeRosterPage(
      s.db,
      b.r2,
      parseRosterPagePost(post()),
      new Date("2026-12-03T22:00:00Z"),
    );
    await shapeRosterPageTerms(s.db, b.r2, GB, { dryRun: false });
    return { s, b, vote };
  }

  it("verifies only votes between the first vote in the body and the page's date", async () => {
    const { s } = await world();
    const out = await verifyOfficials(s.db, {
      dryRun: false,
      now: new Date("2026-12-04T00:00:00Z"),
    });
    expect(out.byOutcome).toMatchObject({
      verified: 1,
      vote_before_term: 1,
      no_governing_term: 2,
    });
    expect(out.verifiedOpenEnded).toBe(0);
    expect(s.run(`SELECT id, status FROM officials ORDER BY id`)).toEqual([
      { id: 1, status: "verified" },
      { id: 2, status: "observed" },
      { id: 3, status: "observed" },
      { id: 4, status: "observed" },
    ]);
    expect(s.run(`SELECT official_id FROM official_terms WHERE verified_at IS NOT NULL`)).toEqual([
      { official_id: 1 },
    ]);
  });

  it("a vote after the page's date un-verifies until the page is fetched again", async () => {
    const { s, b, vote } = await world();
    await verifyOfficials(s.db, { dryRun: false });
    vote("2026-12-15", "Common Council", ["Jennifer Grant"]);
    const later = await verifyOfficials(s.db, { dryRun: false });
    expect(later).toMatchObject({ unverified: 1, termsCleared: 1 });
    expect(later.byOutcome.vote_after_term).toBe(1);
    // The page has not changed: the re-fetch alone moves the date the term covers up to.
    await storeRosterPage(
      s.db,
      b.r2,
      parseRosterPagePost(post()),
      new Date("2026-12-20T00:00:00Z"),
    );
    await shapeRosterPageTerms(s.db, b.r2, GB, { dryRun: false });
    expect((await verifyOfficials(s.db, { dryRun: false })).newlyVerified).toBe(1);
  });
});
