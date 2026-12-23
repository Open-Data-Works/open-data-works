// No script may ask another party's server without reading its robots.txt first, on a redirect too.
// `fetch` follows redirects on its own, so a script asks through scripts/lib/polite-request.mjs
// (politeFetch), or makes the request itself with `redirect: "manual"` after asking robots.txt.
import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const SCRIPTS = resolve(__dirname, "../../../scripts");

/** Calls to our own api or public site, or to a service we hold an account with. */
const OWN: Record<string, { calls: number; asks: string }> = {
  "agenda-pdf-cancelled.mjs": { calls: 1, asks: "our api" },
  "fact-video.mjs": { calls: 1, asks: "our api" },
  "in-gov-townships.mjs": { calls: 1, asks: "a public DNS resolver's API" },
  "lib/admin.mjs": { calls: 1, asks: "our api" },
  "lib/archive-upload.mjs": { calls: 1, asks: "our api" },
  "lib/trackers-export.mjs": { calls: 1, asks: "our public site" },
  "load-directory.mjs": { calls: 1, asks: "our api" },
  "load-epa-water.mjs": { calls: 1, asks: "our api" },
  "meetings-doc-text.mjs": { calls: 1, asks: "our api" },
  "meetings-link-recheck.mjs": { calls: 1, asks: "our public site" },
  "packet-minutes.mjs": { calls: 2, asks: "our api and our public files" },
  "research-snapshots.mjs": { calls: 1, asks: "our api" },
  "zenodo-deposit.mjs": { calls: 2, asks: "Zenodo's API, with our account" },
};

/** Not changed yet. Each is to be fixed; nothing may be added here. */
const TO_FIX: Record<string, number> = {
  "directories/al_municipalities.mjs": 1,
  "directories/ar_cities.mjs": 1,
  "directories/pa_municipalities.mjs": 1,
  "directories/wikipedia.mjs": 1,
  "dissolution-precheck.mjs": 1,
  "load-census-bps.mjs": 1,
  "load-census-employment.mjs": 1,
  "load-census-finance.mjs": 1,
  "load-directory.mjs": 2,
  "load-epa-water.mjs": 1,
  "load-grants.mjs": 2,
  "load-nbi.mjs": 1,
  "load-opioid-payments.mjs": 2,
};

const files = (readdirSync(SCRIPTS, { recursive: true }) as string[])
  .filter((f) => f.endsWith(".mjs"))
  .sort();

/** The text of every `fetch(...)` call, comments left out. */
function fetchCalls(source: string): string[] {
  const code = source.replace(/^\s*(\/\/|\*|\/\*).*$/gm, "");
  return [...code.matchAll(/(?<![.\w])fetch\(/g)].map((m) => {
    let depth = 0;
    let end = m.index + "fetch".length;
    do {
      if (code[end] === "(") depth++;
      if (code[end] === ")") depth--;
      end++;
    } while (depth > 0 && end < code.length);
    return code.slice(m.index, end);
  });
}

const followed = (source: string) =>
  fetchCalls(source).filter((call) => !/redirect: "manual"/.test(call)).length;

describe("scripts ask other people's servers only by their robots.txt", () => {
  it("finds a call that lets fetch follow redirects, and only that", () => {
    expect(followed("const r = await fetch(url, { headers: h(a) });")).toBe(1);
    expect(followed('await fetch(url, { signal: s(1), redirect: "manual" });')).toBe(0);
    expect(followed("// fetch(url)\nawait politeFetch(url);")).toBe(0);
  });

  it.each(files)("%s", (file) => {
    const source = readFileSync(join(SCRIPTS, file), "utf8");
    expect(
      followed(source),
      `${file} asks a server with fetch, which follows redirects without reading robots.txt. ` +
        "Use politeFetch (scripts/lib/polite-request.mjs), or name our own server in OWN.",
    ).toBe((OWN[file]?.calls ?? 0) + (TO_FIX[file] ?? 0));
    if (fetchCalls(source).some((call) => /redirect: "manual"/.test(call)))
      expect(source, `${file} makes requests itself and never asks for robots.txt`).toMatch(
        /\b(askRobots|parseRobots|robotsFor|politeFetcher)\(/,
      );
    expect(source, `${file} makes requests in a way this test cannot check`).not.toMatch(
      /globalThis\.fetch|from "(node:)?(https?|undici|axios)"|(spawn|exec)\w*\(\s*"(curl|wget)"/,
    );
  });

  it("lists only scripts that exist", () => {
    for (const file of [...Object.keys(OWN), ...Object.keys(TO_FIX)]) expect(files).toContain(file);
  });

  it("passes fetch itself only to the getter that reads robots.txt", () => {
    const passed = files.filter((f) =>
      /[(,=]\s*fetch\s*[,);]/.test(
        readFileSync(join(SCRIPTS, f), "utf8").replace(/^\s*(\/\/|\*).*$/gm, ""),
      ),
    );
    expect(passed).toEqual(["lib/polite-request.mjs"]);
  });
});
