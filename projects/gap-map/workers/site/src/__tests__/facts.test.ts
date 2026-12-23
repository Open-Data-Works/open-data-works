import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { FINDINGS } from "@gap-map/core";
import worker, { type Env } from "../index.js";
import {
  coverageFacts,
  findingFactText,
  findingFacts,
  homeFacts,
  NATIONAL_COVERAGE_FACTS,
  type CoverageLike,
  type HomeFact,
} from "../facts.js";

const COVERAGE: CoverageLike = {
  total: 38603,
  items: [
    { key: "website", label: "with a website", count: 25241 },
    { key: "no_website", label: "with none, confirmed", count: 5557 },
    { key: "finance", label: "with Census finance", count: 30000 },
    { key: "opioid_payments", label: "with opioid payments", count: 0 },
  ],
};

function env(api: () => Promise<Response>) {
  const fetch = vi.fn(api);
  return {
    fetch,
    env: { API_SVC: { fetch }, ASSETS: { fetch: vi.fn() }, EXPORTS: {} } as unknown as Env,
  };
}
const get = (e: Env, method = "GET") =>
  worker.fetch(new Request("https://site.test/facts.json", { method }), e, {} as ExecutionContext);

describe("home page facts (/facts.json)", () => {
  it("makes one fact per published finding, from its answer, linking to it", () => {
    const facts = findingFacts();
    expect(facts).toHaveLength(FINDINGS.length);
    FINDINGS.forEach((f, i) => {
      const fact = facts[i]!;
      expect(fact.href).toBe(`/findings#${f.id}`);
      expect(fact.link).toBe("See the finding");
      // Copied from the registry, never rewritten: the fact is the answer's first clause.
      expect(f.answer.startsWith(fact.text.replace(/\.$/, ""))).toBe(true);
      expect(fact.text).toMatch(/[.!?]$/);
    });
  });

  it("cuts an answer at its first semicolon only", () => {
    expect(findingFactText("A is 1; B is 2.")).toBe("A is 1.");
    expect(findingFactText("A, with B, is 1.")).toBe("A, with B, is 1.");
    expect(findingFactText("No stop")).toBe("No stop.");
  });

  it("states live counts against the active total, not the 38,736 Census list", () => {
    const facts = coverageFacts(COVERAGE);
    expect(facts.map((f) => f.text)).toEqual([
      "25,241 of 38,603 active local governments have a verified official website, each with its source.",
      "5,557 of 38,603 active local governments are confirmed to have no official website.",
    ]);
    expect(facts.every((f) => f.href === "/accuracy")).toBe(true);
    expect(JSON.stringify(facts)).not.toContain("38,736");
    expect(coverageFacts({ total: 0, items: COVERAGE.items })).toEqual([]);
  });

  it("uses only national counts: partial sources never become a home fact", () => {
    expect(Object.keys(NATIONAL_COVERAGE_FACTS).sort()).toEqual(["no_website", "website"]);
    const partial = [
      "finance",
      "site_map",
      "water",
      "meetings",
      "building_permits",
      "opioid_payments",
      "something_new",
      "toString",
    ];
    const facts = coverageFacts({
      total: 38603,
      items: partial.map((key) => ({ key, label: `with ${key}`, count: 709 })),
    });
    expect(facts).toEqual([]);
  });

  it("interleaves findings and counts", () => {
    const f = (t: string): HomeFact => ({ text: t, href: "/", link: "x" });
    expect(homeFacts([f("a"), f("b"), f("c")], [f("1")]).map((x) => x.text)).toEqual([
      "a",
      "1",
      "b",
      "c",
    ]);
  });

  it("serves findings plus counts from the api's /v1/coverage", async () => {
    const { env: e, fetch } = env(() => Promise.resolve(Response.json(COVERAGE)));
    const res = await get(e);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("public, max-age=300");
    const body = await res.json<{ facts: HomeFact[] }>();
    expect(body.facts).toHaveLength(FINDINGS.length + 2);
    expect(body.facts[1]!.text).toContain("38,603");
    expect(new URL((fetch.mock.calls[0] as unknown as [Request])[0].url).pathname).toBe(
      "/v1/coverage",
    );
  });

  it("still serves the findings, cached briefly, when the api fails or answers badly", async () => {
    for (const api of [
      () => Promise.reject(new Error("down")),
      () => Promise.resolve(new Response("oops", { status: 500 })),
      () => Promise.resolve(Response.json({ total: "x" })),
    ]) {
      const res = await get(env(api).env);
      expect(res.status).toBe(200);
      expect(res.headers.get("cache-control")).toBe("public, max-age=60");
      expect((await res.json<{ facts: HomeFact[] }>()).facts).toEqual(findingFacts());
    }
  });

  it("passes the visitor's address to the api (it rate-limits per address) and logs a bad answer", async () => {
    const { env: e, fetch } = env(() => Promise.resolve(new Response("busy", { status: 429 })));
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    await worker.fetch(
      new Request("https://site.test/facts.json", {
        headers: { "cf-connecting-ip": "203.0.113.9" },
      }),
      e,
      {} as ExecutionContext,
    );
    const req = (fetch.mock.calls[0] as unknown as [Request])[0];
    expect(req.headers.get("cf-connecting-ip")).toBe("203.0.113.9");
    expect(errors).toHaveBeenCalledTimes(1);
    errors.mockRestore();
  });

  it("is read-only and answers HEAD without a body", async () => {
    const ok = () => Promise.resolve(Response.json(COVERAGE));
    expect((await get(env(ok).env, "POST")).status).toBe(405);
    const head = await get(env(ok).env, "HEAD");
    expect(head.status).toBe(200);
    expect(await head.text()).toBe("");
  });

  it("is woken in wrangler.toml, and the home page reads its facts from it, not from typed numbers", () => {
    const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
    const read = (f: string) => readFileSync(join(root, f), "utf8");
    expect(read("wrangler.toml")).toMatch(/run_worker_first = \[[^\]]*"\/facts\.json"/);
    const app = read("public/app.js");
    expect(app).toContain('api("/facts.json")');
    expect(app).not.toMatch(/\d{1,3},\d{3}/);
    expect(app).not.toContain('id: "stats"');
  });
});
