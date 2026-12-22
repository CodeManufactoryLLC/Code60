import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentSession, AgentSpec } from "../src/agents/index.js";
import type { ChatSession } from "../src/application/conversation-coordinator.js";
import { dispatchOrigin } from "../src/application/host-chat-tools.js";
import {
  DesktopWorkflows,
  type FactoryBuilds,
  WorkflowCheckoutBusyError,
} from "../src/application/index.js";
import {
  HostPlugins,
  migratePlugins,
  PLUGIN_MIGRATIONS,
  projectTaskStore,
  sqliteStore,
} from "../src/application/plugins/index.js";
import { WorkflowChatTools } from "../src/application/workflow-chat-tools.js";
import type {
  FactoryReview,
  ModelSettings,
  Spec,
  SpecToolResult,
  WorkflowRecord,
} from "../src/bridge/index.js";
import {
  FACTORY_DEFAULT_SETTINGS,
  factoryStageTokens,
  projectTaskStatusName,
  type UsageTurnObservation,
} from "../src/contracts/index.js";
import { type CoreDeps, defaultDeps } from "../src/core/index.js";
import {
  type FactorySpecChats,
  type FactoryUsage,
  factoryBuilds,
  startFactoryLoop,
} from "../src/gateway/factory-builds.js";
import { createGit } from "../src/git/index.js";
import { UsageStore } from "../src/usage/index.js";
import { FakeAgents, type FakeSession } from "./fakes.js";
import { PROCESS_CONDITION_WAIT_MS } from "./support/budgets.js";

const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** A Factory build makes a worktree and runs two agent turns before it settles. */
const BUILD_WAIT_MS = 10_000;

/** Where builds read what specs spent: usage records and each spec's chats. */
interface SpecSpending {
  usage: FactoryUsage;
  specChats: FactorySpecChats;
}

// A timed-out test can outlive its workflow service. Never let a missing record turn
// join("", filename) into a write in the checkout running Vitest.
async function fixtureWorktree(repo: string, workflowId: string, path: string | undefined) {
  const expected = join(`${repo}.worktrees`, `workflow-${workflowId}`);
  if (
    !path ||
    !isAbsolute(path) ||
    path !== expected ||
    dirname(path) !== `${repo}.worktrees` ||
    (await fs.realpath(path)) !== expected
  )
    throw new Error(`Expected the private fixture worktree for workflow ${workflowId}`);
  return path;
}

async function setup(
  defaultProvider: string | null = "claude",
  spending?: SpecSpending,
  freeBytes?: ConstructorParameters<typeof DesktopWorkflows>[4],
) {
  const root = await fs.realpath(await fs.mkdtemp(join(tmpdir(), "c60-factory-")));
  cleanups.push(() => fs.rm(root, { recursive: true, force: true }));
  const repo = join(root, "repo");
  await fs.mkdir(repo);
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", repo, ...args], { stdio: ["ignore", "pipe", "pipe"] })
      .toString()
      .trim();
  git("init", "-b", "main");
  git("config", "user.email", "test@code60.dev");
  git("config", "user.name", "Code60 Test");
  await fs.writeFile(join(repo, "README.md"), "# Base\n");
  git("add", ".");
  git("commit", "-m", "init");
  const env = {
    ...process.env,
    XDG_CONFIG_HOME: join(root, "config"),
    XDG_STATE_HOME: join(root, "state"),
  };
  let hang = false;
  let ask = false;
  let proposedRejection: object | undefined;
  /** A staged plan's coordinator changes nothing: no briefings, and every stage passes. */
  const coordinated = (text: string) =>
    text.includes('"point":"stage_barrier"')
      ? { kind: "stage", decision: "pass" }
      : { kind: "briefing", briefings: [] };
  const answer = (text: string, session: FakeSession) =>
    session.update({
      type: "message",
      text: JSON.stringify(
        text.startsWith("You coordinate a workflow")
          ? coordinated(text)
          : text.includes("Independently verify")
            ? { kind: "verdict", decision: "accept", reason: "Verified" }
            : { kind: "result", summary: "Built" },
      ),
    });
  const agents = new FakeAgents((text, session) => {
    if (hang) return "hang";
    if (proposedRejection && text.startsWith("Independently verify")) {
      session.update({ type: "message", text: JSON.stringify(proposedRejection) });
      proposedRejection = undefined;
      return "end_turn";
    }
    if (ask && text.startsWith("Implement")) {
      ask = false;
      session.update({
        type: "message",
        text: JSON.stringify({ kind: "question", question: "Can we change the approved outcome?" }),
      });
      return "end_turn";
    }
    answer(text, session);
    return "end_turn";
  });
  /** Check commands the engine ran itself, with the folder each ran in. */
  const checkCalls: { command: string; cwd: string }[] = [];
  const deps: CoreDeps = {
    ...defaultDeps(),
    agents,
    workflowChecks: async (command, { cwd }) => {
      checkCalls.push({ command, cwd });
      return { exitCode: 0, durationMs: 3, timedOut: false, cancelled: false, output: "" };
    },
  };
  const workflows = new DesktopWorkflows(
    env,
    deps,
    {
      list: () => ({
        providers: [
          { id: "claude", name: "Claude", ready: true },
          { id: "codex", name: "Codex", ready: true },
        ],
        defaultProvider: "claude",
      }),
      resolve: (providerId, cwd) => ({ name: providerId, command: ["fake-claude"], cwd }),
    },
    undefined,
    freeBytes,
  );
  cleanups.push(() => workflows.close());
  const delivery = {
    pushFactoryBranch: vi.fn(async () => "a".repeat(40)),
    // As GitHub would answer: the tip of the base branch, which the fetch brings into the project.
    fetchFactoryBase: vi.fn(async (_directory: string, base: string) =>
      git("rev-parse", `refs/heads/${base}`),
    ),
    openFactoryPullRequest: vi.fn(async () => ({ repository: "acme/widgets", number: 12 })),
    commentFactoryPullRequest: vi.fn(async () => ({ done: true, uncertain: false })),
    review: vi.fn(),
    factoryPull: vi.fn(),
    factoryCommitChecks: vi.fn(),
    factoryRerun: vi.fn(async () => 1),
    factoryMerge: vi.fn(),
    factoryStageLabel: vi.fn(),
  };
  const builds = factoryBuilds(
    workflows,
    () => defaultProvider,
    delivery,
    () => [{ id: "claude", name: "Claude", ready: true }],
    spending?.usage,
    spending?.specChats,
  );
  const input = (workflowId = randomUUID()): Parameters<FactoryBuilds["start"]>[0] => ({
    workflowId,
    taskId: randomUUID(),
    specId: randomUUID(),
    specRevision: 7,
    name: "Inbox alerts",
    repository: repo,
    baseBranch: "main",
    // As the Factory's fetch of GitHub's base branch would return it.
    baseCommit: git("rev-parse", "refs/heads/main"),
    branch: `code60/factory-${workflowId}`,
    tasks: [{ name: "Add the store", instructions: "Add it", verify: "It exists", checks: [] }],
    autoApprove: false,
    maxMinutes: 90,
    concurrent: 1,
    holding: [],
  });
  return {
    root,
    agents,
    workflows,
    builds,
    input,
    git,
    repo,
    delivery,
    checkCalls,
    rejectOnce: (verdict: object) => {
      proposedRejection = verdict;
    },
    ask: () => {
      ask = true;
    },
    hold: () => {
      hang = true;
    },
    /** Ends every turn that `hold` kept open, with the answer it would have given. */
    release: () => {
      hang = false;
      for (const session of agents.sessions.filter((entry) => entry.turnActive)) {
        answer(session.prompts.at(-1) ?? "", session);
        session.endTurn("end_turn");
      }
    },
  };
}

/** Records one turn of the given size, as an agent session would. */
function recordTurn(
  usage: UsageStore,
  at: string,
  totalTokens: number,
  attribution: UsageTurnObservation["attribution"],
): void {
  const recorded = usage.record({
    at,
    provider: "claude",
    model: "claude-sonnet-4",
    sessionId: randomUUID(),
    turn: 1,
    stopReason: "end_turn",
    durationMs: 0,
    attribution,
    reported: { inputTokens: totalTokens, outputTokens: 0, totalTokens },
    reportedScope: "turn",
    context: {
      usedBefore: 0,
      usedAfter: 0,
      peakUsed: 0,
      windowSize: 200_000,
      snapshots: [],
      updatesCount: 0,
      compacted: false,
    },
    observed: {
      promptChars: 0,
      promptBytes: 0,
      promptCodeRatio: 0,
      messageChars: 0,
      messageBytes: 0,
      messageCodeRatio: 0,
      thoughtChars: 0,
      thoughtBytes: 0,
      toolCallCount: 0,
      toolWaves: 0,
      toolPayloadChars: 0,
      toolPayloadBytes: 0,
      rawAcpBytes: 0,
    },
  });
  // A turn the store refuses would make a total silently short.
  expect(recorded).toBeDefined();
}

/** A staged build, its review and its repair run several agent turns and Git merges. */
const STAGED_LINE_TEST_MS = 60_000;

/**
 * A project's Factory over an in-memory database, building with the real workflow service: only
 * GitHub and the reviewer are fakes.
 */
async function factoryLine(spending?: SpecSpending) {
  const base = await setup("claude", spending);
  const { workflows, builds, delivery, repo, git } = base;
  const db = new (process.getBuiltinModule("node:sqlite").DatabaseSync)(":memory:");
  cleanups.push(async () => db.close());
  db.exec("CREATE TABLE code60_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
  const store = sqliteStore(db);
  migratePlugins(store, PLUGIN_MIGRATIONS);
  const identity = { projectId: randomUUID(), databaseEpoch: 1 };
  let seconds = 0;
  let minutes = 0;
  const plugins = new HostPlugins({
    project: () => repo,
    knownProjects: () => [{ id: identity.projectId, path: repo }],
    assertDatabase: () => undefined,
    write: (_epoch, operation) => operation(),
    storage: () => store,
    confirm: async () => true,
    now: () => new Date(Date.UTC(2026, 11, 15, 0, minutes, seconds++)).toISOString(),
    readProjectText: () => Promise.reject(new Error("Not used here")),
    changed: () => undefined,
  });
  // The fake origin holds whatever the task's local branch holds when the Factory pushes.
  delivery.pushFactoryBranch.mockImplementation((async (_directory: string, branch: string) =>
    git("rev-parse", `refs/heads/${branch}`)) as never);
  delivery.review.mockResolvedValue({
    decision: "approve",
    summary: "It does what the spec asks.",
    findings: [],
  } satisfies FactoryReview);
  // One pull request at a time is enough here: it is at whatever was pushed last.
  delivery.factoryPull.mockImplementation(async () => ({
    state: "open",
    head: await delivery.pushFactoryBranch.mock.results.at(-1)?.value,
    inQueue: false,
    mergeCommit: null,
    checks: { state: "success" },
  }));
  delivery.factoryCommitChecks.mockResolvedValue({ state: "success", runs: [] });
  plugins.attachFactoryBuilds(builds);
  const factory = () => plugins.invoke("factory", "get", identity);
  await plugins.invoke("factory", "setEnabled", {
    ...identity,
    enabled: true,
    revision: (await factory()).revision,
  });
  const tool = async (name: string, args: unknown) =>
    (await plugins.specTool(name as never, args, { project: repo, epoch: 1 })) as SpecToolResult;
  const taskOf = async (id: string) => {
    const task = (await plugins.invoke("tasks", "list", identity)).tasks.find(
      (entry) => entry.id === id,
    );
    if (!task) throw new Error(`No task ${id}`);
    return task;
  };
  /** A spec whose plan has two stages, written by a chat, approved and queued by a person. */
  const queue = async (name: string, modelSettings?: ModelSettings) => {
    const board = await plugins.invoke("tasks", "save", {
      ...identity,
      name,
      description: "",
      tags: [],
    });
    const task = board.tasks.find((entry) => entry.name === name);
    if (!task) throw new Error(`No task named ${name}`);
    let spec: Spec = (await tool("code60_read_spec", { specId: task.specId })).spec;
    for (const content of [
      { requirements: STAGED_SPEC.requirements },
      { design: STAGED_SPEC.design },
      { plan: STAGED_SPEC.plan },
    ])
      spec = (
        await tool("code60_update_spec", {
          specId: task.specId,
          revision: spec.revision,
          ...content,
        })
      ).spec;
    await plugins.invoke("specs", "approve", { ...identity, id: spec.id, revision: spec.revision });
    await plugins.invoke("factory", "queue", {
      ...identity,
      taskId: task.id,
      ...(modelSettings ? { provider: "claude", modelSettings } : {}),
      revision: (await taskOf(task.id)).revision,
    });
    return { id: task.id, specId: task.specId, branch: `code60/factory-${task.id}` };
  };
  const item = async (taskId: string) => {
    const found = (await factory()).items.find((entry) => entry.taskId === taskId);
    if (!found) throw new Error(`No Factory item for ${taskId}`);
    return found;
  };
  const completed = (workflowId: string) =>
    vi.waitFor(async () => expect(await builds.state(workflowId)).toBe("completed"), {
      timeout: BUILD_WAIT_MS,
    });
  /** What the agents would have left in the build's worktree. */
  const change = async (workflowId: string, text: string) => {
    const record = await workflows.readScheduledState(workflowId);
    const worktree = await fixtureWorktree(repo, workflowId, record?.worktree);
    await fs.writeFile(join(worktree, "inbox.ts"), text);
  };
  /** Builds the queued spec, pushes it and opens its pull request: it waits for its review. */
  const open = async (taskId: string) => {
    await tick();
    const workflowId = (await item(taskId)).workflowId ?? "";
    await completed(workflowId);
    await change(workflowId, "export const unread = 1;\n");
    await tick();
    await tick();
    expect(await item(taskId)).toMatchObject({ stage: "review", pull: 12 });
    return workflowId;
  };
  const tick = () => plugins.factoryTick([repo], identity.databaseEpoch);
  const savedRegistry = async () =>
    (
      JSON.parse(await fs.readFile(join(workflows.root, "registry.json"), "utf8")) as {
        entries: WorkflowRecord[];
      }
    ).entries;
  return {
    ...base,
    plugins,
    store,
    identity,
    queue,
    open,
    tick,
    item,
    completed,
    change,
    savedRegistry,
    statusOf: async (id: string) => (await taskOf(id)).status,
    wait: (more: number) => {
      minutes += more;
    },
  };
}

const STAGED_SPEC = {
  requirements: [
    {
      id: "REQ-1.1",
      title: "List waiting runs",
      section: "Inbox",
      text: "When a run waits, the app shall list it.",
    },
  ],
  design: {
    summary: "A store keeps the list.",
    sections: [{ title: "Store", requirementIds: ["REQ-1.1"], body: "Builds from run events." }],
  },
  plan: {
    stages: ["Store", "Page"].map((name, index) => ({
      name,
      tasks: [
        {
          id: `T${index + 1}`,
          title: `Add the ${name.toLowerCase()}`,
          lane: "Lane A",
          requirementIds: ["REQ-1.1"],
          needs: [],
          details: "",
        },
      ],
    })),
  },
};

function trackModelChoices(agents: FakeAgents) {
  const providers: string[] = [];
  const start = agents.start.bind(agents);
  const applied: string[][] = [];
  agents.start = async (spec: AgentSpec, signal?: AbortSignal) => {
    const session = await start(spec, signal);
    providers.push(spec.name);
    const changes: string[] = [];
    applied.push(changes);
    const control = (id: string, category: string, values: string[]) => ({
      id,
      name: id,
      category,
      currentValue: values[0] ?? "",
      options: values.map((value) => ({ value, name: value })),
    });
    const model = control("model", "model", ["one", "two", "three"]);
    const effort = control("effort", "thought_level", ["low"]);
    const settings = {
      confirmed: true,
      reportedAt: new Date().toISOString(),
      controls: [model, effort, control("permissions", "mode", ["ask", "allow"])],
    };
    return Object.assign(session, {
      sessionState: { settings, model: null, usage: null, modes: null },
      setMode: async ({ configId, value }) => {
        changes.push(value);
        if (configId === "model") {
          model.currentValue = value;
          Object.assign(effort, control("effort", "thought_level", ["auto", "high"]));
        } else effort.currentValue = value;
      },
    } satisfies Pick<AgentSession, "sessionState" | "setMode">);
  };
  return { applied, providers };
}

describe("Factory builds as workflows", () => {
  it(
    "pins a model and its dependent reasoning setting from the queue through both build roles",
    async () => {
      const line = await factoryLine();
      const { agents, plugins, identity } = line;
      const { applied } = trackModelChoices(agents);
      const request = { ...identity, provider: "claude" };
      const controls = await plugins.invoke("factory", "modelOptions", request);
      expect(controls.map((c) => c.id)).toEqual(["model", "effort"]);
      await expect(
        plugins.invoke("factory", "modelOptions", {
          ...request,
          modelSettings: [{ configId: "permissions", category: "model_config", value: "allow" }],
        }),
      ).rejects.toThrow("Could not confirm");
      expect(applied).toEqual([[], []]);
      const modelSettings: ModelSettings = [
        { configId: "effort", category: "thought_level", value: "high" },
        { configId: "model", category: "model", value: "two" },
      ];
      const task = await line.queue("Inbox alerts", modelSettings);
      expect(await line.item(task.id)).toMatchObject({ provider: "claude", modelSettings });
      expect(agents.sessions.map((session) => session.prompts)).toEqual([[], [], []]);
      expect(agents.sessions.every((session) => session.stops.length === 1)).toBe(true);
      await line.tick();
      const id = (await line.item(task.id)).workflowId ?? "";
      await line.completed(id);
      const saved = (await line.savedRegistry()).find((entry) => entry.id === id);
      expect(saved?.modelSettings).toEqual(modelSettings);
      const runId = saved?.snapshot?.runId;
      if (!runId) throw new Error("Missing saved build");
      const record = await fs.readFile(
        join(line.workflows.root, "engine", "runs", runId, "run.json"),
        "utf8",
      );
      expect(JSON.parse(record)).toMatchObject({
        format: 6,
        workflow: { plan: { modelSettings } },
      });
      expect(applied.slice(2)).toEqual([
        ["two", "high"],
        ["two", "high"],
        ["two", "high"],
      ]);
      expect(agents.sessions.slice(3).map((session) => session.prompts.length)).toEqual([1, 1]);
    },
    STAGED_LINE_TEST_MS,
  );

  it.each([
    { provider: "claude", override: true },
    { provider: "codex", override: true },
    { provider: "claude", override: false },
  ])(
    "keeps verifier model choices across repairs on $provider (pinned $override)",
    async ({ provider, override }) => {
      const { agents, builds, input, workflows, rejectOnce } = await setup();
      const { providers, applied } = trackModelChoices(agents);
      const modelSettings: ModelSettings = [
        { configId: "model", category: "model", value: "two" },
        { configId: "effort", category: "thought_level", value: "high" },
      ];
      const verifier = {
        provider,
        ...(override
          ? { modelSettings: [{ configId: "model", category: "model" as const, value: "three" }] }
          : {}),
      };
      const verification = {
        ...FACTORY_DEFAULT_SETTINGS.verification,
        newVerifierPerRound: false,
        untilResolved: true,
        verifier,
      };
      const build = { ...input(), modelSettings, verification };
      rejectOnce({
        kind: "verdict",
        decision: "reject",
        reason: "Missing validation.",
        findings: [{ issue: "Validation", severity: "high", reason: "Invalid values pass." }],
      });
      expect(await builds.start(build)).toBe("started");
      await vi.waitFor(async () => expect(await builds.state(build.workflowId)).toBe("completed"), {
        timeout: BUILD_WAIT_MS,
      });
      expect((await workflows.readScheduledState(build.workflowId))?.verification).toEqual(
        verification,
      );
      expect(providers).toEqual(["claude", provider]);
      expect(applied).toEqual([["two", "high"], override ? ["three"] : []]);
      expect(agents.sessions.map((session) => session.prompts.length)).toEqual([2, 2]);
    },
    STAGED_LINE_TEST_MS,
  );

  it(
    "holds a build before its first prompt when the selected model disappears",
    async () => {
      const { builds, input, agents, workflows } = await setup();
      const build = input();
      await builds.start({
        ...build,
        modelSettings: [{ configId: "model", category: "model", value: "gone" }],
      });
      await vi.waitFor(async () => expect(await builds.state(build.workflowId)).toBe("waiting"), {
        timeout: BUILD_WAIT_MS,
      });
      expect(agents.sessions.map((session) => session.prompts)).toEqual([[]]);
      expect(agents.sessions[0]?.stops).toHaveLength(1);
      expect(
        (await workflows.readScheduledState(build.workflowId))?.snapshot?.decision?.text,
      ).toContain("model settings");
    },
    STAGED_LINE_TEST_MS,
  );

  it("rejects missing or misplaced worktrees before resolving fixture filenames", async () => {
    const { repo, workflows } = await setup();
    const id = randomUUID();
    const missing = await workflows.readScheduledState(id);
    expect(missing).toBeNull();
    const alias = join(`${repo}.worktrees`, `workflow-${id}`);
    await fs.mkdir(dirname(alias));
    await fs.symlink(repo, alias, "junction");
    for (const path of [missing?.worktree, "", ".", repo, `${repo}.worktrees-other`, alias]) {
      await expect(fixtureWorktree(repo, id, path)).rejects.toThrow("private fixture worktree");
    }
  });

  it(
    "skips the task verifier while retaining project checks and the separate pull request review",
    async () => {
      const line = await factoryLine();
      const { plugins, identity, agents, workflows, delivery, checkCalls } = line;
      const { settings, revision } = await plugins.invoke("factory", "get", identity);
      expect(settings.verification.skipIndependentVerification).toBe(false);
      const verification = { ...settings.verification, skipIndependentVerification: true };
      await plugins.invoke("factory", "saveSettings", {
        ...identity,
        revision,
        settings: { ...settings, verification, checkCommand: "npm test" },
      });
      const task = await line.queue("Export orders");
      const id = await line.open(task.id);
      expect(agents.sessions.map((s) => s.prompts.length)).toEqual([1]);
      expect(checkCalls).toMatchObject([{ command: "npm test" }]);
      const saved = (await line.savedRegistry()).find((entry) => entry.id === id);
      expect(saved?.verification).toEqual(verification);
      const accepted = workflows.workflowSnapshot(id)?.accepted[0];
      expect(accepted).not.toHaveProperty("verifier");
      expect(accepted?.verdict).toMatchObject({
        reason: expect.stringContaining("Independent verification skipped"),
        ran: [{ command: "npm test", exitCode: 0 }],
      });
      await line.tick();
      expect(delivery.review).toHaveBeenCalledTimes(1);
      expect(await line.item(task.id)).toMatchObject({ reviews: 1 });
    },
    STAGED_LINE_TEST_MS,
  );

  it(
    "pins the project verification policy and waits for a person before another round",
    async () => {
      const line = await factoryLine();
      const { plugins, identity, workflows, agents, builds } = line;
      const { settings, revision } = await plugins.invoke("factory", "get", identity);
      const verification = {
        skipIndependentVerification: false,
        newVerifierPerRound: false,
        monotonicScope: false,
        enforceMaxRounds: true,
        maxRounds: 1,
        untilResolved: true,
        level: "low" as const,
      };
      const save = (rounds: number) =>
        plugins.invoke("factory", "saveSettings", {
          ...identity,
          revision,
          settings: { ...settings, verification: { ...verification, maxRounds: rounds } },
        });
      await expect(save(0)).rejects.toThrow();
      expect((await save(1)).settings.verification).toEqual(verification);
      const task = await line.queue("Export orders");
      line.rejectOnce({
        kind: "verdict",
        decision: "accept",
        reason: "Check export",
        findings: [{ severity: "low", issue: "Truncated heading", reason: "Hard to read" }],
      });
      await line.tick();
      const id = (await line.item(task.id)).workflowId!;
      await vi.waitFor(() => expect(builds.discussion?.(id)).toBe("owner_question"), {
        timeout: BUILD_WAIT_MS,
      });
      const question = workflows.workflowSnapshot(id)?.decision;
      if (!question) throw new Error("Missing review question");
      expect(question.findings).toBe("[low] Truncated heading");
      const tools = new WorkflowChatTools(workflows);
      const owner = {
        projectDir: line.repo,
        projectId: identity.projectId,
        chatId: randomUUID(),
        specId: task.specId,
        owner: `spec:${task.specId}` as const,
        factoryBuilds: "read" as const,
      };
      expect(await tools.call("code60_read_workflow", { workflowId: id }, owner)).toMatchObject({
        workflow: { decisions: [] },
        actions: expect.not.arrayContaining(["answer"]),
      });
      await expect(
        tools.call(
          "code60_answer_workflow",
          {
            workflowId: id,
            questionId: question.id,
            choice: "extend_reviews",
          },
          owner,
        ),
      ).rejects.toThrow(/Only a person/);
      expect(agents.sessions).toHaveLength(2);
      await workflows.request({
        action: "answer",
        id,
        questionId: question.id,
        choice: "extend_reviews",
        answer: "Continue reviews",
      });
      await line.completed(id);
      expect(agents.sessions.map((session) => session.prompts.length)).toEqual([2, 2]);
      expect((await line.savedRegistry()).find((entry) => entry.id === id)).toMatchObject({
        verification,
      });
    },
    STAGED_LINE_TEST_MS,
  );

  it("routes a proposed rejection to the approved capability and checks the override before completing", async () => {
    const { workflows, builds, input, checkCalls, rejectOnce, delivery } = await setup();
    const build = { ...input(), checkCommand: "npm test" };
    const { workflowId, specId, repository } = build;
    const findings = [
      {
        issue: "Naming differs",
        severity: "critical",
        reason: "Internal field name differs from the example.",
      },
    ];
    rejectOnce({ kind: "verdict", decision: "reject", reason: "Different field name.", findings });
    const reviews: unknown[] = [];
    const reason = "Internal naming only. The approved store API and behavior match.";
    workflows.attachSpecCoordinator(async (target, decision) => {
      reviews.push({ target, point: decision.point, data: JSON.parse(decision.data) });
      return { kind: "verification", decision: "accept", reason };
    });
    expect(await builds.start(build)).toBe("started");
    await vi.waitFor(async () => expect(await builds.state(workflowId)).toBe("completed"), {
      timeout: BUILD_WAIT_MS,
    });
    expect(reviews).toMatchObject([
      {
        target: { workflowId, specId, repository },
        point: "verification",
        data: { workflowId, specRevision: 7, task: { instructions: "Add it" }, findings },
      },
    ]);
    expect(checkCalls).toMatchObject([{ command: "npm test" }]);
    expect(workflows.workflowSnapshot(workflowId)?.accepted[0]?.verdict.reason).toContain(reason);
    delivery.review.mockResolvedValueOnce({
      decision: "changes",
      summary: "New failure",
      findings: [{ file: "x", problem: "Missing order" }],
    });
    const independent = await builds.review(
      { title: "Orders", intent: "Export", requirements: [], diff: "change", notes: "" },
      undefined,
      workflowId,
      "a".repeat(40),
    );
    expect(delivery.review.mock.calls[0]?.[0].evidence.reason).toContain(reason);
    expect(independent.decision).toBe("changes");
  });

  it("retries an unavailable Work Owner and resumes only from the capability chat", async () => {
    const { workflows, builds, input, ask, repo } = await setup();
    const build = input();
    const id = build.workflowId;
    ask();
    expect(await builds.start(build)).toBe("started");
    await vi.waitFor(() => expect(builds.discussion?.(id)).toBe("unavailable"), {
      timeout: BUILD_WAIT_MS,
    });
    const questionId = workflows.workflowSnapshot(id)?.decision?.id ?? "";
    expect(questionId).toBeTruthy();
    let data: unknown;
    workflows.attachSpecCoordinator(async (_target, decision) => {
      data = JSON.parse(decision.data);
      return {
        kind: "escalate",
        question: "Change the approved outcome?",
        recommendation: "Keep it as approved.",
      };
    });
    await workflows.request({
      action: "answer",
      id,
      questionId,
      answer: "Retry",
      choice: "retry_owner",
    });
    await vi.waitFor(() => expect(builds.discussion?.(id)).toBe("owner_question"), {
      timeout: BUILD_WAIT_MS,
    });
    expect(data).toMatchObject({
      workflowId: id,
      questionId,
      blocking: true,
      specRevision: 7,
      task: { instructions: "Add it" },
    });
    expect(workflows.escalationRecords().flatMap((record) => record.items)).toEqual([]);
    const tools = new WorkflowChatTools(workflows);
    const scope = {
      projectDir: repo,
      projectId: randomUUID(),
      chatId: randomUUID(),
      owner: "relay" as const,
      factoryBuilds: "control" as const,
    };
    const args = { workflowId: id, questionId, answer: "Keep the approved scope." };
    await expect(tools.call("code60_answer_workflow", args, scope)).rejects.toThrow(/Work Owner/);
    const foreign = randomUUID();
    await expect(
      tools.call("code60_answer_workflow", args, {
        ...scope,
        owner: `spec:${foreign}`,
        specId: foreign,
        factoryBuilds: "read",
      }),
    ).rejects.toThrow();
    const owner = {
      ...scope,
      owner: `spec:${build.specId}` as const,
      specId: build.specId,
      factoryBuilds: "read" as const,
    };
    expect(await tools.call("code60_read_workflow", { workflowId: id }, owner)).toMatchObject({
      workflow: {
        decisions: [
          { id: questionId, findings: "Change the approved outcome?\nKeep it as approved." },
        ],
      },
      actions: expect.arrayContaining(["answer"]),
    });
    await tools.call("code60_answer_workflow", args, owner);
    await vi.waitFor(async () => expect(await builds.state(id)).toBe("completed"), {
      timeout: BUILD_WAIT_MS,
    });
  });

  it("amends the same checked worktree and runs fresh checks even on an unchanged commit", async () => {
    const { workflows, builds, input, checkCalls } = await setup();
    const build = { ...input(), checkCommand: "npm run check" };
    const { workflowId, specId, repository, concurrent, holding } = build;
    expect(await builds.start(build)).toBe("started");
    const complete = () =>
      vi.waitFor(async () => expect(await builds.state(workflowId)).toBe("completed"), {
        timeout: BUILD_WAIT_MS,
      });
    await complete();
    const original = await workflows.readScheduledState(workflowId);
    const request = {
      workflowId,
      specId,
      repository,
      concurrent,
      holding,
      proposal: randomUUID(),
      base: 7,
    };
    await expect(
      builds.amend!({ ...request, choice: "pending", revision: 7, specId: randomUUID() }),
    ).rejects.toThrow(/changed/);
    await builds.amend!({ ...request, choice: "pending", revision: 7 });
    await builds.amend!({
      ...request,
      choice: "approved",
      revision: 9,
      tasks: [
        { name: "New rules", instructions: "Keep the store", verify: "Check it", checks: [] },
      ],
    });
    await complete();
    const updated = await workflows.readScheduledState(workflowId);
    expect(updated?.worktree).toBe(original?.worktree);
    expect(updated?.snapshot?.runId).toBe(original?.snapshot?.runId);
    expect(updated?.snapshot?.accepted).toHaveLength(1);
    expect(checkCalls).toEqual(
      Array(2).fill({ command: "npm run check", cwd: original?.worktree }),
    );
  });

  it("has the engine run only the check command saved in the Factory's settings", async () => {
    const { workflows, builds, input, checkCalls } = await setup();
    const plain = input();
    expect(await builds.start(plain)).toBe("started");
    await vi.waitFor(async () => expect(await builds.state(plain.workflowId)).toBe("completed"), {
      timeout: BUILD_WAIT_MS,
    });
    // Without a saved check command the engine runs nothing.
    expect(checkCalls).toEqual([]);

    const checked = { ...input(), checkCommand: "npm run check" };
    expect(await builds.start(checked)).toBe("started");
    await vi.waitFor(async () => expect(await builds.state(checked.workflowId)).toBe("completed"), {
      timeout: BUILD_WAIT_MS,
    });
    const record = await workflows.readScheduledState(checked.workflowId);
    expect(checkCalls).toEqual([{ command: "npm run check", cwd: record?.worktree }]);
    expect(record?.snapshot?.accepted[0]?.verdict.ran).toEqual([
      { command: "npm run check", exitCode: 0, durationMs: 3 },
    ]);
  });

  it("has the engine run the saved setup command once where the build's agents work", async () => {
    const { workflows, builds, input, checkCalls } = await setup();
    const build = { ...input(), checkCommand: "npm run check", prepareCommand: "npm ci" };
    expect(await builds.start(build)).toBe("started");
    await vi.waitFor(async () => expect(await builds.state(build.workflowId)).toBe("completed"), {
      timeout: BUILD_WAIT_MS,
    });
    const record = await workflows.readScheduledState(build.workflowId);
    // Set up first, then the check, both in the build's own worktree.
    expect(checkCalls).toEqual([
      { command: "npm ci", cwd: record?.worktree },
      { command: "npm run check", cwd: record?.worktree },
    ]);
  });

  it("starts a build from exactly the commit fetched from GitHub, never the local branch (KB-SUB-002)", async () => {
    const { workflows, builds, input, git, repo, delivery } = await setup();
    const local = git("rev-parse", "HEAD");
    await fs.writeFile(join(repo, "README.md"), "# Base, as GitHub has it\n");
    git("commit", "-am", "pushed from elsewhere");
    const fetched = git("rev-parse", "HEAD");
    // The person's main checkout never moved; only the fetch brought GitHub's commit in.
    git("reset", "--hard", local);
    delivery.fetchFactoryBase.mockResolvedValueOnce(fetched);

    expect(await builds.base(repo, "main")).toBe(fetched);
    expect(delivery.fetchFactoryBase).toHaveBeenCalledExactlyOnceWith(repo, "main");
    const build = { ...input(), baseCommit: fetched };
    expect(await builds.start(build)).toBe("started");
    await vi.waitFor(async () => expect(await builds.state(build.workflowId)).toBe("completed"), {
      timeout: BUILD_WAIT_MS,
    });
    const record = await workflows.readScheduledState(build.workflowId);
    expect(record?.baseline).toBe(fetched);
    expect(git("rev-parse", `refs/heads/${build.branch}`)).toBe(fetched);
    expect(git("rev-parse", "refs/heads/main")).toBe(local);
  });

  it("refuses a base commit that is not a full hash or not in the repository", async () => {
    const { builds, input } = await setup();
    await expect(builds.start({ ...input(), baseCommit: "main" })).rejects.toThrow(
      "The base commit is not a full hash.",
    );
    await expect(builds.start({ ...input(), baseCommit: "c".repeat(40) })).rejects.toThrow(
      "The base commit is not in this repository.",
    );
  });

  it("passes on the words of a fetch that failed", async () => {
    const { builds, repo, delivery } = await setup();
    delivery.fetchFactoryBase.mockRejectedValueOnce(
      new Error("Git could not read the branch main of acme/widgets on GitHub."),
    );
    await expect(builds.base(repo, "main")).rejects.toThrow(
      "Git could not read the branch main of acme/widgets on GitHub.",
    );
  });

  it("runs a build on the Factory's branch and reports how it ended", async () => {
    const { workflows, builds, input, git, root } = await setup();
    const build = input();
    const repo = build.repository;
    expect(await builds.state(build.workflowId)).toBe("missing");
    expect(await builds.start(build)).toBe("started");
    await vi.waitFor(async () => expect(await builds.state(build.workflowId)).toBe("completed"), {
      timeout: BUILD_WAIT_MS,
    });
    const record = await workflows.readScheduledState(build.workflowId);
    expect(record).toMatchObject({
      name: "Inbox alerts",
      branch: build.branch,
      baseBranch: "main",
      origin: {
        kind: "factory",
        taskId: build.taskId,
        specId: build.specId,
        specRevision: 7,
      },
      definition: { autoApprove: false, workflowTimeoutMinutes: 90, repairs: 2, retries: 2 },
    });
    expect(git("branch", "--list", build.branch)).toContain(build.branch);

    // A plain workflow leaves its changes uncommitted: the Factory commits them before it pushes.
    await expect(workflows.commitScheduled(randomUUID(), "x")).rejects.toThrow("has not ended");
    const worktree = await fixtureWorktree(repo, build.workflowId, record?.worktree);
    await fs.writeFile(join(worktree, "inbox.ts"), "export const unread = 1;\n");
    const built = await workflows.commitScheduled(build.workflowId, "Inbox alerts");
    expect(git("rev-parse", `refs/heads/${build.branch}`)).toBe(built);
    expect(git("log", "-1", "--format=%s", built)).toBe("Inbox alerts");
    // The commit names the workflow that made it, so it traces back to that workflow's turns.
    expect(git("log", "-1", "--format=%(trailers:key=Code60-Workflow,valueonly)", built)).toBe(
      build.workflowId,
    );
    expect(git("show", "--stat", "--format=", built)).toContain("inbox.ts");
    // Nothing new to commit gives the same commit again.
    expect(await workflows.commitScheduled(build.workflowId, "Again")).toBe(built);
    // The Factory's stall check: the record follows its run, and says since when it is quiet.
    const health = await workflows.readScheduledHealth(build.workflowId);
    expect(health).toMatchObject({ outOfSync: false });
    expect(Date.parse(health?.quietSince ?? "")).not.toBeNaN();
    expect(await workflows.readScheduledHealth(randomUUID())).toBeNull();
    // The whole diff, whatever its length: the reviewer reads a long one from its folder.
    const whole = await workflows.readScheduledDiffFrom(build.workflowId, build.workflowId);
    expect(whole).toMatchObject({ head: built, branch: build.branch });
    expect(whole.text).toContain("+export const unread = 1;");
    await expect(workflows.readScheduledDiffFrom(build.workflowId, randomUUID())).rejects.toThrow(
      "Unknown workflow",
    );
    // The reviewer's copy of the commit: its committed files, and nothing in the worktree changes.
    const copy = join(root, "review-copy");
    expect(await workflows.exportScheduledTree(build.workflowId, built, copy)).toMatchObject({
      skipped: 0,
    });
    expect(await fs.readFile(join(copy, "inbox.ts"), "utf8")).toBe("export const unread = 1;\n");
    expect(execFileSync("git", ["-C", worktree, "status", "--porcelain"]).toString()).toBe("");
    await expect(workflows.exportScheduledTree(randomUUID(), built, copy)).rejects.toThrow(
      "Unknown workflow",
    );

    // A repair starts from the build's branch, and its diff is read against the build's start.
    const repair = {
      ...input(),
      baseBranch: build.branch,
      baseCommit: git("rev-parse", `refs/heads/${build.branch}`),
    };
    expect(await builds.start(repair)).toBe("started");
    await vi.waitFor(async () => expect(await builds.state(repair.workflowId)).toBe("completed"), {
      timeout: BUILD_WAIT_MS,
    });
    const repaired = await workflows.readScheduledState(repair.workflowId);
    const repairTree = await fixtureWorktree(repo, repair.workflowId, repaired?.worktree);
    await fs.writeFile(join(repairTree, "inbox.ts"), "export const unread = 2;\n");
    const fixed = await workflows.commitScheduled(repair.workflowId, "Repair after review 1");
    const both = await workflows.readScheduledDiffFrom(repair.workflowId, build.workflowId);
    expect(both.head).toBe(fixed);
    expect(both.text).toContain("+export const unread = 2;");
    expect(both.text).not.toContain("unread = 1;");
    // The paths a merge is judged by come from Git, between the build's start and the commit.
    await fs.mkdir(join(repairTree, ".github"));
    await fs.writeFile(join(repairTree, ".github", "ci.yml"), "on: push\n");
    const guarded = await workflows.commitScheduled(repair.workflowId, "Repair after review 2");
    expect(await builds.paths(repair.workflowId, build.workflowId, fixed)).toEqual(["inbox.ts"]);
    expect((await builds.paths(repair.workflowId, build.workflowId, guarded)).sort()).toEqual([
      ".github/ci.yml",
      "inbox.ts",
    ]);
    await expect(builds.paths(repair.workflowId, randomUUID(), fixed)).rejects.toThrow(
      "Unknown workflow",
    );

    // After a merge the task's worktrees and local branches go; another task's stay.
    expect(await workflows.removeScheduled(randomUUID())).toBe(0);
    expect(git("worktree", "list")).toContain(worktree);

    // The branch a build leaves is one the Factory's push accepts.
    const origin = join(repo, "..", "origin.git");
    execFileSync("git", ["init", "-q", "--bare", origin]);
    git("remote", "add", "origin", origin);
    const tip = git("rev-parse", `refs/heads/${build.branch}`);
    await createGit({ pushUrl: () => origin }).pushFactoryBranch?.(
      repo,
      build.branch,
      tip,
      build.branch,
      { repository: { owner: "acme", name: "widgets" }, token: "ghu_factory_builds" },
    );
    expect(
      execFileSync("git", ["-C", origin, "rev-parse", `refs/heads/${build.branch}`])
        .toString()
        .trim(),
    ).toBe(tip);

    // Once merged, the task's own worktree and local branch go; the other task's stay.
    await builds.tidy(build.taskId);
    expect(git("worktree", "list")).not.toContain(worktree);
    expect(git("branch", "--list", build.branch)).toBe("");
    expect(git("worktree", "list")).toContain(repairTree);
    // Nothing is left to remove, and nothing throws.
    await builds.tidy(build.taskId);
    expect(await workflows.removeScheduled(build.taskId)).toBe(0);
  });

  it("merges a moved base branch into the build's branch, and has a repair of the same run resolve it (KB-SUB-002)", async () => {
    const { workflows, builds, input, git, repo, delivery } = await setup();
    const build = input();
    const done = () =>
      vi.waitFor(async () => expect(await builds.state(build.workflowId)).toBe("completed"), {
        timeout: BUILD_WAIT_MS,
      });
    await builds.start(build);
    await done();
    const record = await workflows.readScheduledState(build.workflowId);
    const worktree = await fixtureWorktree(repo, build.workflowId, record?.worktree);
    await fs.writeFile(join(worktree, "README.md"), "# Built\n");
    await fs.writeFile(join(worktree, "inbox.ts"), "export const unread = 1;\n");
    const built = await workflows.commitScheduled(build.workflowId, "Inbox alerts");

    // The base branch moved under the pull request: the same line, and a file of its own.
    await fs.writeFile(join(repo, "README.md"), "# Moved\n");
    await fs.writeFile(join(repo, "other.ts"), "export const other = 1;\n");
    git("add", ".");
    git("commit", "-m", "Landed meanwhile");
    const base = git("rev-parse", "main");
    delivery.fetchFactoryBase.mockResolvedValue(base);

    const update = { repository: repo, workflowId: build.workflowId, base: "main" };
    expect(await builds.update(update)).toEqual({ base, conflicts: ["README.md"] });
    const merged = git("rev-parse", `refs/heads/${build.branch}`);
    expect(git("rev-list", "--parents", "-1", merged).split(" ")).toEqual([merged, built, base]);
    expect(await fs.readFile(join(worktree, "README.md"), "utf8")).toContain("<<<<<<< HEAD");
    // Asked again before the repair ran, it names the same files and merges nothing more.
    expect(await builds.update(update)).toEqual({ base, conflicts: ["README.md"] });
    expect(git("rev-parse", `refs/heads/${build.branch}`)).toBe(merged);

    // The repair is one more task of the run that built the task, in the same worktree.
    expect(
      await builds.repair({
        workflowId: build.workflowId,
        concurrent: 1,
        holding: [build.workflowId],
        tasks: [
          {
            name: "Resolve the merge with the base branch 1",
            instructions: "Resolve",
            verify: "Resolved",
            checks: [],
          },
        ],
      }),
    ).toBe("started");
    await done();
    await fs.writeFile(join(worktree, "README.md"), "# Built and moved\n");
    const resolved = await workflows.commitScheduled(build.workflowId, "Merge the base branch");
    expect(git("merge-base", "--is-ancestor", base, resolved)).toBe("");
    expect(await builds.update(update)).toEqual({ base, conflicts: [] });

    // Against the base as merged, a review sees the task's change and not the base branch's.
    const diff = await builds.diff(build.workflowId, build.workflowId, base);
    expect(diff.head).toBe(resolved);
    expect(diff.text).toContain("inbox.ts");
    expect(diff.text).not.toContain("other.ts");
    expect((await builds.diff(build.workflowId, build.workflowId)).text).toContain("other.ts");
    expect(await builds.paths(build.workflowId, build.workflowId, resolved, base)).toEqual([
      "README.md",
      "inbox.ts",
    ]);
  });

  it("commits the spec file at each push and writes it again after a base update, so its conflict never reaches a repair (KB-SUB-002)", async () => {
    const { workflows, builds, input, git, repo, delivery } = await setup();
    const build = input();
    await builds.start(build);
    await vi.waitFor(async () => expect(await builds.state(build.workflowId)).toBe("completed"), {
      timeout: BUILD_WAIT_MS,
    });
    const record = await workflows.readScheduledState(build.workflowId);
    const worktree = await fixtureWorktree(repo, build.workflowId, record?.worktree);
    const specFile = { path: ".code60/specs/s.md", text: "# Spec, revision 7\n" };
    expect(await builds.ignored(repo, specFile.path)).toBe(false);
    await fs.writeFile(join(worktree, "inbox.ts"), "export const unread = 1;\n");
    await builds.push({
      repository: repo,
      workflowId: build.workflowId,
      branch: build.branch,
      target: build.branch,
      message: "Inbox alerts",
      specFile,
    });
    expect(delivery.pushFactoryBranch).toHaveBeenLastCalledWith(repo, build.branch, build.branch);
    expect(git("show", `refs/heads/${build.branch}:${specFile.path}`)).toBe("# Spec, revision 7");

    // The base branch holds another revision of the same file, and a change of its own.
    await fs.mkdir(join(repo, ".code60", "specs"), { recursive: true });
    await fs.writeFile(join(repo, specFile.path), "# Spec, revision 6\n");
    await fs.writeFile(join(repo, "inbox.ts"), "export const unread = 2;\n");
    git("add", ".");
    git("commit", "-m", "Landed meanwhile");
    const base = git("rev-parse", "main");
    delivery.fetchFactoryBase.mockResolvedValue(base);
    expect(
      await builds.update({
        repository: repo,
        workflowId: build.workflowId,
        base: "main",
        specFile,
      }),
    ).toEqual({ base, conflicts: ["inbox.ts"] });
    expect(await fs.readFile(join(worktree, specFile.path), "utf8")).toBe(specFile.text);
    expect(git("show", `refs/heads/${build.branch}:${specFile.path}`)).toBe("# Spec, revision 7");

    // The review leaves the file out only when asked to.
    const left = await builds.diff(build.workflowId, build.workflowId, base, [specFile.path]);
    expect(left.text).toContain("inbox.ts");
    expect(left.text).not.toContain(specFile.path);
    expect((await builds.diff(build.workflowId, build.workflowId, base)).text).toContain(
      specFile.path,
    );
  });

  it("repairs in the build's own run, records its steps there, and lets the run decide a stopped step", async () => {
    const { workflows, builds, input, git, hold } = await setup();
    const build = input();
    const done = () =>
      vi.waitFor(async () => expect(await builds.state(build.workflowId)).toBe("completed"), {
        timeout: BUILD_WAIT_MS,
      });
    const repair = {
      workflowId: build.workflowId,
      concurrent: 1,
      holding: [build.workflowId],
      tasks: [
        { name: "Fix what the review found 1", instructions: "Fix", verify: "Fixed", checks: [] },
      ],
    };
    expect(await builds.stopped(build.workflowId, "merge", "Refused.")).toBe("unavailable");
    await builds.start(build);
    await done();
    const first = await workflows.readScheduledState(build.workflowId);
    const worktree = await fixtureWorktree(build.repository, build.workflowId, first?.worktree);
    await fs.writeFile(join(worktree, "inbox.ts"), "export const unread = 1;\n");
    const built = await workflows.commitScheduled(build.workflowId, "Inbox alerts");

    // The repair is one more task of the same run, in the same worktree and on the same branch.
    expect(await builds.repair(repair)).toBe("started");
    await done();
    const repaired = await workflows.readScheduledState(build.workflowId);
    expect(repaired?.snapshot).toMatchObject({
      runId: first?.snapshot?.runId,
      status: "completed",
      planRevision: 1,
      tasks: [
        { name: "Add the store", state: "accepted" },
        { name: "Fix what the review found 1", state: "accepted" },
      ],
    });
    expect(repaired?.definition.tasks.map((task) => task.name)).toEqual([
      "Add the store",
      "Fix what the review found 1",
    ]);
    expect(repaired?.worktree).toBe(first?.worktree);
    await fs.writeFile(join(worktree, "inbox.ts"), "export const unread = 2;\n");
    const fixed = await workflows.commitScheduled(build.workflowId, "Repair after review 1");
    expect(git("rev-parse", `refs/heads/${build.branch}`)).toBe(fixed);
    expect(git("rev-parse", `${fixed}~1`)).toBe(built);

    // Each step after the build is on the run's own record.
    await builds.report(build.workflowId, "push and pull request", "Pushed.");
    await builds.report(build.workflowId, "review", "Waiting for the reviewer.");
    await builds.report(randomUUID(), "review", "Nothing to record this on.");
    expect(
      (await workflows.readScheduledState(build.workflowId))?.snapshot?.delivery,
    ).toMatchObject([
      { stage: "push and pull request", note: "Pushed." },
      { stage: "review", note: "Waiting for the reviewer." },
    ]);

    // The external refusal goes to the owner without a blind delivery retry.
    expect(await builds.stopped(build.workflowId, "merge", "GitHub refused the merge.")).toBe(
      "asked",
    );
    expect(await builds.state(build.workflowId)).toBe("waiting");
    expect(workflows.deliveryRetries(build.workflowId, "merge")).toBe(0);
    expect(workflows.deliveryRetries(build.workflowId, "review")).toBe(0);
    expect(workflows.deliveryRetries(randomUUID(), "merge")).toBeUndefined();
    const asked = await workflows.readScheduledState(build.workflowId);
    expect(asked?.snapshot?.decision?.text).toContain(
      'After the build, the step "merge" stopped: GitHub refused the merge.',
    );
    // The person answers on the workflow, as for any question of a workflow.
    await workflows.request({ action: "resume", id: build.workflowId });
    expect(await builds.state(build.workflowId)).toBe("completed");

    // The Factory's choices reach the question (here on the merge, whose retry is spent), and
    // what the person chose comes back.
    const offer = {
      choices: [
        { id: "repair", label: "Repair the findings and allow 3 more reviews" },
        { id: "leave", label: "Leave the pull request for me" },
        { id: "ready", label: "Move back to Ready" },
      ],
      findings: "- inbox.ts: Counts read alerts.",
    } as const;
    const choose = async (answer: string, choice?: string) => {
      expect(await builds.stopped(build.workflowId, "merge", "At the limit.", offer)).toBe("asked");
      const question = (await workflows.readScheduledState(build.workflowId))?.snapshot?.decision;
      expect(question?.text).toContain("- inbox.ts: Counts read alerts.");
      const paused = await workflows.readScheduledState(build.workflowId);
      expect(workflows.beginSpecTurn(build.specId, "owner")).toBeUndefined();
      expect(() => workflows.beginSpecTurn(build.specId, "delegate")).toThrow(/not active/);
      const afterChat = await workflows.readScheduledState(build.workflowId);
      expect(afterChat?.snapshot?.budget).toEqual(paused?.snapshot?.budget);
      expect(afterChat?.snapshot?.decision).toEqual(question);
      expect(await builds.answer?.(build.workflowId)).toBeUndefined();
      await workflows.request({
        action: "answer",
        id: build.workflowId,
        questionId: question?.id ?? "",
        answer,
        ...(choice === undefined ? {} : { choice }),
      });
      expect(await builds.state(build.workflowId)).toBe("completed");
      return builds.answer?.(build.workflowId);
    };
    // A choice sent with its own label as the text has no note.
    expect(await choose("Leave the pull request for me", "leave")).toEqual({ choice: "leave" });
    // Text alone takes the first choice, even when it names another one (REQ-1.6).
    expect(await choose("ready")).toEqual({ choice: "repair", note: "ready" });
    // A text-only answer takes the first choice, with the text as its note.
    expect(await choose("Keep the old counter.")).toEqual({
      choice: "repair",
      note: "Keep the old counter.",
    });
    expect(await builds.answer?.(randomUUID())).toBeUndefined();

    // A repair waits while another build holds the only slot.
    hold();
    const other = input();
    await builds.start(other);
    expect(await builds.repair({ ...repair, holding: [build.workflowId, other.workflowId] })).toBe(
      "capacity",
    );
    await builds.cancel(other.workflowId);
  });

  it(
    "charges only the active spec and shares its balance with isolated review",
    async () => {
      const { workflows, builds, input, hold, release } = await setup();
      const build = input();
      hold();
      await builds.start(build);
      const before = await workflows.readScheduledState(build.workflowId);
      expect(before?.snapshot?.budget).toBeDefined();
      expect(workflows.beginSpecTurn(randomUUID(), "owner")).toBeUndefined();
      const owner = workflows.beginSpecTurn(build.specId, "owner");
      const delegate = workflows.beginSpecTurn(build.specId, "delegate");
      expect(owner?.signal.aborted).toBe(false);
      expect(delegate?.signal.aborted).toBe(false);
      owner?.finish();
      delegate?.finish();
      release();
      await vi.waitFor(async () => expect(await builds.state(build.workflowId)).toBe("completed"), {
        timeout: BUILD_WAIT_MS,
      });
      const review = await workflows.beginReview(build.workflowId);
      expect(review?.signal.aborted).toBe(false);
      review?.finish();
      const after = await workflows.readScheduledState(build.workflowId);
      expect(after?.snapshot?.budget?.spent).toMatchObject({
        owner: expect.any(Number),
        delegate: expect.any(Number),
        reviewer: expect.any(Number),
      });
      expect(after?.snapshot?.budget?.remainingMs).toBeLessThanOrEqual(90 * 60000);
    },
    BUILD_WAIT_MS,
  );

  it("reports the build limit while another build runs, and cancels a build", async () => {
    const { builds, input, hold } = await setup();
    hold();
    const first = input();
    expect(await builds.start(first)).toBe("started");
    expect(await builds.state(first.workflowId)).toBe("running");
    expect(await builds.start({ ...input(), holding: [first.workflowId] })).toBe("capacity");
    await builds.cancel(first.workflowId);
    await vi.waitFor(async () => expect(await builds.state(first.workflowId)).toBe("cancelled"), {
      timeout: BUILD_WAIT_MS,
    });
  });

  const startNightly = (
    workflows: DesktopWorkflows,
    repo: string,
    tasks: Parameters<FactoryBuilds["start"]>[0]["tasks"],
  ) =>
    workflows.startScheduled({
      workflowId: randomUUID(),
      name: "Nightly",
      repository: repo,
      baseBranch: "main",
      provider: "claude",
      tasks,
      repairs: 1,
      retries: 1,
      autoApprove: false,
      origin: {
        kind: "scheduled",
        automationId: randomUUID(),
        automationName: "Nightly",
        executionId: randomUUID(),
        scheduledFor: null,
      },
    });

  it("resumes a repair in its own worktree alongside a scheduled run but keeps new builds queued", async () => {
    const { workflows, builds, input, hold, repo } = await setup();
    const build = input();
    await builds.start(build);
    await vi.waitFor(async () => expect(await builds.state(build.workflowId)).toBe("completed"), {
      timeout: BUILD_WAIT_MS,
    });
    const original = await workflows.readScheduledState(build.workflowId);
    hold();
    const nightly = await startNightly(workflows, repo, build.tasks);
    expect(await builds.start(input())).toBe("busy");
    expect(
      await builds.repair({
        workflowId: build.workflowId,
        concurrent: 1,
        holding: [build.workflowId],
        tasks: build.tasks.map((task) => ({ ...task, name: "Repair the store" })),
      }),
    ).toBe("started");
    const resumed = await workflows.readScheduledState(build.workflowId);
    expect(resumed?.worktree).toBe(original?.worktree);
    expect(resumed?.worktree).not.toBe(nightly.worktree);
    expect(await builds.state(build.workflowId)).toBe("running");
    expect(await builds.state(nightly.id)).toBe("running");
    await builds.cancel(build.workflowId);
    await builds.cancel(nightly.id);
  });

  it(
    "runs six builds in separate worktrees and holds the seventh",
    async () => {
      const concurrent = 6;
      // Account for six worktrees independently of the machine running the suite.
      const { workflows, builds, input, hold, repo, git } = await setup(
        "claude",
        undefined,
        async () => BigInt(concurrent) * 2n * 1024n ** 3n,
      );
      hold();
      const holding: string[] = [];
      const first = input();
      for (const build of [first, ...Array.from({ length: concurrent - 1 }, () => input())]) {
        expect(await builds.start({ ...build, concurrent, holding: [...holding] })).toBe("started");
        holding.push(build.workflowId);
      }
      expect(await builds.start({ ...input(), concurrent, holding })).toBe("capacity");
      const records = await Promise.all(holding.map((id) => workflows.readScheduledState(id)));
      expect(new Set(records.map((record) => record?.worktree)).size).toBe(concurrent);
      const worktrees = git("worktree", "list");
      for (const record of records) expect(worktrees).toContain(record?.worktree ?? "?");
      await expect(startNightly(workflows, repo, first.tasks)).rejects.toBeInstanceOf(
        WorkflowCheckoutBusyError,
      );
      for (const workflowId of holding) {
        await builds.cancel(workflowId);
        await vi.waitFor(async () => expect(await builds.state(workflowId)).toBe("cancelled"), {
          timeout: BUILD_WAIT_MS,
        });
      }
    },
    PROCESS_CONDITION_WAIT_MS,
  );

  it("starts a build with the provider the Factory names, over Code60's default", async () => {
    const { workflows, builds, input } = await setup();
    const build = { ...input(), provider: "codex" };
    expect(await builds.start(build)).toBe("started");
    expect((await workflows.readScheduledState(build.workflowId))?.definition.provider).toBe(
      "codex",
    );
    await vi.waitFor(async () => expect(await builds.state(build.workflowId)).toBe("completed"), {
      timeout: BUILD_WAIT_MS,
    });
  });

  it("lists Code60's providers for the Factory to check, and none unless given", async () => {
    const { workflows, delivery } = await setup();
    const listed = [{ id: "codex", name: "Codex", ready: false }];
    expect(
      factoryBuilds(
        workflows,
        () => "claude",
        delivery,
        () => listed,
      ).providers(),
    ).toBe(listed);
    expect(factoryBuilds(workflows, () => "claude", delivery).providers()).toEqual([]);
  });

  it("names Code60's default provider, so the Factory can say which one a build runs with", async () => {
    const { workflows, delivery } = await setup();
    expect(factoryBuilds(workflows, () => "claude", delivery).defaultProvider?.()).toBe("claude");
    expect(factoryBuilds(workflows, () => null, delivery).defaultProvider?.()).toBeNull();
  });

  it("counts each spec's tokens over the workflows that built it, its chats and their workers", async () => {
    const { root, workflows, delivery, input } = await setup();
    // A fixed clock, so retention never ages these turns out.
    const usage = new UsageStore(join(root, "usage"), {
      now: () => Date.parse("2026-12-18T00:00:00.000Z"),
    });
    cleanups.push(async () => usage.close());
    const first = input();
    // A second build of the same spec adds to its total.
    const second = { ...input(), specId: first.specId };
    const chatOnly = randomUUID();
    const closed = randomUUID();
    const idle = randomUUID();
    const chats = new Map([
      [first.specId, ["chat-built"]],
      [chatOnly, ["chat-only"]],
      // Its chat was closed when the spec merged: still the same saved chat id.
      [closed, ["chat-closed", "chat-reopened"]],
      // A spec with a chat that has spent nothing.
      [idle, ["chat-idle"]],
    ]);
    const builds = factoryBuilds(
      workflows,
      () => "claude",
      delivery,
      () => [],
      usage,
      () => chats,
    );
    const turn = (
      at: string,
      totalTokens: number,
      attribution: UsageTurnObservation["attribution"],
    ) => recordTurn(usage, at, totalTokens, attribution);
    // Spent while writing the spec: by its chat, and by a worker its chat dispatched.
    turn("2026-12-15T00:00:00.000Z", 100, {
      surface: "project-chat",
      conversationId: "chat-built",
    });
    turn("2026-12-15T00:01:00.000Z", 20, {
      surface: "worker",
      runId: "run-w",
      conversationId: "chat-built",
    });
    turn("2026-12-15T00:00:00.000Z", 7, { surface: "project-chat", conversationId: "chat-only" });
    turn("2026-12-15T00:00:00.000Z", 3, { surface: "project-chat", conversationId: "chat-closed" });
    turn("2026-12-15T00:00:00.000Z", 4, {
      surface: "project-chat",
      conversationId: "chat-reopened",
    });
    turn("2026-12-15T00:00:00.000Z", 9, { surface: "project-chat", conversationId: "unrelated" });
    expect(await builds.start(first)).toBe("started");
    await vi.waitFor(async () => expect(await builds.state(first.workflowId)).toBe("completed"), {
      timeout: BUILD_WAIT_MS,
    });
    expect(await builds.start(second)).toBe("started");
    await vi.waitFor(async () => expect(await builds.state(second.workflowId)).toBe("completed"), {
      timeout: BUILD_WAIT_MS,
    });
    expect(await workflows.factorySpecWorkflows()).toEqual([
      { workflowId: first.workflowId, specId: first.specId },
      { workflowId: second.workflowId, specId: first.specId },
    ]);
    // The builds' own turns, and a review of the second build that also names the spec's chat.
    turn("2026-12-16T00:00:00.000Z", 1_000, { surface: "workflow", workflowId: first.workflowId });
    turn("2026-12-17T00:00:00.000Z", 40, {
      surface: "helper",
      helperKind: "factory-review",
      workflowId: second.workflowId,
      conversationId: "chat-built",
    });
    const totals = await builds.tokens();
    expect(Object.fromEntries(totals)).toEqual({
      [first.specId]: 1_160,
      [chatOnly]: 7,
      [closed]: 7,
    });
    // Ordered by spec id, so the line's limit favors neither built nor chat-only specs.
    expect([...totals.keys()]).toEqual([first.specId, chatOnly, closed].sort());
    expect(totals.has(idle)).toBe(false);
    const turns = await builds.tokenTurns(first.specId);
    expect(turns).toEqual([
      { startedAt: "2026-12-15T00:00:00.000Z", tokens: 100, review: false, chat: true },
      { startedAt: "2026-12-15T00:01:00.000Z", tokens: 20, review: false, chat: true },
      { startedAt: "2026-12-16T00:00:00.000Z", tokens: 1_000, review: false },
      { startedAt: "2026-12-17T00:00:00.000Z", tokens: 40, review: true },
    ]);
    // The dialog reads the same stored turns as the card, so their totals agree.
    for (const specId of [first.specId, chatOnly, closed])
      expect(factoryStageTokens(await builds.tokenTurns(specId), []).totalTokens).toBe(
        totals.get(specId),
      );
    // With no recorded move, a chat-only spec's turns are in Spec.
    expect(factoryStageTokens(await builds.tokenTurns(chatOnly), []).stages).toEqual([
      { status: "spec", totalTokens: 7 },
    ]);
    expect(await builds.tokenTurns(idle)).toEqual([]);
    expect(await builds.tokenTurns(randomUUID())).toEqual([]);
    // Without spec chats a spec counts only its builds.
    const unchatted = factoryBuilds(
      workflows,
      () => "claude",
      delivery,
      () => [],
      usage,
    );
    expect(Object.fromEntries(await unchatted.tokens())).toEqual({ [first.specId]: 1_040 });
    // Without usage records every spec reads as having spent nothing.
    const without = factoryBuilds(workflows, () => "claude", delivery);
    expect((await without.tokens()).size).toBe(0);
    expect(await without.tokenTurns(first.specId)).toEqual([]);
  });

  it("refuses to start without a verified provider", async () => {
    const none = await setup(null);
    await expect(none.builds.start(none.input())).rejects.toThrow(
      "Connect a verified provider first.",
    );
  });
});

describe("Factory repair of a staged build, end to end", () => {
  const CHANGES: FactoryReview = {
    decision: "changes",
    summary: "The unread count is wrong.",
    findings: [{ file: "inbox.ts", problem: "The count includes read alerts." }],
  };

  it(
    "saves the repair alongside the approved outcome, keeps the spec in review, then pushes and reviews again",
    async () => {
      const line = await factoryLine();
      const { workflows, delivery, git, hold, release, tick, item, statusOf } = line;
      const task = await line.queue("Inbox alerts");
      const build = await line.open(task.id);
      const built = (await item(task.id)).commit;
      const staged = [{ name: "Inbox alerts" }];
      const initial = (await workflows.readScheduledState(build))?.definition.tasks;
      expect(initial).toMatchObject(staged);
      expect(initial?.[0]).not.toHaveProperty("stage");
      expect(initial?.[0]).not.toHaveProperty("lane");

      // The reviewer asks for changes: the findings are posted, and with no Work Owner to rule on
      // them the repair is next.
      delivery.review.mockResolvedValueOnce(CHANGES);
      await tick();
      await vi.waitFor(async () => expect(await line.builds.state(build)).toBe("completed"), {
        timeout: BUILD_WAIT_MS,
      });
      await tick();
      expect(await item(task.id)).toMatchObject({ stage: "repair", reviews: 1 });
      const attention = vi.fn();
      const problems = workflows.subscribeRecordProblems(attention);

      // The repair starts in the build's own run, and is held open so its running state is seen.
      hold();
      await tick();
      expect(await line.builds.state(build)).toBe("running");
      const repair = { name: "Fix what the review found 1" };
      // The record on disk, the record in memory and the run hold the same placed task.
      const saved = (await line.savedRegistry()).find((entry) => entry.id === build);
      expect(saved?.definition.tasks).toMatchObject([...staged, repair]);
      const record = await workflows.readScheduledState(build);
      expect(record?.definition.tasks).toEqual(saved?.definition.tasks);
      const engine = await (
        workflows as unknown as {
          loadedEngine(): Promise<{
            status(id: string): NonNullable<WorkflowRecord["snapshot"]>;
          }>;
        }
      ).loadedEngine();
      const running = engine.status(record?.snapshot?.runId ?? "").tasks;
      expect(running.map(({ id, stage, lane, name }) => ({ id, stage, lane, name }))).toEqual(
        saved?.definition.tasks.map(({ id, stage, lane, name }) => ({ id, stage, lane, name })),
      );
      expect(new Set(running.map((entry) => entry.name)).size).toBe(2);

      const agents = () =>
        line.plugins.invoke("factory", "workingAgents", {
          databaseEpoch: line.identity.databaseEpoch,
        });
      await vi.waitFor(
        async () => expect(await agents()).toEqual([{ specId: task.specId, count: 1 }]),
        { timeout: BUILD_WAIT_MS },
      );
      // While the repair runs the spec stays in review, with nothing flagged and nothing pushed.
      for (let checks = 0; checks < 2; checks++) {
        expect(await statusOf(task.id)).toBe("factory-review");
        expect(await item(task.id)).toMatchObject({
          stage: "repair",
          repairing: true,
          workflowId: build,
        });
        await tick();
      }
      expect(delivery.pushFactoryBranch).toHaveBeenCalledOnce();
      expect(delivery.review).toHaveBeenCalledOnce();
      expect(attention).not.toHaveBeenCalled();
      expect(workflows.recordProblems()).toEqual([]);

      // The finished repair is pushed to the spec's branch and sent back to the reviewer.
      release();
      await line.completed(build);
      expect(await agents()).toEqual([]);
      await line.change(build, "export const unread = 2;\n");
      await tick();
      // The branch the build delivered on, as the Factory saved it.
      const branch = (await item(task.id)).headBranch ?? task.branch;
      const fixed = git("rev-parse", `refs/heads/${branch}`);
      expect(fixed).not.toBe(built);
      expect(git("rev-parse", `${fixed}~1`)).toBe(built);
      expect(git("log", "-1", "--format=%s", fixed)).toBe("Repair after review 1");
      expect(delivery.pushFactoryBranch).toHaveBeenLastCalledWith(line.repo, branch, branch);
      const pushed = await item(task.id);
      expect(pushed).toMatchObject({ stage: "review", commit: fixed, headBranch: branch });
      expect(pushed).not.toHaveProperty("repairing");
      expect(await statusOf(task.id)).toBe("factory-review");

      await tick();
      expect(delivery.review).toHaveBeenCalledTimes(2);
      expect(delivery.review.mock.calls[1]?.[0]).toMatchObject({
        diff: expect.stringContaining("+export const unread = 2;"),
      });
      expect(await statusOf(task.id)).toBe("factory-review");
      expect(await item(task.id)).toMatchObject({ approvedCommit: fixed, reviews: 2 });
      // The repair ran once, in the one run of the build.
      const done = await workflows.readScheduledState(build);
      expect(done?.snapshot).toMatchObject({ runId: record?.snapshot?.runId, status: "completed" });
      expect(done?.snapshot?.tasks.map((entry) => entry.state)).toEqual(["accepted", "accepted"]);
      problems();
    },
    STAGED_LINE_TEST_MS,
  );

  it(
    "starts and saves a second spec's build while another workflow's record is invalid",
    async () => {
      const line = await factoryLine();
      const { workflows, tick, item } = line;
      const first = await line.queue("Inbox alerts");
      const firstBuild = await line.open(first.id);
      // Approved and waiting for a person to merge: the Factory may take the next spec.
      await tick();
      await tick();
      const waiting = await item(first.id);
      expect(waiting).toMatchObject({ stage: "merge" });
      expect(waiting.note).toContain("Waiting for a person: Merge moves it to Deploying.");
      // The Factory writes that note on the build's workflow without waiting for it: once it is
      // on disk, nothing else changes the first record.
      await vi.waitFor(
        async () =>
          expect(
            (await line.savedRegistry())
              .find((entry) => entry.id === firstBuild)
              ?.snapshot?.delivery?.at(-1)?.note,
          ).toBe(waiting.note),
        { timeout: BUILD_WAIT_MS },
      );
      const reports: Parameters<Parameters<typeof workflows.subscribeRecordProblems>[0]>[] = [];
      const problems = workflows.subscribeRecordProblems((workflowId, problem) =>
        reports.push([workflowId, problem]),
      );
      const held = (workflows as unknown as { entries: WorkflowRecord[] }).entries.find(
        (entry) => entry.id === firstBuild,
      );
      if (!held) throw new Error("The first build is not in memory");
      const savedName = held.name;

      // The first record turns invalid in memory just as the second spec's build is started.
      const start = workflows.startScheduled.bind(workflows);
      const starting = vi.spyOn(workflows, "startScheduled").mockImplementationOnce((input) => {
        held.name = "x".repeat(200);
        return start(input);
      });
      const second = await line.queue("Dark mode");
      line.wait(20);
      await tick();
      expect(starting).toHaveBeenCalledOnce();
      const started = await item(second.id);
      expect(started).toMatchObject({ building: true });
      expect(started).not.toHaveProperty("note");
      expect(await line.statusOf(second.id)).toBe("factory-building");
      const secondBuild = started.workflowId ?? "";
      expect(secondBuild).not.toBe(firstBuild);

      // The second build is on disk; the first record is on disk and in memory as last saved.
      const written = await line.savedRegistry();
      expect(written.map((entry) => entry.id).sort()).toEqual([firstBuild, secondBuild].sort());
      expect(written.find((entry) => entry.id === firstBuild)?.name).toBe(savedName);
      expect(held.name).toBe(savedName);
      // Said once, with the workflow and the reason.
      expect(reports).toHaveLength(1);
      expect(reports[0]?.[0]).toBe(firstBuild);
      expect(reports[0]?.[1]?.issue).toContain("name");
      expect(workflows.recordProblems()).toEqual([reports[0]?.[1]]);

      // The running build's progress keeps being saved while that record is still reported.
      await line.completed(secondBuild);
      await vi.waitFor(
        async () =>
          expect(
            (await line.savedRegistry()).find((entry) => entry.id === secondBuild)?.snapshot
              ?.status,
          ).toBe("completed"),
        { timeout: BUILD_WAIT_MS },
      );
      expect(reports).toHaveLength(1);
      expect(await item(first.id)).toMatchObject({ ...waiting, workflowId: firstBuild });
      problems();
    },
    STAGED_LINE_TEST_MS,
  );
  it(
    "builds the next queued spec while one at its merge waits on a question, which takes no build's place",
    async () => {
      const line = await factoryLine();
      const { workflows, builds, tick, item } = line;
      const first = await line.queue("Inbox alerts");
      const firstBuild = await line.open(first.id);
      await tick();
      await tick();
      expect(await item(first.id)).toMatchObject({ stage: "merge" });
      // Its merge stopped and asked for a decision. The workflow is
      // live again, paused on the question, while the spec stays past Building.
      expect(await builds.stopped(firstBuild, "merge", "A check failed.")).toBe("asked");
      expect(await builds.state(firstBuild)).toBe("waiting");

      // Builds at once is 1, and nothing builds, reviews or repairs: the next spec is pulled.
      const second = await line.queue("Dark mode");
      line.wait(20);
      await tick();
      const started = await item(second.id);
      expect(started).toMatchObject({ building: true });
      expect(started).not.toHaveProperty("note");
      expect(await line.statusOf(second.id)).toBe("factory-building");
      const secondBuild = started.workflowId ?? "";
      expect((await workflows.readScheduledState(secondBuild))?.state).toBe("submitted");

      // That build takes the one place: a third spec waits for it, uncounted.
      line.hold();
      const third = await line.queue("Search");
      line.wait(20);
      await tick();
      expect(await line.statusOf(third.id)).toBe("factory-queued");
      line.release();
      await line.completed(secondBuild);
      await workflows.request({ action: "cancel", id: firstBuild });
    },
    STAGED_LINE_TEST_MS,
  );
});

describe("a spec's tokens from its chat to its review, end to end", () => {
  it(
    "counts the spec chat, the chat's worker, the build and the review once on the card, and by stage in the dialog",
    async () => {
      const dir = await fs.realpath(await fs.mkdtemp(join(tmpdir(), "c60-spec-usage-")));
      cleanups.push(() => fs.rm(dir, { recursive: true, force: true }));
      // A fixed clock, so retention never ages these turns out.
      const usage = new UsageStore(join(dir, "usage"), {
        now: () => Date.parse("2026-12-18T00:00:00.000Z"),
      });
      cleanups.push(async () => usage.close());
      const chats = new Map<string, string[]>();
      const line = await factoryLine({ usage, specChats: () => chats });
      const { plugins, identity } = line;
      const card = async (specId: string) =>
        (
          await plugins.invoke("factory", "tokens", { databaseEpoch: identity.databaseEpoch })
        ).specs.find((entry) => entry.specId === specId)?.totalTokens;
      const task = await line.queue("Inbox alerts");
      // Spent nothing yet: no total, so the card shows as it does today (REQ-1.5).
      expect(await card(task.specId)).toBeUndefined();

      // The spec's chat writes it, before the spec's first recorded move, and dispatches a worker
      // that records its turns under the chat's id, as a chat-dispatched worker does (REQ-2.1).
      const chatDirectory = join(dir, "chats", "chat-spec");
      chats.set(task.specId, [basename(chatDirectory)]);
      const firstMove = projectTaskStore(line.store).stageMoves(line.repo, task.id)[0]?.at ?? "";
      expect(Date.parse(firstMove)).toBeGreaterThan(Date.parse("2026-12-14T23:30:00.000Z"));
      recordTurn(usage, "2026-12-14T23:00:00.000Z", 100, {
        surface: "project-chat",
        conversationId: basename(chatDirectory),
      });
      const dispatched = dispatchOrigin({ chatDirectory } as ChatSession).usageAttribution;
      expect(dispatched).toEqual({ surface: "worker", conversationId: basename(chatDirectory) });
      // The run adds its own run and project ids, as Run.usageSpec does (REQ-2.2).
      recordTurn(usage, "2026-12-14T23:30:00.000Z", 20, {
        surface: "worker",
        ...dispatched,
        runId: "run-worker",
        projectId: createHash("sha256").update(line.repo).digest("hex").slice(0, 16),
      });
      // A total before any build (REQ-1.4).
      expect(await card(task.specId)).toBe(120);

      // The Factory builds it and opens its pull request; the build and its review spend tokens.
      const build = await line.open(task.id);
      expect(await line.statusOf(task.id)).toBe("factory-review");
      const moves = projectTaskStore(line.store).stageMoves(line.repo, task.id);
      const at = (status: string) => moves.find((move) => move.status === status)?.at ?? "";
      expect(at("factory-building")).not.toBe("");
      expect(at("factory-review")).not.toBe("");
      recordTurn(usage, at("factory-building"), 1_000, { surface: "workflow", workflowId: build });
      // The spec chat answers a question while it builds: counted where the spec was, in Building.
      recordTurn(usage, at("factory-building"), 5, {
        surface: "project-chat",
        conversationId: basename(chatDirectory),
      });
      recordTurn(usage, at("factory-review"), 40, {
        surface: "helper",
        helperKind: "factory-review",
        workflowId: build,
        // A turn that names both the build and the spec's chat counts once (REQ-1.3).
        conversationId: basename(chatDirectory),
      });

      // The card counts all three phases, each turn once.
      expect(await card(task.specId)).toBe(100 + 20 + 1_000 + 5 + 40);
      // The dialog shows them by the stage each turn started in, with the card's total (REQ-3.4).
      const dialog = await plugins.invoke("factory", "specTokens", {
        ...identity,
        taskId: task.id,
      });
      expect(dialog).toEqual({
        totalTokens: 1_165,
        stages: [
          { status: "spec", totalTokens: 120 },
          { status: "factory-building", totalTokens: 1_005 },
          { status: "factory-review", totalTokens: 40 },
        ],
      });
      expect(dialog.stages.map((stage) => projectTaskStatusName(stage.status))).toEqual([
        "Draft",
        "Active",
        "Review",
      ]);
      expect(dialog.stages.reduce((sum, stage) => sum + stage.totalTokens, 0)).toBe(
        await card(task.specId),
      );
    },
    STAGED_LINE_TEST_MS,
  );
});

describe("Factory loop", () => {
  it("ticks until stopped and survives a tick that fails", async () => {
    let ticks = 0;
    const { stop } = startFactoryLoop(async () => {
      ticks++;
      if (ticks === 1) throw new Error("No database");
    }, 1);
    await vi.waitFor(() => expect(ticks).toBeGreaterThan(2));
    stop();
    const seen = ticks;
    await new Promise((resolve) => setImmediate(resolve));
    expect(ticks).toBe(seen);
  });

  it("ticks at once when woken, one tick at a time, and once more for a wake during a tick", async () => {
    const ends: (() => void)[] = [];
    let ticks = 0;
    // An interval far beyond the test, so every tick here comes from a wake.
    const loop = startFactoryLoop(
      () =>
        new Promise<void>((resolve) => {
          ticks++;
          ends.push(resolve);
        }),
      3_600_000,
    );
    loop.wake();
    expect(ticks).toBe(1);
    // Woken twice during the running tick: one more tick runs after it, not two, and not now.
    loop.wake();
    loop.wake();
    expect(ticks).toBe(1);
    ends.shift()?.();
    await vi.waitFor(() => expect(ticks).toBe(2));
    ends.shift()?.();
    await new Promise((resolve) => setImmediate(resolve));
    expect(ticks).toBe(2);
    loop.stop();
    loop.wake();
    expect(ticks).toBe(2);
  });
});

describe("the state of a Factory build", () => {
  const stateOf = (record: unknown) =>
    factoryBuilds(
      { readScheduledState: async () => record } as never,
      () => null,
      {} as never,
    ).state("workflow-1");
  const question = { id: randomUUID(), text: "Workflow time limit of 45 minutes reached." };

  it("waits when its workflow needs input or was paused for a question", async () => {
    expect(await stateOf({ snapshot: { status: "needs_input" } })).toBe("waiting");
    expect(await stateOf({ snapshot: { status: "paused", decision: question } })).toBe("waiting");
  });

  it("runs while its workflow works or a person paused it, and ends as its workflow did", async () => {
    expect(await stateOf({ snapshot: { status: "running" } })).toBe("running");
    expect(await stateOf({ snapshot: { status: "paused" } })).toBe("running");
    expect(await stateOf({ snapshot: { status: "completed" } })).toBe("completed");
    expect(await stateOf({ state: "preparation_failed" })).toBe("failed");
    expect(await stateOf(undefined)).toBe("missing");
  });
});
