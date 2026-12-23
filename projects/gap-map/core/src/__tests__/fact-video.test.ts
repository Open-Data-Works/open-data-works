import { describe, expect, it } from "vitest";
import { DATASET_LINK_PLACEHOLDER, type Fact } from "../fact-finder.js";
import {
  appendToReviewQueue,
  emptyReviewQueue,
  markReviewQueue,
  recordPosted,
  readReviewQueue,
  reviewPageHtml,
  reviewQueueUsedIds,
  escapeHtml,
  type ReviewQueue,
  seriesOf,
  factFrameHtml,
  factManifestMarkdown,
  speakable,
  stateTileMapSvg,
} from "../fact-video.js";

const fact: Fact = {
  id: "finance_debt_per_resident:1",
  kind: "finance_debt_per_resident",
  key: "1",
  subject: "Town of <Script> & Sons",
  state: "GA",
  value: 18000,
  unit: "dollars",
  headline: "$18,000 of long-term debt per resident",
  narration: ["First sentence costs $5 and 10% more.", "Second sentence."],
  bars: [
    { label: "Town A", value: 18000, display: "$18,000", highlight: true },
    { label: "Town B", value: 9000, display: "$9,000", highlight: false },
  ],
  bars_title: "Debt per resident",
  map_states: ["GA"],
  caveat: "Census unit figures.",
  source_label: "U.S. Census Bureau",
  source_line: "Source: U.S. Census Bureau (census.gov), retrieved 2026-12-03",
  dataset_link: DATASET_LINK_PLACEHOLDER,
  sql: "SELECT 1",
  params: [25000],
  snapshot_ids: [10],
  sources: [
    {
      snapshot_id: 10,
      source: "census_finance_2024",
      source_url: "https://example.test/fin.zip",
      r2_key: "sources/census_finance_2024/2026-12-03/fin.zip",
      fetched_at: "2026-12-03T00:00:00Z",
    },
  ],
  shape: "ranking",
  table: "src_census_finance",
  population: 500_000,
  surprise: 0.3,
  specificity: 0.6,
  place_ids: ["1"],
};

describe("frames", () => {
  it("escapes text taken from the data", () => {
    expect(escapeHtml(`<a href="x">&'`)).toBe("&lt;a href=&quot;x&quot;&gt;&amp;&#39;");
    const html = factFrameHtml(fact, "caption <b>");
    expect(html).not.toContain("<Script>");
    expect(html).toContain("Town of &lt;Script&gt; &amp; Sons");
    expect(html).toContain("caption &lt;b&gt;");
  });

  it("shows the source on every frame and the dataset link and caveat on the end card", () => {
    const sentence = factFrameHtml(fact, "First sentence.", { date: "2026-12-05" });
    expect(sentence).toContain(fact.source_line);
    expect(sentence).toContain("2026-12-05");
    expect(sentence).not.toContain(DATASET_LINK_PLACEHOLDER);
    const end = factFrameHtml(fact, "", { end: true });
    expect(end).toContain(fact.source_line);
    expect(end).toContain(DATASET_LINK_PLACEHOLDER);
    expect(end).toContain(fact.caveat);
  });

  it("lights only the fact's states on the map and draws a bar per value", () => {
    const svg = stateTileMapSvg(["GA", "TX"]);
    expect(svg.match(/#f59e0b/g)).toHaveLength(2);
    expect(svg.match(/<rect /g)).toHaveLength(51);
    const html = factFrameHtml(fact, "x");
    expect(html.match(/class="bar( hi)?"/g)).toHaveLength(2);
    expect(factFrameHtml({ ...fact, bars: [], map_states: [] }, "x")).not.toMatch(
      /<svg|class="bars"/,
    );
  });
});

describe("speakable", () => {
  it("drops symbols the synthesizer would spell out", () => {
    expect(speakable(" $5 and 10% \n more “quoted” ")).toBe("5 dollars and 10 percent more quoted");
    expect(speakable("approve $50,000 and $2.5 million")).toBe(
      "approve 50,000 dollars and 2.5 million dollars",
    );
  });
});

describe("manifest", () => {
  it("lists every video with its SQL, parameters, sources and a hand check", () => {
    const md = factManifestMarkdown(
      [
        {
          n: "01",
          fact,
          video: "01.mp4",
          seconds: 44.2,
          hand_check: { verdict: "pending", note: "" },
        },
      ],
      "2026-12-05",
    );
    expect(md).toContain("Nothing here has been posted");
    expect(md).toContain("01.mp4` (44.2 s)");
    expect(md).toContain("```sql\nSELECT 1\n```");
    expect(md).toContain("Parameters: [25000]");
    expect(md).toContain("snapshot 10 (census_finance_2024) https://example.test/fin.zip");
    expect(md).toContain("Hand check: **pending**");
  });
});

describe("review page queue", () => {
  it("records a posting a person reports, and says when none is recorded", () => {
    const q = appendToReviewQueue(
      emptyReviewQueue(),
      [entry("a:1"), entry("b:1")],
      {},
      "2026-12-05",
    );
    expect(reviewPageHtml(q)).toContain("No posting is recorded.");
    const p = recordPosted(q, { "a:1": { date: "2026-12-20", where: "Tube <x>" } });
    const html = reviewPageHtml(p);
    expect(html).toContain("1 recorded as posted.");
    expect(html).toContain("posted on 2026-12-20: Tube &lt;x&gt;");
    expect(html.match(/<span>no posting recorded/g)).toHaveLength(1);
    expect(readReviewQueue(html)).toEqual(p);
    const bad = (id: string, date: string, where: string) => () =>
      recordPosted(q, { [id]: { date, where } });
    expect(bad("z:1", "2026-12-20", "x")).toThrow(/not on the review page/);
    expect(bad("a:1", "Dec 20", "x")).toThrow(/YYYY-MM-DD/);
    expect(bad("a:1", "2026-13-40", "x")).toThrow(/YYYY-MM-DD/);
    expect(bad("a:1", "2026-12-20", "")).toThrow(/needs where/);
  });

  it("marks a video without removing it, and refuses unknown facts, marks and empty reasons", () => {
    const q = appendToReviewQueue(
      emptyReviewQueue(),
      [entry("a:1"), entry("b:1"), entry("c:1")],
      {},
      "2026-12-05",
    );
    const m = markReviewQueue(
      q,
      {
        "a:1": { status: "do_not_post", why: "Old <count>." },
        "b:1": { status: "note", why: "n" },
      },
      "2026-12-23",
    );
    const html = reviewPageHtml(m);
    expect(reviewQueueUsedIds(m)).toEqual(["a:1", "b:1", "c:1"]);
    expect(html).toContain("<b>Do not post</b> Old &lt;count&gt;.");
    expect(html).toContain("2 fact videos ready for review, 1 held back");
    expect(html).toContain(
      "<b>3 of 3</b><span>passed the first hand check; 1 later held back</span>",
    );
    expect(html).not.toContain("every number was checked by hand");
    expect(readReviewQueue(html)).toEqual(m);
    expect(reviewPageHtml(q)).toContain("3 fact videos ready for review</h1>");
    const bad = (id: string, status: string, why: string) => () =>
      markReviewQueue(q, { [id]: { status, why } }, "2026-12-23");
    expect(bad("z:1", "wait", "x")).toThrow(/not on the review page/);
    expect(bad("a:1", "delete", "x")).toThrow(/Valid: do_not_post, wait, note/);
    expect(bad("a:1", "wait", " ")).toThrow(/needs a why/);
  });

  const entry = (id: string, verdict: "pass" | "fail" = "pass") => ({
    n: "01",
    fact: { ...fact, id, headline: `Headline </script><b>${id}</b>` },
    video: `${id}.mp4`,
    seconds: 40,
    hand_check: { verdict, note: "checked against the source" },
  });

  it("round-trips through the page: the queue is embedded as JSON a session can read back", () => {
    const queue = appendToReviewQueue(
      emptyReviewQueue(),
      [entry("a:1")],
      {
        "a:1.mp4": "/_blob/0123456789abcdef0123456789abcdef",
      },
      "2026-12-05",
    );
    const html = reviewPageHtml(queue);
    expect(readReviewQueue(html)).toEqual(queue);
    // Data never closes the script or becomes markup.
    expect(html).not.toContain("</script><b>");
    expect(html).toContain("&lt;/script&gt;&lt;b&gt;a:1&lt;/b&gt;");
    expect(html).toContain('src="/_blob/0123456789abcdef0123456789abcdef"');
  });

  it("shows only passed, new facts, numbering after the last video", () => {
    let q = appendToReviewQueue(emptyReviewQueue(), [entry("a:1"), entry("b:1")], {}, "2026-12-05");
    q = appendToReviewQueue(q, [entry("c:1"), entry("d:1", "fail")], {}, "2026-12-06");
    expect(q.videos.map((v) => [v.n, v.fact.id, v.added])).toEqual([
      ["01", "a:1", "2026-12-05"],
      ["02", "b:1", "2026-12-05"],
      ["03", "c:1", "2026-12-06"],
    ]);
    // d:1 failed its hand check: not shown, but used so it is not picked again.
    expect(reviewQueueUsedIds(q)).toEqual(["a:1", "b:1", "c:1", "d:1"]);
    expect(() => appendToReviewQueue(q, [entry("b:1")], {}, "2026-12-07")).toThrow(/already/);
  });

  it("records failed hand checks as skipped, so a later day does not pick and check them again", () => {
    const q = appendToReviewQueue(
      emptyReviewQueue(),
      [entry("a:1"), entry("b:1", "fail")],
      {},
      "2026-12-05",
    );
    expect(q.videos.map((v) => v.fact.id)).toEqual(["a:1"]);
    expect(q.skipped).toEqual([
      { id: "b:1", added: "2026-12-05", note: "checked against the source" },
    ]);
    expect(reviewQueueUsedIds(q)).toEqual(["a:1", "b:1"]);
    // A page from before the skipped list still reads.
    const old = reviewPageHtml({ version: 1, videos: [] } as unknown as ReviewQueue);
    expect(reviewQueueUsedIds(readReviewQueue(old) ?? emptyReviewQueue())).toEqual([]);
  });

  it("a malformed source URL does not break the page", () => {
    const bad = {
      ...entry("a:1"),
      fact: { ...fact, sources: [{ ...fact.sources[0]!, source_url: "https://" }] },
    };
    const q = appendToReviewQueue(emptyReviewQueue(), [bad], {}, "2026-12-05");
    expect(() => reviewPageHtml(q)).not.toThrow();
  });

  it("keeps saved videos as v1 and adds new ones to a v2 section shown first", () => {
    // A page saved before series existed: its entries carry no series and read as v1.
    const old = appendToReviewQueue(emptyReviewQueue(), [entry("a:1")], {}, "2026-12-05", "v1");
    const legacy = {
      ...old,
      videos: old.videos.map(({ series: _s, ...v }) => v),
    } as ReviewQueue;
    expect(seriesOf(legacy.videos[0]!)).toBe("v1");
    const q = appendToReviewQueue(legacy, [entry("b:1")], {}, "2026-12-05");
    expect(q.videos.map((v) => [v.n, seriesOf(v)])).toEqual([
      ["01", "v1"],
      ["02", "v2"],
    ]);
    const html = reviewPageHtml(q);
    expect(html.indexOf('id="v2"')).toBeGreaterThan(-1);
    expect(html.indexOf('id="v2"')).toBeLessThan(html.indexOf('id="v1"'));
    expect(html).toContain("v1: rank leaders");
    expect(readReviewQueue(html)).toEqual(q);
  });

  it("reads no queue from a page without one, and refuses a video URL that is not an asset", () => {
    expect(readReviewQueue("<p>old page</p>")).toBeNull();
    const q = appendToReviewQueue(
      emptyReviewQueue(),
      [entry("a:1")],
      {
        "a:1.mp4": "https://evil.example/x.mp4",
      },
      "2026-12-05",
    );
    expect(reviewPageHtml(q)).not.toContain("evil.example");
  });
});
