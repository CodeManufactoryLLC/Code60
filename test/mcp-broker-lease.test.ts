import { expect, it, vi } from "vitest";
import { capabilityResources } from "../src/application/capability-resources.js";
import { createMcpBroker } from "../src/gateway/mcp-broker.js";

it("keeps the worker lease streaming across a long turn and repair without extending turn authority", async () => {
  const broker = await createMcpBroker();
  // The real HTTP listener stays on wall time. Advance just the broker's recurring writes.
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  try {
    const submit = vi.fn();
    const factory = capabilityResources(
      broker.expose,
      { specTool: async () => ({}), assertBuildScope: () => {} },
      { project: "project", specId: "spec", workflowId: "build", role: "worker", submit },
      1,
      () => {},
    );
    const resources = await factory({
      runId: "build",
      provider: "test",
      cwd: "checkout",
      controls: { idle: () => true, canRestore: () => false, reconnect: async () => {} },
    });
    const server = resources.servers[0];
    if (!server || !("env" in server)) throw new Error("Expected the worker adapter");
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
    expect(await (await send("between turns")).json()).toMatchObject({ isError: true });
    resources.beginTurn(Date.now() + minute);
    expect(await (await send("repair")).json()).toMatchObject({ isError: false });
    expect(submit.mock.calls.map(([result]) => result.summary)).toEqual(["first", "repair"]);
    await resources.close();
    expect((await stream.read()).done).toBe(true);
    expect((await send("revoked")).status).toBe(403);
  } finally {
    await broker.close();
    vi.useRealTimers();
  }
});
