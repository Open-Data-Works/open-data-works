/** Helpers for tests of code that reads pages through the polite getter (../polite-get.ts). */
import type { PoliteGetter } from "../polite-get.js";
import { websiteGetter } from "../website-verify.js";

/** Tests do not wait between two requests to one site. */
export const noSleep = (): Promise<void> => Promise.resolve();

/** A site without a robots.txt; the wrapped fetch never sees that request. */
export function noRobots(fetchFn: typeof fetch): typeof fetch {
  return ((url: string, init?: RequestInit) =>
    url.endsWith("/robots.txt")
      ? Promise.resolve(new Response("", { status: 404 }))
      : fetchFn(url, init)) as unknown as typeof fetch;
}

/** The website job's getter over a scripted fetch that answers for robots.txt itself. */
export const getterFor = (fetchFn: typeof fetch): PoliteGetter =>
  websiteGetter(fetchFn, { sleep: noSleep });
