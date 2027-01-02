import { describe, expect, it } from "vitest";
import {
  LINK_CHECK_REASONS,
  LINK_CHECK_STATUSES,
  MAX_LINK_CHECKS_POST,
  MEETINGS_LINK_CHECK_FLOW,
  classifyLinkCheck,
  refusalMarker,
  latestLinkChecks,
  parseLinkChecks,
  publishableMeeting,
  WITHHELD_REASONS,
  recordLinkChecks,
  withoutCacheTag,
  withPublishDecisions,
  type LatestLinkCheck,
  type LinkResponse,
} from "../meetings-links.js";
import { recordDocTexts } from "../meetings-doc-text.js";
import { migratedD1 } from "./sqlite-d1.js";

const PDF = "https://town.gov/uploads/agenda-2026-11-03.pdf";
const answer = (over: Partial<LinkResponse>): LinkResponse => ({
  url: PDF,
  httpStatus: 200,
  finalUrl: PDF,
  contentType: "application/pdf",
  bodyStart: "",
  ...over,
});

describe("refusalMarker", () => {
  it("names what made the answer a refusal", () => {
    const of = (status: number, body: string, wafAction: string | null = null) =>
      refusalMarker({ status, body, wafAction });
    expect(of(200, "<title>Just a moment...</title>")).toBe("<title>Just a moment");
    expect(of(200, "", "challenge")).toBe("waf challenge");
    expect(of(200, "<p>solve this captcha</p>")).toBe("captcha");
    expect(of(200, "<title>Access Denied</title>")).toBe("<title>Access Denied");
    expect(of(469, "no")).toBe("status 469");
  });
});

describe("classifyLinkCheck", () => {
  it("a document that answers is live", () => {
    expect(classifyLinkCheck(answer({}))).toEqual({ status: "live", reason: "ok" });
    // An HTML agenda page, and a video page, are live when they answer.
    const page = "https://town.gov/agendas/2026-11-03";
    expect(
      classifyLinkCheck(
        answer({
          url: page,
          finalUrl: page,
          contentType: "text/html",
          bodyStart: "<title>Agenda</title>",
        }),
      ),
    ).toEqual({ status: "live", reason: "ok" });
  });

  it("dead only when the site says so: 404, 410, a not-found page, a redirect home", () => {
    expect(classifyLinkCheck(answer({ httpStatus: 404 })).status).toBe("dead");
    expect(classifyLinkCheck(answer({ httpStatus: 410 })).reason).toBe("gone");
    expect(
      classifyLinkCheck(
        answer({
          contentType: "text/html; charset=utf-8",
          bodyStart: "<html><title>Page Not Found | Town of X</title>",
        }),
      ),
    ).toEqual({ status: "dead", reason: "soft_404" });
    expect(
      classifyLinkCheck(answer({ contentType: "text/html", bodyStart: "<title>Error 404</title>" }))
        .reason,
    ).toBe("soft_404");
    for (const home of ["https://town.gov/", "https://town.gov", "https://town.gov/index.php"]) {
      expect(classifyLinkCheck(answer({ finalUrl: home, contentType: "text/html" })), home).toEqual(
        {
          status: "dead",
          reason: "home_redirect",
        },
      );
    }
  });

  it("anything it cannot judge is unknown, never live or dead", () => {
    const reasons = [
      [{ httpStatus: null }, "no_answer"],
      [{ robotsBlocked: true }, "blocked_robots"],
      [{ wall: true }, "blocked_waf"],
      [{ httpStatus: 403 }, "blocked_waf"],
      [{ httpStatus: 429 }, "blocked_waf"],
      [{ httpStatus: 503 }, "server_error"],
      [{ httpStatus: 400 }, "other_status"],
      [{ httpStatus: 304 }, "other_status"],
      // A .pdf answered by a page that does not say "not found": a viewer or an error page.
      [{ contentType: "text/html", bodyStart: "<title>Town of X</title>" }, "html_for_document"],
    ] as const;
    for (const [over, reason] of reasons) {
      expect(classifyLinkCheck(answer(over)), reason).toEqual({ status: "unknown", reason });
    }
  });

  it("does not read a street number or a page about 404s as not found", () => {
    const page = "https://town.gov/meetings/council";
    for (const title of ["Council meets at 404 Main Street", "Ordinance 404 hearing"]) {
      expect(
        classifyLinkCheck(
          answer({
            url: page,
            finalUrl: page,
            contentType: "text/html",
            bodyStart: `<title>${title}</title>`,
          }),
        ).status,
        title,
      ).toBe("live");
    }
  });

  it("a site root that answers is not a redirect home; another document is not one either", () => {
    const root = "https://town.gov/";
    expect(
      classifyLinkCheck(answer({ url: root, finalUrl: root, contentType: "text/html" })).status,
    ).toBe("live");
    expect(
      classifyLinkCheck(answer({ finalUrl: "https://cdn.town.gov/files/agenda-2026-11-03.pdf" }))
        .status,
    ).toBe("live");
  });

  it("only emits statuses and reasons the vocabularies name", () => {
    expect(LINK_CHECK_STATUSES).toEqual(["live", "dead", "unknown"]);
    expect(LINK_CHECK_REASONS).toEqual(
      expect.arrayContaining(["ok", "not_found", "gone", "soft_404", "home_redirect", "no_answer"]),
    );
  });
});

describe("classifyLinkCheck: review cases", () => {
  it("a video platform answers 200 for a removed video: held, never live", () => {
    for (const url of [
      "https://www.youtube.com/watch?v=x",
      "https://youtu.be/x",
      "https://vimeo.com/123",
      "https://www.facebook.com/town/videos/1",
      "https://www.youtube-nocookie.com/embed/abc",
    ]) {
      expect(
        classifyLinkCheck(
          answer({
            url,
            finalUrl: url,
            contentType: "text/html",
            bodyStart: "<title> - YouTube</title>",
          }),
        ),
        url,
      ).toEqual({ status: "unknown", reason: "video_host" });
    }
    // ... but a 404 from one is still dead.
    expect(classifyLinkCheck(answer({ url: "https://vimeo.com/1", httpStatus: 404 })).status).toBe(
      "dead",
    );
  });

  it("Rogers: a document link answered with the site's home page is dead", () => {
    // cityofrogerstx.gov/?dlp_document=... answered 200 with its home page, no redirect.
    const home = (canonical: string, extra = "") =>
      `<!DOCTYPE html><html><head><title>City of Rogers, Texas | Official Site</title>` +
      `${extra}<link rel="canonical" href="${canonical}" /></head><body>Welcome</body></html>`;
    const doc =
      "https://cityofrogerstx.gov/?dlp_document=sep-29th-2026-special-called-public-hearing-agenda-tax-rate-hearing";
    expect(
      classifyLinkCheck(
        answer({
          url: doc,
          finalUrl: doc,
          contentType: "text/html; charset=UTF-8",
          bodyStart: home("https://cityofrogerstx.gov/"),
        }),
      ),
    ).toEqual({ status: "dead", reason: "home_page" });
    // The same with the attributes in another order, or for a .pdf path. og:url alone is not
    // read: themes copy the site root into it on every page.
    expect(
      classifyLinkCheck(
        answer({
          contentType: "text/html",
          bodyStart: `<head><meta content="https://town.gov/index.php" property="og:url"></head>`,
        }),
      ).reason,
    ).toBe("html_for_document");
    expect(
      classifyLinkCheck(
        answer({
          contentType: "text/html",
          bodyStart: `<link href='https://town.gov' rel='canonical'>`,
        }),
      ).reason,
    ).toBe("home_page");
  });

  it("review: home_page judges the link asked for, not where a redirect landed", () => {
    const rootPage = `<link rel="canonical" href="https://town.gov/" />`;
    // Rogers with a redirect: the query link lands on the root, which is the home page.
    expect(
      classifyLinkCheck(
        answer({
          url: "https://town.gov/?dlp_document=x",
          finalUrl: "https://town.gov/",
          contentType: "text/html",
          bodyStart: rootPage,
        }),
      ),
    ).toEqual({ status: "dead", reason: "home_page" });
    // Asking for the root and landing on /en/ or ?lang=en, the home page: nothing is gone.
    for (const finalUrl of ["https://town.gov/en/", "https://town.gov/?lang=en"]) {
      expect(
        classifyLinkCheck(
          answer({
            url: "https://town.gov/",
            finalUrl,
            contentType: "text/html",
            bodyStart: rootPage,
          }),
        ).status,
        finalUrl,
      ).toBe("live");
    }
  });

  it("a document page with its own canonical URL is live; a root URL that is the home page is not dead", () => {
    const page = "https://duquoinil.gov/ova_doc/city-council-agenda-5-27-25/";
    expect(
      classifyLinkCheck(
        answer({
          url: page,
          finalUrl: page,
          contentType: "text/html",
          bodyStart: `<link rel="canonical" href="${page}" />`,
        }),
      ),
    ).toEqual({ status: "live", reason: "ok" });
    // Asking for the root itself (no query) and getting the home page proves nothing is gone.
    expect(
      classifyLinkCheck(
        answer({
          url: "https://town.gov/",
          finalUrl: "https://town.gov/",
          contentType: "text/html",
          bodyStart: `<link rel="canonical" href="https://town.gov/" />`,
        }),
      ).status,
    ).toBe("live");
    // A canonical on another host (a CDN mirror's home) says nothing about this site.
    expect(
      classifyLinkCheck(
        answer({
          url: "https://town.gov/?p=12",
          finalUrl: "https://town.gov/?p=12",
          contentType: "text/html",
          bodyStart: `<link rel="canonical" href="https://other.org/" />`,
        }),
      ).status,
    ).toBe("live");
  });

  it("a document redirected to an ASP.NET home page is dead; an empty 204 is unknown", () => {
    for (const home of [
      "https://town.gov/Default.aspx",
      "https://town.gov/home.aspx",
      "https://town.gov/default.htm",
    ]) {
      expect(
        classifyLinkCheck(answer({ finalUrl: home, contentType: "text/html" })).reason,
        home,
      ).toBe("home_redirect");
    }
    expect(classifyLinkCheck(answer({ httpStatus: 204 })).status).toBe("unknown");
    // Dunbar: a missing PDF redirected to the site's error page.
    expect(
      classifyLinkCheck(
        answer({ finalUrl: "https://town.gov/error-file-not-found.htm", contentType: "text/html" }),
      ),
    ).toEqual({ status: "dead", reason: "soft_404" });
    expect(
      classifyLinkCheck(answer({ finalUrl: "https://town.gov/404.html", contentType: "text/html" }))
        .reason,
    ).toBe("soft_404");
    // A document whose id is 404 is no error page (CivicPlus Home/View -> View redirect).
    expect(
      classifyLinkCheck(
        answer({
          url: "https://t.gov/DocumentCenter/Home/View/404",
          finalUrl: "https://t.gov/DocumentCenter/View/404",
        }),
      ).status,
    ).toBe("live");
    // A platform link that redirects elsewhere is still held.
    expect(
      classifyLinkCheck(
        answer({
          url: "https://youtu.be/x",
          finalUrl: "https://town.gov/video",
          contentType: "text/html",
        }),
      ).reason,
    ).toBe("video_host");
  });
});

describe("classifyLinkCheck: bot challenges are never live (tasks/odw-meetings-selfhosted-v10)", () => {
  const page = "https://county.gov/home/showpublisheddocument/42096/639265339678800000";
  const html = (body: string, over: Partial<LinkResponse> = {}) =>
    classifyLinkCheck(
      answer({ url: page, finalUrl: page, contentType: "text/html", bodyStart: body, ...over }),
    );
  const WAF = { status: "unknown", reason: "blocked_waf" };

  it("an interstitial served with 200 is a wall, not a live document", () => {
    // Markers of the interstitials vendors serve with a 200 (or 202) instead of the document.
    const bodies = [
      // Cloudflare managed challenge
      `<!DOCTYPE html><html lang="en-US"><head><title>Just a moment...</title></head><body><script>window._cf_chl_opt={cvId: '3'}</script></body></html>`,
      `<html><head><title>Checking site</title></head><body><script src="/cdn-cgi/challenge-platform/h/g/orchestrate/chl_page/v1?ray=8"></script></body></html>`,
      // Imperva / Incapsula and Distil
      `<html><head><META NAME="robots" CONTENT="noindex,nofollow"><script src="/_Incapsula_Resource?SWJIYLWA=5074a744"></script></head></html>`,
      `<html><head><title>Pardon Our Interruption</title></head><body>As you were browsing something about your browser made us think you were a bot.</body></html>`,
      // Akamai Bot Manager interstitial
      `<html><head><title>Loading</title></head><body><div id="sec-if-cpt-container"></div><script>bm-verify</script></body></html>`,
      // AWS WAF challenge
      `<html><head><script>window.gokuProps = {"key":"AQID"};</script><script src="https://abc.token.awswaf.com/challenge.js"></script></head></html>`,
      // DataDome
      `<html><head><title>county.gov</title></head><body><script src="https://ct.captcha-delivery.com/c.js"></script></body></html>`,
      // PerimeterX / HUMAN
      `<html><head><title>Access to this page has been denied</title></head><body><div id="px-captcha"></div></body></html>`,
      // Vercel, DDoS-Guard, Radware, Sucuri, SiteGround
      `<html><head><title>Vercel Security Checkpoint</title></head></html>`,
      `<html><head><title>DDoS-Guard</title></head><body>Checking your browser before accessing county.gov</body></html>`,
      `<html><head><script src="https://validate.perfdrive.com/x.js"></script></head></html>`,
      `<html><head><title>You are being redirected...</title></head><body><script>sucuri_cloudproxy_js='1'</script></body></html>`,
      `<html><head><meta http-equiv="refresh" content="0;/.well-known/sgcaptcha/?r=%2F"></head></html>`,
    ];
    for (const b of bodies) expect(html(b), b).toEqual(WAF);
  });

  it("a challenge header is a wall whatever the body", () => {
    expect(html("", { wafAction: "challenge" })).toEqual(WAF);
    expect(html("<html></html>", { wafAction: "captcha" })).toEqual(WAF);
    // An answer that says nothing (202 Accepted, no body) delivers no document.
    expect(html("", { httpStatus: 202 })).toEqual({ status: "unknown", reason: "other_status" });
  });

  it("a small page asking the visitor to prove they are human is a wall", () => {
    expect(
      html(
        `<html><body><h1>Verify you are human</h1><p>Please complete the captcha.</p></body></html>`,
      ),
    ).toEqual(WAF);
    expect(
      html(`<html><body>Please enable JavaScript and cookies to continue</body></html>`),
    ).toEqual(WAF);
  });

  it("a real page that mentions a captcha or Cloudflare's beacon stays live", () => {
    const agenda =
      `<html><head><title>November 3, 2026 Agenda</title>` +
      `<script src="/cdn-cgi/challenge-platform/scripts/jsd/main.js"></script></head><body>` +
      `<h1>Town Board Agenda</h1>${"<p>Item: approve the minutes of the previous meeting.</p>".repeat(200)}` +
      `<form><div class="g-recaptcha"></div><script src="https://www.google.com/recaptcha/api.js"></script></form>` +
      `</body></html>`;
    expect(html(agenda)).toEqual({ status: "live", reason: "ok" });
  });

  it("a small page that only loads Google's reCAPTCHA script is no wall", () => {
    const loader = `<script src="https://www.google.com/recaptcha/api.js"></script>`;
    expect(html(`<html><head>${loader}</head><body>Agenda</body></html>`).reason).not.toBe(
      "blocked_waf",
    );
    expect(html(`<html><head>${loader}</head><body>Solve the captcha</body></html>`)).toEqual(WAF);
  });

  it("a PDF is read by its type, not its bytes", () => {
    expect(classifyLinkCheck(answer({ bodyStart: "" }))).toEqual({ status: "live", reason: "ok" });
  });
});

describe("parseLinkChecks", () => {
  const now = new Date("2026-12-01T12:00:00Z");
  const ok = { url: PDF, status: "dead", reason: "not_found", http_status: 404 };

  it("reads a list of checks, defaulting the time to now", () => {
    const r = parseLinkChecks({ checks: [ok] }, now);
    expect(r).toEqual({
      ok: true,
      checks: [
        {
          url: PDF,
          status: "dead",
          reason: "not_found",
          httpStatus: 404,
          finalUrl: null,
          contentType: null,
          checkedAt: "2026-12-01T12:00:00.000Z",
        },
      ],
    });
  });

  it("keeps a check whose final URL is too long to store, without it", () => {
    const long = `https://sso.town.gov/login?return=${"x".repeat(3000)}`;
    const r = parseLinkChecks({ checks: [{ ...ok, final_url: long }] }, now);
    expect(r.ok && r.checks[0]!.finalUrl).toBe(null);
  });

  it("refuses bad input", () => {
    const bad: [unknown, string][] = [
      [null, "body must be a JSON object"],
      [{ checks: [] }, "checks must be a non-empty array"],
      [{ checks: Array(MAX_LINK_CHECKS_POST + 1).fill(ok) }, `at most ${MAX_LINK_CHECKS_POST}`],
      [{ checks: [{ ...ok, url: "javascript:alert(1)" }] }, "url must be"],
      [{ checks: [{ ...ok, status: "fine" }] }, "status must be one of live, dead, unknown"],
      [{ checks: [{ ...ok, reason: "meh" }] }, "reason must be one of"],
      [{ checks: [{ ...ok, http_status: 99 }] }, "http_status"],
      [{ checks: [{ ...ok, final_url: "ftp://x" }] }, "final_url"],
      [{ checks: [{ ...ok, status: "live" }] }, "reason not_found goes with status dead"],
      [{ checks: [{ ...ok, checked_at: "2027-01-01T00:00:00Z" }] }, "not in the future"],
      [{ checks: [{ ...ok, checked_at: "yesterday" }] }, "checked_at"],
    ];
    for (const [body, error] of bad) {
      const r = parseLinkChecks(body, now);
      expect(r.ok, error).toBe(false);
      if (!r.ok) expect(r.error).toContain(error);
    }
  });
});

describe("recordLinkChecks + latestLinkChecks", () => {
  it("appends flow_runs rows; the latest check of each URL wins", async () => {
    const { db, sqlite } = await migratedD1();
    const at = (t: string) => `2026-11-${t}T00:00:00.000Z`;
    const base = { reason: "ok" as const, httpStatus: 200, finalUrl: null, contentType: null };
    // More rows than one statement holds, to cover the chunking.
    const many = Array.from({ length: 40 }, (_, i) => ({
      ...base,
      url: `https://t.gov/${i}.pdf`,
      status: "live" as const,
      checkedAt: at("01"),
    }));
    const out = await recordLinkChecks(db, [
      ...many,
      { ...base, url: PDF, status: "live", checkedAt: at("01") },
      {
        ...base,
        url: PDF,
        status: "dead",
        reason: "not_found",
        httpStatus: 404,
        checkedAt: at("20"),
      },
    ]);
    expect(out).toEqual({ inserted: 42, byStatus: { live: 41, dead: 1, unknown: 0 } });
    // An older answer posted later does not override the newer one.
    await recordLinkChecks(db, [{ ...base, url: PDF, status: "live", checkedAt: at("10") }]);
    const rows = sqlite
      .prepare("SELECT flow, subject_id, detail FROM flow_runs WHERE subject_id = ?")
      .all(PDF);
    expect(rows).toHaveLength(3);
    expect(rows[0]).toMatchObject({ flow: MEETINGS_LINK_CHECK_FLOW });
    expect(JSON.parse(String(rows[1]!.detail))).toEqual({
      http_status: 404,
      final_url: null,
      content_type: null,
    });

    const latest = await latestLinkChecks(db, [
      PDF,
      PDF,
      "https://t.gov/3.pdf",
      "https://never.gov/x.pdf",
    ]);
    expect(latest.get(PDF)).toEqual({
      status: "dead",
      reason: "not_found",
      checkedAt: at("20"),
    });
    expect(latest.get("https://t.gov/3.pdf")?.status).toBe("live");
    expect(latest.has("https://never.gov/x.pdf")).toBe(false);
    // Lookups past one IN (...) chunk.
    const all = await latestLinkChecks(
      db,
      many.map((m) => m.url).concat(Array(100).fill("https://z.gov/a")),
    );
    expect(all.size).toBe(40);
  });
});

describe("links with a cache tag", () => {
  const FILE = "https://town.gov/Portals/0/agenda.pdf";

  it("only a tag that names no other file is taken off", () => {
    expect(withoutCacheTag(`${FILE}?ver=2025-05-13-164829-650`)).toBe(FILE);
    expect(withoutCacheTag(`${FILE}?ver=QMA8sh3gT9etCrY9eBxt6g%3d%3d`)).toBe(FILE);
    expect(withoutCacheTag(`${FILE}?t=202610230854350`)).toBe(FILE);
    const download = "https://town.gov/download/45748/";
    expect(withoutCacheTag(`${download}?tmstv=1798140078`)).toBe(download);
    for (const url of [
      FILE,
      `${FILE}?ver=`,
      `${FILE}?t=minutes`, // a word, no stamp
      `${FILE}?v=2`, // could be a version to choose
      `${FILE}?id=7&ver=1798140078`,
      `${FILE}?constructor=1`,
      "https://town.gov/agenda.php?t=1798140078",
      "https://town.gov/view.ashx?ver=3",
      "https://town.gov/?tmstv=1798140078",
      "https://www.youtube.com/watch?v=1798140078",
      "not a url",
    ])
      expect(withoutCacheTag(url), url).toBeNull();
  });

  const at = (day: number) => `2026-12-${String(day).padStart(2, "0")}T10:00:00.000Z`;
  const check = (url: string, day: number, status: "live" | "dead" | "unknown" = "live") => ({
    url,
    status,
    reason: ({ live: "ok", dead: "not_found", unknown: "no_answer" } as const)[status],
    httpStatus: null,
    finalUrl: null,
    contentType: null,
    checkedAt: at(day),
  });

  it("a new tag keeps the newest check when that found the file working", async () => {
    const { db } = await migratedD1();
    await recordLinkChecks(db, [
      check(`${FILE}?ver=1`, 3),
      check(`${FILE}?ver=2`, 9),
      check(`${FILE}?ver=3`, 5),
    ]);
    const now = `${FILE}?ver=4`;
    expect((await latestLinkChecks(db, [now])).get(now)).toEqual({
      status: "live",
      reason: "ok",
      checkedAt: at(9),
    });
  });

  it("a dead or unclear last answer does not pass on, and a link's own check comes first", async () => {
    const { db } = await migratedD1();
    const [gone, silent, own] = ["gone", "silent", "own"].map((n) => `https://town.gov/${n}.pdf`);
    await recordLinkChecks(db, [
      check(`${gone}?ver=1`, 3),
      check(`${gone}?ver=2`, 9, "dead"),
      check(`${silent}?ver=1`, 3),
      check(`${silent}?ver=3`, 9, "unknown"),
      check(`${own}?ver=1`, 9),
      check(`${own}?ver=2`, 3, "dead"),
    ]);
    const urls = [`${gone}?ver=3`, `${silent}?ver=2`, `${own}?ver=2`];
    const latest = await latestLinkChecks(db, urls);
    expect([...latest.keys()]).toEqual([`${own}?ver=2`]);
    expect(latest.get(`${own}?ver=2`)?.status).toBe("dead");
  });

  it("another file, another query and a bare address lend nothing", async () => {
    const { db } = await migratedD1();
    await recordLinkChecks(db, [
      check(FILE, 9),
      check(`${FILE}?id=1`, 9),
      check(`${FILE}x?ver=1`, 9),
      check(`https://town.gov/Portals/0/agenda.pdf/b.pdf?ver=1`, 9),
      check(`https://other.gov/Portals/0/agenda.pdf?ver=1`, 9),
    ]);
    expect((await latestLinkChecks(db, [`${FILE}?ver=2`])).size).toBe(0);
  });

  it("each path is a search of the subject index, not a scan", async () => {
    const { db, sqlite } = await migratedD1();
    const asked: string[] = [];
    const watched = {
      ...db,
      prepare: (sql: string) => {
        asked.push(sql);
        return db.prepare(sql);
      },
    } as D1Database;
    await latestLinkChecks(watched, [`${FILE}?ver=2`]);
    expect(asked).toHaveLength(2);
    const plan = sqlite.prepare(`EXPLAIN QUERY PLAN ${asked[1]}`).all("[]", "f", "g") as {
      detail: string;
    }[];
    expect(plan.map((p) => p.detail).join("\n")).toMatch(
      /SEARCH r USING INDEX idx_flow_runs_subject \(flow=\? AND subject_id>\? AND subject_id<\?\)/,
    );
    // No tag, no second question.
    asked.length = 0;
    await latestLinkChecks(watched, [FILE]);
    expect(asked).toHaveLength(1);
  });

  it("a file opened under any other tag is asked itself: what it said must not be lost", async () => {
    const { db } = await migratedD1();
    await recordLinkChecks(db, [check(`${FILE}?ver=1`, 3), check(`${FILE}?ver=2`, 9)]);
    await recordDocTexts(db, [
      {
        url: `${FILE}?ver=1`,
        status: "unreadable",
        reason: "no_text",
        snapshotId: null,
        pages: 1,
        text: "",
        checkedAt: at(3),
      },
    ]);
    const now = `${FILE}?ver=3`;
    expect((await latestLinkChecks(db, [now])).size).toBe(0);
    const row = { agenda_url: now, minutes_url: null, video_url: null, meeting_date: "2026-11-03" };
    const [out] = await withPublishDecisions(db, [row], new Date(at(20)));
    expect(out!.publish.reading).toBeUndefined();
    expect(out!.publish.links).toEqual({ agenda: "unchecked" });
  });

  it("the meeting stays public, with the day its file was last checked", async () => {
    const { db } = await migratedD1();
    await recordLinkChecks(db, [check(`${FILE}?ver=1`, 9)]);
    const row = {
      agenda_url: `${FILE}?ver=2`,
      minutes_url: null,
      video_url: null,
      meeting_date: "2026-11-03",
    };
    const [out] = await withPublishDecisions(db, [row], new Date(at(20)));
    expect(out!.publish).toMatchObject({
      reading: "document_not_opened",
      agendaUrl: `${FILE}?ver=2`,
      linksCheckedOn: "2026-12-09",
    });
  });
});

describe("publishableMeeting", () => {
  const now = new Date("2026-12-01T00:00:00Z");
  const fresh = "2026-11-25T00:00:00.000Z";
  const A = "https://t.gov/a.pdf";
  const M = "https://t.gov/m.pdf";
  const V = "https://youtu.be/x";
  const checks = (s: Record<string, [string, string?]>) =>
    new Map(
      Object.entries(s).map(([url, [status, checkedAt]]) => [
        url,
        { status: status as "live", reason: null, checkedAt: checkedAt ?? fresh },
      ]),
    );
  const row = { agenda_url: A, minutes_url: M, video_url: null };

  it("publishes a row whose links were all found live", () => {
    expect(publishableMeeting(row, checks({ [A]: ["live"], [M]: ["live"] }), now)).toEqual({
      publishable: false,
      linksOk: true,
      withheld: "no_document_fits",
      links: { agenda: "live", minutes: "live" },
      agendaUrl: A,
      minutesUrl: M,
      videoUrl: null,
    });
  });

  it("drops a dead link and publishes the rest; a row with only dead links is not published", () => {
    const d = publishableMeeting(row, checks({ [A]: ["live"], [M]: ["dead"] }), now);
    expect(d).toMatchObject({ linksOk: true, agendaUrl: A, minutesUrl: null });
    expect(publishableMeeting(row, checks({ [A]: ["dead"], [M]: ["dead"] }), now).linksOk).toBe(
      false,
    );
  });

  it("holds a row while any link is unchecked, unknown or checked too long ago", () => {
    const v = { ...row, video_url: V };
    const live = { [A]: ["live"], [M]: ["live"] } as Record<string, [string, string?]>;
    expect(publishableMeeting(v, checks(live), now)).toMatchObject({
      linksOk: false,
      links: { video: "unchecked" },
    });
    expect(publishableMeeting(v, checks({ ...live, [V]: ["unknown"] }), now).linksOk).toBe(false);
    const old = publishableMeeting(
      v,
      checks({ ...live, [V]: ["live", "2026-10-01T00:00:00.000Z"] }),
      now,
    );
    expect(old).toMatchObject({ linksOk: false, links: { video: "stale" }, videoUrl: V });
    expect(
      publishableMeeting({ agenda_url: null, minutes_url: null, video_url: null }, new Map(), now)
        .linksOk,
    ).toBe(false);
  });

  it("page-v8: a link that is a listing page, not a document, gives none", () => {
    // tasks/odw-meetings-selfhosted-expand v7 check: Monroe County's minutes link and Perry
    // Township's "Copy agenda link" are the meetings page itself; Addison's links are category
    // indexes; DeKalb's is AgendaCenter "Previous Versions".
    const live = (_type = "text/html"): LatestLinkCheck => ({
      status: "live",
      reason: "ok",
      checkedAt: fresh,
    });
    const page =
      "https://monroecountyil.gov/departments/board-of-commissioners/county-board-minutes/";
    const sameish =
      "http://www.monroecountyil.gov/departments/board-of-commissioners/county-board-minutes";
    expect(
      publishableMeeting(
        { agenda_url: A, minutes_url: sameish, video_url: null, page_url: page },
        new Map([[A, live("application/pdf")]]),
        now,
      ),
    ).toEqual({
      publishable: false,
      linksOk: true,
      withheld: "no_document_fits",
      links: { agenda: "live", minutes: "page" },
      agendaUrl: A,
      minutesUrl: null,
      videoUrl: null,
    });
    for (const url of [
      "https://www.addisontownship.com/document-category/agendas/",
      "https://town.gov/category/meeting-minutes",
      "https://www.cityofdekalb.com/AgendaCenter/PreviousVersions/_01272026-2802",
      // A theme's document taxonomy (Phoenix OR's rel="tag" "Agenda, Minutes" cells: every row
      // of the page links the same two listings; hand check 2026-12-05).
      "https://www.phoenixoregon.gov/document-type/agenda/",
      "https://ainsworthwi.gov/document-type/minutes/",
      "https://www.phoenixoregon.gov/document-year/2026/",
    ]) {
      const d = publishableMeeting(
        { agenda_url: url, minutes_url: null, video_url: null, page_url: "https://x.gov/meetings" },
        new Map([[url, live()]]),
        now,
      );
      expect(d, url).toMatchObject({
        linksOk: false,
        links: { agenda: "page" },
        agendaUrl: null,
      });
    }
    // page-v14 review: a document file under such a folder is a document, not the listing.
    for (const url of [
      "https://x.gov/document-year/2026-04-28-agenda.pdf",
      "https://x.gov/wp-content/uploads/document-type/agenda.pdf",
      "https://x.gov/category/minutes-2026-04-28.docx",
    ]) {
      const d = publishableMeeting(
        { agenda_url: url, minutes_url: null, video_url: null, page_url: "https://x.gov/meetings" },
        new Map([[url, live("application/pdf")]]),
        now,
      );
      expect(d, url).toMatchObject({ linksOk: true, links: { agenda: "live" } });
    }
    // A .pdf answered by HTML (held as unknown before) is no document either.
    const htmlForPdf: LatestLinkCheck = {
      status: "unknown",
      reason: "html_for_document",
      checkedAt: fresh,
    };
    expect(
      publishableMeeting(
        row,
        new Map([
          [A, htmlForPdf],
          [M, live("application/pdf")],
        ]),
        now,
      ),
    ).toMatchObject({ linksOk: true, links: { agenda: "page" }, agendaUrl: null });
  });

  it("page-v8 review: an agenda published as its own HTML page is kept; so is a video", () => {
    const agendaPage = "https://andersontx.gov/agendas/agenda-051512/";
    const html: LatestLinkCheck = { status: "live", reason: "ok", checkedAt: fresh };
    expect(
      publishableMeeting(
        {
          agenda_url: agendaPage,
          minutes_url: null,
          video_url: V,
          page_url: "https://andersontx.gov/agendas/",
        },
        new Map([
          [agendaPage, html],
          [V, html],
        ]),
        now,
      ),
    ).toMatchObject({
      linksOk: true,
      links: { agenda: "live", video: "live" },
      agendaUrl: agendaPage,
    });
    // A video is judged by its check alone, even an .mp4 answered by HTML.
    const mp4 = "https://t.gov/v.mp4";
    const held: LatestLinkCheck = {
      status: "unknown",
      reason: "html_for_document",
      checkedAt: fresh,
    };
    expect(
      publishableMeeting(
        { agenda_url: null, minutes_url: null, video_url: mp4, page_url: mp4 },
        new Map([[mp4, held]]),
        now,
      ).links,
    ).toEqual({ video: "unknown" });
  });

  it("drops a document whose text contradicts its row, like a dead link", () => {
    const other = {
      agenda: {
        verdict: "contradicts" as const,
        reason: "other_government" as const,
        detail: "gordon",
      },
    };
    const d = publishableMeeting(
      row,
      checks({ [A]: ["live"], [M]: ["live"] }),
      now,
      undefined,
      other,
    );
    expect(d).toEqual({
      publishable: false,
      linksOk: true,
      withheld: "document_contradicts",
      links: { agenda: "contradicts", minutes: "live" },
      agendaUrl: null,
      minutesUrl: M,
      videoUrl: null,
      docText: other,
    });
    // Both documents contradicted: nothing live is left, the row is not published.
    const both = publishableMeeting(row, checks({ [A]: ["live"], [M]: ["live"] }), now, undefined, {
      ...other,
      minutes: { verdict: "contradicts", reason: "other_date", detail: "2025-04-07" },
    });
    expect(both.linksOk).toBe(false);
    // An unreadable or fitting document, or one never read, keeps its check's standing.
    for (const v of [{ verdict: "unreadable" as const }, { verdict: "fits" as const }]) {
      expect(
        publishableMeeting(row, checks({ [A]: ["live"], [M]: ["live"] }), now, undefined, {
          agenda: v,
        }).links,
      ).toEqual({ agenda: "live", minutes: "live" });
    }
    // A video has no text: a verdict for it is ignored.
    const vRow = { agenda_url: null, minutes_url: null, video_url: V };
    expect(
      publishableMeeting(vRow, checks({ [V]: ["live"] }), now, undefined, {
        video: other.agenda,
      }),
    ).toMatchObject({ linksOk: true, links: { video: "live" }, videoUrl: V });
  });

  it("labels a row whose links work and whose document nobody opened, for 90 days", async () => {
    const { db } = await migratedD1();
    const check = (url: string, checkedAt: string, status: "live" | "dead" | "unknown") => ({
      url,
      status,
      reason: "ok" as const,
      httpStatus: 200,
      finalUrl: null,
      contentType: "application/pdf",
      checkedAt,
    });
    const u = (n: string) => `https://town.gov/${n}.pdf`;
    const ago = (days: number) => new Date(now.getTime() - days * 86_400_000).toISOString();
    await recordLinkChecks(db, [
      check(u("new"), ago(1), "live"),
      check(u("older"), ago(60), "live"),
      check(u("old"), ago(91), "live"),
      check(u("dead"), ago(1), "dead"),
      check(u("unknown"), ago(1), "unknown"),
    ]);
    const row = (agenda: string | null, minutes: string | null, video: string | null = null) => ({
      agenda_url: agenda && u(agenda),
      minutes_url: minutes && u(minutes),
      video_url: video && u(video),
    });
    const got = await withPublishDecisions(
      db,
      [
        row("new", null),
        row("new", "older"), // dated by its oldest check
        row("new", "dead"),
        row("old", null),
        row("new", "unknown"),
        row("never", null),
        row(null, null, "new"), // only a video
        row("new", "new"), // one file as both
      ],
      now,
    );
    const day = (n: number) => ago(n).slice(0, 10);
    expect(got.map((r) => [r.publish.reading, r.publish.linksCheckedOn])).toEqual([
      ["document_not_opened", day(1)],
      ["document_not_opened", day(60)],
      ["document_not_opened", day(1)],
      ...Array.from({ length: 5 }, () => [undefined, undefined]),
    ]);
    // The sweep still sees the 60-day-old link as due, and doc-text does not pick the row yet.
    expect(got[1]!.publish).toMatchObject({ linksOk: false, links: { minutes: "stale" } });
    expect(got[1]!.publish.minutesUrl).toBe(u("older"));
    // The strict gate is unchanged, and a dropped link stays dropped.
    expect(got.some((r) => r.publish.publishable)).toBe(false);
    expect(got[2]!.publish.minutesUrl).toBeNull();
  });

  it("never calls a document unopened once one was, even when a later try failed", async () => {
    const { db } = await migratedD1();
    await recordLinkChecks(db, [
      {
        url: A,
        status: "live",
        reason: "ok",
        httpStatus: 200,
        finalUrl: null,
        contentType: "application/pdf",
        checkedAt: fresh,
      },
    ]);
    const answer = (status: "unreadable" | "not_read", checkedAt: string) => ({
      url: A,
      status,
      reason: status === "not_read" ? ("no_answer" as const) : ("no_text" as const),
      snapshotId: null,
      pages: null,
      text: "",
      checkedAt,
    });
    const reading = async () =>
      (
        await withPublishDecisions(db, [{ agenda_url: A, minutes_url: null, video_url: null }], now)
      )[0]!.publish.reading;
    await recordDocTexts(db, [answer("not_read", "2026-12-01T00:00:00Z")]);
    expect(await reading()).toBe("document_not_opened");
    await recordDocTexts(db, [answer("unreadable", "2026-12-02T00:00:00Z")]);
    expect(await reading()).toBeUndefined();
    await recordDocTexts(db, [answer("not_read", "2026-12-03T00:00:00Z")]);
    expect(await reading()).toBeUndefined();
  });

  it("withPublishDecisions judges each read document against its row and government", async () => {
    const { db, sqlite } = await migratedD1();
    sqlite
      .prepare(
        `INSERT INTO source_snapshots (id, source, source_url, r2_key, sha256, bytes, fetched_at)
         VALUES (1, 'census_gus', 'x', 'k1', 's', 1, '2026-10-01'),
                (2, 'meeting_pdfs', ?, 'k2', 't', 2, '2026-12-05')`,
      )
      .all(A);
    sqlite
      .prepare(
        `INSERT INTO governments (id, name, gov_type, state, snapshot_id, updated_at)
         VALUES ('420001', 'PORT VUE BOROUGH', 'municipal', 'PA', 1, '2026-10-01')`,
      )
      .all();
    await recordLinkChecks(
      db,
      [A, M].map((url) => ({
        url,
        status: "live" as const,
        reason: "ok" as const,
        httpStatus: 200,
        finalUrl: null,
        contentType: "application/pdf",
        checkedAt: fresh,
      })),
    );
    await recordDocTexts(db, [
      {
        url: A,
        status: "read",
        reason: "ok",
        snapshotId: 2,
        pages: 1,
        text: "GORDON BOROUGH COUNCIL MEETING AGENDA February 3, 2025 6:30 PM Call to Order",
        checkedAt: fresh,
      },
      {
        url: M,
        status: "unreadable",
        reason: "no_text",
        snapshotId: 2,
        pages: 1,
        text: "",
        checkedAt: fresh,
      },
    ]);
    const base = {
      agenda_url: A,
      minutes_url: M,
      video_url: null,
      meeting_date: "2025-02-03",
      title: "Agenda – February 3rd, 2025",
      body: "Borough Council",
    };
    const [r, unknownGov, noFields] = await withPublishDecisions(
      db,
      [
        { ...base, id: 1, government_id: "420001" },
        { ...base, id: 2, government_id: "999999" },
        { id: 3, agenda_url: A, minutes_url: null, video_url: null },
      ],
      now,
    );
    expect(r!.publish).not.toHaveProperty("reading"); // contradicted: public under no label
    expect(r!.publish).toMatchObject({
      publishable: false,
      linksOk: true,
      withheld: "document_contradicts",
      links: { agenda: "contradicts", minutes: "live" },
      agendaUrl: null,
      minutesUrl: M,
      docText: {
        agenda: { verdict: "contradicts", reason: "other_government", detail: "gordon" },
        minutes: { verdict: "unreadable" },
      },
    });
    // No government to judge against, or no row fields: the text decides nothing.
    expect(unknownGov!.publish.links).toEqual({ agenda: "live", minutes: "live" });
    // Both links answer with one stored file (snapshot 2): one of them is the wrong document.
    expect(unknownGov!.publish).toMatchObject({ publishable: false, withheld: "same_document" });
    expect(noFields!.publish.links).toEqual({ agenda: "live" });
  });

  it("withPublishDecisions judges the agenda link's document as an agenda (Cressona PA)", async () => {
    const { db, sqlite } = await migratedD1();
    sqlite
      .prepare(
        `INSERT INTO source_snapshots (id, source, source_url, r2_key, sha256, bytes, fetched_at)
         VALUES (1, 'census_gus', 'x', 'k1', 's', 1, '2026-10-01'),
                (2, 'meeting_pdfs', ?, 'k2', 't', 2, '2026-12-05'),
                (3, 'meeting_pdfs', ?, 'k3', 'u', 3, '2026-12-05')`,
      )
      .all(A, M);
    sqlite
      .prepare(
        `INSERT INTO governments (id, name, gov_type, state, snapshot_id, updated_at)
         VALUES ('420001', 'PORT VUE BOROUGH', 'municipal', 'PA', 1, '2026-10-01')`,
      )
      .all();
    await recordLinkChecks(
      db,
      [A, M].map((url) => ({
        url,
        status: "live" as const,
        reason: "ok" as const,
        httpStatus: 200,
        finalUrl: null,
        contentType: "application/pdf",
        checkedAt: fresh,
      })),
    );
    const minutes =
      "PORT VUE BOROUGH COUNCIL MEETING February 3, 2025 Called to order by the President. " +
      "Present were all members. A motion was made and seconded by Mr. Smith. All Ayes";
    await recordDocTexts(
      db,
      [
        [A, 2],
        [M, 3],
      ].map(([url, snapshotId]) => ({
        url: url as string,
        status: "read" as const,
        reason: "ok" as const,
        snapshotId: snapshotId as number,
        pages: 1,
        text: minutes,
        checkedAt: fresh,
      })),
    );
    const [r] = await withPublishDecisions(
      db,
      [
        {
          id: 1,
          government_id: "420001",
          agenda_url: A,
          minutes_url: M,
          video_url: null,
          meeting_date: "2025-02-03",
          title: "Agenda – February 3rd, 2025",
          body: "Borough Council",
        },
      ],
      now,
    );
    expect(r!.publish).toMatchObject({
      publishable: false,
      withheld: "document_contradicts",
      links: { agenda: "contradicts", minutes: "live" },
      docText: {
        agenda: { verdict: "contradicts", reason: "other_kind", detail: "minutes" },
        minutes: { verdict: "fits" },
      },
    });
  });

  it("withPublishDecisions reads each check's content type and the row's page", async () => {
    const { db } = await migratedD1();
    await recordLinkChecks(db, [
      {
        url: A,
        status: "live",
        reason: "ok",
        httpStatus: 200,
        finalUrl: null,
        contentType: "text/html",
        checkedAt: fresh,
      },
      {
        url: M,
        status: "live",
        reason: "ok",
        httpStatus: 200,
        finalUrl: null,
        contentType: "application/pdf",
        checkedAt: fresh,
      },
    ]);
    const [r] = await withPublishDecisions(
      db,
      [{ id: 9, agenda_url: A, minutes_url: M, video_url: null, page_url: A }],
      now,
    );
    expect(r).toMatchObject({
      publish: { linksOk: true, links: { agenda: "page", minutes: "live" }, agendaUrl: null },
    });
  });

  it("withPublishDecisions looks the checks up from flow_runs", async () => {
    const { db } = await migratedD1();
    await recordLinkChecks(db, [
      {
        url: A,
        status: "live",
        reason: "ok",
        httpStatus: 200,
        finalUrl: null,
        contentType: null,
        checkedAt: fresh,
      },
    ]);
    const [r] = await withPublishDecisions(
      db,
      [{ id: 7, agenda_url: A, minutes_url: null, video_url: null }],
      now,
    );
    expect(r).toMatchObject({ id: 7, publish: { linksOk: true, links: { agenda: "live" } } });
  });
});

describe("publishableMeeting: ruling B, a row publishes only with a read document that fits", () => {
  const now = new Date("2026-12-01T00:00:00Z");
  const fresh = "2026-11-25T00:00:00.000Z";
  const A = "https://t.gov/a.pdf";
  const M = "https://t.gov/m.pdf";
  const V = "https://youtu.be/x";
  const live = (...urls: string[]) =>
    new Map(urls.map((u) => [u, { status: "live" as const, reason: null, checkedAt: fresh }]));
  const row = { agenda_url: A, minutes_url: M, video_url: null };
  const fits = { verdict: "fits" as const };
  const otherDate = {
    verdict: "contradicts" as const,
    reason: "other_date" as const,
    detail: "2025-07-14",
  };
  const notHeld = {
    verdict: "contradicts" as const,
    reason: "not_held" as const,
    detail: "date change",
  };

  it("every withheld reason is one the vocabulary lists", () => {
    expect(WITHHELD_REASONS).toEqual([
      "wrong_date",
      "links",
      "document_contradicts",
      "same_document",
      "no_document_fits",
    ]);
  });

  it("one fitting document publishes the row with all its kept links", () => {
    for (const docText of [{ agenda: fits }, { minutes: fits }, { agenda: fits, minutes: fits }]) {
      const d = publishableMeeting(row, live(A, M), now, undefined, docText);
      expect(d, JSON.stringify(docText)).toMatchObject({
        publishable: true,
        linksOk: true,
        agendaUrl: A,
        minutesUrl: M,
      });
      expect(d.withheld).toBeUndefined();
    }
  });

  it("no document read, a scan, or no date found: withheld, never deleted", () => {
    for (const docText of [
      {},
      { agenda: { verdict: "unreadable" as const } },
      { agenda: { verdict: "no_signal" as const }, minutes: { verdict: "unreadable" as const } },
    ]) {
      expect(publishableMeeting(row, live(A, M), now, undefined, docText)).toMatchObject({
        publishable: false,
        linksOk: true,
        withheld: "no_document_fits",
      });
    }
    // A video-only row has no document to read.
    expect(
      publishableMeeting({ agenda_url: null, minutes_url: null, video_url: V }, live(V), now),
    ).toMatchObject({ publishable: false, linksOk: true, withheld: "no_document_fits" });
  });

  it("a document that fits only counts while its link is kept (a dead one does not)", () => {
    const checks = live(M);
    checks.set(A, { status: "dead" as "live", reason: null, checkedAt: fresh });
    expect(publishableMeeting(row, checks, now, undefined, { agenda: fits })).toMatchObject({
      publishable: false,
      linksOk: true,
      withheld: "no_document_fits",
      agendaUrl: null,
    });
  });

  it("any contradicting document withholds the whole row, even beside one that fits", () => {
    for (const bad of [otherDate, notHeld]) {
      expect(
        publishableMeeting(row, live(A, M), now, undefined, { agenda: bad, minutes: fits }),
      ).toMatchObject({ publishable: false, linksOk: true, withheld: "document_contradicts" });
    }
  });

  it("agenda and minutes that are one file are withheld (Stephens City VA)", () => {
    expect(
      publishableMeeting(row, live(A, M), now, undefined, { agenda: fits, minutes: fits }, true),
    ).toMatchObject({ publishable: false, withheld: "same_document" });
  });

  it("the link gate comes first", () => {
    expect(publishableMeeting(row, live(A), now, undefined, { agenda: fits })).toMatchObject({
      publishable: false,
      linksOk: false,
      withheld: "links",
    });
  });

  it("withholds a date that cannot be right, and only that", () => {
    const decide = (meeting_date: string, agenda: string | null, minutes: string | null) =>
      publishableMeeting(
        { meeting_date, agenda_url: agenda, minutes_url: minutes, video_url: null },
        live(A, M),
        now, // 2026-12-01
        undefined,
        { agenda: fits, minutes: fits },
      ).withheld;
    // Minutes of a meeting still to come; an agenda beside them can make the row real.
    expect(decide("2026-12-02", null, M)).toBe("wrong_date");
    expect(decide("2026-12-02", A, M)).toBeUndefined();
    expect(decide("2026-12-01", null, M)).toBeUndefined();
    // 366 days ahead is the last day kept.
    expect(decide("2027-12-02", A, null)).toBeUndefined();
    expect(decide("2027-12-03", A, null)).toBe("wrong_date");
    // Whatever the links say.
    expect(
      publishableMeeting(
        { meeting_date: "2029-10-29", agenda_url: A, minutes_url: null, video_url: null },
        new Map(),
        now,
      ).withheld,
    ).toBe("wrong_date");
  });

  it("withPublishDecisions gives no label to a wrong date whose links work", async () => {
    const { db } = await migratedD1();
    await recordLinkChecks(
      db,
      [A, M].map((url) => ({
        url,
        status: "live" as const,
        reason: "ok" as const,
        httpStatus: 200,
        finalUrl: null,
        contentType: "application/pdf",
        checkedAt: fresh,
      })),
    );
    const got = await withPublishDecisions(
      db,
      [
        { meeting_date: "2027-08-03", agenda_url: null, minutes_url: M, video_url: null },
        { meeting_date: "2027-08-03", agenda_url: A, minutes_url: null, video_url: null },
        { meeting_date: "2028-09-14", agenda_url: A, minutes_url: null, video_url: null },
      ],
      now,
    );
    expect(got.map((r) => r.publish.reading)).toEqual([
      undefined,
      "document_not_opened",
      undefined,
    ]);
  });

  it("withPublishDecisions: a fitting read document publishes; one URL in both slots is one file", async () => {
    const { db, sqlite } = await migratedD1();
    sqlite
      .prepare(
        `INSERT INTO source_snapshots (id, source, source_url, r2_key, sha256, bytes, fetched_at)
         VALUES (1, 'census_gus', 'x', 'k1', 's', 1, '2026-10-01'),
                (2, 'meeting_pdfs', 'a', 'k2', 't', 2, '2026-12-05'),
                (3, 'meeting_pdfs', 'm', 'k3', 'u', 2, '2026-12-05')`,
      )
      .all();
    sqlite
      .prepare(
        `INSERT INTO governments (id, name, gov_type, state, snapshot_id, updated_at)
         VALUES ('420001', 'PORT VUE BOROUGH', 'municipal', 'PA', 1, '2026-10-01')`,
      )
      .all();
    await recordLinkChecks(
      db,
      [A, M].map((url) => ({
        url,
        status: "live" as const,
        reason: "ok" as const,
        httpStatus: 200,
        finalUrl: null,
        contentType: "application/pdf",
        checkedAt: fresh,
      })),
    );
    await recordDocTexts(db, [
      {
        url: A,
        status: "read",
        reason: "ok",
        snapshotId: 2,
        pages: 1,
        text: "PORT VUE BOROUGH COUNCIL REGULAR MEETING AGENDA Monday, February 3, 2025 7:00 PM",
        checkedAt: fresh,
      },
      {
        url: M,
        status: "unreadable",
        reason: "no_text",
        snapshotId: 3,
        pages: 1,
        text: "",
        checkedAt: fresh,
      },
    ]);
    const base = {
      government_id: "420001",
      video_url: null,
      meeting_date: "2025-02-03",
      title: "Agenda – February 3rd, 2025",
      body: "Borough Council",
    };
    const [ok, same, unread] = await withPublishDecisions(
      db,
      [
        { ...base, id: 1, agenda_url: A, minutes_url: M },
        { ...base, id: 2, agenda_url: A, minutes_url: A },
        { ...base, id: 3, agenda_url: M, minutes_url: null },
      ],
      now,
    );
    expect(ok!.publish).toMatchObject({ publishable: true, linksOk: true });
    expect(ok!.publish.withheld).toBeUndefined();
    expect(same!.publish).toMatchObject({ publishable: false, withheld: "same_document" });
    expect(unread!.publish).toMatchObject({ publishable: false, withheld: "no_document_fits" });
  });
});
