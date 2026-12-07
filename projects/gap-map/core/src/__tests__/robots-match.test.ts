import { describe, expect, it } from "vitest";
import { robotsAllowsPath, robotsPatternMatches } from "../robots-match.js";

/** The regex compilation the lane-B scripts used before (safe only for patterns with few `*`). */
function regexMatches(pattern: string, path: string): boolean {
  const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
  return new RegExp(`^${escaped.endsWith("\\$") ? `${escaped.slice(0, -2)}$` : escaped}`).test(
    path,
  );
}

describe("robotsPatternMatches", () => {
  it.each([
    ["/", "/anything", true],
    ["/fish", "/fish", true],
    ["/fish", "/fish.html", true],
    ["/fish", "/Fish.asp", false],
    ["/fish", "/catfish", false],
    ["/fish/", "/fish", false],
    ["/*.php", "/index.php", true],
    ["/*.php", "/filename.php?parameters", true],
    ["/*.php", "/windows.PHP", false],
    ["/*.php$", "/folder/filename.php", true],
    ["/*.php$", "/filename.php?parameters", false],
    ["/*.php$", "/filename.php5", false],
    ["/fish*.php", "/fish.php", true],
    ["/fish*.php", "/fishheads/catfish.php?parameters", true],
    ["/fish*.php", "/Fish.PHP", false],
    ["/$", "/", true],
    ["/$", "/x", false],
    ["*", "", true],
    ["/a*", "/a", true],
    ["/a**b", "/a-x-b", true],
    ["/a.b", "/axb", false], // `.` is literal, not a regex wildcard
    ["/(x)", "/(x)", true],
    ["/a$b", "/a$b", true], // `$` only anchors at the end
  ])("%s vs %s → %s", (pattern, path, want) => {
    expect(robotsPatternMatches(pattern, path)).toBe(want);
  });

  it("agrees with the old regex compilation on ordinary patterns", () => {
    const patterns = ["/", "/a", "/a*", "/*b", "/a*b$", "/*/c*", "/a*b*c", "/x$", "*a*", "/a?b"];
    const paths = ["/", "/a", "/ab", "/axb", "/a/b/c", "/x", "/xy", "/a?b", "/cab", "/abcabc"];
    for (const pattern of patterns)
      for (const path of paths)
        expect([pattern, path, robotsPatternMatches(pattern, path)]).toEqual([
          pattern,
          path,
          regexMatches(pattern, path),
        ]);
  });

  it("does not blow up on a rule of many wildcards (weather.weatherbug.com robots.txt)", () => {
    // As a regex this froze essentials-verify for hours (catastrophic backtracking).
    const rule = `${"*".repeat(88)}/life/outdoor-sports$`;
    const path = "/weather-news/weather-reports.html";
    const t0 = performance.now();
    expect(robotsPatternMatches(rule, path)).toBe(false);
    expect(robotsPatternMatches(rule, "/x/life/outdoor-sports")).toBe(true);
    const alternating = `/${"a*".repeat(60)}z$`;
    expect(robotsPatternMatches(alternating, `/${"a".repeat(4000)}`)).toBe(false);
    expect(performance.now() - t0).toBeLessThan(500);
  });
});

describe("robotsAllowsPath", () => {
  it("allows when no rule matches", () => {
    expect(robotsAllowsPath([], "/x")).toBe(true);
    expect(robotsAllowsPath([{ allow: false, path: "/admin" }], "/x")).toBe(true);
  });

  it("the longest match wins, Allow wins a tie", () => {
    const rules = [
      { allow: false, path: "/p" },
      { allow: true, path: "/p/public" },
    ];
    expect(robotsAllowsPath(rules, "/p/private")).toBe(false);
    expect(robotsAllowsPath(rules, "/p/public/x")).toBe(true);
    expect(
      robotsAllowsPath(
        [
          { allow: false, path: "/page" },
          { allow: true, path: "/page" },
        ],
        "/page",
      ),
    ).toBe(true);
  });
});
