// Which servers our runs are asking now (core/src/server-use.ts). Mounted under /admin by
// routes/admin.ts, so the admin key guards it.
import { Hono } from "hono";
import { noteServerUse, parseServerUse, serverUseStatus } from "@gap-map/core";
import type { Env } from "../index.js";

const serverUse = new Hono<{ Bindings: Env }>();

// POST /admin/server-use {runId, group, script, servers} — says which servers a run asks, and answers
// `others`: those that runs of another group ask, each with their number.
serverUse.post("/", async (c) => {
  const use = parseServerUse(await c.req.json().catch(() => null));
  if ("error" in use) return c.json(use, 400);
  const others = await noteServerUse(c.env.GAPMAP_DB, use, new Date());
  return c.json({ others: Object.fromEntries(others) });
});

// GET /admin/server-use — which runs are on, and the servers whose sites the cron keeps waiting.
serverUse.get("/", async (c) => c.json(await serverUseStatus(c.env.GAPMAP_DB, new Date())));

export default serverUse;
