import { describe, expect, it } from "vitest";
import { ownerPortal, ownerPortalLocations } from "../essentials-owner-portal.js";
import { recordVerifications, rejudgeWalledVendorLocations } from "../essentials-verify.js";
import { migratedD1, seedGovernments } from "./sqlite-d1.js";

const PORTAL = "https://adamscoin.portal.civicclerk.com/";
const TOWN_PAGE = "https://www.adamscounty.example.gov/281/Town-of-Union";
const HOME = "https://www.adamscounty.example.gov/";
const PREFIX = "essentials/9/90/20261101T000000Z/";
const TOWN_PREFIX = "essentials/1/10/20261101T000000Z/";

/** Union, whose website is a page on Adams County's site, and the county with its stored homepage. */
async function seeded(
  opts: {
    menu?: string;
    body?: string;
    front?: string;
    subpage?: string;
    town?: string;
    owner?: string;
    townSite?: string;
    ownerSite?: string;
  } = {},
) {
  const { db, sqlite } = await migratedD1();
  seedGovernments(sqlite, [
    { id: "1", name: opts.town ?? "TOWN OF UNION", status: "found", population: 500 },
    { id: "9", name: opts.owner ?? "COUNTY OF ADAMS", status: "found", population: 30000 },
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
  sqlite.prepare(`UPDATE governments SET gov_type = 'county' WHERE id = '9'`).all();
  const crawl = (gid: string, cid: number, prefix: string) =>
    run(
      `INSERT INTO essential_crawls (government_id, website_candidate_id, site_access,
         pages_fetched, evidence_r2_prefix, crawled_at)
       VALUES (?, ?, 'ok', 2, ?, '2026-11-01T00:00:00Z')`,
      ...[gid, cid, prefix],
    );
  crawl("9", 90, PREFIX);
  crawl("1", 10, TOWN_PREFIX);
  const menu = opts.menu ?? `<a href="${PORTAL}">Agendas &amp; Minutes</a>`;
  const pages = [
    { key: `${PREFIX}0.html`, url: `${HOME}board`, body: menu },
    { key: `${PREFIX}1.html`, url: opts.ownerSite ?? HOME, body: `<nav>${menu}</nav>` },
    {
      key: `${TOWN_PREFIX}0.html`,
      url: opts.townSite ?? TOWN_PAGE,
      body: opts.front ?? `<nav>${menu}</nav>${opts.body ?? ""}`,
    },
    {
      key: `${TOWN_PREFIX}1.html`,
      url: `${opts.townSite ?? TOWN_PAGE}/meetings`,
      body: `<nav>${menu}</nav>${opts.subpage ?? ""}`,
    },
  ];
  const bucket = {
    put: () => Promise.resolve(null),
    list: ({ prefix }: { prefix: string }) =>
      Promise.resolve({ objects: pages.filter((o) => o.key.startsWith(prefix)) }),
    get: (key: string) => {
      const p = pages.find((o) => o.key === key)!;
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

  it("leaves a town its own portal when its name holds the county's, or is the county's", async () => {
    const own = async (town: string, owner: string, url: string) => {
      const s = await seeded({ town, owner, menu: `<a href="${url}">Council</a>` });
      s.add({ url, label: "Council" });
      return (await ids(s)).length;
    };
    const at = (tenant: string) => `https://${tenant}.portal.civicclerk.com/`;
    expect(await own("CITY OF ADAMS", "COUNTY OF ADAMS", at("cityofadams"))).toBe(0);
    expect(await own("TOWN OF LEESBURG", "COUNTY OF LEE", at("leesburg"))).toBe(0);
    // A three-letter name inside another word names nobody.
    expect(await own("TOWN OF UNION", "COUNTY OF LEE", at("fleetline"))).toBe(0);
    expect(await own("CITY OF ADAMS", "COUNTY OF ADAMS", at("adamscountyin"))).toBe(1);
    expect(await own("TOWN OF UNION", "COUNTY OF LEE", at("leecoin"))).toBe(1);
  });

  it("keeps a portal the town's page also links in its own words", async () => {
    const s = await seeded({ body: `<p><a href="${PORTAL}">Town of Union minutes</a></p>` });
    s.add();
    expect(await ids(s)).toEqual([]);
  });

  it("keeps one that another page of the town links in its own words, or that is not in its menu", async () => {
    const own = await seeded({ subpage: `<a href="${PORTAL}">Town of Union minutes</a>` });
    own.add();
    expect(await ids(own)).toEqual([]);
    const noMenu = await seeded({ front: "<h1>Union</h1>" });
    noMenu.add();
    expect(await ids(noMenu)).toEqual([]);
  });

  it("knows the county's own host when it looks like a state's", async () => {
    const home = "https://www.adamscounty.in.gov/";
    const url = `${home}AgendaCenter`;
    const s = await seeded({
      ...{ ownerSite: home, townSite: `${home}281/Town-of-Union` },
      menu: `<a href="${url}">Agendas &amp; Minutes</a>`,
    });
    const id = s.add({ url });
    expect(await ids(s)).toEqual([id]);
  });

  it("finds the menu's words behind an earlier link to the same address", async () => {
    const menu = `<a href="${PORTAL}">View all</a><a href="${PORTAL}">Agendas &amp; Minutes</a>`;
    const s = await seeded({ menu });
    const id = s.add();
    expect(await ids(s)).toEqual([id]);
  });

  it("does not take a neighbour's page for the site's owner, and knows a page without a folder", async () => {
    const s = await seeded({ townSite: `${HOME}union.php` });
    s.sqlite
      .prepare(
        `INSERT INTO governments (id, name, gov_type, state, snapshot_id, updated_at)
         VALUES ('0', 'TOWN OF ZED', 'township', 'IN', 1, '2026-10-01')`,
      )
      .all();
    s.sqlite
      .prepare(
        `INSERT INTO government_websites (government_id, status, website_url, updated_at)
         VALUES ('0', 'found', ?, '2026-12-01')`,
      )
      .all(`${HOME}zed.php`);
    const id = s.add();
    expect((await ownerPortalLocations(s.db, s.bucket)).locations).toMatchObject([
      { id, owner_id: "9" },
    ]);
  });

  it("keeps a state's service where the county has the state's name", async () => {
    const state = "https://sos.iowa.gov/elections/";
    const s = await seeded({ owner: "COUNTY OF IOWA", menu: `<a href="${state}">Vote</a>` });
    s.add({ category: "elections", url: state, label: "Vote" });
    expect(await ids(s)).toEqual([]);
  });

  it("is only about vendor links", async () => {
    const s = await seeded();
    const loc = {
      ...{ government_id: "1", website_candidate_id: 10, gov_name: "TOWN OF UNION" },
      ...{ gov_type: "township", category: "meetings", url: PORTAL, label: "Agendas & Minutes" },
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

  it("rejects it on a recheck of a confirmed link too", async () => {
    const s = await seeded();
    const id = s.add();
    s.sqlite.prepare("UPDATE essential_locations SET verified_at = NULL WHERE id = ?").all(id);
    const report = {
      ...{ locationId: id, access: "ok" as const, status: 200, finalUrl: PORTAL },
      ...{ contentType: "text/html", body: "<title>Agendas and Minutes</title>" },
      fetchedAt: "2026-12-24T00:00:00Z",
    };
    await recordVerifications(s.db, s.bucket, [report], "test");
    expect(last(s)).toMatchObject({ reason: "site_owner_portal" });
    expect(s.sqlite.prepare("SELECT verdict FROM essential_locations").get()?.["verdict"]).toBe(
      "rejected",
    );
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
    expect(
      await rejudgeWalledVendorLocations(s.db, s.bucket, { reason: "test", dryRun: true }),
    ).toMatchObject({ confirmed: 0, skipped: 1 });
  });
});
