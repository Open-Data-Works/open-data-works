import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import {
  MAX_REDISCOVERY_MEETING_PAGES,
  REDISCOVERY_OUTCOMES,
  UNREAD_MEETING_PLATFORMS,
  newPlatformLinks,
  platformKey,
  platformPortalUrl,
  unreadPlatformsOn,
  platformLinksOn,
  discoveryCursor,
  discoveryTargets,
  parseDiscoveryCursor,
  rediscoveryResearchItem,
  rediscoveryTargets,
  researchFiles,
} from "../meetings-rediscover.js";
import { governingStaleness } from "../meetings-stale.js";
import { parseEssentialsResearch } from "../essentials-research.js";
import { migratedD1, seedGovernments } from "./sqlite-d1.js";

const readText = readFileSync as unknown as (path: URL, encoding: "utf8") => string;

// Rockport TX's homepage (2026-12-20), cut down: its old AgendaCenter, the CivicClerk portal it
// moved to, and links that name no platform we read.
const HOME = `
<a href="/AgendaCenter">Agendas &amp; Minutes</a>
<a href="https://rockporttx.portal.civicclerk.com/">Meetings Portal</a>
<a href="https://rockporttx.portal.civicclerk.com/event/12/files">A meeting</a>
<a href="https://rockporttx.civicclerk.com/web/home.aspx">Old CivicClerk</a>
<a href="https://www.facebook.com/rockport">Facebook</a>
<a href="https://www.aransascountytx.gov/AgendaCenter">County agendas</a>
<a href="https://urldefense.com/v3/__https://rockport.legistar.com/Calendar.aspx__;!!x">Legistar</a>
<a href="https://pub-rockport.escribemeetings.com/?Year=2026">eScribe</a>`;

describe("platformLinksOn", () => {
  it("finds one link per tenant of a platform we read, resolved and unwrapped", () => {
    const links = platformLinksOn(HOME, "https://www.rockporttx.gov/");
    expect(links.map((l) => [l.platform, l.tenant, l.text])).toEqual([
      ["agendacenter", "https://www.rockporttx.gov", "Agendas & Minutes"],
      ["civicclerk", "rockporttx", "Meetings Portal"],
      ["agendacenter", "https://www.aransascountytx.gov", "County agendas"],
      ["legistar", "rockport", "Legistar"],
      ["escribe", "pub-rockport", "eScribe"],
    ]);
    expect(links[1]).toMatchObject({
      url: "https://rockporttx.portal.civicclerk.com/",
      foundOn: "https://www.rockporttx.gov/",
    });
  });
  it("finds nothing on a page with no platform link", () => {
    expect(platformLinksOn("<p>No links</p><a href='#top'>Top</a>", "https://x.gov/")).toEqual([]);
    expect(platformLinksOn("", "https://x.gov/")).toEqual([]);
  });
});

describe("newPlatformLinks", () => {
  const links = platformLinksOn(HOME, "https://www.rockporttx.gov/");
  it("keeps tenants that are not yet sources, AgendaCenter only on the government's own host", () => {
    const out = newPlatformLinks(
      links,
      [{ platform: "agendacenter", tenant: "https://www.rockporttx.gov" }],
      "https://www.rockporttx.gov/",
    );
    expect(out.map((l) => platformKey(l.platform, l.tenant))).toEqual([
      "civicclerk|rockporttx",
      "legistar|rockport",
      "escribe|pub-rockport",
    ]);
  });
  it("matches known sources across www/apex and letter case", () => {
    const out = newPlatformLinks(
      links,
      [
        { platform: "agendacenter", tenant: "https://rockporttx.gov" },
        { platform: "civicclerk", tenant: "RockportTX" },
        { platform: "legistar", tenant: "rockport" },
        { platform: "escribe", tenant: "pub-rockport" },
        { platform: "unknown", tenant: "x" },
      ],
      "https://rockporttx.gov",
    );
    expect(out).toEqual([]);
  });
  it("keeps the AgendaCenter of a website it is the government's own", () => {
    const out = newPlatformLinks(links, [], "https://rockporttx.gov/");
    expect(out.map((l) => l.platform)).toContain("agendacenter");
    expect(out.filter((l) => l.platform === "agendacenter")).toHaveLength(1);
  });
});

describe("platformPortalUrl", () => {
  it("is the platform's front page for the tenant, which meetingTenant reads back", () => {
    expect(platformPortalUrl("civicclerk", "hapevillega")).toBe(
      "https://hapevillega.portal.civicclerk.com/",
    );
    expect(platformPortalUrl("legistar", "rockport")).toBe(
      "https://rockport.legistar.com/Calendar.aspx",
    );
    expect(platformPortalUrl("escribe", "pub-rockport")).toBe(
      "https://pub-rockport.escribemeetings.com/",
    );
    expect(platformPortalUrl("agendacenter", "https://www.x.gov")).toBe(
      "https://www.x.gov/AgendaCenter",
    );
    for (const l of platformLinksOn(HOME, "https://www.rockporttx.gov/")) {
      const back = platformLinksOn(
        `<a href="${platformPortalUrl(l.platform, l.tenant)}">x</a>`,
        "https://a.gov/",
      );
      expect(back.map((b) => platformKey(b.platform, b.tenant))).toEqual([
        platformKey(l.platform, l.tenant),
      ]);
    }
  });
  it("proposes the front page, not a deep link the page had", () => {
    const [link] = platformLinksOn(
      '<a href="https://hapevillega.portal.civicclerk.com/event/1139/media.">Video</a>',
      "http://www.hapeville.org/",
    );
    const item = rediscoveryResearchItem(
      { government_id: "102198", website_candidate_id: 1, governing_latest: "2019-11-19" },
      link!,
    );
    expect(item.url).toBe("https://hapevillega.portal.civicclerk.com/");
    expect(item.evidence[0]!.note).toContain("event/1139/media.");
  });
  it("says in the note that the source holds no meeting", () => {
    const [link] = platformLinksOn(
      '<a href="https://x.portal.civicclerk.com/">Portal</a>',
      "https://x.gov/",
    );
    const item = rediscoveryResearchItem(
      {
        government_id: "1",
        website_candidate_id: 1,
        governing_latest: null,
        reason: "source_empty",
      },
      link!,
    );
    expect(item.note).toContain("no meeting was loaded from it");
  });
  it("keeps a link carrying an address or a token out of the stored note", () => {
    const [link] = platformLinksOn(
      '<a href="https://x.portal.civicclerk.com/?email=clerk%40x.gov">Portal</a>',
      "https://x.gov/",
    );
    const item = rediscoveryResearchItem(
      { government_id: "1", website_candidate_id: 1, governing_latest: null },
      link!,
    );
    expect(item.evidence[0]!.note).not.toContain("%40x.gov");
    expect(item.evidence[0]!.note).toContain("https://x.portal.civicclerk.com/");
  });
});

describe("unreadPlatformsOn", () => {
  it("names meetings platforms we do not read, never the ones we read", () => {
    const html = `${HOME}
      <a href="https://go.boarddocs.com/tx/x/Board.nsf/Public">BoardDocs</a>
      <a href="https://x.granicus.com/ViewPublisher.php?view_id=1">Video</a>
      <a href="https://x.primegov.com/public/portal">PrimeGov</a>
      <a href="https://x.iqm2.com/Citizens/Default.aspx">IQM2</a>`;
    expect(unreadPlatformsOn(html, "https://www.rockporttx.gov/")).toEqual([
      "boarddocs",
      "granicus",
      "iqm2",
      "primegov",
    ]);
    expect(unreadPlatformsOn(HOME, "https://www.rockporttx.gov/")).toEqual([]);
  });
  it("lists no platform the loader reads", () => {
    const labels = UNREAD_MEETING_PLATFORMS.map((p) => p.label);
    for (const read of ["civicplus", "civicclerk", "legistar", "escribemeetings"]) {
      expect(labels).not.toContain(read);
    }
    expect(new Set(labels).size).toBe(labels.length);
  });
});

describe("rediscoveryResearchItem", () => {
  it("is an entry the research route accepts", () => {
    const [link] = newPlatformLinks(
      platformLinksOn(HOME, "https://www.rockporttx.gov/"),
      [{ platform: "agendacenter", tenant: "https://www.rockporttx.gov" }],
      "https://www.rockporttx.gov/",
    );
    const item = rediscoveryResearchItem(
      { government_id: "194122", website_candidate_id: 13615, governing_latest: "2024-10-03" },
      link!,
    );
    expect(item).toMatchObject({
      category: "meetings",
      url: "https://rockporttx.portal.civicclerk.com/",
      evidence: [{ url: "https://www.rockporttx.gov/" }],
    });
    expect(item.evidence[0]!.note).toContain('("Meetings Portal")');
    expect(item.note).toContain("2024-10-03");
    const parsed = parseEssentialsResearch({
      session: "https://claude.ai/code/session_x",
      source: "scan",
      items: [item],
      none: [],
    });
    expect(parsed.ok).toBe(true);
  });
});

describe("rediscoveryResearchItem for a government with no source", () => {
  it("says no source yet, not a latest meeting", () => {
    const [link] = platformLinksOn(HOME, "https://www.rockporttx.gov/");
    const item = rediscoveryResearchItem(
      { government_id: "1", website_candidate_id: 1, governing_latest: null, reason: "no_source" },
      link!,
    );
    expect(item.note).toContain("no meeting source yet");
    expect(item.note).not.toContain("latest");
  });
});

describe("researchFiles", () => {
  it("never puts one government and category twice in a file, and caps each file", () => {
    const it = (g: string, url: string) => ({ government_id: g, category: "meetings", url });
    const files = researchFiles(
      [it("1", "a"), it("1", "b"), it("2", "c"), it("3", "d"), it("1", "e")],
      2,
    );
    expect(files.map((f) => f.map((x) => x.url))).toEqual([["a", "c"], ["d"], ["b"], ["e"]]);
    for (const f of files) {
      const keys = f.map((x) => `${x.government_id}|${x.category}`);
      expect(new Set(keys).size).toBe(keys.length);
    }
    expect(researchFiles([], 100)).toEqual([]);
  });
  it("gives files the research route accepts for a government with two new platforms", () => {
    const links = newPlatformLinks(
      platformLinksOn(HOME, "https://www.rockporttx.gov/"),
      [{ platform: "agendacenter", tenant: "https://www.rockporttx.gov" }],
      "https://www.rockporttx.gov/",
    );
    const items = links.map((l) =>
      rediscoveryResearchItem(
        { government_id: "194122", website_candidate_id: 1, governing_latest: null },
        l,
      ),
    );
    expect(items).toHaveLength(3);
    const session = "https://claude.ai/code/session_x";
    const all = parseEssentialsResearch({ session, source: "scan", items, none: [] });
    // Why the files are split: the route refuses one government and category twice in a file.
    expect(all.ok).toBe(false);
    expect(all.ok ? "" : all.error).toContain("same government");
    const files = researchFiles(items, 100);
    expect(files).toHaveLength(3);
    for (const f of files) {
      expect(parseEssentialsResearch({ session, source: "scan", items: f, none: [] }).ok).toBe(
        true,
      );
    }
  });
});

describe("rediscoveryTargets", () => {
  it("lists each flagged government's website, sources and own-site meetings pages", async () => {
    const { db, sqlite } = await migratedD1();
    seedGovernments(sqlite, [{ id: "1", name: "Rockport", state: "TX", status: "found" }]);
    sqlite.exec(`
      INSERT INTO website_candidates (id, government_id, url, source, found_at, verdict)
        VALUES (10, '1', 'https://www.rockporttx.gov/', 'manual', '2026-10-01', 'accepted');
      UPDATE government_websites SET website_url = 'https://www.rockporttx.gov/', candidate_id = 10;
      INSERT INTO essential_locations (id, government_id, website_candidate_id, category, url,
          host_kind, method, verdict, found_at) VALUES
        (1, '1', 10, 'meetings', 'https://www.rockporttx.gov/AgendaCenter', 'own_site',
         'vendor_link', 'confirmed', '2026-10-01'),
        (2, '1', 10, 'meetings', 'https://www.rockporttx.gov/129/Meetings', 'own_site',
         'strong_label', 'confirmed', '2026-10-01'),
        (3, '1', 10, 'meetings', 'https://www.rockporttx.gov/130/Boards', 'own_site',
         'weak_label', 'confirmed', '2026-10-01'),
        (4, '1', 10, 'meetings', 'https://www.rockporttx.gov/131/More', 'own_site',
         'weak_label', 'confirmed', '2026-10-01'),
        (5, '1', 10, 'meetings', 'https://www.rockporttx.gov/132/Old', 'own_site',
         'weak_label', 'rejected', '2026-10-01'),
        (6, '1', 10, 'meetings', 'https://www.rockporttx.gov/', 'own_site',
         'weak_label', 'confirmed', '2026-10-01');
      INSERT INTO source_snapshots (id, source, source_url, r2_key, sha256, bytes, fetched_at)
        VALUES (2, 'meetings_agendacenter', 'x', 'k2', 's', 1, '2026-12-01');
      INSERT INTO meeting_sources (id, government_id, website_candidate_id, essential_location_id,
          platform, tenant, portal_url, status, last_outcome, created_at)
        VALUES (1, '1', 10, 1, 'agendacenter', 'https://www.rockporttx.gov',
                'https://www.rockporttx.gov/AgendaCenter', 'active', 'loaded', '2026-10-01');
      INSERT INTO meetings (id, meeting_source_id, government_id, platform, vendor_event_id, body,
          meeting_date, snapshot_id, first_seen_at, updated_at) VALUES
        (1, 1, '1', 'agendacenter', 'a', 'City Council', '2024-10-03', 2, '2026-12-01', '2026-12-01'),
        (2, 1, '1', 'agendacenter', 'b', 'Municipal Court', '2026-12-10', 2, '2026-12-01', '2026-12-01');
    `);
    const report = await governingStaleness(db, { now: new Date("2026-12-20T12:00:00Z") });
    const targets = await rediscoveryTargets(
      db,
      report.items.filter((i) => i.flagged),
    );
    expect(targets).toEqual([
      {
        government_id: "1",
        name: "Rockport",
        state: "TX",
        population: 100,
        website_url: "https://www.rockporttx.gov/",
        website_candidate_id: 10,
        sources: [{ platform: "agendacenter", tenant: "https://www.rockporttx.gov" }],
        // The stale AgendaCenter's own page is read (it may say where the meetings went); the
        // homepage is read anyway; a rejected page is not; at most MAX_REDISCOVERY_MEETING_PAGES.
        pages: [
          "https://www.rockporttx.gov/AgendaCenter",
          "https://www.rockporttx.gov/129/Meetings",
          "https://www.rockporttx.gov/130/Boards",
        ],
        governing_latest: "2024-10-03",
        other_latest: "2026-12-10",
        reason: "others_fresh",
      },
    ]);
    expect(targets[0]!.pages.length).toBeLessThanOrEqual(MAX_REDISCOVERY_MEETING_PAGES);
  });
});

describe("discoveryTargets", () => {
  async function seeded() {
    const { db, sqlite } = await migratedD1();
    seedGovernments(sqlite, [
      { id: "1", name: "Has Source", state: "TX", status: "found", population: 9000 },
      { id: "2", name: "Big Town", state: "TX", status: "found", population: 5000 },
      { id: "3", name: "Small Town", state: "OH", status: "found", population: 50 },
      { id: "4", name: "No Site", state: "OH", status: "unresolved", population: 7000 },
      { id: "5", name: "Gone", state: "OH", status: "found", population: 8000 },
      { id: "6", name: "Failing Source", state: "CO", status: "found", population: 6000 },
      { id: "7", name: "Unknown Size", state: "CO", status: "found" },
    ]);
    sqlite.exec(`
      INSERT INTO website_candidates (id, government_id, url, source, found_at, verdict) VALUES
        (11, '1', 'https://one.gov/', 'manual', '2026-10-01', 'accepted'),
        (12, '2', 'https://big.gov/', 'manual', '2026-10-01', 'accepted'),
        (13, '3', 'https://small.gov/', 'manual', '2026-10-01', 'accepted'),
        (15, '5', 'https://gone.gov/', 'manual', '2026-10-01', 'accepted'),
        (16, '6', 'https://fail.gov/', 'manual', '2026-10-01', 'accepted'),
        (17, '7', 'https://unknown.gov/', 'manual', '2026-10-01', 'accepted');
      UPDATE government_websites SET website_url = (SELECT url FROM website_candidates c
          WHERE c.government_id = government_websites.government_id),
        candidate_id = (SELECT id FROM website_candidates c
          WHERE c.government_id = government_websites.government_id)
        WHERE status = 'found';
      UPDATE governments SET is_active = 0 WHERE id = '5';
      UPDATE governments SET population = NULL WHERE id = '7';
      INSERT INTO essential_locations (id, government_id, website_candidate_id, category, url,
          host_kind, method, verdict, found_at) VALUES
        (1, '2', 12, 'meetings', 'https://big.gov/Meetings', 'own_site', 'strong_label',
         'confirmed', '2026-10-01'),
        (2, '2', 12, 'meetings', 'https://other.example/big', 'third_party', 'strong_label',
         'confirmed', '2026-10-01'),
        (3, '3', 13, 'meetings', 'https://small.gov/Old', 'own_site', 'weak_label',
         'rejected', '2026-10-01');
      INSERT INTO meeting_sources (id, government_id, website_candidate_id, essential_location_id,
          platform, tenant, portal_url, status, last_outcome, created_at) VALUES
        (1, '1', 11, NULL, 'legistar', 'one', 'https://one.legistar.com/', 'active', 'loaded',
         '2026-10-01'),
        (2, '6', 16, NULL, 'civicclerk', 'fail', 'https://fail.portal.civicclerk.com/',
         'failing', 'fetch_failed', '2026-10-01');
    `);
    return db;
  }

  it("lists active governments with a found website and no source of any status", async () => {
    const db = await seeded();
    const out = await discoveryTargets(db, { limit: 10 });
    expect(out.total).toBe(3);
    expect(out.next_cursor).toBeNull();
    // Most populous first, unknown population last; only own-site confirmed meetings pages.
    expect(out.items).toEqual([
      {
        government_id: "2",
        name: "Big Town",
        state: "TX",
        population: 5000,
        website_url: "https://big.gov/",
        website_candidate_id: 12,
        sources: [],
        pages: ["https://big.gov/Meetings"],
        governing_latest: null,
        other_latest: null,
        reason: "no_source",
      },
      expect.objectContaining({ government_id: "3", pages: [] }),
      expect.objectContaining({ government_id: "7", population: null }),
    ]);
  });

  it("pages by keyset, across the unknown-population tail", async () => {
    const db = await seeded();
    const ids = [];
    let after: ReturnType<typeof parseDiscoveryCursor> | undefined;
    for (let n = 0; n < 5; n++) {
      const page = await discoveryTargets(db, { ...(after ? { after } : {}), limit: 1 });
      ids.push(...page.items.map((i) => i.government_id));
      if (page.next_cursor === null) break;
      after = parseDiscoveryCursor(page.next_cursor);
    }
    expect(ids).toEqual(["2", "3", "7"]);
  });

  it("skips nothing when governments leave the queue between pages", async () => {
    const db = await seeded();
    const first = await discoveryTargets(db, { limit: 1 });
    expect(first.items.map((i) => i.government_id)).toEqual(["2"]);
    // Big Town gains a source (it leaves the queue); an offset of 1 would now skip Small Town.
    await db
      .prepare(
        `INSERT INTO meeting_sources (government_id, website_candidate_id, platform, tenant,
           portal_url, status, created_at)
         VALUES ('2', 12, 'legistar', 'big', 'https://big.legistar.com/', 'active', '2026-12-21')`,
      )
      .run();
    const second = await discoveryTargets(db, {
      after: parseDiscoveryCursor(first.next_cursor!)!,
      limit: 1,
    });
    // Only the first page counts the queue (the count reads all of it).
    expect(first.total).toBe(3);
    expect(second.total).toBeNull();
    expect(second.items.map((i) => i.government_id)).toEqual(["3"]);
  });

  it("gives a cursor after a full page, and none once the queue is read", async () => {
    const db = await seeded();
    const full = await discoveryTargets(db, { limit: 3 });
    expect(full.next_cursor).toBe(discoveryCursor(null, "7"));
    const done = await discoveryTargets(db, { after: parseDiscoveryCursor("null:7")!, limit: 3 });
    expect(done).toEqual({ total: null, items: [], next_cursor: null });
  });
});

describe("discoveryCursor", () => {
  it("round-trips and refuses anything else", () => {
    expect(parseDiscoveryCursor(discoveryCursor(5000, "194122"))).toEqual({
      population: 5000,
      government_id: "194122",
    });
    expect(parseDiscoveryCursor(discoveryCursor(null, "7"))).toEqual({
      population: null,
      government_id: "7",
    });
    for (const bad of ["", "5000", ":7", "-1:7", "x:7", "5000:7;DROP", "1.5:7"]) {
      expect(parseDiscoveryCursor(bad), bad).toBeNull();
    }
  });
});

describe("scripts/meetings-rediscover.mjs", () => {
  it("reports only outcomes the vocabulary lists, and every one of them", () => {
    const script = readText(
      new URL("../../../scripts/meetings-rediscover.mjs", import.meta.url),
      "utf8",
    );
    const used = new Set([...script.matchAll(/outcome: "([a-z_]+)"/g)].map((m) => m[1]));
    expect([...used].sort()).toEqual([...REDISCOVERY_OUTCOMES].sort());
  });
});
