import { describe, expect, it } from "vitest";
import type { AgentSession, StopReason } from "../../src/agents/index.js";
import { promptTurn } from "../../src/core/kernel/turns.js";

/** A session whose exit promise counts the listeners attached to it. */
function session(answer: () => Promise<StopReason>) {
  let exit!: () => void;
  const exited = new Promise<void>((resolve) => {
    exit = resolve;
  });
  let listeners = 0;
  const counted = {
    // biome-ignore lint/suspicious/noThenProperty: counts listeners on a promise stand-in.
    then(...args: Parameters<Promise<void>["then"]>) {
      listeners++;
      return exited.then(...args);
    },
  } as Promise<void>;
  const value = { exited: counted, prompt: answer } as unknown as AgentSession;
  return { value, exit, listeners: () => listeners };
}

const exitError = () => new Error("agent exited");

describe("kernel contract: promptTurn exit listener", () => {
  it("attaches one exit listener per session over many turns", async () => {
    const agent = session(async () => "end_turn");
    for (let turn = 0; turn < 50; turn++)
      await expect(
        promptTurn(agent.value, "next", new AbortController().signal, { exitError }),
      ).resolves.toBe("end_turn");
    expect(agent.listeners()).toBe(1);
  });

  it("rejects the turn that is waiting when the agent exits, and every turn after it", async () => {
    const agent = session(() => new Promise<StopReason>(() => {}));
    const signal = new AbortController().signal;
    const waiting = promptTurn(agent.value, "hang", signal, { exitError });
    agent.exit();
    await expect(waiting).rejects.toThrow("agent exited");
    await expect(promptTurn(agent.value, "again", signal, { exitError })).rejects.toThrow(
      "agent exited",
    );
    expect(agent.listeners()).toBe(1);
  });

  it("does not listen for exit without an exit error, and a turn ended by abort stops waiting", async () => {
    const agent = session(() => new Promise<StopReason>(() => {}));
    const controller = new AbortController();
    const plain = promptTurn(agent.value, "hang", controller.signal);
    expect(agent.listeners()).toBe(0);
    const watched = promptTurn(agent.value, "hang", controller.signal, { exitError });
    controller.abort(new Error("stopped"));
    await expect(plain).rejects.toThrow("stopped");
    await expect(watched).rejects.toThrow("stopped");
    // The aborted turn no longer waits, so a later exit reaches nothing it left behind.
    agent.exit();
    expect(agent.listeners()).toBe(1);
  });
});
