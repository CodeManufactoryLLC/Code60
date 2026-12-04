import { describe, expect, it, vi } from "vitest";
import type { AgentSpec } from "../../src/agents/index.js";
import {
  closeSession,
  formatDuration,
  openSession,
  sessionResourceAgents,
} from "../../src/core/kernel/index.js";
import type { FakeSession } from "../fakes.js";
import { kernelHarness } from "../support/kernel-harness.js";

const spec: AgentSpec = { name: "claude", command: ["agent", "--acp"], cwd: "/repo" };

function gated() {
  const harness = kernelHarness();
  let release!: () => void;
  harness.agents.startGate = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { ...harness, release };
}

describe("kernel contract: sessions (K1)", () => {
  it("starts or restores a session, and refuses restore where the provider has none", async () => {
    const { agents, clock } = kernelHarness();
    const signal = new AbortController().signal;
    const started = await openSession(agents, spec, { clock, deadlineMs: 1_000, signal });
    expect(agents.specs).toEqual([spec]);
    const restored = await openSession(agents, spec, {
      clock,
      deadlineMs: 1_000,
      signal,
      restoreId: "acp-1",
    });
    expect(agents.restores).toEqual([{ spec, sessionId: "acp-1" }]);
    expect([started, restored].map((session) => session.sessionId)).toEqual([
      "fake-session-1000",
      "acp-1",
    ]);
    await expect(
      openSession({ start: agents.start.bind(agents) }, spec, {
        clock,
        deadlineMs: 1_000,
        signal,
        restoreId: "acp-1",
      }),
    ).rejects.toThrow("ACP restoration is unavailable");
  });

  it("abandons a start that misses its wall-clock deadline", async () => {
    const { agents, clock } = gated();
    const opening = openSession(agents, spec, {
      clock,
      deadlineMs: 300_000,
      signal: new AbortController().signal,
    });
    await vi.waitFor(() => expect(agents.specs).toHaveLength(1));
    const refused = expect(opening).rejects.toThrow("the agent did not start within 5m");
    await clock.advance(300_000);
    await refused;
    expect(agents.sessions).toEqual([]);
  });

  it("stops a session that arrives after the deadline or after cancellation, never returning it", async () => {
    for (const cause of ["deadline", "cancel"] as const) {
      const { agents, clock, release } = gated();
      // Like a provider that ignores cancellation: the gate holds, the abort does not.
      const start = agents.start.bind(agents);
      agents.start = (agentSpec) => start(agentSpec);
      const cancel = new AbortController();
      const opening = openSession(agents, spec, {
        clock,
        deadlineMs: 1_500,
        signal: cancel.signal,
      });
      await vi.waitFor(() => expect(agents.specs).toHaveLength(1));
      if (cause === "deadline") await clock.advance(1_500);
      else cancel.abort();
      release();
      await expect(opening).rejects.toThrow(
        cause === "deadline"
          ? "the agent did not start within 1500ms"
          : "cancelled during shutdown",
      );
      expect((agents.sessions[0] as FakeSession).stops).toEqual([0]);
    }
  });

  it("releases listeners, then always stops the agent, and reports only a failed stop", async () => {
    const { agents, clock } = kernelHarness();
    const signal = new AbortController().signal;
    const session = await openSession(agents, spec, { clock, deadlineMs: 1_000, signal });
    const released: string[] = [];
    await closeSession(session, 2_000, [
      () => released.push("first"),
      () => {
        throw new Error("listener release failed");
      },
      () => released.push("third"),
    ]);
    expect(released).toEqual(["first", "third"]);
    expect((agents.sessions[0] as FakeSession).stops).toEqual([2_000]);

    const failing = await openSession(agents, spec, { clock, deadlineMs: 1_000, signal });
    failing.stop = async () => {
      throw new Error("process group survived");
    };
    await expect(closeSession(failing, 0)).rejects.toThrow("process group survived");
  });

  it("closes per-run session resources when the session closes", async () => {
    const { agents, clock } = kernelHarness();
    const closed: string[] = [];
    const wrapped = sessionResourceAgents(
      agents,
      async ({ runId, provider }) => ({
        servers: [{ name: "browser", command: "browser-mcp", args: [], env: [] }],
        beginTurn: () => {},
        endTurn: () => {},
        close: async () => {
          closed.push(`${runId}:${provider}`);
        },
      }),
      "run-1",
      60_000,
      { idle: () => true, canRestore: () => false, reconnect: async () => {} },
    );
    const session = await openSession(wrapped, spec, {
      clock,
      deadlineMs: 1_000,
      signal: new AbortController().signal,
    });
    expect(agents.specs[0]?.mcpServers).toEqual([
      { name: "browser", command: "browser-mcp", args: [], env: [] },
    ]);
    await closeSession(session, 0);
    expect(closed).toEqual(["run-1:claude"]);
    expect((agents.sessions[0] as FakeSession).stops).toEqual([0]);
  });

  it("formats deadlines in the largest whole unit", () => {
    expect([7_200_000, 300_000, 30_000, 1_500].map(formatDuration)).toEqual([
      "2h",
      "5m",
      "30s",
      "1500ms",
    ]);
  });
});
