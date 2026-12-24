import { describe, it, expect } from "vitest";
import { WEBSITE_CHECKS, websiteCheck, websiteCheckText } from "../website-check.js";
import { REFUSED_WORKER } from "../site-refusals.js";
import { acceptOnSource, OWN_RULE_SOURCES, ROBOTS_NO, UNREAD_PREFIXES } from "../website-verify.js";

const row = (reasons: string[], http_status: number | null = 200) => ({
  reasons: JSON.stringify(reasons),
  http_status,
});

describe("what a website's check did", () => {
  it("tells a page we read from one the site or the network kept from us", () => {
    const seen = [
      websiteCheck(row(["title_phrase", "via:worker"])),
      websiteCheck(row(["registry_owner", "blocked:http_403"], 403)),
      websiteCheck(row(["directory_listed", "blocked:cf_routing"], null)),
      websiteCheck(row(["blocked:http_403", "via:worker"], 403)),
    ];
    seen.push(websiteCheck(row(["title_phrase", "via:container", REFUSED_WORKER])));
    expect(seen).toEqual([...WEBSITE_CHECKS]);
    expect(websiteCheck(row(["research_unreachable_confirmed", "http_526"], 526))).toBe(
      "not_opened",
    );
    // Listed, and the page was read; a copy of another candidate's check.
    expect(websiteCheck(row(["directory_listed", "no_government_evidence"]))).toBe("page_read");
    expect(websiteCheck(row(["same_site_as:7", "registry_owner", "blocked:http_403"], 403))).toBe(
      "site_blocks",
    );
    expect(websiteCheck({ reasons: null, http_status: 200 })).toBe("page_read");
  });

  it("names who vouches, for every source whose word can stand in for the page", () => {
    for (const source of OWN_RULE_SOURCES) {
      const a = acceptOnSource(source, {
        verdict: "inconclusive",
        score: 0,
        reasons: ["blocked:http_403"],
        title: null,
      });
      expect(a.verdict).toBe("accepted");
      const t = websiteCheckText(row(a.reasons, 403));
      expect(t.sentence).toMatch(/blocks automated visits, so this check did not read the page\. /);
      expect(t.sentence).toMatch(/(registry|directory|research).* names it as/);
      expect(t.short).not.toContain("verified");
    }
  });

  it("never says a page was read when it was not", () => {
    // Closed by robots.txt since: what the earlier check read, and its date, stand.
    expect(websiteCheck(row(["title_phrase", "robots:disallowed"]))).toBe("page_read");
    for (const p of UNREAD_PREFIXES.filter((x) => x !== ROBOTS_NO)) {
      const t = websiteCheckText(row([p.endsWith(":") ? `${p}x` : p, "formerly_parked"]));
      expect(t, p).toEqual({
        sentence:
          "An earlier check accepted this website. A later automated visit could not read the page.",
        short: "accepted",
      });
    }
    expect(websiteCheckText(row(["directory_listed", "blocked:location"])).sentence).toBe(
      "The site answered but turns away visitors from where our reader runs, so this check did not read the page. A state or association directory of governments names it as the government's official website.",
    );
    expect(websiteCheckText(row(["research_unreachable_confirmed", "http_526"], 526))).toEqual({
      sentence:
        "The site did not open for our automated visit, so this check did not read the page. Our research names it as the government's official website.",
      short: "did not open for us, accepted",
    });
  });

  it("calls the date the day of acceptance, also after a later try that got nowhere", () => {
    const kept = row([
      "registry_owner",
      "blocked:http_403",
      "retry_after:2027-01-01T00:00:00.000Z",
    ]);
    expect(websiteCheckText(kept).short).toBe("blocks automated visits, accepted");
  });

  it("says plainly when the page was read", () => {
    expect(websiteCheckText(row(["title_phrase"]))).toEqual({
      sentence: "Accepted after a live check (HTTP 200).",
      short: "verified",
    });
  });
});
