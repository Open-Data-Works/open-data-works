// A site our own checks saw parked, now behind a wall, is not accepted on its source's word:
// eldoradoil.gov was accepted as its owner's behind a 503 and turned out to be a parking page.
import { describe, it, expect } from "vitest";
import {
  FORMERLY_PARKED,
  UNLOADABLE_REF,
  externalQueue,
  recordExternalPages,
  verifyWebsiteCandidates,
} from "../website-verify.js";
import { migratedD1, seedGovernments } from "./sqlite-d1.js";
import { noSleep } from "./polite-test.js";

const NOW = new Date("2026-12-24T12:00:00Z");
const bucket = { put: () => Promise.resolve(null) } as unknown as R2Bucket;
const HOME = `<html><head><title>Town of Coeymans, New York</title></head><body>Town of Coeymans town board agenda minutes clerk New York</body></html>`;
const page = (status: number, body: string) =>
  (() =>
    Promise.resolve(
      new Response(body, { status, headers: { "content-type": "text/html" } }),
    )) as unknown as typeof fetch;
const WALL = page(403, "Forbidden");

async function setup(rows: string, website?: { url: string; id: number }) {
  const { db, sqlite } = await migratedD1();
  seedGovernments(sqlite, [{ id: "1", name: "TOWN OF COEYMANS", state: "NY", county: "ALBANY" }]);
  sqlite.exec(`
    INSERT INTO website_candidates
      (id, government_id, url, source, found_at, verdict, verified_at, reasons) VALUES ${rows};
  `);
  if (website)
    sqlite.exec(`INSERT INTO government_websites (government_id, website_url, status, candidate_id, updated_at)
      VALUES ('1', '${website.url}', 'found', ${website.id}, '2026-10-08')`);
  const row = (id: number) => {
    const r = sqlite
      .prepare("SELECT verdict, reasons FROM website_candidates WHERE id = ?")
      .get(id)!;
    return { verdict: r.verdict, reasons: JSON.parse(String(r.reasons)) as string[] };
  };
  const check = (id: number, fetchImpl: typeof fetch, at = NOW) =>
    verifyWebsiteCandidates(db, bucket, {
      limit: 5,
      candidateIds: [id],
      fetchImpl,
      sleep: noSleep,
      now: () => at,
    });
  return { db, sqlite, row, check };
}
const PARKED = `(10, '1', 'https://coeymans.gov/', 'cisa_dotgov', '2026-10-01', 'rejected', '2026-10-08', '["parked_domain","via:worker"]')`;

describe("a formerly parked site behind a wall", () => {
  it("is not accepted on the registry's word, and waits for an outside look", async () => {
    const { db, row, check } = await setup(PARKED);
    const s = await check(10, WALL);
    expect(s).toMatchObject({ verdicts: { inconclusive: 1 }, websitesFound: 0 });
    expect(row(10).reasons).toEqual(["blocked:http_403", FORMERLY_PARKED, "via:worker"]);
    const later = new Date("2027-01-10T00:00:00Z");
    expect((await externalQueue(db, 0, 10, later)).map((i) => i.id)).toEqual([10]);
  });
  it("still is not after another failure in between", async () => {
    const { row, check } = await setup(PARKED);
    await check(10, () => Promise.reject(new Error("timed out")));
    expect(row(10).verdict).toBe("unreachable");
    expect(row(10).reasons).toContain(FORMERLY_PARKED);
    await check(10, WALL);
    await check(10, WALL);
    expect(row(10).verdict).toBe("inconclusive");
  });
  it("is accepted once its page can be read as the government's, and stays so behind a wall", async () => {
    const { row, check } = await setup(PARKED);
    await check(10, page(200, HOME));
    expect(row(10).verdict).toBe("accepted");
    expect(row(10).reasons).not.toContain(FORMERLY_PARKED);
    await check(10, WALL);
    expect(row(10)).toMatchObject({ verdict: "accepted" });
  });
  it("holds for a page fetched from outside too", async () => {
    const { db, row } = await setup(PARKED);
    await recordExternalPages(
      db,
      bucket,
      [
        {
          candidateId: 10,
          page: {
            status: 503,
            finalUrl: "https://coeymans.gov/",
            contentType: "text/html",
            body: "Unavailable",
          },
        },
      ],
      "container",
      () => NOW,
    );
    expect(row(10).verdict).toBe("inconclusive");
  });
  it("holds for the same host listed by a directory (randalliowa.com)", async () => {
    const { row, check } = await setup(
      `(9, '1', 'http://www.coeymans.org', 'census', '2026-10-01', 'rejected', '2026-10-08', '["parked_domain","via:container"]'),
       (10, '1', 'http://www.coeymans.org/', 'directory', '2026-10-12', 'pending', NULL, NULL)`,
    );
    await check(10, WALL);
    expect(row(10)).toMatchObject({ verdict: "inconclusive" });
  });
});

describe("whose parking counts", () => {
  const CENSUS_PARKED = `(9, '1', 'http://www.coeymans.org', 'census', '2026-10-01', 'rejected', '2026-10-08', '["parked_domain"]')`;
  it("holds a listing of a page under the parked host", async () => {
    const { row, check } = await setup(
      `${CENSUS_PARKED}, (10, '1', 'http://www.coeymans.org/index.html', 'directory', '2026-10-12', 'pending', NULL, NULL)`,
    );
    await check(10, WALL);
    expect(row(10).verdict).toBe("inconclusive");
  });
  it.each([
    ["cisa_dotgov", "inconclusive"],
    ["directory", "accepted"],
    ["ai", "accepted"],
  ])("a mark copied from the other listing of the site: %s is %s", async (source, verdict) => {
    const { row, check } = await setup(
      `(10, '1', 'https://coeymans.gov/', '${source}', '2026-10-01', 'rejected', '2026-10-08', '["same_site_as:9","parked_domain"]')`,
    );
    await check(10, WALL);
    expect(row(10).verdict).toBe(verdict);
  });
  it.each([
    ["the current website, accepted on its host", '["host_name","civic_words","state"]', true],
    ["a website sent back for another look", '["requeued:x"]', false],
  ])("keeps %s", async (_, reasons, current) => {
    const { row, check } = await setup(
      `${CENSUS_PARKED}, (10, '1', 'https://www.coeymans.org/', 'directory', '2026-10-09', '${current ? "accepted" : "pending"}', '2026-10-20', '${reasons}')`,
      current ? { url: "https://www.coeymans.org/", id: 10 } : undefined,
    );
    await check(10, WALL);
    expect(row(10).verdict).toBe("accepted");
  });
  it("is not undone by old research on a site that will not load", async () => {
    const { sqlite, row, check } = await setup(
      `(10, '1', 'https://coeymans.org/', 'ai', '2026-10-01', 'rejected', '2026-10-08', '["parked_domain"]')`,
    );
    sqlite.exec(`UPDATE website_candidates SET source_ref = 'snapshot:1${UNLOADABLE_REF}';
      INSERT INTO flow_runs (flow, subject_id, status, note, ran_at)
        VALUES ('website_verify', '1', 'no_answer', 'https://coeymans.org/', '2026-12-20')`);
    const dead = (input: RequestInfo | URL) =>
      (input instanceof Request ? input.url : input.toString()).startsWith(
        "https://cloudflare-dns.com/",
      )
        ? Promise.resolve(Response.json({ Status: 0, Answer: [{ type: 1, data: "192.0.2.1" }] }))
        : Promise.reject(new Error("timed out"));
    await check(10, dead);
    expect(row(10).verdict).toBe("unreachable");
  });
});

describe("a site behind a wall that was not parked", () => {
  const accepted = async (rows: string) => {
    const { row, check } = await setup(rows);
    await check(10, WALL);
    expect(row(10).verdict).toBe("accepted");
    expect(row(10).reasons).not.toContain(FORMERLY_PARKED);
  };
  it("is accepted on its source as before", () =>
    accepted(
      `(10, '1', 'https://coeymans.gov/', 'cisa_dotgov', '2026-10-01', 'pending', NULL, NULL)`,
    ));
  it("is not judged by another host's parking, not even its bare one (two hosts, two sites)", () =>
    accepted(
      `(9, '1', 'https://coeymans.gov/', 'cisa_dotgov', '2026-10-01', 'rejected', '2026-10-08', '["parked_domain"]'),
       (10, '1', 'https://www.coeymans.gov/', 'directory', '2026-10-09', 'pending', NULL, NULL)`,
    ));
  it("is accepted when a researcher found it, after the parking", () =>
    accepted(
      `(9, '1', 'https://coeymans.gov/', 'cisa_dotgov', '2026-10-01', 'rejected', '2026-10-08', '["parked_domain"]'),
       (10, '1', 'https://coeymans.gov', 'ai', '2026-10-09', 'pending', NULL, NULL)`,
    ));
  it("keeps a website read as the government's since another listing was parked", async () => {
    const { row, check } = await setup(
      `(9, '1', 'http://coeymans.org', 'census', '2026-10-01', 'rejected', '2026-10-08', '["parked_domain"]'),
       (10, '1', 'https://coeymans.org/', 'directory', '2026-10-09', 'accepted', '2026-10-20', '["title_phrase","via:worker"]')`,
      { url: "https://coeymans.org/", id: 10 },
    );
    // Twice: the first wall replaces the page's evidence with the directory's word.
    for (let i = 0; i < 2; i++) await check(10, WALL);
    expect(row(10).verdict).toBe("accepted");
  });
});

describe("a www twin that is parked", () => {
  it("says nothing about the listed host, which was only down", async () => {
    const { row, check } = await setup(
      `(10, '1', 'https://www.coeymans.gov/', 'cisa_dotgov', '2026-10-01', 'pending', NULL, NULL)`,
    );
    const lander = (input: RequestInfo | URL) => {
      const u = new URL(input instanceof Request ? input.url : input.toString());
      if (u.hostname !== "coeymans.gov") return Promise.reject(new Error("connection reset"));
      const r = new Response(
        "<title>coeymans.gov</title><body>This domain is parked free, courtesy of GoDaddy. Buy this domain</body>",
        { headers: { "content-type": "text/html" } },
      );
      Object.defineProperty(r, "url", { value: u.toString() });
      return Promise.resolve(r);
    };
    await check(10, lander);
    expect(row(10)).toMatchObject({ verdict: "unreachable" });
    await check(10, WALL);
    expect(row(10).verdict).toBe("accepted");
  });
});

describe("a location block", () => {
  it.each(["https://geoblocked.im/", "https://geoblocked.im/blocked"])(
    "is a wall in front of a registered .gov, never its address: %s",
    async (wall) => {
      const { sqlite, row, check } = await setup(
        `(10, '1', 'https://coeymans.gov/', 'cisa_dotgov', '2026-10-01', 'pending', NULL, NULL)`,
      );
      const blocked = (() => {
        const r = new Response("<title>Access restricted</title>", {
          headers: { "content-type": "text/html" },
        });
        Object.defineProperty(r, "url", { value: wall });
        return Promise.resolve(r);
      }) as unknown as typeof fetch;
      await check(10, blocked);
      expect(row(10)).toEqual({
        verdict: "accepted",
        reasons: ["registry_owner", "blocked:location", "via:worker"],
      });
      const site = sqlite.prepare("SELECT website_url FROM government_websites").get();
      expect(site).toEqual({ website_url: "https://coeymans.gov/" });
    },
  );
});
