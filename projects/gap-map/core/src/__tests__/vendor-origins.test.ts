// 2026-11-30: 124 found websites still sat on a vendor origin after the origin-aware ranking
// shipped, and with the D1 connector down nothing could list them or the candidates behind them.
import { describe, it, expect } from "vitest";
import { MAX_VENDOR_ORIGIN_LIST, vendorOriginWebsites } from "../vendor-origins.js";
import { migratedD1, seedGovernments } from "./sqlite-d1.js";

async function setup() {
  const { db, sqlite } = await migratedD1();
  seedGovernments(sqlite, [
    { id: "1", name: "CITY OF INDEPENDENCE", state: "KY", population: 30000 },
    { id: "2", name: "TOWN OF EATONVILLE", state: "FL", population: 2000 },
    { id: "3", name: "TOWNSHIP OF SCOTT", state: "OH", population: 5000 },
    { id: "4", name: "TOWNSHIP OF TULLY", state: "OH", population: 4000 },
    { id: "5", name: "CITY OF GONE", state: "KY", population: 90000 },
    { id: "6", name: "VILLAGE OF PENDING", state: "OH", population: 100 },
  ]);
  sqlite.exec(`
    UPDATE governments SET is_active = 0 WHERE id = '5';
    INSERT INTO website_candidates
      (id, government_id, url, final_url, source, found_at, verdict, verified_at) VALUES
      (10, '1', 'https://cityofindependence.org/', 'https://ky-independence.civicplus.com/',
       'census', '2026-10-01', 'accepted', '2026-11-01'),
      (11, '1', 'https://ky-independence.civicplus.com/', NULL, 'ai', '2026-10-01', 'accepted', '2026-11-01'),
      (12, '1', 'https://old.example/', NULL, 'ai', '2026-10-01', 'rejected', '2026-11-01'),
      (13, '1', 'www.cityofindependence.org', NULL, 'census', '2026-10-01', 'accepted', '2026-11-01'),
      (20, '2', 'https://eatonville.wpenginepowered.com/', NULL, 'ai', '2026-10-01', 'accepted', '2026-11-01'),
      (21, '2', 'https://ggsc.gov/', 'https://eatonville.wpenginepowered.com/', 'ai', '2026-10-01', 'accepted', '2026-11-01'),
      (22, '2', 'https://townofeatonville.org/', NULL, 'ai', '2026-11-30', 'pending', NULL),
      (23, '2', 'https://eatonville-old.example/', NULL, 'ai', '2026-10-01', 'unreachable', '2026-11-01'),
      (30, '3', 'https://scotttwp.org/about/civicplus.com-migration', NULL, 'ai', '2026-10-01', 'accepted', '2026-11-01'),
      (40, '4', 'https://tully.example/', NULL, 'ai', '2026-10-01', 'accepted', '2026-11-01'),
      (50, '5', 'https://gone.civicplus.com/', NULL, 'ai', '2026-10-01', 'accepted', '2026-11-01'),
      (60, '6', 'https://pending.civicplus.com/', NULL, 'ai', '2026-10-01', 'pending', NULL);
    INSERT INTO government_websites (government_id, website_url, status, candidate_id, updated_at) VALUES
      ('1', 'https://KY-Independence.CivicPlus.com/', 'found', 10, '2026-11-01'),
      ('2', 'https://eatonville.wpenginepowered.com/', 'found', 20, '2026-11-01'),
      ('3', 'https://scotttwp.org/about/civicplus.com-migration', 'found', 30, '2026-11-01'),
      ('4', 'https://tully.example/', 'found', 40, '2026-11-01'),
      ('5', 'https://gone.civicplus.com/', 'found', 50, '2026-11-01'),
      ('6', NULL, 'unresolved', NULL, '2026-11-01');
  `);
  return { db, sqlite };
}

describe("vendorOriginWebsites", () => {
  it("lists active found websites on a vendor origin, most populous first, with accepted candidates", async () => {
    const { db } = await setup();
    const { items, done } = await vendorOriginWebsites(db, { limit: 100 });
    expect(done).toBe(true);
    expect(items.map((i) => i.government_id)).toEqual(["1", "2"]);
    expect(items[0]).toMatchObject({
      name: "CITY OF INDEPENDENCE",
      state: "KY",
      candidate_id: 10,
      accepted: [
        { id: 10, url: "https://cityofindependence.org/", own_domain: true, source: "census" },
        { id: 11, url: "https://ky-independence.civicplus.com/", own_domain: false },
        // A Census website is stored as given, often a bare host: still the government's domain.
        { id: 13, url: "www.cityofindependence.org", own_domain: true },
      ],
    });
    // A host without the government's name only ties the origin: re-verifying keeps the origin,
    // so it is no own-domain candidate and the government still needs research.
    expect(items[1]?.accepted).toEqual([
      expect.objectContaining({ id: 20, own_domain: false }),
      expect.objectContaining({ id: 21, own_domain: false }),
    ]);
    expect(items[0]?.pending).toEqual([]);
  });

  // 2026-11-30: research proposed townofeatonville.org-like domains for governments on a vendor
  // origin; the cron never checks a pending candidate of a government that has a website, so the
  // worklist must show it for a check by id.
  it("lists pending candidates apart from accepted ones, and no other verdicts", async () => {
    const { db } = await setup();
    const { items } = await vendorOriginWebsites(db, { state: "FL", limit: 100 });
    expect(items[0]?.pending).toEqual([
      {
        id: 22,
        url: "https://townofeatonville.org/",
        final_url: null,
        source: "ai",
        verified_at: null,
        own_domain: true,
      },
    ]);
    expect(items[0]?.accepted.map((c) => c.id)).toEqual([20, 21]);
  });

  it("filters by state", async () => {
    const { db } = await setup();
    const { items } = await vendorOriginWebsites(db, { state: "FL", limit: 100 });
    expect(items.map((i) => i.government_id)).toEqual(["2"]);
  });

  it("pages by SQL rows: a short page is the last", async () => {
    const { db } = await setup();
    const first = await vendorOriginWebsites(db, { limit: 1 });
    expect(first).toMatchObject({ done: false, items: [{ government_id: "1" }] });
    // Scott (row 2) matches the SQL prefilter only through its path: an empty page, not done.
    const second = await vendorOriginWebsites(db, { limit: 1, offset: 1 });
    expect(second).toEqual({ items: [], done: false, limit: 1 });
    const third = await vendorOriginWebsites(db, { limit: 1, offset: 2 });
    expect(third.items.map((i) => i.government_id)).toEqual(["2"]);
    expect((await vendorOriginWebsites(db, { limit: 1, offset: 3 })).done).toBe(true);
  });

  it("caps the page size", async () => {
    const { db } = await setup();
    const { items } = await vendorOriginWebsites(db, { limit: MAX_VENDOR_ORIGIN_LIST * 10 });
    expect(items).toHaveLength(2);
    expect((await vendorOriginWebsites(db, { limit: 9999 })).limit).toBe(MAX_VENDOR_ORIGIN_LIST);
  });

  it("looks candidates up in chunks for a page of many governments", async () => {
    const { db, sqlite } = await migratedD1();
    const govs = Array.from({ length: 200 }, (_, i) => ({
      id: String(1000 + i),
      name: `TOWN ${i}`,
      population: 1000 - i,
    }));
    seedGovernments(sqlite, govs);
    for (const g of govs) {
      sqlite
        .prepare(
          `INSERT INTO website_candidates (id, government_id, url, source, found_at, verdict)
           VALUES (?, ?, ?, 'ai', '2026-10-01', 'accepted')`,
        )
        .all(Number(g.id), g.id, `https://t${g.id}.civicplus.com/`);
      sqlite
        .prepare(
          `INSERT INTO government_websites (government_id, website_url, status, candidate_id, updated_at)
           VALUES (?, ?, 'found', ?, '2026-11-01')`,
        )
        .all(g.id, `https://t${g.id}.civicplus.com/`, Number(g.id));
    }
    const { items, done } = await vendorOriginWebsites(db, { limit: 500 });
    expect(done).toBe(true);
    expect(items).toHaveLength(200);
    expect(
      items.every((i) => i.accepted.length === 1 && i.accepted[0]?.id === i.candidate_id),
    ).toBe(true);
  });
});
