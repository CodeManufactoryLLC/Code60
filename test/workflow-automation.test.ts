import { execFileSync } from "node:child_process";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DesktopWorkflows } from "../src/application/index.js";
import { startSchedulerRuntime } from "../src/automation/index.js";
import type {
  Automation,
  AutomationDraft,
  Execution,
  WorkflowList,
} from "../src/contracts/index.js";
import { type CoreDeps, defaultDeps, WorkflowProviderError } from "../src/core/index.js";
import { createWorkflowActionHandler } from "../src/gateway/workflow-automation.js";
import { FakeAgents } from "./fakes.js";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await fs.rm(root, { recursive: true, force: true });
});

async function makeGitRepo(root: string, name = "repo"): Promise<string> {
  const dir = join(root, name);
  await fs.mkdir(dir, { recursive: true });
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", dir, ...args], { stdio: ["ignore", "pipe", "pipe"] });
  git("init", "-b", "main");
  git("config", "user.email", "test@code60.dev");
  git("config", "user.name", "Code60 Test");
  await fs.writeFile(join(dir, "README.md"), "# Base\n");
  git("add", ".");
  git("commit", "-m", "init");
  return fs.realpath(dir);
}

/** A scheduled workflow makes a worktree and runs two agent turns before it settles. */
const ROLE_JOB_WAIT_MS = 10_000;

describe("scheduled workflows integration", () => {
  it("runs a scheduled workflow from baseBranch, exposes it in DesktopWorkflows, and settles history", async () => {
    const root = await fs.realpath(await fs.mkdtemp(join(tmpdir(), "c60-swf-")));
    roots.push(root);
    const repo = await makeGitRepo(root);
    // Add an uncommitted dirty file in the source checkout; scheduled workflows must branch from refs/heads/main.
    await fs.writeFile(join(repo, "DIRTY.txt"), "uncommitted\n");

    const env = {
      ...process.env,
      XDG_CONFIG_HOME: join(root, "config"),
      XDG_STATE_HOME: join(root, "state"),
    };

    const agents = new FakeAgents((text, session) => {
      if (text.includes("Independently verify")) {
        session.update({
          type: "message",
          text: JSON.stringify({
            kind: "verdict",
            decision: "accept",
            reason: "Verified cleanly",
          }),
        });
        return "end_turn";
      }
      const cwd = agents.specs[agents.sessions.indexOf(session)]?.cwd ?? "";
      // Worker writes a file in its isolated worktree and returns result JSON.
      void fs.writeFile(join(cwd, "OUTPUT.txt"), "scheduled-output\n").then(() => {
        session.update({
          type: "message",
          text: JSON.stringify({ kind: "result", summary: "Created OUTPUT.txt" }),
        });
        session.endTurn("end_turn");
      });
      return "hang";
    });
    const deps: CoreDeps = { ...defaultDeps(), agents };
    const resolveProvider = (providerId: string, cwd: string) => ({
      name: providerId,
      command: ["fake-claude"] as const,
      cwd,
    });
    const workflows = new DesktopWorkflows(
      env,
      deps,
      async () => null,
      async () => ({ message: "ok" }),
      {
        list: () => ({
          providers: [{ id: "claude", name: "Claude", ready: true }],
          defaultProvider: "claude",
        }),
        resolve: resolveProvider,
      },
    );
    const runtime = await startSchedulerRuntime(env, deps, {
      handlers: [
        createWorkflowActionHandler({
          deps,
          workflows,
          resolveProvider,
        }),
      ],
    });

    try {
      const draft: AutomationDraft = {
        name: "Nightly docs",
        enabled: false,
        trigger: {
          type: "schedule",
          schedule: { type: "daily", time: "09:00", timeZone: "UTC" },
        },
        action: {
          type: "workflow",
          provider: "claude",
          repository: repo,
          baseBranch: "main",
          tasks: [
            {
              name: "Write output",
              instructions: "Create OUTPUT.txt",
              verify: "OUTPUT.txt exists",
              checks: [],
            },
          ],
          repairs: 1,
          retries: 1,
          autoApprove: true,
        },
      };

      const job = (await runtime.request({ action: "create", draft })) as Automation;
      expect(job.action.type).toBe("workflow");

      const claim = (await runtime.request({ action: "runNow", id: job.id })) as Execution;
      expect(claim.actionType).toBe("workflow");
      expect(claim.artifact.type).toBe("workflow");

      // Wait until the scheduled workflow finishes.
      let settled: Execution | undefined;
      for (let i = 0; i < 100; i++) {
        settled = runtime.scheduler.execution(claim.id);
        if (settled.status === "finished" || settled.status === "failed") break;
        await new Promise((r) => setTimeout(r, 25));
      }
      expect(settled?.status).toBe("finished");
      expect(settled?.artifact.type === "workflow" && settled.artifact.tasksCompleted).toBe(1);
      expect(settled?.artifact.type === "workflow" && settled.artifact.tasksTotal).toBe(1);

      // Verify the workflow appears natively in DesktopWorkflows with scheduled provenance and clean baseBranch.
      const wfList = (await workflows.request({ action: "list" })) as WorkflowList;
      expect(wfList.entries).toHaveLength(1);
      const record = wfList.entries[0];
      expect(record?.origin).toMatchObject({
        kind: "scheduled",
        automationId: job.id,
        automationName: "Nightly docs",
        executionId: claim.id,
      });
      expect(record?.baseBranch).toBe("main");
      expect(record?.snapshot?.status).toBe("completed");
      // The uncommitted DIRTY.txt in the source repo must NOT exist in the baseBranch worktree.
      await expect(fs.stat(join(record?.worktree ?? "", "DIRTY.txt"))).rejects.toThrow();

      // Verify diff evidence works via the scheduler.
      const diff = (await runtime.request({ action: "diff", executionId: claim.id })) as {
        text: string;
      };
      expect(diff.text).toContain("scheduled-output");
    } finally {
      await runtime.stop();
      await workflows.close();
    }
  });

  it("pins each role's provider and refuses a run after that provider changed", async () => {
    const root = await fs.realpath(await fs.mkdtemp(join(tmpdir(), "c60-swf-roles-")));
    roots.push(root);
    const repo = await makeGitRepo(root);
    const env = {
      ...process.env,
      XDG_CONFIG_HOME: join(root, "config"),
      XDG_STATE_HOME: join(root, "state"),
    };
    const agents = new FakeAgents((text, session) => {
      session.update({
        type: "message",
        text: JSON.stringify(
          text.includes("Independently verify")
            ? { kind: "verdict", decision: "accept", reason: "Verified" }
            : { kind: "result", summary: "Done" },
        ),
      });
      return "end_turn";
    });
    const deps: CoreDeps = { ...defaultDeps(), agents };
    const commands = new Map<string, readonly [string]>([
      ["claude", ["fake-claude"]],
      ["codex", ["fake-codex"]],
    ]);
    const resolveProvider = (providerId: string, cwd: string) => {
      const command = commands.get(providerId);
      if (!command) throw new WorkflowProviderError(`Provider '${providerId}' is unavailable.`);
      return { name: providerId, command, cwd };
    };
    const workflows = new DesktopWorkflows(
      env,
      deps,
      async () => null,
      async () => ({ message: "ok" }),
      {
        list: () => ({
          providers: [...commands.keys()].map((id) => ({ id, name: id, ready: true })),
          defaultProvider: "claude",
        }),
        resolve: resolveProvider,
      },
    );
    const runtime = await startSchedulerRuntime(env, deps, {
      handlers: [createWorkflowActionHandler({ deps, workflows, resolveProvider })],
    });
    const draft = (agents: { verifier?: string }): AutomationDraft => ({
      name: "Checked by another provider",
      enabled: false,
      trigger: { type: "schedule", schedule: { type: "daily", time: "09:00", timeZone: "UTC" } },
      action: {
        type: "workflow",
        provider: "claude",
        repository: repo,
        baseBranch: "main",
        tasks: [{ name: "Write", instructions: "Write it", verify: "It exists", checks: [] }],
        repairs: 1,
        retries: 1,
        autoApprove: true,
        agents,
        // Neither applies to a plan without stages, so neither is saved.
        coordinator: false,
        maxParallel: 2,
      },
    });
    const settled = async (id: string) =>
      vi.waitFor(() => {
        const execution = runtime.scheduler.execution(id);
        expect(["finished", "failed"]).toContain(execution.status);
        return execution;
      }, ROLE_JOB_WAIT_MS);

    try {
      await expect(
        runtime.request({ action: "create", draft: draft({ verifier: "missing" }) }),
      ).rejects.toThrow("Provider 'missing' is unavailable.");
      // A role on the job's own provider is the default and needs no pin of its own.
      const plain = (await runtime.request({
        action: "create",
        draft: draft({ verifier: "claude" }),
      })) as Automation;
      expect(plain.action).not.toHaveProperty("agents");
      expect(plain.action).not.toHaveProperty("agentHashes");

      const job = (await runtime.request({
        action: "create",
        draft: draft({ verifier: "codex" }),
      })) as Automation;
      expect(job.action).toMatchObject({
        agents: { verifier: "codex" },
        agentHashes: { verifier: expect.stringMatching(/^[a-f0-9]{64}$/) },
      });
      expect(job.action).not.toHaveProperty("coordinator");
      expect(job.action).not.toHaveProperty("maxParallel");

      const first = (await runtime.request({ action: "runNow", id: job.id })) as Execution;
      expect((await settled(first.id)).status).toBe("finished");
      expect(agents.specs.map((spec) => spec.name)).toEqual(["claude", "codex"]);
      const list = (await workflows.request({ action: "list" })) as WorkflowList;
      expect(list.entries.find((entry) => entry.origin)?.definition.agents).toEqual({
        verifier: "codex",
      });

      // The verifier's command is no longer the one approved when the job was saved.
      commands.set("codex", ["another-codex"]);
      const changed = (await runtime.request({ action: "runNow", id: job.id })) as Execution;
      expect(await settled(changed.id)).toMatchObject({
        status: "failed",
        reason: "provider_changed",
      });
      commands.delete("codex");
      const missing = (await runtime.request({ action: "runNow", id: job.id })) as Execution;
      expect(await settled(missing.id)).toMatchObject({
        status: "failed",
        reason: "provider_missing",
      });
      expect(agents.specs).toHaveLength(2);
    } finally {
      await runtime.stop();
      await workflows.close();
    }
  });

  it("supports interactive needs_input approval in Workflows when autoApprove is false", async () => {
    const root = await fs.realpath(await fs.mkdtemp(join(tmpdir(), "c60-swf-perm-")));
    roots.push(root);
    const repo = await makeGitRepo(root);
    const env = {
      ...process.env,
      XDG_CONFIG_HOME: join(root, "config"),
      XDG_STATE_HOME: join(root, "state"),
    };

    const agents = new FakeAgents((text, session) => {
      if (text.includes("Independently verify")) {
        session.update({
          type: "message",
          text: JSON.stringify({ kind: "verdict", decision: "accept", reason: "Good" }),
        });
        return "end_turn";
      }
      void session
        .requestPermission({
          toolCallId: "perm-1",
          title: "Run tool",
          kind: "execute",
          options: [{ optionId: "allow_once", name: "Allow once", kind: "allow_once" }],
        })
        .then((answer) => {
          expect(answer).toBe("allow");
          session.update({
            type: "message",
            text: JSON.stringify({ kind: "result", summary: "Done after approval" }),
          });
          session.endTurn("end_turn");
        });
      return "hang";
    });
    const deps: CoreDeps = { ...defaultDeps(), agents };
    const resolveProvider = (providerId: string, cwd: string) => ({
      name: providerId,
      command: ["fake-claude"] as const,
      cwd,
    });
    const workflows = new DesktopWorkflows(
      env,
      deps,
      async () => null,
      async () => ({ message: "ok" }),
      {
        list: () => ({
          providers: [{ id: "claude", name: "Claude", ready: true }],
          defaultProvider: "claude",
        }),
        resolve: resolveProvider,
      },
    );
    const runtime = await startSchedulerRuntime(env, deps, {
      handlers: [createWorkflowActionHandler({ deps, workflows, resolveProvider })],
    });

    try {
      const job = (await runtime.request({
        action: "create",
        draft: {
          name: "Manual gate WF",
          enabled: false,
          trigger: {
            type: "schedule",
            schedule: { type: "daily", time: "09:00", timeZone: "UTC" },
          },
          action: {
            type: "workflow",
            provider: "claude",
            repository: repo,
            baseBranch: "main",
            tasks: [{ name: "Step", instructions: "Do step", verify: "Check step", checks: [] }],
            repairs: 1,
            retries: 0,
            autoApprove: false,
          },
        },
      })) as Automation;

      const claim = (await runtime.request({ action: "runNow", id: job.id })) as Execution;

      // Wait for workflow to pause in needs_input in DesktopWorkflows.
      let pendingRecord: WorkflowList["entries"][number] | undefined;
      for (let i = 0; i < 100; i++) {
        const list = (await workflows.request({ action: "list" })) as WorkflowList;
        const candidate = list.entries[0];
        if (candidate?.snapshot?.status === "needs_input" && candidate.snapshot.decision) {
          pendingRecord = candidate;
          break;
        }
        await new Promise((r) => setTimeout(r, 25));
      }
      expect(pendingRecord?.snapshot?.status).toBe("needs_input");
      // Scheduled job holds its lane slot while waiting (Option 1).
      expect(runtime.scheduler.status().activeExecutionIds).toEqual([claim.id]);

      // Answer the permission request directly via DesktopWorkflows (just like WorkflowPlayer).
      await workflows.request({
        action: "answer",
        id: pendingRecord?.id,
        questionId: pendingRecord?.snapshot?.decision?.id,
        answer: "allow_once",
      });

      // Both DesktopWorkflows and Scheduler settle to finished.
      let settled: Execution | undefined;
      for (let i = 0; i < 100; i++) {
        settled = runtime.scheduler.execution(claim.id);
        if (settled.status === "finished") break;
        await new Promise((r) => setTimeout(r, 25));
      }
      expect(settled?.status).toBe("finished");
      expect(runtime.scheduler.status().activeExecutionIds).toEqual([]);
    } finally {
      await runtime.stop();
      await workflows.close();
    }
  });

  it("upgrades legacy format 1 state.json on disk cleanly without CAS errors", async () => {
    const root = await fs.realpath(await fs.mkdtemp(join(tmpdir(), "c60-swf-v1-")));
    roots.push(root);
    const repo = await makeGitRepo(root);
    const stat = await fs.stat(repo, { bigint: true });
    const env = {
      ...process.env,
      XDG_CONFIG_HOME: join(root, "config"),
      XDG_STATE_HOME: join(root, "state"),
    };
    const autoDir = join(env.XDG_STATE_HOME, "code60", "automations");
    await fs.mkdir(autoDir, { recursive: true, mode: 0o700 });
    await fs.writeFile(
      join(autoDir, "state.json"),
      `${JSON.stringify({
        format: 1,
        revision: 1,
        sequence: 0,
        pausedAll: false,
        block: null,
        automations: [
          {
            id: "00000000-0000-4000-8000-000000000010",
            revision: 1,
            createdAt: "2026-01-01T00:00:00.000Z",
            updatedAt: "2026-01-01T00:00:00.000Z",
            name: "Old Prompt",
            prompt: "Hello",
            agent: "claude",
            providerHash: "b".repeat(64),
            repository: { path: repo, dev: String(stat.dev), ino: String(stat.ino) },
            baseBranch: "main",
            allow: ["read"],
            turnTimeout: "10m",
            schedule: { type: "daily", time: "09:00", timeZone: "UTC" },
            enabled: false,
            nextRunAt: null,
          },
        ],
        executions: [],
      })}\n`,
      { mode: 0o600 },
    );

    const runtime = await startSchedulerRuntime(env, defaultDeps());
    try {
      const list = (await runtime.request({ action: "list" })) as Array<{
        name: string;
        actionType: string;
      }>;
      expect(list).toMatchObject([{ name: "Old Prompt", actionType: "prompt" }]);
      const savedDisk = JSON.parse(await fs.readFile(join(autoDir, "state.json"), "utf8")) as {
        format: number;
      };
      expect(savedDisk.format).toBe(2);
    } finally {
      await runtime.stop();
    }
  });

  it("cancels a scheduled workflow without leaking when user cancels during startScheduled (#367)", async () => {
    const root = await fs.realpath(await fs.mkdtemp(join(tmpdir(), "c60-swf-cancel-race-")));
    roots.push(root);
    const repo = await makeGitRepo(root);
    const env = {
      ...process.env,
      XDG_CONFIG_HOME: join(root, "config"),
      XDG_STATE_HOME: join(root, "state"),
    };

    const baseDeps = defaultDeps();
    let gateEntered: (() => void) | undefined;
    const entered = new Promise<void>((resolve) => {
      gateEntered = resolve;
    });
    let releaseWorktree: (() => void) | undefined;
    const worktreeGate = new Promise<void>((resolve) => {
      releaseWorktree = resolve;
    });
    let gatedOnce = false;
    let hangFirstWorker = true;
    const agents = new FakeAgents((text, session) => {
      if (text.includes("Independently verify")) {
        session.update({
          type: "message",
          text: JSON.stringify({ kind: "verdict", decision: "accept", reason: "ok" }),
        });
        return "end_turn";
      }
      if (hangFirstWorker) return "hang";
      session.update({
        type: "message",
        text: JSON.stringify({ kind: "result", summary: "completed" }),
      });
      return "end_turn";
    });
    const deps: CoreDeps = {
      ...baseDeps,
      agents,
      git: {
        ...baseDeps.git,
        async addWorktree(spec, signal) {
          if (!gatedOnce) {
            gatedOnce = true;
            gateEntered?.();
            await worktreeGate;
          }
          return baseDeps.git.addWorktree(spec, signal);
        },
      },
    };
    const resolveProvider = (providerId: string, cwd: string) => ({
      name: providerId,
      command: ["fake-claude"] as const,
      cwd,
    });
    const workflows = new DesktopWorkflows(
      env,
      deps,
      async () => null,
      async () => ({ message: "ok" }),
      {
        list: () => ({
          providers: [{ id: "claude", name: "Claude", ready: true }],
          defaultProvider: "claude",
        }),
        resolve: resolveProvider,
      },
    );
    const runtime = await startSchedulerRuntime(env, deps, {
      handlers: [createWorkflowActionHandler({ deps, workflows, resolveProvider })],
    });

    try {
      const job = (await runtime.request({
        action: "create",
        draft: {
          name: "Cancel race WF",
          enabled: false,
          trigger: {
            type: "schedule",
            schedule: { type: "daily", time: "09:00", timeZone: "UTC" },
          },
          action: {
            type: "workflow",
            provider: "claude",
            repository: repo,
            baseBranch: "main",
            tasks: [{ name: "Step", instructions: "Do step", verify: "Check", checks: [] }],
            repairs: 0,
            retries: 0,
            autoApprove: true,
          },
        },
      })) as Automation;

      const claim = (await runtime.request({ action: "runNow", id: job.id })) as Execution;
      await entered;
      await runtime.request({ action: "cancel", id: job.id });
      releaseWorktree?.();

      let settled: Execution | undefined;
      for (let i = 0; i < 100; i++) {
        settled = runtime.scheduler.execution(claim.id);
        if (settled.status !== "running") break;
        await new Promise((r) => setTimeout(r, 25));
      }
      expect(settled?.status).toBe("cancelled");

      // Underlying workflow must be cancelled (no leaked active workflow blocking the repo).
      const wfList = (await workflows.request({ action: "list" })) as WorkflowList;
      expect(wfList.entries).toHaveLength(1);
      expect(wfList.entries[0]?.snapshot?.status).toBe("cancelled");
      expect(await workflows.hasActiveWorkflowForRepository(repo)).toBe(false);

      // Post-recovery liveness: a follow-up scheduled run on the same repository succeeds cleanly.
      hangFirstWorker = false;
      const nextClaim = (await runtime.request({ action: "runNow", id: job.id })) as Execution;
      let nextSettled: Execution | undefined;
      for (let i = 0; i < 100; i++) {
        nextSettled = runtime.scheduler.execution(nextClaim.id);
        if (nextSettled.status === "finished" || nextSettled.status === "failed") break;
        await new Promise((r) => setTimeout(r, 25));
      }
      expect(nextSettled?.status).toBe("finished");
    } finally {
      await runtime.stop();
      await workflows.close();
    }
  });

  it("detaches cleanly on shutdown during startScheduled and reattaches on restart (#367)", async () => {
    const root = await fs.realpath(await fs.mkdtemp(join(tmpdir(), "c60-swf-shutdown-race-")));
    roots.push(root);
    const repo = await makeGitRepo(root);
    const env = {
      ...process.env,
      XDG_CONFIG_HOME: join(root, "config"),
      XDG_STATE_HOME: join(root, "state"),
    };

    const baseDeps = defaultDeps();
    let gateEntered: (() => void) | undefined;
    const entered = new Promise<void>((resolve) => {
      gateEntered = resolve;
    });
    let releaseWorktree: (() => void) | undefined;
    const worktreeGate = new Promise<void>((resolve) => {
      releaseWorktree = resolve;
    });

    const resolveProvider = (providerId: string, cwd: string) => ({
      name: providerId,
      command: ["fake-claude"] as const,
      cwd,
    });
    const makeAgents = (hangWorker: boolean) =>
      new FakeAgents((text, session) => {
        if (text.includes("Independently verify")) {
          session.update({
            type: "message",
            text: JSON.stringify({ kind: "verdict", decision: "accept", reason: "ok" }),
          });
          return "end_turn";
        }
        if (hangWorker) return "hang";
        session.update({
          type: "message",
          text: JSON.stringify({ kind: "result", summary: "finished-after-restart" }),
        });
        return "end_turn";
      });

    const deps1: CoreDeps = {
      ...baseDeps,
      agents: makeAgents(true),
      git: {
        ...baseDeps.git,
        async addWorktree(spec, signal) {
          gateEntered?.();
          await worktreeGate;
          return baseDeps.git.addWorktree(spec, signal);
        },
      },
    };
    const workflows1 = new DesktopWorkflows(
      env,
      deps1,
      async () => null,
      async () => ({ message: "ok" }),
      {
        list: () => ({
          providers: [{ id: "claude", name: "Claude", ready: true }],
          defaultProvider: "claude",
        }),
        resolve: resolveProvider,
      },
    );
    const runtime1 = await startSchedulerRuntime(env, deps1, {
      handlers: [
        createWorkflowActionHandler({ deps: deps1, workflows: workflows1, resolveProvider }),
      ],
    });

    let claimId = "";
    try {
      const job = (await runtime1.request({
        action: "create",
        draft: {
          name: "Shutdown race WF",
          enabled: false,
          trigger: {
            type: "schedule",
            schedule: { type: "daily", time: "09:00", timeZone: "UTC" },
          },
          action: {
            type: "workflow",
            provider: "claude",
            repository: repo,
            baseBranch: "main",
            tasks: [{ name: "Step", instructions: "Do step", verify: "Check", checks: [] }],
            repairs: 0,
            retries: 0,
            autoApprove: true,
          },
        },
      })) as Automation;

      const claim = (await runtime1.request({ action: "runNow", id: job.id })) as Execution;
      claimId = claim.id;
      await entered;
      // Trigger scheduler shutdown while startScheduled() is still running, then let startScheduled() finish.
      const stopping = runtime1.stop();
      releaseWorktree?.();
      await stopping;
      // Execution must remain running/reattachable on disk rather than failed.
      expect(runtime1.scheduler.execution(claimId).status).toBe("running");
    } finally {
      await workflows1.close();
    }

    // Restart service: workflows auto-resumes and scheduler reattaches to completion.
    const deps2: CoreDeps = { ...baseDeps, agents: makeAgents(false) };
    const workflows2 = new DesktopWorkflows(
      env,
      deps2,
      async () => null,
      async () => ({ message: "ok" }),
      {
        list: () => ({
          providers: [{ id: "claude", name: "Claude", ready: true }],
          defaultProvider: "claude",
        }),
        resolve: resolveProvider,
      },
    );
    const runtime2 = await startSchedulerRuntime(env, deps2, {
      handlers: [
        createWorkflowActionHandler({ deps: deps2, workflows: workflows2, resolveProvider }),
      ],
    });
    try {
      await workflows2.reconcileOnStartup();
      let settled: Execution | undefined;
      for (let i = 0; i < 120; i++) {
        settled = runtime2.scheduler.execution(claimId);
        if (settled.status === "finished" || settled.status === "failed") break;
        await new Promise((r) => setTimeout(r, 25));
      }
      expect(settled?.status).toBe("finished");
      expect(settled?.artifact.type === "workflow" && settled.artifact.tasksCompleted).toBe(1);
    } finally {
      await runtime2.stop();
      await workflows2.close();
    }
  });
});
