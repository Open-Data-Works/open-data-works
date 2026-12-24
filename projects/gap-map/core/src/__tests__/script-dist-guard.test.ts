// No test here may load core/dist, directly or through a script that imports it. Turbo builds only
// the packages core depends on before core's tests, and may be rewriting core/dist while they run,
// so such a test fails at random in CI (2026-12-22, and again 2026-12-23). Use buildScriptTree
// (script-tree.ts): a temporary copy of the scripts with a build of their own.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const SCRIPTS = resolve(__dirname, "../../../scripts");
const ROOT_SCRIPTS = resolve(__dirname, "../../../../../scripts");
/** Scripts a test names without running or importing them, as "test: script". */
const ONLY_NAMED = new Set([
  "address-probe.test.ts: probe-addresses.mjs", // a value in a stored record
  "platform-refusal.test.ts: meetings-load.mjs", // a value in a stored record
  "topic-file-gate.test.ts: ../../../scripts/pr-gate.mjs", // only its command line loads core, not scanAdded
  "meetings-discover.test.ts: meetings-discover.mjs", // reads its source as text
  "meetings-rediscover.test.ts: meetings-rediscover.mjs", // reads its source as text
]);

const withoutComments = (s: string) => s.replace(/^\s*(?:\/\/|\*|\/\*).*$/gm, "").replace(/ \/\/ .*$/gm, ""); // prettier-ignore

const listed = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.name === "node_modules"
      ? []
      : e.isDirectory()
        ? listed(join(dir, e.name))
        : e.name.endsWith(".mjs")
          ? [join(dir, e.name)]
          : [],
  );
const all = [SCRIPTS, ROOT_SCRIPTS].filter(existsSync).flatMap(listed);

/** Whether a script reaches core/dist through its own code or the files it imports. */
function loadsDist(file: string, seen = new Set<string>()): boolean {
  if (seen.has(file) || !existsSync(file)) return false;
  seen.add(file);
  const code = withoutComments(readFileSync(file, "utf8"));
  if (code.includes("core/dist")) return true;
  return [...code.matchAll(/(?:from|import)\s*\(?\s*["'](\.[^"']+\.mjs)["']/g)].some((m) =>
    loadsDist(resolve(dirname(file), m[1]!), seen),
  );
}

/** Why a test's source would load core/dist, or null. */
function problem(source: string, test = ""): string | null {
  // A path under the copy (`tree.scripts`) is the copy's own build.
  const code = withoutComments(source).replace(/\btree\.scripts,\s*["'][^"']*["']/g, "");
  const copies = /buildScriptTree\(|copyCoreBuild\(|scriptRig\(/.test(code);
  if (/["'`](?:\.\.\/)+(?:core\/)?dist\//.test(code)) return "loads core/dist";
  for (const [, name] of code.matchAll(/["'`]([^"'`\n]*\.mjs)["'`]/g)) {
    // In a test with a copy only a path out of this folder is the real scripts folder.
    const live = /^(?:\.\.\/){2,}scripts\//.test(name!);
    if (copies && !live) continue;
    const tail = `/${name!.replace(/^(?:\.{1,2}\/)+/, "").replace(/^.*\$\{[^}]*\}\/?/, "")}`;
    const hit = all.find((f) => f.endsWith(tail) && loadsDist(f));
    if (hit && !ONLY_NAMED.has(`${test}: ${relative(SCRIPTS, hit)}`))
      return `loads core/dist through ${relative(SCRIPTS, hit)}`;
  }
  return null;
}

describe("core's tests never load core/dist", () => {
  // Itself, and the tests that read every script's source as text and run none.
  const readers = [
    "script-dist-guard.test.ts",
    "scripts-refusals.test.ts",
    "scripts-robots.test.ts",
  ];
  const tests = readdirSync(__dirname).filter((f) => f.endsWith(".ts") && !readers.includes(f));
  it("finds none", () => {
    expect(tests.length).toBeGreaterThan(100);
    const found = tests
      .map((f) => [f, problem(readFileSync(join(__dirname, f), "utf8"), f)])
      .filter(([, p]) => p !== null);
    expect(found).toEqual([]);
  });
  it("sees a direct import, a script run in place, and one imported through another", () => {
    expect(problem('await import("../../dist/index.js")')).toMatch(/core\/dist/);
    expect(problem('const S = resolve(__dirname, "../../../scripts/trackers.mjs");')).toMatch(/trackers/); // prettier-ignore
    expect(problem('import(resolve(LIB, "../trackers-export.mjs"))')).toMatch(/trackers-export/);
    // Also in a test that has a copy and then uses the real folder.
    expect(problem('buildScriptTree(); resolve(__dirname, "../../../scripts/trackers.mjs")')).toMatch(/trackers/); // prettier-ignore
    expect(problem('tree = buildScriptTree(); join(tree.scripts, "trackers.mjs")')).toBeNull();
    expect(problem('buildScriptTree(); join(tree.scripts, "../core/dist/index.js")')).toBeNull();
    expect(problem('buildScriptTree(); import("../../dist/index.js")')).toMatch(/core\/dist/);
    expect(problem('resolve(__dirname, "../../../scripts/lib/trackers.mjs")')).toBeNull();
    expect(problem('// see "../../../scripts/trackers.mjs"')).toBeNull();
  });
});
