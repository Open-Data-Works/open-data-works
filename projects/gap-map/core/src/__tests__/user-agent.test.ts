// One name for every reader of ours, so a site's robots.txt can name us once (docs/CRAWL-POLICY.md).
import { readFileSync, readdirSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { OUR_ROBOTS_NAMES, USER_AGENT, readRobots, robotsAllows } from "../polite-get.js";

const ROOT = resolve(__dirname, "../../../../..");
const list = (dir: string): string[] =>
  readdirSync(join(ROOT, dir), { withFileTypes: true }).flatMap((e) => {
    if (e.isDirectory())
      return /^(node_modules|dist|__tests__|\..*)$/.test(e.name) ? [] : list(join(dir, e.name));
    return /\.(ts|mjs|js|py)$/.test(e.name) ? [join(ROOT, dir, e.name)] : [];
  });
const files = ["packages", "projects/gap-map"].flatMap(list);

describe("our User-Agent", () => {
  it("is one name, everywhere", () => {
    expect(files.length).toBeGreaterThan(300);
    const names = new RegExp(`\\b(?:${OUR_ROBOTS_NAMES.join("|")})/\\d[^"'\`]*`, "gi");
    const others = files.flatMap((f) =>
      [...readFileSync(f, "utf8").matchAll(names)]
        .filter(([said]) => said !== USER_AGENT)
        .map(([said]) => `${relative(ROOT, f)}: ${said}`),
    );
    expect(others).toEqual([]);
    // Nor a browser's.
    const browsers = files.filter((f) => /Mozilla\/\d/.test(readFileSync(f, "utf8")));
    expect(browsers.map((f) => relative(ROOT, f))).toEqual([]);
  });

  it("is a name robots.txt can stop, and so is each older one", () => {
    const token = USER_AGENT.split("/")[0]!.toLowerCase();
    expect(OUR_ROBOTS_NAMES).toContain(token);
    for (const name of OUR_ROBOTS_NAMES) {
      const policy = readRobots(`User-agent: ${name}\nDisallow: /\n\nUser-agent: *\nAllow: /\n`);
      expect(robotsAllows(policy, "https://town.example/"), name).toBe(false);
    }
  });

  it("is stopped by a rule that names us by the whole line a site saw in its logs", () => {
    const seen = [
      "Mozilla/5.0 (compatible; CivicLedgerBot/1.0; government website directory)",
      "CivicLedger/1.0 opendataworks.org",
      "OpenDataWorks 1.0",
      USER_AGENT,
    ];
    for (const name of seen) {
      const policy = readRobots(`User-agent: ${name}\nDisallow: /\n\nUser-agent: *\nAllow: /\n`);
      expect(robotsAllows(policy, "https://town.example/"), name).toBe(false);
    }
    const everyone = readRobots("User-agent: */*\nDisallow: /\n");
    expect(robotsAllows(everyone, "https://town.example/")).toBe(false);
    // Another reader's group, whose name only contains one of ours, is not ours.
    const other = readRobots("User-agent: NotCivicLedger\nDisallow: /\n");
    expect(robotsAllows(other, "https://town.example/")).toBe(true);
  });

  it("the Python loader checks the same names", () => {
    const py = readFileSync(join(ROOT, "projects/gap-map/scripts/load_census_gus.py"), "utf8");
    const listed = /names = \(([^)]*)\)/.exec(py)![1]!.match(/[\w-]+/g)!;
    expect(listed.map((n) => n.toLowerCase()).sort()).toEqual([...OUR_ROBOTS_NAMES].sort());
  });
});
