import { describe, it, expect } from "vitest";
import {
  PROBE_OUTCOMES,
  PROBE_PATTERNS,
  parseProbe,
  probeHostnames,
  recordProbe,
  siteHost,
} from "../address-probe.js";
import { listGovernments } from "../governments.js";
import { refreshNoneStatus } from "../website-absence.js";
import { migratedD1, seedGovernments } from "./sqlite-d1.js";

const hosts = (name: string, state: string, gov_type = "township") =>
  probeHostnames({ name, state, gov_type }, { allPatterns: true }).map((h) => h.host);

describe("probeHostnames", () => {
  // Real township websites from the calibration sample (2026-10-10).
  it.each([
    ["TOWNSHIP OF NEWARK", "OH", "newarktwp.com"],
    ["TOWNSHIP OF WOODWARD", "PA", "woodwardtownshippa.org"],
    ["CHARTER TOWNSHIP OF HURON", "MI", "hurontownship-mi.gov"],
    ["TOWNSHIP OF BELPRE", "OH", "belpretownshipohio.gov"],
    ["TOWN OF KEWASKUM", "WI", "townofkewaskumwi.gov"],
    ["TOWNSHIP OF ROBINSON", "PA", "robinsonpa.gov"],
    ["TOWNSHIP OF MOUNT VERNON", "IL", "mountvernontownshipil.org"],
    ["TOWNSHIP OF WASHINGTON", "NJ", "twpofwashington.us"],
    ["TOWNSHIP OF DERRY", "PA", "derrytownship.org"],
  ])("%s, %s → %s", (name, state, host) => expect(hosts(name, state)).toContain(host));

  it("never offers a short bare name alone", () => {
    const h = hosts("TOWNSHIP OF YORK", "OH");
    expect(h).not.toContain("york.com");
    expect(h).toContain("yorkoh.com");
    expect(h).toContain("yorktownship.org");
  });

  it("keeps only the calibrated patterns by default", () => {
    const gov = { name: "TOWNSHIP OF NEWARK", state: "OH", gov_type: "township" };
    const kept = probeHostnames(gov);
    expect(kept.length).toBeLessThan(probeHostnames(gov, { allPatterns: true }).length);
    for (const h of kept) expect(PROBE_PATTERNS).toContain(h.pattern);
    expect(kept.map((h) => h.host)).toContain("newarktwp.com");
  });

  it("labels each host with its pattern and repeats none", () => {
    const list = probeHostnames(
      { name: "TOWNSHIP OF NEWARK", state: "OH", gov_type: "township" },
      { allPatterns: true },
    );
    expect(new Set(list.map((h) => h.host)).size).toBe(list.length);
    expect(list.find((h) => h.host === "newarktwp.com")?.pattern).toBe("name+type||com");
    for (const h of list) expect(h.host).toMatch(/^[a-z0-9-]+\.(org|com|gov|net|us)$/);
  });

  it("compares websites by host without www", () => {
    expect(siteHost("https://www.derrytownship.org/about")).toBe("derrytownship.org");
    expect(siteHost("not a url")).toBe("");
  });
});

describe("listGovernments (real SQL)", () => {
  it("filters by state, type and status, most populous first", async () => {
    const { db, sqlite } = await migratedD1();
    seedGovernments(sqlite, [
      { id: "1", name: "A", state: "OH", status: "unresolved", population: 10 },
      { id: "2", name: "B", state: "OH", status: "none_found", population: 50 },
      { id: "3", name: "C", state: "OH", status: "found", population: 90 },
      { id: "4", name: "D", state: "IN", status: "unresolved", population: 99 },
    ]);
    const r = await listGovernments(db, {
      state: "OH",
      govType: "township",
      statuses: ["unresolved", "none_found"],
      limit: 10,
    });
    expect(r.map((g) => g.id)).toEqual(["2", "1"]);
    expect((await listGovernments(db, { limit: 9999 })).length).toBe(4);
  });
});

describe("parseProbe", () => {
  it("accepts a report and refuses malformed results", () => {
    const ok = parseProbe({
      ran_by: "probe-addresses.mjs",
      results: [{ government_id: "1", tried: 30, unknown: 0, proposed: [] }],
    });
    expect(ok.ok).toBe(true);
    const bad = parseProbe({
      ran_by: "x",
      results: [{ government_id: "1", tried: 30, unknown: 0, proposed: ["ftp://x"] }],
    });
    expect(bad).toMatchObject({ ok: false });
    expect(parseProbe({ results: [] })).toMatchObject({ ok: false });
  });
});

describe("recordProbe (real SQL)", () => {
  async function setup() {
    const { db, sqlite } = await migratedD1();
    seedGovernments(sqlite, [
      { id: "1", name: "TOWNSHIP OF A" },
      { id: "2", name: "TOWNSHIP OF B" },
      { id: "3", name: "TOWNSHIP OF C" },
    ]);
    const bucket = { put: () => Promise.resolve(null) } as unknown as R2Bucket;
    const status = (id: string) =>
      sqlite
        .prepare(
          `SELECT COALESCE((SELECT status FROM government_websites WHERE government_id = ?1), 'unresolved') s`,
        )
        .get(id)?.s;
    return { db, sqlite, bucket, status };
  }
  const input = {
    ranBy: "probe-addresses.mjs@test",
    calibration: { state: "IN", govType: "township", sample: 100, recall: 0.8 },
    results: [
      { governmentId: "1", tried: 40, unknown: 0, proposed: [] },
      { governmentId: "2", tried: 40, unknown: 0, proposed: ["https://btownship.org/"] },
      { governmentId: "3", tried: 40, unknown: 2, proposed: [] },
      { governmentId: "9", tried: 40, unknown: 0, proposed: [] },
    ],
  };

  it("proposes what answered, records absence only where every lookup was answered", async () => {
    const { db, sqlite, bucket, status } = await setup();
    const r = await recordProbe(db, bucket, input, JSON.stringify(input));
    expect(r.evidence).toBe("probe");
    expect(r.counts).toEqual({
      proposed: 1,
      duplicate: 0,
      absent: 1,
      undecided: 1,
      unknown_government: 1,
    });
    for (const k of Object.keys(r.counts)) expect(PROBE_OUTCOMES as readonly string[]).toContain(k);
    expect(status("1")).toBe("none_found");
    expect(status("3")).toBe("unresolved");
    expect(
      sqlite.prepare(`SELECT source, url FROM website_candidates WHERE government_id = '2'`).get(),
    ).toEqual({ source: "guess", url: "https://btownship.org/" });
    // The probe's settled governments leave the worklist; the undecided one stays.
    const left = await listGovernments(db, { unprobed: true, limit: 10 });
    expect(left.map((g) => g.id)).toEqual(["3"]);
    // A guess a county's page named is no probe: the government stays on the worklist.
    sqlite.exec(`INSERT INTO website_candidates (government_id, url, source, source_ref, found_at)
      VALUES ('3', 'https://c.example/', 'guess', 'hosted_page:9', '2026-12-22')`);
    expect((await listGovernments(db, { unprobed: true, limit: 10 })).map((g) => g.id)).toEqual([
      "3",
    ]);
  });

  it("records no absence from a run whose calibration was too weak", async () => {
    const { db, bucket, status } = await setup();
    const weak = {
      ...input,
      calibration: { state: "IN", govType: "township", sample: 100, recall: 0.5 },
    };
    const r = await recordProbe(db, bucket, weak, JSON.stringify(weak));
    expect(r.counts).toMatchObject({ absent: 0, proposed: 1, undecided: 2 });
    expect(status("1")).toBe("unresolved");
  });

  async function withWikipediaBlanks(found: number) {
    const ctx = await setup();
    // 40 more Indiana townships whose Wikipedia infobox is empty; `found` of them do have a site.
    const extra = Array.from({ length: 40 }, (_, i) => ({
      id: `w${i}`,
      name: `TOWNSHIP OF W${i}`,
      status: i < found ? "found" : "unresolved",
    }));
    seedGovernments(ctx.sqlite, extra, { snapshot: false });
    for (const g of extra) {
      ctx.sqlite
        .prepare(
          `INSERT INTO website_absences (government_id, source, publisher, source_ref, found_at)
           VALUES (?, 'directory', 'directory_in_wikipedia', 'snapshot:5', '2026-10-11')`,
        )
        .all(g.id);
    }
    return ctx;
  }
  const strongCal = { state: "IN", govType: "township", sample: 100, recall: 0.9 };

  it("records a strong miss where the probe and Wikipedia are both measured reliable", async () => {
    const { db, sqlite, bucket, status } = await withWikipediaBlanks(1); // 1/40 = 2.5% stale
    const strong = { ...input, calibration: strongCal };
    const r = await recordProbe(db, bucket, strong, JSON.stringify(strong));
    expect(r.evidence).toBe("strong");
    expect(r.wikipediaStale).toBeCloseTo(0.025);
    expect(
      sqlite.prepare(`SELECT publisher FROM website_absences WHERE government_id = '1'`).get(),
    ).toEqual({ publisher: "address_probe_strong" });
    // No directory needed on this path: strong miss + empty infobox + the county's site read
    // with no page for it confirms.
    for (const publisher of ["directory_in_wikipedia", "directory_in_county_pages"]) {
      sqlite
        .prepare(
          `INSERT INTO website_absences (government_id, source, publisher, source_ref, found_at)
           VALUES ('1', 'directory', ?, 'snapshot:5', '2026-10-11')`,
        )
        .all(publisher);
    }
    await refreshNoneStatus(db, ["1"], "2026-10-11T00:00:00.000Z");
    expect(status("1")).toBe("confirmed_none");
  });

  it("measures Wikipedia's stale rate on the run's government type only", async () => {
    const { db, sqlite, bucket } = await withWikipediaBlanks(1);
    // Stale city blanks in the same state do not count against the townships.
    sqlite.prepare(`UPDATE governments SET gov_type = 'municipal' WHERE id IN ('w2', 'w3')`).all();
    sqlite
      .prepare(
        `INSERT OR REPLACE INTO government_websites (government_id, status, updated_at) SELECT id, 'found', 'x' FROM governments WHERE id IN ('w2', 'w3')`,
      )
      .all();
    const strong = { ...input, calibration: strongCal };
    const r = await recordProbe(db, bucket, strong, JSON.stringify(strong));
    expect(r.evidence).toBe("strong");
    expect(r.wikipediaStale).toBeCloseTo(1 / 38);
  });

  it.each([
    ["Wikipedia blanks too stale", 3, 0.9], // 3/40 = 7.5%
    ["probe recall below 85%", 0, 0.8],
  ])("stays an ordinary miss when %s", async (_l, found, recall) => {
    const { db, bucket } = await withWikipediaBlanks(found);
    const run = { ...input, calibration: { ...strongCal, recall } };
    const r = await recordProbe(db, bucket, run, JSON.stringify(run));
    expect(r.evidence).toBe("probe");
  });

  it("does nothing for a report it already stored", async () => {
    const { db, bucket } = await setup();
    const raw = JSON.stringify(input);
    await recordProbe(db, bucket, input, raw);
    const again = await recordProbe(db, bucket, input, raw);
    expect(again.duplicate).toBe(true);
  });
});
