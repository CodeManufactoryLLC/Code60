import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { McpRuntime } from "../src/application/mcp-runtime.js";
import { createMcpBroker } from "../src/gateway/mcp-broker.js";

it("keeps a connector's lease streaming across a long turn and the next one without extending turn authority", async () => {
  const directory = await mkdtemp(join(tmpdir(), "code60-mcp-lease-"));
  const broker = await createMcpBroker();
  const submit = vi.fn();
  const runtime = new McpRuntime(
    join(directory, "runtime"),
    {
      expose: broker.expose,
      connect: async () => ({
        tools: [{ name: "submit_result" }],
        call: async (_name, args) => {
          submit(args);
          return { content: [], isError: false };
        },
        close: async () => {},
      }),
    },
    () => {},
    {},
  );
  // The real HTTP listener stays on wall time. Advance just the broker's recurring writes.
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  try {
    const factory = runtime.factory(
      async () => ({
        role: "relay",
        user: {
          targetId: "a".repeat(64),
          revision: "c".repeat(64),
          document: {
            version: 1,
            servers: {
              fixture: {
                label: "Fixture",
                enabled: true,
                type: "stdio",
                command: "synthetic",
                args: [],
                env: {},
              },
            },
          },
        },
      }),
      () => {},
    );
    const resources = await factory({
      runId: "run",
      provider: "test",
      cwd: directory,
      controls: { idle: () => true, canRestore: () => false, reconnect: async () => {} },
    });
    const server = resources.servers[0];
    if (!server || !("env" in server)) throw new Error("Expected the connector adapter");
    const env = Object.fromEntries(server.env.map(({ name, value }) => [name, value]));
    const owner = env.CODE60_CONNECTOR_OWNER;
    if (!owner) throw new Error("Missing lease owner");
    const headers = {
      Authorization: `Bearer ${env.CODE60_CONNECTOR_CAPABILITY}`,
      "X-Code60-Owner": owner,
    };
    const lease = await fetch(`${broker.origin}/lease`, { headers });
    if (!lease.ok || !lease.body) throw new Error("Missing lease");
    const stream = lease.body.getReader();
    const send = (summary: string) =>
      fetch(`${broker.origin}/request`, {
        headers,
        method: "POST",
        body: JSON.stringify({
          owner,
          method: "tools/call",
          name: "submit_result",
          arguments: { summary },
        }),
      });
    const minute = 60_000;
    resources.beginTurn(Date.now() + 10 * minute);
    // The first byte opens the lease. Continued bytes keep fetch below its five-minute idle limit.
    expect((await stream.read()).done).toBe(false);
    for (let elapsed = 0; elapsed < 6 * minute; elapsed += minute) {
      vi.advanceTimersByTime(minute);
      expect((await stream.read()).value?.byteLength).toBeGreaterThan(0);
    }
    expect(await (await send("first")).json()).toMatchObject({ isError: false });
    resources.endTurn();
    expect((await send("between turns")).status).toBe(403);
    resources.beginTurn(Date.now() + minute);
    expect(await (await send("next turn")).json()).toMatchObject({ isError: false });
    expect(submit.mock.calls.map(([result]) => result.summary)).toEqual(["first", "next turn"]);
    await resources.close();
    expect((await stream.read()).done).toBe(true);
    expect((await send("revoked")).status).toBe(403);
  } finally {
    await runtime.close();
    await broker.close();
    vi.useRealTimers();
    await rm(directory, { recursive: true, force: true });
  }
});
