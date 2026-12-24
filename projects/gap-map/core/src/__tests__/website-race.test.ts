import { describe, it, expect } from "vitest";
import { verifyWebsiteCandidates } from "../website-verify.js";
import { migratedD1, seedGovernments } from "./sqlite-d1.js";

// Two overlapping runs (Parker AZ, 2026-11-28): one gives the town its county's page while the
// other, which read "no website" when it started, is still fetching the town's own site.
const OWN = "https://www.townofoakmere.org/";
const COUNTY = "https://www.thornbury.gov/360/Town-of-Oakmere";
const PAGE = `<title>Town of Oakmere</title><nav>Agendas Minutes Clerk Council Permits</nav>
  <p>Town of Oakmere, Indiana</p>`;

/** Checks candidate 2 (`mine`) while another run makes candidate 1 (`theirs`) the website. */
async function race(mine: string, theirs: string, then = "", before = "") {
  const { db, sqlite } = await migratedD1();
  seedGovernments(sqlite, [{ id: "g1", name: "TOWN OF OAKMERE" }]);
  sqlite.exec("UPDATE governments SET gov_type = 'municipal'");
  sqlite.exec(`INSERT INTO website_candidates (id, government_id, url, source, found_at, verdict)
    VALUES (1, 'g1', '${theirs}', 'directory', '2026-10-01', 'accepted'),
           (2, 'g1', '${mine}', 'directory', '2026-10-01', 'pending')`);
  if (before) sqlite.exec(before);
  let raced = false;
  const fetchImpl = ((url: string) => {
    if (!raced) {
      raced = true;
      sqlite.exec(`INSERT INTO government_websites
        (government_id, website_url, status, candidate_id, checked_at, updated_at)
        VALUES ('g1', '${theirs}', 'found', 1, '2026-11-28', '2026-11-28')
        ON CONFLICT (government_id) DO UPDATE SET website_url = excluded.website_url,
          status = 'found', candidate_id = 1`);
      if (then) sqlite.exec(then);
    }
    const missing = url !== mine; // robots.txt, and the made-up page a deeper address is held to
    const res = new Response(missing ? "" : PAGE, {
      status: missing ? 404 : 200,
      headers: { "content-type": "text/html" },
    });
    Object.defineProperty(res, "url", { value: url });
    return Promise.resolve(res);
  }) as unknown as typeof fetch;
  const summary = await verifyWebsiteCandidates(db, { put: () => Promise.resolve() } as never, {
    limit: 1,
    candidateIds: [2],
    fetchImpl,
    sleep: () => Promise.resolve(),
    now: () => new Date("2026-11-28T05:54:16Z"),
  });
  const site = sqlite
    .prepare("SELECT website_url, candidate_id, status FROM government_websites")
    .all()[0];
  return { summary, site };
}

describe("a website another run wrote while this one was reading", () => {
  it("gives way to the government's own, better-ranked site", async () => {
    const { summary, site } = await race(OWN, COUNTY);
    expect(summary.verdicts).toEqual({ accepted: 1 });
    expect(site).toMatchObject({ website_url: OWN, candidate_id: 2, status: "found" });
    expect(summary.websitesFound).toBe(1);
  });

  it("stays when this run's page ranks no better", async () => {
    const { summary, site } = await race(COUNTY, OWN);
    expect(summary.verdicts).toEqual({ accepted: 1 });
    expect(site).toMatchObject({ website_url: OWN, candidate_id: 1 });
    expect(summary.websitesFound).toBe(0);
  });

  it("gives way when the other run moved the same candidate to a worse page", async () => {
    const { site } = await race(
      OWN,
      COUNTY,
      "",
      `INSERT INTO government_websites
         (government_id, website_url, status, candidate_id, checked_at, updated_at)
       VALUES ('g1', 'https://www.oakmere-in.gov/', 'found', 1, '2026-10-01', '2026-10-01')`,
    );
    expect(site).toMatchObject({ website_url: OWN, candidate_id: 2 });
  });

  it("takes the website when the other run has withdrawn it again", async () => {
    // Nothing stands then, so the ordinary write takes it.
    const { site } = await race(
      OWN,
      COUNTY,
      "UPDATE government_websites SET status = 'unresolved', candidate_id = NULL, website_url = NULL",
    );
    expect(site).toMatchObject({ website_url: OWN, candidate_id: 2 });
  });
});
