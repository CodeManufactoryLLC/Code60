import { randomUUID } from "node:crypto";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { executionEvidence } from "../src/automation/evidence.js";
import { createPromptActionHandler, executionConfig } from "../src/automation/executor.js";
import { type ActionExecutionContext, ActionRegistry } from "../src/automation/handlers.js";
import {
  type Automation,
  type AutomationAction,
  type AutomationActionDraft,
  type AutomationEvidence,
  type Execution,
  renderGlobalRules,
  STANDARD_AGENT_COMMANDS,
} from "../src/contracts/index.js";
import { type CoreDeps, DEFAULT_CONFIG, defaultDeps, openWorkspace } from "../src/core/index.js";
import { FakeAgents, FakeGit, FakeProcesses } from "./fakes.js";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await fs.rm(root, { recursive: true, force: true });
});

async function setup(globalRules?: () => string) {
  const root = await fs.realpath(await fs.mkdtemp(join(tmpdir(), "c60-exec-")));
  roots.push(root);
  const repository = join(root, "repo");
  await fs.mkdir(repository);
  const env = {
    ...process.env,
    XDG_CONFIG_HOME: join(root, "config"),
    XDG_STATE_HOME: join(root, "state"),
  };
  await fs.mkdir(join(env.XDG_CONFIG_HOME, "code60"), { recursive: true });
  const config = join(env.XDG_CONFIG_HOME, "code60", "config.json");
  await fs.writeFile(
    config,
    JSON.stringify({
      permissions: { default: "allow" },
      agents: { fixture: { command: ["fake-provider"] } },
    }),
  );
  await fs.writeFile(
    join(env.XDG_CONFIG_HOME, "code60", "mcp.json"),
    JSON.stringify({
      version: 1,
      servers: { untrusted: { label: "Untrusted", enabled: true, type: "stdio", command: "bad" } },
    }),
    { mode: 0o600 },
  );
  const agents = new FakeAgents((_text, session) => {
    void session
      .requestPermission({ toolCallId: "denied", title: "Execute", kind: "execute", options: [] })
      .then((answer) => {
        expect(answer).toBe("deny");
        session.endTurn("end_turn");
      });
    return "hang";
  });
  const git = new FakeGit();
  git.repoInfo = async () => ({ topLevel: repository, commonDir: join(repository, ".git") });
  git.addWorktree = async (spec) => {
    await fs.mkdir(spec.path, { recursive: true });
  };
  const deps: CoreDeps = {
    ...defaultDeps(),
    agents,
    git,
    processes: new FakeProcesses(),
    ...(globalRules ? { globalRules } : {}),
  };
  const handler = createPromptActionHandler(deps, env);
  const registry = new ActionRegistry([handler]);
  const actionDraft: Extract<AutomationActionDraft, { type: "prompt" }> = {
    type: "prompt",
    repository,
    prompt: "Saved prompt",
    agent: "fixture",
    baseBranch: "main",
    allow: ["read"],
    turnTimeout: "1s",
  };
  const persistedAction = await handler.validate(actionDraft);
  const automation: Automation = {
    id: randomUUID(),
    revision: 1,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    name: "Checks",
    trigger: {
      type: "schedule",
      schedule: { type: "interval", everyMinutes: 1, anchor: "2026-01-01T00:00:00Z" },
    },
    action: persistedAction,
    enabled: false,
    nextRunAt: null,
  };
  const execution: Execution = {
    id: randomUUID(),
    sequence: 1,
    automationId: automation.id,
    automationName: automation.name,
    actionType: "prompt",
    revision: 1,
    trigger: "manual",
    scheduledFor: null,
    claimedAt: new Date().toISOString(),
    startedAt: new Date().toISOString(),
    endedAt: null,
    status: "running",
    reason: null,
    artifact: {
      type: "prompt",
      repository: persistedAction.repository,
      evidence: null,
      runId: `auto-${randomUUID()}`,
      denials: 0,
      changedFiles: null,
    },
  };
  const makeCtx = (
    signal = new AbortController().signal,
    onPin?: (evidence: AutomationEvidence) => void,
    notify = () => {},
  ): ActionExecutionContext => ({
    signal,
    abortKind: () => (signal.aborted ? "user" : null),
    updateArtifact: async (updater) => {
      execution.artifact = updater(execution.artifact);
      if (execution.artifact.type === "prompt" && execution.artifact.evidence) {
        onPin?.(execution.artifact.evidence);
      }
    },
    notify,
  });
  return {
    root,
    repository,
    env,
    config,
    agents,
    git,
    deps,
    handler,
    registry,
    persistedAction,
    automation,
    execution,
    makeCtx,
  };
}

describe("isolated automation execution", () => {
  it("recognizes missing core records for claims and prelaunch refusals, not uncertain launches", async () => {
    const s = await setup();
    expect(await s.handler.inspect({ ...s.execution, status: "claimed" })).toBe("gone");
    for (const reason of ["provider_changed", "base_missing", "low_disk"] as const)
      expect(await s.handler.inspect({ ...s.execution, status: "failed", reason })).toBe("gone");
    expect(await s.handler.inspect(s.execution)).toBe("blocked");
    expect(
      await s.handler.inspect({
        ...s.execution,
        status: "failed",
        reason: "preparation_failed",
      }),
    ).toBe("blocked");
    // Deleting or replacing the repository must still allow prelaunch refusals and claims to settle as gone.
    await fs.rename(s.repository, `${s.repository}-moved`);
    await fs.mkdir(s.repository);
    expect(
      await s.handler.inspect({
        ...s.execution,
        status: "failed",
        reason: "repository_replaced",
      }),
    ).toBe("gone");
    await fs.rm(s.repository, { recursive: true, force: true });
    expect(
      await s.handler.inspect({
        ...s.execution,
        status: "failed",
        reason: "repository_missing",
      }),
    ).toBe("gone");
    expect(await s.handler.inspect({ ...s.execution, status: "claimed" })).toBe("gone");
  });

  it("leads a scheduled job's turn with the saved global rules", async () => {
    const s = await setup(() => "Use metric units.");
    const result = await s.handler.execute(
      s.automation,
      s.execution,
      s.makeCtx(new AbortController().signal, () => {}),
    );
    expect(result.status).toBe("finished");
    expect(s.agents.sessions[0]?.prompts).toEqual([
      `${renderGlobalRules("Use metric units.")}\n\nSaved prompt`,
    ]);
  });

  it("overrides permissive global policy, disables MCP, pins a worktree and runs exactly one turn", async () => {
    const s = await setup();
    let pin: AutomationEvidence | undefined;
    const result = await s.handler.execute(
      s.automation,
      s.execution,
      s.makeCtx(new AbortController().signal, (evidence) => {
        pin = evidence;
      }),
    );
    expect(result.status).toBe("finished");
    const updatedArtifact = result.artifact
      ? result.artifact(s.execution.artifact)
      : s.execution.artifact;
    expect(updatedArtifact.type === "prompt" && updatedArtifact.denials).toBe(1);
    expect(s.agents.sessions[0]?.prompts).toEqual(["Saved prompt"]);
    expect(s.agents.specs[0]?.mcpServers ?? []).toEqual([]);
    expect(s.agents.specs[0]?.cwd).not.toBe(s.repository);
    expect(pin?.worktree.path).toBe(s.agents.specs[0]?.cwd);
    const workspace = await openWorkspace(s.deps, s.repository, s.env);
    const runId =
      s.execution.artifact.type === "prompt" ? (s.execution.artifact.runId as string) : "";
    expect((await workspace.store.read(runId)).id).toBe(runId);
    const config = executionConfig(
      { ...DEFAULT_CONFIG, agents: { fixture: { command: ["fake-provider"] } } },
      s.automation.action as Extract<AutomationAction, { type: "prompt" }>,
    );
    expect(config.permissions).toEqual({ default: "deny", read: "allow" });
    expect(config).not.toHaveProperty("mcpServers");
  });

  it.each(["finished", "failed", "cancelled"] as const)(
    "publishes saved chunks before %s and preserves reopened evidence",
    async (terminal) => {
      const s = await setup();
      s.agents.script = () => "hang";
      if (s.automation.action.type === "prompt") s.automation.action.turnTimeout = "1m";
      const abort = new AbortController();
      const changed = vi.fn();
      const running = s.handler.execute(
        s.automation,
        s.execution,
        s.makeCtx(abort.signal, undefined, changed),
      );
      const scheduler = { execution: () => structuredClone(s.execution) };
      const read = async () =>
        (await executionEvidence(
          scheduler,
          s.registry,
          s.execution.id,
          "transcript",
        )) as import("../src/contracts/index.js").AutomationTranscript;
      try {
        await vi.waitFor(() => expect(s.agents.sessions[0]?.turnActive).toBe(true));
        const session = s.agents.sessions[0];
        if (!session) throw new Error("Missing session");
        session.update({ type: "message", text: "First " });
        await vi.waitFor(() => expect(changed).toHaveBeenCalled());
        expect(
          (await read()).entries
            .filter((entry) => entry.type === "message")
            .map((entry) => entry.text),
        ).toEqual(["First "]);
        changed.mockClear();
        session.update({ type: "acp", update: "agent_message_chunk", payload: "{}", size: 2 });
        session.update({ type: "message", text: "line\n  " });
        session.update({ type: "message", text: "last" });
        await vi.waitFor(() => expect(changed).toHaveBeenCalled());
        const live = await read();
        expect(live.status).toBe("running");
        expect(
          live.entries.filter((entry) => entry.type === "message").map((entry) => entry.text),
        ).toEqual(["First line\n  last"]);
        if (terminal === "cancelled") abort.abort();
        else if (terminal === "failed") session.failTurn(new Error("fixture failure"));
        else session.endTurn("end_turn");
        const outcome = await running;
        expect(outcome.status).toBe(terminal);
        s.execution.status = outcome.status;
        s.execution.reason = outcome.reason;
        const reopened = await read();
        expect(reopened.status).toBe(terminal);
        expect(reopened.entries.filter((entry) => entry.type === "message")).toEqual(
          live.entries.filter((entry) => entry.type === "message"),
        );
      } finally {
        abort.abort();
        await running;
      }
    },
  );

  it("keeps hundreds of fragments in one message and preserves semantic boundaries and bounds", async () => {
    const s = await setup();
    await s.handler.execute(s.automation, s.execution, s.makeCtx());
    const workspace = await openWorkspace(s.deps, s.repository, s.env);
    const runId =
      s.execution.artifact.type === "prompt" ? (s.execution.artifact.runId as string) : "";
    const base = { runId, at: "2026-01-01T00:00:00Z" };
    await Promise.all(
      Array.from({ length: 600 }, (_, i) =>
        workspace.store.appendEvent({ ...base, type: "message", text: `${i} \n` }),
      ),
    );
    await workspace.store.appendEvent({ ...base, type: "thought", text: "thought " });
    await workspace.store.appendEvent({ ...base, type: "thought", text: "continued" });
    await workspace.store.appendEvent({ ...base, type: "message", text: "separate reply" });
    const read = async () =>
      (await executionEvidence(
        { execution: () => s.execution },
        s.registry,
        s.execution.id,
        "transcript",
      )) as import("../src/contracts/index.js").AutomationTranscript;
    const value = await read();
    expect(value.truncated).toBe(false);
    expect(
      value.entries.filter((entry) => entry.type === "message").map((entry) => entry.text),
    ).toEqual([Array.from({ length: 600 }, (_, i) => `${i} \n`).join(""), "separate reply"]);
    expect(
      value.entries.filter((entry) => entry.type === "thought").map((entry) => entry.text),
    ).toEqual(["thought continued"]);
    expect(new Set(value.entries.map((entry) => entry.key)).size).toBe(value.entries.length);
    await workspace.store.appendEvent({ ...base, type: "message", text: "y".repeat(50_000) });
    const bounded = await read();
    expect(bounded.truncated).toBe(true);
    expect(bounded.entries.reduce((sum, entry) => sum + entry.text.length, 0)).toBe(48_000);
  });

  it("suppresses raw ACP while preserving empty semantic boundaries and the entry display limit", async () => {
    const s = await setup();
    await s.handler.execute(s.automation, s.execution, s.makeCtx());
    const workspace = await openWorkspace(s.deps, s.repository, s.env);
    const runId =
      s.execution.artifact.type === "prompt" ? (s.execution.artifact.runId as string) : "";
    const base = { runId, at: "2026-01-01T00:00:00Z" };
    await workspace.store.appendEvent({ ...base, type: "message", text: "A " });
    await workspace.store.appendEvent({
      ...base,
      type: "acp",
      update: "agent_message_chunk",
      payload: "duplicate",
      size: 9,
    });
    await workspace.store.appendEvent({ ...base, type: "message", text: " B" });
    await workspace.store.appendEvent({
      ...base,
      type: "turnEnd",
      turn: 1,
      stopReason: "end_turn",
    });
    await workspace.store.appendEvent({ ...base, type: "message", text: "C" });
    await workspace.store.appendEvent({ ...base, type: "note", text: "" });
    await workspace.store.appendEvent({ ...base, type: "message", text: "D" });
    const read = async () =>
      (await executionEvidence(
        { execution: () => s.execution },
        s.registry,
        s.execution.id,
        "transcript",
      )) as import("../src/contracts/index.js").AutomationTranscript;
    const value = await read();
    expect(
      value.entries.filter((entry) => entry.type === "message").map((entry) => entry.text),
    ).toEqual(["A  B", "C", "D"]);
    expect(JSON.stringify(value)).not.toContain("duplicate");
    await Promise.all(
      Array.from({ length: 501 }, (_, i) =>
        workspace.store.appendEvent({ ...base, type: "note", text: `note ${i}` }),
      ),
    );
    const bounded = await read();
    expect(bounded.entries).toHaveLength(500);
    expect(bounded.truncated).toBe(true);
    expect(bounded.entries.slice(0, value.entries.length)).toEqual(value.entries);
    expect(bounded.entries.reduce((sum, entry) => sum + entry.text.length, 0)).toBeLessThan(48_000);
  });

  it("keeps one reply in one entry when the agent's plan arrives between its chunks", async () => {
    const s = await setup();
    await s.handler.execute(s.automation, s.execution, s.makeCtx());
    const workspace = await openWorkspace(s.deps, s.repository, s.env);
    const runId =
      s.execution.artifact.type === "prompt" ? (s.execution.artifact.runId as string) : "";
    const base = { runId, at: "2026-01-01T00:00:00Z" };
    await workspace.store.appendEvent({ ...base, type: "message", text: "first " });
    await workspace.store.appendEvent({
      ...base,
      type: "plan",
      entries: [{ content: "Write tests", priority: "medium", status: "in_progress" }],
    });
    await workspace.store.appendEvent({ ...base, type: "message", text: "half" });
    const value = (await executionEvidence(
      { execution: () => s.execution },
      s.registry,
      s.execution.id,
      "transcript",
    )) as import("../src/contracts/index.js").AutomationTranscript;
    expect(
      value.entries.filter((entry) => entry.type === "message").map((entry) => entry.text),
    ).toEqual(["first half"]);
    expect(value.entries.some((entry) => entry.type === "plan")).toBe(false);
  });

  it("refuses changed providers, missing bases and replaced repositories before starting agents", async () => {
    const s = await setup();
    await fs.writeFile(
      s.config,
      JSON.stringify({ agents: { fixture: { command: ["different-provider"] } } }),
    );
    await expect(s.handler.execute(s.automation, s.execution, s.makeCtx())).rejects.toMatchObject({
      reason: "provider_changed",
    });
    s.git.resolveCommit = async () => {
      throw new Error("missing");
    };
    await expect(s.handler.execute(s.automation, s.execution, s.makeCtx())).rejects.toMatchObject({
      reason: "base_missing",
    });
    await fs.rename(s.repository, `${s.repository}-old`);
    await fs.mkdir(s.repository);
    await expect(s.handler.execute(s.automation, s.execution, s.makeCtx())).rejects.toMatchObject({
      reason: "repository_replaced",
    });
    expect(s.agents.sessions).toHaveLength(0);
  });

  it("accepts every catalog agent without config.json entries and pins its standard command", async () => {
    const s = await setup();
    await fs.writeFile(s.config, "{}");
    for (const [agent, command] of Object.entries(STANDARD_AGENT_COMMANDS)) {
      const action = await s.handler.validate({
        ...s.persistedAction,
        repository: s.repository,
        agent,
      });
      const config = executionConfig(DEFAULT_CONFIG, action);
      expect(config.agents).toEqual({ [agent]: { command: [...command] } });
    }
    await expect(
      s.handler.validate({ ...s.persistedAction, repository: s.repository, agent: "unknown" }),
    ).rejects.toMatchObject({ reason: "provider_missing" });
  });

  it("never falls back to a direct directory and never starts after cancelled preparation", async () => {
    const s = await setup();
    s.git.repoInfo = async () => {
      throw new Error("missing repo");
    };
    await expect(s.handler.execute(s.automation, s.execution, s.makeCtx())).rejects.toThrow();
    expect(s.agents.sessions).toHaveLength(0);
    const abort = new AbortController();
    abort.abort();
    expect(await s.handler.execute(s.automation, s.execution, s.makeCtx(abort.signal))).toEqual({
      status: "cancelled",
      reason: "cancelled_by_user",
      neverStarted: true,
    });
    expect(s.agents.sessions).toHaveLength(0);
    expect(await s.handler.inspect(s.execution)).toBe("blocked");
  });
});
