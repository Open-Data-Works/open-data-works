// A page for a small city on a neighbouring city's site is the neighbour's page, not the city's
// website (2026-12-18 hand check: Golva ND on the City of Beach's site; Desk ruling
// odw-essentials-standard-strict). A joint site, and a county-hosted page, keep their own rules.
import { describe, it, expect } from "vitest";
import {
  PEER_GOVERNMENT_SITE,
  applyPeerSiteGuard,
  verifyWebsiteCandidates,
  type CheckResult,
  type GovernmentRow,
} from "../website-verify.js";
import { migratedD1, seedGovernments } from "./sqlite-d1.js";
import { noSleep } from "./polite-test.js";

const NOW = new Date("2026-12-18T12:00:00Z");
const bucket = { put: () => Promise.resolve(null) } as unknown as R2Bucket;

const GOLVA: GovernmentRow = {
  id: "1",
  name: "CITY OF GOLVA",
  gov_type: "municipal",
  state: "ND",
  county_name: "GOLDEN VALLEY",
  website_candidate_id: null,
};

// The shape of the failing page: the host city's CivicPlus chrome, a contact block, the small
// city's officers and meeting day.
const GOLVA_PAGE = `<html><head><title>Golva | Beach, ND</title></head><body>
  <nav><a>Home</a><a>Government</a><a>Residents</a><a>Agendas &amp; Minutes</a></nav>
  <h1>Golva</h1><p>Contact Golva PO Box 147 Golva, ND 58632 Phone: 701-555-0144</p>
  <p>Golva became an incorporated City in 1947. The City of Golva council meets the second Monday
  of the month. Mayor, City Auditor, Council Members.</p>
  <footer>Beach City Hall 153 East Main Street Beach, ND 58621 Ordinance Book</footer>
  </body></html>`;

const result = (
  govId: string,
  finalUrl: string,
  over: Partial<CheckResult["assessment"]> = {},
): CheckResult => ({
  via: "worker",
  candidate: {
    id: Number(govId) * 10,
    government_id: govId,
    url: finalUrl,
    source: "directory",
    evidence_r2_key: null,
    final_url: null,
    reasons: null,
    source_ref: null,
  },
  page: { status: 200, finalUrl, contentType: "text/html", body: GOLVA_PAGE },
  assessment: {
    verdict: "accepted",
    score: 0.65,
    reasons: ["title_name", "text_name", "civic_words", "directory_listed"],
    title: "Golva | Beach, ND",
    ...over,
  },
  evidenceKey: null,
});

async function setup(ownerUrl = "http://www.beachnd.com/", ownerType = "municipal") {
  const { db, sqlite } = await migratedD1();
  seedGovernments(sqlite, [
    { id: "1", name: "CITY OF GOLVA", state: "ND", county: "GOLDEN VALLEY" },
    { id: "2", name: "CITY OF BEACH", state: "ND", county: "GOLDEN VALLEY" },
    { id: "3", name: "GOLDEN VALLEY COUNTY", state: "ND", county: "GOLDEN VALLEY" },
  ]);
  sqlite.exec(`UPDATE governments SET gov_type = 'municipal' WHERE id IN ('1', '2');
               UPDATE governments SET gov_type = 'county' WHERE id = '3';`);
  sqlite.exec(`UPDATE governments SET gov_type = '${ownerType}' WHERE id = '2'`);
  sqlite
    .prepare(
      `INSERT INTO website_candidates (id, government_id, url, source, found_at, verdict, reasons)
       VALUES (20, '2', ?, 'census', '2026-10-01', 'accepted', '["title_phrase"]')`,
    )
    .all(ownerUrl);
  sqlite
    .prepare(
      `INSERT INTO government_websites (government_id, website_url, status, candidate_id, updated_at)
       VALUES ('2', ?, 'found', 20, '2026-10-02')`,
    )
    .all(ownerUrl);
  return { db, sqlite };
}

const govs = new Map([["1", GOLVA]]);

describe("applyPeerSiteGuard (real SQL)", () => {
  it("rejects a page on another city's site", async () => {
    const { db } = await setup();
    const [r] = await applyPeerSiteGuard(
      db,
      [result("1", "https://www.beachnd.com/2150/Golva")],
      govs,
    );
    expect(r!.assessment.verdict).toBe("rejected");
    expect(r!.assessment.score).toBe(0);
    expect(r!.assessment.reasons[0]).toBe(`${PEER_GOVERNMENT_SITE}2`);
    // The listing's word does not survive: the page is the neighbour's.
    expect(r!.assessment.reasons).not.toContain("directory_listed");
  });

  it("matches the owner's root whatever its scheme, www. or trailing slash", async () => {
    for (const owner of [
      "https://beachnd.com",
      "http://beachnd.com/",
      "https://www.beachnd.com/",
    ]) {
      const { db } = await setup(owner);
      const [r] = await applyPeerSiteGuard(
        db,
        [result("1", "https://beachnd.com/2150/Golva")],
        govs,
      );
      expect(r!.assessment.verdict, owner).toBe("rejected");
    }
  });

  it("keeps a page on a host that carries the government's own name", async () => {
    const { db } = await setup("https://www.golvand.com/");
    const [r] = await applyPeerSiteGuard(db, [result("1", "https://www.golvand.com/about")], govs);
    expect(r!.assessment.verdict).toBe("accepted");
  });

  it("keeps a joint site's homepage (two governments, one site)", async () => {
    const { db } = await setup();
    const [r] = await applyPeerSiteGuard(db, [result("1", "https://www.beachnd.com/")], govs);
    expect(r!.assessment.verdict).toBe("accepted");
  });

  it("keeps a page when the host's root is nobody's website, or only a page of it is", async () => {
    const { db } = await setup("https://www.beachnd.com/1/Home");
    const [r] = await applyPeerSiteGuard(
      db,
      [result("1", "https://www.beachnd.com/2150/Golva")],
      govs,
    );
    expect(r!.assessment.verdict).toBe("accepted");
  });

  it("leaves a county-hosted page to the county rules", async () => {
    const { db } = await setup("https://www.goldenvalleycountynd.gov/", "county");
    const [r] = await applyPeerSiteGuard(
      db,
      [result("1", "https://www.goldenvalleycountynd.gov/golva")],
      govs,
    );
    expect(r!.assessment.verdict).toBe("accepted");
    // A county's site on a host without "county" in it is not a peer either.
    const { db: db2 } = await setup("https://www.gvnd.org/", "county");
    const [r2] = await applyPeerSiteGuard(db2, [result("1", "https://www.gvnd.org/golva")], govs);
    expect(r2!.assessment.verdict).toBe("accepted");
  });

  it("leaves the government's own website alone, and pages it did not read", async () => {
    const { db, sqlite } = await setup();
    sqlite.exec(`UPDATE government_websites SET government_id = '1' WHERE government_id = '2'`);
    const [own] = await applyPeerSiteGuard(
      db,
      [result("1", "https://www.beachnd.com/2150/Golva")],
      govs,
    );
    expect(own!.assessment.verdict).toBe("accepted");
    const { db: db2 } = await setup();
    const blocked = result("1", "https://www.beachnd.com/2150/Golva", {
      reasons: ["directory_listed", "blocked:http_403"],
    });
    const [b] = await applyPeerSiteGuard(db2, [blocked], govs);
    expect(b!.assessment.verdict).toBe("accepted");
  });

  it("only looks at accepted pages", async () => {
    const { db } = await setup();
    const [r] = await applyPeerSiteGuard(
      db,
      [result("1", "https://www.beachnd.com/2150/Golva", { verdict: "inconclusive" })],
      govs,
    );
    expect(r!.assessment.verdict).toBe("inconclusive");
    expect(r!.assessment.reasons[0]).not.toMatch(/^peer_government_site/);
  });

  it("ignores a withdrawn owner website", async () => {
    const { db, sqlite } = await setup();
    sqlite.exec(`UPDATE government_websites SET status = 'unresolved' WHERE government_id = '2'`);
    const [r] = await applyPeerSiteGuard(
      db,
      [result("1", "https://www.beachnd.com/2150/Golva")],
      govs,
    );
    expect(r!.assessment.verdict).toBe("accepted");
  });

  it("checks many hosts at once within D1's parameter bound", async () => {
    const { db } = await setup();
    const many = Array.from({ length: 30 }, (_, i) =>
      result("1", `https://www.host${i}.example/golva`),
    );
    many.push(result("1", "https://www.beachnd.com/2150/Golva"));
    const out = await applyPeerSiteGuard(db, many, govs);
    expect(out.filter((r) => r.assessment.verdict === "rejected")).toHaveLength(1);
    expect(out.at(-1)!.assessment.verdict).toBe("rejected");
  });
});

describe("a verification run rejects the neighbour's page (real SQL)", () => {
  it("withdraws the website it held", async () => {
    const { db, sqlite } = await setup();
    sqlite.exec(`
      INSERT INTO website_candidates (id, government_id, url, source, found_at, verdict)
        VALUES (10, '1', 'https://www.beachnd.com/2150/Golva', 'directory', '2026-10-01', 'pending');
    `);
    // The page answers at its own path only (a site that answers every path is a soft 404).
    const fetchImpl = ((input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      return Promise.resolve(
        new URL(url).pathname === "/2150/Golva"
          ? new Response(GOLVA_PAGE, { status: 200, headers: { "content-type": "text/html" } })
          : new Response("not found", { status: 404 }),
      );
    }) as typeof fetch;
    await verifyWebsiteCandidates(db, bucket, {
      limit: 5,
      candidateIds: [10],
      fetchImpl,
      sleep: noSleep,
      now: () => NOW,
    });
    const c = sqlite.prepare("SELECT verdict, reasons FROM website_candidates WHERE id = 10").get();
    expect(c!.verdict).toBe("rejected");
    expect((JSON.parse(String(c!.reasons)) as string[])[0]).toBe(`${PEER_GOVERNMENT_SITE}2`);
    expect(
      sqlite.prepare("SELECT status FROM government_websites WHERE government_id = '1'").get(),
    ).not.toEqual({ status: "found" });
  });
});
