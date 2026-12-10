import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CODE_MODE_EXECUTE_TOOL,
  CODE_MODE_SEARCH_TOOL,
  CODE_MODE_SERVER_NAME,
} from "../bridge/index.js";
import { CodeModeService } from "./code-mode-service.js";
import { McpRuntime, type McpRuntimePorts, type McpRuntimeSnapshot } from "./mcp-runtime.js";

const targetId = "a".repeat(64);
const revision = "c".repeat(64);
/** A turn long enough that only the test ends it. */
const TURN_MS = 60_000;
const definition = {
  label: "Fixture",
  enabled: true,
  type: "stdio" as const,
  command: "synthetic",
  args: [],
  env: {},
};
const snapshot = (role: McpRuntimeSnapshot["role"] = "worker"): McpRuntimeSnapshot => ({
  role,
  user: {
    targetId,
    revision,
    document: { version: 1, servers: { fixture: definition, second: definition } },
  },
});
type Exposed = Parameters<McpRuntimePorts["expose"]>[0];

/** Managed connectors behind Code Mode: the connector runtime keeps every authority check. */
describe("MCP runtime with the Code Mode experiment on", () => {
  let directory: string;
  let runtime: McpRuntime;
  let declared: Exposed[];
  let revoked: string[];
  let upstreamCalls: [string, Record<string, unknown>][];
  let upstreamClosed: number;
  let ports: McpRuntimePorts;
  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), "code60-mcp-code-mode-"));
    declared = [];
    revoked = [];
    upstreamCalls = [];
    upstreamClosed = 0;
    ports = {
      async connect() {
        return {
          tools: [
            { name: "create", description: "Create a ticket.", inputSchema: { type: "object" } },
            { name: "broken", description: "Fails at the transport." },
          ],
          async call(name, args) {
            upstreamCalls.push([name, args]);
            if (name === "broken") throw new Error("socket closed");
            return {
              content: [{ type: "text", text: JSON.stringify({ id: upstreamCalls.length }) }],
            };
          },
          close: async () => void upstreamClosed++,
        };
      },
      async expose(input) {
        declared.push(input);
        return {
          descriptor: {
            type: "stdio",
            name: input.id,
            command: "/fixed-adapter",
            args: [],
            env: [],
          },
          revoke: async () => void revoked.push(input.id),
        };
      },
    };
    runtime = new McpRuntime(
      join(directory, "runtime"),
      ports,
      () => {},
      {},
      undefined,
      {},
      // Stands in for the compatibility matrix: every provider but OpenCode has passed.
      new CodeModeService({ applies: (provider) => provider !== "opencode" }),
    );
  });
  afterEach(async () => {
    await runtime.close();
    await rm(directory, { recursive: true, force: true });
  });

  const reconnect = vi.fn(async () => {});
  const context = (provider = "fixture") => ({
    runId: randomUUID(),
    provider,
    cwd: "/actual/worker-worktree",
    controls: { idle: () => true, canRestore: () => true, reconnect },
  });
  const open = async (role?: McpRuntimeSnapshot["role"], provider?: string) =>
    runtime.factory(
      async () => snapshot(role),
      () => {},
    )(context(provider));
  const script = async (name: string, args: Record<string, unknown>) => {
    const server = declared.findLast((entry) => entry.id === CODE_MODE_SERVER_NAME);
    if (!server) throw new Error("no script server was declared");
    const answer = (await server.call(name, args, new AbortController().signal)) as {
      content: { text: string }[];
      isError: boolean;
    };
    return { isError: answer.isError, body: JSON.parse(answer.content[0]?.text ?? "null") };
  };
  const run = (code: string) => script(CODE_MODE_EXECUTE_TOOL, { code });

  it("is present by default and absent when the backend turned it off", () => {
    const usual = new McpRuntime(join(directory, "usual"), ports, () => {}, {});
    expect(usual.codeMode).toBeDefined();
    const off = new McpRuntime(join(directory, "off"), ports, () => {}, {}, undefined, {
      CODE60_CODE_MODE: "0",
    });
    expect(off.codeMode).toBeUndefined();
    expect(runtime.expose).toBe(ports.expose);
  });

  it("gives workers and chats one script server and withholds the connectors", async () => {
    for (const role of ["worker", "relay"] as const) {
      declared = [];
      const resources = await open(role);
      expect(resources.servers.map((server) => server.name)).toEqual([CODE_MODE_SERVER_NAME]);
      expect(declared.map((entry) => entry.id)).toEqual([CODE_MODE_SERVER_NAME]);
      const found = await script(CODE_MODE_SEARCH_TOOL, { query: "ticket" });
      expect(found.body.tools.join("\n")).toContain("fixture__create(");
      expect(found.body.total).toBe(2);
    }
  });

  it("keeps direct connectors for a harness with its own Code Mode", async () => {
    const resources = await open("worker", "opencode");
    expect(resources.servers.map((server) => server.name).sort()).toEqual(["fixture", "second"]);
  });

  it("applies the connector's turn authority to calls made by a script", async () => {
    const resources = await open();
    // The script server refuses outside a turn before any connector is reached.
    expect((await run("return await tools.fixture__create({});")).isError).toBe(true);
    resources.beginTurn(Date.now() + TURN_MS);
    const ran = await run(`return await tools.fixture__create({ title: "a" });`);
    expect(ran.body).toMatchObject({
      ok: true,
      value: { id: 1 },
      calls: [{ name: "fixture__create", status: "ok" }],
    });
    expect(upstreamCalls).toEqual([["create", { title: "a" }]]);
    resources.endTurn();
    expect((await run("return await tools.fixture__create({});")).isError).toBe(true);
    expect(upstreamCalls).toHaveLength(1);
  });

  it("reports a partial failure without replaying the call that already ran", async () => {
    const resources = await open();
    resources.beginTurn(Date.now() + TURN_MS);
    const ran = await run(
      `await tools.fixture__create({ title: "kept" });
       await tools.fixture__broken({});
       await tools.fixture__create({ title: "never" });`,
    );
    expect(ran.isError).toBe(true);
    expect(ran.body.calls).toMatchObject([
      { name: "fixture__create", status: "ok" },
      { name: "fixture__broken", status: "error" },
    ]);
    // The connector's own guidance reaches the model, never the server's exception text.
    expect(ran.body.error.message).toContain("An uncertain result must not be replayed.");
    expect(ran.body.error.message).not.toContain("socket closed");
    expect(upstreamCalls.map(([name]) => name)).toEqual(["create", "broken"]);

    // The failed connector is withdrawn; the healthy one keeps working in the same turn.
    const found = await script(CODE_MODE_SEARCH_TOOL, { query: "create" });
    expect(found.body.tools.join("\n")).not.toContain("fixture__create(");
    expect((await run("return await tools.second__create({});")).body.ok).toBe(true);
  });

  it("withdraws a disconnected connector from scripts at once", async () => {
    const resources = await open();
    resources.beginTurn(Date.now() + TURN_MS);
    const generation = runtime.status(targetId)[0]?.sessionGeneration ?? "";
    await runtime.connectionAction(
      targetId,
      generation,
      "disconnect",
      ["fixture"],
      randomUUID(),
      async () => {},
    );
    expect(upstreamClosed).toBe(1);
    const found = await script(CODE_MODE_SEARCH_TOOL, {});
    expect(found.body.tools.join("\n")).not.toContain("fixture__");
    expect(found.body.total).toBe(2);
    const ran = await run("return await tools.fixture__create({});");
    expect(ran).toMatchObject({ isError: true, body: { calls: [] } });
    expect(upstreamCalls).toEqual([]);
    expect((await run("return await tools.second__create({});")).body.ok).toBe(true);
  });

  it("withdraws a connector whose credentials are revoked", async () => {
    const resources = await open();
    resources.beginTurn(Date.now() + TURN_MS);
    await runtime.revokeCredentials(targetId, "second");
    const found = await script(CODE_MODE_SEARCH_TOOL, {});
    expect(found.body.tools.join("\n")).not.toContain("second__");
    expect((await run("return await tools.second__create({});")).isError).toBe(true);
    expect(upstreamCalls).toEqual([]);
  });

  it("still reconnects, and the replacement session gets fresh tools", async () => {
    const first = await open();
    const generation = runtime.status(targetId)[0]?.sessionGeneration ?? "";
    await runtime.connectionAction(
      targetId,
      generation,
      "reconnect",
      [],
      randomUUID(),
      async () => {},
    );
    expect(reconnect).toHaveBeenCalledOnce();
    // Reconnect replaces the session: the old script server is revoked with it.
    await first.close();
    expect(revoked).toEqual([CODE_MODE_SERVER_NAME]);
    expect(upstreamClosed).toBe(2);
    const second = await open();
    second.beginTurn(Date.now() + TURN_MS);
    expect((await run("return await tools.fixture__create({});")).body.ok).toBe(true);
  });
});
