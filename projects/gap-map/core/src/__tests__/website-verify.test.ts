import { describe, it, expect } from "vitest";
import {
  checkMethod,
  acceptOnSource,
  cleanLandingUrl,
  staysOnSite,
  OWN_RULE_SOURCES,
  externalQueue,
  recordExternalPages,
  SITE_KEY_SQL,
  siteKey,
  MAX_VERIFY_BATCH,
  RECHECK_AFTER_DAYS,
  ROBOTS_RETRY_DAYS,
  UNLOADABLE_RECHECK_DAYS,
  evidenceKey,
  WEBSITE_VERIFY_FLOW,
  fetchCandidate,
  normalizeCandidateUrl,
  verifyWebsiteCandidates,
  websiteUrlFor,
  withdrawsWebsite,
  isTransientFailure,
  DEFERRED_FAILURE,
  KEPT_RETRY_DAYS,
  RETRY_AFTER,
  RETRY_GAP_MS,
  RETRY_WINDOW_MS,
} from "../website-verify.js";
import { getterFor, noRobots, noSleep } from "./polite-test.js";

describe("cleanLandingUrl", () => {
  it("reads a malformed redirect's doubled scheme as the host it names", () => {
    expect(cleanLandingUrl("https://https//townoflake.wi.gov/")).toBe("https://townoflake.wi.gov/");
    expect(
      cleanLandingUrl("https://https//www.seniorresource.com/best-reasons/?utm_source=x"),
    ).toBe("https://www.seniorresource.com/best-reasons/");
    expect(cleanLandingUrl("http://http//x.gov/a")).toBe("http://x.gov/a");
  });
  it.each([
    [
      "http://www.sheridan.in.gov/.well-known/sgcaptcha/?r=%2F&y=ipc:2a06:98c0:3600::103:1791645367.713",
      "http://www.sheridan.in.gov/",
    ],
    [
      "https://taliaferrocountyga.org/recaptcha/?next=/city-of-crawfordville/city-of-sharon/",
      "https://taliaferrocountyga.org/city-of-crawfordville/city-of-sharon/",
    ],
    ["https://x.org/.well-known/sgcaptcha/?r=//evil.example/", "https://x.org/"],
    ["https://x.org/cdn-cgi/challenge-platform/h/b", "https://x.org/"],
    [
      "https://www.tampa.gov/?utm_source=direct&utm_medium=alias&utm_campaign=tampagovnet",
      "https://www.tampa.gov/",
    ],
    ["https://richfieldtwp.com/?doing_wp_cron=1601505919.72", "https://richfieldtwp.com/"],
    ["https://www.almertownship.org/?", "https://www.almertownship.org/"],
    [
      "https://villageofbarryton.com/?page_id=2&fbclid=Iw",
      "https://villageofbarryton.com/?page_id=2",
    ],
    ["https://www.example.gov/a#top", "https://www.example.gov/a"],
    ["not a url", "not a url"],
  ])("%s → %s", (raw, clean) => {
    expect(cleanLandingUrl(raw)).toBe(clean);
  });
});

describe("websiteUrlFor", () => {
  const page = (finalUrl: string) => ({
    status: 200,
    finalUrl,
    contentType: "text/html",
    body: "",
  });
  it("collapses repeated slashes in the path (rogersar.gov redirects to //)", () => {
    expect(websiteUrlFor(page("https://www.rogersar.gov//"))).toBe("https://www.rogersar.gov/");
    expect(websiteUrlFor(page("https://x.gov//gov//shelby/?a=b//c"))).toBe(
      "https://x.gov/gov/shelby/?a=b//c",
    );
  });
  it("drops the fragment and keeps an ordinary URL", () => {
    expect(websiteUrlFor(page("https://x.gov/home.html#top"))).toBe("https://x.gov/home.html");
  });
  const GREENE = { name: "COUNTY OF GREENE", gov_type: "county", state: "TN" };
  const INDEPENDENCE = { name: "CITY OF INDEPENDENCE", gov_type: "municipal", state: "KY" };
  it("keeps the candidate's own domain when its page landed on a vendor origin", () => {
    // greenecountytngov.com redirects to its WP Engine origin; the county publishes the first.
    expect(
      websiteUrlFor(page("https://bisgreengovprd.wpenginepowered.com/"), {
        url: "http://greenecountytngov.com",
        gov: GREENE,
      }),
    ).toBe("http://greenecountytngov.com/");
    // The landing's path, not a stale one the candidate carried; the candidate's scheme.
    expect(
      websiteUrlFor(page("https://ky-independence.civicplus.com/9/Home?x=1#top"), {
        url: "https://www.cityofindependence.org/government/council",
        gov: INDEPENDENCE,
      }),
    ).toBe("https://www.cityofindependence.org/9/Home?x=1");
  });
  it("drops the site name wixsite.com puts first in the path", () => {
    const WORTH = { name: "COUNTY OF WORTH", gov_type: "county", state: "MO" };
    const at = (landing: string) =>
      websiteUrlFor(page(landing), { url: "http://www.worthcountymo.us", gov: WORTH });
    expect(at("https://someaccount.wixsite.com/worthcountymo")).toBe(
      "http://www.worthcountymo.us/",
    );
    expect(at("https://someaccount.wixsite.com/worthcountymo/")).toBe(
      "http://www.worthcountymo.us/",
    );
    expect(at("https://someaccount.wixsite.com/worthcountymo/county-clerk")).toBe(
      "http://www.worthcountymo.us/county-clerk",
    );
    expect(at("https://someaccount.wixsite.com/")).toBe("http://www.worthcountymo.us/");
  });
  it("keeps the landing for a candidate that is not the government's named domain", () => {
    // A forwarding domain without the name, a department's domain, another vendor's origin.
    for (const url of [
      "http://ky-gov-sites.net/",
      "https://independencekypolice.org/",
      "https://x.wpenginepowered.com/",
      "not a url",
    ])
      expect(
        websiteUrlFor(page("https://ky-independence.civicplus.com/"), { url, gov: INDEPENDENCE }),
      ).toBe("https://ky-independence.civicplus.com/");
    // A landing that is no vendor origin stands (chi.gov lands on chicago.gov).
    expect(
      websiteUrlFor(page("https://www.chicago.gov/city/en.html"), {
        url: "https://chi.gov/",
        gov: { name: "CITY OF CHICAGO", gov_type: "municipal", state: "IL" },
      }),
    ).toBe("https://www.chicago.gov/city/en.html");
  });
});

describe("staysOnSite", () => {
  it.each([
    ["http://www.brooksmn.com/", "https://brooksmn.com/", true],
    ["https://creswell.or.us/", "https://www.ci.creswell.or.us/", true],
    ["http://www.brooksmn.com/", "https://expireddomains.com/domain/brooksmn.com", false],
    ["https://linden-nj.gov/", "https://www.google.com/sorry/index", false],
    ["https://x.org/", "garbage", false],
  ])("%s → %s: %s", (a, b, same) => {
    expect(staysOnSite(a, b)).toBe(same);
  });
});

describe("normalizeCandidateUrl", () => {
  it.each([
    ["http://www.autaugaco.org", "http://www.autaugaco.org/"],
    ["  www.cityofhauser.org ", "http://www.cityofhauser.org/"],
    ["https://x.gov/home#top", "https://x.gov/home"],
    ["http://WWW.TOWN.MADISON.WI.US", "http://www.town.madison.wi.us/"],
  ])("%s → %s", (raw, want) => expect(normalizeCandidateUrl(raw)).toBe(want));

  it.each(["", "not a url", "http://localhost", "www.a.org, www.b.org"])("rejects %j", (raw) =>
    expect(normalizeCandidateUrl(raw)).toBeNull(),
  );
});

function response(body: string, url: string, status = 200): Response {
  const r = new Response(body, { status, headers: { "content-type": "text/html" } });
  Object.defineProperty(r, "url", { value: url });
  return r;
}

describe("fetchCandidate", () => {
  it("retries without www after a DNS failure", async () => {
    const seen: string[] = [];
    const fetchFn = ((url: string) => {
      seen.push(url);
      if (url.includes("www."))
        return Promise.reject(new Error("DNS lookup failed: name not known"));
      return Promise.resolve(response("<title>ok</title>", url));
    }) as unknown as typeof fetch;
    const page = await fetchCandidate(getterFor(noRobots(fetchFn)), "http://www.example.org/");
    expect(seen).toEqual(["http://www.example.org/", "http://example.org/"]);
    expect(page.status).toBe(200);
  });

  it("follows one client-side redirect", async () => {
    const fetchFn = ((url: string) =>
      Promise.resolve(
        url.endsWith("/home")
          ? response("<title>Home</title>", url)
          : response(`<meta http-equiv="refresh" content="0;url=/home">`, url),
      )) as unknown as typeof fetch;
    const page = await fetchCandidate(getterFor(noRobots(fetchFn)), "https://x.gov/");
    expect(page.finalUrl).toBe("https://x.gov/home");
  });

  const dohAnswer = (status: number) =>
    new Response(JSON.stringify({ Status: status, Answer: status === 0 ? [{}] : undefined }));

  it("reads a Workers 530 for a dead name as a DNS failure and tries the other host", async () => {
    const seen: string[] = [];
    const fetchFn = ((url: string) => {
      seen.push(url);
      if (url.startsWith("https://cloudflare-dns.com")) return Promise.resolve(dohAnswer(3));
      return Promise.resolve(response("error code: 1016", url, 530));
    }) as unknown as typeof fetch;
    const page = await fetchCandidate(getterFor(noRobots(fetchFn)), "http://www.dead.org/");
    expect(seen).toEqual([
      "http://www.dead.org/",
      "https://cloudflare-dns.com/dns-query?name=www.dead.org&type=A",
      "http://dead.org/",
    ]);
    expect(page).toMatchObject({ status: null, networkError: "dns" });
  });

  it("treats a name with no address (NOERROR, no answer) as nothing to fetch", async () => {
    const fetchFn = ((url: string) =>
      Promise.resolve(
        url.startsWith("https://cloudflare-dns.com")
          ? new Response(JSON.stringify({ Status: 0 }))
          : response("error code: 1016", url, 530),
      )) as unknown as typeof fetch;
    const page = await fetchCandidate(getterFor(noRobots(fetchFn)), "https://oc.gov/");
    expect(page).toMatchObject({ status: null, networkError: "dns" });
  });

  it("reads a Workers 530 for a live name as a routing limit, not a dead site", async () => {
    const fetchFn = ((url: string) =>
      Promise.resolve(
        url.startsWith("https://cloudflare-dns.com")
          ? dohAnswer(0)
          : response("error code: 1016", url, 530),
      )) as unknown as typeof fetch;
    const page = await fetchCandidate(getterFor(noRobots(fetchFn)), "https://live.gov/");
    expect(page).toMatchObject({ status: null, networkError: "cf_routing" });
  });

  it("retries over http after an origin certificate error", async () => {
    const fetchFn = ((url: string) =>
      Promise.resolve(
        url.startsWith("https:") ? response("", url, 526) : response("<title>ok</title>", url),
      )) as unknown as typeof fetch;
    const page = await fetchCandidate(getterFor(noRobots(fetchFn)), "https://x.gov/");
    expect(page).toMatchObject({ status: 200, finalUrl: "http://x.gov/" });
  });

  it("reports the network failure kind when nothing answers", async () => {
    const fetchFn = (() =>
      Promise.reject(new Error("TLS handshake failed"))) as unknown as typeof fetch;
    const page = await fetchCandidate(getterFor(noRobots(fetchFn)), "https://x.gov/");
    expect(page).toMatchObject({ status: null, networkError: "tls" });
  });
});

interface Stmt {
  sql: string;
  binds: unknown[];
}

/** A D1 stand-in that answers the job's claim and lookup queries and records every write. */
type Claimed = {
  id: number;
  government_id: string;
  url: string;
  source: string;
  evidence_r2_key?: string | null;
  final_url?: string | null;
  reasons?: string | null;
};

function fakeDb(
  claimed: Claimed[],
  govs: {
    id: string;
    name: string;
    gov_type: string;
    state: string;
    website_candidate_id: number | null;
    website_url?: string;
  }[],
  stale: Claimed[] = [],
  priorDeferrals: { subject_id: string; note: string }[] = [],
) {
  const prepared: Stmt[] = [];
  let batch: Stmt[] = [];
  const db = {
    prepare: (sql: string) => {
      const stmt: Stmt = { sql, binds: [] };
      const api = {
        bind: (...binds: unknown[]) => {
          stmt.binds = binds;
          prepared.push(stmt);
          return { ...api, stmt };
        },
        all: () =>
          Promise.resolve({
            results: sql.includes("FROM website_candidates WHERE id IN")
              ? claimed
              : sql.includes("ORDER BY verified_at")
                ? stale.map((c) => ({ id: c.id }))
                : sql.includes("RETURNING")
                  ? sql.includes("json_each")
                    ? stale
                    : claimed
                  : sql.includes("FROM flow_runs")
                    ? priorDeferrals
                    : sql.includes("FROM government_websites")
                      ? govs.map((g) => ({
                          government_id: g.id,
                          candidate_id: g.website_candidate_id,
                          website_url: g.website_url ?? null,
                        }))
                      : sql.includes("FROM governments")
                        ? govs
                        : [],
          }),
        run: () => Promise.resolve({ meta: { changes: 0 } }),
        first: () => Promise.resolve(null),
      };
      return api;
    },
    batch: (stmts: { stmt: Stmt }[]) => {
      batch = stmts.map((s) => s.stmt);
      return Promise.resolve(stmts.map(() => ({ meta: { changes: 1 } })));
    },
  } as unknown as D1Database;
  return { db, prepared, batch: () => batch };
}

function fakeBucket() {
  const puts: { key: string; meta: Record<string, string> | undefined }[] = [];
  const bucket = {
    put: (key: string, _body: string, opts?: { customMetadata?: Record<string, string> }) => {
      puts.push({ key, meta: opts?.customMetadata });
      return Promise.resolve(null);
    },
  } as unknown as R2Bucket;
  return { bucket, puts };
}

const AUTAUGA = {
  id: "100001",
  name: "COUNTY OF AUTAUGA",
  gov_type: "county",
  state: "AL",
  website_candidate_id: null,
};
const OFFICIAL = `<title>Autauga County, Alabama</title><nav>Commission Agendas Minutes Clerk</nav>`;
const now = () => new Date("2026-10-08T01:02:03.456Z");

describe("acceptOnSource", () => {
  const blocked = {
    verdict: "inconclusive" as const,
    score: 0,
    reasons: ["blocked:http_403"],
    title: "Access Denied",
  };
  it("accepts a registry-matched .gov domain whose server blocks automated visitors", () => {
    expect(acceptOnSource("cisa_dotgov", blocked)).toMatchObject({
      verdict: "accepted",
      reasons: ["registry_owner", "blocked:http_403"],
    });
  });
  it("leaves other sources, other failures and other verdicts alone", () => {
    expect(acceptOnSource("census", blocked).verdict).toBe("inconclusive");
    expect(
      acceptOnSource("cisa_dotgov", {
        ...blocked,
        verdict: "unreachable",
        reasons: ["network:timeout"],
      }).verdict,
    ).toBe("unreachable");
    expect(
      acceptOnSource("cisa_dotgov", { ...blocked, reasons: ["no_government_evidence"] }).verdict,
    ).toBe("inconclusive");
  });
  it.each([
    ["blocked:http_403"],
    ["blocked:challenge_page"],
    ["name_not_found", "text_name", "civic_words", "gov_domain"],
    ["title_names_other_government", "title_name"],
    ["no_government_evidence", "host_name"],
  ])("accepts a researched candidate the page cannot confirm: %s", (...reasons) => {
    for (const source of ["ai", "manual"]) {
      expect(acceptOnSource(source, { ...blocked, reasons })).toMatchObject({
        verdict: "accepted",
        score: 0.6,
        reasons: ["research_confirmed", ...reasons],
      });
    }
  });
  it("does not let a state directory vouch for a county's own page on a county host", () => {
    // Price County WI's property-tax page and Vernon County WI's homepage, listed for a town.
    const county = ["title_names_other_government", "text_phrase", "host:examplecountywi.gov"];
    expect(acceptOnSource("directory", { ...blocked, reasons: county }).verdict).toBe(
      "inconclusive",
    );
    // Research cites its own evidence, and a listed page off a county host is unchanged.
    expect(acceptOnSource("ai", { ...blocked, reasons: county }).verdict).toBe("accepted");
    const other = ["title_names_other_government", "text_phrase", "host:townofexample.org"];
    expect(acceptOnSource("directory", { ...blocked, reasons: other }).verdict).toBe("accepted");
  });
  it.each([
    ["name_not_found", "non_government_title"],
    ["empty_page"],
    ["not_html:application/pdf"],
  ])("keeps a researched candidate inconclusive when the page contradicts it: %s", (...reasons) =>
    expect(acceptOnSource("ai", { ...blocked, reasons }).verdict).toBe("inconclusive"),
  );
  it("never overrides a rejection or a dead site for research", () => {
    expect(
      acceptOnSource("ai", { ...blocked, verdict: "rejected", reasons: ["parked_domain"] }).verdict,
    ).toBe("rejected");
    expect(
      acceptOnSource("ai", { ...blocked, verdict: "unreachable", reasons: ["network:dns"] })
        .verdict,
    ).toBe("unreachable");
  });
  it("lists every source with a rule of its own", () =>
    expect([...OWN_RULE_SOURCES].sort()).toEqual(["ai", "cisa_dotgov", "directory", "manual"]));
  it("accepts a state directory's listing like research, with its own reason", () =>
    expect(
      acceptOnSource("directory", { ...blocked, reasons: ["blocked:http_403"] }),
    ).toMatchObject({
      verdict: "accepted",
      reasons: ["directory_listed", "blocked:http_403"],
    }));
});

describe("off-site landings", () => {
  const sgGov = {
    id: "193257",
    name: "TOWN OF SHERIDAN",
    gov_type: "municipal",
    state: "IN",
    website_candidate_id: null,
  };
  const CHALLENGE = "<title>Just a moment...</title><p>sgcaptcha</p>";

  it("records a captcha-guarded site at the page it guards, not the captcha URL", async () => {
    const { db, batch } = fakeDb(
      [{ id: 9, government_id: "193257", url: "http://www.sheridan.in.gov/", source: "directory" }],
      [sgGov],
    );
    const fetchFn = (() =>
      Promise.resolve(
        response(
          CHALLENGE,
          "http://www.sheridan.in.gov/.well-known/sgcaptcha/?r=%2F&y=ipc:1.2",
          202,
        ),
      )) as unknown as typeof fetch;
    await verifyWebsiteCandidates(db, fakeBucket().bucket, {
      limit: 1,
      fetchImpl: fetchFn,
      sleep: noSleep,
      now,
    });
    const writes = batch();
    const gov = writes.find((s) => s.sql.includes("status = 'found'"))!;
    expect(gov.binds[1]).toBe("http://www.sheridan.in.gov/");
    const cand = writes.find((s) => s.sql.includes("UPDATE website_candidates SET verdict = ?"))!;
    expect(cand.binds[3]).toBe("http://www.sheridan.in.gov/");
  });

  it("does not accept on source a blocked page on another site", async () => {
    const { db, batch } = fakeDb(
      [{ id: 10, government_id: "193257", url: "http://www.brooksmn.com/", source: "directory" }],
      [sgGov],
    );
    const fetchFn = (() =>
      Promise.resolve(
        response(CHALLENGE, "https://lapsed-domains.example/domain/brooksmn.com", 403),
      )) as unknown as typeof fetch;
    const summary = await verifyWebsiteCandidates(db, fakeBucket().bucket, {
      limit: 1,
      fetchImpl: fetchFn,
      sleep: noSleep,
      now,
    });
    expect(summary.verdicts).toEqual({ inconclusive: 1 });
    const cand = batch().find((s) => s.sql.includes("UPDATE website_candidates SET verdict = ?"))!;
    expect((JSON.parse(cand.binds[6] as string) as string[])[0]).toBe(
      "off_site:lapsed-domains.example",
    );
  });

  it("follows a CISA .gov's redirect to the government's other domain", async () => {
    const { db, batch } = fakeDb(
      [{ id: 12, government_id: "193257", url: "https://islemn.gov/", source: "cisa_dotgov" }],
      [sgGov],
    );
    const fetchFn = (() =>
      Promise.resolve(
        response(CHALLENGE, "https://www.cityofisle.com/", 403),
      )) as unknown as typeof fetch;
    await verifyWebsiteCandidates(db, fakeBucket().bucket, {
      limit: 1,
      fetchImpl: fetchFn,
      sleep: noSleep,
      now,
    });
    const gov = batch().find((s) => s.sql.includes("status = 'found'"))!;
    expect(gov.binds[1]).toBe("https://www.cityofisle.com/");
  });

  it("withdraws a website whose address now lands on another site", async () => {
    const { db, batch } = fakeDb(
      [{ id: 14, government_id: "193257", url: "http://nowata.com", source: "ai" }],
      [{ ...sgGov, website_candidate_id: 14 }],
    );
    const fetchFn = (() =>
      Promise.resolve(
        response(CHALLENGE, "https://nowatachamber.org/", 403),
      )) as unknown as typeof fetch;
    const summary = await verifyWebsiteCandidates(db, fakeBucket().bucket, {
      limit: 1,
      fetchImpl: fetchFn,
      sleep: noSleep,
      now,
    });
    expect(summary.verdicts).toEqual({ inconclusive: 1 });
    expect(batch().some((s) => s.sql.includes("SET website_url = NULL"))).toBe(true);
  });

  it("re-checks from the candidate URL when the last landing was on another site", async () => {
    const seen: string[] = [];
    const { db } = fakeDb(
      [
        {
          id: 13,
          government_id: "193257",
          url: "https://linden-nj.gov/",
          source: "ai",
          final_url: "https://www.google.com/sorry/index?continue=https://google.com/",
        },
      ],
      [{ ...sgGov, website_candidate_id: 13 }],
    );
    const fetchFn = ((url: string) => {
      seen.push(url);
      return Promise.resolve(response(OFFICIAL, url));
    }) as unknown as typeof fetch;
    await verifyWebsiteCandidates(db, fakeBucket().bucket, {
      limit: 1,
      fetchImpl: noRobots(fetchFn),
      sleep: noSleep,
      now,
    });
    expect(seen[0]).toBe("https://linden-nj.gov/");
  });

  it.each([
    ["https://www.google.com/sorry/index?continue=https://www.google.com/search", "search_engine"],
    ["https://expireddomains.com/domain/brooksmn.com?utm_source=redi", "parked_domain"],
  ])("rejects a landing on %s", async (landing, reason) => {
    const { db, batch } = fakeDb(
      [{ id: 11, government_id: "193257", url: "https://x.example/", source: "directory" }],
      [sgGov],
    );
    const fetchFn = (() =>
      Promise.resolve(response(CHALLENGE, landing, 429))) as unknown as typeof fetch;
    await verifyWebsiteCandidates(db, fakeBucket().bucket, {
      limit: 1,
      fetchImpl: noRobots(fetchFn),
      sleep: noSleep,
      now,
    });
    const cand = batch().find((s) => s.sql.includes("UPDATE website_candidates SET verdict = ?"))!;
    expect(cand.binds[0]).toBe("rejected");
    expect((JSON.parse(cand.binds[6] as string) as string[])[0]).toBe(reason);
  });
});

describe("siteKey", () => {
  it.each([
    ["http://WWW.TOWN.MADISON.WI.US", "town.madison.wi.us"],
    ["https://www.town.madison.wi.us/", "town.madison.wi.us"],
    ["http://x.gov/a/", "x.gov/a"],
  ])("%s → %s", (url, key) => expect(siteKey(url)).toBe(key));

  it("has an SQL twin that applies the same steps", () => {
    for (const step of ["lower(url)", "'https://'", "'http://'", "'www.'", "rtrim("]) {
      expect(SITE_KEY_SQL).toContain(step);
    }
  });
});

describe("verifyWebsiteCandidates", () => {
  it("accepts a verified site, saves evidence and sets the government's website", async () => {
    const { db, prepared, batch } = fakeDb(
      [{ id: 7, government_id: "100001", url: "http://www.autaugaco.org", source: "census" }],
      [
        {
          id: "100001",
          name: "COUNTY OF AUTAUGA",
          gov_type: "county",
          state: "AL",
          website_candidate_id: null,
        },
      ],
    );
    const { bucket, puts } = fakeBucket();
    const fetchFn = ((url: string) =>
      Promise.resolve(
        response(OFFICIAL, url.replace("http:", "https:")),
      )) as unknown as typeof fetch;

    const summary = await verifyWebsiteCandidates(db, bucket, {
      limit: 10,
      fetchImpl: fetchFn,
      sleep: noSleep,
      now,
    });

    expect(summary).toMatchObject({ checked: 1, verdicts: { accepted: 1 }, websitesFound: 1 });
    expect(puts[0]!.key).toMatch(/^evidence\/website_candidates\/7\/[0-9a-f]{24}\.html$/);
    expect(puts[0]!.meta).toMatchObject({ verdict: "accepted", government_id: "100001" });
    const writes = batch();
    const cand = writes.find((s) => s.sql.includes("UPDATE website_candidates SET verdict = ?"))!;
    expect(cand.binds[0]).toBe("accepted");
    const gov = writes.find((s) => s.sql.includes("status = 'found'"))!;
    expect(gov.binds.slice(1, 3)).toEqual(["https://www.autaugaco.org/", 7]);
    const run = writes.find((s) => s.sql.includes("INSERT INTO flow_runs"))!;
    // The log's method is how the page was fetched; the source is in the detail.
    expect(run.binds.slice(0, 4)).toEqual([WEBSITE_VERIFY_FLOW, "100001", "accepted", "worker"]);
    expect(JSON.parse(run.binds[6] as string)).toMatchObject({ source: "census" });
    expect((JSON.parse(cand.binds[6] as string) as string[]).at(-1)).toBe("via:worker");
    // The batch ends by re-deriving "no website" status for the governments it checked.
    expect(writes.at(-1)!.sql).toContain(
      "INSERT INTO government_websites (government_id, status, updated_at)",
    );
    expect(JSON.parse(writes.at(-1)!.binds[1] as string)).toEqual(["100001"]);
    // The claim is bounded and index-ordered.
    const claim = prepared.find((s) => s.sql.includes("ORDER BY verdict, government_id"))!;
    expect(claim.binds[1]).toBe(10);
  });

  it("accepts a listed village whose clerk and board are one Residents link deep", async () => {
    const story = "Walk the boardwalks, see the tavern and the theatre, plan a visit. ".repeat(20);
    const home = `<title>The Village of Arrow Rock | At home with history</title><p>Arrow Rock, Missouri. ${story}</p><a href="/residents/">Residents</a>`;
    const residents = `<title>Residents</title><p>Town Clerk. Town Board of Trustees. Mayor. Water rates and ordinances.</p>`;
    const { db, batch } = fakeDb(
      [{ id: 80725, government_id: "200001", url: "https://arrowrock.org/", source: "directory" }],
      [
        {
          id: "200001",
          name: "TOWN OF ARROW ROCK",
          gov_type: "municipal",
          state: "MO",
          website_candidate_id: null,
        },
      ],
    );
    const { bucket, puts } = fakeBucket();
    const fetchFn = ((url: string) =>
      Promise.resolve(
        url.endsWith("/robots.txt")
          ? response("", url, 404)
          : response(url.endsWith("/residents/") ? residents : home, url),
      )) as unknown as typeof fetch;
    const summary = await verifyWebsiteCandidates(db, bucket, {
      limit: 1,
      fetchImpl: fetchFn,
      sleep: noSleep,
      now,
    });
    expect(summary.verdicts).toEqual({ accepted: 1 });
    const cand = batch().find((s) => s.sql.includes("UPDATE website_candidates SET verdict = ?"))!;
    const reasons = JSON.parse(cand.binds[6] as string) as string[];
    expect(reasons[0]).toBe("directory_listed");
    expect(reasons).toContain("linked_civic:/residents/");
    // Both pages are kept as evidence: the homepage and the section that cleared the doubt.
    expect(puts.map((p) => p.meta?.url)).toEqual([
      "https://arrowrock.org/residents/",
      "https://arrowrock.org/",
    ]);
    expect(puts[0]!.meta).toMatchObject({ linked_from: "https://arrowrock.org/" });
  });

  it("follows the civic link for a directory copy of a site another source fetched first", async () => {
    const story = "Walk the boardwalks, see the tavern and the theatre, plan a visit. ".repeat(20);
    const home = `<title>The Village of Arrow Rock | At home with history</title><p>Arrow Rock, Missouri. ${story}</p><a href="/residents/">Residents</a>`;
    const residents = `<title>Residents</title><p>Town Clerk. Town Board of Trustees. Mayor. Water rates and ordinances.</p>`;
    const { db, batch } = fakeDb(
      [
        { id: 1, government_id: "200001", url: "https://arrowrock.org/", source: "wikidata" },
        { id: 2, government_id: "200001", url: "http://www.arrowrock.org/", source: "directory" },
      ],
      [
        {
          id: "200001",
          name: "TOWN OF ARROW ROCK",
          gov_type: "municipal",
          state: "MO",
          website_candidate_id: null,
        },
      ],
    );
    const fetchFn = ((url: string) =>
      Promise.resolve(
        url.endsWith("/robots.txt")
          ? response("", url, 404)
          : response(url.endsWith("/residents/") ? residents : home, url),
      )) as unknown as typeof fetch;
    const summary = await verifyWebsiteCandidates(db, fakeBucket().bucket, {
      limit: 2,
      fetchImpl: fetchFn,
      sleep: noSleep,
      now,
    });
    expect(summary.verdicts).toEqual({ inconclusive: 1, accepted: 1 });
    const updates = batch().filter((s) =>
      s.sql.includes("UPDATE website_candidates SET verdict = ?"),
    );
    const dir = updates.find((s) => s.binds.includes(2) && s.binds[0] === "accepted")!;
    const reasons = JSON.parse(dir.binds[6] as string) as string[];
    expect(reasons).toEqual(
      expect.arrayContaining([
        "same_site_as:1",
        "directory_listed",
        "linked_civic:/residents/",
        "via:worker",
      ]),
    );
  });

  it("does not store an unchanged page again on a re-check", async () => {
    const previous = await evidenceKey(7, OFFICIAL);
    const { db, batch } = fakeDb(
      [
        {
          id: 7,
          government_id: "100001",
          url: "https://www.autaugaco.org/",
          source: "census",
          evidence_r2_key: previous,
        },
      ],
      [AUTAUGA],
    );
    const { bucket, puts } = fakeBucket();
    const fetchFn = ((url: string) =>
      Promise.resolve(response(OFFICIAL, url))) as unknown as typeof fetch;
    await verifyWebsiteCandidates(db, bucket, {
      limit: 1,
      fetchImpl: fetchFn,
      sleep: noSleep,
      now,
    });
    expect(puts).toHaveLength(0);
    const cand = batch().find((s) => s.sql.includes("UPDATE website_candidates SET verdict = ?"))!;
    expect(cand.binds[7]).toBe(previous);
  });

  it("tops up an empty queue with verdicts due a re-check, oldest first", async () => {
    const { db, prepared } = fakeDb(
      [],
      [AUTAUGA],
      [{ id: 8, government_id: "100001", url: "https://www.autaugaco.org/", source: "census" }],
    );
    const fetchFn = ((url: string) =>
      Promise.resolve(response(OFFICIAL, url))) as unknown as typeof fetch;
    const summary = await verifyWebsiteCandidates(db, fakeBucket().bucket, {
      limit: 5,
      recheckStale: true,
      fetchImpl: fetchFn,
      sleep: noSleep,
      now,
    });
    expect(summary).toMatchObject({ checked: 1, rechecked: 1, verdicts: { accepted: 1 } });
    const stale = prepared.find((s) => s.sql.includes("ORDER BY verified_at"))!;
    const day = 86_400_000;
    const ago = (d: number) => new Date(now().getTime() - d * day).toISOString();
    expect(stale.binds).toEqual([
      ago(RECHECK_AFTER_DAYS.accepted),
      ago(UNLOADABLE_RECHECK_DAYS),
      ago(RECHECK_AFTER_DAYS.rejected),
      ago(RECHECK_AFTER_DAYS.retry),
      now().toISOString(),
      ago(ROBOTS_RETRY_DAYS),
      5,
    ]);
  });

  it("does not scan for re-checks unless asked", async () => {
    const { db, prepared } = fakeDb([], [AUTAUGA]);
    await verifyWebsiteCandidates(db, fakeBucket().bucket, { limit: 5, now });
    expect(prepared.some((s) => s.sql.includes("ORDER BY verified_at"))).toBe(false);
  });

  it("gives the verdict to the same site listed again, and holds back alternates", async () => {
    const { db, prepared, batch } = fakeDb(
      [{ id: 7, government_id: "100001", url: "http://www.autaugaco.org", source: "census" }],
      [AUTAUGA],
    );
    const fetchFn = ((url: string) =>
      Promise.resolve(response(OFFICIAL, url))) as unknown as typeof fetch;
    await verifyWebsiteCandidates(db, fakeBucket().bucket, {
      limit: 3,
      fetchImpl: fetchFn,
      sleep: noSleep,
      now,
    });
    const sibling = batch().find((s) =>
      s.sql.includes("WHERE government_id = ? AND verdict = 'pending'"),
    )!;
    expect(sibling.binds[0]).toBe("accepted");
    expect((JSON.parse(sibling.binds[6] as string) as string[])[0]).toBe("same_site_as:7");
    // government, candidate, site, then the exact host and government of the host-only guard.
    expect(sibling.binds.slice(-6)).toEqual([
      "100001",
      7,
      "autaugaco.org",
      "www.autaugaco.org",
      "100001",
      "[]",
    ]);
    const claim = prepared.find((s) => s.sql.includes("ORDER BY verdict, government_id"))!;
    expect(claim.sql).toContain("NOT IN");
    expect(claim.sql).toContain("status = 'found'");
  });

  it("fetches a site once when two of its candidates are claimed together", async () => {
    const { db, batch } = fakeDb(
      [
        { id: 7, government_id: "100001", url: "http://www.autaugaco.org", source: "census" },
        { id: 8, government_id: "100001", url: "https://autaugaco.org/", source: "wikidata" },
      ],
      [AUTAUGA],
    );
    let fetches = 0;
    const fetchFn = ((url: string) => {
      fetches++;
      return Promise.resolve(response(OFFICIAL, url));
    }) as unknown as typeof fetch;
    const summary = await verifyWebsiteCandidates(db, fakeBucket().bucket, {
      limit: 5,
      fetchImpl: noRobots(fetchFn),
      sleep: noSleep,
      now,
    });
    expect(fetches).toBe(1);
    expect(summary).toMatchObject({ checked: 2, verdicts: { accepted: 2 } });
    const second = batch().find(
      (s) => s.sql.includes("UPDATE website_candidates SET verdict = ?") && s.binds.at(-1) === 8,
    )!;
    expect((JSON.parse(second.binds[6] as string) as string[])[0]).toBe("same_site_as:7");
  });

  it("judges each same-site copy by its own source (a blocked CISA copy is still accepted)", async () => {
    const { db, batch } = fakeDb(
      [
        { id: 7, government_id: "100001", url: "http://www.autaugacountyal.gov", source: "census" },
        {
          id: 8,
          government_id: "100001",
          url: "https://autaugacountyal.gov/",
          source: "cisa_dotgov",
        },
      ],
      [AUTAUGA],
    );
    const fetchFn = ((url: string) =>
      Promise.resolve(
        response("<title>Access Denied</title>", url, 403),
      )) as unknown as typeof fetch;
    const summary = await verifyWebsiteCandidates(db, fakeBucket().bucket, {
      limit: 5,
      fetchImpl: fetchFn,
      sleep: noSleep,
      now,
    });
    expect(summary.verdicts).toEqual({ inconclusive: 1, accepted: 1 });
    const cisa = batch().find(
      (s) => s.sql.includes("UPDATE website_candidates SET verdict = ?") && s.binds.at(-1) === 8,
    )!;
    expect(cisa.binds[0]).toBe("accepted");
    // The pending-sibling carry-over skips sources whose own rule judges a block differently.
    const sibling = batch().find(
      (s) => s.sql.includes("json_each(?)") && s.binds.includes(7) && s.binds[0] === "inconclusive",
    )!;
    expect(JSON.parse(sibling.binds.at(-1) as string)).toEqual([
      "cisa_dotgov",
      "ai",
      "manual",
      "directory",
    ]);
  });

  it("caps the batch size", async () => {
    const { db, prepared } = fakeDb([], []);
    await verifyWebsiteCandidates(db, fakeBucket().bucket, { limit: 10_000, now });
    const claim = prepared.find((s) => s.sql.includes("ORDER BY verdict, government_id"))!;
    expect(claim.binds[1]).toBe(MAX_VERIFY_BATCH);
  });

  it("withdraws a government's website when its accepted candidate is now dead", async () => {
    const { db, batch } = fakeDb(
      [{ id: 7, government_id: "100001", url: "http://www.autaugaco.org", source: "census" }],
      [
        {
          id: "100001",
          name: "COUNTY OF AUTAUGA",
          gov_type: "county",
          state: "AL",
          website_candidate_id: 7,
        },
      ],
    );
    const fetchFn = (() => Promise.reject(new Error("dns failure"))) as unknown as typeof fetch;
    const summary = await verifyWebsiteCandidates(db, fakeBucket().bucket, {
      limit: 1,
      candidateIds: [7],
      fetchImpl: fetchFn,
      sleep: noSleep,
      now,
    });
    expect(summary).toMatchObject({ verdicts: { unreachable: 1 }, websitesWithdrawn: 1 });
    expect(batch().some((s) => s.sql.includes("website_url = NULL"))).toBe(true);
  });

  it("withdraws on the candidate's id even when the run's snapshot shows no website", async () => {
    // A concurrent run made candidate 7 the website after this run read the government
    // (Fulton and Richmondville NY, 2026-10-14): the withdrawal is guarded in SQL instead.
    const { db, batch } = fakeDb(
      [{ id: 7, government_id: "100001", url: "http://www.autaugaco.org", source: "census" }],
      [AUTAUGA],
    );
    const fetchFn = (() => Promise.reject(new Error("dns failure"))) as unknown as typeof fetch;
    await verifyWebsiteCandidates(db, fakeBucket().bucket, {
      limit: 1,
      candidateIds: [7],
      fetchImpl: fetchFn,
      sleep: noSleep,
      now,
    });
    const withdraw = batch().find((s) => s.sql.includes("website_url = NULL"));
    expect(withdraw?.sql).toContain("candidate_id = ?");
    expect(withdraw?.binds.slice(2)).toEqual(["100001", 7]);
    // checked_at is still recorded for a government whose website this was not.
    expect(
      batch().some((s) => s.sql.includes("ON CONFLICT (government_id) DO UPDATE SET checked_at")),
    ).toBe(true);
  });

  it("withdraws a website whose re-read page no longer names the government", async () => {
    const { db, batch } = fakeDb(
      [{ id: 7, government_id: "100001", url: "https://www.example.gov/", source: "directory" }],
      [{ ...AUTAUGA, website_candidate_id: 7 }],
    );
    const fetchFn = (() =>
      Promise.resolve(
        new Response("<title>Schoharie County, NY</title><nav>Agendas Minutes Clerk</nav>", {
          status: 200,
          headers: { "content-type": "text/html" },
        }),
      )) as unknown as typeof fetch;
    const summary = await verifyWebsiteCandidates(db, fakeBucket().bucket, {
      limit: 1,
      candidateIds: [7],
      fetchImpl: fetchFn,
      sleep: noSleep,
      now,
    });
    expect(summary.verdicts).toEqual({ inconclusive: 1 });
    expect(batch().some((s) => s.sql.includes("website_url = NULL"))).toBe(true);
  });

  it("lets an accepted candidate replace a website whose candidate no longer stands", async () => {
    const { db, batch } = fakeDb(
      [{ id: 8, government_id: "100001", url: "http://www.autaugaco.org", source: "census" }],
      [{ ...AUTAUGA, website_candidate_id: 7 }],
    );
    const fetchFn = (() =>
      Promise.resolve(
        new Response(OFFICIAL, { status: 200, headers: { "content-type": "text/html" } }),
      )) as unknown as typeof fetch;
    await verifyWebsiteCandidates(db, fakeBucket().bucket, {
      limit: 1,
      candidateIds: [8],
      fetchImpl: fetchFn,
      sleep: noSleep,
      now,
    });
    const upsert = batch().find((s) => s.sql.includes("INSERT INTO government_websites"))!;
    expect(upsert.sql).toMatch(/NOT EXISTS[\s\S]*verdict IN \('accepted', 'checking'\)/);
  });

  describe("several accepted candidates (a county registers many .gov domains)", () => {
    const WEBER = {
      id: "176444",
      name: "COUNTY OF WEBER",
      gov_type: "county",
      state: "UT",
    };
    const PAGE = `<title>Weber County</title><nav>Commission Agendas Minutes Clerk Utah</nav>`;
    // A deep page's nonsense sibling (the soft-404 probe) is a 404, as on a real site.
    const fetchPage = ((url: string) =>
      Promise.resolve(
        /zz-no-such-page/.test(url) ? response("not found", url, 404) : response(PAGE, url),
      )) as unknown as typeof fetch;
    const upsertOf = async (claimedUrl: string, current: string) => {
      const { db, batch } = fakeDb(
        [{ id: 2, government_id: WEBER.id, url: claimedUrl, source: "cisa_dotgov" }],
        [{ ...WEBER, website_candidate_id: 1, website_url: current }],
      );
      await verifyWebsiteCandidates(db, fakeBucket().bucket, {
        limit: 1,
        candidateIds: [2],
        fetchImpl: fetchPage,
        sleep: noSleep,
        now,
      });
      return batch().find((s) => s.sql.includes("VALUES (?1, ?2, 'found', ?3, ?4, ?4)"))!;
    };

    it("replaces a department's site with the government's own", async () => {
      const upsert = await upsertOf("https://webercountyutah.gov/", "https://webercountyem.gov/");
      expect(upsert.sql).toContain("?5 = 1 AND government_websites.candidate_id = ?6");
      expect(upsert.binds.slice(4)).toEqual([1, 1]);
    });

    it("keeps the government's own site when a department's is accepted later", async () => {
      const upsert = await upsertOf("https://webercountyem.gov/", "https://webercountyutah.gov/");
      expect(upsert.binds[4]).toBe(0);
    });

    it("replaces a department page with the homepage on the same host (Lehi UT)", async () => {
      const upsert = await upsertOf(
        "https://www.weberutah.gov/",
        "https://www.weberutah.gov/departments/fiber/",
      );
      expect(upsert.binds.slice(4)).toEqual([1, 1]);
    });

    it("keeps the homepage when a deeper page on the same host is accepted later", async () => {
      const upsert = await upsertOf(
        "https://www.weberutah.gov/departments/fiber/",
        "https://www.weberutah.gov/",
      );
      expect(upsert.binds[4]).toBe(0);
    });

    it("writes the best-ranked of several accepted in one batch first", async () => {
      const { db, batch } = fakeDb(
        [
          {
            id: 3,
            government_id: WEBER.id,
            url: "https://webercountyem.gov/",
            source: "cisa_dotgov",
          },
          {
            id: 4,
            government_id: WEBER.id,
            url: "https://webercountyutah.gov/",
            source: "cisa_dotgov",
          },
        ],
        [{ ...WEBER, website_candidate_id: null }],
      );
      await verifyWebsiteCandidates(db, fakeBucket().bucket, {
        limit: 2,
        fetchImpl: fetchPage,
        sleep: noSleep,
        now,
      });
      const upserts = batch().filter((s) => s.sql.includes("VALUES (?1, ?2, 'found', ?3, ?4, ?4)"));
      expect(upserts.map((s) => s.binds[2])).toEqual([4, 3]);
    });
  });

  it("rejects a malformed URL without fetching it", async () => {
    const { db } = fakeDb(
      [{ id: 9, government_id: "100001", url: "www.a.org, www.b.org", source: "census" }],
      [
        {
          id: "100001",
          name: "COUNTY OF AUTAUGA",
          gov_type: "county",
          state: "AL",
          website_candidate_id: null,
        },
      ],
    );
    const fetchFn = (() => {
      throw new Error("must not fetch");
    }) as unknown as typeof fetch;
    const summary = await verifyWebsiteCandidates(db, fakeBucket().bucket, {
      limit: 1,
      fetchImpl: fetchFn,
      sleep: noSleep,
      now,
    });
    expect(summary.verdicts).toEqual({ rejected: 1 });
  });
});

describe("recordExternalPages", () => {
  const BLOCKED_HTML = "<title>Access Denied</title><p>denied</p>";

  it("reads a large report in slices D1 accepts (at most 100 bound parameters)", async () => {
    const { db, prepared } = fakeDb([], []);
    const noAnswer = Array.from({ length: 230 }, (_, i) => i + 1);
    await recordExternalPages(db, fakeBucket().bucket, [], "container", now, noAnswer);
    const reads = prepared.filter((s) => s.sql.includes("FROM website_candidates WHERE id IN"));
    expect(reads.map((s) => s.binds.length)).toEqual([100, 100, 30]);
  });

  it("judges a page fetched elsewhere with the same rules and marks where it came from", async () => {
    const { db, batch } = fakeDb(
      [{ id: 7, government_id: "100001", url: "http://www.autaugaco.org", source: "census" }],
      [AUTAUGA],
    );
    const summary = await recordExternalPages(
      db,
      fakeBucket().bucket,
      [
        {
          candidateId: 7,
          page: {
            status: 200,
            finalUrl: "https://www.autaugaco.org/",
            contentType: "text/html",
            body: OFFICIAL,
          },
        },
      ],
      "container",
      now,
    );
    expect(summary).toMatchObject({ checked: 1, verdicts: { accepted: 1 }, websitesFound: 1 });
    const cand = batch().find((s) => s.sql.includes("UPDATE website_candidates SET verdict = ?"))!;
    expect((JSON.parse(cand.binds[6] as string) as string[]).at(-1)).toBe("via:container");
  });

  it("applies the registry rule to a blocked .gov page", async () => {
    const { db } = fakeDb(
      [
        {
          id: 9,
          government_id: "100001",
          url: "https://autaugacountyal.gov/",
          source: "cisa_dotgov",
        },
      ],
      [AUTAUGA],
    );
    const summary = await recordExternalPages(
      db,
      fakeBucket().bucket,
      [
        {
          candidateId: 9,
          page: {
            status: 403,
            finalUrl: "https://autaugacountyal.gov/",
            contentType: "text/html",
            body: BLOCKED_HTML,
          },
        },
      ],
      "container",
      now,
    );
    expect(summary.verdicts).toEqual({ accepted: 1 });
  });

  it("ignores pages without an HTTP answer: a failure on our side says nothing about the site", async () => {
    const { db, prepared } = fakeDb([], [AUTAUGA]);
    const summary = await recordExternalPages(
      db,
      fakeBucket().bucket,
      [
        {
          candidateId: 7,
          page: {
            status: null,
            finalUrl: "x",
            contentType: null,
            body: null,
            networkError: "timeout",
          },
        },
      ],
      "container",
      now,
    );
    expect(summary.checked).toBe(0);
    expect(prepared).toHaveLength(0);
  });
});

describe("externalQueue", () => {
  it("asks only for unresolved governments' blocked or unreachable-from-Workers candidates", async () => {
    const { db, prepared } = fakeDb([], []);
    await externalQueue(db, 120, 10_000);
    const q = prepared[0]!;
    expect(q.sql).toContain("COALESCE(w.status, 'unresolved') <> 'found'");
    expect(q.sql).toContain(`'["blocked:%'`);
    expect(q.sql).toContain(`'["network:timeout"%'`);
    expect(q.sql).not.toContain("network:dns");
    expect(q.binds[0]).toBe(120);
    expect(q.binds[3]).toBe(500);
  });

  it("skips recent outside attempts and brings back outside-verified websites when due", async () => {
    const { db, prepared } = fakeDb([], []);
    await externalQueue(db, 0, 10, new Date("2026-10-09T00:00:00Z"));
    const q = prepared[0]!;
    expect(q.sql).toContain("f.status IN ('no_answer', 'blocked_by_robots')");
    expect(q.sql).toContain(`c.verdict = 'accepted' AND c.reasons LIKE '%"via:container"%'`);
    expect(q.binds.slice(1, 3)).toEqual(["2026-10-02T00:00:00.000Z", "2026-07-11T00:00:00.000Z"]);
  });
});

describe("how a check was done is recorded and respected", () => {
  it("reads the method from a check's reasons; older checks were the Worker's", () => {
    expect(checkMethod('["title_phrase","via:container"]')).toBe("container");
    expect(checkMethod(["accepted", "via:worker"])).toBe("worker");
    expect(checkMethod('["title_phrase"]')).toBe("worker");
    expect(checkMethod(null)).toBe("worker");
  });

  it("keeps a website verified from outside when the Worker cannot reach it", async () => {
    const { db, batch } = fakeDb(
      [
        {
          id: 7,
          government_id: "100001",
          url: "http://www.dallascounty.org/",
          source: "census",
          reasons: '["title_phrase","via:container"]',
          final_url: "http://www.dallascounty.org/",
        },
      ],
      [{ ...AUTAUGA, website_candidate_id: 7 }],
    );
    const fetchFn = (() => Promise.reject(new Error("timed out"))) as unknown as typeof fetch;
    const summary = await verifyWebsiteCandidates(db, fakeBucket().bucket, {
      limit: 1,
      candidateIds: [7],
      fetchImpl: fetchFn,
      sleep: noSleep,
      now,
    });
    expect(summary).toMatchObject({ kept: 1, websitesWithdrawn: 0 });
    const writes = batch();
    expect(writes.some((s) => s.sql.includes("website_url = NULL"))).toBe(false);
    // Its date stays that of the check that confirmed it; the next try is days away, not 90.
    const kept = writes.find((s) => s.sql.includes("SET verdict = 'accepted', reasons = ?"))!;
    expect(kept.binds[0]).toContain(
      `"${RETRY_AFTER}${new Date(now().getTime() + KEPT_RETRY_DAYS * 86_400_000).toISOString()}"`,
    );
    const run = writes.find((s) => s.sql.includes("INSERT INTO flow_runs"))!;
    expect(run.binds[4]).toBe("kept:verified_via_container");
  });

  it("re-checks a government's website at the address the last check landed on", async () => {
    const { db } = fakeDb(
      [
        {
          id: 7,
          government_id: "100001",
          url: "http://www.autaugaco.org",
          source: "census",
          final_url: "https://autaugaco.org/home",
          reasons: '["title_phrase"]',
        },
      ],
      [{ ...AUTAUGA, website_candidate_id: 7 }],
    );
    const seen: string[] = [];
    const fetchFn = ((url: string) => {
      seen.push(url);
      return Promise.resolve(response(OFFICIAL, url));
    }) as unknown as typeof fetch;
    await verifyWebsiteCandidates(db, fakeBucket().bucket, {
      limit: 1,
      candidateIds: [7],
      fetchImpl: noRobots(fetchFn),
      sleep: noSleep,
      now,
    });
    expect(seen[0]).toBe("https://autaugaco.org/home");
  });

  it("leaves outside-verified websites out of the Worker's scheduled re-checks", async () => {
    const { db, prepared } = fakeDb([], [AUTAUGA]);
    await verifyWebsiteCandidates(db, fakeBucket().bucket, { limit: 5, recheckStale: true, now });
    const stale = prepared.find((s) => s.sql.includes("ORDER BY verified_at"))!;
    expect(stale.sql).toContain(`reasons LIKE '%"via:worker"%'`);
  });

  it("logs an outside attempt with no answer without touching the verdict", async () => {
    const { db, batch } = fakeDb(
      [{ id: 7, government_id: "100001", url: "http://www.autaugaco.org", source: "census" }],
      [AUTAUGA],
    );
    const summary = await recordExternalPages(db, fakeBucket().bucket, [], "container", now, [7]);
    expect(summary).toMatchObject({ noAnswer: 1, checked: 0 });
    const writes = batch();
    expect(writes).toHaveLength(1);
    expect(writes[0]!.sql).toContain("'no_answer'");
    expect(writes[0]!.binds.slice(0, 4)).toEqual([
      WEBSITE_VERIFY_FLOW,
      "100001",
      "container",
      "http://www.autaugaco.org",
    ]);
  });
});

describe("a website is withdrawn only after a second failure, hours apart", () => {
  // 2026-12-15: 7 of 32 sites lost to one timeout in a re-check came back a day later.
  const site = [
    { id: 7, government_id: "100001", url: "http://www.autaugaco.org", source: "census" },
  ];
  const gov = [{ ...AUTAUGA, website_candidate_id: 7 }];
  const failWith = (message: string) =>
    (() => Promise.reject(new Error(message))) as unknown as typeof fetch;
  const run = (message: string, prior: { subject_id: string; note: string }[] = []) => {
    const { db, batch, prepared } = fakeDb(site, gov, [], prior);
    return verifyWebsiteCandidates(db, fakeBucket().bucket, {
      limit: 1,
      candidateIds: [7],
      fetchImpl: failWith(message),
      sleep: noSleep,
      now,
    }).then((summary) => ({ summary, writes: batch(), prepared }));
  };

  it("classifies which failures may be retried", () => {
    for (const r of ["network:timeout", "network:connection", "network:proxy_error"])
      expect(isTransientFailure(r)).toBe(true);
    for (const r of ["network:dns", "network:tls", "http_404", "http_520", undefined])
      expect(isTransientFailure(r)).toBe(false);
  });

  it("keeps the website on a first timeout and logs it for the second look", async () => {
    const { summary, writes } = await run("request timed out");
    expect(summary).toMatchObject({ kept: 1, websitesWithdrawn: 0 });
    expect(writes.some((s) => s.sql.includes("website_url = NULL"))).toBe(false);
    // The re-check falls due after the gap, not after the 90 days an accepted verdict waits.
    const due = writes.find((s) => s.sql.includes("SET verdict = 'accepted', reasons = ?"))!;
    expect(due.binds[0]).toContain(
      `"${RETRY_AFTER}${new Date(now().getTime() + RETRY_GAP_MS).toISOString()}"`,
    );
    const flow = writes.find((s) => s.sql.includes("INSERT INTO flow_runs"))!;
    expect(flow.binds[4]).toBe(DEFERRED_FAILURE);
  });

  it("withdraws on a timeout when an earlier one was logged hours ago", async () => {
    const { summary, writes, prepared } = await run("request timed out", [
      { subject_id: "100001", note: "http://www.autaugaco.org" },
    ]);
    expect(summary).toMatchObject({ kept: 0, websitesWithdrawn: 1 });
    expect(writes.some((s) => s.sql.includes("website_url = NULL"))).toBe(true);
    // The look-back is bounded: an earlier failure counts only between the gap and the window.
    const q = prepared.find(
      (s) => s.sql.includes("FROM flow_runs") && s.binds.includes(DEFERRED_FAILURE),
    )!;
    expect(q.binds).toContain(new Date(now().getTime() - RETRY_GAP_MS).toISOString());
    expect(q.binds).toContain(new Date(now().getTime() - RETRY_WINDOW_MS).toISOString());
  });

  it("counts only an earlier failure of the same address", async () => {
    const { summary } = await run("request timed out", [
      { subject_id: "100001", note: "http://other.example.org" },
    ]);
    expect(summary).toMatchObject({ kept: 1, websitesWithdrawn: 0 });
  });

  it("does not take the www twin of a current website that refuses a connection", async () => {
    const { db } = fakeDb(site, gov);
    const asked: string[] = [];
    const fetchImpl = ((url: string) => {
      asked.push(url);
      return url.includes("www.")
        ? Promise.reject(new Error("connection refused"))
        : Promise.resolve(response("<title>domain for sale</title>", url));
    }) as unknown as typeof fetch;
    const summary = await verifyWebsiteCandidates(db, fakeBucket().bucket, {
      limit: 1,
      candidateIds: [7],
      fetchImpl,
      sleep: noSleep,
      now,
    });
    expect(asked.every((u) => u.includes("www."))).toBe(true);
    expect(summary).toMatchObject({ kept: 1, websitesWithdrawn: 0 });
  });

  it("checks the current website as itself when a duplicate is claimed first", async () => {
    const twin = { id: 5, government_id: "100001", url: "http://autaugaco.org", source: "ai" };
    const current = { ...site[0]!, url: "https://autaugaco.org/" };
    const { db, batch } = fakeDb([twin, current], gov);
    const fetchImpl = ((url: string) =>
      url.includes("www.")
        ? Promise.resolve(response("<title>domain for sale</title>", url))
        : Promise.reject(new Error("connection refused"))) as unknown as typeof fetch;
    const summary = await verifyWebsiteCandidates(db, fakeBucket().bucket, {
      limit: 2,
      candidateIds: [5, 7],
      fetchImpl,
      sleep: noSleep,
      now,
    });
    expect(summary).toMatchObject({ kept: 1 });
    // The duplicate withdraws only itself (guarded by candidate_id); the website is untouched.
    const withdrawn = batch().filter((s) => s.sql.includes("website_url = NULL"));
    expect(withdrawn.map((s) => s.binds.at(-1))).toEqual([5]);
  });

  it("re-checks a website reached through its www twin's redirect the same way", async () => {
    const moved = {
      ...site[0]!,
      url: "https://autaugaco.org/",
      final_url: "https://autaugacountyal.com/",
    };
    const run = async (landing: string) => {
      const { db } = fakeDb([moved], gov);
      const fetchImpl = ((url: string) =>
        url.includes("www.")
          ? Promise.resolve(
              response(
                "<title>Autauga County, Alabama</title><nav>Commission Agendas Minutes Clerk</nav>",
                landing,
              ),
            )
          : Promise.reject(new Error("connection refused"))) as unknown as typeof fetch;
      return verifyWebsiteCandidates(db, fakeBucket().bucket, {
        limit: 1,
        candidateIds: [7],
        fetchImpl,
        sleep: noSleep,
        now,
      });
    };
    expect((await run("https://autaugacountyal.com/")).verdicts).toEqual({ accepted: 1 });
    expect(await run("https://parked.example.com/")).toMatchObject({
      kept: 1,
      websitesWithdrawn: 0,
    });
  });

  it("keeps an error-status homepage through one failed second look", async () => {
    const home = `<title>Autauga County, Alabama</title><nav>Commission Agendas Minutes Clerk</nav><a href="/government/">Government</a>`;
    const fetchImpl = ((url: string) =>
      Promise.resolve(
        response(
          url.endsWith("/government/") ? "" : home,
          url,
          url.endsWith("/government/") ? 503 : 404,
        ),
      )) as unknown as typeof fetch;
    const run404 = async (reasons: string) => {
      const { db } = fakeDb([{ ...site[0]!, reasons }], gov);
      return verifyWebsiteCandidates(db, fakeBucket().bucket, {
        limit: 1,
        candidateIds: [7],
        fetchImpl,
        sleep: noSleep,
        now,
      });
    };
    expect(await run404('["title_phrase","error_homepage:404","via:worker"]')).toMatchObject({
      kept: 1,
      websitesWithdrawn: 0,
    });
    expect(await run404('["title_phrase","via:worker"]')).toMatchObject({
      kept: 0,
      websitesWithdrawn: 1,
    });
  });

  it("withdraws at once on a failure that is not transient", async () => {
    const { summary } = await run("dns failure");
    expect(summary).toMatchObject({ kept: 0, websitesWithdrawn: 1 });
  });
});

describe("withdrawsWebsite", () => {
  const v = (
    verdict: "accepted" | "rejected" | "unreachable" | "inconclusive",
    ...reasons: string[]
  ) => withdrawsWebsite({ verdict, reasons });
  it("withdraws on a dead, rejected, off-site or re-read page that no longer shows it", () => {
    expect(v("unreachable", "http_404")).toBe(true);
    expect(v("rejected", "parked")).toBe(true);
    expect(v("inconclusive", "off_site:example.com", "blocked:http_403")).toBe(true);
    expect(v("inconclusive", "name_not_found", "title_names_other_government")).toBe(true);
    expect(v("inconclusive", "county_mismatch:Clay")).toBe(true);
  });
  it("keeps a website whose page could not be read", () => {
    expect(v("accepted")).toBe(false);
    expect(v("inconclusive", "blocked:http_403")).toBe(false);
    expect(v("inconclusive", "blocked:challenge_page")).toBe(false);
    expect(v("inconclusive", "blocked:cf_routing")).toBe(false);
    expect(v("inconclusive", "empty_page")).toBe(false);
    expect(v("inconclusive", "not_html:application/pdf")).toBe(false);
  });
});
