import { describe, expect, it } from "vitest";
import { type AgentSession, type AgentSpec, AgentStartError } from "../src/agents/index.js";
import { createOrchestrator } from "../src/core/orchestrator.js";
import type { RunEvent, RunRecord } from "../src/core/types.js";
import {
  FakeAgents,
  FakeClock,
  FakeGit,
  FakeProcesses,
  type FakeSession,
  MemoryStore,
  type TurnScript,
} from "./fakes.js";
import { syntheticSecret } from "./support/synthetic-secrets.js";

/**
 * Root cause of "Error" notices on restored chats: Claude Code writes its own timing log
 * (`[session/create] ... phase=...`, `[idle-compaction] skip: ...`) to stderr on every start
 * and resume. A run emits that tail when its session pauses or ends, and every stderr event
 * was shown as an error, so a chat restored and later paused or finished showed routine output
 * as a failure. The run now marks the tail `diagnostic` unless the path that emits it failed.
 */
describe("agent stderr level", () => {
  const CLAUDE_STDERR = [
    "[session/create] start phase=spawn elapsed_ms=4",
    "[session/create] done phase=ready elapsed_ms=812",
    "resume-transcript: loaded 42 messages from the saved session",
    "[session/query] resume=true session=fake-session-1000",
    "[idle-compaction] skip: context below threshold",
    "",
  ].join("\n");

  /** Fake Claude Code agents whose every session has written `stderr`. */
  class ClaudeCodeAgents extends FakeAgents {
    constructor(
      private readonly stderr: string,
      script?: TurnScript,
    ) {
      super(script);
    }
    private withStderr(session: AgentSession): AgentSession {
      (session as FakeSession).stderrTail = () => this.stderr;
      return session;
    }
    override async start(spec: AgentSpec, signal?: AbortSignal): Promise<AgentSession> {
      return this.withStderr(await super.start(spec, signal));
    }
    override async restore(
      spec: AgentSpec,
      sessionId: string,
      signal?: AbortSignal,
    ): Promise<AgentSession> {
      return this.withStderr(await super.restore(spec, sessionId, signal));
    }
  }

  const TIMEOUT_MS = 30_000;
  const options = (mode: "interactive" | "headless", recovery?: RunRecord) => ({
    mode,
    prompt: "Do it",
    agents: [{ name: "claude", config: { command: ["claude", "acp"] as [string, string] } }],
    base: "c0ffee",
    repoDir: "/repo",
    worktreeRoot: "/worktrees",
    turnTimeoutMs: TIMEOUT_MS,
    maxParallel: 1,
    policy: { default: "allow" as const },
    ...(recovery === undefined ? {} : { recovery }),
  });

  async function setup(agents: FakeAgents, mode: "interactive" | "headless", recovery?: RunRecord) {
    const clock = new FakeClock();
    const store = new MemoryStore();
    if (recovery !== undefined) await store.save(recovery);
    const orchestrator = await createOrchestrator(
      { agents, git: new FakeGit(), store, clock, processes: new FakeProcesses(), ownerPid: 500 },
      options(mode, recovery),
    );
    const stderr = () =>
      store.events.filter(
        (event): event is Extract<RunEvent, { type: "stderr" }> => event.type === "stderr",
      );
    return { clock, store, orchestrator, stderr };
  }

  it("marks a restored Claude Code session's pause and finish output as diagnostics", async () => {
    // A chat created before this Code60 process: paused, then restored from its saved session.
    const saved: RunRecord = {
      id: "r1",
      agent: "claude",
      status: "paused",
      pause: { at: "2026-11-02T11:30:00.000Z", turnCutShort: false },
      firstPrompt: "Do it",
      turns: 1,
      base: "c0ffee",
      branch: "code60/r1",
      worktree: "/worktrees/r1",
      ownerPid: 999,
      agentPid: 1000,
      acpSessionId: "fake-session-1000",
      startedAt: "2026-11-02T11:00:00.000Z",
    };
    const agents = new ClaudeCodeAgents(CLAUDE_STDERR);
    const { orchestrator, stderr, store } = await setup(agents, "interactive", saved);
    orchestrator.start();

    expect(await orchestrator.resume("r1")).toEqual({ type: "restored" });
    expect(agents.restores.map((restore) => restore.sessionId)).toEqual(["fake-session-1000"]);
    await orchestrator.reply("r1", "Carry on");
    await expect.poll(() => orchestrator.runs()[0]?.status).toBe("idle");

    await orchestrator.pause("r1", { at: "now" });
    expect(orchestrator.runs()[0]?.status).toBe("paused");
    expect(stderr()).toEqual([
      expect.objectContaining({ text: CLAUDE_STDERR, level: "diagnostic" }),
    ]);

    expect(await orchestrator.resume("r1")).toEqual({ type: "restored" });
    orchestrator.finish("r1");
    await orchestrator.settled("r1");
    expect((await store.read("r1")).status).toBe("finished");
    const events = stderr();
    expect(events).toHaveLength(2);
    for (const event of events) {
      expect(event.level).toBe("diagnostic");
      expect(event.text).toContain("[session/create]");
      expect(event.text).toContain("resume-transcript");
      expect(event.text).toContain("[session/query] resume=");
      expect(event.text).toContain("[idle-compaction]");
    }
    await orchestrator.shutdown();
  });

  it("marks the output of a start failure as an error", async () => {
    const agents = new ClaudeCodeAgents(CLAUDE_STDERR);
    agents.startError = new AgentStartError("the agent exited during startup", CLAUDE_STDERR);
    const { orchestrator, stderr } = await setup(agents, "headless");
    orchestrator.start();
    await orchestrator.done;
    expect(orchestrator.runs()[0]?.status).toBe("failed");
    expect(stderr()).toEqual([expect.objectContaining({ text: CLAUDE_STDERR, level: "error" })]);
  });

  it("marks the output of a failed turn as an error", async () => {
    const agents = new ClaudeCodeAgents(CLAUDE_STDERR, () => new Error("agent exited with code 1"));
    const { orchestrator, stderr } = await setup(agents, "headless");
    orchestrator.start();
    await orchestrator.done;
    expect(orchestrator.runs()[0]?.status).toBe("failed");
    expect(stderr()).toEqual([expect.objectContaining({ text: CLAUDE_STDERR, level: "error" })]);
  });

  it("marks the output of a timed-out run as an error", async () => {
    const agents = new ClaudeCodeAgents(CLAUDE_STDERR, () => "hang");
    const { orchestrator, stderr, clock } = await setup(agents, "headless");
    orchestrator.start();
    await expect.poll(() => agents.sessions[0]?.prompts.length).toBe(1);
    await clock.advance(TIMEOUT_MS);
    await orchestrator.done;
    expect(orchestrator.runs()[0]?.status).toBe("timed_out");
    expect(stderr()).toEqual([expect.objectContaining({ text: CLAUDE_STDERR, level: "error" })]);
  });

  it("marks the output of a turn that fails while a pause is pending as an error", async () => {
    const agents = new ClaudeCodeAgents(CLAUDE_STDERR, () => "hang");
    const { orchestrator, stderr } = await setup(agents, "interactive");
    orchestrator.start();
    await expect.poll(() => agents.sessions[0]?.prompts.length).toBe(1);
    const id = orchestrator.runs()[0]?.id as string;
    const paused = orchestrator.pause(id, { at: "turnEnd" });
    agents.sessions[0]?.failTurn(new Error("agent exited with code 1"));
    await paused;
    expect(orchestrator.runs()[0]?.status).toBe("paused");
    expect(stderr()).toEqual([expect.objectContaining({ text: CLAUDE_STDERR, level: "error" })]);
    await orchestrator.shutdown();
  });

  it("marks the output of a turn that ends normally before a pending pause as diagnostics", async () => {
    const agents = new ClaudeCodeAgents(CLAUDE_STDERR, () => "hang");
    const { orchestrator, stderr } = await setup(agents, "interactive");
    orchestrator.start();
    await expect.poll(() => agents.sessions[0]?.prompts.length).toBe(1);
    const id = orchestrator.runs()[0]?.id as string;
    const paused = orchestrator.pause(id, { at: "turnEnd" });
    agents.sessions[0]?.endTurn("end_turn");
    await paused;
    expect(orchestrator.runs()[0]?.status).toBe("paused");
    expect(stderr()).toEqual([
      expect.objectContaining({ text: CLAUDE_STDERR, level: "diagnostic" }),
    ]);
    await orchestrator.shutdown();
  });

  it("marks the output of a failed handoff turn as an error", async () => {
    const saved: RunRecord = {
      id: "r1",
      agent: "claude",
      status: "interrupted",
      reason: "the owning process is gone",
      firstPrompt: "Do it",
      turns: 1,
      base: "c0ffee",
      branch: "code60/r1",
      worktree: "/worktrees/r1",
      ownerPid: 999,
      startedAt: "2026-11-02T11:00:00.000Z",
    };
    const agents = new ClaudeCodeAgents(CLAUDE_STDERR, () => new Error("agent exited with code 1"));
    const { orchestrator, stderr, store } = await setup(agents, "interactive", saved);
    orchestrator.start();
    await orchestrator.handoff("r1", "Summary", "Carry on", "Restore is unavailable.");
    await orchestrator.settled("r1");
    const record = await store.read("r1");
    expect(record.status).toBe("interrupted");
    expect(record.reason).toMatch(/^the handoff session could not complete/);
    expect(stderr()).toEqual([expect.objectContaining({ text: CLAUDE_STDERR, level: "error" })]);
    await orchestrator.shutdown();
  });

  it("marks the output of a handoff turn cut short by shutdown as diagnostics", async () => {
    const saved: RunRecord = {
      id: "r1",
      agent: "claude",
      status: "interrupted",
      reason: "the owning process is gone",
      firstPrompt: "Do it",
      turns: 1,
      base: "c0ffee",
      branch: "code60/r1",
      worktree: "/worktrees/r1",
      ownerPid: 999,
      startedAt: "2026-11-02T11:00:00.000Z",
    };
    const agents = new ClaudeCodeAgents(CLAUDE_STDERR, () => "hang");
    const { orchestrator, stderr } = await setup(agents, "interactive", saved);
    orchestrator.start();
    await orchestrator.handoff("r1", "Summary", "Carry on", "Restore is unavailable.");
    await expect.poll(() => agents.sessions[0]?.prompts.length).toBe(1);
    await orchestrator.shutdown();
    expect(stderr()).toEqual([
      expect.objectContaining({ text: CLAUDE_STDERR, level: "diagnostic" }),
    ]);
  });

  it("still redacts credentials and bounds the output at 64 KiB", async () => {
    const key = syntheticSecret("sk", "proj", "Ab9xAb9xAb9xAb9xAb9xAb9x");
    const noisy = `${CLAUDE_STDERR}api_key=${key}\n${"x".repeat(70 * 1024)}`;
    const agents = new ClaudeCodeAgents(noisy);
    const { orchestrator, stderr } = await setup(agents, "headless");
    orchestrator.start();
    await orchestrator.done;
    expect(orchestrator.runs()[0]?.status).toBe("finished");
    const [event] = stderr();
    expect(event?.level).toBe("diagnostic");
    expect(event?.text).toContain("api_key=[REDACTED]");
    expect(event?.text).not.toContain(key);
    expect(event?.text.length).toBeLessThanOrEqual(64 * 1024);
    expect(event?.text.endsWith("…")).toBe(true);
  });
});

/**
 * Regression for REQ-2.1 and REQ-2.2. Root cause of the "Error" notice on restored Claude Code
 * chats: the restore itself succeeds and keeps history. Claude Code writes its own timing log
 * (`[session/create] ... phase=...`, `phase=resume-transcript`, `[session/query] ... resume=`,
 * `[idle-compaction] skip: ...`) to stderr on every start and resume. A chat never pauses; Code60
 * writes that stderr tail as a run event when the chat's session ends (`Run.end`, at quit,
 * project switch, Stop or rewind), and every stderr event used to render as an error. This test
 * pins the restore: same saved session id, idle then running, never failed, and the tail written
 * when the restored session ends is `diagnostic`.
 */
describe("restored Claude Code chat", () => {
  const RESUME_STDERR = [
    "[session/create] sessionId=saved-claude-session phase=spawn elapsed_ms=3",
    "[session/create] sessionId=saved-claude-session phase=resume-transcript elapsed_ms=140",
    "[session/query] sessionId=saved-claude-session resume=saved-claude-session",
    "[idle-compaction] skip: context below threshold",
    "",
  ].join("\n");

  class ResumingClaudeAgents extends FakeAgents {
    override async restore(
      spec: AgentSpec,
      sessionId: string,
      signal?: AbortSignal,
    ): Promise<AgentSession> {
      const session = await super.restore(spec, sessionId, signal);
      (session as FakeSession).stderrTail = () => RESUME_STDERR;
      return session;
    }
  }

  it("resumes with the same session id and ends with diagnostic stderr", async () => {
    // A chat that ended in an earlier Code60 process (quit closes it as finished).
    const saved: RunRecord = {
      id: "r1",
      agent: "claude",
      status: "finished",
      firstPrompt: "Do it",
      turns: 1,
      base: "c0ffee",
      branch: "code60/r1",
      worktree: "/worktrees/r1",
      ownerPid: 999,
      agentPid: 1000,
      acpSessionId: "saved-claude-session",
      startedAt: "2026-11-02T11:00:00.000Z",
      endedAt: "2026-11-02T11:30:00.000Z",
    };
    const store = new MemoryStore();
    await store.save(saved);
    const agents = new ResumingClaudeAgents();
    const orchestrator = await createOrchestrator(
      {
        agents,
        git: new FakeGit(),
        store,
        clock: new FakeClock(),
        processes: new FakeProcesses(),
        ownerPid: 500,
      },
      {
        mode: "interactive",
        prompt: "Do it",
        agents: [{ name: "claude", config: { command: ["claude", "acp"] } }],
        base: "c0ffee",
        repoDir: "/repo",
        worktreeRoot: "/worktrees",
        turnTimeoutMs: 30_000,
        maxParallel: 1,
        policy: { default: "allow" },
        recovery: saved,
      },
    );
    orchestrator.start();

    expect(await orchestrator.restore("r1")).toEqual({ type: "restored" });
    expect(agents.restores.map((restore) => restore.sessionId)).toEqual(["saved-claude-session"]);
    expect(agents.sessions).toHaveLength(1);
    expect((await store.read("r1")).acpSessionId).toBe("saved-claude-session");

    await orchestrator.reply("r1", "Carry on");
    await expect.poll(() => orchestrator.runs()[0]?.status).toBe("idle");
    // The provider reloads the earlier conversation itself; Code60 sends only the new message.
    expect(agents.sessions[0]?.prompts).toEqual(["Carry on"]);

    await orchestrator.shutdown();
    const record = await store.read("r1");
    expect(record.status).toBe("finished");
    expect(record.acpSessionId).toBe("saved-claude-session");

    const statuses = store.events.flatMap((event) =>
      event.type === "status" ? [event.status] : [],
    );
    expect(statuses.slice(0, 2)).toEqual(["idle", "running"]);
    expect(statuses).not.toContain("failed");
    const stderr = store.events.filter(
      (event): event is Extract<RunEvent, { type: "stderr" }> => event.type === "stderr",
    );
    expect(stderr).toEqual([expect.objectContaining({ text: RESUME_STDERR, level: "diagnostic" })]);
  });
});
