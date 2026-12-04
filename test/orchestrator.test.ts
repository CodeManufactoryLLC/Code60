import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { AgentStartError } from "../src/agents/index.js";
import { discardRun, executeDiff, listRuns, prepareDiff, stopRun } from "../src/core/commands.js";
import { DEFAULT_PERMISSIONS } from "../src/core/config.js";
import {
  createOrchestrator,
  type OrchestratorDeps,
  type OrchestratorOptions,
} from "../src/core/orchestrator.js";
import type { ModeChange, RunEvent, RunRecord, SessionState } from "../src/core/types.js";
import {
  FakeAgents,
  FakeClock,
  FakeGit,
  FakeProcesses,
  flush,
  MemoryStore,
  type TurnScript,
} from "./fakes.js";

const MIN = 60_000;

async function setup(
  options: Partial<OrchestratorOptions> & {
    script?: TurnScript;
    count?: number;
    memory?: OrchestratorDeps["memory"];
  } = {},
) {
  const clock = new FakeClock();
  const agents = new FakeAgents(options.script);
  const git = new FakeGit();
  const store = new MemoryStore();
  const processes = new FakeProcesses();
  let n = 0;
  const count = options.count ?? 1;
  const orch = await createOrchestrator(
    {
      agents,
      git,
      store,
      clock,
      processes,
      ownerPid: 42,
      newRunId: () => `r${++n}`,
      ...(options.memory ? { memory: options.memory } : {}),
    },
    {
      mode: "headless",
      prompt: "do the thing",
      agents: Array.from({ length: count }, () => ({
        name: "claude",
        config: { command: ["agent", "--acp"] },
      })),
      base: "c0ffee",
      repoDir: "/repo",
      worktreeRoot: "/repo.worktrees",
      turnTimeoutMs: 30 * MIN,
      maxParallel: 4,
      policy: DEFAULT_PERMISSIONS,
      ...options,
    },
  );
  const status = (id: string) => orch.runs().find((r) => r.id === id)?.status;
  return { clock, agents, git, store, processes, orch, status };
}
it("isolates failing event, change and warning subscribers from the run and from each other (KB-ARCH-013)", async () => {
  const { orch, status } = await setup();
  const events: string[] = [];
  const warnings: string[] = [];
  orch.onEvent(() => {
    throw new Error("event subscriber failed");
  });
  orch.onEvent((event) => events.push(event.type));
  orch.onChange(() => {
    throw new Error("change subscriber failed");
  });
  orch.onWarning(() => {
    throw new Error("warning subscriber failed");
  });
  orch.onWarning((message) => warnings.push(message));
  orch.start();
  await orch.done;
  expect(status("r1")).toBe("finished");
  expect(events).toContain("turnEnd");
  expect(warnings).toEqual(["An event subscriber failed."]);
});

it("numbers each run's events, saves them before subscribers see them, and delivers saved copies (KB-ARCH-013)", async () => {
  const { orch, store } = await setup({ count: 2 });
  const delivered: { event: RunEvent; persisted: boolean; savedFirst: boolean }[] = [];
  orch.onEvent((event, delivery) =>
    delivered.push({
      event,
      persisted: delivery.persisted,
      savedFirst: store.events.includes(event),
    }),
  );
  orch.start();
  await orch.done;
  expect(delivered.length).toBeGreaterThan(4);
  expect(delivered.every(({ persisted, savedFirst }) => persisted && savedFirst)).toBe(true);
  for (const id of ["r1", "r2"]) {
    const saved = await store.readEvents(id);
    const live = delivered.filter(({ event }) => event.runId === id).map(({ event }) => event);
    // Queued is published before anyone can subscribe; everything after it arrives once, in order.
    expect(saved.map((event) => event.seq)).toEqual(saved.map((_, index) => index + 1));
    expect(JSON.stringify(live)).toBe(JSON.stringify(saved.slice(1)));
    expect(await store.lastSeq(id)).toBe(saved.length);
  }
});

it("still delivers an event whose append failed, flagged as not persisted, and warns once", async () => {
  const { orch, store } = await setup();
  const append = store.appendEvent.bind(store);
  store.appendEvent = async (event) => {
    if (event.type === "prompt") throw new Error("disk full");
    return append(event);
  };
  const delivered: { type: string; persisted: boolean }[] = [];
  const warnings: string[] = [];
  orch.onEvent((event, delivery) => delivered.push({ type: event.type, ...delivery }));
  orch.onWarning((message) => warnings.push(message));
  orch.start();
  await orch.done;
  expect(delivered.filter(({ persisted }) => !persisted)).toEqual([
    { type: "prompt", persisted: false },
  ]);
  expect(delivered.map(({ type }) => type)).toEqual(
    expect.arrayContaining(["prompt", "turnEnd", "status"]),
  );
  expect(warnings).toEqual(["could not write events for run r1: disk full"]);
});

it("stops one owned interactive run without stopping its sibling or pending work", async () => {
  const { orch, agents, status } = await setup({
    mode: "interactive",
    count: 2,
    script: () => "hang",
  });
  orch.start();
  await vi.waitFor(() => expect(agents.sessions).toHaveLength(2));
  await orch.stop("r1");
  expect(status("r1")).toBe("cancelled");
  expect(agents.sessions[0]?.stops.length).toBeGreaterThan(0);
  expect(agents.sessions[1]?.stops).toEqual([]);
  expect(status("r2")).toBe("running");
  await orch.stop("r2");
  await orch.done;
  expect(status("r2")).toBe("cancelled");
  expect(() => orch.stop("missing")).toThrow("no run with ID 'missing'");
});

it("cancels interactive worktree preparation and awaits started cleanup before shutdown", async () => {
  const { orch, agents, git, status } = await setup({ mode: "interactive" });
  let cleanup = () => {};
  const cleaning = new Promise<void>((resolve) => {
    cleanup = resolve;
  });
  let cancelled = false;
  const add = vi.spyOn(git, "addWorktree").mockImplementation(async (_spec, signal) => {
    if (!signal) throw new Error("Missing worktree cancellation");
    await new Promise<void>((resolve) => {
      signal.addEventListener(
        "abort",
        () => {
          cancelled = true;
          resolve();
        },
        { once: true },
      );
    });
    await cleaning;
    signal.throwIfAborted();
  });
  orch.start();
  await vi.waitFor(() => expect(add).toHaveBeenCalledOnce());
  let stopped = false;
  const stopping = orch.shutdown().then(() => {
    stopped = true;
  });
  await vi.waitFor(() => expect(cancelled).toBe(true));
  expect(stopped).toBe(false);
  expect(agents.sessions).toHaveLength(0);
  cleanup();
  await stopping;
  expect(status("r1")).toBe("cancelled");
  expect(git.worktrees).toHaveLength(0);
});

describe("a headless run", () => {
  it("creates the worktree, runs one turn, stops the agent, and finishes", async () => {
    const { orch, agents, git, store } = await setup();
    orch.start();
    await orch.done;
    expect(git.worktrees).toEqual([
      {
        repoDir: "/repo",
        path: join("/repo.worktrees", "r1"),
        branch: "code60/r1",
        base: "c0ffee",
      },
    ]);
    expect(agents.specs[0]).toMatchObject({
      name: "claude",
      command: ["agent", "--acp"],
      cwd: join("/repo.worktrees", "r1"),
    });
    expect(agents.sessions[0]?.prompts).toEqual(["do the thing"]);
    expect(agents.sessions[0]?.stops).toEqual([5_000]);
    expect(store.statuses("r1")).toEqual(["queued", "running", "finished"]);
    const record = store.records.get("r1") as RunRecord;
    expect(record).toMatchObject({
      status: "finished",
      turns: 1,
      lastStopReason: "end_turn",
      agentPid: 1000,
      ownerPid: 42,
    });
    expect(record.endedAt).toBeDefined();
    expect(store.events.filter((e) => e.type === "turnEnd")).toMatchObject([
      { runId: "r1", turn: 1, stopReason: "end_turn" },
    ]);
    expect(store.events.find((e) => e.type === "prompt")).toMatchObject({
      turn: 1,
      text: "do the thing",
    });
    expect(await orch.results()).toEqual([
      {
        id: "r1",
        agent: "claude",
        status: "finished",
        reason: null,
        branch: "code60/r1",
        worktree: join("/repo.worktrees", "r1"),
        changedFiles: 0,
      },
    ]);
  });

  it("runs directly in the directory, without a worktree, when `directory` is set", async () => {
    const { orch, agents, git, store } = await setup({ directory: "/plain", count: 2 });
    orch.start();
    await orch.done;
    expect(git.worktrees).toEqual([]);
    expect(agents.specs.map((s) => s.cwd)).toEqual(["/plain", "/plain"]);
    expect(store.records.get("r1")).toMatchObject({ base: null, branch: null, worktree: "/plain" });
    expect((await orch.results())[0]).toEqual({
      id: "r1",
      agent: "claude",
      status: "finished",
      reason: null,
      branch: null,
      worktree: "/plain",
      changedFiles: null,
    });
    await expect(
      testDiffRun({ git, store, clock: new FakeClock(), processes: new FakeProcesses() }, "r1"),
    ).rejects.toThrow(/without a worktree/);
    await expect(
      discardRun(
        { git, store, clock: new FakeClock(), processes: new FakeProcesses() },
        "/plain",
        "r1",
        async () => true,
      ),
    ).rejects.toThrow(/no worktree or branch to discard/);
    expect(git.removed).toEqual([]);
  });

  it.each([
    ["max_tokens", "failed"],
    ["refusal", "failed"],
    ["cancelled", "cancelled"],
  ] as const)("maps stop reason %s to %s", async (reason, final) => {
    const { orch, status, store } = await setup({ script: () => reason });
    orch.start();
    await orch.done;
    expect(status("r1")).toBe(final);
    expect(store.events.filter((e) => e.type === "turnEnd")).toMatchObject([
      { turn: 1, stopReason: reason },
    ]);
  });

  it("fails clearly when the worktree or the agent cannot start, and others keep going", async () => {
    const a = await setup();
    a.git.addError = new Error("path exists");
    a.orch.start();
    await a.orch.done;
    expect(a.orch.runs()[0]).toMatchObject({
      status: "failed",
      reason: "could not create the worktree: path exists",
    });
    expect(a.agents.specs).toEqual([]);

    const b = await setup({ count: 2 });
    b.agents.startError = new AgentStartError(
      "Claude is not signed in. Sign in through its own command-line tool or add its key on the Providers page, then try again.",
      "",
      true,
    );
    b.orch.start();
    await b.orch.done;
    expect(b.orch.runs().map((r) => r.status)).toEqual(["failed", "failed"]);
    expect(b.orch.runs()[0]?.reason).toMatch(/Claude is not signed in/);
    expect((await b.orch.results())[0]?.changedFiles).toBe(0);
  });

  it("fails when the agent exits during a turn", async () => {
    const { orch, agents, status } = await setup({ script: () => "hang" });
    orch.start();
    await flush();
    agents.sessions[0]?.crash();
    await orch.done;
    expect(status("r1")).toBe("failed");
    expect(orch.runs()[0]?.reason).toBe("agent exited with code 1");
  });
});

describe("the scheduler", () => {
  it("starts runs up to the limit, and idle runs keep their slot", async () => {
    const { orch, agents, status } = await setup({ mode: "interactive", count: 3, maxParallel: 2 });
    orch.start();
    await flush();
    expect([status("r1"), status("r2"), status("r3")]).toEqual(["idle", "idle", "queued"]);
    expect(agents.specs).toHaveLength(2);
    orch.finish("r1");
    await flush(10);
    expect(status("r1")).toBe("finished");
    expect(status("r3")).toBe("idle");
    orch.finish("r2");
    orch.finish("r3");
    await orch.done;
  });

  it("without a prompt, starts each agent idle and sends the first reply as turn 1", async () => {
    const { orch, agents, store, status } = await setup({
      mode: "interactive",
      prompt: "",
      count: 2,
    });
    orch.start();
    await flush();
    expect([status("r1"), status("r2")]).toEqual(["idle", "idle"]);
    expect(orch.runs()[0]?.reason).toBe("no prompt yet");
    expect(agents.sessions[0]?.prompts).toEqual([]);
    orch.reply("r1", "first");
    await flush(10);
    expect(agents.sessions[0]?.prompts).toEqual(["first"]);
    expect(store.records.get("r1")).toMatchObject({ firstPrompt: "first", turns: 1 });
    orch.finish("r1");
    orch.finish("r2");
    await orch.done;
    expect(status("r1")).toBe("finished");
    expect(store.records.get("r2")).toMatchObject({
      status: "finished",
      reason: "no prompt was sent",
      turns: 0,
    });
  });

  it("a failed run frees its slot for the next one", async () => {
    let calls = 0;
    const { orch, status } = await setup({
      count: 2,
      maxParallel: 1,
      script: () => (++calls === 1 ? new Error("ACP failed") : "end_turn"),
    });
    orch.start();
    await orch.done;
    expect([status("r1"), status("r2")]).toEqual(["failed", "finished"]);
  });
});

describe("turn timeouts and cancellation", () => {
  it("records actual completion separately from idle time and failure cleanup", async () => {
    const { orch, agents, clock, store } = await setup({
      mode: "interactive",
      script: () => "hang",
    });
    orch.start();
    await flush();
    const start = clock.now().getTime();
    await clock.advance(12000);
    agents.sessions[0]?.endTurn("end_turn");
    await flush();
    expect(store.events.find((event) => event.type === "turnEnd")).toMatchObject({
      turn: 1,
      outcome: "finished",
      completedAt: new Date(start + 12000).toISOString(),
    });
    await clock.advance(60000);
    orch.reply("r1", "follow up");
    await flush();
    await clock.advance(7000);
    const session = agents.sessions[0];
    if (!session) throw new Error("Missing session");
    const stop = session.stop.bind(session);
    vi.spyOn(session, "stop").mockImplementation(async (grace) => {
      await clock.advance(60000);
      await stop(grace);
    });
    session.failTurn(new Error("Transport failure"));
    await orch.done;
    expect(store.events.findLast((event) => event.type === "status")).toMatchObject({
      status: "failed",
      turn: 2,
      completedAt: new Date(start + 79000).toISOString(),
      at: new Date(start + 139000).toISOString(),
    });
  });
  it("headless: a timed-out turn is cancelled and the run is timed_out", async () => {
    const { orch, agents, clock, status } = await setup({ script: () => "hang" });
    orch.start();
    await clock.advance(30 * MIN - 1);
    expect(status("r1")).toBe("running");
    await clock.advance(1);
    await orch.done;
    expect(agents.sessions[0]?.cancels).toBe(1);
    expect(orch.runs()[0]).toMatchObject({
      status: "timed_out",
      reason: "turn 1 exceeded the 30m turn timeout",
    });
  });

  it("desktop app: a timed-out turn that ends in time leaves the run idle; finishing reports timed_out", async () => {
    const { orch, clock, status, store } = await setup({
      mode: "interactive",
      script: () => "hang",
    });
    orch.start();
    await clock.advance(30 * MIN);
    expect(status("r1")).toBe("idle");
    expect(store.events.find((event) => event.type === "turnEnd")).toMatchObject({
      outcome: "timed_out",
      stopReason: "cancelled",
      completedAt: clock.now().toISOString(),
    });
    expect(orch.runs()[0]?.reason).toBe("turn 1 ended: cancelled (turn timed out)");
    expect(orch.runs()[0]?.lastOutcome).toBe("timed_out");
    await clock.advance(120 * MIN);
    expect(status("r1")).toBe("idle");
    orch.finish("r1");
    await orch.done;
    expect(status("r1")).toBe("timed_out");
  });

  it("publishes cancellation only for the live turn without marking the process as stopping", async () => {
    const { orch, agents, store } = await setup({ mode: "interactive", script: () => "hang" });
    orch.start();
    await flush();
    const session = agents.sessions[0];
    if (!session) throw new Error("Missing session");
    session.onCancel = "ignore";
    expect(orch.runs()[0]?.cancelling).toBeUndefined();
    expect(orch.cancelTurn("r1")).toBe(true);
    expect(orch.runs()[0]).toMatchObject({ status: "running", stopping: false, cancelling: true });
    expect(await store.read("r1")).not.toHaveProperty("cancelling");
    session.endTurn("cancelled");
    await flush();
    expect(orch.runs()[0]).toMatchObject({ status: "idle", stopping: false });
    expect(orch.runs()[0]?.cancelling).toBeUndefined();
    orch.reply("r1", "Next request");
    await flush();
    expect(orch.runs()[0]).toMatchObject({ status: "running", stopping: false });
    expect(orch.runs()[0]?.cancelling).toBeUndefined();
    session.endTurn("end_turn");
    await flush();
    orch.finish("r1");
    await orch.done;
  });

  it("escalates to stopping the agent when a cancelled turn does not end within 10 s", async () => {
    const { orch, agents, clock } = await setup({ mode: "interactive", script: () => "hang" });
    orch.start();
    await flush();
    const session = agents.sessions[0];
    if (session === undefined) throw new Error("no session");
    session.onCancel = "ignore";
    expect(orch.cancelTurn("r1")).toBe(true);
    await clock.advance(9_999);
    expect(session.stops).toEqual([]);
    await clock.advance(1);
    await orch.done;
    expect(session.stops[0]).toBe(5_000);
    expect(orch.runs()[0]).toMatchObject({ status: "cancelled", reason: "the turn was cancelled" });
  });

  it("times out the agent's startup", async () => {
    const { orch, agents, clock } = await setup();
    agents.startGate = new Promise(() => {});
    orch.start();
    await clock.advance(30 * MIN);
    await orch.done;
    expect(orch.runs()[0]).toMatchObject({
      status: "timed_out",
      reason: "the agent did not start within 30m",
    });
  });
});

describe("follow-up turns (desktop app)", () => {
  it("separates delivered follow-up text from transcript text with and without context", async () => {
    for (const context of [undefined, "Operating context"]) {
      const { orch, agents, store } = await setup({
        mode: "interactive",
        ...(context ? { promptContext: () => context } : {}),
      });
      orch.start();
      await flush();
      orch.reply("r1", "/review  exact typed text\n", undefined, "Expanded command prompt");
      await flush();
      expect(agents.sessions[0]?.prompts.at(-1)).toBe(
        context
          ? `${context}\n\n--- User request ---\nExpanded command prompt`
          : "Expanded command prompt",
      );
      expect(store.events.findLast((event) => event.type === "prompt")).toMatchObject({
        text: "/review  exact typed text\n",
      });
      orch.reply("r1", "ordinary reply");
      await flush();
      expect(agents.sessions[0]?.prompts.at(-1)).toBe(
        context ? `${context}\n\n--- User request ---\nordinary reply` : "ordinary reply",
      );
      await orch.shutdown();
    }
  });
  it("replies continue the same session, and the last turn sets the final status", async () => {
    const reasons = ["max_tokens", "end_turn"] as const;
    let i = 0;
    const { orch, agents, store, status } = await setup({
      mode: "interactive",
      script: () => reasons[i++] ?? "end_turn",
    });
    orch.start();
    await flush();
    expect(orch.runs()[0]).toMatchObject({
      status: "idle",
      lastStopReason: "max_tokens",
      lastOutcome: "failed",
      reason: "turn 1 ended: max_tokens",
    });
    orch.reply("r1", "keep going");
    await flush();
    expect(agents.sessions).toHaveLength(1);
    expect(agents.sessions[0]?.prompts).toEqual(["do the thing", "keep going"]);
    expect(orch.runs()[0]?.lastOutcome).toBe("finished");
    expect(
      store.events.filter((e) => e.type === "prompt").map((e) => (e as { turn: number }).turn),
    ).toEqual([1, 2]);
    orch.finish("r1");
    await orch.done;
    expect(status("r1")).toBe("finished");
    expect(store.records.get("r1")?.turns).toBe(2);
    expect(store.events.filter((e) => e.type === "turnEnd")).toMatchObject([
      { turn: 1, stopReason: "max_tokens" },
      { turn: 2, stopReason: "end_turn" },
    ]);
  });

  it("the final status can be worse than earlier turns", async () => {
    const reasons = ["end_turn", "refusal"] as const;
    let i = 0;
    const { orch, status } = await setup({
      mode: "interactive",
      script: () => reasons[i++] ?? "end_turn",
    });
    orch.start();
    await flush();
    orch.reply("r1", "again");
    await flush();
    orch.finish("r1");
    await orch.done;
    expect(status("r1")).toBe("failed");
  });

  it("refuses replies while running, empty replies, and replies in headless mode", async () => {
    const tui = await setup({ mode: "interactive", script: () => "hang" });
    tui.orch.start();
    await flush();
    expect(() => tui.orch.reply("r1", "now")).toThrow(/only to an idle run/);
    expect(() => tui.orch.finish("r1")).toThrow(/only an idle run/);
    tui.agents.sessions[0]?.endTurn("end_turn");
    await flush();
    expect(() => tui.orch.reply("r1", "  ")).toThrow(/empty/);
    await tui.orch.shutdown();

    const headless = await setup({ script: () => "hang" });
    headless.orch.start();
    await flush();
    expect(() => headless.orch.reply("r1", "now")).toThrow(/only available in the desktop app/);
    await headless.orch.shutdown();
  });

  it("an agent that exits while idle fails the run", async () => {
    const { orch, agents, status } = await setup({ mode: "interactive" });
    orch.start();
    await flush();
    agents.sessions[0]?.crash();
    await orch.done;
    expect(status("r1")).toBe("failed");
    expect(orch.runs()[0]?.reason).toBe("the agent exited while idle");
  });
});

describe("permissions", () => {
  it("applies the policy and records who decided", async () => {
    const answers: unknown[] = [];
    const options = [{ optionId: "allow", name: "Allow once", kind: "allow_once" }];
    const { orch, store } = await setup({
      script: (_t, s) => {
        void (async () => {
          answers.push(
            await s.requestPermission({ toolCallId: "1", title: "Read", kind: "read", options }),
          );
          answers.push(
            await s.requestPermission({ toolCallId: "2", title: "Run", kind: "execute" }),
          );
          s.endTurn("end_turn");
        })();
        return "hang";
      },
    });
    orch.start();
    await orch.done;
    expect(answers).toEqual(["allow", "deny"]);
    expect(store.events.filter((e) => e.type === "permission")).toMatchObject([
      { toolCallId: "1", decision: "allowed", by: "policy", options },
      { toolCallId: "2", decision: "denied", by: "policy" },
    ]);
  });

  it("--allow overrides ask in headless mode", async () => {
    let answer: unknown = "";
    const { orch } = await setup({
      overrides: { allow: ["execute"] },
      script: (_t, s) => {
        void s.requestPermission({ toolCallId: "1", title: "Run", kind: "execute" }).then((a) => {
          answer = a;
          s.endTurn("end_turn");
        });
        return "hang";
      },
    });
    orch.start();
    await orch.done;
    expect(answer).toBe("allow");
  });

  it("desktop app: ask waits for the user while other runs keep going", async () => {
    const answers: unknown[] = [];
    let call = 0;
    const { orch, store, status } = await setup({
      mode: "interactive",
      count: 2,
      script: (_t, s) => {
        if (++call > 1) return "end_turn";
        void s
          .requestPermission({ toolCallId: "x", title: "rm -rf build", kind: "execute" })
          .then((a) => {
            answers.push(a);
            s.endTurn("end_turn");
          });
        return "hang";
      },
    });
    orch.start();
    await flush();
    expect(status("r1")).toBe("waiting");
    expect(status("r2")).toBe("idle");
    const pending = orch.runs()[0]?.pending ?? [];
    expect(pending).toEqual([
      {
        id: expect.stringMatching(/^r1#\d+$/),
        runId: "r1",
        toolCallId: "x",
        title: "rm -rf build",
        kind: "execute",
      },
    ]);
    const request = pending[0];
    if (!request) throw new Error("Missing pending request");
    expect(orch.answerPermission(request.id, "allow")).toBe(true);
    expect(orch.answerPermission(request.id, "allow")).toBe(false);
    await flush();
    expect(answers).toEqual(["allow"]);
    expect(status("r1")).toBe("idle");
    expect(store.events.filter((e) => e.type === "permission")).toMatchObject([
      { decision: "allowed", by: "user" },
    ]);
    expect(store.statuses("r1")).toContain("waiting");
    await orch.shutdown();
  });

  it("keeps startup permission requests waiting until answered", async () => {
    const { orch, agents, processes, status } = await setup({ mode: "interactive", prompt: "" });
    let release!: (value: string) => void;
    const metadata = new Promise<string>((resolve) => {
      release = resolve;
    });
    vi.spyOn(processes, "commandLine").mockReturnValue(metadata);
    orch.start();
    await flush();
    const session = agents.sessions[0];
    if (!session) throw new Error("Missing starting session");
    const decision = session.requestPermission({
      toolCallId: "start",
      title: "Inspect",
      kind: "execute",
    });
    release("agent");
    await flush();
    const request = orch.runs()[0]?.pending[0];
    if (!request) throw new Error("Missing startup request");
    expect(status("r1")).toBe("waiting");
    expect(() => orch.reply("r1", "next")).toThrow("idle");
    expect(orch.answerPermission(request.id, "deny")).toBe(true);
    expect(await decision).toBe("deny");
    expect(status("r1")).toBe("idle");
    await orch.shutdown();
  });

  it("returns to idle after an out-of-turn permission and withdraws it on shutdown", async () => {
    const { orch, agents } = await setup({ mode: "interactive", prompt: "" });
    orch.start();
    await flush();
    const agent = agents.sessions[0];
    if (!agent) throw new Error("Missing session");
    const request = { toolCallId: "inspect", kind: "execute" as const, title: "Inspect" };
    const decision = agent.requestPermission(request);
    const pending = orch.runs()[0]?.pending[0];
    if (!pending) throw new Error("Missing request");
    expect(orch.answerPermission(pending.id, "allow")).toBe(true);
    expect(await decision).toBe("allow");
    expect(orch.runs()[0]?.status).toBe("idle");
    const next = agent.requestPermission(request);
    await orch.shutdown();
    expect(await next).toBe("deny");
  });

  it("rejects a delayed permission answer when a replacement run reuses the same run ID", async () => {
    const options = { mode: "interactive" as const, script: () => "hang" as const };
    let previous: string | undefined;
    for (const answer of ["deny", "allow"] as const) {
      const { orch, agents } = await setup(options);
      orch.start();
      await flush();
      const session = agents.sessions[0];
      if (!session) throw new Error("Missing session");
      const decision = session.requestPermission({
        toolCallId: "tool",
        title: "Run command",
        kind: "execute",
      });
      const request = orch.runs()[0]?.pending[0];
      if (!request) throw new Error("Missing request");
      if (previous) expect(orch.answerPermission(previous, "allow")).toBe(false);
      expect(orch.answerPermission(request.id, answer)).toBe(true);
      expect(await decision).toBe(answer);
      previous = request.id;
      session.endTurn("end_turn");
      await flush();
      await orch.shutdown();
    }
  });

  it("cancelling a waiting turn withdraws its permission request", async () => {
    const { orch, agents, status, store } = await setup({
      mode: "interactive",
      script: (_t, s) => {
        void s.requestPermission({ toolCallId: "x", title: "t", kind: "execute" });
        return "hang";
      },
    });
    orch.start();
    await flush();
    expect(status("r1")).toBe("waiting");
    const [held] = orch.runs()[0]?.pending ?? [];
    // Saved so a restart can tell that the request was withdrawn, never to replay an answer.
    expect(store.records.get("r1")?.pendingAsks).toEqual([
      { id: held?.id, toolCallId: "x", title: "t", kind: "execute" },
    ]);
    orch.cancelTurn("r1");
    await flush();
    expect(orch.runs()[0]?.pending).toEqual([]);
    expect(status("r1")).toBe("idle");
    expect(store.records.get("r1")).not.toHaveProperty("pendingAsks");
    const next = agents.sessions[0]?.requestPermission({
      toolCallId: "next",
      title: "Inspect",
      kind: "execute",
    });
    const request = orch.runs()[0]?.pending[0];
    if (!request) throw new Error("Missing idle request after cancellation");
    expect(orch.answerPermission(request.id, "allow")).toBe(true);
    expect(await next).toBe("allow");
    await orch.shutdown();
  });
});

describe("shutdown", () => {
  it("cancels active turns, finishes idle runs, and cancels queued ones", async () => {
    let call = 0;
    const { orch, agents, status } = await setup({
      mode: "interactive",
      count: 3,
      maxParallel: 2,
      script: () => (++call === 1 ? "hang" : "end_turn"),
    });
    orch.start();
    await flush();
    expect([status("r1"), status("r2"), status("r3")]).toEqual(["running", "idle", "queued"]);
    await orch.shutdown();
    expect([status("r1"), status("r2"), status("r3")]).toEqual([
      "cancelled",
      "finished",
      "cancelled",
    ]);
    expect(orch.runs()[0]?.reason).toBe("cancelled during shutdown");
    expect(agents.sessions[0]?.cancels).toBe(1);
    expect(agents.sessions).toHaveLength(2);
  });

  it("a forced shutdown skips the grace periods", async () => {
    const { orch, agents, status } = await setup({ script: () => "hang" });
    orch.start();
    await flush();
    const session = agents.sessions[0];
    if (session === undefined) throw new Error("no session");
    session.onCancel = "ignore";
    void orch.shutdown();
    await flush();
    expect(status("r1")).toBe("running");
    await orch.shutdown(true);
    expect(session.stops[0]).toBe(0);
    expect(status("r1")).toBe("cancelled");
  });

  it("cancels a run whose agent is still starting", async () => {
    const { orch, agents, status } = await setup();
    agents.startGate = new Promise(() => {});
    orch.start();
    await flush();
    await orch.shutdown();
    expect(status("r1")).toBe("cancelled");
  });

  it("stops an agent that finishes starting after shutdown begins, before any prompt", async () => {
    const { orch, agents, status } = await setup();
    let release!: () => void;
    const started = new Promise<void>((resolve) => {
      release = resolve;
    });
    const start = agents.start.bind(agents);
    // Startup completes despite the abort, as when the agent was already initialized.
    agents.start = async (spec) => {
      await started;
      return start(spec);
    };
    orch.start();
    await flush();
    const shutdown = orch.shutdown();
    release();
    await shutdown;
    expect(status("r1")).toBe("cancelled");
    expect(orch.runs()[0]?.reason).toBe("cancelled before the first prompt");
    expect(agents.sessions[0]?.stops.length).toBeGreaterThan(0);
  });
});

describe("leftover commands", () => {
  const base = (over: Partial<RunRecord>): RunRecord => ({
    id: "r1",
    agent: "claude",
    status: "finished",
    firstPrompt: "p",
    turns: 1,
    base: "c0ffee",
    branch: "code60/r1",
    worktree: "/w/r1",
    ownerPid: 7,
    agentPid: 900,
    agentCommandLine: "node agent --acp",
    startedAt: "2026-01-01T00:00:00.000Z",
    ...over,
  });

  async function deps(record: RunRecord) {
    const store = new MemoryStore();
    await store.save(record);
    return { store, git: new FakeGit(), clock: new FakeClock(), processes: new FakeProcesses() };
  }

  it("marks a run interrupted only when its owner is gone, and reports a live agent", async () => {
    const d = await deps(base({ status: "running" }));
    d.processes.alive.add(7);
    expect((await listRuns(d))[0]?.record.status).toBe("running");

    d.processes.alive.clear();
    d.processes.groups.add(900);
    d.processes.commandLines.set(900, "node agent --acp");
    const [listed] = await listRuns(d);
    expect(listed).toMatchObject({ agentAlive: true, agentCommandLine: "node agent --acp" });
    expect(listed?.record).toMatchObject({
      status: "interrupted",
      reason: "the owning process (PID 7) is gone",
    });
    expect(d.store.records.get("r1")?.status).toBe("interrupted");
    expect(d.store.statuses("r1")).toEqual(["interrupted"]);
  });

  it("numbers the interrupted status after the saved ledger, and still marks a damaged one", async () => {
    const d = await deps(base({ status: "running" }));
    const at = "2026-01-01T00:00:01.000Z";
    await d.store.appendEvent({ runId: "r1", at, seq: 7, type: "note", text: "Last saved" });
    await listRuns(d);
    expect(d.store.events.at(-1)).toMatchObject({ seq: 8, type: "status", status: "interrupted" });

    const damaged = await deps(base({ status: "running" }));
    damaged.store.lastSeq = async () => {
      throw new Error("event 2 is damaged");
    };
    await listRuns(damaged);
    expect(damaged.store.records.get("r1")?.status).toBe("interrupted");
    expect(damaged.store.events.at(-1)).not.toHaveProperty("seq");
  });

  it("notes the permission requests that a stopped process withdrew, before the interruption", async () => {
    const ask = (n: number) => ({
      id: `r1#${n}`,
      toolCallId: `t${n}`,
      title: `Edit file ${n}`,
      kind: "edit" as const,
    });
    for (const asks of [[ask(1)], [ask(1), ask(2)]]) {
      const d = await deps(base({ status: "waiting", pendingAsks: asks }));
      await listRuns(d);
      expect(d.store.records.get("r1")).not.toHaveProperty("pendingAsks");
      expect(d.store.events.map(({ at: _at, ...event }) => event)).toEqual([
        {
          runId: "r1",
          seq: 1,
          type: "note",
          text:
            asks.length === 1
              ? "A permission request was withdrawn when Code60 stopped. The agent's tool calls were not allowed."
              : "2 permission requests were withdrawn when Code60 stopped. The agent's tool calls were not allowed.",
          detail: asks.map((a) => `edit: ${a.title}`).join("\n"),
        },
        {
          runId: "r1",
          seq: 2,
          type: "status",
          status: "interrupted",
          reason: "the owning process (PID 7) is gone",
        },
      ]);
      // No permission decision is recorded: nobody answered.
      expect(d.store.events.some((event) => event.type === "permission")).toBe(false);
    }
  });

  it("never marks a final run interrupted", async () => {
    const d = await deps(base({ status: "failed" }));
    expect((await listRuns(d))[0]?.record.status).toBe("failed");
  });

  it("discard refuses active runs and live agents, asks, then removes only that run", async () => {
    const active = await deps(base({ status: "idle" }));
    active.processes.alive.add(7);
    await expect(discardRun(active, "/repo", "r1", async () => true)).rejects.toThrow(/is idle/);

    const live = await deps(base({ status: "interrupted" }));
    live.processes.groups.add(900);
    await expect(discardRun(live, "/repo", "r1", async () => true)).rejects.toThrow(
      /may still be running/,
    );

    const d = await deps(base({}));
    d.git.files = [{ path: "a.txt", status: "modified" }];
    const declined = await discardRun(d, "/repo", "r1", async () => false);
    expect(declined.discarded).toBe(false);
    expect(d.git.removed).toEqual([]);
    const shown: string[] = [];
    const done = await discardRun(d, "/repo", "r1", async (files) => {
      shown.push(...files.map((f) => f.path));
      return true;
    });
    expect(shown).toEqual(["a.txt"]);
    expect(done.discarded).toBe(true);
    expect(d.git.removed).toEqual([{ path: "/w/r1", branch: "code60/r1" }]);
    expect(d.store.records.get("r1")?.discardedAt).toBeDefined();
    await expect(testDiffRun(d, "r1")).rejects.toThrow(/discarded/);
  });

  it("stop refuses when the command line does not match", async () => {
    const d = await deps(base({ status: "interrupted" }));
    d.processes.groups.add(900);
    d.processes.commandLines.set(900, "vim notes.txt");
    await expect(stopRun(d, "r1")).rejects.toThrow(/cannot confirm that process 900/);
    expect(d.processes.signals).toEqual([]);
  });

  it("stop kills a matching agent, escalating to SIGKILL", async () => {
    const d = await deps(base({ status: "interrupted" }));
    d.processes.groups.add(900);
    d.processes.commandLines.set(900, "node agent --acp");
    d.processes.ignores.add("SIGTERM");
    const result = stopRun(d, "r1");
    await d.clock.advance(5_000);
    expect(await result).toMatchObject({ stopped: true, pid: 900 });
    expect(d.processes.signals).toEqual([
      { pgid: 900, signal: "SIGTERM" },
      { pgid: 900, signal: "SIGKILL" },
    ]);
  });

  it("reads historical native identity metadata without authorizing a stop", async () => {
    const d = await deps(base({ agentIdentity: { createdAt: "42", owner: "S-1-5-21-1" } }));
    expect((await listRuns(d))[0]?.record.agentIdentity?.createdAt).toBe("42");
    await expect(stopRun(d, "r1")).rejects.toThrow("cannot authorize process termination");
    expect(d.processes.signals).toEqual([]);
  });

  it("stop refuses a run owned by a live process and reports nothing to stop", async () => {
    const owned = await deps(base({ status: "running" }));
    owned.processes.alive.add(7);
    await expect(stopRun(owned, "r1")).rejects.toThrow(/owned by a live process/);
    const gone = await deps(base({}));
    expect(await stopRun(gone, "r1")).toMatchObject({ stopped: false });
  });
});

describe("harness session controls", () => {
  const state = (): SessionState => ({
    model: null,
    modes: null,
    usage: null,
    settings: {
      confirmed: true,
      reportedAt: "2026-11-16T00:00:00.000Z",
      controls: [
        {
          id: "model",
          category: "model",
          name: "Model",
          currentValue: "m1",
          options: [
            { value: "m1", name: "One" },
            { value: "m2", name: "Two" },
          ],
        },
        {
          id: "effort",
          category: "thought_level",
          name: "Effort",
          currentValue: "low",
          options: [
            { value: "low", name: "Low" },
            { value: "high", name: "High" },
          ],
        },
      ],
    },
  });
  const selections = [
    { configId: "effort", value: "high", name: "High" },
    { configId: "model", value: "m2", name: "Two" },
  ];
  it("applies the model first before prompts and remembers explicit choices on memory replacement", async () => {
    const { orch, agents, status } = await setup({
      mode: "interactive",
      prompt: "",
      initialSettings: () => selections,
      memory: () => ({
        event: () => {},
        dispose: () => {},
        prepare: async () => ({ context: "", rollover: true, used: [] }),
      }),
    });
    const calls: string[] = [];
    const start = agents.start.bind(agents);
    agents.start = async (spec, signal) => {
      const session = await start(spec, signal);
      const current = state();
      return Object.assign(session, {
        sessionState: current,
        setMode: async (change: ModeChange) => {
          calls.push(`${agents.sessions.length}:${change.configId}:${change.value}`);
          expect(agents.sessions.at(-1)?.turnActive).toBe(false);
          const control = current.settings?.controls.find((c) => c.id === change.configId);
          if (control) control.currentValue = change.value;
          agents.sessions.at(-1)?.update({ type: "sessionState", state: structuredClone(current) });
        },
      });
    };
    orch.start();
    await flush();
    expect(status("r1")).toBe("idle");
    expect(calls).toEqual(["1:model:m2", "1:effort:high"]);
    expect(agents.sessions[0]?.prompts).toEqual([]);
    await orch.setMode("r1", { source: "config", configId: "model", value: "m1" });
    await orch.setMode("r1", { source: "config", configId: "effort", value: "high" });
    await orch.reply("r1", "next");
    await flush();
    expect(calls.slice(4)).toEqual(["2:effort:high"]);
    // The chosen model m1 already matches the connector; saved m2 must not return.
    expect(orch.runs()[0]?.sessionState?.settings?.controls[0]?.currentValue).toBe("m1");
    await orch.shutdown();
  });
  it.each(["missing", "rejected", "no-setter"] as const)(
    "notes an %s default without preventing startup",
    async (failure) => {
      const { orch, agents, store, status } = await setup({
        mode: "interactive",
        initialSettings: () => [
          { configId: "model", value: failure === "missing" ? "gone" : "m2", name: "Saved model" },
        ],
      });
      const start = agents.start.bind(agents);
      agents.start = async (spec, signal) =>
        Object.assign(await start(spec, signal), {
          sessionState: state(),
          ...(failure === "no-setter"
            ? {}
            : {
                setMode: async () => {
                  throw new Error("refused");
                },
              }),
        });
      orch.start();
      await flush();
      expect(status("r1")).toBe("idle");
      expect(store.events.some((e) => e.type === "note" && e.text.includes("Saved default"))).toBe(
        true,
      );
      expect(agents.sessions[0]?.prompts).toEqual(["do the thing"]);
      await orch.shutdown();
    },
  );
  it.each(["user", "timeout", "shutdown"] as const)(
    "stops a stalled replacement setting on %s without sending the request",
    async (cause) => {
      const { orch, agents, clock, store, status } = await setup({
        mode: "interactive",
        prompt: "",
        initialSettings: () => selections,
        memory: () => ({
          event: () => {},
          dispose: () => {},
          prepare: async () => ({ context: "", rollover: true, used: [] }),
        }),
      });
      const calls: string[] = [];
      const start = agents.start.bind(agents);
      agents.start = async (spec, signal) => {
        const session = await start(spec, signal);
        const current = state();
        return Object.assign(session, {
          sessionState: current,
          setMode: async (change: ModeChange) => {
            calls.push(`${session.pid}:${change.configId}`);
            if (session.pid !== 1000) return new Promise<void>(() => {});
            const control = current.settings?.controls.find((c) => c.id === change.configId);
            if (control) control.currentValue = change.value;
          },
        });
      };
      orch.start();
      await flush();
      expect(status("r1")).toBe("idle");
      const reply = orch.reply("r1", "never send this");
      await vi.waitFor(() => expect(calls).toContain("1001:model"));
      let shutdown: Promise<void> | undefined;
      if (cause === "timeout") await clock.advance(30 * MIN);
      else if (cause === "shutdown") shutdown = orch.shutdown();
      else orch.cancelTurn("r1");
      await vi.waitFor(() => expect(agents.sessions[1]?.stops).not.toEqual([]));
      await reply;
      await shutdown;
      expect(calls).toEqual(["1000:model", "1000:effort", "1001:model"]);
      expect(agents.sessions[1]?.prompts).toEqual([]);
      expect(status("r1")).not.toBe("idle");
      expect(store.events.some((e) => e.type === "note" && e.text.includes("Unsent request"))).toBe(
        true,
      );
      await orch.shutdown();
    },
  );
  it.each(["rejects", "stalls"] as const)(
    "fails promptless startup if the process exits and the setter %s",
    async (result) => {
      const { orch, agents, status } = await setup({
        mode: "interactive",
        prompt: "",
        initialSettings: () => selections,
      });
      const setter = vi.fn(async () => {
        agents.sessions[0]?.crash();
        if (result === "stalls") return new Promise<void>(() => {});
        throw new Error("agent exited");
      });
      const start = agents.start.bind(agents);
      agents.start = async (spec, signal) =>
        Object.assign(await start(spec, signal), { sessionState: state(), setMode: setter });
      orch.start();
      await vi.waitFor(() => expect(status("r1")).not.toBe("running"));
      expect(status("r1")).toBe("failed");
      expect(setter).toHaveBeenCalledTimes(1);
      expect(agents.sessions[0]?.prompts).toEqual([]);
      await orch.shutdown();
    },
  );
  it("cancels promptless startup while a saved setting is pending", async () => {
    const { orch, agents, status } = await setup({
      mode: "interactive",
      prompt: "",
      initialSettings: () => selections,
    });
    const setter = vi.fn(() => new Promise<void>(() => {}));
    const start = agents.start.bind(agents);
    agents.start = async (spec, signal) =>
      Object.assign(await start(spec, signal), { sessionState: state(), setMode: setter });
    orch.start();
    await vi.waitFor(() => expect(setter).toHaveBeenCalledTimes(1));
    await orch.shutdown();
    expect(status("r1")).toBe("cancelled");
    expect(agents.sessions[0]?.stops).not.toEqual([]);
    expect(agents.sessions[0]?.prompts).toEqual([]);
  });
  it("leaves headless provider defaults unchanged", async () => {
    const { orch, agents } = await setup({ initialSettings: () => selections });
    const start = agents.start.bind(agents);
    const setter = vi.fn();
    agents.start = async (spec, signal) =>
      Object.assign(await start(spec, signal), { sessionState: state(), setMode: setter });
    orch.start();
    await orch.done;
    expect(setter).not.toHaveBeenCalled();
  });
  it("persists initial and live state, isolates runs, and gates prompts without changing permissions", async () => {
    const state = {
      model: null,
      usage: { used: 42, size: 200, reportedAt: "2026-11-07T12:00:00.000Z" },
      modes: {
        source: "config" as const,
        confirmed: true,
        reportedAt: "2026-11-07T12:00:00.000Z",
        controls: [
          {
            id: "permissions",
            name: "Permissions",
            currentValue: "ask",
            options: [
              { value: "ask", name: "Ask" },
              { value: "full", name: "Full" },
            ],
          },
        ],
      },
    };
    const { orch, agents, store } = await setup({
      mode: "interactive",
      prompt: "",
      count: 2,
      overrides: { allowAll: true },
    });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const start = agents.start.bind(agents);
    const setter = vi.fn(async () => {
      await gate;
    });
    agents.start = async (spec, signal) =>
      Object.assign(await start(spec, signal), {
        sessionState: state,
        setMode: setter,
      });
    orch.start();
    await flush();
    expect(orch.runs()[0]?.sessionState).toEqual(state);
    expect(store.records.get("r1")?.sessionState).toEqual(state);
    const change = { source: "config" as const, configId: "permissions", value: "full" };
    const pending = orch.setMode("r1", change);
    expect(orch.runs()[0]?.modeChanging).toBe(true);
    expect(orch.runs()[1]?.modeChanging).toBe(false);
    expect(() => orch.reply("r1", "no overlap")).toThrow(/idle/);
    expect(() => orch.reply("r1", "automatic", "automatic")).toThrow(/idle/);
    await expect(orch.setMode("r1", change)).rejects.toThrow(/idle/);
    release();
    await pending;
    expect(setter).toHaveBeenCalledTimes(1);
    expect(orch.runs()[0]?.modeChanging).toBe(false);
    await expect(orch.setMode("r1", { ...change, value: "invented" })).rejects.toThrow(
      /no longer available/,
    );
    const updated = { ...state, usage: { ...state.usage, used: 10 } };
    agents.sessions[0]?.update({ type: "sessionState", state: updated });
    agents.sessions[0]?.update({ type: "sessionState", state: updated });
    expect(store.records.get("r1")?.sessionState?.usage?.used).toBe(10);
    expect(orch.runs()[1]?.sessionState?.usage?.used).toBe(42);
    expect(
      store.events.filter((event) => event.runId === "r1" && event.type === "sessionState"),
    ).toHaveLength(2);
    expect(
      await agents.sessions[0]?.requestPermission({
        toolCallId: "t1",
        title: "Execute",
        kind: "execute",
      }),
    ).toBe("allow");
    await orch.shutdown();
    expect(store.records.get("r1")?.sessionState?.usage?.used).toBe(10);
    await expect(orch.setMode("r1", change)).rejects.toThrow(/idle/);
  });

  it("keeps a stopped queued run cancelled without creating a worktree when slots free up", async () => {
    const { orch, agents, git, store, status } = await setup({
      count: 3,
      maxParallel: 1,
      mode: "interactive",
      prompt: "",
    });
    let releaseFirst!: () => void;
    const firstTurn = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const origStart = agents.start.bind(agents);
    let call = 0;
    agents.start = async (spec, signal) => {
      const idx = ++call;
      const session = await origStart(spec, signal);
      if (idx === 1) {
        await firstTurn;
      }
      return session;
    };
    orch.start();
    await vi.waitFor(() => expect(status("r1")).toBe("running"));
    expect(status("r2")).toBe("queued");
    expect(status("r3")).toBe("queued");

    await orch.stop("r2");
    expect(status("r2")).toBe("cancelled");

    releaseFirst();
    await vi.waitFor(() => expect(status("r1")).toBe("idle"));
    await orch.stop("r1");
    await vi.waitFor(() => expect(status("r3")).toBe("idle"));

    expect(status("r2")).toBe("cancelled");
    expect(store.records.get("r2")?.status).toBe("cancelled");
    expect(git.worktrees.map((spec) => spec.branch)).not.toContain("code60/r2");
    await orch.shutdown();
  });

  it("ends an interactive run when the agent exits right as its turn resolves", async () => {
    const { orch, agents, status } = await setup({ mode: "interactive", prompt: "" });
    orch.start();
    await vi.waitFor(() => expect(status("r1")).toBe("idle"));
    const session = agents.sessions[0];
    if (!session) throw new Error("Missing session");
    agents.script = () => "hang";
    const originalPrompt = session.prompt.bind(session);
    session.prompt = async (text) => {
      const promise = originalPrompt(text);
      session.crash();
      session.endTurn("end_turn");
      return promise;
    };
    await orch.reply("r1", "run and exit");
    await orch.settled("r1");
    expect(status("r1")).toBe("failed");
  });
});

async function testDiffRun(deps: Parameters<typeof prepareDiff>[0], id: string) {
  return executeDiff(deps.git, await prepareDiff(deps, id));
}
