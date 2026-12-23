import { describe, it, expect } from "vitest";
import { assessHomepage, type GovernmentIdentity } from "../website-assess.js";
import { fetchCandidate, readErrorHomepage } from "../website-verify.js";
import { getterFor, noRobots } from "./polite-test.js";

type Answer = string | { status: number; body: string } | Error;
/** A fetch over a fixed map; anything else is a refused connection. Records what was asked. */
function site(answers: Record<string, Answer>) {
  const asked: string[] = [];
  const fetchFn = ((input: string) => {
    asked.push(input);
    const a = answers[input] ?? new Error("connection refused");
    if (a instanceof Error) return Promise.reject(a);
    const { status, body } = typeof a === "string" ? { status: 200, body: a } : a;
    const res = new Response(body, { status, headers: { "content-type": "text/html" } });
    Object.defineProperty(res, "url", { value: input });
    return Promise.resolve(res);
  }) as unknown as typeof fetch;
  return { fetchFn, asked };
}

describe("fetchCandidate: the www twin of a host that refuses the connection", () => {
  it("tries www. after both schemes fail (lexingtonva.gov loops, www.lexingtonva.gov answers)", async () => {
    const { fetchFn, asked } = site({
      "https://lexingtonva.gov/": new Error("Too many redirects"),
      "https://www.lexingtonva.gov/": "<title>Lexington, VA | Home</title>",
    });
    const page = await fetchCandidate(getterFor(noRobots(fetchFn)), "https://lexingtonva.gov/");
    expect(page).toMatchObject({ status: 200, finalUrl: "https://www.lexingtonva.gov/" });
    expect(asked).toEqual([
      "https://lexingtonva.gov/",
      "http://lexingtonva.gov/",
      "https://www.lexingtonva.gov/",
    ]);
  });
  it("drops www. the same way, and after a certificate error", async () => {
    const { fetchFn } = site({
      "https://www.x.gov/": { status: 526, body: "" },
      "http://www.x.gov/": { status: 526, body: "" },
      "https://x.gov/": "<title>ok</title>",
    });
    expect(await fetchCandidate(getterFor(noRobots(fetchFn)), "https://www.x.gov/")).toMatchObject({
      status: 200,
      finalUrl: "https://x.gov/",
    });
  });
  it("keeps the first failure when the twin is no better, and never waits on a timeout twice over", async () => {
    const none = site({ "https://x.gov/": new Error("TLS handshake failed") });
    expect(await fetchCandidate(getterFor(noRobots(none.fetchFn)), "https://x.gov/")).toMatchObject(
      {
        status: null,
        networkError: "tls",
      },
    );
    const broken = site({
      "https://x.gov/": new Error("connection refused"),
      "https://www.x.gov/": { status: 404, body: "<title>404</title>" },
    });
    expect(
      await fetchCandidate(getterFor(noRobots(broken.fetchFn)), "https://x.gov/"),
    ).toMatchObject({
      status: null,
      networkError: "connection",
    });
    const slow = site({ "https://x.gov/": new Error("timeout") });
    await fetchCandidate(getterFor(noRobots(slow.fetchFn)), "https://x.gov/");
    expect(slow.asked).not.toContain("https://www.x.gov/");
  });
});

describe("fetchCandidate: wwwTwin off", () => {
  it("stays on the candidate's own host after a connection failure", async () => {
    const { fetchFn, asked } = site({ "https://www.x.gov/": "<title>Parked</title>" });
    const page = await fetchCandidate(getterFor(noRobots(fetchFn)), "https://x.gov/", {
      wwwTwin: false,
    });
    expect(page).toMatchObject({ status: null, networkError: "connection" });
    expect(asked).toEqual(["https://x.gov/", "http://x.gov/"]);
  });
});

const NORWOOD: GovernmentIdentity = {
  name: "VILLAGE OF NORWOOD",
  gov_type: "municipal",
  state: "NY",
};
const HOME = `<title>Village of Norwood, NY</title><nav><a href="/government/">Government</a>
  <a>Mayor</a><a>Village Clerk</a><a>Agendas</a><a>Minutes</a><a>Zoning</a></nav>
  <p>Welcome to the Village of Norwood, New York.</p>`;
const INNER = `<title>Government</title><p>The Village of Norwood board of trustees, the village
  clerk and the zoning board. Meeting minutes and permits.</p>`;
const ROOT = "https://norwoodny.org/";

describe("readErrorHomepage: a working homepage sent with an error status", () => {
  const run = async (
    over: Record<string, Answer> = {},
    url = ROOT,
    home: { status: number; body: string } = { status: 500, body: HOME },
  ) => {
    const { fetchFn, asked } = site({
      [url]: home,
      "https://norwoodny.org/robots.txt": { status: 404, body: "" },
      "https://norwoodny.org/government/": INNER,
      ...over,
    });
    const page = await fetchCandidate(getterFor(noRobots(fetchFn)), url);
    const before = assessHomepage(NORWOOD, page);
    const { assessment: after } = await readErrorHomepage(
      getterFor(fetchFn),
      NORWOOD,
      page,
      before,
    );
    return { before, after, asked };
  };

  it("accepts it when a page it links to answers normally and names the government", async () => {
    const { before, after } = await run();
    expect(before).toMatchObject({ verdict: "unreachable", reasons: ["http_500"] });
    expect(after.verdict).toBe("accepted");
    expect(after.reasons).toContain("error_homepage:500");
    expect(after.reasons).toContain("linked_page:/government/");
    // Every page of the site carries the 500 (Norwood NY): the inner page has its own title.
    const all = await run({ "https://norwoodny.org/government/": { status: 500, body: INNER } });
    expect(all.after.verdict).toBe("accepted");
    const missing = await run({}, ROOT, { status: 404, body: HOME });
    expect(missing.after.verdict).toBe("accepted");
  });
  it.each<[string, Record<string, Answer>]>([
    [
      "the linked page is the same error template",
      { "https://norwoodny.org/government/": { status: 500, body: HOME } },
    ],
    [
      "the linked page is about something else",
      { "https://norwoodny.org/government/": "<title>Shop</title><p>Buy</p>" },
    ],
    [
      "robots.txt refuses it",
      { "https://norwoodny.org/robots.txt": "User-agent: *\nDisallow: /government/" },
    ],
  ])("stays unreachable when %s", async (_why, over) => {
    const { before, after } = await run(over);
    expect(after).toBe(before);
  });
  it("does not take a 404 inside a site whose homepage is a 404", async () => {
    const { before, after } = await run(
      { "https://norwoodny.org/government/": { status: 404, body: INNER } },
      ROOT,
      { status: 404, body: HOME },
    );
    expect(after).toBe(before);
  });
  it("leaves real error pages, deep pages and other statuses alone, without fetching", async () => {
    const cases: [string, { status: number; body: string }][] = [
      [ROOT, { status: 404, body: "<title>Page not found - Village of Norwood</title>" + HOME }],
      [
        ROOT,
        {
          status: 404,
          body: `<title>Crypto Casinos</title>${HOME.replace(/<title>.*?<\/title>/, "")}`,
        },
      ],
      [
        ROOT,
        { status: 404, body: `<title>Home</title>${HOME.replace(/<title>.*?<\/title>/, "")}` },
      ],
      ["https://norwoodny.org/old/page.html", { status: 404, body: HOME }],
      [ROOT, { status: 502, body: HOME }],
      [ROOT, { status: 410, body: HOME }],
    ];
    for (const [url, home] of cases) {
      const { before, after, asked } = await run({}, url, home);
      expect(after, JSON.stringify(home).slice(0, 80)).toBe(before);
      expect(asked).toEqual([url]);
    }
  });
});
