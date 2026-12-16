import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DEFAULT_PERMISSIONS } from "../src/core/config.js";
import { createOrchestrator } from "../src/core/orchestrator.js";
import type { SessionResourceControls } from "../src/core/session-resources.js";
import { FakeAgents, FakeClock, FakeGit, FakeProcesses, MemoryStore } from "./fakes.js";

let directory: string;
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "code60-reconnect-"));
});
afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});
async function fixture(extra = false) {
  const agents = new FakeAgents();
  const records = new MemoryStore();
  const captured: SessionResourceControls[] = [];
  const cleanup = vi.fn(async () => {});
  const original = agents.restore.bind(agents);
  vi.spyOn(agents, "restore").mockImplementation(async (...args) =>
    Object.assign(await original(...args), { restoreSupported: true }),
  );
  const orch = await createOrchestrator(
    {
      agents,
      store: records,
      processes: new FakeProcesses(),
      clock: new FakeClock(),
      git: new FakeGit(),
      ownerPid: 42,
      newRunId: () => "r1",
    },
    {
      mode: "interactive",
      prompt: "",
      agents: [{ name: "fixture", config: { command: ["fixture"] } }],
      base: "c0ffee",
      repoDir: directory,
      worktreeRoot: join(directory, "trees"),
      turnTimeoutMs: 120000,
      maxParallel: 1,
      policy: DEFAULT_PERMISSIONS,
      ...(extra
        ? {
            env: { SAFE: "captured" },
            mcpServers: [{ name: "existing", command: "/fixed", args: [], env: [] }],
          }
        : {}),
      sessionResources: async ({ controls }) => {
        captured.push(controls);
        return { servers: [], beginTurn() {}, endTurn() {}, close: cleanup };
      },
    },
  );
  orch.start();
  await vi.waitFor(() => expect(orch.runs()[0]?.status).toBe("idle"));
  const controls = captured[0]!;
  return { agents, records, captured, cleanup, orch, controls };
}
it.each([false, true])(
  "replaces idle ACP resources with fresh restoration authority without replay (configured=%s)",
  async (extra) => {
    const f = await fixture(extra);
    try {
      expect(f.controls.idle()).toBe(true);
      expect(f.controls.canRestore()).toBe(false);
      await expect(f.controls.reconnect()).rejects.toThrow("idle");
      Object.assign(f.agents.sessions[0]!, { restoreSupported: true });
      expect(f.controls.canRestore()).toBe(true);
      await f.controls.reconnect();
      expect(f.agents.restores[0]?.sessionId).toBe(f.agents.sessions[0]?.sessionId);
      expect(f.captured).toHaveLength(2);
      expect(f.cleanup).toHaveBeenCalledOnce();
      expect(f.agents.sessions.flatMap((session) => session.prompts)).toEqual([]);
      expect(f.orch.runs()[0]?.status).toBe("idle");
      expect(f.controls.canRestore()).toBe(true);
      expect(await f.orch.reply("r1", "fresh authorized work")).toBe(true);
      await vi.waitFor(() => expect(f.orch.runs()[0]?.status).toBe("idle"));
      expect(f.agents.sessions[1]?.prompts).toEqual(["fresh authorized work"]);
    } finally {
      await f.orch.shutdown();
    }
  },
);
it("refuses active turns, mode changes and shutdown rather than replaying work", async () => {
  const f = await fixture();
  try {
    const raw = f.agents.sessions[0]!;
    Object.assign(raw, { restoreSupported: true });
    f.agents.script = () => "hang"; // The existing session's script is captured; install a fresh one.
    await f.controls.reconnect();
    const current = f.agents.sessions[1]!;
    expect(await f.orch.reply("r1", "active")).toBe(true);
    expect(f.controls.idle()).toBe(false);
    await expect(f.controls.reconnect()).rejects.toThrow("idle");
    current.endTurn("end_turn");
    await vi.waitFor(() => expect(f.orch.runs()[0]?.status).toBe("idle"));
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const state = {
      model: null,
      usage: null,
      modes: {
        source: "config" as const,
        confirmed: true,
        reportedAt: "2026-11-24T00:00:00.000Z",
        controls: [
          {
            id: "permissions",
            name: "Permissions",
            currentValue: "ask",
            options: [{ value: "ask", name: "Ask" }],
          },
        ],
      },
    };
    Object.assign(current, { setMode: async () => gate, sessionState: state });
    current.update({ type: "sessionState", state });
    const changing = f.orch.setMode("r1", {
      source: "config",
      configId: "permissions",
      value: "ask",
    });
    expect(f.controls.idle()).toBe(false);
    await expect(f.controls.reconnect()).rejects.toThrow("idle");
    release();
    await changing;
    await f.orch.shutdown();
    expect(f.controls.idle()).toBe(false);
    await expect(f.controls.reconnect()).rejects.toThrow("idle");
  } finally {
    await f.orch.shutdown();
  }
});
it.each(["restore", "stop"] as const)(
  "settles a failed %s without replay and retains cleanup ownership",
  async (stage) => {
    const f = await fixture();
    const raw = f.agents.sessions[0]!;
    Object.assign(raw, { restoreSupported: true });
    if (stage === "restore") f.agents.restoreError = new Error("synthetic restoration failure");
    else vi.spyOn(raw, "stop").mockRejectedValueOnce(new Error("synthetic cleanup failure"));
    await expect(f.controls.reconnect()).rejects.toThrow("start a new session");
    await vi.waitFor(() => expect(f.orch.runs()[0]?.status).toBe("failed"));
    expect(f.agents.sessions.flatMap((session) => session.prompts)).toEqual([]);
    expect(f.controls.idle()).toBe(false);
    await f.orch.shutdown();
  },
);

it("rejects finish() during reconnect and cleans up without orphaning on graceful shutdown(false)", async () => {
  const f = await fixture();
  const raw = f.agents.sessions[0];
  if (!raw) throw new Error("Missing session");
  Object.assign(raw, { restoreSupported: true });
  let releaseRestore!: () => void;
  const restoreGate = new Promise<void>((resolve) => {
    releaseRestore = resolve;
  });
  let restoreStarted!: () => void;
  const started = new Promise<void>((resolve) => {
    restoreStarted = resolve;
  });
  const origRestore = f.agents.restore.bind(f.agents);
  f.agents.restore = async (spec, id, _signal) => {
    restoreStarted();
    await restoreGate;
    // Simulate a provider whose restore ignores signal and resolves a fresh session late.
    return origRestore(spec, id, new AbortController().signal);
  };

  const reconnecting = f.controls.reconnect();
  await started;
  expect(() => f.orch.finish("r1")).toThrow(/idle/);

  const shuttingDown = f.orch.shutdown(false);
  releaseRestore();
  await expect(reconnecting).rejects.toThrow(/cancelled during shutdown/);
  await shuttingDown;

  expect(f.orch.runs()[0]?.status).toBe("finished");
  expect(f.agents.sessions).toHaveLength(2);
  expect(f.agents.sessions[1]?.stops).toContain(0);
  expect(f.records.records.get("r1")?.agentPid).toBe(f.agents.sessions[0]?.pid);
});

it("cancels reconnect cleanly when shutdown(false) arrives while stopping the previous session", async () => {
  const f = await fixture();
  const raw = f.agents.sessions[0];
  if (!raw) throw new Error("Missing session");
  Object.assign(raw, { restoreSupported: true });
  let releaseStop!: () => void;
  const stopGate = new Promise<void>((resolve) => {
    releaseStop = resolve;
  });
  let stopEntered!: () => void;
  const entered = new Promise<void>((resolve) => {
    stopEntered = resolve;
  });
  const origStop = raw.stop.bind(raw);
  raw.stop = async (graceMs) => {
    stopEntered();
    await stopGate;
    return origStop(graceMs);
  };

  const reconnecting = f.controls.reconnect();
  await entered;
  const shuttingDown = f.orch.shutdown(false);
  releaseStop();
  await expect(reconnecting).rejects.toThrow(/cancelled during shutdown/);
  await shuttingDown;
  expect(f.orch.runs()[0]?.status).toBe("finished");
  expect(f.agents.sessions).toHaveLength(1);
});
it("saves a script's tool calls under the call that ran it, without the mark that ties them", async () => {
  const f = await fixture();
  try {
    const session = f.agents.sessions[0]!;
    session.update({
      type: "toolCall",
      toolCallId: "t1",
      title: "code60_execute",
      kind: "other",
      status: "in_progress",
      mcp: { server: "code60_script" },
      codeMode: { key: "k1" },
    });
    const call = { script: "s1", key: "k1", index: 0, server: "docs", tool: "search" };
    f.controls.scriptCall?.({ ...call, status: "in_progress" });
    f.controls.scriptCall?.({ ...call, status: "ok", durationMs: 7 });
    const saved = await vi.waitFor(() => {
      const events = f.records.events.filter(
        (event) => event.type === "toolCall" || event.type === "scriptCall",
      );
      expect(events).toHaveLength(3);
      return events;
    });
    expect(saved.map(({ runId: _run, at: _at, seq: _seq, ...body }) => body)).toEqual([
      {
        type: "toolCall",
        toolCallId: "t1",
        title: "code60_execute",
        kind: "other",
        status: "in_progress",
        mcp: { server: "code60_script" },
      },
      {
        type: "scriptCall",
        script: "s1",
        index: 0,
        toolCallId: "t1",
        ...serverTool,
        status: "in_progress",
      },
      {
        type: "scriptCall",
        script: "s1",
        index: 0,
        toolCallId: "t1",
        ...serverTool,
        status: "ok",
        durationMs: 7,
      },
    ]);
    expect(JSON.stringify(f.records.events)).not.toContain("codeMode");
  } finally {
    await f.orch.shutdown();
  }
});
const serverTool = { server: "docs", tool: "search" };
it("forgets a script call its cancelled turn left open", async () => {
  const f = await fixture();
  try {
    f.agents.script = (_text, session) => {
      session.update({
        type: "toolCall",
        toolCallId: "t1",
        title: "code60_execute",
        kind: "other",
        status: "in_progress",
        mcp: { server: "code60_script" },
        codeMode: { key: "k1" },
      });
      return "hang";
    };
    Object.assign(f.agents.sessions[0]!, { script: f.agents.script });
    expect(await f.orch.reply("r1", "run a script")).toBe(true);
    await vi.waitFor(() => expect(f.agents.sessions[0]?.turnActive).toBe(true));
    expect(f.orch.cancelTurn("r1")).toBe(true);
    await vi.waitFor(() => expect(f.orch.runs()[0]?.status).toBe("idle"));
    // The provider never closed `t1`; after the turn a script with its key is not tied to it.
    f.controls.scriptCall?.({
      script: "late",
      key: "k1",
      index: 0,
      server: "docs",
      tool: "search",
      status: "in_progress",
    });
    const late = await vi.waitFor(() => {
      const event = f.records.events.find(
        (item) => item.type === "scriptCall" && item.script === "late",
      );
      expect(event).toBeDefined();
      return event;
    });
    expect(late).not.toHaveProperty("toolCallId");
  } finally {
    await f.orch.shutdown();
  }
});
