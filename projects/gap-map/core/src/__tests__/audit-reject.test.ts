// An audit verdict (a person or a stronger model read the page and found it is not the
// government's website) must stick: the website is withdrawn and no check overturns it.
import { describe, it, expect } from "vitest";
import {
  AUDIT_PREFIX,
  acceptOnSource,
  recordExternalPages,
  rejectCandidates,
  verifyWebsiteCandidates,
} from "../website-verify.js";
import { migratedD1, seedGovernments } from "./sqlite-d1.js";
import { noSleep } from "./polite-test.js";

const NOW = new Date("2026-10-14T12:00:00Z");
const CURRENT = "2026-12-23T03:00:00Z";
const bucket = { put: () => Promise.resolve(null) } as unknown as R2Bucket;
const HOME = `<html><head><title>Scott Township, Ohio</title></head><body>Scott Township trustees agenda minutes clerk Ohio</body></html>`;

async function setup() {
  const { db, sqlite } = await migratedD1();
  seedGovernments(sqlite, [
    { id: "1", name: "TOWNSHIP OF SCOTT", state: "OH", county: "MARION" },
    { id: "2", name: "TOWNSHIP OF TULLY", state: "OH", county: "MARION" },
  ]);
  sqlite.exec(`
    INSERT INTO website_candidates (id, government_id, url, source, found_at, verdict, reasons) VALUES
      (10, '1', 'https://www.county.example/townships/scott.php', 'directory', '2026-10-01', 'accepted',
       '["directory_listed","name_not_found","title_names_other_government","via:worker"]'),
      (11, '1', 'https://scotttownship.example/', 'census', '2026-10-01', 'pending', NULL),
      (20, '2', 'https://tully.example/', 'census', '2026-10-01', 'accepted', '["title_phrase","via:worker"]');
    INSERT INTO government_websites (government_id, website_url, status, candidate_id, updated_at) VALUES
      ('1', 'https://www.county.example/townships/scott.php', 'found', 10, '2026-10-02'),
      ('2', 'https://tully.example/', 'found', 20, '2026-10-02');
  `);
  return { db, sqlite };
}

describe("rejectCandidates (real SQL)", () => {
  it("rejects with the audit reason, withdraws the website and logs it", async () => {
    const { db, sqlite } = await setup();
    const s = await rejectCandidates(db, [10], "contact_card", NOW);
    expect(s).toEqual({
      rejected: 1,
      websitesWithdrawn: 1,
      websitesPromoted: 0,
      alternatesRechecked: 0,
      skipped: [],
    });
    const c = sqlite.prepare("SELECT verdict, reasons FROM website_candidates WHERE id = 10").get();
    expect(c).toMatchObject({ verdict: "rejected" });
    expect(JSON.parse(String(c!.reasons))).toEqual([
      `${AUDIT_PREFIX}contact_card`,
      "directory_listed",
      "name_not_found",
      "title_names_other_government",
      "via:worker",
    ]);
    const w = sqlite
      .prepare(
        "SELECT status, website_url, candidate_id FROM government_websites WHERE government_id = '1'",
      )
      .get();
    expect(w).toMatchObject({ website_url: null, candidate_id: null });
    expect(w!.status).not.toBe("found");
    const run = sqlite
      .prepare("SELECT status, method, failure_reason, note FROM flow_runs WHERE subject_id = '1'")
      .get();
    expect(run).toEqual({
      status: "audit_rejected",
      method: "admin",
      failure_reason: "audit:contact_card",
      note: "https://www.county.example/townships/scott.php",
    });
  });

  it("leaves the government's other candidates and other governments alone", async () => {
    const { db, sqlite } = await setup();
    await rejectCandidates(db, [10], "contact_card", NOW);
    expect(sqlite.prepare("SELECT verdict FROM website_candidates WHERE id = 11").get()).toEqual({
      verdict: "pending",
    });
    expect(
      sqlite.prepare("SELECT status FROM government_websites WHERE government_id = '2'").get(),
    ).toEqual({ status: "found" });
  });

  it("rejects a candidate that is not the current website without touching the website", async () => {
    const { db, sqlite } = await setup();
    const s = await rejectCandidates(db, [11], "wrong_county", NOW);
    expect(s).toMatchObject({ rejected: 1, websitesWithdrawn: 0 });
    expect(
      sqlite.prepare("SELECT status FROM government_websites WHERE government_id = '1'").get(),
    ).toEqual({ status: "found" });
  });

  it("skips unknown and already audit-rejected candidates, and a bad slug", async () => {
    const { db } = await setup();
    await rejectCandidates(db, [10], "contact_card", NOW);
    const again = await rejectCandidates(db, [10, 999], "contact_card", NOW);
    expect(again.skipped).toEqual([
      { id: 10, reason: "already_audit_rejected" },
      { id: 999, reason: "unknown_candidate" },
    ]);
    await expect(rejectCandidates(db, [11], "Has Spaces", NOW)).rejects.toThrow(/reason/);
  });
});

describe("no check overturns an audit rejection (real SQL)", () => {
  const page = () =>
    Promise.resolve(new Response(HOME, { status: 200, headers: { "content-type": "text/html" } }));
  const fetched = () => {
    const urls: string[] = [];
    const fn = ((input: RequestInfo | URL) => {
      urls.push(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      return page();
    }) as typeof fetch;
    return { fn, urls };
  };

  it("is not claimed by an explicit re-verify", async () => {
    const { db } = await setup();
    await rejectCandidates(db, [10], "contact_card", NOW);
    const { fn, urls } = fetched();
    const s = await verifyWebsiteCandidates(db, bucket, {
      limit: 5,
      candidateIds: [10],
      fetchImpl: fn,
      sleep: noSleep,
      now: () => NOW,
    });
    expect(s.checked).toBe(0);
    expect(urls).toEqual([]);
  });

  it("is not claimed by the maintenance re-check of old rejections", async () => {
    const { db, sqlite } = await setup();
    await rejectCandidates(db, [10], "contact_card", NOW);
    sqlite.exec("UPDATE website_candidates SET verified_at = '2025-01-01T00:00:00Z' WHERE id = 10");
    sqlite.exec("UPDATE website_candidates SET verdict = 'accepted' WHERE id = 11");
    const { fn } = fetched();
    await verifyWebsiteCandidates(db, bucket, {
      limit: 5,
      recheckStale: true,
      fetchImpl: fn,
      sleep: noSleep,
      now: () => new Date("2027-06-01T00:00:00Z"),
    });
    expect(sqlite.prepare("SELECT verdict FROM website_candidates WHERE id = 10").get()).toEqual({
      verdict: "rejected",
    });
  });

  it("rejects a new candidate on the same site under another spelling without fetching it", async () => {
    const { db, sqlite } = await setup();
    await rejectCandidates(db, [10], "contact_card", NOW);
    sqlite.exec(`INSERT INTO website_candidates (id, government_id, url, source, found_at, verdict)
                 VALUES (12, '1', 'http://county.example/townships/scott.php/', 'ai', '2026-10-14', 'pending')`);
    sqlite.exec("UPDATE website_candidates SET verdict = 'rejected' WHERE id = 11");
    const { fn, urls } = fetched();
    const s = await verifyWebsiteCandidates(db, bucket, {
      limit: 5,
      fetchImpl: fn,
      sleep: noSleep,
      now: () => NOW,
    });
    expect(s.checked).toBe(1);
    expect(urls).toEqual([]);
    const c = sqlite.prepare("SELECT verdict, reasons FROM website_candidates WHERE id = 12").get();
    expect(c!.verdict).toBe("rejected");
    expect((JSON.parse(String(c!.reasons)) as string[])[0]).toBe(`${AUDIT_PREFIX}same_site_as:10`);
    expect(
      sqlite.prepare("SELECT status FROM government_websites WHERE government_id = '1'").get(),
    ).not.toEqual({ status: "found" });
  });

  it("is ignored by the external checker's report", async () => {
    const { db, sqlite } = await setup();
    await rejectCandidates(db, [10], "contact_card", NOW);
    const s = await recordExternalPages(
      db,
      bucket,
      [
        {
          candidateId: 10,
          page: {
            status: 200,
            finalUrl: "https://www.county.example/x",
            contentType: "text/html",
            body: HOME,
          },
        },
      ],
      "container",
      () => NOW,
    );
    expect(s.checked).toBe(0);
    expect(sqlite.prepare("SELECT verdict FROM website_candidates WHERE id = 10").get()).toEqual({
      verdict: "rejected",
    });
  });
});

describe("a listing cannot vouch for a page that never says the government's name", () => {
  const inconclusive = (reasons: string[]) => ({
    verdict: "inconclusive" as const,
    score: 0.3,
    reasons,
    title: null,
  });
  it("is not rescued when the title names another government and the name is nowhere", () => {
    const a = inconclusive(["title_names_other_government", "name_not_found", "civic_words"]);
    for (const source of ["directory", "ai", "manual"])
      expect(acceptOnSource(source, a).verdict, source).toBe("inconclusive");
  });
  it("is rescued when the page says the name in its text (a county page devoted to the township)", () => {
    const a = inconclusive([
      "title_names_other_government",
      "name_not_found",
      "text_name",
      "civic_words",
    ]);
    expect(acceptOnSource("directory", a).verdict).toBe("accepted");
  });
  it("is rescued when only the name is missing (a Census spelling)", () => {
    expect(
      acceptOnSource("directory", inconclusive(["name_not_found", "civic_words"])).verdict,
    ).toBe("accepted");
  });
});

/** A D1 whose first batch runs `race` first: another run's write landing mid-call. */
function raceBefore(db: D1Database, race: () => void): D1Database {
  let raced = false;
  return {
    prepare: db.prepare.bind(db),
    batch: (list: D1PreparedStatement[]) => {
      if (!raced) {
        raced = true;
        race();
      }
      return db.batch(list);
    },
  } as unknown as D1Database;
}

// 2026-11-27: the parked/hijacked audit withdrew 125 websites; four governments (Pocono PA,
// Morgan UT, Sherman CT, Berwyn Heights MD) already had another accepted candidate, which was
// never promoted, so they sat unresolved until someone re-verified it by hand.
describe("rejectCandidates promotes the best remaining accepted candidate (real SQL)", () => {
  async function govWith(rows: string) {
    const { db, sqlite } = await migratedD1();
    seedGovernments(sqlite, [
      { id: "1", name: "TOWNSHIP OF POCONO", state: "PA", county: "MONROE" },
    ]);
    sqlite.exec(`
      INSERT INTO website_candidates
        (id, government_id, url, final_url, source, found_at, verdict, reasons) VALUES ${rows};
      INSERT INTO government_websites (government_id, website_url, status, candidate_id, updated_at)
        VALUES ('1', 'http://www.poconotownship.org/', 'found', 10, '2026-10-02');
      -- Verified under the current rules (ALTERNATE_RULES_SINCE), so promoted as they stand.
      UPDATE website_candidates SET verified_at = '${CURRENT}';
    `);
    const site = () =>
      sqlite
        .prepare(
          "SELECT status, website_url, candidate_id FROM government_websites WHERE government_id = '1'",
        )
        .get();
    return { db, sqlite, site };
  }
  const HIJACKED = `(10, '1', 'http://www.poconotownship.org/', 'http://www.poconotownship.org/', 'census', '2026-10-01', 'accepted', '["title_phrase","via:worker"]')`;

  it("gives the website to another accepted candidate and logs the promotion", async () => {
    const { db, sqlite, site } = await govWith(`${HIJACKED},
      (20, '1', 'https://poconopa.gov/', 'https://poconopa.gov/', 'cisa_dotgov', '2026-10-01', 'accepted', '["registry_owner","via:worker"]')`);
    const s = await rejectCandidates(db, [10], "content_takeover", NOW);
    expect(s).toEqual({
      rejected: 1,
      websitesWithdrawn: 1,
      websitesPromoted: 1,
      alternatesRechecked: 0,
      skipped: [],
    });
    expect(site()).toEqual({
      status: "found",
      website_url: "https://poconopa.gov/",
      candidate_id: 20,
    });
    const run = sqlite
      .prepare("SELECT status, method, note, detail FROM flow_runs WHERE status = 'promoted'")
      .get();
    expect(run).toMatchObject({
      status: "promoted",
      method: "admin",
      note: "https://poconopa.gov/",
    });
    expect(JSON.parse(String(run!.detail))).toMatchObject({ candidate_id: 20, replaces: 10 });
  });

  it("stores where the page lives (final URL, single slashes), as verification does", async () => {
    const { db, site } = await govWith(`${HIJACKED},
      (20, '1', 'http://poconopa.gov', 'https://www.poconopa.gov//', 'cisa_dotgov', '2026-10-01', 'accepted', '[]')`);
    await rejectCandidates(db, [10], "content_takeover", NOW);
    expect(site()).toMatchObject({ website_url: "https://www.poconopa.gov/", candidate_id: 20 });
  });

  it("picks the government's own host over a department's, then the oldest", async () => {
    const { db, site } = await govWith(`${HIJACKED},
      (20, '1', 'https://www.monroecountypa.gov/departments/pocono', NULL, 'directory', '2026-10-01', 'accepted', '[]'),
      (30, '1', 'https://poconopa.gov/', NULL, 'cisa_dotgov', '2026-10-01', 'accepted', '[]'),
      (40, '1', 'https://www.poconopa.gov/', NULL, 'directory', '2026-10-01', 'accepted', '[]')`);
    await rejectCandidates(db, [10], "content_takeover", NOW);
    expect(site()).toMatchObject({ candidate_id: 30 });
  });

  it("never promotes a copy of the rejected site or of one an audit rejected before", async () => {
    const { db, site } = await govWith(`${HIJACKED},
      (11, '1', 'https://poconotownship.org/lander', NULL, 'cisa_dotgov', '2026-10-01', 'accepted', '[]'),
      (12, '1', 'https://pocono.example/', 'https://www.poconotownship.org/home', 'ai', '2026-10-01', 'accepted', '[]'),
      (13, '1', 'https://old.example/', NULL, 'census', '2026-10-01', 'rejected', '["audit:parked"]'),
      (14, '1', 'https://www.old.example/x', NULL, 'wikidata', '2026-10-01', 'accepted', '[]')`);
    const s = await rejectCandidates(db, [10], "content_takeover", NOW);
    expect(s.websitesPromoted).toBe(0);
    expect(site()).toMatchObject({ website_url: null, candidate_id: null });
    expect(site()!.status).not.toBe("found");
  });

  it("promotes the homepage when only a deeper page of the same host was rejected", async () => {
    const { db, site } = await govWith(`
      (10, '1', 'https://poconopa.gov/contact-us', NULL, 'directory', '2026-10-01', 'accepted', '[]'),
      (20, '1', 'https://www.poconopa.gov/', NULL, 'cisa_dotgov', '2026-10-01', 'accepted', '[]'),
      (21, '1', 'http://poconopa.gov/contact-us/', NULL, 'ai', '2026-10-01', 'accepted', '[]')`);
    const s = await rejectCandidates(db, [10], "contact_card", NOW);
    expect(s.websitesPromoted).toBe(1);
    expect(site()).toMatchObject({ status: "found", candidate_id: 20 });
  });

  it("writes nothing when the alternate stopped being accepted before the write", async () => {
    const { db, sqlite, site } = await govWith(`${HIJACKED},
      (20, '1', 'https://poconopa.gov/', NULL, 'cisa_dotgov', '2026-10-01', 'accepted', '[]')`);
    const racing = raceBefore(db, () =>
      sqlite.exec("UPDATE website_candidates SET verdict = 'checking' WHERE id = 20"),
    );
    const s = await rejectCandidates(racing, [10], "content_takeover", NOW);
    expect(s.websitesPromoted).toBe(0);
    expect(site()).toMatchObject({ candidate_id: null });
    expect(
      sqlite.prepare("SELECT COUNT(*) AS c FROM flow_runs WHERE status = 'promoted'").get(),
    ).toEqual({ c: 0 });
  });

  it("does not overwrite a website another run set in between, nor log a promotion", async () => {
    const { db, sqlite, site } = await govWith(`${HIJACKED},
      (20, '1', 'https://poconopa.gov/', NULL, 'cisa_dotgov', '2026-10-01', 'accepted', '[]'),
      (30, '1', 'https://pocono.example/', NULL, 'ai', '2026-10-01', 'accepted', '[]')`);
    const racing = raceBefore(db, () =>
      sqlite.exec(`UPDATE government_websites SET website_url = 'https://pocono.example/',
                     candidate_id = 30, updated_at = '2026-10-14T11:00:00Z' WHERE government_id = '1'`),
    );
    const s = await rejectCandidates(racing, [10], "content_takeover", NOW);
    expect(s).toMatchObject({ websitesPromoted: 0 });
    expect(site()).toMatchObject({ status: "found", candidate_id: 30 });
    expect(
      sqlite.prepare("SELECT COUNT(*) AS c FROM flow_runs WHERE status = 'promoted'").get(),
    ).toEqual({ c: 0 });
  });

  it("does not promote a candidate rejected in the same call, nor a pending or rejected one", async () => {
    const { db, site } = await govWith(`${HIJACKED},
      (20, '1', 'https://a.example/', NULL, 'ai', '2026-10-01', 'accepted', '[]'),
      (21, '1', 'https://b.example/', NULL, 'ai', '2026-10-01', 'pending', NULL),
      (22, '1', 'https://c.example/', NULL, 'ai', '2026-10-01', 'rejected', '["name_not_found"]'),
      (23, '1', 'https://d.example/', NULL, 'ai', '2026-10-01', 'inconclusive', '[]')`);
    const s = await rejectCandidates(db, [10, 20], "content_takeover", NOW);
    expect(s).toMatchObject({ rejected: 2, websitesWithdrawn: 1, websitesPromoted: 0 });
    expect(site()).toMatchObject({ candidate_id: null });
  });

  it("leaves a website alone when the rejected candidate was not it", async () => {
    const { db, site } = await govWith(`${HIJACKED},
      (20, '1', 'https://poconopa.gov/', NULL, 'cisa_dotgov', '2026-10-01', 'accepted', '[]')`);
    const s = await rejectCandidates(db, [20], "wrong_place", NOW);
    expect(s).toMatchObject({ websitesWithdrawn: 0, websitesPromoted: 0 });
    expect(site()).toMatchObject({ status: "found", candidate_id: 10 });
  });

  it("promotes for every government that loses its website, past one statement batch", async () => {
    const { db, sqlite } = await migratedD1();
    const n = 60;
    seedGovernments(
      sqlite,
      Array.from({ length: n }, (_, i) => ({
        id: String(i + 1),
        name: `TOWN OF PLACE${i + 1}`,
        state: "PA",
        county: "MONROE",
      })),
    );
    for (let i = 1; i <= n; i++)
      sqlite.exec(`
        INSERT INTO website_candidates (id, government_id, url, source, found_at, verdict, reasons) VALUES
          (${i * 10}, '${i}', 'https://bad${i}.example/', 'census', '2026-10-01', 'accepted', '[]'),
          (${i * 10 + 1}, '${i}', 'https://good${i}.example/', 'cisa_dotgov', '2026-10-01', 'accepted', '[]');
        INSERT INTO government_websites (government_id, website_url, status, candidate_id, updated_at)
          VALUES ('${i}', 'https://bad${i}.example/', 'found', ${i * 10}, '2026-10-02');`);
    sqlite.exec(`UPDATE website_candidates SET verified_at = '${CURRENT}'`);
    const s = await rejectCandidates(
      db,
      Array.from({ length: n }, (_, i) => (i + 1) * 10),
      "parked",
      NOW,
    );
    expect(s).toMatchObject({ rejected: n, websitesWithdrawn: n, websitesPromoted: n });
    expect(
      sqlite
        .prepare(
          "SELECT COUNT(*) AS c FROM government_websites WHERE status = 'found' AND candidate_id % 10 = 1",
        )
        .get(),
    ).toEqual({ c: n });
  });
});
