import { describe, it, expect } from "vitest";
import {
  EXTERNAL_WEEKLY_SCOPE,
  externalWeeklyReport,
  type ExternalTotals,
  type ExternalWeeklyRun,
} from "../external-weekly.js";
import { AUDIT_HOST_ONLY, externalQueue, recordExternalPages } from "../website-verify.js";
import { migratedD1, seedGovernments } from "./sqlite-d1.js";

const NOW = new Date("2026-12-23T12:00:00Z");
const totals = (t: Partial<ExternalTotals> = {}): ExternalTotals => ({
  fetched: 30,
  noAnswer: 45,
  blockedByRobots: 5,
  reported: 30,
  websitesFound: 2,
  verdicts: { accepted: 2, inconclusive: 28 },
  ...t,
});
const report = (r: Partial<ExternalWeeklyRun> = {}) =>
  externalWeeklyReport({
    now: NOW,
    minutes: 3.6,
    due: 80,
    limit: 200,
    checker: totals(),
    checkerExit: 0,
    ...r,
  });

describe("externalWeeklyReport", () => {
  it("says what was due, tried and found in one line", () => {
    expect(report()).toEqual({
      problem: false,
      line:
        "Outside check 2026-12-23: 80 due, 80 tried, 0 left | 2 websites found | " +
        "verdicts: accepted 2, inconclusive 28 | no answer 45, robots.txt said no 5 | 4 min",
    });
  });
  it("is quiet when nothing is due", () => {
    const none = totals({ fetched: 0, noAnswer: 0, blockedByRobots: 0, verdicts: {} });
    expect(report({ due: 0, checker: none })).toMatchObject({ problem: false });
  });
  it("names the limit when more was due than one run takes", () => {
    const r = report({ due: 300, limit: 80 });
    expect(r.problem).toBe(true);
    expect(r.line).toMatch(/^PROBLEM \(300 due is more .*80 tried, 220 left \(limit 80\)/);
  });
  it.each<[Partial<ExternalWeeklyRun>, RegExp]>([
    [
      { checker: null, checkerExit: null },
      /^PROBLEM \(the checker ended without a summary\) .*no counts/,
    ],
    [{ checkerExit: 1 }, /^PROBLEM \(the checker exited 1\)/],
    [{ checkerExit: null }, /^PROBLEM \(the checker exited killed\)/],
    [{ checker: totals({ fetched: 0 }) }, /^PROBLEM \(none of 45 sites answered/],
    [
      { checker: totals({ fetched: 0, noAnswer: 0, blockedByRobots: 0 }) },
      /^PROBLEM \(nothing was tried\)/,
    ],
  ])("asks for a look: %j", (run, line) => {
    const r = report(run);
    expect(r.problem).toBe(true);
    expect(r.line).toMatch(line);
    expect(r.line).not.toContain("\n");
  });
});

describe("externalQueue, weekly scope (real SQL)", () => {
  it("holds registered .gov and 520/526 addresses of governments without a website", async () => {
    const { db, sqlite } = await migratedD1();
    seedGovernments(sqlite, [
      { id: "1", name: "TOWN OF COEYMANS", state: "NY", county: "ALBANY" },
      { id: "2", name: "TOWN OF BERNE", state: "NY", county: "ALBANY" },
    ]);
    const row = (
      [id, gov, source, verdict, reason]: [number, string, string, string, string],
      extra = "",
      at = "2026-11-01",
    ) =>
      sqlite.exec(`INSERT INTO website_candidates
        (id, government_id, url, source, found_at, verdict, verified_at, reasons) VALUES
        (${id}, '${gov}', 'https://site${id}.example/', '${source}', '2026-10-01', '${verdict}',
         '${at}', '["${reason}"${extra}]')`);
    row([1, "1", "cisa_dotgov", "inconclusive", "blocked:http_403"]);
    row([2, "1", "census", "unreachable", "http_520"]);
    row([3, "1", "directory", "unreachable", "http_526"]);
    row([4, "1", "census", "inconclusive", "blocked:http_403"]); // not a .gov
    row([5, "1", "census", "unreachable", "http_522"]);
    row([6, "1", "cisa_dotgov", "unreachable", "network:dns"]); // no such host from anywhere
    row([7, "1", "cisa_dotgov", "rejected", "parked_domain"]);
    row([8, "2", "cisa_dotgov", "unreachable", "http_526"]); // has a website
    row([9, "2", "census", "accepted", "title_phrase"], `,"via:container"`, "2026-08-01");
    // Six days ago and an hour: due again, though last week's run was less than 7 days back.
    row(
      [10, "1", "cisa_dotgov", "inconclusive", "blocked:http_403"],
      `,"via:container"`,
      "2026-12-17T11:00:00.000Z",
    );
    row(
      [11, "1", "cisa_dotgov", "inconclusive", "blocked:http_403"],
      `,"via:container"`,
      "2026-12-20T11:00:00.000Z",
    );
    sqlite.exec(`INSERT INTO government_websites (government_id, website_url, status, candidate_id, updated_at)
      VALUES ('2', 'https://site9.example/', 'found', 9, '2026-08-01')`);
    const ids = async (scope?: typeof EXTERNAL_WEEKLY_SCOPE) =>
      (await externalQueue(db, 0, 50, NOW, scope)).map((i) => i.id);
    // The registry's .gov, listed by the census too: one fetch served both, and only the census
    // row says why it failed.
    row([12, "1", "census", "unreachable", "network:timeout"]);
    sqlite.exec("UPDATE website_candidates SET url = 'http://www.site6.example' WHERE id = 12");
    expect(await ids(EXTERNAL_WEEKLY_SCOPE)).toEqual([2, 3, 12]); // 1, 10 and 11 refused us
    expect(await ids()).toEqual([2, 3, 5, 9, 12]);
  });

  it("lets the www twin stand in, except for a current website or a host judged by itself", async () => {
    const { db, sqlite } = await migratedD1();
    seedGovernments(sqlite, [
      { id: "1", name: "TOWN OF COEYMANS", state: "NY", county: "ALBANY" },
      { id: "2", name: "TOWN OF BERNE", state: "NY", county: "ALBANY" },
      { id: "3", name: "TOWN OF KNOX", state: "NY", county: "ALBANY" },
    ]);
    sqlite.exec(`
      INSERT INTO website_candidates (id, government_id, url, source, found_at, verdict, verified_at, reasons) VALUES
        (1, '1', 'https://a.example/', 'census', '2026-10-01', 'unreachable', '2026-11-01', '["network:connection"]'),
        (2, '2', 'https://b.example/', 'census', '2026-10-01', 'unreachable', '2026-11-01', '["network:connection"]'),
        (3, '2', 'https://www.b.example/', 'census', '2026-10-01', 'rejected', '2026-11-01', '["audit:x","${AUDIT_HOST_ONLY}"]'),
        (4, '3', 'https://c.example/', 'census', '2026-08-01', 'accepted', '2026-08-01', '["title_phrase","via:container"]');
      INSERT INTO government_websites (government_id, website_url, status, candidate_id, updated_at)
        VALUES ('3', 'https://c.example/', 'found', 4, '2026-08-01');`);
    const items = await externalQueue(db, 0, 50, NOW);
    expect(items.map((i) => [i.id, i.www_twin])).toEqual([
      [1, true],
      [2, false],
      [4, false],
    ]);
  });
});

describe("a page from the www twin", () => {
  const post = async (body: string) => {
    const { db, sqlite } = await migratedD1();
    seedGovernments(sqlite, [{ id: "1", name: "TOWN OF COEYMANS", state: "NY", county: "ALBANY" }]);
    sqlite.exec(`INSERT INTO website_candidates (id, government_id, url, source, found_at, verdict, verified_at, reasons)
      VALUES (1, '1', 'https://www.coeymans.gov/', 'census', '2026-10-01', 'unreachable', '2026-11-01', '["network:connection"]')`);
    const page = {
      status: 200,
      finalUrl: "https://coeymans.gov/",
      contentType: "text/html",
      body,
    };
    const bucket = { put: () => Promise.resolve(null) } as unknown as R2Bucket;
    const s = await recordExternalPages(
      db,
      bucket,
      [{ candidateId: 1, page, twin: true }],
      "container",
      () => NOW,
    );
    return { s, row: sqlite.prepare("SELECT verdict FROM website_candidates").get() };
  };
  it("answers for the listed host", async () => {
    const { row } = await post(
      "<title>Town of Coeymans, New York</title><body>Town of Coeymans town board agenda minutes clerk</body>",
    );
    expect(row).toEqual({ verdict: "accepted" });
  });
  it("never against it: a parked twin is no answer", async () => {
    const { s, row } = await post(
      "<title>coeymans.gov</title><body>This domain is parked free, courtesy of GoDaddy. Buy this domain</body>",
    );
    expect(row).toEqual({ verdict: "unreachable" });
    expect(s).toMatchObject({ checked: 0, noAnswer: 1 });
  });
});
