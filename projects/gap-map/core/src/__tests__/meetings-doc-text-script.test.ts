// meetings-doc-text.mjs and the sites that refused us, run as a child process: `fetch` is a table of
// made-up sites, so nothing leaves this machine.
import { createServer } from "node:http";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { readFileSync, writeFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runNode, scriptRig } from "./script-run.js";

const { TREE, SCRIPTS } = scriptRig();

/** Every address but our api's is answered here, and written to ASKED. */
const WEB = `
import { appendFileSync } from "node:fs";
const real = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const url = String(input?.url ?? input);
  if (url.startsWith("http://127.0.0.1")) return real(input, init);
  appendFileSync(process.env.ASKED, url + "\\n");
  const { hostname, pathname } = new URL(url);
  if (hostname === "kept.example")
    return Promise.resolve(new Response(null, { status: 302, headers: { location: "https://no.example/robots.txt" } }));
  if (hostname === "gone.example" && pathname !== "/robots.txt")
    return Promise.resolve(new Response("<form>captcha</form>", { status: 404, headers: { "content-type": "text/html" } }));
  if (pathname === "/robots.txt") return Promise.resolve(new Response("", { status: 404 }));
  if (hostname === "moves.example")
    return Promise.resolve(new Response(null, { status: 302, headers: { location: "https://no.example/m.pdf" } }));
  if (hostname.endsWith("walls.example")) return Promise.resolve(new Response("no", { status: 403 }));
  return Promise.resolve(new Response("plain words, no PDF"));
};
`;

describe(
  "meetings-doc-text.mjs leaves alone the sites that refused us",
  { timeout: 60_000 },
  () => {
    let api: Server;
    const sent: { path: string; body: Record<string, unknown> }[] = [];
    const urls = [
      "no.example/a",
      "moves.example/b",
      "walls.example/c",
      "www.walls.example/d",
      "ok.example/e",
      "kept.example/f",
      "gone.example/g",
    ];
    beforeAll(async () => {
      writeFileSync(join(TREE, "web.mjs"), WEB);
      api = createServer((req, res) => {
        const path = (req.url ?? "").split("?")[0]!;
        let text = "";
        req.on("data", (d: Buffer) => (text += d.toString()));
        req.on("end", () => {
          if (req.method === "POST")
            sent.push({ path, body: JSON.parse(text) as Record<string, unknown> });
          const answers: Record<string, unknown> = {
            "/admin/meetings/extractions": {
              items: urls.map((u, i) => ({
                ...{ id: i + 1, government_id: `g${i}`, meeting_date: "2026-11-03" },
                publish: {
                  linksOk: true,
                  links: { agenda: "live", minutes: null },
                  ...{ agendaUrl: `https://${u}.pdf`, minutesUrl: null },
                },
              })),
            },
            "/admin/governments": { governments: [] },
            "/admin/sites/refusing": { sites: ["no.example"] },
            "/admin/sites/refused": { recorded: true },
            "/admin/meetings/doc-texts": { inserted: 1 },
          };
          res.setHeader("content-type", "application/json");
          res.end(JSON.stringify(answers[path] ?? {}));
        });
      });
      await new Promise<void>((r) => api.listen(0, "127.0.0.1", r));
    });
    afterAll(() => void api.close());

    it("asks none of them, by address or by redirect, and closes one that refuses this run", async () => {
      const asked = join(TREE, "asked.txt");
      const { code, stdout, stderr } = await runNode(
        [
          "--import",
          join(TREE, "web.mjs"),
          join(SCRIPTS, "meetings-doc-text.mjs"),
          "--states",
          "WI",
        ],
        TREE,
        {
          ...{ ASKED: asked, ADMIN_SECRET: "k" },
          GAPMAP_API_URL: `http://127.0.0.1:${(api.address() as AddressInfo).port}`,
        },
      );
      expect(code, stderr).toBe(0);
      const pages = readFileSync(asked, "utf8")
        .split("\n")
        .filter((u) => u.endsWith(".pdf"));
      // One of the two documents at walls.example; which one comes first is the seed's choice.
      expect(pages.map((u) => new URL(u).hostname.replace("www.", "")).sort()).toEqual([
        ...["gone.example", "moves.example", "ok.example", "walls.example"],
      ]);
      const posted = (path: string) => sent.filter((s) => s.path === path).map((s) => s.body);
      expect(posted("/admin/sites/refusing")[0]!["government_ids"]).toHaveLength(7);
      expect(posted("/admin/sites/refused")).toEqual([
        { url: pages.find((u) => u.includes("walls")), status: 403 },
      ]);
      const texts = posted("/admin/meetings/doc-texts").flatMap(
        (b) => b["texts"] as { url: string; reason: string }[],
      );
      expect(texts.map((t) => t.reason).sort()).toEqual(["blocked_waf", "blocked_waf", "not_pdf"]);
      expect(stdout).toContain('"siteRefused":4');
    });
  },
);
