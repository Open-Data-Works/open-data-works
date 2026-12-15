import { Hono } from "hono";
import {
  AGENDA_AI_MAX_CALL_USD,
  AiReaderError,
  NAME_SCREEN_AI_MAX_CALL_USD,
  parseAgendaAiRequest,
  parseNameScreenAiRequest,
  readAgendaWithAi,
  officialsOf,
  readTitlesWithAi,
} from "@gap-map/core";
import { createLogger } from "@open-data-works/logger";
import type { Env } from "../index.js";

const log = createLogger({ service: "gap-map-api" });

/**
 * AI readers (.claude/rules/ai-readers.md). Stateless like /admin/whisper-test: each call reads one
 * document with Workers AI and returns the checked reading with its cost; the caller keeps the
 * spend ledger and stores the reading through the source's own route.
 *
 * POST /admin/ai-read/agenda-items — body { lines: [{page, text}], rule_items?: [{number,
 * section, title}] }: one AgendaCenter agenda's text lines (read from the PDF by the loader) and
 * the rule reader's items for agreement. Answers the AgendaAiReading (items with page, lines,
 * evidence and confidence; rejected counts; usage; cost_usd) and max_call_usd, the most one call
 * can cost.
 *
 * POST /admin/ai-read/name-screen — body { titles: [string], government_ids?: [string] }
 * (≤ NAME_SCREEN_AI_MAX_TITLES): a batch of agenda titles, optionally with each title's government.
 * Answers the NameScreenAiReading (names found, each grounded in its title, with evidence band;
 * `cut`: grounded names left visible because they are on that government's officials roster or in
 * a role phrase; rejected counts; usage; cost_usd) and max_call_usd. A pilot: it reads and
 * returns, it masks and stores nothing.
 */
const route = new Hono<{ Bindings: Env }>();

route.post("/agenda-items", async (c) => {
  if (!c.env.AI) return c.json({ error: "Workers AI binding not configured" }, 503);
  try {
    const req = parseAgendaAiRequest(await c.req.json().catch(() => null));
    const reading = await readAgendaWithAi(c.env.AI, req.lines, req.ruleItems);
    log.info("ai read", {
      reader: reading.reader,
      count: reading.items.length,
      rejected: Object.values(reading.rejected).reduce((s, n) => s + (n ?? 0), 0),
      cost_usd: reading.costUsd,
    });
    return c.json({ ...reading, max_call_usd: AGENDA_AI_MAX_CALL_USD });
  } catch (err) {
    if (err instanceof AiReaderError) {
      if (err.status === 502) log.warn("ai read failed", { error: err, error_kind: "ai_read" });
      // cost_usd: what the failed call cost when the model ran (the caller's ledger charges it).
      return c.json({ error: err.message, cost_usd: err.costUsd }, err.status);
    }
    throw err;
  }
});

route.post("/name-screen", async (c) => {
  if (!c.env.AI) return c.json({ error: "Workers AI binding not configured" }, 503);
  try {
    const req = parseNameScreenAiRequest(await c.req.json().catch(() => null));
    // The roster cut: a name on its government's roster stays visible (one D1 read per call).
    const ids = req.governmentIds;
    const rosters = ids ? await officialsOf(c.env.GAPMAP_DB, [...new Set(ids)]) : undefined;
    const reading = await readTitlesWithAi(
      c.env.AI,
      req.titles,
      ids?.map((g) => rosters?.get(g)),
    );
    log.info("ai read", {
      reader: reading.reader,
      count: reading.flags.length,
      cut: reading.cut.length,
      rejected: Object.values(reading.rejected).reduce((s, n) => s + (n ?? 0), 0),
      cost_usd: reading.costUsd,
    });
    return c.json({ ...reading, max_call_usd: NAME_SCREEN_AI_MAX_CALL_USD });
  } catch (err) {
    if (err instanceof AiReaderError) {
      if (err.status === 502) log.warn("ai read failed", { error: err, error_kind: "ai_read" });
      return c.json({ error: err.message, cost_usd: err.costUsd }, err.status);
    }
    throw err;
  }
});

export default route;
