import { describe, expect, it } from "vitest";
import {
  GOV_SWITCH_REASONS,
  MAX_GOV_SWITCHES,
  compareSites,
  isSameSite,
  runGovSwitches,
  restoreLostSwitches,
  undoGovSwitches,
} from "../gov-switch.js";
import { storedLinkTo } from "../essentials-link-evidence.js";
import { followMoves, moveMeetingSources } from "../website-moves.js";
import { migratedD1, seedGovernments } from "./sqlite-d1.js";

const OLD = "https://www.oakmere.org/";
const NEW = "https://www.oakmere.gov/";
const NOW = new Date("2026-12-24T12:00:00.000Z");
const PATHS = "agendacenter council clerk permits budget parks police library jobs calendar".split(
  " ",
);
const WORDS = `Welcome to the Town of Oakmere in the hills. The town hall is open on weekdays from eight
  to five and the council meets on the first Tuesday of each month in the old school. Leaf pickup
  starts in November and ends when the first snow falls on the ridge above the mill pond.`;
const front = (o: { text?: string; paths?: string[]; base?: string; head?: string } = {}) =>
  `<html><head><title>Town of Oakmere</title>${o.head ?? ""}</head><body><nav>${(o.paths ?? PATHS)
    .map((p) => `<a href="${o.base ?? "/"}${p}">${p}</a>`)
    .join("")}</nav><p>${o.text ?? WORDS}</p></body></html>`;
const compare = (gov: string, old = front()) =>
  compareSites({ url: NEW, body: gov }, { url: OLD, body: old });

describe("the same site at two addresses", () => {
  it("is most of the text and most of the links, whichever address the links spell out", () => {
    expect(isSameSite(compare(front()))).toBe(true);
    expect(isSameSite(compare(front({ base: NEW }), front({ base: OLD })))).toBe(true);
    expect(isSameSite(compare(front({ text: `${WORDS} Road work on Elm Street today.` })))).toBe(
      true,
    );
  });
  it("is not a shared title, a shared template or a shared text alone", () => {
    const other =
      "Baker county government offers forms, news and a calendar for its residents here.";
    expect(isSameSite(compare(front({ text: other, paths: ["a", "b", "c", "d"] })))).toBe(false);
    expect(isSameSite(compare(front({ text: other })))).toBe(false);
    expect(isSameSite(compare(front({ paths: PATHS.map((p) => `new/${p}`) })))).toBe(false);
    const few = front({ paths: ["council"] });
    expect(isSameSite(compare(few, few))).toBe(false);
    expect(isSameSite(compare("", ""))).toBe(false);
    // Drawn by scripts: a title and a vendor's stock menu are all there is to compare.
    expect(isSameSite(compare(front({ text: "" }), front({ text: "" })))).toBe(false);
  });
  it("sees a .gov page that calls the old address its own", () => {
    expect(compare(front()).callsOldItsOwn).toBe(false);
    expect(compare(front({ base: OLD })).callsOldItsOwn).toBe(true);
    expect(compare(front({ base: NEW }), front({ base: OLD })).callsOldItsOwn).toBe(false);
    for (const head of [
      `<link rel="canonical" href="${OLD}">`,
      `<meta property="og:url" content="${OLD}" />`,
      `<base href=${OLD}>`,
    ])
      expect(compare(front({ head })).callsOldItsOwn, head).toBe(true);
  });
});

type Page = string | null;
async function town(
  o: {
    gov?: Page;
    old?: Page;
    govAt?: string;
    oldAt?: string;
    oldUrl?: string;
    govUrl?: string;
  } = {},
) {
  const { db, sqlite } = await migratedD1();
  seedGovernments(sqlite, [
    { id: "1", name: "TOWN OF OAKMERE" },
    { id: "2", name: "TOWN OF ELMFORD" },
  ]);
  const pages: Record<string, Page | undefined> = {
    k1: o.old === undefined ? front() : o.old,
    k2: o.gov === undefined ? front() : o.gov,
  };
  const add = (id: number, url: string, at: string) =>
    sqlite
      .prepare(
        `INSERT INTO website_candidates (id, government_id, url, source, found_at, verdict, final_url,
                                         verified_at, evidence_r2_key)
         VALUES (?, '1', ?, 'directory', '2026-10-01', 'accepted', ?, ?, ?)`,
      )
      .all(id, url, url, at, `k${id}`);
  add(1, o.oldUrl ?? OLD, o.oldAt ?? "2026-12-20T00:00:00Z");
  add(2, o.govUrl ?? NEW, o.govAt ?? "2026-12-20T00:00:00Z");
  sqlite
    .prepare(
      `INSERT INTO government_websites (government_id, website_url, status, candidate_id, updated_at)
       VALUES ('1', ?, 'found', 1, '2026-10-08')`,
    )
    .all(o.oldUrl ?? OLD);
  const bucket = {
    get: (key: string) =>
      Promise.resolve(pages[key] == null ? null : { text: () => Promise.resolve(pages[key]) }),
  } as unknown as R2Bucket;
  const rows = (sql: string) => sqlite.prepare(sql).all();
  const location = (id: number, url: string, verdict = "confirmed", candidate = 1) =>
    sqlite
      .prepare(
        `INSERT INTO essential_locations (id, government_id, website_candidate_id, category, url,
           host_kind, method, score, verdict, found_at, verified_at)
         VALUES (?, '1', ?, 'meetings', ?, 'own_site', 'module_path', 0.9, ?, '2026-10-09', '2026-10-09')`,
      )
      .all(id, candidate, url, verdict);
  const run = (apply: boolean, candidateIds = [2]) =>
    runGovSwitches(db, bucket, { candidateIds, apply, now: NOW });
  const site = () =>
    rows("SELECT website_url, candidate_id FROM government_websites WHERE government_id = '1'")[0];
  return { db, sqlite, rows, location, run, site };
}

const center = (id: number, candidate: number, url: string) =>
  `INSERT INTO meeting_sources (id, government_id, website_candidate_id, platform, tenant, portal_url, created_at)
   VALUES (${id}, '1', ${candidate}, 'agendacenter', '${url.slice(0, -1)}', '${url}AgendaCenter', '2026-11-01')`;

describe("runGovSwitches (real SQL)", () => {
  it("only says so until it is told to apply", async () => {
    const t = await town();
    expect(await t.run(false)).toMatchObject([
      { candidate_id: 2, reason: "same_site", from_url: OLD, to_url: NEW, text: 1, links: 1 },
    ]);
    expect(t.site()).toEqual({ website_url: OLD, candidate_id: 1 });
    expect(t.rows("SELECT * FROM flow_runs")).toEqual([]);
  });

  it("keeps the current website in every other case, and names why", async () => {
    const reason = async (o: Parameters<typeof town>[0], sql = "") => {
      const t = await town(o);
      if (sql) t.sqlite.exec(sql);
      const [r] = await t.run(true);
      expect(t.site()?.["candidate_id"], r!.reason).toBe(1);
      expect(t.rows("SELECT * FROM flow_runs")).toEqual([]);
      return r!.reason;
    };
    const seen = [
      await reason({ gov: front({ text: "Another site of the same county.", paths: ["x"] }) }),
      await reason({ gov: front({ base: OLD }) }),
      await reason({ gov: null }),
      await reason({ gov: "<title>Just a moment...</title>" }),
      await reason({ old: "<title>403 Forbidden</title><h1>Attention Required! captcha</h1>" }),
      await reason({ govAt: "2026-10-08T00:00:00Z" }),
      await reason({ oldAt: "2026-10-08T00:00:00Z" }),
      await reason({}, `${center(5, 1, OLD)};${center(6, 2, NEW)}`),
      await reason({ oldUrl: "https://www.county.example.org/oakmere/" }),
      await reason({ govUrl: "https://www.omtown.gov/" }),
      await reason({}, "UPDATE website_candidates SET verdict = 'rejected' WHERE id = 2"),
      await reason({ govUrl: "https://www.oakmere.com/" }),
      await reason(
        {},
        `INSERT INTO website_candidates (id, government_id, url, source, found_at, verdict)
           VALUES (3, '2', '${NEW}', 'directory', '2026-10-01', 'accepted');
         INSERT INTO government_websites (government_id, website_url, status, candidate_id, updated_at)
           VALUES ('2', '${NEW}', 'found', 3, '2026-10-08')`,
      ),
    ];
    expect(seen).toEqual([
      "different_site",
      "calls_old_address_its_own",
      "unread",
      "unread",
      "unread",
      "check_too_old",
      "check_too_old",
      "two_agendacenters",
      "not_whole_site",
      "ranks_lower",
      "not_beside",
      "not_beside",
      "shared_host",
    ]);
    expect([...new Set([...seen, "same_site"])].sort()).toEqual([...GOV_SWITCH_REASONS].sort());
  });

  it("takes the government's links, absences and meeting sources along, under their own ids", async () => {
    const t = await town();
    t.location(1, `${OLD}council`);
    t.location(2, `${OLD}old-page`, "rejected");
    t.location(3, `${OLD}both`);
    t.location(4, `${OLD}both`, "confirmed", 2);
    t.sqlite
      .exec(`INSERT INTO essential_absences (government_id, website_candidate_id, category, publisher, recorded_at)
        VALUES ('1', 1, 'elections', 'research', '2026-11-01');
      INSERT INTO meeting_sources (id, government_id, website_candidate_id, essential_location_id, platform, tenant, portal_url, created_at)
        VALUES (5, '1', 1, 1, 'legistar', 'oakmere', 'https://oakmere.legistar.com/', '2026-11-01')`);
    expect(await t.run(true)).toMatchObject([{ reason: "same_site", switched: true }]);
    expect(t.site()).toEqual({ website_url: NEW, candidate_id: 2 });
    expect(
      t.rows("SELECT id, website_candidate_id c FROM essential_locations ORDER BY id"),
    ).toEqual([
      { id: 1, c: 2 },
      { id: 2, c: 2 },
      { id: 3, c: 1 }, // the .gov had this very link already
      { id: 4, c: 2 },
    ]);
    expect(t.rows("SELECT website_candidate_id c FROM essential_absences")).toEqual([{ c: 2 }]);
    expect(t.rows("SELECT id, website_candidate_id c, status FROM meeting_sources")).toEqual([
      { id: 5, c: 2, status: "active" },
    ]);
    expect(
      t.rows(
        "SELECT DISTINCT website_candidate_id c, status FROM government_essentials WHERE category = 'meetings'",
      ),
    ).toEqual([{ c: 2, status: "found" }]);
    // Again: nothing left to do, nothing logged twice.
    expect(await t.run(true)).toEqual([{ candidate_id: 2, reason: "not_beside" }]);
    expect(t.rows("SELECT flow, status FROM flow_runs ORDER BY id")).toEqual([
      { flow: "website_gov_switch", status: "switched" },
      { flow: "website_moved", status: "moved" },
    ]);
  });

  it("moves the AgendaCenter, and never adds a second one", async () => {
    const t = await town();
    t.location(1, `${OLD}AgendaCenter`);
    t.sqlite
      .exec(`INSERT INTO meeting_sources (id, government_id, website_candidate_id, essential_location_id, platform, tenant, portal_url, created_at)
      VALUES (5, '1', 1, 1, 'agendacenter', '${OLD.slice(0, -1)}', '${OLD}AgendaCenter', '2026-11-01')`);
    await t.run(true);
    const sources = () =>
      t.rows("SELECT id, tenant, website_candidate_id c, status FROM meeting_sources");
    // Until the new link is confirmed, the old portal goes on being read.
    expect(sources()).toEqual([{ id: 5, tenant: OLD.slice(0, -1), c: 2, status: "active" }]);
    expect(await followMoves(t.db, { limit: 5, now: NOW })).toMatchObject({ proposed: 1 });
    expect(await moveMeetingSources(t.db, { now: NOW })).toBe(0);
    t.sqlite.exec("UPDATE essential_locations SET verdict = 'confirmed' WHERE verdict = 'pending'");
    expect(await moveMeetingSources(t.db, { now: NOW })).toBe(1);
    expect(sources()).toEqual([{ id: 5, tenant: NEW.slice(0, -1), c: 2, status: "active" }]);
  });

  it("switches a government once when two of its .gov candidates are asked for", async () => {
    const t = await town();
    t.sqlite
      .exec(`INSERT INTO website_candidates (id, government_id, url, source, found_at, verdict, final_url, verified_at, evidence_r2_key)
      SELECT 3, government_id, url || '?', 'census', found_at, verdict, final_url, verified_at, 'k2' FROM website_candidates WHERE id = 2`);
    const out = await t.run(true, [2, 3, 2]);
    expect(out.map((r) => [r.candidate_id, r.reason, r.switched])).toEqual([
      [2, "same_site", true],
      [3, "not_beside", undefined],
    ]);
  });

  it("leaves a website that changed between the reading and the write", async () => {
    const t = await town();
    const { db } = t;
    const racing = {
      prepare: (q: string) => db.prepare(q),
      batch: (s: D1PreparedStatement[]) => {
        t.sqlite.exec(
          "UPDATE government_websites SET website_url = 'https://oakmere.example.org/'",
        );
        return db.batch(s);
      },
    } as unknown as D1Database;
    const bucket = {
      get: () => Promise.resolve({ text: () => Promise.resolve(front()) }),
    } as unknown as R2Bucket;
    t.location(1, `${OLD}council`);
    const [r] = await runGovSwitches(racing, bucket, { candidateIds: [2], apply: true, now: NOW });
    expect(r).toMatchObject({ reason: "same_site", switched: false });
    expect(t.rows("SELECT website_candidate_id c FROM essential_locations")).toEqual([{ c: 1 }]);
    expect(t.rows("SELECT * FROM flow_runs")).toEqual([]);
  });

  it("puts the old website back with everything on it, once", async () => {
    const t = await town();
    t.location(1, `${OLD}council`);
    await t.run(true);
    const later = new Date("2026-12-25T12:00:00.000Z");
    expect(await undoGovSwitches(t.db, ["1", "2"], later)).toEqual([
      { government_id: "1", undone: true },
      { government_id: "2", undone: false },
    ]);
    expect(t.site()).toEqual({ website_url: OLD, candidate_id: 1 });
    expect(t.rows("SELECT website_candidate_id c FROM essential_locations")).toEqual([{ c: 1 }]);
    expect(await undoGovSwitches(t.db, ["1"], later)).toEqual([
      { government_id: "1", undone: false },
    ]);
  });

  const keys = (t: Awaited<ReturnType<typeof town>>) =>
    t.rows("SELECT id, website_candidate_id c FROM essential_locations ORDER BY id");

  it("leaves the .gov what is its own when it is undone, whatever its address is by then", async () => {
    const t = await town();
    t.location(1, `${OLD}council`);
    t.location(2, `${NEW}meetings`, "confirmed", 2);
    await t.run(true);
    t.location(3, `${NEW}found-since`, "confirmed", 2);
    t.sqlite.exec("UPDATE government_websites SET website_url = 'https://oakmere.gov/home'");
    expect(await undoGovSwitches(t.db, ["1"], NOW)).toEqual([{ government_id: "1", undone: true }]);
    expect(t.site()).toEqual({ website_url: OLD, candidate_id: 1 });
    expect(keys(t)).toEqual([
      { id: 1, c: 1 },
      { id: 2, c: 2 },
      { id: 3, c: 2 },
    ]);
  });

  it("brings the rows back by itself once the verifier has put the old website back", async () => {
    const t = await town();
    t.location(1, `${OLD}council`);
    await t.run(true);
    expect(await restoreLostSwitches(t.db, { now: NOW })).toBe(0);
    // The .gov failed a check: the verifier gave the website to the old candidate.
    t.sqlite.exec(`UPDATE website_candidates SET verdict = 'rejected' WHERE id = 2;
      UPDATE government_websites SET website_url = '${OLD}', candidate_id = 1`);
    expect(await restoreLostSwitches(t.db, { now: NOW })).toBe(1);
    expect(keys(t)).toEqual([{ id: 1, c: 1 }]);
    expect(
      t.rows(
        "SELECT website_candidate_id c, status, location_id l FROM government_essentials WHERE category = 'meetings'",
      ),
    ).toEqual([{ c: 1, status: "found", l: 1 }]);
    expect(await restoreLostSwitches(t.db, { now: NOW })).toBe(0);
    // A third website: nothing to put back to.
    const u = await town();
    await u.run(true);
    u.sqlite
      .exec(`INSERT INTO website_candidates (id, government_id, url, source, found_at, verdict)
        VALUES (3, '1', 'https://oakmere.example.org/', 'manual', '2026-12-01', 'accepted');
      UPDATE government_websites SET candidate_id = 3`);
    expect(await restoreLostSwitches(u.db, { now: NOW })).toBe(0);
    expect(await undoGovSwitches(u.db, ["1"], NOW)).toMatchObject([{ undone: false }]);
  });

  it("keeps the stored page that proves a link we never opened", async () => {
    const t = await town();
    const portal = "https://library.municode.com/in/oakmere";
    t.location(1, portal);
    t.sqlite
      .exec(`INSERT INTO essential_crawls (id, government_id, website_candidate_id, site_access, pages_fetched, evidence_r2_prefix, crawled_at)
        VALUES (7, '1', 1, 'ok', 1, 'e/', '2026-10-09');
      UPDATE essential_locations SET crawl_id = 7`);
    const bucket = {
      list: () => Promise.resolve({ objects: [{ key: "e/home" }] }),
      get: () =>
        Promise.resolve({
          customMetadata: { url: OLD, final_url: OLD, http_status: "200" },
          text: () => Promise.resolve(`<a href="${portal}">Code</a>`),
        }),
    } as unknown as R2Bucket;
    const proof = { key: "e/home", url: OLD, readAt: "2026-10-09" };
    expect(await storedLinkTo(t.db, bucket, 1)).toEqual(proof);
    await t.run(true);
    expect(await storedLinkTo(t.db, bucket, 1)).toEqual(proof);
  });

  it("reads at most its cap of candidates", async () => {
    const t = await town();
    const ids = Array.from({ length: MAX_GOV_SWITCHES + 5 }, (_, i) => i + 100);
    expect(await t.run(false, ids)).toHaveLength(MAX_GOV_SWITCHES);
  });
});
