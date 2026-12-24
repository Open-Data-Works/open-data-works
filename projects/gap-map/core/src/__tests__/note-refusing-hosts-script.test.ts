import { execFile } from "node:child_process";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";

const SCRIPT = resolve(import.meta.dirname, "../../../scripts/note-refusing-hosts.mjs");
const hosts = ["a", "b", "c"].map((h) => ({ host: `${h}.example`, notes: [{}, {}] }));
let close = () => {};
afterEach(() => close());

async function run(...args: string[]) {
  const seen: string[] = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += String(d)));
    req.on("end", () => {
      const sent = body ? (JSON.parse(body) as { hosts: { host: string }[] }).hosts : [];
      seen.push([req.method, req.url, ...sent.map((h) => h.host)].join(" "));
      res.end(JSON.stringify(req.method === "GET" ? { hosts } : { written: sent.length * 2 }));
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  close = () => server.close();
  const api = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const { stdout } = await promisify(execFile)(
    process.execPath,
    [SCRIPT, "--api", api, "--pause-ms", "0", ...args],
    { env: { PATH: process.env["PATH"], ADMIN_SECRET: "test" } },
  );
  return { seen, stdout };
}

describe("note-refusing-hosts.mjs", () => {
  it("only counts, unless told to apply", async () => {
    const { seen, stdout } = await run();
    expect(seen).toEqual(["GET /admin/sites/unnoted-refusing"]);
    expect(stdout).toBe("3 hosts to note, 6 rows\n");
  });

  it("reads once, then writes whole hosts in steps", async () => {
    const { seen, stdout } = await run("--apply", "--step", "2");
    expect(seen).toEqual([
      "GET /admin/sites/unnoted-refusing",
      "POST /admin/sites/note-refusing a.example b.example",
      "POST /admin/sites/note-refusing c.example",
    ]);
    expect(stdout).toContain("6 rows written");
  });
});
