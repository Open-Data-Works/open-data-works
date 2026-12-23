// 2026-11-30: eight candidates for real domains (greenecountytngov.com, cityofindependence.org)
// were audit-rejected because their pages had landed on a vendor origin
// (bisgreengovprd.wpenginepowered.com, ky-independence.civicplus.com) that tied in rank with the
// real domain, and six governments lost their website. liftAuditRejections undoes such a verdict,
// and the origin now ranks below the real domain, which is stored as the website.
import { describe, it, expect } from "vitest";
import { liftAuditRejections, verifyWebsiteCandidates } from "../website-verify.js";
import { migratedD1, seedGovernments } from "./sqlite-d1.js";
import { noSleep } from "./polite-test.js";

const NOW = new Date("2026-11-30T12:00:00Z");
const bucket = { put: () => Promise.resolve(null) } as unknown as R2Bucket;
const HOME = `<html><head><title>Scott Township, Ohio</title></head><body>Scott Township trustees agenda minutes clerk Ohio</body></html>`;
const ORIGIN = "https://scotttwpoh.wpenginepowered.com/";

/** Every URL lands on the vendor origin, as a WP Engine site whose domain redirects there. */
function viaOrigin(): { fn: typeof fetch; urls: string[] } {
  const urls: string[] = [];
  const fn = ((input: RequestInfo | URL) => {
    urls.push(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const res = new Response(HOME, { status: 200, headers: { "content-type": "text/html" } });
    Object.defineProperty(res, "url", { value: ORIGIN });
    return Promise.resolve(res);
  }) as typeof fetch;
  return { fn, urls };
}

async function setup(extra = "") {
  const { db, sqlite } = await migratedD1();
  seedGovernments(sqlite, [
    { id: "1", name: "TOWNSHIP OF SCOTT", state: "OH", county: "MARION" },
    { id: "2", name: "TOWNSHIP OF TULLY", state: "OH", county: "MARION" },
  ]);
  sqlite.exec(`
    INSERT INTO website_candidates
      (id, government_id, url, final_url, source, found_at, verdict, verified_at, reasons) VALUES
      (40, '1', 'http://scotttwp.org', '${ORIGIN}', 'census', '2026-10-01', 'rejected',
       '2026-11-30T03:00:00Z', '["audit:vendor_origin","title_phrase","via:worker"]'),
      (41, '1', 'https://www.scotttwp.org/', NULL, 'ai', '2026-11-30', 'rejected',
       '2026-11-30T03:10:00Z', '["audit:same_site_as:40"]'),
      (42, '1', 'https://scotttwp.org/', NULL, 'directory', '2026-11-30', 'rejected',
       '2026-11-30T03:20:00Z', '["audit:same_site_as:41"]'),
      (43, '1', 'https://scott.county.example/', NULL, 'directory', '2026-10-01', 'accepted',
       '2026-11-28T03:00:00Z', '["title_phrase"]'),
      (50, '2', 'https://tully-contact.example/', NULL, 'ai', '2026-10-01', 'rejected',
       '2026-11-30T03:00:00Z', '["audit:contact_card"]')
      ${extra};
    INSERT INTO government_websites (government_id, status, updated_at)
      VALUES ('1', 'unresolved', '2026-11-30T03:00:00Z');
  `);
  const cand = (id: number) =>
    sqlite.prepare("SELECT verdict, reasons FROM website_candidates WHERE id = ?").get(id);
  const site = () =>
    sqlite
      .prepare(
        "SELECT status, website_url, candidate_id FROM government_websites WHERE government_id = '1'",
      )
      .get();
  return { db, sqlite, cand, site };
}

describe("liftAuditRejections (real SQL)", () => {
  it("sends the candidate and its audit copies back to pending, and logs each", async () => {
    const { db, sqlite, cand } = await setup();
    const s = await liftAuditRejections(db, [40], "wrong_audit_origin", NOW);
    expect(s).toEqual({ lifted: 3, copiesLifted: 2, liftedIds: [40, 41, 42], skipped: [] });
    for (const id of [40, 41, 42])
      expect(cand(id)).toEqual({ verdict: "pending", reasons: '["lifted:wrong_audit_origin"]' });
    // Another government's audit and the government's other candidates stay as they were.
    expect(cand(50)).toMatchObject({ verdict: "rejected" });
    expect(cand(43)).toMatchObject({ verdict: "accepted" });
    const runs = sqlite
      .prepare("SELECT status, method, failure_reason, note, detail FROM flow_runs ORDER BY id")
      .all();
    expect(runs).toHaveLength(3);
    expect(runs[0]).toMatchObject({
      status: "audit_lifted",
      method: "admin",
      failure_reason: "lifted:wrong_audit_origin",
      note: "http://scotttwp.org",
    });
    expect(JSON.parse(String(runs[0]!.detail))).toMatchObject({ candidate_id: 40, copy: false });
    expect(JSON.parse(String(runs[2]!.detail))).toMatchObject({ candidate_id: 42, copy: true });
  });

  it("does not touch the government's website", async () => {
    const { db, site } = await setup();
    await liftAuditRejections(db, [40, 41], "wrong_audit_origin", NOW);
    expect(site()).toEqual({ status: "unresolved", website_url: null, candidate_id: null });
  });

  it("skips unknown and not audit-rejected candidates, and a bad slug", async () => {
    const { db, cand } = await setup();
    const s = await liftAuditRejections(db, [43, 999], "wrong_audit_origin", NOW);
    expect(s).toEqual({
      lifted: 0,
      copiesLifted: 0,
      liftedIds: [],
      skipped: [
        { id: 43, reason: "not_audit_rejected" },
        { id: 999, reason: "unknown_candidate" },
      ],
    });
    expect(cand(43)).toMatchObject({ verdict: "accepted" });
    await expect(liftAuditRejections(db, [40], "Has Spaces", NOW)).rejects.toThrow(/reason/);
  });

  it("skips a site another, independent audit still condemns", async () => {
    const { db, cand } = await setup(
      `, (44, '1', 'https://scotttwp.org', NULL, 'ai', '2026-11-30', 'rejected',
          '2026-11-30T03:30:00Z', '["audit:contact_card"]')`,
    );
    const s = await liftAuditRejections(db, [40], "wrong_audit_origin", NOW);
    expect(s.lifted).toBe(0);
    expect(s.skipped).toEqual([{ id: 40, reason: "same_site_audit:44" }]);
    expect(cand(40)).toMatchObject({ verdict: "rejected" });
    expect(cand(41)).toMatchObject({ verdict: "rejected" });
  });

  it("lifts a copy listed on its own when its origin is not audit-rejected any more", async () => {
    const { db, sqlite, cand } = await setup();
    sqlite.exec(`UPDATE website_candidates SET verdict = 'pending', reasons = NULL WHERE id = 40`);
    const s = await liftAuditRejections(db, [41], "wrong_audit_origin", NOW);
    expect(s).toMatchObject({ lifted: 2, copiesLifted: 1, liftedIds: [41, 42] });
    expect(cand(41)).toMatchObject({ verdict: "pending" });
  });
});

describe("after a lift, verification gives the government its real domain (real SQL)", () => {
  it("accepts the lifted candidate and stores its own domain, not the vendor origin", async () => {
    const { db, sqlite, site } = await setup();
    const lifted = await liftAuditRejections(db, [40], "wrong_audit_origin", NOW);
    const { fn } = viaOrigin();
    const v = await verifyWebsiteCandidates(db, bucket, {
      limit: 10,
      candidateIds: lifted.liftedIds,
      fetchImpl: fn,
      sleep: noSleep,
      now: () => NOW,
    });
    expect(v.verdicts).toEqual({ accepted: 3 });
    expect(site()).toEqual({
      status: "found",
      website_url: "http://scotttwp.org/",
      candidate_id: 40,
    });
    // The candidate keeps where its page actually landed, as evidence.
    expect(sqlite.prepare("SELECT final_url FROM website_candidates WHERE id = 40").get()).toEqual({
      final_url: ORIGIN,
    });
  });

  it("replaces a website shown on a vendor origin with a real-domain rival", async () => {
    const { db, sqlite, site } = await setup(
      `, (60, '1', '${ORIGIN}', '${ORIGIN}', 'ai', '2026-10-01', 'accepted',
          '2026-11-28T03:00:00Z', '["title_phrase","via:worker"]'),
         (61, '1', 'https://scotttownshipoh.gov/', NULL, 'cisa_dotgov', '2026-11-30', 'pending',
          NULL, NULL)`,
    );
    sqlite.exec(`UPDATE government_websites SET status = 'found', website_url = '${ORIGIN}',
                   candidate_id = 60 WHERE government_id = '1'`);
    const { fn } = viaOrigin();
    await verifyWebsiteCandidates(db, bucket, {
      limit: 10,
      candidateIds: [61],
      fetchImpl: fn,
      sleep: noSleep,
      now: () => NOW,
    });
    expect(site()).toEqual({
      status: "found",
      website_url: "https://scotttownshipoh.gov/",
      candidate_id: 61,
    });
  });
});
