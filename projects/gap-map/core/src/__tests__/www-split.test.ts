// A host whose www. and bare spellings serve different sites. Shortsville NY (2026-12-05):
// http://www.villageofshortsvilleny.us serves a bakery's account page, while
// villageofshortsvilleny.us (http and https) is the village's real site. siteKey drops "www.", so
// an audit of the www. page condemned the real host with it. A host-only audit
// (rejectCandidates' hostOnly) condemns only the exact host it read; the default audit still
// condemns every spelling (a hijacked domain serves the same page at all of them).
import { describe, it, expect } from "vitest";
import {
  AUDIT_HOST_ONLY,
  AUDIT_PREFIX,
  EXACT_SITE_KEY_SQL,
  SITE_KEY_SQL,
  exactSiteKey,
  liftAuditRejections,
  siteKey,
  rejectCandidates,
  verifyWebsiteCandidates,
} from "../website-verify.js";
import { migratedD1, seedGovernments } from "./sqlite-d1.js";
import { noSleep } from "./polite-test.js";

// The accepted rows below are dated after ALTERNATE_RULES_SINCE: checked under the current rules.
const NOW = new Date("2026-12-23T12:00:00Z");
const bucket = { put: () => Promise.resolve(null) } as unknown as R2Bucket;
const VILLAGE = `<html><head><title>Village of Shortsville, New York</title></head><body>Village of Shortsville board of trustees agenda minutes clerk New York</body></html>`;
const BAKERY = `<html><head><title>Account | Midstate Bakery Distributors Inc</title></head><body>Sign in to your bakery account</body></html>`;

/** The bakery on www., the village everywhere else; records every URL fetched. */
function web(): { fn: typeof fetch; urls: string[] } {
  const urls: string[] = [];
  const fn = ((input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    urls.push(url);
    const body = new URL(url).hostname.startsWith("www.") ? BAKERY : VILLAGE;
    return Promise.resolve(
      new Response(body, { status: 200, headers: { "content-type": "text/html" } }),
    );
  }) as typeof fetch;
  return { fn, urls };
}

/** The production rows of 2026-12-05 (ids kept), the www. candidate holding the website. */
async function setup() {
  const { db, sqlite } = await migratedD1();
  seedGovernments(sqlite, [
    { id: "109554", name: "VILLAGE OF SHORTSVILLE", state: "NY", county: "ONTARIO" },
  ]);
  sqlite.exec(`
    INSERT INTO website_candidates
      (id, government_id, url, final_url, source, found_at, verdict, verified_at, page_title, reasons) VALUES
      (9206, '109554', 'http://www.villageofshortsvilleny.us', 'http://www.villageofshortsvilleny.us/',
       'census', '2026-10-01', 'inconclusive', '2026-11-09T03:40:18Z',
       'Account | Midstate Bakery Distributors Inc', '["no_government_evidence","host_name","via:worker"]'),
      (48016, '109554', 'http://www.villageofshortsvilleny.us/', 'http://www.villageofshortsvilleny.us/',
       'directory', '2026-10-01', 'accepted', '2026-12-23T08:28:31Z',
       'Account | Midstate Bakery Distributors Inc', '["directory_listed","no_government_evidence","host_name","via:worker"]'),
      (91603, '109554', 'http://villageofshortsvilleny.us/', 'http://www.villageofshortsvilleny.us/',
       'directory', '2026-10-01', 'accepted', '2026-12-23T08:28:31Z',
       'Account | Midstate Bakery Distributors Inc', '["same_site_as:48016","directory_listed","no_government_evidence","via:worker"]'),
      (133458, '109554', 'https://villageofshortsvilleny.us/', 'https://villageofshortsvilleny.us/',
       'ai', '2026-12-05', 'accepted', '2026-12-23T10:32:04Z',
       'Village of Shortsville, New York', '["title_phrase","host_name","text_phrase","civic_words","state","via:worker"]');
    INSERT INTO government_websites (government_id, website_url, status, candidate_id, updated_at)
      VALUES ('109554', 'http://www.villageofshortsvilleny.us/', 'found', 48016, '2026-12-05');
  `);
  const site = () =>
    sqlite
      .prepare(
        "SELECT status, website_url, candidate_id FROM government_websites WHERE government_id = '109554'",
      )
      .get();
  const cand = (id: number) => {
    const r = sqlite
      .prepare("SELECT verdict, reasons FROM website_candidates WHERE id = ?")
      .get(id) as { verdict: string; reasons: string | null };
    return { verdict: r.verdict, reasons: JSON.parse(r.reasons ?? "[]") as string[] };
  };
  const add = (id: number, url: string, source: string, verdict = "pending") =>
    sqlite.exec(`INSERT INTO website_candidates (id, government_id, url, source, found_at, verdict)
                 VALUES (${id}, '109554', '${url}', '${source}', '2026-12-05', '${verdict}')`);
  return { db, sqlite, site, cand, add };
}

describe("a host-only audit keeps www. and the bare host apart (Shortsville NY, real SQL)", () => {
  it("rejects the www. candidates and hands the website to the bare host, not to a www. landing", async () => {
    const { db, site, cand } = await setup();
    const s = await rejectCandidates(db, [48016, 9206], "hijacked_www_host", NOW, {
      hostOnly: true,
    });
    expect(s).toMatchObject({ rejected: 2, websitesWithdrawn: 1, websitesPromoted: 1 });
    expect(cand(48016).reasons.slice(0, 2)).toEqual([
      `${AUDIT_PREFIX}hijacked_www_host`,
      AUDIT_HOST_ONLY,
    ]);
    // 91603 is the bare spelling but landed on www. (the bakery): never promoted.
    expect(site()).toEqual({
      status: "found",
      website_url: "https://villageofshortsvilleny.us/",
      candidate_id: 133458,
    });
  });

  it("without hostOnly an audit still condemns every spelling (a hijacked domain)", async () => {
    const { db, site } = await setup();
    const s = await rejectCandidates(db, [48016], "hijacked_site", NOW);
    expect(s).toMatchObject({ websitesWithdrawn: 1, websitesPromoted: 0 });
    expect(site()).toMatchObject({ website_url: null, candidate_id: null });
  });

  it("re-checks the bare host on its own page, and condemns a new www. spelling as a host-only copy", async () => {
    const { db, sqlite, cand, add } = await setup();
    await rejectCandidates(db, [48016, 9206], "hijacked_www_host", NOW, { hostOnly: true });
    sqlite.exec("UPDATE website_candidates SET verdict = 'pending' WHERE id IN (91603, 133458)");
    add(200, "https://www.villageofshortsvilleny.us", "wikidata");
    const { fn, urls } = web();
    await verifyWebsiteCandidates(db, bucket, {
      limit: 10,
      candidateIds: [91603, 133458, 200],
      fetchImpl: fn,
      sleep: noSleep,
      now: () => NOW,
    });
    expect(urls.some((u) => new URL(u).hostname.startsWith("www."))).toBe(false);
    expect(cand(133458).verdict).toBe("accepted");
    expect(cand(91603).verdict).toBe("accepted");
    expect(cand(91603).reasons).not.toContain("same_site_as:48016");
    expect(cand(200).verdict).toBe("rejected");
    expect(cand(200).reasons.slice(0, 2)).toEqual([
      `${AUDIT_PREFIX}same_site_as:48016`,
      AUDIT_HOST_ONLY,
    ]);
  });

  it("a host-only copy does not condemn the bare host on a later check", async () => {
    const { db, sqlite, cand, add } = await setup();
    await rejectCandidates(db, [48016, 9206], "hijacked_www_host", NOW, { hostOnly: true });
    add(200, "https://www.villageofshortsvilleny.us", "wikidata");
    const { fn } = web();
    await verifyWebsiteCandidates(db, bucket, {
      limit: 10,
      candidateIds: [200],
      fetchImpl: fn,
      sleep: noSleep,
      now: () => NOW,
    });
    expect(cand(200).verdict).toBe("rejected");
    sqlite.exec("UPDATE website_candidates SET verdict = 'pending' WHERE id = 133458");
    await verifyWebsiteCandidates(db, bucket, {
      limit: 10,
      candidateIds: [133458],
      fetchImpl: fn,
      sleep: noSleep,
      now: () => NOW,
    });
    expect(cand(133458).verdict).toBe("accepted");
  });

  it("fetches a www. and a bare page claimed together separately once the government has a host-only audit", async () => {
    const { db, cand, add } = await setup();
    await rejectCandidates(db, [48016], "hijacked_www_host", NOW, { hostOnly: true });
    // Deeper pages: the audit covers only the www. homepage it read, so neither is its copy.
    add(301, "https://www.villageofshortsvilleny.us/board", "wikidata");
    add(302, "https://villageofshortsvilleny.us/board", "ai");
    const { fn, urls } = web();
    await verifyWebsiteCandidates(db, bucket, {
      limit: 10,
      candidateIds: [301, 302],
      fetchImpl: fn,
      sleep: noSleep,
      now: () => NOW,
    });
    const hosts = urls.map((u) => new URL(u).hostname);
    expect(hosts).toContain("www.villageofshortsvilleny.us");
    expect(hosts).toContain("villageofshortsvilleny.us");
    expect(cand(301).reasons.some((r) => r.startsWith("same_site_as:"))).toBe(false);
    expect(cand(302).reasons.some((r) => r.startsWith("same_site_as:"))).toBe(false);
    // Each judged on its own page (the stub serves the same page at the soft-404 probe, so the
    // verdicts themselves say nothing here).
  });

  it("still fetches www. and bare once for a government with no host-only audit", async () => {
    const { db, cand, add } = await setup();
    add(301, "https://www.villageofshortsvilleny.us/board", "wikidata");
    add(302, "https://villageofshortsvilleny.us/board", "ai");
    const { fn } = web();
    await verifyWebsiteCandidates(db, bucket, {
      limit: 10,
      candidateIds: [301, 302],
      fetchImpl: fn,
      sleep: noSleep,
      now: () => NOW,
    });
    expect(cand(302).reasons[0]).toBe("same_site_as:301");
  });

  it("does not copy the bare host's verdict onto a pending www. sibling", async () => {
    const { db, sqlite, cand, add } = await setup();
    await rejectCandidates(db, [9206], "hijacked_www_host", NOW, { hostOnly: true });
    sqlite.exec("UPDATE website_candidates SET verdict = 'pending' WHERE id = 133458");
    add(202, "https://www.villageofshortsvilleny.us/", "wikidata");
    const { fn } = web();
    await verifyWebsiteCandidates(db, bucket, {
      limit: 1,
      candidateIds: [133458],
      fetchImpl: fn,
      sleep: noSleep,
      now: () => NOW,
    });
    expect(cand(133458).verdict).toBe("accepted");
    expect(cand(202).verdict).toBe("pending");
  });

  it("still copies a verdict across www. for a government with no host-only audit", async () => {
    const { db, sqlite, cand, add } = await setup();
    sqlite.exec("UPDATE website_candidates SET verdict = 'pending' WHERE id = 133458");
    add(202, "https://www.villageofshortsvilleny.us/", "wikidata");
    const { fn } = web();
    await verifyWebsiteCandidates(db, bucket, {
      limit: 1,
      candidateIds: [133458],
      fetchImpl: fn,
      sleep: noSleep,
      now: () => NOW,
    });
    expect(cand(202)).toMatchObject({ verdict: "accepted" });
    expect(cand(202).reasons[0]).toBe("same_site_as:133458");
  });

  it("lifting an audit of the bare host is not blocked by a host-only audit of www.", async () => {
    const { db, cand } = await setup();
    await rejectCandidates(db, [48016], "hijacked_www_host", NOW, { hostOnly: true });
    await rejectCandidates(db, [133458], "mistaken", NOW);
    const s = await liftAuditRejections(db, [133458], "wrong_host", NOW);
    expect(s).toMatchObject({ lifted: 1, skipped: [] });
    expect(cand(133458).verdict).toBe("pending");
    expect(cand(48016).verdict).toBe("rejected");
  });

  it("lifting is still blocked by a full audit of the same site", async () => {
    const { db } = await setup();
    await rejectCandidates(db, [48016], "hijacked_site", NOW);
    await rejectCandidates(db, [133458], "mistaken", NOW);
    const s = await liftAuditRejections(db, [133458], "wrong_host", NOW);
    expect(s.skipped).toEqual([{ id: 133458, reason: "same_site_audit:48016" }]);
  });
});

describe("exactSiteKey", () => {
  const urls = [
    "http://WWW.VillageOfShortsvilleNY.us/",
    "https://villageofshortsvilleny.us//",
    "http://www.x.gov/a/",
  ];
  it("keeps www. where siteKey drops it", () => {
    expect(urls.map(exactSiteKey)).toEqual([
      "www.villageofshortsvilleny.us",
      "villageofshortsvilleny.us",
      "www.x.gov/a",
    ]);
    expect(siteKey(urls[0]!)).toBe(siteKey(urls[1]!));
  });

  it("agrees with its SQL twin, as siteKey does with its own", async () => {
    const { sqlite } = await migratedD1();
    for (const url of urls) {
      const row = sqlite
        .prepare(`SELECT ${EXACT_SITE_KEY_SQL} AS e, ${SITE_KEY_SQL} AS s FROM (SELECT ? AS url)`)
        .get(url) as { e: string; s: string };
      expect(row).toEqual({ e: exactSiteKey(url), s: siteKey(url) });
    }
  });
});
