// lib/shared-servers.mjs, in a process of its own against a pretend api.
import { writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runNode, scriptRig } from "./script-run.js";

const { TREE } = scriptRig();

describe("shareServers", { timeout: 30_000 }, () => {
  let api: Server;
  let down = false;
  const said: { group: string; runId: string; servers: string[] }[] = [];
  const script = join(TREE, "asker.mjs");
  beforeAll(async () => {
    writeFileSync(
      script,
      `import { shareServers } from "./scripts/lib/shared-servers.mjs";
       const share = await shareServers([]);
       share?.use("192.0.2");
       share?.use('"https'); // the "host" of a link with a stray quote
       await new Promise((r) => setTimeout(r, 400));
       console.log(JSON.stringify([share?.others("192.0.2"), share?.others("192.0.3")]));`,
    );
    api = createServer((req, res) => {
      let text = "";
      req.on("data", (d: Buffer) => (text += d.toString()));
      req.on("end", () => {
        said.push(JSON.parse(text) as (typeof said)[0]);
        if (down) res.statusCode = 503;
        res.setHeader("content-type", "application/json");
        res.end(down ? "{}" : '{"others":{"192.0.2":1}}');
      });
    });
    await new Promise<void>((r) => api.listen(0, "127.0.0.1", r));
  });
  afterAll(() => {
    api.closeAllConnections();
    api.close();
  });
  const run = (env: Record<string, string> = {}) =>
    runNode([script], TREE, {
      ADMIN_SECRET: "x",
      GAPMAP_API_URL: `http://127.0.0.1:${(api.address() as AddressInfo).port}`,
      GAPMAP_SERVER_USE_BEAT_MS: "100",
      ...env,
    });

  it("says what it asks at the next beat, hears the others, and does not keep the script alive", async () => {
    said.length = 0;
    const group = "aaaaaaaa-0000-4000-8000-000000000000";
    const r = await run({ GAPMAP_SERVER_USE_GROUP: group });
    expect([r.code, r.stdout.trim(), r.stderr]).toEqual([0, "[1,0]", ""]);
    expect(said[0]).toMatchObject({ group, servers: [] });
    expect(said.at(-1)!.servers).toEqual(["192.0.2"]);
  });

  it("goes on at its own pace when the api does not answer, saying so once", async () => {
    down = true;
    const r = await run();
    expect([r.code, r.stdout.trim()]).toEqual([0, "[0,0]"]);
    expect(r.stderr.match(/shared pace: not known who else runs/g)).toHaveLength(1);
  });
});
