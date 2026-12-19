import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { AgentSession, AgentSpec } from "../../src/agents/index.js";
import { createHelperLedger } from "../../src/core/helper-ledger.js";
import { oneShot, recordHelperTurns } from "../../src/core/kernel/index.js";
import { privateRecordFs } from "../../src/core/records.js";
import type { FakeSession } from "../fakes.js";
import { kernelHarness } from "../support/kernel-harness.js";

const spec: AgentSpec = {
  name: "claude",
  command: ["agent", "--acp"],
  cwd: "/repo",
  usage: { surface: "project-chat", conversationId: "kept" },
};

function setup(script: (text: string, session: FakeSession) => "end_turn" | "hang" = () => "hang") {
  const { agents } = kernelHarness();
  agents.script = script;
  const controller = new AbortController();
  const overflows: number[] = [];
  const options = {
    promptId: "utility.chat-title" as const,
    helperKind: "chat-title" as const,
    outputLimit: 10,
    onOverflow: () => overflows.push(1),
  };
  return { agents, controller, overflows, options };
}

describe("kernel contract: oneShot (K1 + K2, deny-all K3)", () => {
  it("tags usage, denies every permission, collects a bounded reply and always stops the agent", async () => {
    const { agents, controller, overflows, options } = setup((_text, session) => {
      session.update({ type: "thought", text: "ignored" });
      session.update({ type: "message", text: "Hello " });
      session.update({ type: "message", text: "this chunk is far too long" });
      session.update({ type: "message", text: "you" });
      return "end_turn";
    });
    const result = await oneShot(agents, spec, "Title this", controller.signal, options);
    expect(result).toEqual({ stopReason: "end_turn", text: "Hello you" });
    expect(overflows).toHaveLength(1);
    expect(agents.specs[0]?.usage).toEqual({
      surface: "helper",
      conversationId: "kept",
      helperKind: "chat-title",
    });
    const session = agents.sessions[0] as FakeSession;
    expect(session.prompts).toEqual(["Title this"]);
    expect(session.stops).toEqual([1_000]);
    await expect(
      session.requestPermission({ toolCallId: "t", title: "Run", kind: "execute", options: [] }),
    ).resolves.toBe("deny");
  });

  it("keeps session notices out of the streamed and returned reply", async () => {
    const { agents, controller, overflows, options } = setup((_text, session) => {
      session.update({ type: "message", text: "Hello " });
      session.update({
        type: "notice",
        severity: "warning",
        title: "Budget",
        description: "90% full",
      });
      session.update({ type: "message", text: "you" });
      return "end_turn";
    });
    const chunks: string[] = [];
    const result = await oneShot(agents, spec, "Title this", controller.signal, {
      ...options,
      onText: (chunk) => chunks.push(chunk),
    });
    expect(result.text).toBe("Hello you");
    expect(chunks).toEqual(["Hello ", "you"]);
    expect(overflows).toEqual([]);
  });

  it("records what a helper was sent and what it answered, when a ledger is attached", async () => {
    const directory = await mkdtemp(join(tmpdir(), "helper-ledger-"));
    try {
      const { agents, controller, options } = setup((_text, session) => {
        session.update({ type: "message", text: "A title" });
        return "end_turn";
      });
      const ledger = createHelperLedger(privateRecordFs(), directory);
      recordHelperTurns(agents, ledger);
      await oneShot(agents, spec, "Title this", controller.signal, options);
      // Memory extraction keeps the hash of its prompt, not a second copy of the transcript.
      await oneShot(agents, spec, "Extract from this transcript", controller.signal, {
        ...options,
        promptId: "memory.checkpoint-extract",
        helperKind: "agent-memory",
        keepText: false,
      });
      await vi.waitFor(async () => expect(await ledger.recent(10)).toHaveLength(2));
      // A turn is written once its texts are kept, so the two may land in either order.
      const turns = await ledger.recent(10);
      const title = turns.find((turn) => turn.helperKind === "chat-title");
      const memory = turns.find((turn) => turn.helperKind === "agent-memory");
      expect(title).toMatchObject({
        promptId: "utility.chat-title",
        helperKind: "chat-title",
        stopReason: "end_turn",
        textKept: true,
        reply: { chars: 7 },
        message: {
          channel: "helper",
          from: { kind: "system" },
          to: { kind: "agent", role: "helper" },
          trace: { traceId: "kept", chatId: "kept" },
          parts: [{ promptId: "utility.chat-title", chars: 10 }],
        },
      });
      expect(await ledger.readBlob(title?.message.delivered.sha256 ?? "")).toBe("Title this");
      expect(await ledger.readBlob(title?.reply?.sha256 ?? "")).toBe("A title");
      expect(memory).toMatchObject({ textKept: false, message: { delivered: { chars: 28 } } });
      expect(memory?.reply).toBeUndefined();
      expect(await ledger.readBlob(memory?.message.delivered.sha256 ?? "")).toBeUndefined();
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("rejects an aborted turn at once with the signal's reason or the caller's error, then stops", async () => {
    const { agents, controller, options } = setup();
    const turn = oneShot(agents, spec, "Wait", controller.signal, options);
    await vi.waitFor(() => expect(agents.sessions[0]?.turnActive).toBe(true));
    controller.abort(new Error("timed out"));
    await expect(turn).rejects.toThrow("timed out");
    expect(agents.sessions[0]?.stops).toEqual([1_000]);

    const second = new AbortController();
    const fixed = oneShot(agents, spec, "Wait", second.signal, {
      ...options,
      abortError: () => new Error("cancelled or timed out"),
    });
    await vi.waitFor(() => expect(agents.sessions[1]?.turnActive).toBe(true));
    second.abort(new Error("hidden"));
    await expect(fixed).rejects.toThrow("cancelled or timed out");
    expect(agents.sessions[1]?.stops).toEqual([1_000]);
  });

  it("reports an agent that exits mid-turn only when the caller names the error", async () => {
    const { agents, controller, options } = setup();
    let exit!: () => void;
    const exited = new Promise<void>((resolve) => {
      exit = resolve;
    });
    const start = agents.start.bind(agents);
    agents.start = async (...args): Promise<AgentSession> => {
      const session = await start(...args);
      Object.defineProperty(session, "exited", { value: exited });
      return session;
    };
    const watched = oneShot(agents, spec, "Work", controller.signal, {
      ...options,
      exitError: () => new Error("helper exited"),
    });
    await vi.waitFor(() => expect(agents.sessions[0]?.turnActive).toBe(true));
    exit();
    await expect(watched).rejects.toThrow("helper exited");
    expect(agents.sessions[0]?.stops).toEqual([1_000]);
  });

  it("never starts an agent for an already aborted signal and stops nothing when start fails", async () => {
    const { agents, controller, options } = setup();
    controller.abort(new Error("already cancelled"));
    await expect(oneShot(agents, spec, "Never", controller.signal, options)).rejects.toThrow(
      "already cancelled",
    );
    expect(agents.specs).toEqual([]);

    agents.startError = new Error("provider missing");
    await expect(
      oneShot(agents, spec, "Never", new AbortController().signal, options),
    ).rejects.toThrow("provider missing");
    expect(agents.sessions).toEqual([]);
  });

  it("refuses a prompt that has no prompt catalog entry, before starting an agent", async () => {
    const { agents, controller, options } = setup();
    const uncatalogued = { ...options, promptId: "utility.not-catalogued" as "utility.chat-title" };
    await expect(oneShot(agents, spec, "Never", controller.signal, uncatalogued)).rejects.toThrow(
      "Unknown prompt catalog ID 'utility.not-catalogued'",
    );
    expect(agents.specs).toEqual([]);
  });

  it("stops an agent whose start completes after the signal aborted, without prompting it", async () => {
    const { agents, controller, options } = setup();
    let release!: () => void;
    agents.startGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    // The fake honours the gate but not the abort, like a provider that ignores cancellation.
    const start = agents.start.bind(agents);
    agents.start = (agentSpec) => start(agentSpec);
    const turn = oneShot(agents, spec, "Late", controller.signal, options);
    await vi.waitFor(() => expect(agents.specs).toHaveLength(1));
    controller.abort(new Error("gave up"));
    release();
    await expect(turn).rejects.toThrow("gave up");
    expect(agents.sessions[0]?.prompts).toEqual([]);
    expect(agents.sessions[0]?.stops).toEqual([1_000]);
  });
});
