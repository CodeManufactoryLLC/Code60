import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CodeModeService } from "../src/application/code-mode-service.js";
import {
  CODE_MODE_EXECUTE_TOOL,
  CODE_MODE_SEARCH_TOOL,
  CODE_MODE_SERVER_NAME,
} from "../src/contracts/index.js";
import { createMcpBroker } from "../src/gateway/mcp-broker.js";
import { PROCESS_CONDITION_WAIT_MS } from "./support/budgets.js";

const adapter = fileURLToPath(new URL("../src/agents/mcp-adapter.ts", import.meta.url));
/** A turn long enough that only the test ends it. */
const TURN_MS = 60_000;

/** A server as the connector runtime would offer it. */
const docs = {
  id: "docs",
  owner: "fixture",
  tools: [
    {
      name: "search",
      description: "Search the documentation for a phrase.",
      inputSchema: { type: "object", properties: { q: { type: "string" } }, required: ["q"] },
    },
    {
      name: "read",
      description: "Read one page by id.",
      inputSchema: { type: "object", properties: { id: { type: "integer" } }, required: ["id"] },
    },
  ],
  call: async (name: string, args: Record<string, unknown>) => ({
    content: [
      {
        type: "text",
        text: JSON.stringify(
          name === "search"
            ? [{ id: 7, title: `about ${String(args.q)}` }]
            : { id: args.id, body: "page text" },
        ),
      },
    ],
  }),
};

/**
 * The provider-facing path a harness uses: an MCP client over stdio to the fixed adapter, which
 * relays to the capability broker, which calls the Code Mode service.
 */
describe("code mode through the production broker and adapter (supporting integration)", () => {
  let broker: Awaited<ReturnType<typeof createMcpBroker>>;
  let client: Client | undefined;
  beforeEach(async () => {
    broker = await createMcpBroker(adapter);
  });
  afterEach(async () => {
    await client?.close().catch(() => {});
    client = undefined;
    await broker.close();
  });

  async function connect() {
    const service = new CodeModeService({ applies: () => true });
    const factory = service.wrap(async (session) => {
      const offered = await service.exposeFor(session, broker.expose)(docs);
      return {
        servers: [offered.descriptor],
        beginTurn() {},
        endTurn() {},
        close: () => offered.revoke(),
      };
    }, broker.expose);
    if (!factory) throw new Error("expected a factory");
    const resources = await factory({
      runId: randomUUID(),
      provider: "fixture",
      cwd: process.cwd(),
      controls: { idle: () => true, canRestore: () => false, reconnect: async () => {} },
    });
    const [server] = resources.servers;
    if (!server || !("command" in server)) throw new Error("expected a stdio descriptor");
    expect(server.name).toBe(CODE_MODE_SERVER_NAME);
    client = new Client({ name: "fixture-harness", version: "1" });
    await client.connect(
      new StdioClientTransport({
        command: server.command,
        args: [...server.args],
        env: {
          PATH: process.env.PATH ?? "",
          ...Object.fromEntries(server.env.map(({ name, value }) => [name, value])),
        },
      }),
    );
    const call = async (name: string, args: Record<string, unknown>) => {
      const answer = (await client?.callTool({ name, arguments: args })) as {
        content: { type: string; text: string }[];
        isError?: boolean;
      };
      return {
        isError: answer.isError === true,
        body: JSON.parse(answer.content[0]?.text ?? "{}"),
      };
    };
    return { resources, call, client };
  }

  it(
    "lists two tools, finds a tool, runs a script, and stops with the turn",
    async () => {
      const { resources, call, client: harness } = await connect();
      const listed = await harness.listTools();
      expect(listed.tools.map((tool) => tool.name)).toEqual([
        CODE_MODE_SEARCH_TOOL,
        CODE_MODE_EXECUTE_TOOL,
      ]);
      // The inner tools are never declared to the harness.
      expect(JSON.stringify(listed)).not.toContain("docs__read");

      const found = await call(CODE_MODE_SEARCH_TOOL, { query: "search documentation" });
      expect(found.isError).toBe(false);
      expect(found.body.tools[0]).toContain("docs__search(");

      // Discovery works at idle; a script needs the owning turn.
      const idle = await call(CODE_MODE_EXECUTE_TOOL, { code: "return 1;" });
      expect(idle).toMatchObject({ isError: true, body: { error: { kind: "request" } } });

      resources.beginTurn(Date.now() + TURN_MS);
      const ran = await call(CODE_MODE_EXECUTE_TOOL, {
        code: `const hits = await tools.docs__search({ q: "kernel" });
               const page = await tools.docs__read({ id: hits[0].id });
               return { title: hits[0].title, body: page.body };`,
      });
      expect(ran.isError).toBe(false);
      expect(ran.body).toMatchObject({
        ok: true,
        value: { title: "about kernel", body: "page text" },
        calls: [
          { name: "docs__search", status: "ok" },
          { name: "docs__read", status: "ok" },
        ],
      });

      resources.endTurn();
      expect((await call(CODE_MODE_EXECUTE_TOOL, { code: "return 1;" })).isError).toBe(true);

      await resources.close();
      await expect(
        harness.callTool({ name: CODE_MODE_SEARCH_TOOL, arguments: {} }),
      ).rejects.toThrow();
    },
    PROCESS_CONDITION_WAIT_MS,
  );
});
