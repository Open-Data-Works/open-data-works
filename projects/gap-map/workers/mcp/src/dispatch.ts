import { TOOLS, TOOL_MAP } from "./tools.js";
import type { Env } from "./tools.js";

const PROTOCOL_VERSION = "2025-03-26";

interface JsonRpcRequest {
  jsonrpc: "2.0";
  method: string;
  params?: Record<string, unknown>;
  id?: string | number | null;
}

interface JsonRpcResponse {
  jsonrpc: "2.0";
  result?: unknown;
  error?: { code: number; message: string };
  id: string | number | null;
}

function rpcOk(id: string | number | null, result: unknown): Response {
  const body: JsonRpcResponse = { jsonrpc: "2.0", result, id };
  return new Response(JSON.stringify(body), {
    headers: { "Content-Type": "application/json" },
  });
}

function rpcErr(id: string | number | null, code: number, message: string): Response {
  const body: JsonRpcResponse = { jsonrpc: "2.0", error: { code, message }, id };
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

export async function handleMcp(req: Request, env: Env): Promise<Response> {
  if (req.method === "OPTIONS") {
    return new Response(null, {
      headers: {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type, Authorization",
      },
    });
  }

  if (req.method !== "POST") {
    return new Response("Method not allowed", { status: 405 });
  }

  let rpc: JsonRpcRequest;
  try {
    rpc = await req.json<JsonRpcRequest>();
  } catch {
    return rpcErr(null, -32700, "Parse error");
  }

  const id = rpc.id ?? null;

  switch (rpc.method) {
    case "initialize":
      return rpcOk(id, {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo: { name: "gap-map", version: "1.0.0" },
      });

    case "notifications/initialized":
      return new Response(null, { status: 204 });

    case "ping":
      return rpcOk(id, {});

    case "tools/list":
      return rpcOk(id, {
        tools: TOOLS.map(({ name, description, inputSchema, annotations }) => ({
          name,
          description,
          inputSchema,
          ...(annotations ? { annotations } : {}),
        })),
      });

    case "tools/call": {
      const params = rpc.params ?? {};
      const toolName = params["name"] as string | undefined;
      const toolArgs = (params["arguments"] ?? {}) as Record<string, unknown>;

      if (!toolName) return rpcErr(id, -32602, "Missing tool name");

      const tool = TOOL_MAP.get(toolName);
      if (!tool) return rpcErr(id, -32602, `Unknown tool: ${toolName}`);

      try {
        const result = await tool.handler(toolArgs, env);
        return rpcOk(id, result);
      } catch (e) {
        return rpcOk(id, {
          content: [{ type: "text", text: `Tool error: ${String(e)}` }],
          isError: true,
        });
      }
    }

    default:
      return rpcErr(id, -32601, `Method not found: ${rpc.method}`);
  }
}
