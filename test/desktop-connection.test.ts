import { describe, expect, it, vi } from "vitest";
import { testAgentConnection } from "../src/application/agent-connection.js";
import { FakeAgents } from "./fakes.js";

const spec = { name: "fake", command: ["fake-acp"] as [string], cwd: "/db/.code60_workspace" };

describe("ACP connection probe", () => {
  it("opens a session, registers no permission handler, and stops without sending a prompt", async () => {
    const agents = new FakeAgents();
    const start = agents.start.bind(agents);
    const handlers: unknown[] = [];
    agents.start = async (...args) => {
      const session = await start(...args);
      const register = session.onPermission.bind(session);
      session.onPermission = (handler) => {
        handlers.push(handler);
        register(handler);
      };
      return session;
    };
    await testAgentConnection(agents, spec, new AbortController().signal);
    // Without a handler the ACP client cancels any request: a probe never allows (KB-ARCH-013).
    expect(handlers).toEqual([]);
    expect(agents.specs).toEqual([spec]);
    expect(agents.sessions[0]?.prompts).toEqual([]);
    expect(agents.sessions[0]?.stops).toEqual([1000]);
  });

  it("propagates ACP and authentication errors", async () => {
    const agents = new FakeAgents();
    agents.startError = new Error("Log in through the agent CLI");
    await expect(testAgentConnection(agents, spec, new AbortController().signal)).rejects.toThrow(
      "Log in",
    );
  });

  it("times out hung starts and supports cancellation", async () => {
    const agents = new FakeAgents();
    agents.startGate = new Promise(() => {});
    const aborted = vi.fn();
    const start = agents.start.bind(agents);
    agents.start = (spec, signal) => {
      signal?.addEventListener("abort", aborted, { once: true });
      return start(spec, signal);
    };
    await expect(
      testAgentConnection(agents, spec, new AbortController().signal, 10),
    ).rejects.toThrow("timed out");
    const controller = new AbortController();
    const test = testAgentConnection(agents, spec, controller.signal);
    controller.abort();
    await expect(test).rejects.toThrow("cancelled");
    expect(aborted).toHaveBeenCalledTimes(2);
  });
});
