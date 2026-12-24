import { REFUSED_WORKER } from "./site-refusals.js";
import { ROBOTS_NO, UNLOADABLE_REASON, UNREAD_PREFIXES } from "./website-verify.js";

/**
 * What the check behind a current website did, for every place that shows its date. "Verified on
 * <date>" would read as "we read the page that day", which is false for a site that blocks automated
 * visits and stands on a registry's, a directory's or our research's word (acceptOnSource): 2,707 of
 * 24,990 on 2026-12-23. `kept_unread`: an earlier check accepted it, and a later one could not read
 * the page, so the website and its earlier date stand. `read_blocks`: a check read the page, and the
 * site refuses our reader (REFUSED_WORKER), so what it blocks today is said beside that date.
 */
export const WEBSITE_CHECKS = [
  "page_read",
  "site_blocks",
  "not_opened",
  "kept_unread",
  "read_blocks",
] as const;
/** What each value means, for the data dictionary. */
export const WEBSITE_CHECK_MEANING: Readonly<Record<WebsiteCheck, string>> = {
  page_read: "the check read the page",
  site_blocks: "the site answered but blocks automated visits, so the check did not read the page",
  not_opened: "the site did not open for our automated visit",
  kept_unread:
    "an earlier check accepted the website, and a later one could not read the page; the date is the earlier one",
  read_blocks:
    "a check read the page and accepted the website, and the site blocks automated visits; the date is that check's",
};
export type WebsiteCheck = (typeof WEBSITE_CHECKS)[number];

/**
 * robots.txt closing a site later adds a mark and leaves the row as the earlier check wrote it, so
 * the date and what was read then still stand.
 */
const UNREAD = UNREAD_PREFIXES.filter((p) => p !== ROBOTS_NO);

/** Who names the address, by the reason acceptOnSource or acceptUnloadable recorded. */
const NAMED_BY: Readonly<Record<string, string>> = {
  registry_owner: "The federal registry of .gov domains",
  directory_listed: "A state or association directory of governments",
  research_confirmed: "Our research",
  [UNLOADABLE_REASON]: "Our research",
};

export interface CheckedCandidate {
  /** website_candidates.reasons: a JSON array. */
  reasons: string | null;
  http_status: number | null;
}

function reasonsOf(c: CheckedCandidate): string[] {
  try {
    const parsed: unknown = JSON.parse(c.reasons ?? "[]");
    return Array.isArray(parsed) ? parsed.filter((r): r is string => typeof r === "string") : [];
  } catch {
    return [];
  }
}

export function websiteCheck(c: CheckedCandidate): WebsiteCheck {
  const reasons = reasonsOf(c);
  if (reasons.includes(UNLOADABLE_REASON)) return "not_opened";
  if (!reasons.some((r) => UNREAD.some((p) => r.startsWith(p))))
    return reasons.includes(REFUSED_WORKER) ? "read_blocks" : "page_read";
  if (!reasons.some((r) => NAMED_BY[r])) return "kept_unread";
  return c.http_status === null ? "not_opened" : "site_blocks";
}

export interface WebsiteCheckText {
  /** One or two sentences: what the check did, and why the website stands. */
  sentence: string;
  /**
   * Before the date, after the address: "verified 2026-10-08". The date is the check that last
   * accepted the website, never the last try (RETRY_AFTER, website-verify.ts).
   */
  short: string;
}

export function websiteCheckText(c: CheckedCandidate): WebsiteCheckText {
  const reasons = reasonsOf(c);
  const by = reasons.map((r) => NAMED_BY[r]).find((n) => n !== undefined);
  const official = `so this check did not read the page. ${by} names it as the government's official website.`;
  switch (websiteCheck(c)) {
    case "page_read":
      return {
        sentence: `Accepted after a live check${c.http_status === null ? "" : ` (HTTP ${c.http_status})`}.`,
        short: "verified",
      };
    case "site_blocks":
      return reasons.includes("blocked:location")
        ? {
            sentence: `The site answered but turns away visitors from where our reader runs, ${official}`,
            short: "turned our visit away, accepted",
          }
        : {
            sentence: `The site answered but blocks automated visits, ${official}`,
            short: "blocks automated visits, accepted",
          };
    case "not_opened":
      return {
        sentence: `The site did not open for our automated visit, ${official}`,
        short: "did not open for us, accepted",
      };
    case "read_blocks":
      return {
        sentence:
          "The site blocks automated visits. An earlier check read the page and accepted the website.",
        short: "blocks automated visits, accepted",
      };
    case "kept_unread":
      return {
        sentence:
          "An earlier check accepted this website. A later automated visit could not read the page.",
        short: "accepted",
      };
  }
}
