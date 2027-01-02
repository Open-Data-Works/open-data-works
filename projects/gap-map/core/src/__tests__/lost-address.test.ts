// An old address someone else took over still names the town, so the website rules accept it. It
// goes only when its page offers no way to reach a government, shows a clear trace of the new
// owner, and a .gov takes over in the same write. Synthetic town and pages.
import { describe, expect, it } from "vitest";
import { LOST_ADDRESS, LOST_BLOG_PAGES_MIN, lostAddressTraces } from "../lost-address.js";
import { recordExternalPages, verifyWebsiteCandidates } from "../website-verify.js";
import { migratedD1, seedGovernments } from "./sqlite-d1.js";

const OLD = "https://www.oakmere.org/";
const GOV = "https://www.oakmere.gov/";
const page = (body: string, title = "Town of Oakmere, Indiana") =>
  `<html><head><title>${title}</title></head><body><nav><a href="/history">History</a>
   <a href="/people">People</a></nav><p>The Town of Oakmere, Indiana, lies between two rivers. Its
   council, clerk and agendas are part of everyday life here. The mill closed long ago, and the
   people who stayed have opened small shops along the old main street since then.</p>${body}</body></html>`;
const LOST = page(`<p>News from the European gambling market</p>`);
const EMPTY = "<html></html>";
const traces = (html: string, url = OLD) => lostAddressTraces(html, url);
const blog = (n: number) =>
  Array.from({ length: n }, (_, i) => `<a href="/category/topic-${i}/">Topic ${i}</a>`).join("");

describe("the traces of a lost address", () => {
  it("are drug names, the betting trade's wording, a link to such a shop, or a content blog", () => {
    expect(traces(LOST)).toEqual(["gambling market"]);
    expect(traces(page(`<p>Sildenafil, compared with Viagra</p>`))).toEqual([
      "sildenafil",
      "viagra",
    ]);
    for (const host of ["play-apk.example", "best-online-casino.example", "togel88.example"])
      expect(traces(page(`<a href="https://${host}/pay">.</a>`)), host).toEqual([host]);
    expect(traces(page(blog(LOST_BLOG_PAGES_MIN)))).toEqual([`blog_pages:${LOST_BLOG_PAGES_MIN}`]);
  });
  it("are none on a small town's own page, whatever single word it uses", () => {
    for (const body of [
      "",
      "<p>The clerk, Judi, is in on Mondays</p>",
      "<p>Charitable gambling permit</p>",
      "<p>Consumer notice: beware of payday loans</p>",
      "<p>Funeral escorts by the police</p>",
      "<p>The historic Casino building is open</p>",
      "<p>The health office warns about counterfeit Viagra</p>",
      `<a href="https://webspecialists.example/">Site by</a>`,
      `<a href="https://riverbendcasino.example/">Stay a night</a>`,
      `<a href="https://alphabet.example/">Preschool</a>`,
      blog(LOST_BLOG_PAGES_MIN - 1),
    ])
      expect(traces(page(body)), body).toEqual([]);
    expect(traces("")).toEqual([]);
    expect(traces(LOST, "not a url")).toEqual([]);
  });
  it("do not count on an address nobody can buy", () => {
    for (const url of [GOV, "https://www.oakmere.in.us/", "https://oakmere.gov:8443/a"])
      expect(traces(LOST, url), url).toEqual([]);
    expect(traces(LOST, "https://oakmere.us/")).not.toEqual([]);
    expect(traces(LOST, "https://oakmere.gov.example/")).not.toEqual([]);
  });
  it("do not count on a page that offers a way to reach the government", () => {
    const mailto = [..."mailto:clerk@oakmere.example"].map((c) => `&#${c.charCodeAt(0)};`).join("");
    for (const contact of [
      "<p>Call (317) 555-0142</p>",
      "<p>Call 317&nbsp;555&#8211;0142</p>",
      "<p>Call 317&#8209;555&#8209;0142</p>",
      "<p>Call 3175550142</p>",
      "<p>Town hall 555-0142</p>",
      `<a href="tel:+13175550142">Call</a>`,
      `<script type="application/ld+json">{"telephone": "3175550142"}</script>`,
      "<p>clerk@oakmere.example</p>",
      `<a href="${mailto}">Write</a>`,
      `<a href="/cdn-cgi/l/email-protection#ab">Write</a>`,
      `<script>x="<!--"</script><a href="mailto:clerk@oakmere.example">Write</a>`,
      "<p>P.O. box 12</p>",
      "<p>Post Office Box 12</p>",
      "<p>Oakmere, IN 46001</p>",
      "<p>OAKMERE, INDIANA 46001-1234</p>",
      "<p>Town hall: 12 North Main Street</p>",
      `<a href="https://www.in.gov/">State</a>`,
      `<a href="https://co.elm.in.us/">County</a>`,
      `<a href="https://library.municode.com/in/oakmere">Code</a>`,
    ])
      expect(traces(LOST.replace("</body>", `${contact}</body>`)), contact).toEqual([]);
    for (const number of ["win up to 50000 coins", "trusted by 10000 men"])
      expect(traces(LOST.replace("</body>", `<p>${number}</p></body>`)), number).not.toEqual([]);
    // A picture's name for sharp screens is no mailbox, a number in a script no phone.
    for (const not of [`<img src="logo@2x.png">`, `<script>t("317-555-0142")</script>`])
      expect(traces(LOST.replace("</body>", `${not}</body>`)), not).toEqual(["gambling market"]);
  });
  it("are not read from scripts, styles or comments", () => {
    const hidden = `<script>a="online casino"</script><style>.slot-gacor{}</style><!-- togel -->`;
    expect(traces(page(hidden))).toEqual([]);
  });
  it("are found in a moment on a page made of one endless run", () => {
    for (const run of ["a", "1", "href= ", "a@", "a@a.", "12 Ab ", '<a href="', "&#1", " "]) {
      const started = performance.now();
      traces(LOST.replace("</body>", run.repeat(Math.ceil(200_000 / run.length))));
      expect(performance.now() - started, run).toBeLessThan(2_000);
    }
  });
});

interface Setup {
  govAt?: string;
  govVerdict?: string;
  govUrl?: string;
  govFinal?: string;
  /** Pages stored before, oldest first; the candidate points at the last. */
  stored?: string[];
  status?: number;
  at?: string;
  source?: string;
  extra?: string;
}
/** The town shown at its old address, with a .gov beside it. */
async function town(o: Setup = {}) {
  const at = o.at ?? OLD;
  const { db, sqlite } = await migratedD1();
  seedGovernments(sqlite, [{ id: "1", name: "TOWN OF OAKMERE" }]);
  const objects = new Map<string, { body: string; uploaded: Date }>();
  const key = (i: number) => `evidence/website_candidates/1/old${i}.html`;
  (o.stored ?? []).forEach((body, i) =>
    objects.set(key(i), { body, uploaded: new Date(Date.UTC(2026, 9, 1 + i)) }),
  );
  const add = (id: number, url: string, final: string, verdict: string, when: string) =>
    sqlite
      .prepare(
        `INSERT INTO website_candidates (id, government_id, url, source, found_at, verdict, final_url,
                                         verified_at, reasons, evidence_r2_key)
         VALUES (?, '1', ?, 'census', '2026-10-01', ?, ?, ?, '["title_phrase","via:worker"]', ?)`,
      )
      .all(
        id,
        url,
        verdict,
        final,
        when,
        id === 1 && o.stored?.length ? key(o.stored.length - 1) : null,
      );
  add(1, at, at, "accepted", "2026-12-20T00:00:00Z");
  const govUrl = o.govUrl ?? GOV;
  add(
    2,
    govUrl,
    o.govFinal ?? govUrl,
    o.govVerdict ?? "accepted",
    o.govAt ?? "2026-12-24T00:00:00Z",
  );
  sqlite
    .prepare(
      `INSERT INTO government_websites (government_id, website_url, status, candidate_id, updated_at)
       VALUES ('1', ?, 'found', 1, '2026-10-08')`,
    )
    .all(at);
  if (o.extra) sqlite.exec(o.extra);
  // A bucket that keeps what a check stores, as the live one does.
  const bucket = {
    put: (k: string, body: string) => {
      objects.set(k, { body, uploaded: new Date("2026-12-24T12:00:00Z") });
      return Promise.resolve(null);
    },
    list: ({ prefix }: { prefix: string }) =>
      Promise.resolve({
        objects: [...objects]
          .filter(([k]) => k.startsWith(prefix))
          .map(([k, v]) => ({ key: k, ...v })),
      }),
    get: (k: string) => {
      const found = objects.get(k);
      return Promise.resolve(found ? { text: () => Promise.resolve(found.body) } : null);
    },
  } as unknown as R2Bucket;
  const asked: string[] = [];
  const now = () => new Date("2026-12-24T12:00:00Z");
  const state = () => {
    const [row] = sqlite
      .prepare("SELECT verdict, reasons FROM website_candidates WHERE id = 1")
      .all();
    const [site] = sqlite.prepare("SELECT website_url, status FROM government_websites").all();
    return {
      verdict: row!["verdict"],
      reasons: JSON.parse(row!["reasons"] as string) as string[],
      site: site!["website_url"],
      status: site!["status"],
    };
  };
  /** Checks these candidates in one run; `others` is what further addresses serve. */
  const check = async (served: string, ids = [1], others: Record<string, string> = {}) => {
    const fetchImpl = ((url: string) => {
      asked.push(url);
      const body = url === at ? served : others[url];
      const res = new Response(body ?? "", {
        status: body === undefined ? 404 : (o.status ?? 200),
        headers: { "content-type": "text/html" },
      });
      Object.defineProperty(res, "url", { value: url });
      return Promise.resolve(res);
    }) as unknown as typeof fetch;
    const sleep = () => Promise.resolve();
    await verifyWebsiteCandidates(db, bucket, {
      limit: ids.length,
      candidateIds: ids,
      fetchImpl,
      sleep,
      now,
    });
    return state();
  };
  return { db, sqlite, bucket, state, check, now, asked };
}
const recheck = async (served: string, o: Setup = {}) => (await town(o)).check(served);
const KEPT = { site: OLD, status: "found" };

describe("a re-check of a lost address", () => {
  it("turns it down, says why, and the .gov becomes the website at once", async () => {
    const r = await recheck(LOST);
    expect(r).toMatchObject({ verdict: "rejected", site: GOV, status: "found" });
    expect(r.reasons.slice(0, 2)).toEqual([LOST_ADDRESS, "lost_trace:gambling market"]);
  });
  it("keeps the town's own page, bare as it may be", async () => {
    expect(await recheck(page(""))).toMatchObject({ verdict: "accepted", ...KEPT });
  });
  it("keeps it without a .gov that takes over in the same write", async () => {
    const cases: Setup[] = [
      { govVerdict: "rejected" },
      { govVerdict: "inconclusive" },
      // Accepted under older rules: it would first be checked again, and leave no website.
      { govAt: "2026-10-08T00:00:00Z" },
      // Another spelling of a .gov an audit turned down.
      {
        extra: `INSERT INTO website_candidates (id, government_id, url, source, found_at, verdict, reasons)
                VALUES (3, '1', 'https://oakmere.gov/', 'census', '2026-10-01', 'rejected', '["audit:hijacked"]')`,
      },
      // The .gov is known only through the old address itself.
      { govUrl: "http://oakmere.org/", govFinal: GOV },
    ];
    for (const o of cases)
      expect(await recheck(LOST, o), JSON.stringify(o)).toMatchObject({
        verdict: "accepted",
        ...KEPT,
      });
  });
  it("writes nothing when another run claims the .gov in between", async () => {
    const t = await town();
    const { db, sqlite } = t;
    // Just before the results are written, after the plan was made.
    const batch = db.batch.bind(db);
    db.batch = (stmts: D1PreparedStatement[]) => {
      sqlite.exec("UPDATE website_candidates SET verdict = 'checking' WHERE id = 2");
      return batch(stmts);
    };
    const r = await t.check(LOST);
    expect(r).toMatchObject(KEPT);
    expect(r.verdict).not.toBe("rejected");
    expect(
      sqlite
        .prepare(
          "SELECT 1 FROM flow_runs WHERE detail LIKE '%lost_address%' OR status = 'withdrawn'",
        )
        .all(),
    ).toEqual([]);
  });
  it("is not undone by another listing of the same site in the same run", async () => {
    const second = `INSERT INTO website_candidates (id, government_id, url, source, found_at, verdict, final_url, verified_at, reasons)
      VALUES (3, '1', '${OLD}home', 'directory', '2026-10-01', 'accepted', '${OLD}home', '2026-12-20', '["title_phrase","via:worker"]')`;
    for (const home of [LOST, page("")]) {
      const t = await town({ extra: second });
      expect(await t.check(LOST, [1, 3], { [`${OLD}home`]: home })).toMatchObject({ site: GOV });
    }
  });
  it("goes when the .gov is checked in the same run, if that one stands", async () => {
    const good = await town();
    expect(await good.check(LOST, [1, 2], { [GOV]: page("") })).toMatchObject({
      verdict: "rejected",
      site: GOV,
      status: "found",
    });
    const parked = await town();
    const sale = "<title>Domain for sale</title>";
    expect(await parked.check(LOST, [1, 2], { [GOV]: sale })).toMatchObject(KEPT);
  });
  it("waits when the .gov beside it was not asked in this run", async () => {
    // Refused us days ago and remembered: the registry's row stays accepted without a request.
    const refusal = `INSERT INTO flow_runs (flow, subject_id, status, method, failure_reason, note, detail, ran_at)
      VALUES ('website_verify', '1', 'inconclusive', 'worker', 'blocked:http_403', '${GOV}',
              '{"candidate_id":2,"http_status":403,"final_url":"${GOV}","reasons":["blocked:http_403"]}', '2026-12-24T00:00:00.000Z')`;
    const t = await town({
      govVerdict: "inconclusive",
      extra: `UPDATE website_candidates SET reasons = '["blocked:http_403","via:worker"]' WHERE id = 2;
        INSERT INTO website_candidates (id, government_id, url, source, found_at, verdict, final_url, verified_at, reasons)
        VALUES (3, '1', 'https://oakmere.gov/', 'cisa_dotgov', '2026-10-01', 'accepted', 'https://oakmere.gov/', '2026-12-24T00:00:00Z', '["registry_owner","via:worker"]');
        ${refusal}`,
    });
    const r = await t.check(LOST, [1, 2, 3]);
    expect(r).toMatchObject({ verdict: "accepted", ...KEPT });
    expect(t.asked.filter((u) => u.includes("oakmere.gov"))).toEqual([]);
  });
  it("waits when a third address is accepted in the same run", async () => {
    const third = "https://www.townofoakmere.com/";
    for (const id of [3, 0]) {
      const t = await town({
        extra: `INSERT INTO website_candidates (id, government_id, url, source, found_at, verdict, reasons)
                VALUES (${id}, '1', '${third}', 'census', '2026-10-01', 'pending', '["via:worker"]')`,
      });
      const r = await t.check(LOST, [1, 2, id], { [GOV]: page(""), [third]: page("") });
      expect(r).toMatchObject({ verdict: "accepted", ...KEPT });
    }
  });
  it("is still there to fall back on when the .gov shown goes in the same run", async () => {
    const t = await town({
      extra: `UPDATE government_websites SET candidate_id = 2, website_url = '${GOV}'`,
    });
    const r = await t.check(LOST, [1, 2], { [GOV]: "<title>Domain for sale</title>" });
    expect(r).toMatchObject({ verdict: "accepted", ...KEPT });
  });
  it("stays down once the .gov is the website", async () => {
    const t = await town();
    await t.check(LOST);
    expect(await t.check(LOST)).toMatchObject({ verdict: "rejected", site: GOV });
  });
  it("never counts a page it could not read", async () => {
    const wall = "<title>Just a moment...</title>online casino";
    const r = await recheck(wall, { status: 403, stored: [LOST] });
    expect(r.reasons).not.toContain(LOST_ADDRESS);
    expect(r).toMatchObject(KEPT);
  });
  it("counts an empty front page when the last page stored before it was a lost one", async () => {
    for (const stored of [[LOST], [page(""), LOST]]) {
      const r = await recheck(EMPTY, { stored });
      expect(r).toMatchObject({ verdict: "rejected", site: GOV });
      expect(r.reasons.slice(0, 2)).toEqual([LOST_ADDRESS, "lost_trace:empty_now"]);
    }
    for (const stored of [[], [page("")], [LOST, page("")]]) {
      const r = await recheck(EMPTY, { stored });
      expect(r, `${stored.length} stored`).toMatchObject(KEPT);
      expect(r.reasons).toContain("empty_page");
    }
  });
  it("looks past an earlier empty page of ours", async () => {
    expect(await recheck(EMPTY, { stored: [LOST, `${EMPTY} `] })).toMatchObject({ site: GOV });
    expect(await recheck(EMPTY, { stored: [page(""), `${EMPTY} `] })).toMatchObject(KEPT);
  });
  it("keeps it when the same report from outside turns the .gov down too", async () => {
    const report = async (gov: string) => {
      const t = await town({
        extra: `UPDATE website_candidates SET reasons = '["title_phrase","via:container"]'`,
      });
      const at = (candidateId: number, finalUrl: string, body: string) => ({
        candidateId,
        page: { status: 200, finalUrl, contentType: "text/html", body },
      });
      const pages = [at(1, OLD, LOST), at(2, GOV, gov)];
      await recordExternalPages(t.db, t.bucket, pages, "container", t.now);
      return t.state();
    };
    expect(await report("<title>Domain for sale</title>")).toMatchObject(KEPT);
    expect(await report(page(""))).toMatchObject({ site: GOV, status: "found" });
  });
});
