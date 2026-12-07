import { describe, it, expect } from "vitest";
import { TOOLS, TOOL_MAP } from "../tools.js";
import { handleMcp } from "../dispatch.js";
import type { Env } from "../tools.js";

const TOOL_NAMES = ["gapmap_fetch_url"] as const;

describe("tool registry", () => {
  it("TOOL_MAP covers all expected tools", () => {
    expect([...TOOL_MAP.keys()].sort()).toEqual([...TOOL_NAMES].sort());
  });

  it("every tool has name, description, inputSchema, handler", () => {
    for (const tool of TOOLS) {
      expect(typeof tool.name).toBe("string");
      expect(typeof tool.description).toBe("string");
      expect(tool.inputSchema.type).toBe("object");
      expect(typeof tool.handler).toBe("function");
    }
  });
});

const mockEnv: Env = {
  OAUTH_KV: {} as KVNamespace,
  API_SVC: {
    fetch: () =>
      Promise.resolve(
        new Response(JSON.stringify({ ok: true }), {
          headers: { "Content-Type": "application/json" },
        }),
      ),
  } as unknown as Fetcher,
  GITHUB_CLIENT_ID: "test-client-id",
  GITHUB_CLIENT_SECRET: "test-client-secret",
};

async function rpc(method: string, params?: Record<string, unknown>) {
  const req = new Request("https://worker/mcp", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", method, params, id: 1 }),
  });
  return handleMcp(req, mockEnv);
}

describe("MCP protocol", () => {
  it("initialize returns server info", async () => {
    const res = await rpc("initialize", {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: {},
    });
    expect(res.status).toBe(200);
    const body: { result: { serverInfo: { name: string } } } = await res.json();
    expect(body.result.serverInfo.name).toBe("gap-map");
  });

  it("tools/list returns all tools", async () => {
    const res = await rpc("tools/list");
    const body: { result: { tools: { name: string }[] } } = await res.json();
    expect(body.result.tools.length).toBe(TOOL_NAMES.length);
  });

  it("unknown method returns -32601", async () => {
    const res = await rpc("unknown/method");
    const body: { error: { code: number } } = await res.json();
    expect(body.error.code).toBe(-32601);
  });

  it("tools/call unknown tool returns -32602", async () => {
    const res = await rpc("tools/call", { name: "nonexistent_tool", arguments: {} });
    const body: { error: { code: number } } = await res.json();
    expect(body.error.code).toBe(-32602);
  });
});

describe("gapmap_fetch_url guards", () => {
  async function callFetch(
    args: Record<string, unknown>,
  ): Promise<{ result: { isError?: boolean; content: { text: string }[] } }> {
    const res = await rpc("tools/call", { name: "gapmap_fetch_url", arguments: args });
    const body: { result: { isError?: boolean; content: { text: string }[] } } = await res.json();
    return body;
  }

  it("rejects non-https schemes", async () => {
    const body = await callFetch({ url: "http://api.us.socrata.com/api/catalog/v1/domains" });
    expect(body.result.isError).toBe(true);
    expect(body.result.content[0]!.text).toMatch(/https/i);
  });

  it("rejects private/internal hosts", async () => {
    for (const url of [
      "https://localhost/x",
      "https://127.0.0.1/x",
      "https://169.254.169.254/latest/meta-data",
      "https://10.0.0.5/x",
      "https://192.168.1.1/x",
      "https://api-worker/admin/status",
    ]) {
      const body = await callFetch({ url });
      expect(body.result.isError, url).toBe(true);
      expect(body.result.content[0]!.text).toMatch(/not allowed/i);
    }
  });

  it("rejects non-GET/HEAD methods", async () => {
    const body = await callFetch({ url: "https://example.com", method: "POST" });
    expect(body.result.isError).toBe(true);
    expect(body.result.content[0]!.text).toMatch(/GET or HEAD/i);
  });

  it("requires a url", async () => {
    const body = await callFetch({});
    expect(body.result.isError).toBe(true);
    expect(body.result.content[0]!.text).toMatch(/url is required/i);
  });

  it("rejects malformed headers JSON", async () => {
    const body = await callFetch({ url: "https://example.com", headers: "{not json" });
    expect(body.result.isError).toBe(true);
    expect(body.result.content[0]!.text).toMatch(/headers/i);
  });
});
