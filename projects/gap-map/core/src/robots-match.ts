// robots.txt rule matching (RFC 9309 §2.2.2/§2.2.3) without regular expressions.
//
// The lane-B scripts used to compile each rule into a RegExp (`*` → `.*`). A real robots.txt
// (weather.weatherbug.com, 2026-11) has a rule with ~90 `*` in a row: as `.*.*.*…` it backtracks
// for hours on a path it does not match, and because a regex runs synchronously it froze the
// whole process — no timer, abort or deadline could fire, so every verify pass that met that
// location hung until it was killed. This matcher is a two-pointer wildcard match: at worst
// O(path × pattern) steps, whatever the rule.

export interface RobotsRule {
  allow: boolean;
  path: string;
}

/**
 * Whether a robots.txt path pattern matches a URL path (path + query). `*` matches any run of
 * characters; a trailing `$` anchors the end; otherwise the pattern is a prefix.
 */
export function robotsPatternMatches(pattern: string, path: string): boolean {
  const anchored = pattern.endsWith("$");
  // Unanchored = prefix match = the pattern followed by an implicit `*`.
  const p = anchored ? pattern.slice(0, -1) : `${pattern}*`;
  let pi = 0;
  let si = 0;
  let star = -1; // index in p of the last `*` seen
  let mark = 0; // index in path that `*` is currently stretched to
  while (si < path.length) {
    if (pi < p.length && p[pi] !== "*" && p[pi] === path[si]) {
      pi++;
      si++;
    } else if (pi < p.length && p[pi] === "*") {
      star = pi++;
      mark = si;
    } else if (star !== -1) {
      // Let the last `*` take one more character and retry from just after it.
      pi = star + 1;
      si = ++mark;
    } else {
      return false;
    }
  }
  while (pi < p.length && p[pi] === "*") pi++;
  return pi === p.length;
}

/** Longest matching rule wins; Allow wins a tie; no matching rule allows (RFC 9309). */
export function robotsAllowsPath(rules: readonly RobotsRule[], path: string): boolean {
  let best: RobotsRule | null = null;
  for (const r of rules) {
    if (!robotsPatternMatches(r.path, path)) continue;
    if (
      !best ||
      r.path.length > best.path.length ||
      (r.path.length === best.path.length && r.allow)
    )
      best = r;
  }
  return !best || best.allow;
}
