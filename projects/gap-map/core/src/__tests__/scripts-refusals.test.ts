// Every script that asks a government's site says how it leaves out the sites that refused us
// (core/src/site-refusals.ts). A new script fails until it is listed.
import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const SCRIPTS = resolve(__dirname, "../../../scripts");
const RESEARCH = resolve(__dirname, "../../../../../docs/research");

/** Addresses from a queue that leaves refusing sites out: the route it reads. */
const QUEUE: Record<string, string> = {
  "essentials-crawl.mjs": "/admin/essentials/queue",
  "essentials-standard-check.mjs": "/admin/essentials/standard-queue",
  "essentials-verify.mjs": "/admin/essentials/verify-queue",
  "meetings-rediscover.mjs": "/admin/meetings/",
  "verify-external.mjs": "/admin/websites/external-queue",
};
/** Addresses from elsewhere: the script asks our api which sites it may not ask. */
const ASKS = [
  // Like meetings-load.mjs: for AgendaCenter, on governments' own sites; its other platforms are LOADS.
  "agenda-items-load.mjs",
  "check-fetch.mjs",
  "check-harness.mjs",
  "county-pages.mjs",
  "directory-dossier.mjs",
  "meetings-doc-text.mjs",
  "meetings-load.mjs",
  "meetings-link-sweep.mjs",
  "meetings-subpages.mjs",
  "officials-roster-pages.mjs",
  "probe-addresses.mjs",
];
const LOADS =
  "a meeting platform's own data, by platform-refusal.ts (the principal decides, 2026-12)";
const NOT_A_GOVERNMENT: Record<string, string> = {
  "agenda-crosscheck.mjs": LOADS,
  "agenda-rollcalls.mjs": LOADS,
  "officials-terms.mjs": LOADS,
  "packet-minutes.mjs": LOADS,
  "dissolution-precheck.mjs": "a national source",
  "in-gov-townships.mjs": "a state's list",
  "load-california-returns.mjs": "a state's finance office",
  "load-census-bps.mjs": "a national source",
  "load-census-employment.mjs": "a national source",
  "load-census-finance.mjs": "a national source",
  "load-census-pensions.mjs": "a national source",
  "load-directory.mjs": "a directory's publisher",
  "load-electric.mjs": "a national source",
  "load-epa-water.mjs": "a national source",
  "load-transit.mjs": "a national source",
  "load-grants.mjs": "a national source",
  "load-hud.mjs": "a national source",
  "load-libraries.mjs": "a national source",
  "load-nbi.mjs": "a national source",
  "load-opioid-payments.mjs": "a national source",
  "load-state-files.mjs": "a state's finance office",
  "load-turnout.mjs": "a national source",
  "load-wastewater.mjs": "a national source",
};

const read = (f: string) => readFileSync(join(SCRIPTS, f), "utf8");
const fetching = readdirSync(SCRIPTS)
  .filter((f) => f.endsWith(".mjs"))
  .filter((f) =>
    /politeFetch|raw-files\.mjs|createPoliteFetcher|askRobots|parseRobots|robotsFor/.test(read(f)),
  );

describe("scripts leave alone the sites that refused us", () => {
  it("lists every script that asks other people's servers", () => {
    expect(fetching.sort()).toEqual(
      [...Object.keys(QUEUE), ...ASKS, ...Object.keys(NOT_A_GOVERNMENT)].sort(),
    );
  });
  it.each(Object.entries(QUEUE))("%s takes its addresses from its queue", (file, route) => {
    expect(read(file)).toContain(route);
  });
  // The queue cannot know where an address redirects to, and a list from a file is no queue.
  it.each(Object.keys(QUEUE))("%s also follows no redirect to such a site", (file) => {
    expect(read(file)).toMatch(/\b(withoutRefusing|refusingSites)\(\s*args\b/);
  });
  it.each(ASKS)("%s asks our api first", (file) => {
    expect(read(file)).toMatch(/await refusingSites\(args/);
  });
});

describe("old research scripts", () => {
  /** Ask a public data service only, or our own api. */
  const FINE = [
    "energy-siting-pilot/archive.mjs",
    "federal-grants/check_totals.py",
    "payroll-feasibility/socrata_scan.py",
  ];
  const files = (readdirSync(RESEARCH, { recursive: true }) as string[]).filter(
    (f) => /\.(py|mjs)$/.test(f) && !FINE.includes(f),
  );
  it.each(files)("%s makes no request of its own unless it cannot be run", (file) => {
    const source = readFileSync(join(RESEARCH, file), "utf8");
    if (
      /urllib\.request|import requests|(?<![.\w])fetch\(|"curl"|scripts\/lib\/polite/.test(source)
    )
      expect(source).toMatch(/^(# |\/\/ )DO NOT RUN\./);
  });
});
