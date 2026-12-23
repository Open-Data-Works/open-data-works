// The seeded draw and our side of the blind check of "The numbers" (core/src/numbers-check.ts).
// Mounted under /admin by routes/admin.ts, so the admin key guards it. Read-only, fixed queries.
// It also reads NUMBER_DRAFTS: datasets whose card is finished but not public.
import { Hono } from "hono";
import {
  NUMBER_CHECKS,
  NUMBER_DATASETS,
  NUMBER_DRAFTS,
  isCheckSeed,
  numbersDrawRows,
  numbersDrawSql,
  shownNumbers,
} from "@gap-map/core";
import { createLogger } from "@open-data-works/logger";
import type { Env } from "../index.js";
import { bundledFilesWithDrafts } from "../bundled-files.js";

const log = createLogger({ service: "gap-map-api" });
const numbersCheck = new Hono<{ Bindings: Env }>();

/** Governments one request may ask for: each is one batch of indexed reads. */
export const MAX_SHOWN_IDS = 20;

const find = (id: string | undefined) => {
  const dataset = [...NUMBER_DATASETS, ...NUMBER_DRAFTS].find((d) => d.id === id);
  const check = dataset && NUMBER_CHECKS[dataset.id];
  return dataset && check ? { dataset, check } : null;
};
const UNKNOWN = {
  error: `unknown dataset; known: ${[...NUMBER_DATASETS, ...NUMBER_DRAFTS].map((d) => d.id).join(", ")}`,
};

// GET /admin/numbers-check/draw?dataset=money&seed=20261223 — governments per kind, in seeded order.
// Reads the dataset's table once (rows_read says how much).
numbersCheck.get("/draw", async (c) => {
  const found = find(c.req.query("dataset"));
  if (!found) return c.json(UNKNOWN, 400);
  const raw = c.req.query("seed") ?? "";
  const seed: unknown = /^\d{1,9}$/.test(raw) ? Number(raw) : null;
  if (!isCheckSeed(seed)) return c.json({ error: "seed must be a date, YYYYMMDD" }, 400);
  const statement = c.env.GAPMAP_DB.prepare(numbersDrawSql(found.check, seed));
  const input = found.check.frameInput?.(await bundledFilesWithDrafts());
  const { results, meta } = await (input === undefined ? statement : statement.bind(input)).all<
    Record<string, unknown>
  >();
  const rows = numbersDrawRows(found.check, seed, results);
  log.info("numbers check drawn", { dataset: found.dataset.id, seed, count: rows.length });
  return c.json({ dataset: found.dataset.id, seed, rows_read: meta?.rows_read ?? null, rows });
});

// GET /admin/numbers-check/shown?dataset=money&ids=161655,162006 — what the page shows for each.
numbersCheck.get("/shown", async (c) => {
  const found = find(c.req.query("dataset"));
  if (!found) return c.json(UNKNOWN, 400);
  const ids = [...new Set((c.req.query("ids") ?? "").split(","))];
  if (ids.length > MAX_SHOWN_IDS || !ids.every((x) => /^\d{1,12}$/.test(x)))
    return c.json({ error: `ids: 1 to ${MAX_SHOWN_IDS} government ids, comma separated` }, 400);
  return c.json({
    shown: await shownNumbers(c.env.GAPMAP_DB, found.dataset, ids, await bundledFilesWithDrafts()),
  });
});

export default numbersCheck;
