import { describe, expect, it } from "vitest";
import { ownerPortal, ownerPortalLocations } from "../essentials-owner-portal.js";
import { recordVerifications, rejudgeWalledVendorLocations } from "../essentials-verify.js";
import { migratedD1, seedGovernments } from "./sqlite-d1.js";

const PORTAL = "https://adamscoin.portal.civicclerk.com/";
const TOWN_PAGE = "https://www.adamscounty.example.gov/281/Town-of-Union";
const HOME = "https://www.adamscounty.example.gov/";
const PREFIX = "essentials/9/90/20261101T000000Z/";

/** Union, whose website is a page on Adams County's site, and the county with its stored homepage. */
async function seeded(opts: { menu?: string; townSite?: string; ownerSite?: string } = {}) {
  const { db, sqlite } = await migratedD1();
  seedGovernments(sqlite, [
    { id: "1", name: "TOWN OF UNION", status: "found", population: 500 },
    { id: "9", name: "COUNTY OF ADAMS", status: "found", population: 30000 },
  ]);
  const run = (sql: string, ...args: (string | number | null)[]) =>
    sqlite.prepare(sql).all(...args);
  const site = (gid: string, cid: number, url: string) => {
    run(
      `INSERT INTO website_candidates (id, government_id, url, source, found_at, verdict)
       VALUES (?, ?, ?, 'manual', '2026-10-01', 'accepted')`,
      ...[cid, gid, url],
    );
    run(
      `UPDATE government_websites SET website_url = ?, candidate_id = ? WHERE government_id = ?`,
      ...[url, cid, gid],
    );
  };
  site("1", 10, opts.townSite ?? TOWN_PAGE);
  site("9", 90, opts.ownerSite ?? HOME);
  run(
    `INSERT INTO essential_crawls (government_id, website_candidate_id, site_access, pages_fetched,
       evidence_r2_prefix, crawled_at) VALUES ('9', 90, 'ok', 2, ?, '2026-11-01T00:00:00Z')`,
    PREFIX,
  );
  const menu = opts.menu ?? `<a href="${PORTAL}">Agendas &amp; Minutes</a>`;
  const pages = [
    { url: `${HOME}board`, body: menu },
    { url: opts.ownerSite ?? HOME, body: `<nav>${menu}</nav>` },
  ];
  const objects = pages.map((_, i) => ({ key: `${PREFIX}${i}.html` }));
  const bucket = {
    put: () => Promise.resolve(null),
    list: ({ prefix }: { prefix: string }) =>
      Promise.resolve({ objects: objects.filter((o) => o.key.startsWith(prefix)) }),
    get: (key: string) => {
      const p = pages[objects.findIndex((o) => o.key === key)]!;
      return Promise.resolve({
        customMetadata: { url: p.url, final_url: p.url, http_status: "200" },
        text: () => Promise.resolve(p.body),
      });
    },
  } as unknown as R2Bucket;
  const add = (
    l: {
      gov?: string;
      category?: string;
      url?: string;
      label?: string | null;
      verdict?: string;
    } = {},
  ) =>
    Number(
      sqlite
        .prepare(
          `INSERT INTO essential_locations (government_id, website_candidate_id, category, url,
             host_kind, method, label, found_at, verdict, verified_at)
           VALUES (?, ?, ?, ?, 'vendor', 'vendor_link', ?, '2026-12-01', ?, ?) RETURNING id`,
        )
        .get(
          l.gov ?? "1",
          l.gov === "9" ? 90 : 10,
          l.category ?? "meetings",
          l.url ?? PORTAL,
          l.label === undefined ? "Agendas & Minutes" : l.label,
          l.verdict ?? "confirmed",
          l.verdict === "pending" ? null : "2026-12-01",
        )?.["id"],
    );
  return { db, sqlite, bucket, add };
}
const ids = async (s: Awaited<ReturnType<typeof seeded>>) =>
  (await ownerPortalLocations(s.db, s.bucket)).locations.map((l) => l.id);

describe("ownerPortal", () => {
  it("finds the county's portal from the county's menu, with its proof", async () => {
    const s = await seeded();
    const id = s.add();
    expect(await ownerPortalLocations(s.db, s.bucket)).toEqual({
      locations: [
        {
          ...{ id, government: "TOWN OF UNION, IN", category: "meetings", url: PORTAL },
          ...{ owner_id: "9", key: `${PREFIX}1.html` },
        },
      ],
      sites: 1,
      next: null,
    });
  });

  it("keeps a link the page makes for the town itself, and one with no words", async () => {
    const s = await seeded();
    s.add({ label: "HERE." });
    s.add({ url: `${PORTAL}?x=1`, label: null });
    expect(await ids(s)).toEqual([]);
  });

  it("keeps a portal that is not the county's, though the menu links it", async () => {
    const state = "https://indianavoters.in.gov/";
    const s = await seeded({ menu: `<a href="${state}">Voter Portal</a>` });
    s.add({ category: "elections", url: state, label: "Voter Portal" });
    s.add({ gov: "9", category: "elections", url: state, label: "Voter Portal" });
    expect(await ids(s)).toEqual([]);
  });

  it("knows the county's own confirmed portal when its address does not name the county", async () => {
    const accela = "https://aca-prod.accela.com/acgov/Welcome.aspx";
    const s = await seeded({ menu: `<a href="${accela}">Permits</a>` });
    const id = s.add({ category: "permits_licensing", url: accela, label: "Permits" });
    expect(await ids(s)).toEqual([]);
    s.add({ gov: "9", category: "permits_licensing", url: accela, label: "Permits" });
    expect(await ids(s)).toEqual([id]);
  });

  it("looks past the session in an ASP.NET address", async () => {
    const at = (session: string) =>
      `https://adamscoin.govqa.us/WEBAPP/_rs/${session}supporthome.aspx`;
    const s = await seeded({ menu: `<a href="${at("(S(abc123))/")}">FOIL Requests</a>` });
    const id = s.add({ category: "public_records", url: at("(S(zz9))/"), label: "FOIL REQUESTS" });
    expect(await ids(s)).toEqual([id]);
  });

  it("leaves a town with its own site, and a site no other government holds", async () => {
    const own = await seeded({ townSite: "https://union.example.gov/" });
    own.add();
    expect(await ids(own)).toEqual([]);
    const nobody = await seeded({ ownerSite: "https://adams.example.gov/" });
    nobody.add();
    expect(await ids(nobody)).toEqual([]);
  });

  it("is only about vendor links", async () => {
    const s = await seeded();
    const loc = {
      ...{ government_id: "1", category: "meetings", url: PORTAL, label: "Agendas & Minutes" },
      ...{ state: "IN", website_url: TOWN_PAGE },
    };
    expect(await ownerPortal(s.db, s.bucket, { ...loc, method: "research" })).toBeNull();
    expect(await ownerPortal(s.db, s.bucket, { ...loc, method: "vendor_link" })).not.toBeNull();
  });
});

describe("site_owner_portal", () => {
  const last = (s: Awaited<ReturnType<typeof seeded>>) =>
    JSON.parse(
      String(
        s.sqlite.prepare("SELECT detail FROM flow_runs ORDER BY id DESC LIMIT 1").get()?.["detail"],
      ),
    ) as Record<string, unknown>;

  it("rejects such a link when it is checked, and logs whose portal it is", async () => {
    const s = await seeded();
    const id = s.add({ verdict: "pending" });
    await recordVerifications(
      s.db,
      s.bucket,
      [
        {
          ...{
            locationId: id,
            access: "ok",
            status: 200,
            finalUrl: PORTAL,
            contentType: "text/html",
          },
          ...{ body: "<title>Agendas and Minutes</title>", fetchedAt: "2026-12-24T00:00:00Z" },
        },
      ],
      "test",
    );
    expect(last(s)).toMatchObject({
      reason: "site_owner_portal",
      site_owner: { owner_id: "9", key: `${PREFIX}1.html` },
    });
  });

  it("is not confirmed by the rejudge of walled portals either", async () => {
    const s = await seeded();
    const id = s.add({ verdict: "unreadable" });
    s.sqlite
      .prepare(
        `INSERT INTO flow_runs (flow, subject_id, status, method, detail, ran_at)
         VALUES ('essentials_verify', '1', 'unreadable', 'cron', ?, '2026-12-02')`,
      )
      .all(JSON.stringify({ location_id: id, reason: "blocked" }));
    s.sqlite
      .prepare(
        `INSERT INTO essential_crawls (government_id, website_candidate_id, site_access,
           pages_fetched, evidence_r2_prefix, crawled_at)
         VALUES ('1', 10, 'ok', 1, ?, '2026-11-01T00:00:00Z')`,
      )
      .all(PREFIX);
    expect(
      await rejudgeWalledVendorLocations(s.db, s.bucket, { reason: "test", dryRun: true }),
    ).toMatchObject({ confirmed: 0, skipped: 1 });
  });
});
