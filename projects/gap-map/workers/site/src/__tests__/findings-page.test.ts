import { describe, expect, it, vi } from "vitest";
import { FINDINGS, type Finding } from "@gap-map/core";
import worker, { type Env } from "../index.js";
import { renderFindingsPage } from "../findings-page.js";
import { esc } from "../html.js";

const env = () =>
  ({ API_SVC: { fetch: vi.fn() }, ASSETS: { fetch: vi.fn() }, EXPORTS: {} }) as unknown as Env;
const get = (path: string, method = "GET") =>
  worker.fetch(new Request(`https://site.test${path}`, { method }), env(), {} as ExecutionContext);

describe("/findings", () => {
  it("renders every registry entry with each part the brief names", async () => {
    const res = await get("/findings");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/html");
    const html = await res.text();
    for (const f of FINDINGS) {
      expect(html).toContain(`id="${f.id}"`);
      expect(html).toContain(esc(f.question));
      expect(html).toContain(esc(f.answer));
      expect(html).toContain(esc(f.coverage));
      expect(html).toContain(esc(f.readAt));
      for (const c of f.caveats) expect(html).toContain(esc(c));
      expect(html).toContain(`Wilson 95% interval ${f.sample.wilson95[0]}%`);
      expect(html).toContain(esc(f.sql));
      expect(html).toContain(esc(f.reproduce.summary));
    }
    expect(html).toContain("<details");
    expect(html).toContain("<pre");
  });

  it("does not publish a finding that is not in the registry (the two not-ready ones)", () => {
    // Without the topic links: a published opioid tracker is linked from this page.
    const html = renderFindingsPage(FINDINGS, []);
    expect(html).not.toMatch(/opioid|cancellation/i);
  });

  it("escapes registry text, and a new entry renders with no HTML written", () => {
    const f: Finding = {
      ...FINDINGS[0]!,
      id: "f9-test",
      question: "Is <b>this</b> escaped?",
    };
    const html = renderFindingsPage([f]);
    expect(html).toContain("Is &lt;b&gt;this&lt;/b&gt; escaped?");
    expect(html).not.toContain("<b>this</b>");
    expect(html).toContain('id="f9-test"');
  });

  it("serves with a trailing slash, answers HEAD without a body, and is read-only", async () => {
    expect((await get("/findings/")).status).toBe(200);
    const head = await get("/findings", "HEAD");
    expect(head.status).toBe(200);
    expect(await head.text()).toBe("");
    const post = await get("/findings", "POST");
    expect(post.status).toBe(405);
    expect(post.headers.get("allow")).toBe("GET, HEAD");
  });

  it("is linked from the nav, the footer, /about and /data, listed in the sitemap, and woken in wrangler.toml", async () => {
    const { readFileSync } = await import("node:fs");
    const { dirname, join } = await import("node:path");
    const { fileURLToPath } = await import("node:url");
    const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
    const read = (f: string) => readFileSync(join(root, f), "utf8");
    expect(read("public/layout.js").match(/"\/findings", "Findings"/g)).toHaveLength(1);
    expect(read("public/about.html")).toContain('href="/findings"');
    // /findings and /accuracy link to each other, and the findings footer carries Accuracy.
    expect(read("public/accuracy.html")).toContain('href="/findings"');
    const page = renderFindingsPage();
    expect(page.match(/href="\/accuracy"/g)?.length).toBeGreaterThanOrEqual(2);
    expect(read("public/data.html")).toContain('href="/findings"');
    expect(read("public/sitemap.xml")).toContain("https://opendataworks.org/findings<");
    expect(read("wrangler.toml")).toMatch(/run_worker_first = \[[^\]]*"\/findings"/);
  });
});
