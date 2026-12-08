import { describe, expect, it } from "vitest";
import { markInterrupted } from "../../src/core/commands.js";
import { pausedAfterRestart } from "../../src/core/kernel/index.js";
import { createOrchestrator } from "../../src/core/orchestrator.js";
import type { RunRecord } from "../../src/core/types.js";
import type { FakeSession, TurnScript } from "../fakes.js";
import { kernelHarness } from "../support/kernel-harness.js";

const SNAPSHOT = "5".repeat(40);
const once = [{ optionId: "o", name: "Allow once", kind: "allow_once" }];
const agentList = [{ name: "claude", config: { command: ["claude", "acp"] as [string, string] } }];

function options(mode: "interactive" | "headless" = "interactive") {
  return {
    mode,
    prompt: "Do it",
    agents: agentList,
    base: "c0ffee",
    repoDir: "/repo",
    worktreeRoot: "/worktrees",
    turnTimeoutMs: 30_000,
    maxParallel: 1,
    policy: { default: "ask" as const, read: "allow" as const },
  };
}

async function start(script: TurnScript = () => "hang") {
  const harness = kernelHarness();
  const { agents, git, clock, processes, store } = harness;
  agents.script = script;
  const snapshots: string[] = [];
  git.tasks = {
    snapshot: async (directory: string) => {
      snapshots.push(directory);
      return SNAPSHOT;
    },
  } as NonNullable<typeof git.tasks>;
  const orchestrator = await createOrchestrator(
    { agents, git, store, clock, processes, ownerPid: 500 },
    options(),
  );
  orchestrator.start();
  await expect.poll(() => agents.sessions[0]?.prompts.length).toBe(1);
  const id = orchestrator.runs()[0]?.id ?? "";
  const status = () => orchestrator.runs()[0]?.status;
  return {
    ...harness,
    orchestrator,
    id,
    status,
    snapshots,
    fake: agents.sessions[0] as FakeSession,
  };
}

describe("kernel contract: pause (section 2.8)", () => {
  it("pauses now by cancelling the turn, stopping the agent and keeping the session ID", async () => {
    const { orchestrator, store, id, status, fake, snapshots } = await start();
    const ask = fake.requestPermission({
      toolCallId: "t1",
      title: "Run",
      kind: "execute",
      options: once,
    });
    await expect.poll(status).toBe("waiting");

    await orchestrator.pause(id, { at: "now" });
    expect(status()).toBe("paused");
    expect(await ask).toBe("deny");
    expect(fake.cancels).toBe(1);
    expect(fake.stops).toHaveLength(1);
    expect(orchestrator.runs()[0]?.pending).toEqual([]);

    const record = await store.read(id);
    expect(record.status).toBe("paused");
    expect(record.acpSessionId).toBe(fake.sessionId);
    expect(record.pausing).toBeUndefined();
    expect(record.pendingPermissions).toBeUndefined();
    expect(record.pause).toEqual({
      at: "2026-11-02T12:00:00.000Z",
      turnCutShort: true,
      baseline: SNAPSHOT,
    });
    expect(snapshots).toEqual([record.worktree]);
    const events = await store.readEvents(id);
    expect(events.find((event) => event.type === "turnEnd")).toMatchObject({
      stopReason: "cancelled",
      outcome: "cancelled",
    });
    expect(events.at(-1)).toMatchObject({ type: "status", status: "paused" });
    await orchestrator.shutdown();
    expect((await store.read(id)).status).toBe("paused");
  });

  it("pauses at the end of the turn without cutting it short", async () => {
    const { orchestrator, store, id, status, fake } = await start();
    const paused = orchestrator.pause(id, { at: "turnEnd" });
    await expect.poll(() => orchestrator.runs()[0]?.pausing).toBe("turnEnd");
    await expect.poll(async () => (await store.read(id)).pausing).toBe("turnEnd");
    expect(status()).toBe("running");
    expect(fake.cancels).toBe(0);

    fake.endTurn("end_turn");
    await paused;
    expect(status()).toBe("paused");
    expect(fake.cancels).toBe(0);
    expect(fake.stops).toHaveLength(1);
    expect((await store.read(id)).pause?.turnCutShort).toBe(false);
    const turnEnd = (await store.readEvents(id)).find((event) => event.type === "turnEnd");
    expect(turnEnd).toMatchObject({ stopReason: "end_turn", outcome: "finished" });
    await orchestrator.shutdown();
  });

  it("lets a later `now` override a pending `turnEnd`", async () => {
    const { orchestrator, store, id, status, fake } = await start();
    const atTurnEnd = orchestrator.pause(id, { at: "turnEnd" });
    await orchestrator.pause(id, { at: "now" });
    await atTurnEnd;
    expect(status()).toBe("paused");
    expect(fake.cancels).toBe(1);
    expect((await store.read(id)).pause?.turnCutShort).toBe(true);
    await orchestrator.shutdown();
  });

  it("pauses an idle run at once and stops its active clock", async () => {
    const { orchestrator, store, clock, id, status, fake } = await start(() => "end_turn");
    await expect.poll(status).toBe("idle");
    await orchestrator.pause(id, { at: "turnEnd" });
    expect(status()).toBe("paused");
    expect(fake.stops).toHaveLength(1);
    expect((await store.read(id)).pause?.turnCutShort).toBe(false);
    const before = (await store.read(id)).activeMs;
    await clock.advance(3_600_000);
    expect(status()).toBe("paused");
    expect((await store.read(id)).activeMs).toBe(before);
    // A paused run takes no prompt and is not recovered like an ended one.
    expect(() => orchestrator.reply(id, "more")).toThrow(/is paused/);
    await expect(orchestrator.restore(id)).rejects.toThrow(/resume it instead/);
    await orchestrator.shutdown();
  });

  it("still pauses when the agent ignores the cancellation, after the grace period", async () => {
    const { orchestrator, store, clock, id, status, fake } = await start();
    fake.onCancel = "ignore";
    const paused = orchestrator.pause(id, { at: "now" });
    await clock.advance(10_000);
    await paused;
    expect(status()).toBe("paused");
    expect((await store.read(id)).pause?.turnCutShort).toBe(true);
    await orchestrator.shutdown();
  });

  it("fails the run instead of pausing when the agent stop cannot be verified", async () => {
    const { orchestrator, id, status, fake } = await start(() => "end_turn");
    await expect.poll(status).toBe("idle");
    fake.stop = async () => {
      throw new Error("still alive");
    };
    await orchestrator.pause(id, { at: "now" });
    expect(status()).toBe("failed");
    expect(orchestrator.runs()[0]?.reason).toContain(
      "could not verify agent cleanup while pausing",
    );
  });

  it("refuses to pause a headless run or one that has ended", async () => {
    const { agents, git, clock, processes, store } = kernelHarness();
    agents.script = () => "hang";
    const headless = await createOrchestrator(
      { agents, git, store, clock, processes, ownerPid: 500 },
      options("headless"),
    );
    headless.start();
    await expect.poll(() => agents.sessions[0]?.turnActive).toBe(true);
    const id = headless.runs()[0]?.id ?? "";
    expect(() => headless.pause(id, { at: "now" })).toThrow(/can be stopped but not paused/);
    await headless.shutdown(true);

    const ended = await start(() => "end_turn");
    await expect.poll(ended.status).toBe("idle");
    ended.orchestrator.finish(ended.id);
    await ended.orchestrator.done;
    expect(() => ended.orchestrator.pause(ended.id, { at: "now" })).toThrow(
      /only a started run can be paused/,
    );
    await expect(ended.orchestrator.resume(ended.id)).rejects.toThrow(
      /only a paused run can be resumed/,
    );
  });
});

describe("kernel contract: resume (section 2.8)", () => {
  it("restores the saved session and tells the agent what happened, without replaying a prompt", async () => {
    const { orchestrator, agents, git, store, id, status, fake } = await start();
    await orchestrator.pause(id, { at: "now" });
    git.files = [
      { path: "src/a.ts", status: "modified" },
      { path: "notes.md", status: "added" },
    ];

    agents.script = () => "end_turn";
    expect(await orchestrator.resume(id)).toEqual({ type: "restored" });
    expect(status()).toBe("idle");
    expect(agents.restores.map((restore) => restore.sessionId)).toEqual([fake.sessionId]);
    const restored = agents.sessions[1] as FakeSession;
    // Resuming sends nothing: a dispatched prompt is never replayed.
    expect(restored.prompts).toEqual([]);
    expect(fake.prompts).toHaveLength(1);
    const record = await store.read(id);
    expect(record.pause).toBeUndefined();
    expect(record.acpSessionId).toBe(fake.sessionId);
    expect(git.compared.at(-1)).toEqual({ worktree: record.worktree, base: SNAPSHOT });

    await orchestrator.reply(id, "Carry on");
    await expect.poll(() => restored.prompts.length).toBe(1);
    const sent = restored.prompts[0] ?? "";
    expect(sent).toContain("Code60 paused this run at 2026-11-02T12:00:00.000Z");
    expect(sent).toContain("This is the same agent session as before the pause.");
    expect(sent).toContain("was cancelled before it finished");
    expect(sent).toContain("changed while the run was paused (2):\n- src/a.ts\n- notes.md");
    expect(sent.endsWith("Carry on")).toBe(true);
    // The recorded prompt is what the person typed; the notice is sent once only.
    const prompts = (await store.readEvents(id)).filter((event) => event.type === "prompt");
    expect(prompts.at(-1)).toMatchObject({ text: "Carry on" });
    await expect.poll(status).toBe("idle");
    await orchestrator.reply(id, "And again");
    await expect.poll(() => restored.prompts.length).toBe(2);
    expect(restored.prompts[1]).toBe("And again");
    await orchestrator.shutdown();
  });

  it("hands off to a fresh session with a ledger summary when the provider cannot restore", async () => {
    const { orchestrator, agents, store, id, status, fake } = await start(() => "end_turn");
    await expect.poll(status).toBe("idle");
    await orchestrator.pause(id, { at: "now" });
    agents.restoreUnavailable = true;

    expect(await orchestrator.resume(id)).toEqual({ type: "handoff" });
    expect(status()).toBe("idle");
    const fresh = agents.sessions[1] as FakeSession;
    expect(fresh.sessionId).not.toBe(fake.sessionId);
    expect(fresh.prompts).toEqual([]);
    const note = (await store.readEvents(id)).findLast((event) => event.type === "note");
    expect(note).toMatchObject({ text: expect.stringContaining("fresh agent session") });

    await orchestrator.reply(id, "Carry on");
    await expect.poll(() => fresh.prompts.length).toBe(1);
    const sent = fresh.prompts[0] ?? "";
    expect(sent).toContain("Continue a Code60 run in the existing worktree.");
    expect(sent).toContain("Saved prompts:\n- Do it");
    expect(sent).toContain("so this is a new session that starts from a summary");
    expect(sent).toContain("No turn was running when the run paused.");
    expect(sent).toContain("No files in the worktree changed while the run was paused.");
    expect(sent.endsWith("Carry on")).toBe(true);
    await expect.poll(async () => (await store.read(id)).acpSessionId).toBe(fresh.sessionId);
    await orchestrator.shutdown();
  });

  it("stays paused when no session can be opened, and refuses while the old agent is alive", async () => {
    const { orchestrator, agents, processes, store, id, status } = await start(() => "end_turn");
    await expect.poll(status).toBe("idle");
    await orchestrator.pause(id, { at: "now" });
    agents.restoreUnavailable = true;
    agents.startError = new Error("agent missing");
    await expect(orchestrator.resume(id)).rejects.toThrow(/could not resume run .*agent missing/);
    expect(status()).toBe("paused");
    expect((await store.read(id)).pause).toBeDefined();

    const pid = (await store.read(id)).agentPid as number;
    processes.groups.add(pid);
    await expect(orchestrator.resume(id)).rejects.toThrow(/still alive/);
    processes.groups.delete(pid);
    agents.startError = undefined;
    expect(await orchestrator.resume(id)).toEqual({ type: "handoff" });
    await orchestrator.shutdown();
  });

  it("says so when it cannot tell which files changed", async () => {
    const { orchestrator, agents, git, id, status } = await start(() => "end_turn");
    await expect.poll(status).toBe("idle");
    delete git.tasks;
    await orchestrator.pause(id, { at: "now" });
    await orchestrator.resume(id);
    const restored = agents.sessions[1] as FakeSession;
    await orchestrator.reply(id, "Carry on");
    await expect.poll(() => restored.prompts.length).toBe(1);
    expect(restored.prompts[0]).toContain("could not determine which files changed");
    expect(git.compared).toEqual([]);
    await orchestrator.shutdown();
  });
});

describe("kernel contract: pause across a restart", () => {
  const record = (extra: Partial<RunRecord>): RunRecord => ({
    id: "r1",
    agent: "claude",
    status: "running",
    firstPrompt: "Do it",
    turns: 1,
    base: "c0ffee",
    branch: "code60/r1",
    worktree: "/worktrees/r1",
    ownerPid: 999,
    agentPid: 1000,
    acpSessionId: "fake-session-1000",
    startedAt: "2026-11-02T11:00:00.000Z",
    ...extra,
  });

  it("ends a run left pausing as paused, and one not pausing as interrupted", async () => {
    const { clock, processes, store } = kernelHarness();
    const pausing = record({ pausing: "turnEnd" });
    const idle = record({ id: "r2", status: "idle", pausing: "now" });
    const plain = record({ id: "r3" });
    expect(await markInterrupted({ store, clock, processes }, [pausing, idle, plain])).toBe(3);
    expect(pausing).toMatchObject({
      status: "paused",
      pause: { at: "2026-11-02T12:00:00.000Z", turnCutShort: true },
    });
    expect(pausing.pausing).toBeUndefined();
    expect(idle).toMatchObject({ status: "paused", pause: { turnCutShort: false } });
    expect(plain.status).toBe("interrupted");
    expect(store.events.map((event) => event.type === "status" && event.status)).toEqual([
      "paused",
      "paused",
      "interrupted",
    ]);
    // Paused is not active: nothing reconciles or starts it again on its own.
    expect(await markInterrupted({ store, clock, processes }, [pausing, idle, plain])).toBe(0);
    expect(pausedAfterRestart("waiting")).toEqual({ turnCutShort: true });
  });

  it("resumes a run paused by an earlier process, continuing its event sequence", async () => {
    const { agents, git, clock, processes, store } = kernelHarness();
    const saved = record({
      status: "paused",
      pause: { at: "2026-11-02T11:30:00.000Z", turnCutShort: true },
    });
    await store.save(saved);
    await store.appendEvent({
      runId: "r1",
      at: saved.startedAt,
      seq: 1,
      type: "prompt",
      turn: 1,
      text: "Do it",
    });
    const orchestrator = await createOrchestrator(
      { agents, git, store, clock, processes, ownerPid: 500 },
      { ...options(), recovery: saved },
    );
    orchestrator.start();
    // A paused run never starts on its own.
    expect(agents.sessions).toHaveLength(0);
    expect(orchestrator.runs()[0]?.status).toBe("paused");

    expect(await orchestrator.resume("r1")).toEqual({ type: "restored" });
    expect(agents.restores[0]?.sessionId).toBe("fake-session-1000");
    const after = await store.read("r1");
    expect(after).toMatchObject({ status: "idle", ownerPid: 500 });
    expect((await store.readEvents("r1")).at(-1)?.seq).toBeGreaterThan(1);
    await orchestrator.reply("r1", "Carry on");
    const session = agents.sessions[0] as FakeSession;
    await expect.poll(() => session.prompts.length).toBe(1);
    expect(session.prompts[0]).toContain("Code60 paused this run at 2026-11-02T11:30:00.000Z");
    expect(session.prompts[0]).toContain("could not determine which files changed");
    await orchestrator.shutdown();
  });
});
