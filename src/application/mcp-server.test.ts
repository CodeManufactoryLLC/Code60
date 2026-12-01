import { afterEach, describe, expect, it, vi } from "vitest";
import { MCP_PROTOCOL_VERSION, MCP_PROTOCOL_VERSIONS } from "../bridge/index.js";
import { CODE60_VERSION } from "../core/index.js";
import { handleMcpRequest, mcpLineReader } from "./mcp-server.js";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("MCP initialization", () => {
  it("advertises Relay-only target-qualified plans without mutating project schemas", async () => {
    const write = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    vi.stubEnv("CODE60_MCP_ROLE", "relay");
    await handleMcpRequest({ jsonrpc: "2.0", id: 1, method: "tools/list" });
    const relay = JSON.parse(String(write.mock.calls[0]?.[0])).result.tools as Array<{
      name: string;
      inputSchema: { properties: Record<string, unknown> };
    }>;
    expect(relay.some((tool) => tool.name === "code60_create_command")).toBe(false);
    for (const name of ["code60_get_capabilities", "code60_get_app_state", "code60_read_view"])
      expect(relay.some((tool) => tool.name === name)).toBe(true);
    const plan = relay.find((tool) => tool.name === "code60_create_plan");
    expect(plan?.inputSchema.properties).toMatchObject({
      outOfScope: { type: "array" },
      assumptions: { type: "array" },
      verification: { type: "array" },
    });
    expect(plan?.inputSchema.properties.tasks).toMatchObject({
      items: {
        required: ["text", "target"],
        properties: {
          details: { type: "string" },
          verify: { type: "string" },
          target: { required: ["cwd", "workspaceMode"] },
        },
      },
    });
    expect(
      relay.find((tool) => tool.name === "code60_dispatch_agent")?.inputSchema.properties,
    ).toHaveProperty("planTaskId");
    expect(
      relay.find((tool) => tool.name === "code60_search_codebase")?.inputSchema.properties,
    ).toHaveProperty("cwd");
    expect(
      relay.find((tool) => tool.name === "code60_codebase_index_status")?.inputSchema.properties,
    ).toHaveProperty("cwd");
    write.mockClear();
    vi.stubEnv("CODE60_MCP_ROLE", "");
    await handleMcpRequest({ jsonrpc: "2.0", id: 2, method: "tools/list" });
    const project = JSON.parse(String(write.mock.calls[0]?.[0])).result.tools as typeof relay;
    expect(project.some((tool) => tool.name === "code60_list_customizations")).toBe(true);
    expect(
      project.find((tool) => tool.name === "code60_search_codebase")?.inputSchema.properties,
    ).not.toHaveProperty("cwd");
    expect(
      project.find((tool) => tool.name === "code60_codebase_index_status")?.inputSchema.properties,
    ).not.toHaveProperty("cwd");
    expect(
      project.find((tool) => tool.name === "code60_create_plan")?.inputSchema.properties.tasks,
    ).toMatchObject({ items: { required: ["text"] } });
    expect(
      JSON.stringify(project.find((tool) => tool.name === "code60_create_plan")),
    ).not.toContain('"workspaceMode"');
  });
  it.each([...MCP_PROTOCOL_VERSIONS, "unknown"])(
    "negotiates %s and reports the Code60 version",
    async (requested) => {
      const write = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
      await handleMcpRequest({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: requested },
      });
      expect(JSON.parse(String(write.mock.calls[0]?.[0]))).toMatchObject({
        id: 1,
        result: {
          protocolVersion: requested === "unknown" ? MCP_PROTOCOL_VERSION : requested,
          serverInfo: { name: "code60", version: CODE60_VERSION },
        },
      });
    },
  );
});

describe("MCP tool errors", () => {
  async function call(params: unknown) {
    const write = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    await handleMcpRequest({ jsonrpc: "2.0", id: 7, method: "tools/call", params });
    expect(write).toHaveBeenCalledTimes(1);
    return JSON.parse(String(write.mock.calls[0]?.[0]));
  }

  function gateway() {
    vi.stubEnv("CODE60_MCP_GATEWAY_URL", "http://127.0.0.1:12345/v1/call");
    vi.stubEnv("CODE60_MCP_GATEWAY_TOKEN", "synthetic-gateway-token");
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    return fetch;
  }

  function expectToolError(response: unknown, error: string) {
    expect(response).toEqual({
      jsonrpc: "2.0",
      id: 7,
      result: {
        content: [{ type: "text", text: JSON.stringify({ error }) }],
        isError: true,
      },
    });
  }

  it("uses a fixed message for non-Error throws without exposing the value", async () => {
    const fetch = gateway();
    fetch.mockRejectedValue({ privateDetail: "must not reach stdout" });
    expectToolError(await call({ name: "code60_get_context" }), "Code60 table request failed");
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("redacts gateway Error messages in the serialized tool response", async () => {
    const fetch = gateway();
    fetch.mockResolvedValue(
      new Response(JSON.stringify({ error: "Request failed: api_key=synthetic-private-value" }), {
        status: 500,
      }),
    );
    expectToolError(
      await call({ name: "code60_get_context" }),
      "Request failed: api_key=[REDACTED]",
    );
  });

  it("uses the fallback for a non-OK response with no error message", async () => {
    const fetch = gateway();
    fetch.mockResolvedValue(new Response("not JSON", { status: 502 }));
    expectToolError(await call({ name: "code60_get_context" }), "Code60 table request failed");
  });

  it("rejects unknown tools with a JSON-RPC invalid-params error without contacting the gateway", async () => {
    const fetch = gateway();
    expect(await call({ name: "not_a_code60_tool" })).toEqual({
      jsonrpc: "2.0",
      id: 7,
      error: { code: -32602, message: "Unknown tool" },
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("preserves browser image content and upstream tool-error status", async () => {
    const fetch = gateway();
    const result = {
      content: [{ type: "image", data: "cG5n", mimeType: "image/png" }],
      isError: true,
    };
    fetch.mockResolvedValue(new Response(JSON.stringify({ result: { mode: "visible", result } })));
    expect(
      await call({
        name: "code60_browser",
        arguments: { action: "call", name: "browser_take_screenshot", arguments: {} },
      }),
    ).toMatchObject({ result });
  });
  it("propagates MCP request cancellation to its browser gateway fetch", async () => {
    const fetch = gateway();
    const write = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    let signal: AbortSignal | undefined;
    fetch.mockImplementation(async (_url, init) => {
      signal = init.signal;
      return new Promise((_resolve, reject) =>
        signal?.addEventListener("abort", () => reject(new Error("Cancelled")), { once: true }),
      );
    });
    const call = handleMcpRequest({
      jsonrpc: "2.0",
      id: 23,
      method: "tools/call",
      params: { name: "code60_browser", arguments: { action: "list-tools" } },
    });
    await handleMcpRequest({
      jsonrpc: "2.0",
      method: "notifications/cancelled",
      params: { requestId: 23 },
    });
    await call;
    expect(signal?.aborted).toBe(true);
    expect(JSON.parse(String(write.mock.calls[0]?.[0])).result.isError).toBe(true);
  });

  it.each([undefined, null, [], {}, { name: 42 }])(
    "rejects malformed tool calls (%j) without contacting the gateway",
    async (params) => {
      const fetch = gateway();
      expectToolError(await call(params), "Invalid tool call");
      expect(fetch).not.toHaveBeenCalled();
    },
  );
});

describe("MCP stdio framing", () => {
  function reader(max = 16) {
    const lines: string[] = [];
    let oversized = 0;
    const push = mcpLineReader(
      max,
      (line) => lines.push(line),
      () => oversized++,
    );
    return { push, lines, oversized: () => oversized };
  }
  it("skips the rest of an oversized line that arrives across chunks", () => {
    const { push, lines, oversized } = reader();
    push('{"a":"');
    push("x".repeat(20));
    // Still the same oversized line: its tail must not be parsed as a message.
    push("y".repeat(20));
    push('tail"}\n{"id":1}\n');
    expect(oversized()).toBe(1);
    expect(lines).toEqual(['{"id":1}']);
    push('{"id":2}\n');
    expect(lines).toEqual(['{"id":1}', '{"id":2}']);
  });
  it("reports a complete oversized line and keeps the next message", () => {
    const { push, lines, oversized } = reader();
    push(`${"z".repeat(17)}\n{"id":3}`);
    expect(oversized()).toBe(1);
    expect(lines).toEqual([]);
    push("\n");
    expect(lines).toEqual(['{"id":3}']);
  });
});
