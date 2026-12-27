import { afterEach, expect, it, vi } from "vitest";
import type { McpConnectorDefinition } from "../contracts/index.js";

// The platform's process boundary, recording how a stdio MCP server is started.
const spawned = vi.hoisted(() => ({ options: [] as unknown[] }));
vi.mock("../platform/index.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../platform/index.js")>()),
  spawnOwnedProcess: vi.fn(async (_command: unknown, _cwd: unknown, _env: unknown, options) => {
    spawned.options.push(options);
    throw new Error("not started in this test");
  }),
}));

const { connectMcpUpstream } = await import("./mcp-transport.js");

afterEach(() => {
  spawned.options.length = 0;
});

it("starts an upstream stdio MCP server so it ends with the backend (#1163)", async () => {
  const definition = {
    type: "stdio",
    command: "node",
    args: ["server.js"],
    env: {},
  } as unknown as McpConnectorDefinition;
  await expect(
    connectMcpUpstream({
      definition,
      cwd: "/",
      environment: {},
      headers: {},
      signal: AbortSignal.timeout(5_000),
    }),
  ).rejects.toThrow();
  expect(spawned.options).toEqual([{ endWithOwner: true }]);
});
