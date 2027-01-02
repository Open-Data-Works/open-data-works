import { FINDINGS, type Finding } from "@gap-map/core";

/**
 * The home page's "From the data" facts. Nothing here is typed by hand (golden-path rule): each
 * finding fact is the first clause of a published finding's answer (core/src/findings.ts), and
 * each count fact comes from GET /v1/coverage (counted once a day). Every fact links to where it is shown in
 * full: the finding or the Accuracy page.
 */

export const FACTS_PATH = "/facts.json";

export interface HomeFact {
  text: string;
  href: string;
  link: string;
}

/** The coverage shape GET /v1/coverage answers (core/src/public-site.ts publicCoverage). */
export interface CoverageLike {
  total: number;
  items: { key: string; label: string; count: number }[];
}

/**
 * The first clause of a finding's answer, as a sentence: the answer up to its first semicolon
 * (the rest qualifies or adds a second number), ending in a full stop.
 */
export function findingFactText(answer: string): string {
  const first = answer.split(/;\s/)[0]!.trim();
  return /[.!?]$/.test(first) ? first : `${first}.`;
}

export function findingFacts(findings: readonly Finding[] = FINDINGS): HomeFact[] {
  return findings.map((f) => ({
    text: findingFactText(f.answer),
    href: `/findings#${encodeURIComponent(f.id)}`,
    link: "See the finding",
  }));
}

const fmt = (n: number): string => n.toLocaleString("en-US");

/**
 * The coverage counts that may become a home fact, with their sentence: only counts that are
 * national (every active government was checked). Counts from partial sources (opioid payments
 * from a few states, water systems, meetings, permits, finance, site maps) are left out, because
 * "N of 38,603 governments have X" would read as a national fact (chief, 2026-12-20). A new
 * coverage item stays off the home page until it is added here on purpose.
 */
export const NATIONAL_COVERAGE_FACTS: Readonly<
  Record<string, (n: string, total: string) => HomeFact>
> = {
  website: (n, total) => ({
    text: `${n} of ${total} active local governments have a verified official website, each with its source.`,
    href: "/accuracy",
    link: "How we check",
  }),
  no_website: (n, total) => ({
    text: `${n} of ${total} active local governments are confirmed to have no official website.`,
    href: "/accuracy",
    link: "How we check",
  }),
};

export function coverageFacts(c: CoverageLike): HomeFact[] {
  if (!(c.total > 0)) return [];
  const total = fmt(c.total);
  return c.items.flatMap((i) => {
    const sentence = Object.hasOwn(NATIONAL_COVERAGE_FACTS, i.key)
      ? NATIONAL_COVERAGE_FACTS[i.key]
      : undefined;
    return sentence && i.count > 0 ? [sentence(fmt(i.count), total)] : [];
  });
}

/** Findings and live counts interleaved, so the rotation alternates between the two kinds. */
export function homeFacts(findings: HomeFact[], counts: HomeFact[]): HomeFact[] {
  const out: HomeFact[] = [];
  for (let i = 0; i < Math.max(findings.length, counts.length); i++) {
    if (findings[i]) out.push(findings[i]!);
    if (counts[i]) out.push(counts[i]!);
  }
  return out;
}

function isCoverage(x: unknown): x is CoverageLike {
  const c = x as CoverageLike | null;
  return (
    typeof c?.total === "number" &&
    Array.isArray(c.items) &&
    c.items.every((i) => typeof i?.key === "string" && typeof i.count === "number")
  );
}

/**
 * GET /facts.json. The counts come through the api (counted once a day); when the api
 * fails the findings alone are served, so the home page always has a fact.
 */
export async function serveFacts(
  request: Request,
  api: Fetcher,
  onError: (err: unknown) => void,
): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD")
    return Response.json(
      { error: "Method not allowed" },
      { status: 405, headers: { Allow: "GET, HEAD" } },
    );
  let counts: HomeFact[] = [];
  let partial = false;
  try {
    // The visitor's headers go along (cf-connecting-ip above all): the api rate-limits per
    // address, and a bare request would put every visitor in one shared bucket.
    const res = await api.fetch(
      new Request(new URL("/v1/coverage", request.url), { headers: request.headers }),
    );
    const body: unknown = res.ok ? await res.json() : null;
    if (isCoverage(body)) counts = coverageFacts(body);
    else {
      partial = true;
      onError(new Error(`coverage answered ${res.status}`));
    }
  } catch (err) {
    onError(err);
    partial = true;
  }
  const body = JSON.stringify({ facts: homeFacts(findingFacts(), counts) });
  return new Response(request.method === "HEAD" ? null : body, {
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      // A partial answer is not cached long, so the counts come back once the api does.
      "Cache-Control": partial ? "public, max-age=60" : "public, max-age=300",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
