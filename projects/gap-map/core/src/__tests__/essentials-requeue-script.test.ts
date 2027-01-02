// essentials-requeue.mjs, run as a child process against a local api.
import { createServer } from "node:http";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { runNode, scriptRig } from "./script-run.js";

const { TREE, SCRIPTS } = scriptRig();

describe("essentials-requeue.mjs with a list of ids", () => {
  let api: Server;
  let sent: string[] = [];
  beforeAll(async () => {
    api = createServer((req, res) => {
      sent.push(req.url ?? "");
      res.setHeader("content-type", "application/json");
      res.end('{"rejected":2}');
    });
    await new Promise<void>((r) => api.listen(0, "127.0.0.1", r));
  });
  beforeEach(() => void (sent = []));
  afterAll(() => void api.close());

  const run = (ids: string, ...flags: string[]) => {
    writeFileSync(join(TREE, "ids.txt"), ids);
    return runNode(
      [
        ...[join(SCRIPTS, "essentials-requeue.mjs"), join(TREE, "ids.txt")],
        ...["--reason", "audit", ...flags],
      ],
      TREE,
      {
        ADMIN_SECRET: "k",
        GAPMAP_API_URL: `http://127.0.0.1:${(api.address() as AddressInfo).port}`,
      },
    );
  };

  it.each([
    ["--reject", "reject"],
    ["--release", "release"],
    ["", "requeue"],
  ])("sends nothing in a dry run (%s)", async (flag, does) => {
    const { code, stdout } = await run("7, 8\n", ...(flag ? [flag] : []), "--dry-run");
    expect(code).toBe(0);
    expect(stdout).toContain(`would ${does} 2: 7 8`);
    expect(sent).toEqual([]);
  });

  it("sends them without it", async () => {
    expect((await run("7 8", "--reject")).stdout).toContain('{"rejected":2}');
    expect(sent).toEqual(["/admin/essentials/reject"]);
  });

  it.each(["7 eight", "", "0"])("refuses a file that is not ids only: %j", async (ids) => {
    expect((await run(ids, "--reject")).code).toBe(2);
    expect(sent).toEqual([]);
  });
});
