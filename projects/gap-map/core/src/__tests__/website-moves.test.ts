import { readFileSync as read } from "node:fs";
import { describe, expect, it } from "vitest";
import { recordVerifications, type VerifyReport } from "../essentials-verify.js";
import { AGENDA_ITEMS_FLOW, listAgendaMeetings } from "../agenda-items.js";
import { AGENDA_PDF_CHECKED_PARSERS, agendaItemPublishableSql } from "../agenda-crosscheck.js";
import {
  recordMeetingFetchFailure,
  recordMeetingSnapshot,
  refreshMeetingSources,
} from "../meetings.js";
import { liveMeeting } from "../check-meetings.js";
import { listDueMeetingSources } from "../meetings-reload.js";
import {
  FORWARD_RECHECK_STATUSES,
  MAX_WEBSITE_MOVES,
  MOVE_FOLLOWED_STATUSES,
  followMoves,
  isWebsiteMovesTick,
  logPastMoves,
  moveMeetingSources,
  recheckForwarded,
  runWebsiteMoves,
  websiteMovesLimit,
} from "../website-moves.js";
import { forwardedHosts, isVendorHost, movedHosts, sameAgendaPdfSql } from "../website-move-log.js";
import {
  HELD_BY_CAP,
  WITHDRAWALS_PER_DAY,
  WITHDRAWAL_FLOW,
  verifyWebsiteCandidates,
} from "../website-verify.js";
import { migratedD1, seedGovernments } from "./sqlite-d1.js";

const OLD = "https://www.oakmere.org";
const NEW = "https://www.oakmere.gov";
const NOW = "2026-12-24T12:00:00.000Z";
const HOME = `<title>Town of Oakmere</title><nav>Agendas Minutes Clerk Council Permits</nav>
  <p>Town of Oakmere, Indiana</p>`;
const PARKED = `<title>oakmere.org is for sale</title><p>Buy this domain. This domain is for sale.</p>`;

/** Answers of a pretend web: a page's text, or where it forwards. Everything else is a 404. */
type Web = Record<string, string | { to: string } | { status: number }>;

async function town(web: Web = {}, count = 1) {
  const { db, sqlite } = await migratedD1();
  const ids = Array.from({ length: count }, (_, i) => `g${i + 1}`);
  seedGovernments(
    sqlite,
    ids.map((id) => ({ id, name: "TOWN OF OAKMERE" })),
  );
  sqlite.exec("UPDATE governments SET gov_type = 'municipal'");
  ids.forEach((id, i) => {
    const url = i === 0 ? `${OLD}/` : `https://www.oakmere${i + 1}.org/`;
    sqlite.exec(`INSERT INTO website_candidates (id, government_id, url, source, found_at, verdict, verified_at)
      VALUES (${i + 1}, '${id}', '${url}', 'directory', '2026-10-01', 'accepted', '2026-10-08T00:00:00Z');
      INSERT INTO government_websites (government_id, website_url, status, candidate_id, checked_at, updated_at)
      VALUES ('${id}', '${url}', 'found', ${i + 1}, '2026-10-08', '2026-10-08')`);
  });
  const asked: string[] = [];
  const fetchImpl = ((url: string) => {
    asked.push(url);
    const a = web[url] ?? { status: 404 };
    const res =
      typeof a === "string"
        ? new Response(a, { status: 200, headers: { "content-type": "text/html" } })
        : "to" in a
          ? new Response(null, { status: 301, headers: { location: a.to } })
          : new Response("", { status: a.status });
    Object.defineProperty(res, "url", { value: url });
    return Promise.resolve(res);
  }) as unknown as typeof fetch;
  const bucket = { put: () => Promise.resolve(null) } as unknown as R2Bucket;
  const verify = {
    fetchImpl,
    sleep: () => Promise.resolve(),
    now: () => new Date(NOW),
  };
  const rows = (sql: string) => sqlite.prepare(sql).all();
  const location = (id: number, url: string, more = "") =>
    sqlite.exec(`INSERT INTO essential_locations (id, government_id, website_candidate_id, category, url,
        host_kind, method, score, label, verdict, found_at, verified_at)
      VALUES (${id}, 'g1', 1, 'meetings', '${url}', 'own_site', 'module_path', 0.9, 'Agendas',
              'confirmed', '2026-10-09', '2026-10-09');${more}`);
  const site = () => rows("SELECT website_url, status FROM government_websites")[0];
  const statuses = (flow: string) =>
    rows(`SELECT status FROM flow_runs WHERE flow = '${flow}' ORDER BY id`).map((r) => r["status"]);
  const forwarded = (id = "g1", from = "oakmere.org", at = "2026-12-23T00:00:00Z", c = 1) =>
    sqlite.exec(`INSERT INTO flow_runs (flow, subject_id, status, detail, ran_at)
      VALUES ('website_forwarded', '${id}', 'page', '{"from":"${from}","website_candidate_id":${c}}', '${at}')`);
  return { db, sqlite, bucket, verify, asked, rows, location, site, statuses, forwarded };
}
const recheck = (t: Awaited<ReturnType<typeof town>>, limit = 20) =>
  recheckForwarded(t.db, t.bucket, { limit, verify: t.verify });
const check = (t: Awaited<ReturnType<typeof town>>) =>
  verifyWebsiteCandidates(t.db, t.bucket, { limit: 1, candidateIds: [1], ...t.verify });

const MOVED_WEB: Web = { [`${OLD}/`]: { to: `${NEW}/` }, [`${NEW}/`]: HOME };
const report = (locationId: number, finalUrl: string, body: string): VerifyReport => ({
  locationId,
  access: "ok",
  fetchedAt: NOW,
  status: 200,
  finalUrl,
  contentType: "text/html",
  body,
});
const AC_BODY = `<title>Agenda Center</title><h1>Agenda Center</h1><p>${"Town council agendas and minutes. ".repeat(12)}</p>
  <a href="/AgendaCenter/ViewFile/Agenda/_12152026-114">Agenda</a>`;

describe("what counts as a move", () => {
  it("is the website's own host forwarded to another", () => {
    expect(forwardedHosts(`${OLD}/`, `${OLD}/a`, `${NEW}/a`)).toEqual({
      from: "oakmere.org",
      to: "oakmere.gov",
    });
    expect(forwardedHosts(`${OLD}/`, `${OLD}/a`, "https://oakmere.org/b")).toBeNull();
    expect(forwardedHosts(`${OLD}/`, `${OLD}/a`, "https://docs.oakmere.org/a")).toBeNull();
    expect(forwardedHosts(`${OLD}/`, "https://other.org/a", `${NEW}/a`)).toBeNull();
    expect(forwardedHosts(`${OLD}/`, `${OLD}/a`, "")).toBeNull();
  });
  it("is never onto a vendor's own address", () => {
    for (const h of [
      "in-oakmere.civicplus.com",
      "cms2.revize.com",
      "library.municode.com",
      "oakmere.granicus.com",
    ]) {
      expect(isVendorHost(h), h).toBe(true);
      expect(forwardedHosts(`${OLD}/`, `${OLD}/a`, `https://${h}/a`), h).toBeNull();
      expect(movedHosts(`${OLD}/`, `https://${h}/`), h).toBeNull();
    }
    expect(isVendorHost("notrevize.com")).toBe(false);
  });
});

describe("reacting to a forwarded page", () => {
  it("logs a civic page and the website's own AgendaCenter that answer from another host", async () => {
    const t = await town();
    t.location(1, `${OLD}/AgendaCenter`);
    t.sqlite.exec("UPDATE essential_locations SET verified_at = NULL");
    await recordVerifications(
      t.db,
      t.bucket,
      [report(1, `${NEW}/AgendaCenter`, AC_BODY)],
      "cron",
      () => new Date(NOW),
    );
    t.sqlite.exec(`INSERT INTO meeting_sources (id, government_id, website_candidate_id,
        essential_location_id, platform, tenant, portal_url, status, created_at)
      VALUES (7, 'g1', 1, 1, 'agendacenter', '${OLD}', '${OLD}/AgendaCenter', 'active', '2026-10-10')`);
    const failure = { meetingSourceId: 7, url: `${OLD}/AgendaCenter` };
    await recordMeetingFetchFailure(t.db, { ...failure, reason: "redirected_off_tenant" });
    await recordMeetingFetchFailure(t.db, { ...failure, reason: "timeout" });
    expect(t.statuses("website_forwarded")).toEqual(["page", "agendacenter"]);
  });

  it("re-checks the website once, and the verifier moves it", async () => {
    const t = await town(MOVED_WEB);
    t.forwarded();
    t.forwarded();
    expect(await recheck(t)).toMatchObject({ rechecked: 1, skipped: 0 });
    expect(t.site()).toMatchObject({ website_url: `${NEW}/`, status: "found" });
    expect(t.statuses("website_moved")).toEqual(["moved"]);
    const asked = t.asked.length;
    // The same signals, and a new one in the same month, ask for nothing more.
    t.forwarded("g1", "oakmere.org", "2026-12-24T13:00:00Z");
    expect(await recheck(t)).toMatchObject({ rechecked: 0, skipped: 0 });
    expect(t.asked).toHaveLength(asked);
  });

  it("does not ask a website that refused us, or one found again since", async () => {
    const t = await town(MOVED_WEB, 2);
    t.sqlite.exec(`INSERT INTO flow_runs (flow, subject_id, status, method, note, detail, ran_at)
      VALUES ('website_verify', 'g1', 'inconclusive', 'worker', '${OLD}/',
        '{"candidate_id":1,"http_status":403,"final_url":"${OLD}/","reasons":["blocked"]}',
        '2026-12-20T00:00:00Z')`);
    t.forwarded("g1");
    t.forwarded("g2", "oakmere2.org", "2026-10-01T00:00:00Z", 2);
    expect(await recheck(t)).toMatchObject({ rechecked: 0, skipped: 2 });
    expect(t.asked).toEqual([]);
    expect(t.statuses("website_forward_recheck")).toEqual(["refused", "superseded"]);
  });

  it("asks again next hour when the verifier did not get to it", async () => {
    const t = await town(MOVED_WEB);
    // An earlier check's mark says nothing about this run.
    t.sqlite.exec(
      `UPDATE website_candidates SET reasons = '["retry_after:2027-01-05T00:00:00.000Z"]'`,
    );
    t.forwarded();
    const busy = { ...t.verify, serverOf: () => Promise.resolve("s1"), busyServer: () => true };
    for (let hour = 0; hour < 5; hour++)
      expect(await recheckForwarded(t.db, t.bucket, { limit: 20, verify: busy })).toMatchObject({
        rechecked: 0,
        postponed: 1,
      });
    expect(t.asked).toEqual([]);
    expect(await recheck(t)).toMatchObject({ rechecked: 1, postponed: 0 });
    expect(t.site()).toMatchObject({ website_url: `${NEW}/` });
  });

  it("asks once when the site it forwards to refused us", async () => {
    const t = await town(MOVED_WEB);
    t.sqlite.exec(`INSERT INTO flow_runs (flow, subject_id, status, method, note, detail, ran_at)
      VALUES ('website_verify', 'g1', 'inconclusive', 'worker', '${NEW}/',
        '{"candidate_id":9,"http_status":403,"final_url":"${NEW}/","reasons":["blocked"]}',
        '2026-12-20T00:00:00Z')`);
    t.forwarded();
    expect(await recheck(t)).toMatchObject({ rechecked: 0, postponed: 0, skipped: 1 });
    const asked = t.asked.length;
    expect(t.asked.some((u) => u.startsWith(NEW))).toBe(false);
    t.forwarded("g1", "oakmere.org", "2026-12-24T13:00:00Z");
    expect(await recheck(t)).toMatchObject({ rechecked: 0, postponed: 0, skipped: 0 });
    expect(t.asked).toHaveLength(asked);
  });

  it("gives up a re-check that is cut short every time", async () => {
    const t = await town(MOVED_WEB);
    t.forwarded();
    // The clock is read once before the verifier starts, then the run dies.
    const crash = () => {
      let calls = 0;
      const now = () => {
        if (calls++ > 0) throw new Error("cut short");
        return new Date(NOW);
      };
      return { ...t.verify, now };
    };
    let runs = 0;
    for (let hour = 0; hour < 6; hour++)
      await recheckForwarded(t.db, t.bucket, { limit: 20, verify: crash() }).then(
        (r) => expect(r).toMatchObject({ rechecked: 0, postponed: 0 }),
        () => runs++,
      );
    expect(runs).toBe(3);
  });

  it("works off a vendor-wide move a few at a time", async () => {
    const t = await town({}, 7);
    for (let i = 1; i <= 7; i++)
      t.forwarded(`g${i}`, i === 1 ? "oakmere.org" : `oakmere${i}.org`, undefined, i);
    expect((await recheck(t, 3)).rechecked).toBe(3);
    expect((await recheck(t, 3)).rechecked).toBe(3);
    expect((await recheck(t, 3)).rechecked).toBe(1);
    expect((await recheck(t, 3)).rechecked).toBe(0);
  });

  it("a parked domain is no move: nothing is carried over", async () => {
    const t = await town({
      [`${OLD}/`]: { to: "https://parking.example/" },
      "https://parking.example/": PARKED,
    });
    t.location(1, `${OLD}/AgendaCenter`);
    t.forwarded();
    const r = await recheck(t);
    expect(r.verify?.verdicts).not.toHaveProperty("accepted");
    expect(t.statuses("website_moved")).toEqual([]);
    expect(await followMoves(t.db, { limit: 20 })).toEqual({
      followed: 0,
      skipped: 0,
      proposed: 0,
    });
    expect(t.rows("SELECT id FROM essential_locations")).toHaveLength(1);
  });

  it("holds a withdrawal when the day's cap is spent, unlike a person's own check", async () => {
    const t = await town({ [`${OLD}/`]: PARKED });
    const spent = Array.from(
      { length: WITHDRAWALS_PER_DAY },
      () => `('${WITHDRAWAL_FLOW}', '2026-12-24', 'withdrawn', '2026-12-24T11:00:00.000Z')`,
    );
    t.sqlite.exec(
      `INSERT INTO flow_runs (flow, subject_id, status, ran_at) VALUES ${spent.join(",")}`,
    );
    t.forwarded();
    expect((await recheck(t)).verify).toMatchObject({ held: 1, websitesWithdrawn: 0 });
    expect(t.site()).toMatchObject({ website_url: `${OLD}/`, status: "found" });
    expect(await check(t)).toMatchObject({ held: 0, websitesWithdrawn: 1 });
  });
});

describe("a website that forwards onto another government's website", () => {
  /** g2, a town of the same name in another county, has had NEW as its website all along. */
  const shared = async (theirs = `${NEW}/`) => {
    const t = await town(MOVED_WEB, 2);
    t.sqlite
      .exec(`UPDATE governments SET county_name = CASE id WHEN 'g1' THEN 'ADAMS' ELSE 'BROWN' END;
      UPDATE government_websites SET website_url = '${theirs}' WHERE government_id = 'g2'`);
    t.location(1, `${OLD}/minutes`);
    t.forwarded();
    const g1 = () =>
      t.rows(`SELECT w.website_url, w.status, c.verdict, c.verified_at, c.reasons
              FROM government_websites w JOIN website_candidates c ON c.id = w.candidate_id
              WHERE w.government_id = 'g1'`)[0]!;
    return { ...t, g1 };
  };

  it("is left as it was, on the list a person settles, and nothing is carried over", async () => {
    const t = await shared();
    expect((await recheck(t)).verify).toMatchObject({ held: 1, websitesWithdrawn: 0 });
    expect(t.g1()).toMatchObject({
      website_url: `${OLD}/`,
      status: "found",
      verdict: "accepted",
      verified_at: "2026-10-08T00:00:00Z",
    });
    expect(String(t.g1()["reasons"])).toContain(HELD_BY_CAP);
    expect(
      t.rows(`SELECT status, failure_reason FROM flow_runs WHERE flow = '${WITHDRAWAL_FLOW}'`),
    ).toEqual([{ status: "held", failure_reason: "peer_government_site:g2" }]);
    expect(t.statuses("website_moved")).toEqual([]);
    expect(await followMoves(t.db, { limit: 20 })).toMatchObject({ followed: 0, proposed: 0 });
    // Not asked again within the month.
    const asked = t.asked.length;
    await recheck(t);
    expect(t.asked).toHaveLength(asked);
  });

  it("moves when a person checks it by id: a joint site", async () => {
    const t = await shared();
    await recheck(t);
    expect(await check(t)).toMatchObject({ held: 0 });
    expect(t.g1()).toMatchObject({ website_url: `${NEW}/`, status: "found" });
    expect(String(t.g1()["reasons"])).not.toContain(HELD_BY_CAP);
    expect(t.statuses("website_moved")).toEqual(["moved"]);
  });

  it("moves when the other government only has a page there", async () => {
    const t = await shared(`${NEW}/villages/other`);
    expect((await recheck(t)).verify).toMatchObject({ held: 0 });
    expect(t.g1()).toMatchObject({ website_url: `${NEW}/` });
  });
});

describe("following a move", () => {
  const moved = async (web = MOVED_WEB) => {
    const t = await town(web);
    t.location(1, `${OLD}/AgendaCenter`);
    t.location(2, `${OLD}/Archive.aspx?AMID=36`, "");
    t.location(3, "https://oakmere.legistar.com/Calendar.aspx");
    await check(t);
    return t;
  };

  it("proposes the same paths on the new host, for the verifier to judge", async () => {
    const t = await moved();
    expect(await followMoves(t.db, { limit: 20, now: new Date(NOW) })).toEqual({
      followed: 1,
      skipped: 0,
      proposed: 2,
    });
    expect(
      t.rows(
        "SELECT url, verdict, score, label, verified_at FROM essential_locations WHERE id > 3",
      ),
    ).toEqual([
      {
        url: `${NEW}/AgendaCenter`,
        verdict: "pending",
        score: 0.9,
        label: "Agendas",
        verified_at: null,
      },
      {
        url: `${NEW}/Archive.aspx?AMID=36`,
        verdict: "pending",
        score: 0.9,
        label: "Agendas",
        verified_at: null,
      },
    ]);
    expect(await followMoves(t.db, { limit: 20 })).toEqual({
      followed: 0,
      skipped: 0,
      proposed: 0,
    });
  });

  it("shows the new address once confirmed, even beside a better-scored old one", async () => {
    const t = await moved();
    await followMoves(t.db, { limit: 20 });
    t.sqlite.exec("UPDATE essential_locations SET score = 0.1 WHERE id = 4");
    t.sqlite.exec("DELETE FROM essential_locations WHERE id IN (2, 3, 5)");
    await recordVerifications(
      t.db,
      t.bucket,
      [report(4, `${NEW}/AgendaCenter`, AC_BODY)],
      "cron",
      () => new Date(NOW),
    );
    expect(
      t.rows("SELECT status, location_id FROM government_essentials WHERE category = 'meetings'"),
    ).toEqual([{ status: "found", location_id: 4 }]);
  });

  it("a website that lands on a vendor's own address is not followed", async () => {
    const vendor = "https://in-oakmere.civicplus.com/";
    const t = await moved({ [`${OLD}/`]: { to: vendor }, [vendor]: HOME });
    expect(t.statuses("website_moved")).toEqual([]);
    expect(t.site()).toMatchObject({ website_url: `${OLD}/` });
  });

  it("a redirect that turns around leaves the old move unfollowed and returns to the old links", async () => {
    const web: Web = { ...MOVED_WEB };
    const t = await moved(web);
    // Before the first move was followed, the domains swap roles.
    web[`${OLD}/`] = HOME;
    web[`${NEW}/`] = { to: `${OLD}/` };
    await check(t);
    expect(t.site()).toMatchObject({ website_url: `${OLD}/` });
    expect(await followMoves(t.db, { limit: 20 })).toEqual({
      followed: 1,
      skipped: 1,
      proposed: 0,
    });
    expect(t.statuses("website_move_followed")).toEqual(["superseded", "followed"]);
    expect(t.rows("SELECT id FROM essential_locations")).toHaveLength(3);
  });

  it("proposes nothing on a new host that refused us", async () => {
    const t = await moved();
    t.sqlite.exec(`INSERT INTO flow_runs (flow, subject_id, status, method, note, detail, ran_at)
      VALUES ('website_verify', 'g1', 'inconclusive', 'worker', '${NEW}/',
        '{"candidate_id":1,"http_status":403,"final_url":"${NEW}/","reasons":["blocked"]}',
        '2026-12-24T12:30:00Z')`);
    expect(
      await followMoves(t.db, { limit: 20, now: new Date("2026-12-24T13:00:00Z") }),
    ).toMatchObject({ followed: 0, skipped: 1, proposed: 0 });
    expect(t.statuses("website_move_followed")).toEqual(["refused"]);
  });

  it("proposes there once the refusal has run out", async () => {
    const t = await moved();
    t.sqlite.exec(`INSERT INTO flow_runs (flow, subject_id, status, method, note, detail, ran_at)
      VALUES ('website_verify', 'g1', 'inconclusive', 'worker', '${NEW}/',
        '{"candidate_id":1,"http_status":403,"final_url":"${NEW}/","reasons":["blocked"]}',
        '2026-12-24T12:30:00Z')`);
    const follow = (now: string) => followMoves(t.db, { limit: 20, now: new Date(now) });
    expect(await follow("2026-12-24T13:00:00Z")).toMatchObject({ skipped: 1 });
    expect(await follow("2026-12-25T13:00:00Z")).toMatchObject({ skipped: 0, followed: 0 });
    expect(await follow("2027-03-24T13:00:00Z")).toMatchObject({ followed: 1, proposed: 2 });
  });

  it("carries the first host's links to the third when a second move comes early", async () => {
    const third = "https://www.oakmere-in.gov";
    const web: Web = { ...MOVED_WEB };
    const t = await moved(web);
    await followMoves(t.db, { limit: 20 });
    web[`${OLD}/`] = { to: `${third}/` };
    web[`${third}/`] = HOME;
    await check(t);
    expect(t.site()).toMatchObject({ website_url: `${third}/` });
    expect(await followMoves(t.db, { limit: 20 })).toMatchObject({ followed: 1, proposed: 2 });
  });

  it("carries no link of a host the website was only a page of", async () => {
    const t = await moved();
    t.location(9, "https://county.org/AgendaCenter");
    t.sqlite.exec(`INSERT INTO flow_runs (id, flow, subject_id, status, detail, ran_at)
      VALUES (0, 'website_moved', 'g1', 'moved', '{"candidate_id":1,"from":"county.org",
        "to":"oakmere.org","from_url":"https://county.org/360/Oakmere"}', '2026-01-01')`);
    await followMoves(t.db, { limit: 20 });
    expect(t.statuses("website_move_followed")).toEqual(["superseded", "followed"]);
    expect(
      t.rows("SELECT url FROM essential_locations WHERE url LIKE '%.gov%' ORDER BY url"),
    ).toEqual([{ url: `${NEW}/AgendaCenter` }, { url: `${NEW}/Archive.aspx?AMID=36` }]);
  });

  it("keeps a doubled slash a path, and judges again a page rejected before the move", async () => {
    const t = await moved();
    t.sqlite.exec(`UPDATE essential_locations SET url = '${OLD}//AgendaCenter' WHERE id = 1`);
    t.location(8, `${NEW}/Archive.aspx?AMID=36`);
    t.location(9, `${OLD}/Bad`);
    t.location(10, `${NEW}/Bad`);
    t.sqlite.exec(`UPDATE essential_locations SET verdict = 'rejected' WHERE id IN (8, 10);
      INSERT INTO flow_runs (flow, subject_id, status, detail, ran_at)
      VALUES ('essentials_reject', 'g1', 'rejected', '{"location_id":10}', '2026-12-01')`);
    expect(await followMoves(t.db, { limit: 20 })).toMatchObject({ proposed: 2 });
    expect(
      t.rows("SELECT url, verdict FROM essential_locations WHERE url LIKE '%.gov%' ORDER BY id"),
    ).toEqual([
      { url: `${NEW}/Archive.aspx?AMID=36`, verdict: "pending" },
      { url: `${NEW}/Bad`, verdict: "rejected" }, // a person's rejection stands
      { url: `${NEW}//AgendaCenter`, verdict: "pending" },
    ]);
  });

  it("does not carry paths from or to a page on another government's site", async () => {
    const t = await moved();
    t.sqlite.exec(`UPDATE government_websites SET website_url = '${NEW}/360/Town-of-Oakmere'`);
    await followMoves(t.db, { limit: 20 });
    expect(t.statuses("website_move_followed")).toEqual(["not_whole_site"]);
  });

  it("logs moves older than the log from the checks on record, once", async () => {
    const t = await moved();
    t.sqlite.exec("DELETE FROM flow_runs WHERE flow = 'website_moved'");
    expect(await logPastMoves(t.db, ["g1"])).toEqual([{ governmentId: "g1", status: "no_move" }]);
    t.sqlite.exec(`INSERT INTO flow_runs (flow, subject_id, status, detail, ran_at)
      VALUES ('website_verify', 'g1', 'accepted', '{"candidate_id":1,"final_url":"${OLD}/"}', '2026-10-08')`);
    const past = { governmentId: "g1", from: "oakmere.org", to: "oakmere.gov" };
    expect(await logPastMoves(t.db, ["g1"])).toEqual([{ ...past, status: "logged" }]);
    expect(await logPastMoves(t.db, ["g1"])).toEqual([{ ...past, status: "already_logged" }]);
    expect(await followMoves(t.db, { limit: 20 })).toMatchObject({ followed: 1, proposed: 2 });
  });
});

// The package targets Workers: node:fs has no types here.
const readText = read as unknown as (path: URL, encoding: "utf8") => string;
const PAGE = readText(
  new URL("./fixtures/meetings/agendacenter-watsonville.html", import.meta.url),
  "utf8",
);

describe("the AgendaCenter moves with the website", () => {
  const listing = (host: string) => ({
    meetingSourceId: 7,
    url: `${host}/AgendaCenter`,
    contentType: "text/html",
    body: `${PAGE}<!-- ${host} -->`,
  });

  const withSource = async (count = 1) => {
    const t = await town(MOVED_WEB, count);
    t.location(1, `${OLD}/AgendaCenter`);
    t.sqlite.exec(`INSERT INTO meeting_sources (id, government_id, website_candidate_id,
        essential_location_id, platform, tenant, portal_url, status, created_at)
      VALUES (7, 'g1', 1, 1, 'agendacenter', '${OLD}', '${OLD}/AgendaCenter', 'active', '2026-10-10')`);
    return t;
  };

  it("stays one source while another government's link also names the new portal", async () => {
    const t = await withSource(2);
    await check(t);
    t.location(2, `${NEW}/AgendaCenter`);
    t.sqlite
      .exec(`UPDATE government_websites SET website_url = '${NEW}/' WHERE government_id = 'g2';
      INSERT INTO essential_locations (id, government_id, website_candidate_id, category, url,
        host_kind, method, verdict, found_at, verified_at)
      VALUES (3, 'g2', 2, 'meetings', '${NEW}/AgendaCenter', 'own_site', 'module_path', 'confirmed',
              '2026-12-01', '2026-12-01')`);
    const sources = () =>
      t.rows("SELECT id, tenant, status FROM meeting_sources WHERE government_id = 'g1'");
    await refreshMeetingSources(t.db);
    // Not hidden with the new portal, and no second source.
    expect(sources()).toEqual([{ id: 7, tenant: OLD, status: "active" }]);
    // Looked at once a week, not every hour.
    expect(await moveMeetingSources(t.db, { now: new Date(NOW) })).toBe(0);
    expect(t.statuses("meeting_source_move_waiting")).toEqual(["waiting"]);
    await moveMeetingSources(t.db, { now: new Date(NOW) });
    expect(t.statuses("meeting_source_move_waiting")).toEqual(["waiting"]);
    t.sqlite.exec("UPDATE essential_locations SET verdict = 'rejected' WHERE id = 3");
    await refreshMeetingSources(t.db);
    expect(sources()).toEqual([{ id: 7, tenant: NEW, status: "active" }]);
  });

  it("keeps an agenda's items published, unread again, and ignores a load of the old address", async () => {
    const t = await withSource();
    await recordMeetingSnapshot(t.db, t.bucket, listing(OLD), new Date("2026-12-16T00:00:00Z"));
    const parser = AGENDA_PDF_CHECKED_PARSERS[0];
    t.sqlite
      .exec(`INSERT INTO agenda_items (id, meeting_id, government_id, platform, vendor_item_id,
        title, snapshot_id, first_seen_at, updated_at)
      SELECT m.id, m.id, 'g1', 'agendacenter', 'i' || m.id, 'Item', 1, 'x', 'y' FROM meetings m
      WHERE m.agenda_url IS NOT NULL;
      INSERT INTO flow_runs (flow, subject_id, status, method, detail, ran_at)
      SELECT '${AGENDA_ITEMS_FLOW}', 'meeting:' || m.id, 'loaded', 'items',
             json_object('url', m.agenda_url, 'parser', '${parser}'), '2026-12-24' FROM meetings m
      WHERE m.agenda_url IS NOT NULL`);
    const published = () =>
      t.rows(`SELECT i.id FROM agenda_items i WHERE ${agendaItemPublishableSql("i")}`).length;
    const due = async () =>
      (
        await listAgendaMeetings(t.db, {
          platform: "agendacenter",
          state: null,
          afterId: 0,
          since: "2000-01-01",
          until: "2026-12-31",
          limit: 100,
          pendingOnly: true,
          pdfParser: { version: parser, now: new Date(NOW) },
        })
      ).length;
    const before = published();
    expect(before).toBeGreaterThan(0);
    expect(await due()).toBe(0);
    await check(t);
    t.location(2, `${NEW}/AgendaCenter`);
    expect(await moveMeetingSources(t.db)).toBe(1);
    await recordMeetingSnapshot(t.db, t.bucket, listing(NEW), new Date(NOW));
    expect(published()).toBe(before);
    expect(await due()).toBe(0);

    await recordMeetingFetchFailure(t.db, {
      meetingSourceId: 7,
      url: `${OLD}/AgendaCenter`,
      reason: "redirected_off_tenant",
    });
    expect(t.rows("SELECT status FROM meeting_sources")).toEqual([{ status: "active" }]);
    expect(t.statuses("website_forwarded")).toEqual([]);
  });

  it("keeps one source, one meeting and one row a document", async () => {
    const t = await withSource();
    await recordMeetingSnapshot(t.db, t.bucket, listing(OLD), new Date("2026-12-16T00:00:00Z"));
    const counts = () =>
      t.rows(`SELECT (SELECT COUNT(*) FROM meeting_sources) sources,
        (SELECT COUNT(*) FROM meetings) meetings, (SELECT COUNT(*) FROM meeting_documents) documents`)[0];
    const before = counts();
    expect(before).toMatchObject({ sources: 1 });
    expect(before!["documents"]).toBeGreaterThan(2);
    for (const day of ["20", "21", "22"])
      await recordMeetingFetchFailure(
        t.db,
        { meetingSourceId: 7, url: `${OLD}/AgendaCenter`, reason: "redirected_off_tenant" },
        new Date(`2026-12-${day}T00:00:00Z`),
      );

    // Hour 1: the website is re-checked and moves. Hour 2: its links are proposed.
    const run = () => runWebsiteMoves(t.db, t.bucket, { limit: 20, verify: t.verify });
    expect((await run()).forwarded.rechecked).toBe(1);
    expect((await run()).moves.proposed).toBe(1);
    expect(await moveMeetingSources(t.db)).toBe(0); // its new link is not confirmed yet
    t.sqlite.exec(
      "UPDATE essential_locations SET verdict = 'confirmed', verified_at = '2026-12-24' WHERE id = 2",
    );
    expect((await run()).sourcesMoved).toBe(1);
    expect(t.rows("SELECT id, tenant, essential_location_id, status FROM meeting_sources")).toEqual(
      [{ id: 7, tenant: NEW, essential_location_id: 2, status: "active" }],
    );
    expect((await run()).sourcesMoved).toBe(0);
    // The failures were the old address's: the new one is due at once.
    const due = await listDueMeetingSources(t.db, { now: new Date(NOW) });
    expect(due.map((d) => d.tenant)).toEqual([NEW]);

    await recordMeetingSnapshot(t.db, t.bucket, listing(NEW), new Date(NOW));
    expect(counts()).toEqual(before);
    expect(
      t.rows(`SELECT url FROM meeting_documents WHERE url LIKE '${OLD}/%'
              UNION ALL SELECT agenda_url FROM meetings WHERE agenda_url LIKE '${OLD}/%'`),
    ).toEqual([]);
  });
});

describe("AgendaCenters that moved, some of them numbering their agendas anew", () => {
  const IDS = [769, 868, 1548, 1706, 2029];
  /** These start again at 1 on the new domain; the others keep their numbers. */
  const RESTART = [868, 2029];
  const from = (id: number) => `https://www.town${id}.example.org`;
  const to = (id: number) => `https://www.town${id}.example.gov`;
  const entry = ([id, date, title]: readonly [number, string, string]) => {
    const [y, m, d] = date.split("-");
    const file = (kind: string) => `/AgendaCenter/ViewFile/${kind}/_${m}${d}${y}-${id}`;
    return `<tr class="catAgendaRow"><td><p><a href="${file("Agenda")}">${title}</a></p>
      <a href="${file("Minutes")}">Minutes</a></td></tr>`;
  };
  const BEFORE = [
    [1, "2026-03-10", "Budget hearing"],
    [2, "2026-04-14", "Zoning hearing"],
    [3, "2026-12-08", "Regular meeting"],
  ] as const;

  const moved = async () => {
    const t = await town();
    const load = (id: number, host: string, rows: readonly (readonly [number, string, string])[]) =>
      recordMeetingSnapshot(
        t.db,
        t.bucket,
        {
          ...{ meetingSourceId: id, url: `${host}/AgendaCenter`, contentType: "text/html" },
          body: `<h2 aria-controls="category-panel-2">Town Council</h2><span id="section2">${rows.map(entry).join("")}<!-- ${host} -->`,
        },
        new Date(NOW),
      );
    for (const id of IDS) {
      t.location(id, `${from(id)}/AgendaCenter`);
      t.sqlite.exec(`INSERT INTO meeting_sources (id, government_id, website_candidate_id,
          essential_location_id, platform, tenant, portal_url, status, created_at)
        VALUES (${id}, 'g1', 1, ${id}, 'agendacenter', '${from(id)}', '${from(id)}/AgendaCenter', 'active', '2026-10-10')`);
      await load(id, from(id), BEFORE);
    }
    const all = (sql: string) => t.rows(sql).map((r) => ({ ...r }));
    const meetings = (id: number) =>
      all(`SELECT id, vendor_event_id AS event, meeting_date AS date, title, agenda_url AS agenda
           FROM meetings WHERE meeting_source_id = ${id} ORDER BY id`);
    const documents = (id: number) =>
      all(`SELECT d.meeting_id, d.url FROM meeting_documents d JOIN meetings m ON m.id = d.meeting_id
           WHERE m.meeting_source_id = ${id} ORDER BY d.id`);
    const before = new Map(IDS.map((id) => [id, { m: meetings(id), d: documents(id) }]));
    for (const id of IDS)
      t.sqlite.exec(`UPDATE meeting_sources SET tenant = '${to(id)}' WHERE id = ${id};
        INSERT INTO flow_runs (flow, subject_id, status, detail, ran_at)
        VALUES ('meeting_source_moved', 'meeting_source:${id}', 'moved',
                '{"from":"${from(id)}","to":"${to(id)}"}', '2026-12-24')`);
    return { ...t, load, meetings, documents, before };
  };
  const date = (r: Record<string, unknown>) => [r["title"], r["date"]];

  it("loses no stored meeting and changes no date, on the first load and later ones", async () => {
    const t = await moved();
    const next = [4, "2026-12-15", "Special meeting"] as const;
    const anew = [
      [1, "2026-12-15", "Special meeting"],
      [2, "2026-12-22", "Work session"],
    ] as const;
    for (const round of [1, 2])
      for (const id of IDS) {
        const restarts = RESTART.includes(id);
        const r = await t.load(id, to(id), restarts ? anew : [...BEFORE, next]);
        expect(r.renumbered).toBe(restarts ? 2 : undefined);
        expect(r.inserted).toBe(round === 2 ? 0 : restarts ? 2 : 1);
        if (round === 2) expect([r.updated, r.documents]).toEqual([0, 0]);
      }
    for (const id of IDS) {
      const was = t.before.get(id)!;
      const now = t.meetings(id);
      expect(now.slice(0, 3).map(date)).toEqual(was.m.map(date));
      expect(now.map((m) => m["id"]).slice(0, 3)).toEqual(was.m.map((m) => m["id"]));
      if (RESTART.includes(id)) {
        // The old ones as they were, documents too; the new ones beside them.
        expect(now.slice(0, 3)).toEqual(was.m);
        expect(t.documents(id).slice(0, 6)).toEqual(was.d);
        expect(now.slice(3).map((m) => [m["event"], ...date(m)])).toEqual([
          [`1@town${id}.example.gov`, "Special meeting", "2026-12-15"],
          [`2@town${id}.example.gov`, "Work session", "2026-12-22"],
        ]);
        expect(t.documents(id)).toHaveLength(6 + 4);
      } else {
        // As before: the same rows, at the new address.
        expect(now.map((m) => m["event"])).toEqual(["1", "2", "3", "4"]);
        expect(now.every((m) => String(m["agenda"]).startsWith(`${to(id)}/`))).toBe(true);
        expect(t.documents(id)).toHaveLength(8);
      }
    }
  });

  it("still follows a meeting that is rescheduled, on a new number too", async () => {
    const t = await moved();
    const [kept, anew] = [769, 868];
    await t.load(kept, to(kept), BEFORE);
    await t.load(kept, to(kept), [[3, "2026-12-29", "Regular meeting"]]);
    expect(t.meetings(kept).map(date)[2]).toEqual(["Regular meeting", "2026-12-29"]);
    expect(t.meetings(kept)).toHaveLength(3);
    await t.load(anew, to(anew), [[1, "2026-12-15", "Special meeting"]]);
    // Even to the very day of the old meeting that had its number.
    for (const day of ["2026-12-16", "2026-03-10"]) {
      await t.load(anew, to(anew), [[1, day, "Special meeting"]]);
      expect(t.meetings(anew).slice(0, 3)).toEqual(t.before.get(anew)!.m);
      expect(t.meetings(anew).slice(3).map(date)).toEqual([["Special meeting", day]]);
    }
    // One that has not moved: the number alone says which meeting it is.
    t.sqlite.exec(`DELETE FROM flow_runs WHERE flow = 'meeting_source_moved';
      UPDATE meeting_sources SET tenant = '${from(1548)}' WHERE id = 1548`);
    await t.load(1548, from(1548), [[3, "2026-12-29", "Regular meeting"]]);
    expect(t.meetings(1548).map(date)[2]).toEqual(["Regular meeting", "2026-12-29"]);
    expect(t.meetings(1548)).toHaveLength(3);
  });

  it("names a meeting that may show twice, once: its date changed while the site moved", async () => {
    const t = await moved();
    // 3 was on December 8. The restarted 1 and 2 are other meetings.
    const rows = [
      [1, "2026-03-24", "Special meeting"],
      [2, "2026-12-22", "Zoning hearing"],
      [3, "2026-12-10", "Regular meeting"],
    ] as const;
    const first = await t.load(868, to(868), rows);
    expect(first).toMatchObject({
      renumbered: 3,
      maybeTwice: ["source 868: 2026-12-08 and 2026-12-10"],
    });
    expect((await t.load(868, to(868), rows)).maybeTwice).toBeUndefined();
  });

  it("finds such a row in the site's listing by the number it has there", () => {
    const row = {
      ...{ platform: "agendacenter", tenant: to(868) },
      vendor_event_id: "1@town868.example.gov",
    };
    const page = `<span id="section2">${entry([1, "2026-12-15", "Special meeting"])}`;
    expect(liveMeeting(row, page)?.title).toBe("Special meeting");
  });

  it("removes no old meeting for a placeholder that has its number", async () => {
    const t = await moved();
    const r = await t.load(868, to(868), [[1, "2026-12-30", "Pending Agenda Items"]]);
    expect(r.placeholders).toBe(1);
    expect(t.meetings(868)).toEqual(t.before.get(868)!.m);
    expect(t.rows("SELECT 1 FROM meeting_details WHERE withdrawn_at IS NOT NULL")).toEqual([]);
  });

  it("keeps the new numbers' rows when the site moves once more", async () => {
    const t = await moved();
    const rows = [[1, "2026-12-15", "Special meeting"]] as const;
    await t.load(868, to(868), rows);
    const third = "https://www.town868.example.us";
    t.sqlite.exec(`UPDATE meeting_sources SET tenant = '${third}' WHERE id = 868;
      INSERT INTO flow_runs (flow, subject_id, status, detail, ran_at)
      VALUES ('meeting_source_moved', 'meeting_source:868', 'moved', '{"from":"${to(868)}"}', '2026-12-25')`);
    await t.load(868, third, rows);
    expect(t.meetings(868).map(date)).toEqual([
      ...t.before.get(868)!.m.map(date),
      ["Special meeting", "2026-12-15"],
    ]);
  });
});

describe("an agenda already read", () => {
  it("is the same PDF after the website moved, and another one at another path", async () => {
    const { sqlite } = await migratedD1();
    const same = (a: string, b: string) =>
      sqlite.prepare(`SELECT ${sameAgendaPdfSql(`'${a}'`, `'${b}'`)} AS same`).get()?.["same"];
    const pdf = "/AgendaCenter/ViewFile/Agenda/_12152026-114";
    expect(same(OLD + pdf, NEW + pdf)).toBe(1);
    expect(same(OLD + pdf, `${OLD}/AgendaCenter/ViewFile/Agenda/_12152026-115`)).toBe(0);
    expect(same("https://a.org/x.pdf", "https://b.org/x.pdf")).toBe(0);
  });
});

describe("the hourly job's switch and vocabularies", () => {
  it("is off unless WEBSITE_MOVES is a number, and capped", () => {
    expect(websiteMovesLimit({})).toBe(0);
    expect(websiteMovesLimit({ WEBSITE_MOVES: "0" })).toBe(0);
    expect(websiteMovesLimit({ WEBSITE_MOVES: "all" })).toBe(0);
    expect(websiteMovesLimit({ WEBSITE_MOVES: "20" })).toBe(20);
    expect(websiteMovesLimit({ WEBSITE_MOVES: "999" })).toBe(MAX_WEBSITE_MOVES);
    const hours = Array.from({ length: 60 }, (_, m) => Date.UTC(2026, 11, 24, 5, m));
    expect(hours.filter(isWebsiteMovesTick)).toHaveLength(1);
  });
  it("lists every status", () => {
    expect([...FORWARD_RECHECK_STATUSES]).toEqual([
      "started",
      "rechecked",
      "postponed",
      "refused",
      "superseded",
      "outside",
    ]);
    expect([...MOVE_FOLLOWED_STATUSES]).toEqual([
      "followed",
      "refused",
      "superseded",
      "not_whole_site",
    ]);
  });
});
