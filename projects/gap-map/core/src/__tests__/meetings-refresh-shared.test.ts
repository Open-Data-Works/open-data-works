// refreshMeetingSources decides `shared` from one scan of the locations on a platform. Until
// 2026-12-22 it searched every confirmed location for each page's tenants by name. That search is
// kept here: on generated locations, every source must have the status it would have given.
import { describe, expect, it } from "vitest";
import {
  MEETING_PLATFORMS,
  PLATFORM_URL_MARKER,
  bareHost,
  meetingTenant,
  refreshMeetingSources,
  type MeetingPlatform,
} from "../meetings.js";
import { migratedD1, seedGovernments } from "./sqlite-d1.js";

const GOVERNMENTS = 60;

/** A small seeded generator (mulberry32), so a failure reproduces. */
function random(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const site = (g: number) => `https://www.town${g}.gov/`;
const proofpoint = (url: string) =>
  `https://urldefense.proofpoint.com/v2/url?u=${url
    .replace(/[-:]/g, (c) => `-${c.charCodeAt(0).toString(16).toUpperCase()}`)
    .replace(/\//g, "_")}&d=x`;

function locationUrl(g: number, rnd: () => number): string {
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)]!;
  const tenant = pick(["polk", "polk-county", "a", "county", "polk2", `own${g}`, `own-${g}`]);
  const direct = pick([
    `https://${tenant}.legistar.com/Calendar.aspx`,
    `https://${tenant.toUpperCase()}.Legistar1.com/`,
    `https://${tenant}.portal.civicclerk.com/`,
    `https://${tenant}.api.civicclerk.com/v1/Events`,
    `https://pub-${tenant}.escribemeetings.com/?Year=2026`,
    `${site(g)}AgendaCenter`,
    `https://town${g}.gov/agendacenter/Council-2`,
    `${site(1 + Math.floor(rnd() * GOVERNMENTS))}AgendaCenter`, // often another's: off-site
    `${site(g)}meetings`,
    `https://${tenant}.civicclerk.com/web/home.aspx`, // legacy: no tenant
  ]);
  const wrap = rnd();
  if (wrap < 0.1) return proofpoint(direct);
  if (wrap < 0.2) return `https://urldefense.com/v3/__${direct}__;!!x$`;
  if (wrap < 0.3) return `${site(g)}?splash=${encodeURIComponent(direct)}&____isexternal=true`;
  return direct;
}

async function generated(seed: number) {
  const rnd = random(seed);
  const { db, sqlite } = await migratedD1();
  seedGovernments(
    sqlite,
    Array.from({ length: GOVERNMENTS }, (_, i) => ({
      id: String(i + 1),
      name: `Town ${i + 1}`,
      status: "found" as const,
    })),
  );
  for (let g = 1; g <= GOVERNMENTS; g++) {
    sqlite
      .prepare(
        `INSERT INTO website_candidates (id, government_id, url, source, found_at, verdict)
         VALUES (?, ?, ?, 'manual', '2026-10-01', 'accepted')`,
      )
      .all(g, String(g), site(g));
    sqlite
      .prepare(
        `UPDATE government_websites SET website_url = ?, candidate_id = ? WHERE government_id = ?`,
      )
      .all(site(g), g, String(g));
    for (let i = 0; i < 4; i++) {
      sqlite
        .prepare(
          `INSERT OR IGNORE INTO essential_locations (government_id, website_candidate_id, category,
             url, host_kind, method, verdict, found_at, verified_at)
           VALUES (?, ?, 'meetings', ?, 'vendor', 'vendor_link', ?, '2026-10-01', ?)`,
        )
        .all(
          String(g),
          g,
          locationUrl(g, rnd),
          rnd() < 0.85 ? "confirmed" : "rejected",
          rnd() < 0.5 ? "2026-12-01T00:00:00.000Z" : "2026-12-21T09:00:00.000Z",
        );
    }
  }
  return { db, sqlite };
}

/** The governments naming a tenant, found as before: its spellings searched in every location. */
async function claimantsBefore(db: D1Database, platform: MeetingPlatform, tenant: string) {
  const bare = bareHost(tenant);
  const needles = (
    platform === "agendacenter"
      ? [`//${bare}/`, `//www.${bare}/`]
      : [`${tenant}.`, `${tenant.replace(/-/g, "-2D")}.`]
  ).map((n) => n.toLowerCase());
  const { results } = await db
    .prepare(
      `SELECT DISTINCT el.id, el.government_id, el.url, gw.website_url
       FROM essential_locations el
       JOIN government_websites gw
         ON gw.government_id = el.government_id AND gw.status = 'found'
        AND gw.candidate_id = el.website_candidate_id
       WHERE el.category = 'meetings' AND el.verdict = 'confirmed'
         AND (instr(lower(el.url), ?) > 0 OR instr(lower(el.url), ?) > 0)`,
    )
    .bind(...needles)
    .all<{ government_id: string; url: string; website_url: string }>();
  const key = (t: string) => (platform === "agendacenter" ? bareHost(t) : t);
  return new Set(
    results
      .filter((r) => {
        const t = meetingTenant(r.url);
        if (t?.platform !== platform || key(t.tenant) !== key(tenant)) return false;
        return platform !== "agendacenter" || bareHost(t.tenant) === bareHost(r.website_url);
      })
      .map((r) => r.government_id),
  );
}

type Source = { government_id: string; platform: MeetingPlatform; tenant: string; status: string };

describe("refreshMeetingSources: shared tenants", () => {
  it.each([1, 2, 3])("gives every source the status the old search did (seed %i)", async (seed) => {
    const { db, sqlite } = await generated(seed);
    for (let afterId: number | null = 0; afterId !== null; )
      afterId = (await refreshMeetingSources(db, { afterId, limit: 25 })).nextAfterId;
    const sources = sqlite.prepare(`SELECT * FROM meeting_sources`).all() as unknown as Source[];
    expect(sources.length).toBeGreaterThan(40);
    expect(new Set(sources.map((s) => s.status))).toEqual(new Set(["active", "shared"]));
    expect(new Set(sources.map((s) => s.platform))).toEqual(new Set(MEETING_PLATFORMS));
    for (const s of sources) {
      const claimants = await claimantsBefore(db, s.platform, s.tenant);
      // It missed a wrapped link into an AgendaCenter ("//" spelled %2F%2F); a source with no
      // claimant found was active, as now.
      if (!claimants.has(s.government_id)) expect(s.platform).toBe("agendacenter");
      expect(s.status, `${s.platform} ${s.tenant}`).toBe(claimants.size > 1 ? "shared" : "active");
    }
  });

  it("with since, marks a tenant shared on claimants confirmed before it", async () => {
    const { db, sqlite } = await generated(4);
    const since = "2026-12-21T00:00:00.000Z";
    const r = await refreshMeetingSources(db, { since });
    expect(r.nextAfterId).toBeNull();
    const sources = sqlite.prepare(`SELECT * FROM meeting_sources`).all() as unknown as Source[];
    const shared = sources.filter((s) => s.status === "shared");
    expect(shared.length).toBeGreaterThan(5);
    for (const s of shared) {
      const claimants = await claimantsBefore(db, s.platform, s.tenant);
      const marked = shared.filter((x) => x.platform === s.platform && x.tenant === s.tenant);
      expect(new Set(marked.map((x) => x.government_id))).toEqual(claimants);
    }
  });

  // The one difference from the old search, which looked for "//host/" and so missed a wrapped link.
  it("counts a wrapped link into an AgendaCenter on a shared website as a claim", async () => {
    const { db, sqlite } = await migratedD1();
    seedGovernments(sqlite, [
      { id: "1", name: "Town", status: "found" },
      { id: "2", name: "Village", status: "found" },
    ]);
    const own = "https://www.town1.gov/AgendaCenter";
    [own, proofpoint(own)].forEach((url, i) => {
      const id = i + 1;
      sqlite
        .prepare(
          `INSERT INTO website_candidates (id, government_id, url, source, found_at, verdict)
           VALUES (?, ?, ?, 'manual', '2026-10-01', 'accepted')`,
        )
        .all(id, String(id), site(1));
      sqlite
        .prepare(
          `UPDATE government_websites SET website_url = ?, candidate_id = ? WHERE government_id = ?`,
        )
        .all(site(1), id, String(id));
      sqlite
        .prepare(
          `INSERT INTO essential_locations (government_id, website_candidate_id, category, url,
             host_kind, method, verdict, found_at, verified_at)
           VALUES (?, ?, 'meetings', ?, 'vendor', 'vendor_link', 'confirmed', '2026-10-01', '2026-12-01')`,
        )
        .all(String(id), id, url);
    });
    expect((await claimantsBefore(db, "agendacenter", "https://www.town1.gov")).size).toBe(1);
    await refreshMeetingSources(db);
    const sources = sqlite.prepare(`SELECT * FROM meeting_sources`).all() as unknown as Source[];
    expect(sources.map((x) => x.status)).toEqual(["shared", "shared"]);
  });

  it("scans the locations once a page, and not at all when the page names no platform", async () => {
    const { db, sqlite } = await generated(5);
    const reads: string[] = [];
    const spied = new Proxy(db, {
      get(target, key) {
        if (key === "prepare")
          return (sql: string) => {
            if (/^\s*SELECT/.test(sql)) reads.push(sql);
            return target.prepare(sql);
          };
        const v = Reflect.get(target, key) as unknown;
        return typeof v === "function" ? (v.bind(target) as unknown) : v;
      },
    });
    await refreshMeetingSources(spied);
    expect(reads).toHaveLength(2); // the page, the claimants
    sqlite.prepare(`UPDATE essential_locations SET url = 'https://x.gov/' || id`).all();
    reads.length = 0;
    await refreshMeetingSources(spied);
    expect(reads).toHaveLength(1);
  });

  it("has a marker in every URL a platform's tenant is read from", () => {
    const rnd = random(6);
    const seen = new Set<MeetingPlatform>();
    for (let i = 0; i < 2000; i++) {
      const url = locationUrl(1 + (i % GOVERNMENTS), rnd);
      const t = meetingTenant(url);
      if (!t) continue;
      seen.add(t.platform);
      expect(url.toLowerCase()).toContain(PLATFORM_URL_MARKER[t.platform]);
    }
    expect([...seen].sort()).toEqual([...MEETING_PLATFORMS].sort());
  });
});
