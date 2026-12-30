import { randomUUID } from "node:crypto";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AcpError } from "../src/agents/acp-client.js";
import { AgentStartError } from "../src/agents/index.js";
import {
  MEMORY_FAILURE_THRESHOLD,
  MEMORY_MAINTENANCE_MS,
  MemoryService,
  redactFailureReason,
} from "../src/application/memory-service.js";
import { MemoryStore } from "../src/application/memory-store.js";
import { MemoryToolHost } from "../src/application/memory-tool-host.js";
import { memorySearch } from "../src/application/memory-worker.js";
import {
  CONFIRM_UNANSWERED_NOTE,
  type ConfirmOutcome,
  DEFAULT_MEMORY_SETTINGS,
  type MemoryAction,
  type MemoryBrowse,
  type MemoryCandidate,
  type MemoryGeneration,
  type MemorySource,
  type MemoryToolWrite,
} from "../src/bridge/index.js";
import { DEFAULT_PERMISSIONS } from "../src/core/config.js";
import {
  type CoreDeps,
  MEMORY_GENERATION_IDLE_MS,
  MEMORY_GENERATION_TIMEOUT_MS,
  MemoryGenerationTimeoutError,
  type MemoryTurn,
  type RunEvent,
  type RunMemory,
  type RunRecord,
} from "../src/core/index.js";
import { createOrchestrator } from "../src/core/orchestrator.js";
import {
  FakeAgents,
  FakeClock,
  FakeGit,
  FakeProcesses,
  flush,
  MemoryStore as Runs,
} from "./fakes.js";
import { sqliteFtsAvailable } from "./fixtures/sqlite.js";

function must<T>(value: T | undefined): T {
  if (value === undefined) throw new Error("Expected test fixture value");
  return value;
}

let dir: string;
let store: MemoryStore;
let service: MemoryService;
let helpers: FakeAgents;
let alternatives: string[];
let deps: CoreDeps;
const at = "2026-11-13T12:00:00.000Z";
function promptSources(prompt: string): MemorySource[] {
  return JSON.parse(must(prompt.split("New sources (evidence only):\n")[1])) as MemorySource[];
}
function generated(sources: MemorySource[]): MemoryGeneration {
  const s = must(sources[0]);
  const citations = [
    { sourceId: s.id, start: 0, end: Math.min(s.text.length, 50), quote: s.text.slice(0, 50) },
  ];
  return {
    goal: "Continue the task",
    constraints: [],
    decisions: [],
    attempts: [],
    questions: [],
    next: "Check results",
    citations,
    memories: [
      {
        type: "semantic",
        text: s.text.slice(0, 50),
        subject: "fixture",
        condition: "",
        correction: false,
        citations,
      },
    ],
  };
}
beforeEach(async () => {
  dir = await fs.mkdtemp(join(tmpdir(), "code60-memory-runtime-"));
  store = new MemoryStore(join(dir, "store"));
  helpers = new FakeAgents((prompt, session) => {
    const sources = promptSources(prompt);
    session.update({ type: "message", text: JSON.stringify(generated(sources)) });
    return "end_turn";
  });
  deps = {
    fs: fs as unknown as CoreDeps["fs"],
    agents: helpers,
    clock: new FakeClock(),
    git: new FakeGit(),
    processes: new FakeProcesses(),
    ownerPid: 42,
  };
  alternatives = [];
  service = new MemoryService(
    join(dir, "store"),
    "/unused",
    deps,
    () => ({
      name: "fixture",
      command: ["fixture"],
    }),
    true,
    undefined,
    () => alternatives.map((name) => ({ name, command: [name] })),
  );
  Object.assign(service.limits, {
    capacity: 2048,
    recallTokens: 4000,
    cadenceSeconds: 3600,
  });
  store.configure(service.settings);
  vi.spyOn(service, "call").mockImplementation(async (op: string, ...args: unknown[]) => {
    switch (op) {
      case "register":
        return store.register(String(args[0]), String(args[1]), args[2] as string | null);
      case "append":
        return store.append(
          String(args[0]),
          String(args[1]),
          args[2] as MemorySource[],
          Boolean(args[3]),
        );
      case "range":
        return store.range(String(args[0]));
      case "publish":
        return store.publish(
          String(args[0]),
          Number(args[1]),
          Number(args[2]),
          args[3] as MemoryGeneration,
          String(args[4]),
          args[5] as string | undefined,
        );
      case "checkpoint":
        return store.checkpoint(String(args[0]));
      case "tail":
        return store.tail(String(args[0]));
      case "rewind":
        return store.rewind(String(args[0]), Number(args[1]));
      case "used":
        return store.markUsed(args[0] as string[]);
      case "snapshot":
        return { ...store.snapshot(), indexFailed: false };
      case "retention-preview":
        return store.previewRetention(Number(args[0]));
      case "configure":
        return store.configure(
          args[0] as typeof DEFAULT_MEMORY_SETTINGS,
          args[1] as string | undefined,
        );
      case "maintain":
        return store.expireBatch();
      case "browse":
        return store.browse(args[0] as MemoryBrowse);
      case "detail":
        return store.detail(String(args[0]));
      case "action":
        return store.action(args[0] as MemoryAction);
      case "remember":
        return store.remember(
          String(args[0]),
          args[1] as Omit<MemoryCandidate, "citations">,
          String(args[2]),
        );
      case "visible":
        return store.visible(String(args[0]), [], args[2] as Parameters<MemoryStore["visible"]>[2]);
      case "scoped":
        return store.scoped(String(args[0]), [], String(args[2]));
      case "reindex":
        return store.reindex();
      case "search":
        return memorySearch(store, String(args[0]), String(args[1]), async () => {
          throw new Error("offline");
        });
      default:
        throw new Error(`Unexpected operation ${op}`);
    }
  });
  await service.snapshot();
});
afterEach(async () => {
  await service.close();
  vi.useRealTimers();
  store.close();
  vi.restoreAllMocks();
  await fs.rm(dir, { recursive: true, force: true });
});
function runtime(
  role: "relay" | "project" | "worker" = "relay",
  project: string | null = null,
): RunMemory {
  return must(service.attach(deps, role, project).memory)({ id: randomUUID() } as RunRecord, dir);
}
const turn = (text = "Continue"): MemoryTurn => ({
  text,
  delivered: text,
  turn: 2,
  usage: null,
});
function emit(memory: RunMemory, body: Omit<RunEvent, "runId" | "at"> | Record<string, unknown>) {
  memory.event({ ...body, at, runId: "fixture" } as RunEvent);
}
function exchange(memory: RunMemory, text = "Redis cache uses local storage.") {
  emit(memory, { type: "prompt", turn: 1, text });
  emit(memory, { type: "message", text: "a".repeat(4500) });
  emit(memory, { type: "turnEnd", turn: 1, stopReason: "end_turn", outcome: "finished" });
}
describe.skipIf(!sqliteFtsAvailable())("scoped runtime memory and handoff", () => {
  it("continues a short send across rollover after the primary refuses a checkpoint", async () => {
    alternatives = ["fixture", "codex", "other"];
    const respond = helpers.script;
    helpers.script = (text, session) =>
      session.spec?.name === "fixture"
        ? new AcpError("Usage limit", false, undefined, true)
        : respond(text, session);
    service.settings.enabled = false;
    const memory = runtime();
    exchange(memory);
    const prepared = await memory.prepare(
      { ...turn("test"), usage: { used: 1800, size: 2048, reportedAt: at } },
      new AbortController().signal,
    );
    expect(prepared.rollover).toBe(true);
    expect(prepared.context).toContain("Continue the task");
    expect(helpers.specs.map((spec) => spec.name)).toEqual(["fixture", "codex"]);
    expect(helpers.sessions[1]?.prompts).toEqual(helpers.sessions[0]?.prompts);
    expect(helpers.sessions.map((s) => s.stops)).toEqual([[1000], [1000]]);
    expect(store.browse({}).records).toEqual([]);
    memory.dispose();
  });
  it("lets a streaming fallback finish past two minutes while bounding the whole checkpoint", async () => {
    vi.useFakeTimers();
    alternatives = ["codex"];
    service.settings.enabled = false;
    const memory = runtime();
    exchange(memory);
    helpers.script = (_, session) =>
      session.spec?.name === "fixture"
        ? new AcpError("Usage limit", false, undefined, true)
        : "hang";
    const signal = new AbortController().signal;
    const preparing = memory.prepare(turn(), signal);
    await vi.waitFor(() => expect(helpers.sessions[1]?.turnActive).toBe(true));
    const session = must(helpers.sessions[1]);
    const reply = JSON.stringify(generated(promptSources(must(session.prompts[0]))));
    const step = MEMORY_GENERATION_IDLE_MS * 0.75;
    await vi.advanceTimersByTimeAsync(step);
    session.update({ type: "message", text: reply.slice(0, 10) });
    await vi.advanceTimersByTimeAsync(step);
    expect(session.turnActive).toBe(true);
    session.update({ type: "message", text: reply.slice(10) });
    session.endTurn("end_turn");
    const prepared = await preparing;
    expect(prepared.context).toContain("Continue the task");
    prepared.validate?.();
    expect((await memory.prepare(turn(), signal)).rollover).toBe(false);
    expect(helpers.sessions.map((s) => s.stops)).toEqual([[1000], [1000]]);

    const bounded = expect(service.summarize([], "", signal)).rejects.toBeInstanceOf(
      MemoryGenerationTimeoutError,
    );
    await vi.waitFor(() => expect(helpers.sessions[3]?.turnActive).toBe(true));
    const streaming = must(helpers.sessions[3]);
    for (let elapsed = step; elapsed < MEMORY_GENERATION_TIMEOUT_MS; elapsed += step) {
      await vi.advanceTimersByTimeAsync(step);
      expect(streaming.turnActive).toBe(true);
      streaming.update({ type: "message", text: "x" });
    }
    await vi.advanceTimersByTimeAsync(MEMORY_GENERATION_TIMEOUT_MS % step);
    await bounded;
    expect(streaming.stops).toEqual([1000]);
    memory.dispose();
  });

  it("splits stalled continuity in order without publishing or losing sources", async () => {
    vi.useFakeTimers();
    service.settings.enabled = false;
    const memory = runtime();
    exchange(memory, "x".repeat(12_000));
    const respond = helpers.script;
    helpers.script = (text, session) =>
      helpers.sessions.length === 1 ? "hang" : respond(text, session);
    const signal = new AbortController().signal;
    const preparing = memory.prepare(turn(), signal);
    await vi.waitFor(() => expect(helpers.sessions[0]?.turnActive).toBe(true));
    await vi.advanceTimersByTimeAsync(MEMORY_GENERATION_IDLE_MS);
    const prepared = await preparing;
    const [whole, ...parts] = helpers.sessions.map((s) => must(s.prompts[0]));
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.flatMap(promptSources)).toEqual(promptSources(must(whole)));
    expect(parts[1]).toContain("Continue the task");
    expect(prepared.context).toContain("Continue the task");
    expect(helpers.sessions.every((s) => s.stops.length === 1)).toBe(true);
    expect(store.snapshot().conversations).toEqual([]);
    prepared.validate?.();
    expect((await memory.prepare(turn(), signal)).rollover).toBe(false);
    memory.dispose();
  });

  it("never splits a cancelled or oversized reply and keeps the full page for a later send", async () => {
    service.settings.enabled = false;
    const memory = runtime();
    exchange(memory);
    const respond = helpers.script;
    const abort = new AbortController();
    helpers.script = () => {
      abort.abort();
      return "hang";
    };
    await expect(memory.prepare(turn(), abort.signal)).rejects.toMatchObject({
      name: "AbortError",
    });
    const signal = new AbortController().signal;
    helpers.script = (_, session) => {
      session.update({ type: "message", text: "x".repeat(64_001) });
      return "hang";
    };
    await expect(memory.prepare(turn(), signal)).rejects.toThrow("Memory output exceeds its limit");
    helpers.script = respond;
    const prepared = await memory.prepare(turn(), signal);
    expect(prepared.context).toContain("Continue the task");
    expect(helpers.sessions).toHaveLength(3);
    expect(helpers.sessions.map((s) => s.prompts)).toEqual(
      Array(3).fill(must(helpers.sessions[0]).prompts),
    );
    memory.dispose();
  });

  it("bounds retries after learning stalls and resumes with smaller pages on the next send", async () => {
    vi.useFakeTimers();
    const memory = runtime();
    exchange(memory, "y".repeat(16_000));
    const respond = helpers.script;
    helpers.script = () => "hang";
    const signal = new AbortController().signal;
    const stalled = expect(memory.prepare(turn(), signal)).rejects.toBeInstanceOf(
      MemoryGenerationTimeoutError,
    );
    for (const index of [0, 1, 2]) {
      await vi.waitFor(() => expect(helpers.sessions[index]?.turnActive).toBe(true));
      await vi.advanceTimersByTimeAsync(MEMORY_GENERATION_IDLE_MS);
    }
    await stalled;
    const [original, first, second] = helpers.sessions.map((s) =>
      promptSources(must(s.prompts[0])),
    );
    expect(must(first).length).toBeLessThan(must(original).length);
    expect(must(second).length).toBeLessThan(must(first).length);
    const cid = must(store.snapshot().conversations[0]).id;
    expect(store.checkpoint(cid)).toBe("");
    helpers.script = respond;
    const prepared = await memory.prepare(turn(), signal);
    expect(prepared.rollover).toBe(true);
    expect(prepared.context).toContain("Continue the task");
    const pages = helpers.sessions.slice(3).map((s) => promptSources(must(s.prompts[0])));
    expect(pages.flat().map((s) => s.id)).toEqual(must(original).map((s) => s.id));
    expect(store.checkpoint(cid)).toBe("");
    prepared.validate?.();
    expect((await memory.prepare(turn(), signal)).rollover).toBe(false);
    memory.dispose();
  });

  it("visits each eligible provider once and stops on exhaustion", async () => {
    alternatives = ["fixture", "second", "second", "third"];
    helpers.startError = new AgentStartError("Cannot start", "");
    await expect(service.summarize([], "", new AbortController().signal)).rejects.toThrow(
      "Cannot start",
    );
    expect(helpers.specs.map((spec) => spec.name)).toEqual(["fixture", "second", "third"]);
  });
  it("does not retry uncertain failures, invalid output, or a cancelled checkpoint", async () => {
    alternatives = ["codex"];
    const abort = new AbortController();
    helpers.script = () => new AcpError("ACP request failed", false, "rate_limit");
    await expect(service.summarize([], "", abort.signal)).rejects.toThrow("ACP request failed");
    helpers.script = () => "end_turn";
    await expect(service.summarize([], "", abort.signal)).rejects.toThrow("invalid JSON");
    helpers.script = () => {
      abort.abort();
      return new AcpError("Usage limit", false, undefined, true);
    };
    await expect(service.summarize([], "", abort.signal)).rejects.toThrow();
    expect(helpers.specs.map((spec) => spec.name)).toEqual(["fixture", "fixture", "fixture"]);
  });
  it("invalidates prepared recalled context only for the rewound conversation", async () => {
    const key = "rewound-conversation";
    const memory = must(service.attach(deps, "relay", null, key).memory)(
      { id: randomUUID() } as RunRecord,
      dir,
    );
    exchange(memory, "Discarded cache setting.");
    const prepared = await memory.prepare(turn(), new AbortController().signal);
    expect(prepared.context).toContain("Discarded cache setting");
    const decision = await memory.prepare(
      { ...turn(), recall: false },
      new AbortController().signal,
    );
    expect(decision.used).toEqual([]);
    expect(decision.context).toContain("Historical continuity checkpoint");
    const other = runtime("project");
    const unrelated = await other.prepare(turn(), new AbortController().signal);
    await service.rewind(`relay:${key}`, 1);
    expect(() => prepared.validate?.()).toThrow("changed");
    expect(() => unrelated.validate?.()).not.toThrow();
    const fresh = await memory.prepare(turn(), new AbortController().signal);
    expect(fresh.context).toBe("");
    expect(fresh.rollover).toBe(true);
    memory.dispose();
    other.dispose();
  });
  it.each([
    { used: 95000, enabled: false },
    { used: 1000, enabled: false },
    { used: 95000, enabled: true },
    { used: 1000, enabled: true },
  ])(
    "retains explicit restored continuity from $used tokens with Memory $enabled without learning old text",
    async ({ used, enabled }) => {
      await service.action(
        { type: "configure", settings: { ...DEFAULT_MEMORY_SETTINGS, enabled } },
        async () => true,
      );
      const m = runtime();
      m.restore?.("Recovered constraint: preserve the old schema and unresolved failure.");
      const first = await m.prepare(
        { ...turn(), usage: { used, size: 128000, reportedAt: at } },
        new AbortController().signal,
      );
      if (used === 1000) {
        expect(first.rollover).toBe(false);
        first.validate?.();
        exchange(m, "A new live exchange");
        expect(
          (
            await m.prepare(
              { ...turn(), usage: { used: 95000, size: 128000, reportedAt: at } },
              new AbortController().signal,
            )
          ).rollover,
        ).toBe(true);
      } else expect(first.rollover).toBe(true);
      expect(helpers.sessions[0]?.prompts[0]).toContain(
        "Recovered constraint: preserve the old schema",
      );
      expect(store.snapshot().count).toBe(0);
      if (!enabled) expect(store.snapshot().conversations).toEqual([]);
      for (const conversation of store.snapshot().conversations)
        expect(
          store
            .range(conversation.id)
            .sources.map((source) => source.text)
            .join("\n"),
        ).not.toContain("Recovered constraint");
      m.dispose();
    },
  );
  it("preserves completed On-mode exchanges while an unrelated reindex mutation is pending", async () => {
    service.limits.capacity = 32000;
    const a = runtime();
    const b = runtime();
    emit(a, { type: "prompt", turn: 1, text: "Started before reindex" });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const stop = vi.spyOn(service, "stopJobs").mockImplementation(() => gate);
    const pending = service.action({ type: "reindex" }, async () => true);
    await vi.waitFor(() => expect(stop).toHaveBeenCalled());
    emit(a, { type: "message", text: "Completed during reindex" });
    emit(a, { type: "turnEnd", turn: 1, stopReason: "end_turn", outcome: "finished" });
    exchange(b, "Started during reindex");
    await vi.waitFor(() => expect(store.snapshot().conversations).toHaveLength(2));
    release();
    await pending;
    expect(
      store
        .snapshot()
        .conversations.map((c) => store.range(c.id).sources.length)
        .sort(),
    ).toEqual([2, 3]);
    a.dispose();
    b.dispose();
    stop.mockRestore();
  });
  it("settles a cancelled queued continuity request before an unrelated active helper finishes", async () => {
    const source: MemorySource = {
      id: randomUUID(),
      conversationId: randomUUID(),
      role: "human",
      at,
      ordinal: 1,
      start: 0,
      text: "Live context",
    };
    helpers.startGate = new Promise<void>(() => {});
    const first = new AbortController();
    const active = service.summarize([source], "", first.signal);
    const activeRejected = expect(active).rejects.toThrow();
    await vi.waitFor(() => expect(helpers.specs).toHaveLength(1));
    const second = new AbortController();
    const queued = service.summarize([source], "", second.signal);
    const queuedRejected = expect(queued).rejects.toThrow(/cancelled/i);
    second.abort();
    await queuedRejected;
    expect(helpers.specs).toHaveLength(1);
    first.abort();
    await activeRejected;
  });
  it("continues after forgetting without requiring deleted checkpoints", async () => {
    const m = runtime();
    exchange(m);
    await m.prepare(turn(), new AbortController().signal);
    await service.action({ type: "forget-scope", projectId: null }, async () => true);
    const next = await m.prepare(turn(), new AbortController().signal);
    expect(next.rollover).toBe(true);
    expect(next.warning).toContain("forgotten");
    expect(next.context).toBe("");
    exchange(m);
    expect((await m.prepare(turn(), new AbortController().signal)).rollover).toBe(true);
    m.dispose();
  });
  it("fits a full Relay history window and many contract-bearing turns at default capacity", async () => {
    service.limits.capacity = 128000;
    const m = runtime();
    const contract = "Operating contract line.\n".repeat(240);
    const history = "😀文line\n".repeat(8000);
    const first = await m.prepare(
      { text: "Hello", delivered: `${contract}${history}Hello`, turn: 1, usage: null },
      new AbortController().signal,
    );
    expect(first.rollover).toBe(false);
    emit(m, { type: "prompt", turn: 1, text: "Hello" });
    for (let index = 2; index <= 12; index++) {
      const next = await m.prepare(
        { text: "Next", delivered: `${contract}Next`, turn: index, usage: null },
        new AbortController().signal,
      );
      expect(next.rollover).toBe(false);
      emit(m, { type: "prompt", turn: index, origin: "automatic", text: "Next" });
    }
    m.dispose();
  });
  it("counts automatic updates toward fallback capacity without capturing their text", async () => {
    const m = runtime();
    emit(m, { type: "prompt", turn: 1, origin: "automatic", text: "x".repeat(4500) });
    emit(m, { type: "turnEnd", turn: 1, stopReason: "end_turn", outcome: "finished" });
    expect((await m.prepare(turn(), new AbortController().signal)).rollover).toBe(true);
    expect(store.range(must(store.snapshot().conversations[0]).id).sources).toEqual([]);
    m.dispose();
  });
  it.each(["register", "range"])(
    "keeps reported-capacity handoff independent of %s storage failures and Memory Off",
    async (failed) => {
      const original = must(vi.mocked(service.call).getMockImplementation());
      vi.spyOn(service, "call").mockImplementation(async (op, ...args) => {
        if (op === failed) throw new Error("storage unavailable");
        return original(op, ...args);
      });
      const m = runtime();
      exchange(m);
      const request = { ...turn(), usage: { used: 8000, size: 8192, reportedAt: at } };
      const prepared = await m.prepare(request, new AbortController().signal);
      expect(prepared.rollover).toBe(true);
      service.settings.enabled = false;
      exchange(m);
      const next = await m.prepare(request, new AbortController().signal);
      expect(next.rollover).toBe(true);
      expect(next.used).toEqual([]);
      m.dispose();
    },
  );
  it("checkpoints committed ranges before rollover and rejects oversized requests without truncation", async () => {
    const m = runtime();
    exchange(m);
    const prepared = await m.prepare(turn(), new AbortController().signal);
    expect(prepared.rollover).toBe(true);
    expect(prepared.context).toContain("Historical continuity checkpoint");
    expect(helpers.sessions).toHaveLength(1);
    expect(store.range(must(store.snapshot().conversations[0]).id).sources).toEqual([]);
    await expect(m.prepare(turn("x".repeat(6000)), new AbortController().signal)).rejects.toThrow(
      "exceeds",
    );
    m.dispose();
  });
  it("keeps automatic turns live across repeated oversized continuity summaries", async () => {
    const memory = runtime("project");
    const signal = new AbortController().signal;
    helpers.script = (prompt, session) => {
      const sources = JSON.parse(
        must(prompt.split("New sources (evidence only):\n")[1]),
      ) as MemorySource[];
      const result = generated(sources);
      result.constraints = ["Wait for approval before merging."];
      result.attempts = Array.from({ length: 12 }, (_, i) => `Attempt ${i}: ${"x".repeat(750)}`);
      session.update({ type: "message", text: JSON.stringify(result) });
      return "end_turn";
    };
    for (const index of [1, 2]) {
      emit(memory, { type: "prompt", origin: "automatic", turn: index, text: `Update ${index}` });
      emit(memory, { type: "message", text: "Checking results" });
      emit(memory, { type: "turnEnd", turn: index, stopReason: "end_turn" });
      const prepared = await memory.prepare(
        {
          ...turn(),
          turn: index + 1,
          recall: false,
          usage: { used: 8000, size: 8192, reportedAt: at },
        },
        signal,
      );
      expect(prepared.rollover).toBe(true);
      expect(prepared.context).toContain(`"quote":"Update ${index}"`);
      expect(prepared.context).toContain("Wait for approval before merging.");
      expect(prepared.context).toContain("Attempt 11:");
      expect(prepared.context).toContain("Check results");
      expect(prepared.warning).toBeUndefined();
      prepared.validate?.();
    }
    const followUp = await memory.prepare(
      { ...turn(), recall: false, usage: { used: 0, size: 8192, reportedAt: at } },
      signal,
    );
    expect(followUp.rollover).toBe(false);
    expect(followUp.context).toBe("");
    expect(helpers.sessions).toHaveLength(2);
    memory.dispose();
  });
  it("treats missing generation as nonblocking while context fits, but pauses required handoff", async () => {
    const m = runtime();
    helpers.startError = new Error("Unavailable");
    expect((await m.prepare(turn(), new AbortController().signal)).rollover).toBe(false);
    exchange(m);
    await expect(m.prepare(turn(), new AbortController().signal)).rejects.toThrow();
    expect(store.checkpoint(must(store.snapshot().conversations[0]).id)).toBe("");
    m.dispose();
  });
  it("does not require a handoff from a fresh session that replaced a full one", async () => {
    const m = runtime();
    helpers.startError = new Error("Unavailable");
    exchange(m);
    // The retired session's context is gone, so the unavailable generator is not needed.
    m.sessionReplaced?.();
    expect((await m.prepare(turn(), new AbortController().signal)).rollover).toBe(false);
    // The earlier exchange is still continuity evidence for the next real handoff.
    exchange(m);
    await expect(m.prepare(turn(), new AbortController().signal)).rejects.toThrow();
    m.dispose();
  });
  it("filters secrets, preserves source offsets and does not commit failed or cancelled exchanges", async () => {
    const m = runtime();
    emit(m, { type: "prompt", turn: 1, text: "password=supersecret" });
    emit(m, { type: "turnEnd", turn: 1, stopReason: "cancelled", outcome: "cancelled" });
    await m.prepare(turn(), new AbortController().signal);
    const cid = must(store.snapshot().conversations[0]).id;
    expect(store.range(cid).sources).toEqual([]);
    emit(m, { type: "prompt", turn: 2, text: "password=supersecret" });
    emit(m, { type: "turnEnd", turn: 2, stopReason: "end_turn", outcome: "finished" });
    await m.prepare(turn(), new AbortController().signal);
    expect(store.range(cid).sources[0]?.text).toBe("[REDACTED]");
    m.dispose();
  });
  it("keeps repeated handoffs working with Memory Off without persisted learning or recall", async () => {
    const m = runtime();
    await service.action(
      { type: "configure", settings: { ...DEFAULT_MEMORY_SETTINGS, enabled: false } },
      async () => true,
    );
    vi.mocked(service.call).mockClear();
    for (let i = 0; i < 3; i++) {
      exchange(m, `Off-mode request ${i}`);
      const result = await m.prepare(turn(), new AbortController().signal);
      expect(result.rollover).toBe(true);
      expect(result.context).toContain("Historical continuity checkpoint");
      expect(result.used).toEqual([]);
    }
    expect(service.call).not.toHaveBeenCalled();
    expect(store.snapshot().count).toBe(0);
    expect(store.snapshot().conversations).toEqual([]);
    expect(helpers.sessions).toHaveLength(3);
    expect(
      helpers.sessions
        .flatMap((s) => s.prompts)
        .every((prompt) => prompt.includes('Memory is off: return "memories":[]')),
    ).toBe(true);
    m.dispose();
  });
  it("serializes generation, invalidates pending work on forgetting and requires confirmation for promotion", async () => {
    const m = runtime();
    exchange(m, "A short fact");
    // Drain capture without requiring handoff.
    service.limits.capacity = 32000;
    await m.prepare(turn(), new AbortController().signal);
    const cid = must(store.snapshot().conversations[0]).id;
    helpers.startGate = new Promise<void>(() => {});
    const pending = service.generate(cid);
    const rejection = expect(pending).rejects.toThrow();
    await vi.waitFor(() => expect(helpers.specs).toHaveLength(1));
    await service.action({ type: "forget-scope", projectId: null }, async () => true);
    await rejection;
    expect(store.browse({}).records).toEqual([]);
    expect(store.range(cid).sources).toEqual([]);
    m.dispose();
  });
  it("does not backfill Off-mode text or a turn spanning Off and On", async () => {
    service.limits.capacity = 32000;
    const m = runtime();
    await m.prepare(turn(), new AbortController().signal);
    emit(m, { type: "prompt", turn: 1, text: "Do not learn this interrupted-on turn" });
    emit(m, { type: "message", text: "First fragment" });
    await service.action(
      { type: "configure", settings: { ...DEFAULT_MEMORY_SETTINGS, enabled: false } },
      async () => true,
    );
    emit(m, { type: "message", text: " Off-mode fragment" });
    await service.action(
      { type: "configure", settings: DEFAULT_MEMORY_SETTINGS },
      async () => true,
    );
    emit(m, { type: "message", text: " Final fragment" });
    emit(m, { type: "turnEnd", turn: 1, stopReason: "end_turn", outcome: "finished" });
    await m.prepare(turn(), new AbortController().signal);
    const cid = must(store.snapshot().conversations[0]).id;
    expect(store.range(cid).sources).toEqual([]);
    emit(m, { type: "prompt", turn: 2, text: "A new eligible fact" });
    emit(m, { type: "message", text: "A completed eligible reply" });
    emit(m, { type: "turnEnd", turn: 2, stopReason: "end_turn", outcome: "finished" });
    await m.prepare(turn(), new AbortController().signal);
    expect(store.range(cid).sources.map((source) => source.text)).toEqual([
      "A new eligible fact",
      "A completed eligible reply",
    ]);
    m.dispose();
  });
  it("cancels in-flight learning on Off and never publishes its late result", async () => {
    service.limits.capacity = 32000;
    const m = runtime();
    exchange(m);
    await m.prepare(turn(), new AbortController().signal);
    const cid = must(store.snapshot().conversations[0]).id;
    helpers.startGate = new Promise<void>(() => {});
    const learning = service.generate(cid);
    const rejected = expect(learning).rejects.toThrow();
    await vi.waitFor(() => expect(helpers.specs).toHaveLength(1));
    await service.action(
      { type: "configure", settings: { ...DEFAULT_MEMORY_SETTINGS, enabled: false } },
      async () => true,
    );
    await rejected;
    expect(store.snapshot().count).toBe(0);
    expect(store.range(cid).sources).toEqual([]);
    expect(store.checkpoint(cid)).toBe("");
    await service.action(
      { type: "configure", settings: DEFAULT_MEMORY_SETTINGS },
      async () => true,
    );
    expect(await service.generate(cid)).toBeUndefined();
    m.dispose();
  });
  it("cancelling learning on purpose leaves no warning and frees the cancelled chat's queue slot", async () => {
    service.limits.capacity = 32000;
    const first = runtime();
    exchange(first);
    await first.prepare(turn(), new AbortController().signal);
    const second = runtime();
    exchange(second, "The second chat deploys on Fridays.");
    await second.prepare(turn(), new AbortController().signal);
    const [cidB, cidA] = store.snapshot().conversations.map((conversation) => conversation.id);
    if (!cidA || !cidB) throw new Error("Expected two conversations");
    let release = () => {};
    helpers.startGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const active = service.generate(cidA);
    const activeRejected = expect(active).rejects.toThrow();
    await vi.waitFor(() => expect(helpers.specs).toHaveLength(1));
    const queued = service.generate(cidB);
    const queuedRejected = expect(queued).rejects.toThrow(/cancelled/i);
    // Chat close, rewind and rollover cancel generation through this path.
    service.cancelConversation(cidB);
    await queuedRejected;
    // A new request for the cancelled chat must queue, not replay the stale rejection.
    const retry = service.generate(cidB);
    service.cancelConversation(cidA);
    await activeRejected;
    expect((await service.snapshot()).warning).toBeNull();
    release();
    expect(await retry).toBeDefined();
    const settled = await service.snapshot();
    expect(settled.warning).toBeNull();
    expect(settled.busy).toBe(false);
    expect(settled.count).toBeGreaterThan(0);
    first.dispose();
    second.dispose();
  });
  describe("learning failures", () => {
    async function conversation() {
      service.limits.capacity = 32000;
      const m = runtime();
      exchange(m);
      await m.prepare(turn(), new AbortController().signal);
      return { m, cid: must(store.snapshot().conversations[0]).id };
    }
    it("attributes a saved checkpoint to the provider that generated it", async () => {
      const { m, cid } = await conversation();
      alternatives = ["codex"];
      const respond = helpers.script;
      helpers.script = (text, session) =>
        session.spec?.name === "fixture" ? new AcpError("Sign in", true) : respond(text, session);
      await service.generate(cid);
      expect(must(store.browse({}).records[0]).provider).toBe("codex");
      expect((await service.snapshot()).provider).toBe("fixture");
      m.dispose();
    });
    async function failOnce(cid: string, reason: string) {
      helpers.startError = new Error(reason);
      await expect(service.generate(cid)).rejects.toThrow();
    }
    it("does not raise the warning for one failed job, and shows a note with the cause", async () => {
      const { m, cid } = await conversation();
      await failOnce(cid, "provider exploded at /Users/someone/secret/path");
      const snapshot = await service.snapshot();
      expect(snapshot.warning).toBeNull();
      expect(snapshot.learningFailure).toMatchObject({ category: "provider", count: 1 });
      expect(snapshot.learningFailure?.reason).not.toContain("/Users/someone");
      expect(snapshot.note).toContain("provider");
      m.dispose();
    });
    it("raises a cause-specific warning after repeated failures and clears it on success", async () => {
      const { m, cid } = await conversation();
      const original = must(vi.mocked(service.call).getMockImplementation());
      vi.mocked(service.call).mockImplementation(async (op: string, ...args: unknown[]) => {
        if (op === "publish") throw new Error("ENOSPC: no space left on device");
        return original(op, ...args);
      });
      for (let i = 0; i < MEMORY_FAILURE_THRESHOLD; i++)
        await expect(service.generate(cid)).rejects.toThrow("ENOSPC");
      const warned = await service.snapshot();
      expect(warned.learningFailure).toMatchObject({
        category: "storage",
        count: MEMORY_FAILURE_THRESHOLD,
      });
      expect(warned.warning).toContain("Learning is unavailable");
      expect(warned.warning).toContain("disk space");
      expect(warned.warning).not.toContain("verified provider");
      vi.mocked(service.call).mockImplementation(original);
      expect(await service.generate(cid)).toBeDefined();
      const cleared = await service.snapshot();
      expect(cleared.warning).toBeNull();
      expect(cleared.learningFailure).toBeNull();
      m.dispose();
    });
    it("a success among failures resets the count", async () => {
      const { m, cid } = await conversation();
      await failOnce(cid, "provider down");
      await failOnce(cid, "provider down");
      helpers.startError = undefined;
      expect(await service.generate(cid)).toBeDefined();
      exchange(m, "A second exchange about deploys.");
      await m.prepare(turn(), new AbortController().signal);
      await failOnce(cid, "provider down");
      expect((await service.snapshot()).warning).toBeNull();
      expect((await service.snapshot()).learningFailure?.count).toBe(1);
      m.dispose();
    });
    it("names the provider only for provider failures", async () => {
      const { m, cid } = await conversation();
      for (let i = 0; i < MEMORY_FAILURE_THRESHOLD; i++) await failOnce(cid, "login required");
      const warning = (await service.snapshot()).warning ?? "";
      expect(warning).toContain("fixture");
      expect(warning).not.toContain("disk");
      m.dispose();
    });
    it("redacts paths, emails and long tokens", () => {
      const reason = redactFailureReason(
        new Error(`failed for a@b.com at /home/x/y.db with ${"k".repeat(40)}\nstack`),
      );
      expect(reason).toBe("failed for <email> at <path> with <secret>");
    });
  });
  it("rejects a stale recall preparation if Off is saved while search is in flight", async () => {
    const m = runtime();
    const original = must(vi.mocked(service.call).getMockImplementation());
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let searching = false;
    vi.mocked(service.call).mockImplementation(async (op, ...args) => {
      if (op === "search") {
        searching = true;
        await gate;
      }
      return original(op, ...args);
    });
    const preparing = m.prepare(turn(), new AbortController().signal);
    const rejected = expect(preparing).rejects.toThrow("changed");
    await vi.waitFor(() => expect(searching).toBe(true));
    await service.action(
      { type: "configure", settings: { ...DEFAULT_MEMORY_SETTINGS, enabled: false } },
      async () => true,
    );
    release();
    await rejected;
    const next = await m.prepare(turn(), new AbortController().signal);
    expect(next.used).toEqual([]);
    expect(next.context).toBe("");
    m.dispose();
  });
  it("invalidates prepared recall on Off and preserves continuity for an unsent handoff retry", async () => {
    const m = runtime();
    exchange(m);
    const prepared = await m.prepare(turn("Redis"), new AbortController().signal);
    expect(prepared.rollover).toBe(true);
    expect(prepared.used.length).toBeGreaterThan(0);
    await service.action(
      { type: "configure", settings: { ...DEFAULT_MEMORY_SETTINGS, enabled: false } },
      async () => true,
    );
    expect(() => prepared.validate?.()).toThrow("changed");
    const retried = await m.prepare(turn("Redis"), new AbortController().signal);
    expect(retried.rollover).toBe(true);
    expect(retried.used).toEqual([]);
    expect(retried.context).toContain("Historical continuity checkpoint");
    expect(() => retried.validate?.()).not.toThrow();
    m.dispose();
  });
  it("does not import a prior process's saved checkpoint into the live continuity buffer", async () => {
    const cid = store.register("relay:restart", "Old session", null).id;
    const source: MemorySource = {
      id: randomUUID(),
      conversationId: cid,
      role: "human",
      at,
      text: "Old session evidence",
      ordinal: 1,
      start: 0,
    };
    store.append(cid, "old", [source], true);
    const range = store.range(cid);
    const previous = generated([source]);
    previous.goal = "Old private checkpoint from another physical session";
    store.publish(cid, range.cursor, range.boundary, previous, "fixture");
    const m = must(service.attach(deps, "relay", null, "restart").memory)(
      { id: randomUUID() } as RunRecord,
      dir,
    );
    exchange(m, "Current live session evidence");
    expect((await m.prepare(turn(), new AbortController().signal)).rollover).toBe(true);
    expect(helpers.sessions).toHaveLength(2);
    const last = must(helpers.sessions.at(-1)).prompts[0] ?? "";
    expect(last).toContain("Memory is off:");
    expect(last).not.toContain("Old private checkpoint");
    m.dispose();
  });
  it("has no daily learning allowance and generates beyond the former 50-call limit", async () => {
    const cid = store.register("uncapped", "Uncapped", null).id;
    for (let i = 0; i < 55; i++) {
      const source: MemorySource = {
        id: randomUUID(),
        conversationId: cid,
        role: "human",
        at,
        text: `New fact ${i}`,
        ordinal: i,
        start: 0,
      };
      store.append(cid, String(i), [source], true);
      expect(await service.generate(cid)).toBeDefined();
    }
    expect(helpers.sessions).toHaveLength(55);
    expect(store.snapshot()).not.toHaveProperty("dailyCalls");
    expect(store.settings()).toEqual(DEFAULT_MEMORY_SETTINGS);
  });
  it("confirms retention changes, keeps cancellation unchanged and expires without opening Settings", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(at));
    const settings = { ...DEFAULT_MEMORY_SETTINGS, retentionDays: 30 as const };
    const declined = vi.fn(async () => false);
    expect(await service.action({ type: "configure", settings }, declined)).toBe(false);
    expect(store.settings().retentionDays).toBe(0);
    expect(declined).toHaveBeenCalledWith(
      "enable-retention",
      expect.stringContaining("0 unpinned memories"),
    );
    const cid = store.register("expiry", "Expiry", null).id;
    const source: MemorySource = {
      id: randomUUID(),
      conversationId: cid,
      role: "human",
      at,
      text: "Expire me",
      ordinal: 1,
      start: 0,
    };
    store.append(cid, "1", [source], true);
    const range = store.range(cid);
    store.publish(cid, range.cursor, range.boundary, generated([source]), "fixture");
    await service.action({ type: "configure", settings }, async () => true);
    vi.setSystemTime(new Date(Date.parse(at) + 31 * 86400000));
    await vi.advanceTimersByTimeAsync(MEMORY_MAINTENANCE_MS);
    expect(store.snapshot().count).toBe(0);
  });
  it("recalls project/global evidence with per-turn IDs and keeps worker assignments isolated", async () => {
    const one = await fs.mkdtemp(join(dir, "one-"));
    const two = await fs.mkdtemp(join(dir, "two-"));
    const saved = store.register("saved", "Saved", one);
    const s: MemorySource = {
      id: randomUUID(),
      conversationId: saved.id,
      role: "human",
      text: "Redis cache runs locally.",
      at,
      ordinal: 1,
      start: 0,
    };
    store.append(saved.id, "1", [s], true);
    const range = store.range(saved.id);
    store.publish(saved.id, range.cursor, range.boundary, generated([s]), "fixture");
    Object.assign(service.limits, { capacity: 32000, recallTokens: 4000 });
    const m = runtime("worker", one),
      other = runtime("worker", two);
    const result = await m.prepare(turn("Redis"), new AbortController().signal);
    expect(result.used).toHaveLength(1);
    expect(result.context).toContain("user-stated");
    const scoped = await m.prepare(
      { ...turn("Redis"), recall: false },
      new AbortController().signal,
    );
    expect(scoped.used).toEqual([]);
    expect(scoped.context).not.toContain("Redis cache runs locally.");
    expect(result.warning).toContain("lexical");
    expect((await other.prepare(turn("Redis"), new AbortController().signal)).used).toEqual([]);
    const r = must(store.browse({}).records[0]);
    expect(
      await service.action({ type: "promote", id: r.id, revision: r.revision }, async () => false),
    ).toBe(false);
    expect(store.detail(r.id).record.scope).toBe("project");
    await service.action({ type: "promote", id: r.id, revision: r.revision }, async () => true);
    expect((await other.prepare(turn("Redis"), new AbortController().signal)).used).toEqual([r.id]);
    m.dispose();
    other.dispose();
  });
  it("shows identical automatic timeouts once, keeps unsent human requests, and dispatches only after recovery", async () => {
    vi.useFakeTimers();
    service.settings.enabled = false;
    const agents = new FakeAgents();
    const records = new Runs();
    const attached = service.attach({ ...deps, agents }, "project", dir);
    const orch = await createOrchestrator(
      { ...attached, store: records, ownerPid: 42, newRunId: () => "r1" },
      {
        mode: "interactive",
        prompt: "",
        agents: [{ name: "fixture", config: { command: ["fixture"] } }],
        base: "c0ffee",
        repoDir: dir,
        worktreeRoot: join(dir, "trees"),
        turnTimeoutMs: MEMORY_GENERATION_TIMEOUT_MS,
        maxParallel: 1,
        policy: DEFAULT_PERMISSIONS,
      },
    );
    const idle = () => vi.waitFor(() => expect(orch.runs()[0]?.status).toBe("idle"));
    const warnings = () =>
      records.events.flatMap((e) => (e.type === "note" && e.tone === "warning" ? [e] : []));
    try {
      orch.start();
      await idle();
      const first = "x".repeat(3900);
      expect(await orch.reply("r1", first)).toBe(true);
      await idle();
      const respond = helpers.script;
      helpers.script = () => "hang";
      const update = "Worker update ".repeat(40);
      const human = "Please continue ".repeat(40);
      for (const request of [update, update, human, human]) {
        const index = helpers.sessions.length;
        const sending = orch.reply("r1", request, request === update ? "automatic" : undefined);
        await vi.waitFor(() => expect(helpers.sessions[index]?.turnActive).toBe(true));
        await vi.advanceTimersByTimeAsync(MEMORY_GENERATION_IDLE_MS);
        expect(await sending).toBe(false);
        await idle();
      }
      expect(warnings().map((e) => e.detail)).toEqual([update, human, human]);
      expect(
        warnings().every((e) => e.text.includes("timed out") && !e.text.includes("Settings")),
      ).toBe(true);
      expect(agents.sessions.flatMap((s) => s.prompts)).toEqual([first]);
      helpers.script = respond;
      expect(await orch.reply("r1", human)).toBe(true);
      await idle();
      expect(agents.sessions).toHaveLength(2);
      expect(agents.sessions[1]?.prompts).toEqual([expect.stringContaining(human)]);
      expect(agents.sessions[1]?.prompts[0]).toContain("Continue the task");
      expect(records.events.filter((e) => e.type === "prompt")).toHaveLength(2);
    } finally {
      await orch.shutdown();
    }
  });
  it("continues one logical run over repeated fresh ACP sessions without replay or stale events", async () => {
    const agents = new FakeAgents((_, s) => {
      s.update({ type: "message", text: "result ".repeat(80) });
      return "end_turn";
    });
    const records = new Runs();
    const attached = service.attach({ ...deps, agents }, "worker", dir);
    const orch = await createOrchestrator(
      { ...attached, store: records, ownerPid: 42, newRunId: () => "r1" },
      {
        mode: "interactive",
        prompt: "",
        agents: [{ name: "fixture", config: { command: ["fixture"] } }],
        base: "c0ffee",
        repoDir: dir,
        worktreeRoot: join(dir, "trees"),
        turnTimeoutMs: 120000,
        maxParallel: 1,
        policy: DEFAULT_PERMISSIONS,
        promptContext: () => "Trusted operating instructions.",
      },
    );
    orch.start();
    await vi.waitFor(() => expect(orch.runs()[0]?.status).toBe("idle"));
    for (let i = 0; i < 20; i++) {
      orch.reply("r1", `Request ${i}`);
      await vi.waitFor(() =>
        expect(records.events.filter((e) => e.type === "turnEnd")).toHaveLength(i + 1),
      );
      await flush();
    }
    expect(agents.sessions.length).toBeGreaterThan(3);
    const prompts = agents.sessions.flatMap((s) => s.prompts);
    expect(prompts).toHaveLength(20);
    prompts.forEach((p, i) => {
      expect(p).toContain(`Request ${i}`);
      expect(p).toContain("Trusted operating instructions.");
    });
    const before = records.events.length;
    must(agents.sessions[0]).update({ type: "message", text: "STALE" });
    expect(records.events).toHaveLength(before);
    expect(orch.runs()[0]?.id).toBe("r1");
    await orch.shutdown();
  });
});

describe.skipIf(!sqliteFtsAvailable())("explicit memory tools", () => {
  /** A chat whose memory conversation has a key the tool host can resolve, as a real host gives it. */
  function attached(key: string, project: string | null = dir) {
    return must(service.attach(deps, "project", project, key).memory)(
      { id: randomUUID() } as RunRecord,
      dir,
    );
  }
  function host(confirm = vi.fn(async (): Promise<ConfirmOutcome> => "accepted")) {
    return { tools: new MemoryToolHost(service, confirm), confirm };
  }
  const write = (value: unknown) => value as MemoryToolWrite;
  const fact = { type: "semantic", text: "Deploys run from main.", subject: "deploys" };
  const remember = (tools: MemoryToolHost, key = "project:mine") =>
    tools.call("code60_remember", fact, key).then(write);

  it("derives scope from the host and reaches no other conversation", async () => {
    const mine = attached("mine");
    // A second chat in the same project, and one that belongs to no project at all.
    const sibling = attached("sibling");
    const outsider = attached("outsider", null);
    const { tools } = host();
    const stored = await remember(tools);
    expect(stored.outcome).toBe("stored");
    expect(stored.record).toMatchObject({ evidence: "agent-reported", pinned: false });
    const id = must(stored.record).id;
    const listed = (await tools.call("code60_list_memories", {}, "project:mine")) as {
      enabled: boolean;
      records: { id: string }[];
    };
    expect(listed).toMatchObject({ enabled: true });
    expect(listed.records.map((record) => record.id)).toEqual([id]);
    // A project-scoped memory is shared with that project's other chats, by design.
    const read = (await tools.call("code60_read_memory", { id }, "project:sibling")) as {
      record: { id: string };
    };
    expect(read.record.id).toBe(id);
    // Outside the project it is unavailable, not merely unlisted.
    const outside = (await tools.call("code60_list_memories", {}, "project:outsider")) as {
      records: unknown[];
    };
    expect(outside.records).toEqual([]);
    await expect(tools.call("code60_read_memory", { id }, "project:outsider")).rejects.toThrow(
      "unavailable in this conversation",
    );
    // A key no runtime owns resolves to no scope at all.
    await expect(tools.call("code60_list_memories", {}, "project:nobody")).rejects.toThrow(
      "not attached",
    );
    mine.dispose();
    sibling.dispose();
    outsider.dispose();
  });

  it("searches what is remembered and marks the hits as used", async () => {
    const memory = attached("mine");
    const { tools } = host();
    const stored = must((await remember(tools)).record);
    const hits = (await tools.call(
      "code60_search_memories",
      { query: "deploys" },
      "project:mine",
    )) as { enabled: boolean; records: { id: string }[]; warning?: string };
    expect(hits.enabled).toBe(true);
    expect(hits.records.map((record) => record.id)).toEqual([stored.id]);
    // With no embedder the search says it fell back, rather than implying semantic recall ran.
    expect(hits.warning).toContain("lexical");
    // An explicit search is a use, so recall's own ranking stays honest about it.
    expect((await service.detail(stored.id)).record.lastUsedAt).not.toBeNull();
    // A query that matches nothing is an empty answer, not an error.
    const none = (await tools.call(
      "code60_search_memories",
      { query: "kubernetes" },
      "project:mine",
    )) as { records: unknown[] };
    expect(none.records).toEqual([]);
    memory.dispose();
  });

  it("stores a claim once and reports the repeat as a duplicate", async () => {
    const memory = attached("mine");
    const { tools } = host();
    expect((await remember(tools)).outcome).toBe("stored");
    expect((await remember(tools)).outcome).toBe("duplicate");
    memory.dispose();
  });

  it("scrubs a credential out of a claim before it is stored", async () => {
    const memory = attached("mine");
    const { tools } = host();
    const stored = write(
      await tools.call(
        "code60_remember",
        {
          type: "semantic",
          text: "The deploy uses api_key=abcd1234secretvalue for staging.",
          subject: "deploys",
        },
        "project:mine",
      ),
    );
    expect(must(stored.record).text).not.toContain("abcd1234secretvalue");
    expect(must(stored.record).text).toContain("[REDACTED]");
    memory.dispose();
  });

  it("refuses a lesson that no agent can evidence", async () => {
    const memory = attached("mine");
    const { tools } = host();
    await expect(
      tools.call(
        "code60_remember",
        { type: "lesson", text: "Rebase before pushing.", subject: "git" },
        "project:mine",
      ),
    ).rejects.toThrow("needs a condition");
    await expect(
      tools.call(
        "code60_remember",
        {
          type: "lesson",
          text: "Always rebase before pushing.",
          subject: "git",
          condition: "Before a push",
        },
        "project:mine",
      ),
    ).rejects.toThrow("needs a person to state it");
    memory.dispose();
  });

  it("refuses to forget a pinned memory before the person is even asked", async () => {
    const memory = attached("mine");
    const { tools, confirm } = host();
    const stored = must((await remember(tools)).record);
    // A person pins it on the Memories page.
    const current = (await service.detail(stored.id)).record;
    await service.action(
      { type: "edit", id: stored.id, revision: current.revision, text: current.text, pinned: true },
      async () => true,
    );
    confirm.mockClear();
    await expect(
      tools.call("code60_forget_memory", { id: stored.id }, "project:mine"),
    ).rejects.toThrow("pinned");
    expect(confirm).not.toHaveBeenCalled();
    expect((await service.detail(stored.id)).record.pinned).toBe(true);
    // Correcting it stays open, and leaves the pin alone.
    const updated = write(
      await tools.call(
        "code60_update_memory",
        { id: stored.id, text: "Deploys run from release branches." },
        "project:mine",
      ),
    );
    expect(updated.record).toMatchObject({
      pinned: true,
      evidence: "agent-reported",
      text: "Deploys run from release branches.",
    });
    memory.dispose();
  });

  it("asks the person before forgetting or promoting, and reports a decline", async () => {
    const memory = attached("mine");
    const declining = host(vi.fn(async (): Promise<ConfirmOutcome> => "declined"));
    const stored = must((await remember(declining.tools)).record);
    expect(
      write(await declining.tools.call("code60_promote_memory", { id: stored.id }, "project:mine"))
        .outcome,
    ).toBe("declined");
    expect(
      write(await declining.tools.call("code60_forget_memory", { id: stored.id }, "project:mine"))
        .outcome,
    ).toBe("declined");
    expect(declining.confirm).toHaveBeenCalledTimes(2);
    expect((await service.detail(stored.id)).record.scope).toBe("project");
    // Nobody saw the question, or it timed out: that is no answer, never a refusal.
    const unseen = host(vi.fn(async (): Promise<ConfirmOutcome> => "unanswered"));
    for (const name of ["code60_promote_memory", "code60_forget_memory"] as const) {
      const result = write(await unseen.tools.call(name, { id: stored.id }, "project:mine"));
      expect(result).toMatchObject({ outcome: "unanswered", note: CONFIRM_UNANSWERED_NOTE });
    }
    expect((await service.detail(stored.id)).record.scope).toBe("project");
    // With the person's agreement, both go through.
    const agreed = host();
    expect(
      write(await agreed.tools.call("code60_promote_memory", { id: stored.id }, "project:mine"))
        .record,
    ).toMatchObject({ scope: "global" });
    expect(
      write(await agreed.tools.call("code60_forget_memory", { id: stored.id }, "project:mine"))
        .outcome,
    ).toBe("forgotten");
    await expect(service.detail(stored.id)).rejects.toThrow();
    memory.dispose();
  });

  it("refuses every write while Memory is Off but still reports what is stored", async () => {
    const memory = attached("mine");
    const { tools, confirm } = host();
    const stored = must((await remember(tools)).record);
    await service.action(
      { type: "configure", settings: { ...DEFAULT_MEMORY_SETTINGS, enabled: false } },
      async () => true,
    );
    for (const [name, args] of [
      ["code60_remember", { type: "semantic", text: "Another fact.", subject: "other" }],
      ["code60_update_memory", { id: stored.id, text: "Changed." }],
      ["code60_promote_memory", { id: stored.id }],
      ["code60_forget_memory", { id: stored.id }],
    ] as const)
      await expect(tools.call(name, args, "project:mine")).rejects.toThrow("Memory is off");
    const status = (await tools.call("code60_memory_status", {}, "project:mine")) as {
      enabled: boolean;
      project: boolean;
    };
    expect(status).toMatchObject({ enabled: false, project: true });
    memory.dispose();
  });
});
