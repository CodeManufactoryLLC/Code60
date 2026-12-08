import { describe, expect, it, vi } from "vitest";
import type { AgentSession, AgentSpec } from "../../src/agents/index.js";
import {
  closeSession,
  onSessionClose,
  openSession,
  SessionStartCancelledError,
  SessionStartTimeoutError,
} from "../../src/core/kernel/index.js";
import type { FakeSession } from "../fakes.js";
import { kernelHarness } from "../support/kernel-harness.js";

const spec: AgentSpec = { name: "claude", command: ["agent", "--acp"], cwd: "/repo" };
const controls = { idle: () => true, canRestore: () => true, reconnect: async () => {} };

function gate() {
  let release = () => {};
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

describe("kernel contract: sessions (K1)", () => {
  it("starts or restores a session and leaves no start timer behind", async () => {
    const { agents, clock } = kernelHarness();
    const started = await openSession(agents, spec, { clock, startTimeoutMs: 1_000 });
    expect(agents.specs).toEqual([spec]);
    const restored = await openSession(agents, spec, {
      clock,
      startTimeoutMs: 1_000,
      restoreId: started.sessionId,
    });
    expect(agents.restores).toEqual([{ spec, sessionId: started.sessionId }]);
    expect(restored.sessionId).toBe(started.sessionId);
    // A passed deadline must not touch a session that opened in time.
    await clock.advance(5_000);
    expect((started as FakeSession).stops).toEqual([]);

    const noRestore = { start: agents.start.bind(agents) };
    await expect(
      openSession(noRestore, spec, { clock, startTimeoutMs: 1_000, restoreId: "saved" }),
    ).rejects.toThrow("ACP restoration is unavailable");
  });

  it("rejects with the start deadline, keeping the agent's own failure as the cause", async () => {
    const { agents, clock } = kernelHarness();
    agents.startGate = new Promise(() => {});
    const opening = openSession(agents, spec, { clock, startTimeoutMs: 90_000 });
    const failed = expect(opening).rejects.toMatchObject({
      name: "SessionStartTimeoutError",
      message: "the agent did not start within 90s",
      timeoutMs: 90_000,
      cause: expect.objectContaining({ message: "agent start cancelled" }),
    });
    await vi.waitFor(() => expect(agents.specs).toHaveLength(1));
    await clock.advance(90_000);
    await failed;
    expect(agents.sessions).toEqual([]);
  });

  it("closes a session that arrives after the deadline or after the caller cancelled", async () => {
    for (const reason of ["timeout", "cancel"] as const) {
      const { agents, clock } = kernelHarness();
      const late = gate();
      const start = agents.start.bind(agents);
      // The agent ignores the abort and finishes starting anyway.
      agents.start = async (startSpec) => {
        await late.promise;
        return start(startSpec);
      };
      const cancel = new AbortController();
      const opening = openSession(agents, spec, {
        clock,
        startTimeoutMs: 1_000,
        signal: cancel.signal,
      });
      const failed = expect(opening).rejects.toBeInstanceOf(
        reason === "timeout" ? SessionStartTimeoutError : SessionStartCancelledError,
      );
      if (reason === "timeout") await clock.advance(1_000);
      else cancel.abort();
      late.release();
      await failed;
      expect(agents.sessions[0]?.stops).toEqual([0]);
    }
  });

  it("passes a failed start through unchanged and gives a pre-aborted signal to the agent", async () => {
    const { agents, clock } = kernelHarness();
    agents.startError = new Error("ACP authentication required");
    await expect(openSession(agents, spec, { clock, startTimeoutMs: 1_000 })).rejects.toThrow(
      "ACP authentication required",
    );
    agents.startError = undefined;
    const seen: boolean[] = [];
    const start = agents.start.bind(agents);
    agents.start = async (startSpec, signal) => {
      seen.push(signal?.aborted === true);
      return start(startSpec, signal);
    };
    await expect(
      openSession(agents, spec, { clock, startTimeoutMs: 1_000, signal: AbortSignal.abort() }),
    ).rejects.toBeInstanceOf(SessionStartCancelledError);
    expect(seen).toEqual([true]);
  });

  it("gives each physical session fresh resources and closes them with the session", async () => {
    const { agents, clock } = kernelHarness();
    const close = vi.fn(async () => {});
    const contexts: { runId: string; provider: string; cwd: string }[] = [];
    const resources = {
      runId: "run-1",
      turnTimeoutMs: 1_000,
      controls,
      factory: async (context: { runId: string; provider: string; cwd: string }) => {
        contexts.push({ runId: context.runId, provider: context.provider, cwd: context.cwd });
        return {
          servers: [{ name: "fixture", command: "/adapter", args: [], env: [] }],
          beginTurn() {},
          endTurn() {},
          close,
        };
      },
    };
    const session = await openSession(agents, spec, { clock, startTimeoutMs: 1_000, resources });
    expect(contexts).toEqual([{ runId: "run-1", provider: "claude", cwd: "/repo" }]);
    expect(agents.specs[0]?.mcpServers).toEqual([expect.objectContaining({ name: "fixture" })]);
    await closeSession(session, 0);
    expect(close).toHaveBeenCalledOnce();
    expect(agents.sessions[0]?.stops).toEqual([0]);
  });

  it("closeSession runs every disposer once, then always stops the process group", async () => {
    const { agents, clock } = kernelHarness();
    const session = await openSession(agents, spec, { clock, startTimeoutMs: 1_000 });
    const order: string[] = [];
    onSessionClose(session, () => order.push("listener"));
    onSessionClose(session, () => {
      throw new Error("disposer failed");
    });
    onSessionClose(session, () => order.push("timer"));
    const stop = session.stop.bind(session);
    (session as AgentSession).stop = async (grace) => {
      order.push(`stop:${grace}`);
      await stop(grace);
    };
    await closeSession(session, 250);
    expect(order).toEqual(["listener", "timer", "stop:250"]);
    // Disposers are spent; a second close only stops again.
    await closeSession(session, 0);
    expect(order).toEqual(["listener", "timer", "stop:250", "stop:0"]);

    const failing = await openSession(agents, spec, { clock, startTimeoutMs: 1_000 });
    let disposed = false;
    onSessionClose(failing, () => {
      disposed = true;
    });
    (failing as AgentSession).stop = async () => {
      throw new Error("could not signal the process group");
    };
    await expect(closeSession(failing)).rejects.toThrow("could not signal the process group");
    expect(disposed).toBe(true);
  });
});
