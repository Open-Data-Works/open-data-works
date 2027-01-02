// scripts/lib/refusing-sites.mjs: which sites a script may not ask, for more governments than one
// request to our api answers for.
import { mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { MAX_REFUSING_GOVERNMENTS } from "../site-refusals.js";
import { runNode, scriptRig } from "./script-run.js";

const { SCRIPTS } = scriptRig();
const LIB = join(SCRIPTS, "lib/refusing-sites.mjs");

it("a site is open when its own government's log says so, whichever request asked", async () => {
  // As the api answers: both sites refused the Worker, for all it knows without their governments.
  // The first one's own log says it answered since; the last one's own log holds a refusal by its
  // site, and one by the site we have as another government's.
  const requests: string[][] = [];
  const api = createServer((req, res) => {
    let body = "";
    req.on("data", (d: Buffer) => (body += d.toString()));
    req.on("end", () => {
      const ids = (JSON.parse(body) as { government_ids: string[] }).government_ids;
      requests.push(ids);
      const sites = ["elsewhere.example", "shut.example"];
      if (!ids.includes("g0")) sites.push("answered.example");
      if (ids.includes("last")) sites.push("own-log.example", "county.example");
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ sites }));
    });
  });
  await new Promise<void>((r) => api.listen(0, "127.0.0.1", r));
  const items = [
    { governmentId: "g0", urls: ["https://www.answered.example"] },
    { governmentId: "g1", urls: ["https://shut.example/x"] },
    { governmentId: "g2", urls: ["https://county.example"] },
    ...Array.from({ length: MAX_REFUSING_GOVERNMENTS }, (_, i) => ({
      governmentId: `f${i}`,
      urls: [`https://f${i}.example`],
    })),
    { governmentId: "last", urls: ["https://own-log.example"] },
  ];
  const dir = mkdtempSync(join(tmpdir(), "refusing-"));
  const script = join(dir, "ask.mjs");
  writeFileSync(
    script,
    `import { refusingSites } from ${JSON.stringify(LIB)};
     const refuses = await refusingSites([], { items: ${JSON.stringify(items)} });
     const sites = ["answered", "shut", "own-log", "county", "f5", "elsewhere"];
     console.log(sites.filter((s) => refuses("https://" + s + ".example/")).join());`,
  );
  try {
    const r = await runNode([script], dir, {
      ADMIN_SECRET: "x",
      GAPMAP_API_URL: `http://127.0.0.1:${(api.address() as AddressInfo).port}`,
    });
    expect(r.stdout.trim(), r.stderr).toBe("shut,own-log,county,elsewhere");
    // Then what is on record without any government, and the governments of the closed sites together.
    expect(requests.slice(2)).toEqual([[], ["g0", "g1", "g2", "last"]]);
  } finally {
    api.closeAllConnections();
    api.close();
  }
}, 60_000);
