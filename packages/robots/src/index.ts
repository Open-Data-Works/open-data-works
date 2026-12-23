const USER_AGENT = "OpenDataWorks/1.0 (+https://opendataworks.org/contact)";

export interface RobotsPolicy {
  allowed: boolean;
  crawlDelayMs: number;
}

interface ParsedRobots {
  disallowedPaths: string[];
  crawlDelaySeconds: number | null;
}

function parseRobotsTxt(text: string, userAgent: string): ParsedRobots {
  const lines = text.split("\n").map((l) => l.trim());
  const disallowedPaths: string[] = [];
  let crawlDelaySeconds: number | null = null;

  let inMatchingBlock = false;

  for (const line of lines) {
    if (line.startsWith("#") || line === "") {
      continue;
    }

    const [rawKey, ...valueParts] = line.split(":");
    const key = rawKey?.trim().toLowerCase() ?? "";
    const value = valueParts.join(":").trim();

    if (key === "user-agent") {
      inMatchingBlock = value === "*" || value.toLowerCase() === userAgent.toLowerCase();
      continue;
    }

    if (!inMatchingBlock) continue;

    if (key === "disallow" && value !== "") {
      disallowedPaths.push(value);
    }

    if (key === "crawl-delay") {
      const parsed = parseFloat(value);
      if (!isNaN(parsed)) {
        crawlDelaySeconds = parsed;
      }
    }
  }

  return { disallowedPaths, crawlDelaySeconds };
}

function isPathAllowed(path: string, disallowed: string[]): boolean {
  return !disallowed.some((prefix) => path.startsWith(prefix));
}

export async function checkRobots(
  baseUrl: string,
  targetPath: string,
  fetchFn: typeof fetch = fetch,
): Promise<RobotsPolicy> {
  const robotsUrl = `${baseUrl.replace(/\/$/, "")}/robots.txt`;

  try {
    const response = await fetchFn(robotsUrl, {
      headers: { "User-Agent": USER_AGENT },
      signal: AbortSignal.timeout(5000),
    });

    if (!response.ok) {
      return { allowed: true, crawlDelayMs: 0 };
    }

    const text = await response.text();
    const { disallowedPaths, crawlDelaySeconds } = parseRobotsTxt(text, USER_AGENT);

    return {
      allowed: isPathAllowed(targetPath, disallowedPaths),
      crawlDelayMs: crawlDelaySeconds !== null ? crawlDelaySeconds * 1000 : 0,
    };
  } catch {
    return { allowed: true, crawlDelayMs: 0 };
  }
}

export interface RateLimitState {
  lastFetchMs: number;
  crawlDelayMs: number;
}

export function computeWaitMs(state: RateLimitState, nowMs: number = Date.now()): number {
  const elapsed = nowMs - state.lastFetchMs;
  const minimum = Math.max(state.crawlDelayMs, 1000);
  return Math.max(0, minimum - elapsed);
}

export { USER_AGENT };
