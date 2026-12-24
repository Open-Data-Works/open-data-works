// A verify run that withdraws a government's website (its accepted candidate failed a re-check)
// hands it to another accepted candidate of that government. Coeymans NY: its old coeymans.org
// died (http_404) and the accepted coeymans.gov sat unused, so the town showed no website.
import { describe, it, expect } from "vitest";
import { PROMOTION_RECHECK, verifyWebsiteCandidates } from "../website-verify.js";
import { migratedD1, seedGovernments } from "./sqlite-d1.js";
import { noSleep } from "./polite-test.js";

const NOW = new Date("2026-11-28T12:00:00Z");
const bucket = { put: () => Promise.resolve(null) } as unknown as R2Bucket;
const HOME = `<html><head><title>Town of Coeymans, New York</title></head><body>Town of Coeymans town board agenda minutes clerk New York</body></html>`;

/** Dead for the listed hosts (a DNS failure), the town's homepage everywhere else. */
function web(dead: string[]): { fn: typeof fetch; urls: string[] } {
  const urls: string[] = [];
  const fn = ((input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    urls.push(url);
    if (dead.some((h) => new URL(url).hostname.endsWith(h)))
      return Promise.reject(new Error("dns failure"));
    return Promise.resolve(
      new Response(HOME, { status: 200, headers: { "content-type": "text/html" } }),
    );
  }) as typeof fetch;
  return { fn, urls };
}

async function setup(rows: string) {
  const { db, sqlite } = await migratedD1();
  seedGovernments(sqlite, [{ id: "1", name: "TOWN OF COEYMANS", state: "NY", county: "ALBANY" }]);
  sqlite.exec(`
    INSERT INTO website_candidates
      (id, government_id, url, final_url, source, found_at, verdict, verified_at, reasons) VALUES
      (10, '1', 'http://www.coeymans.org', 'https://www.coeymans.org/', 'census', '2026-10-01',
       'accepted', '2026-10-08', '["title_phrase","via:worker"]'),
      ${rows};
    INSERT INTO government_websites (government_id, website_url, status, candidate_id, updated_at)
      VALUES ('1', 'https://www.coeymans.org/', 'found', 10, '2026-10-08');
  `);
  const site = () =>
    sqlite
      .prepare(
        "SELECT status, website_url, candidate_id FROM government_websites WHERE government_id = '1'",
      )
      .get();
  return { db, sqlite, site };
}

describe("verify promotes another accepted candidate to a withdrawn website (real SQL)", () => {
  it("hands the website of a dead site to the government's other accepted candidate", async () => {
    const { db, sqlite, site } = await setup(
      `(20, '1', 'https://coeymans.gov/', 'https://coeymans.gov/', 'cisa_dotgov', '2026-10-01',
        'accepted', '2026-12-23T03:00:00Z', '["title_phrase"]')`,
    );
    const { fn } = web(["coeymans.org"]);
    const s = await verifyWebsiteCandidates(db, bucket, {
      limit: 5,
      candidateIds: [10],
      fetchImpl: fn,
      sleep: noSleep,
      now: () => NOW,
    });
    expect(s).toMatchObject({
      verdicts: { unreachable: 1 },
      websitesWithdrawn: 1,
      websitesPromoted: 1,
    });
    expect(site()).toEqual({
      status: "found",
      website_url: "https://coeymans.gov/",
      candidate_id: 20,
    });
    const run = sqlite
      .prepare("SELECT method, detail FROM flow_runs WHERE status = 'promoted'")
      .get();
    expect(run!.method).toBe("verify");
    expect(JSON.parse(String(run!.detail))).toEqual({ candidate_id: 20, replaces: 10 });
  });

  it("never promotes a copy of the dead site", async () => {
    const { db, site } = await setup(
      `(20, '1', 'http://coeymans.org/', 'https://www.coeymans.org/', 'wikidata', '2026-10-01',
        'accepted', '2026-10-08', '["same_site_as:10"]')`,
    );
    const { fn } = web(["coeymans.org"]);
    const s = await verifyWebsiteCandidates(db, bucket, {
      limit: 5,
      candidateIds: [10],
      fetchImpl: fn,
      sleep: noSleep,
      now: () => NOW,
    });
    expect(s).toMatchObject({ websitesWithdrawn: 1, websitesPromoted: 0 });
    expect(site()).toMatchObject({ website_url: null, candidate_id: null });
  });

  it("does not promote a candidate this run judged otherwise, but the next one down", async () => {
    const { db, site } = await setup(
      `(20, '1', 'https://coeymans.gov/', NULL, 'cisa_dotgov', '2026-10-01', 'accepted',
        '2026-12-23T03:00:00Z', '[]'),
       (30, '1', 'https://townofcoeymans.example/', NULL, 'ai', '2026-10-01', 'accepted',
        '2026-12-23T03:00:00Z', '[]')`,
    );
    const { fn } = web(["coeymans.org", "coeymans.gov"]);
    const s = await verifyWebsiteCandidates(db, bucket, {
      limit: 5,
      candidateIds: [10, 20],
      fetchImpl: fn,
      sleep: noSleep,
      now: () => NOW,
    });
    expect(s).toMatchObject({ verdicts: { unreachable: 2 }, websitesPromoted: 1 });
    expect(site()).toMatchObject({ status: "found", candidate_id: 30 });
  });

  it("lets a candidate accepted in the same run take the website, not the promotion", async () => {
    const { db, sqlite, site } = await setup(
      `(20, '1', 'https://coeymans.gov/', NULL, 'cisa_dotgov', '2026-10-01', 'accepted',
        '2026-12-23T03:00:00Z', '[]'),
       (30, '1', 'https://coeymans-ny.gov/', NULL, 'directory', '2026-10-01', 'pending', NULL, NULL)`,
    );
    const { fn } = web(["coeymans.org"]);
    await verifyWebsiteCandidates(db, bucket, {
      limit: 5,
      candidateIds: [10, 30],
      fetchImpl: fn,
      sleep: noSleep,
      now: () => NOW,
    });
    expect(site()).toMatchObject({ status: "found", candidate_id: 30 });
    expect(
      sqlite.prepare("SELECT COUNT(*) AS c FROM flow_runs WHERE status = 'promoted'").get(),
    ).toEqual({ c: 0 });
  });

  it("keeps the website when the failure came another way than the one that verified it", async () => {
    const { db, sqlite, site } = await setup(
      `(20, '1', 'https://coeymans.gov/', NULL, 'cisa_dotgov', '2026-10-01', 'accepted',
        '2026-12-23T03:00:00Z', '[]')`,
    );
    sqlite.exec(
      `UPDATE website_candidates SET reasons = '["title_phrase","via:container"]' WHERE id = 10`,
    );
    const { fn } = web(["coeymans.org"]);
    const s = await verifyWebsiteCandidates(db, bucket, {
      limit: 5,
      candidateIds: [10],
      fetchImpl: fn,
      sleep: noSleep,
      now: () => NOW,
    });
    expect(s).toMatchObject({ kept: 1, websitesPromoted: 0 });
    expect(site()).toMatchObject({ status: "found", candidate_id: 10 });
  });

  it("promotes the government's new domain when the old one now bounces to it", async () => {
    // The town moved: coeymans.org redirects to coeymans.gov, whose bot wall leaves the page
    // unread. The off-site landing withdraws the .org, and must not condemn the .gov.
    const { db, sqlite, site } = await setup(
      `(20, '1', 'https://coeymans.gov/', NULL, 'cisa_dotgov', '2026-10-01', 'accepted',
        '2026-12-23T03:00:00Z', '["registry_owner","blocked:http_403"]')`,
    );
    // It redirected there at its last check too.
    sqlite.exec("UPDATE website_candidates SET final_url = 'https://coeymans.gov/' WHERE id = 10");
    const fn = ((input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const r = new Response("<title>Just a moment...</title>", {
        status: 403,
        headers: { "content-type": "text/html" },
      });
      Object.defineProperty(r, "url", {
        value: url.includes("coeymans.org") ? "https://coeymans.gov/" : url,
      });
      return Promise.resolve(r);
    }) as typeof fetch;
    const s = await verifyWebsiteCandidates(db, bucket, {
      limit: 5,
      candidateIds: [10],
      fetchImpl: fn,
      sleep: noSleep,
      now: () => NOW,
    });
    expect(s).toMatchObject({ websitesWithdrawn: 1, websitesPromoted: 1 });
    expect(site()).toMatchObject({ status: "found", candidate_id: 20 });
  });

  it("never promotes a copy of another candidate this run found dead", async () => {
    const { db, site } = await setup(
      `(20, '1', 'https://coeymans.gov/', NULL, 'cisa_dotgov', '2026-10-01', 'accepted',
        '2026-12-23T03:00:00Z', '[]'),
       (25, '1', 'http://www.coeymans.gov', NULL, 'directory', '2026-10-01', 'accepted',
        '2026-12-23T03:00:00Z', '[]')`,
    );
    const { fn } = web(["coeymans.org", "coeymans.gov"]);
    const s = await verifyWebsiteCandidates(db, bucket, {
      limit: 5,
      candidateIds: [10, 20],
      fetchImpl: fn,
      sleep: noSleep,
      now: () => NOW,
    });
    expect(s).toMatchObject({ websitesWithdrawn: 1, websitesPromoted: 0 });
    expect(site()).toMatchObject({ candidate_id: null });
  });

  it("sends an alternate accepted under older rules back to be checked, and the next run settles it", async () => {
    const { db, sqlite, site } = await setup(
      `(20, '1', 'https://coeymans.gov/', NULL, 'cisa_dotgov', '2026-10-01', 'accepted',
        '2026-10-08', '["title_phrase","via:worker"]')`,
    );
    const { fn } = web(["coeymans.org"]);
    const s = await verifyWebsiteCandidates(db, bucket, {
      limit: 5,
      candidateIds: [10],
      fetchImpl: fn,
      sleep: noSleep,
      now: () => NOW,
    });
    expect(s).toMatchObject({ websitesPromoted: 0, alternatesRechecked: 1 });
    expect(site()).toMatchObject({ candidate_id: null });
    const c = sqlite.prepare("SELECT verdict, reasons FROM website_candidates WHERE id = 20").get();
    expect(c!.verdict).toBe("pending");
    expect(JSON.parse(String(c!.reasons))).toEqual([
      PROMOTION_RECHECK,
      "title_phrase",
      "via:worker",
    ]);
    expect(
      sqlite
        .prepare("SELECT method, failure_reason FROM flow_runs WHERE status = 'requeued'")
        .get(),
    ).toEqual({ method: "verify", failure_reason: PROMOTION_RECHECK });
    // The cron's next run claims it (pending, government without a website) and decides.
    const next = await verifyWebsiteCandidates(db, bucket, {
      limit: 5,
      fetchImpl: fn,
      sleep: noSleep,
      now: () => NOW,
    });
    expect(next).toMatchObject({ checked: 1, verdicts: { accepted: 1 }, websitesFound: 1 });
    expect(site()).toMatchObject({ status: "found", candidate_id: 20 });
  });

  it("promotes an alternate accepted under the current rules over a better-ranked older one", async () => {
    const { db, sqlite, site } = await setup(
      `(20, '1', 'https://coeymans.gov/', NULL, 'cisa_dotgov', '2026-10-01', 'accepted',
        '2026-10-08', '[]'),
       (30, '1', 'https://townofcoeymans.example/', NULL, 'ai', '2026-10-01', 'accepted',
        '2026-12-23T03:00:00Z', '[]')`,
    );
    const { fn } = web(["coeymans.org"]);
    const s = await verifyWebsiteCandidates(db, bucket, {
      limit: 5,
      candidateIds: [10],
      fetchImpl: fn,
      sleep: noSleep,
      now: () => NOW,
    });
    expect(s).toMatchObject({ websitesPromoted: 1, alternatesRechecked: 0 });
    expect(site()).toMatchObject({ status: "found", candidate_id: 30 });
    // The older one stays accepted: its own re-check may later take over as a better rival.
    expect(sqlite.prepare("SELECT verdict FROM website_candidates WHERE id = 20").get()).toEqual({
      verdict: "accepted",
    });
  });

  it("sends every old-rule alternate back when none is current", async () => {
    const { db, sqlite } = await setup(
      `(20, '1', 'https://coeymans.gov/', NULL, 'cisa_dotgov', '2026-10-01', 'accepted',
        '2026-10-08', '[]'),
       (30, '1', 'https://townofcoeymans.example/', NULL, 'ai', '2026-10-01', 'accepted',
        '2026-10-08', '[]')`,
    );
    const { fn } = web(["coeymans.org"]);
    const s = await verifyWebsiteCandidates(db, bucket, {
      limit: 5,
      candidateIds: [10],
      fetchImpl: fn,
      sleep: noSleep,
      now: () => NOW,
    });
    expect(s).toMatchObject({ websitesPromoted: 0, alternatesRechecked: 2 });
    expect(
      sqlite
        .prepare("SELECT id FROM website_candidates WHERE verdict = 'pending' ORDER BY id")
        .all(),
    ).toEqual([{ id: 20 }, { id: 30 }]);
  });

  it("never promotes another path of a host whose page was read and no longer names the town", async () => {
    // coeymans.org taken over by a content farm: the re-check reads it, finds no town.
    const { db, site } = await setup(
      `(20, '1', 'http://coeymans.org/index.php', NULL, 'wikidata', '2026-10-01', 'accepted',
        '2026-12-23T03:00:00Z', '[]')`,
    );
    const fn = (() =>
      Promise.resolve(
        new Response(
          "<html><head><title>Home</title></head><body>Welcome to our website. News and events.</body></html>",
          {
            status: 200,
            headers: { "content-type": "text/html" },
          },
        ),
      )) as unknown as typeof fetch;
    const s = await verifyWebsiteCandidates(db, bucket, {
      limit: 5,
      candidateIds: [10],
      fetchImpl: fn,
      sleep: noSleep,
      now: () => NOW,
    });
    expect(s).toMatchObject({
      verdicts: { inconclusive: 1 },
      websitesWithdrawn: 1,
      websitesPromoted: 0,
    });
    expect(site()).toMatchObject({ candidate_id: null });
  });
});
