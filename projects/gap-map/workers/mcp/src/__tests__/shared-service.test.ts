import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

// Shared-service boundary (ADR 0010, .claude/rules/shared-service.md):
// mcp is a thin client over the api worker. It must reach gap-map data ONLY
// through the API_SVC service binding — never by binding D1 directly. If this
// test fails, someone added a database binding to mcp; add an api route and
// call it via API_SVC instead.
describe("shared-service boundary", () => {
  const root = process.cwd();
  const wrangler = readFileSync(resolve(root, "wrangler.toml"), "utf8");
  const tools = readFileSync(resolve(root, "src/tools.ts"), "utf8");

  it("mcp does not bind D1 (GAPMAP_DB)", () => {
    expect(wrangler).not.toMatch(/\[\[d1_databases\]\]/);
    expect(wrangler).not.toMatch(/GAPMAP_DB/);
  });

  it("mcp Env exposes API_SVC and not GAPMAP_DB", () => {
    const env = tools.slice(
      tools.indexOf("interface Env"),
      tools.indexOf("}", tools.indexOf("interface Env")),
    );
    expect(env).toMatch(/API_SVC\s*:\s*Fetcher/);
    expect(env).not.toMatch(/GAPMAP_DB/);
  });

  it("mcp binds the api service", () => {
    expect(wrangler).toMatch(/binding\s*=\s*"API_SVC"/);
    expect(wrangler).toMatch(/service\s*=\s*"gap-map-api"/);
  });
});
