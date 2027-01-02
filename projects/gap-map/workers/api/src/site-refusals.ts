/**
 * For our other Workers only (a service binding with this entrypoint; it has no public address): which
 * sites refused us, and a refusal one of them just met. The mcp worker's fetch tool asks before
 * every request: it has no database, and without this it asked sites that had refused us.
 */
import { WorkerEntrypoint } from "cloudflare:workers";
import {
  MAX_REFUSAL_PAGE_CHARS,
  isRefusalStatus,
  keepRefusalPage,
  loadSiteAnswers,
  noteSiteAnswer,
} from "@gap-map/core";
import type { Env } from "./index.js";

export class SiteRefusals extends WorkerEntrypoint<Env> {
  /** The sites a reader on Cloudflare's network may not ask now, whichever reader they refused. */
  async refusing(): Promise<string[]> {
    const answers = await loadSiteAnswers(this.env.GAPMAP_DB, [], {
      everywhere: true,
      meetingLoads: true,
    });
    return answers.refusing("worker", new Date());
  }

  /** Closes the host of `url` to all our readers. `body`: a page whose status is no refusal by itself. */
  async note(met: {
    url: string;
    status?: number | undefined;
    body?: string | undefined;
    byHeader?: boolean | undefined;
  }): Promise<void> {
    const { url, status, byHeader } = met;
    const at = new Date().toISOString();
    const body = met.body?.slice(0, MAX_REFUSAL_PAGE_CHARS);
    const wallKey =
      !byHeader && body && status !== undefined && !isRefusalStatus(status)
        ? await keepRefusalPage(this.env.SOURCES, { url, status, at, body }).catch(() => null)
        : null;
    const answer = { url, reader: "worker", refused: true, at, status, wallKey, byHeader } as const;
    await noteSiteAnswer(this.env.GAPMAP_DB, answer);
  }
}
