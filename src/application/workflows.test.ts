import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import type {
  OwnerAddress,
  WorkflowDraft,
  WorkflowList,
  WorkflowRead,
  WorkflowRecord,
  WorkflowSnapshot,
} from "../bridge/index.js";
import { type CoreDeps, defaultDeps, WorkflowEngine } from "../core/index.js";
import { type EscalationDelivery, EscalationRouter } from "./escalation-router.js";
import { HostMailbox } from "./host-mailbox.js";
import { Mailbox } from "./mailbox.js";
import {
  DesktopWorkflows,
  WORKFLOW_FREE_BYTES,
  type WorkflowProviderPorts,
  type WorkflowRecordProblem,
} from "./workflows.js";

/**
 * A workflow run starts agents and works with real Git, so waits on its progress get a named
 * budget rather than the 1 s default, which shuffled burn-in runs can exceed.
 */
const RUN_WAIT_MS = 4_000;
const waitFor = <T>(callback: () => T | Promise<T>, timeout = RUN_WAIT_MS) =>
  vi.waitFor(callback, timeout);
const roots: string[] = [];
const services: DesktopWorkflows[] = [];
afterEach(async () => {
  await Promise.all(services.splice(0).map((service) => service.close()));
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();
const task = {
  name: "Repair",
  instructions: "Fix the code",
  verify: "Exercise the API",
  checks: ["npm test"],
};

type AgentSessionLike = Awaited<ReturnType<CoreDeps["agents"]["start"]>>;
type UpdateListener = Parameters<AgentSessionLike["onUpdate"]>[0];
type PermissionHandler = Parameters<AgentSessionLike["onPermission"]>[0];

const fixtureChat = { kind: "chat" as const, chatId: "chat-1" };
const OWNER = "chat:chat-1" as const;
const fixtureProject = randomUUID();

async function fixture(options?: { failStart?: boolean }) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "c60-workflow-unit-")));
  roots.push(root);
  const repo = join(root, "repo");
  await mkdir(repo);
  git(repo, "init", "-q");
  // Git for Windows converts line endings by default; this fixture asserts exact bytes.
  git(repo, "config", "core.autocrlf", "false");
  await writeFile(join(repo, "file.txt"), "original\n");
  git(repo, "add", ".");
  git(
    repo,
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=fixture@example.invalid",
    "commit",
    "-qm",
    "base",
  );
  await writeFile(join(repo, "file.txt"), "staged\n");
  git(repo, "add", ".");
  await writeFile(join(repo, "file.txt"), "saved\n");
  await writeFile(join(repo, "new.txt"), "untracked\n");

  let failStart = options?.failStart ?? false;
  let releaseWorker: (() => void) | undefined;
  let workerPrompts = 0;
  /** Whether a task told to ask first has asked its question. */
  let asked = false;
  /** The waiting workers by task name, for tests that let them finish in a chosen order. */
  const releases = new Map<string, () => void>();
  const startedSpecs: { name: string; cwd: string }[] = [];
  const coordinatorPoints: string[] = [];
  const startAgent = vi.fn(async (spec: Parameters<CoreDeps["agents"]["start"]>[0]) => {
    startedSpecs.push({ name: spec.name, cwd: spec.cwd });
    if (failStart) throw new Error("provider unavailable");
    const listeners = new Set<UpdateListener>();
    let permHandler: PermissionHandler | undefined;
    let resolveExit: () => void = () => {};
    let cancelled = false;
    const exited = new Promise<void>((resolve) => {
      resolveExit = resolve;
    });
    const session: AgentSessionLike = {
      sessionId: randomUUID(),
      pid: 12345,
      exited,
      onUpdate(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      onPermission(fn) {
        permHandler = fn;
      },
      async prompt(text) {
        const emit = (u: Parameters<UpdateListener>[0]) => {
          for (const listener of listeners) listener(u);
        };
        if (text.startsWith("Implement") && text.includes("ask-first") && !asked) {
          asked = true;
          emit({
            type: "message",
            text: JSON.stringify({ kind: "question", question: "Which export format?" }),
          });
          return "end_turn";
        }
        if (text.startsWith("Implement")) {
          emit({
            type: "toolCall",
            toolCallId: "t1",
            title: "Edit file",
            kind: "edit",
            status: "completed",
          });
          await new Promise<void>((resolve) => {
            releaseWorker = resolve;
            releases.set(/"name":"([^"]+)"/.exec(text)?.[1] ?? "", resolve);
            workerPrompts++;
          });
          if (cancelled) return "cancelled";
          if (permHandler) {
            await permHandler(
              {
                toolCallId: "p1",
                title: "Write file",
                kind: "edit",
                options: [{ optionId: "opt-allow", name: "Allow", kind: "allow_once" }],
              },
              new AbortController().signal,
            );
          }
          await writeFile(join(spec.cwd, "file.txt"), "updated\n");
          emit({
            type: "message",
            text: JSON.stringify({ kind: "result", summary: "Implemented" }),
          });
          return "end_turn";
        }
        if (text.startsWith("You coordinate a workflow")) {
          coordinatorPoints.push(/"point":"(\w+)"/.exec(text)?.[1] ?? "");
          emit({
            type: "message",
            text: JSON.stringify(
              text.includes('"point":"stage_barrier"')
                ? { kind: "stage", decision: "pass" }
                : { kind: "briefing", briefings: [] },
            ),
          });
          return "end_turn";
        }
        emit({
          type: "message",
          text: JSON.stringify({
            kind: "verdict",
            decision: "accept",
            reason: "Verified",
            checks: [{ command: "npm test", passed: true, evidence: "ok" }],
          }),
        });
        return "end_turn";
      },
      async cancel() {
        cancelled = true;
        releaseWorker?.();
      },
      async stop() {
        cancelled = true;
        releaseWorker?.();
        resolveExit();
      },
      stderrTail: () => "",
    };
    return session;
  });

  const base = defaultDeps();
  const deps: CoreDeps = { ...base, agents: { start: startAgent } };
  const env = { XDG_STATE_HOME: join(root, "state") };
  let providerReady = true;
  const providers: WorkflowProviderPorts = {
    list: () => ({
      providers: [
        { id: "codex", name: "Codex", ready: providerReady },
        { id: "claude", name: "Claude", ready: providerReady },
      ],
      defaultProvider: providerReady ? "codex" : null,
    }),
    resolve: (providerId, cwd) => {
      const target = providerId || "codex";
      if (!providerReady || target === "missing")
        throw new Error(`Provider '${target}' is not verified.`);
      return { name: target, command: [target], cwd };
    },
  };
  const open = (freeBytes?: ConstructorParameters<typeof DesktopWorkflows>[4]) => {
    const service = new DesktopWorkflows(env, deps, providers, undefined, freeBytes);
    services.push(service);
    return service;
  };
  const service = open();
  // The page's first list loads the registry, which takes its lock.
  await service.request({ action: "list" });
  const draft: WorkflowDraft = {
    name: "Repair workflow",
    provider: "claude",
    tasks: [task],
    repairs: 2,
    retries: 2,
    autoApprove: true,
  };
  // A chat saves a draft in its project and starts it: the way a person's Workflow starts now.
  const save = (override?: Partial<WorkflowDraft>, on = service) =>
    on.saveDraft(repo, { definition: { ...draft, ...override } }, fixtureChat);
  const start = async (override?: Partial<WorkflowDraft>, on = service) => {
    const saved = await save(override, on);
    return on.startDraft(
      repo,
      saved.id,
      saved.revision,
      {
        ...fixtureChat,
        projectId: fixtureProject,
      },
      OWNER,
    );
  };
  return {
    service,
    repo,
    root,
    startAgent,
    startedSpecs,
    coordinatorPoints,
    draft,
    save,
    start,
    open,
    workerPrompts: () => workerPrompts,
    release: () => releaseWorker?.(),
    releaseTask: (name: string) => releases.get(name)?.(),
    setFailStart: (v: boolean) => {
      failStart = v;
    },
    setProviderReady: (v: boolean) => {
      providerReady = v;
    },
  };
}

it("streams events, completes with accepted diff, supports pause/resume, and cancels without deleting worktrees", async () => {
  const f = await fixture();
  const record = await f.start();
  await waitFor(() => expect(f.startAgent).toHaveBeenCalledTimes(1));
  await f.service.request({ action: "message", id: record.id, message: "More tests" });
  const events = (await f.service.request({
    action: "events",
    id: record.id,
    after: 0,
  })) as { events: { kind: string }[] };
  expect(events.events.length).toBeGreaterThan(0);

  const paused = (await f.service.request({ action: "pause", id: record.id })) as WorkflowRecord;
  expect(paused.snapshot?.status).toBe("paused");
  const resumed = (await f.service.request({ action: "resume", id: record.id })) as WorkflowRecord;
  expect(resumed.snapshot?.status).toBe("running");

  await waitFor(() => expect(f.workerPrompts()).toBe(2));
  f.release();
  await waitFor(async () => {
    const read = (await f.service.request({ action: "read", id: record.id })) as WorkflowRead;
    expect(read.record.snapshot?.status).toBe("completed");
  });
  const diff = (await f.service.request({ action: "diff", id: record.id, offset: 0 })) as {
    content: string;
    nextOffset: number | null;
  };
  expect(Buffer.from(diff.content, "base64").toString("utf8")).toContain("+updated");
  expect(diff.nextOffset).toBeNull();
  expect(await readFile(join(record.worktree, "file.txt"), "utf8")).toBe("updated\n");
});

/** A staged run makes a lane worktree, two merges and two coordinator turns with real Git. */
const STAGED_RUN_WAIT_MS = 4_000;
it("runs a plan with stages in a lane worktree and merges it into the workflow's branch", async () => {
  const f = await fixture();
  const staged = {
    ...f.draft.tasks[0],
    id: "T1",
    stage: 1,
    lane: "Lane A",
  } as WorkflowDraft["tasks"][number];
  const record = await f.start({ tasks: [staged] });
  expect(record.snapshot?.tasks[0]).toMatchObject({ id: "T1", stage: 1, lane: "Lane A" });
  await waitFor(() => expect(f.workerPrompts()).toBe(1));
  // The coordinator works in the workflow's own checkout; the worker is in the lane's worktree.
  expect(f.startedSpecs[0]?.cwd).toBe(record.worktree);
  const lane = f.startedSpecs[1]?.cwd ?? "";
  expect(lane).not.toBe(record.worktree);
  // Agents work from committed files only.
  expect(await readFile(join(lane, "file.txt"), "utf8")).toBe("original\n");
  f.release();
  await waitFor(async () => {
    const read = (await f.service.request({ action: "read", id: record.id })) as WorkflowRead;
    expect(read.record.snapshot?.status).toBe("completed");
  }, STAGED_RUN_WAIT_MS);
  expect(f.coordinatorPoints).toEqual(["stage_start", "stage_barrier"]);
  expect(await readFile(join(record.worktree, "file.txt"), "utf8")).toBe("updated\n");
  expect(await readFile(join(f.repo, "file.txt"), "utf8")).toBe("saved\n");
  await waitFor(() =>
    expect(git(f.repo, "branch", "--format=%(refname:short)")).not.toContain("-lane-"),
  );
});

it("keeps a workflow's coordinator, worker and verifier turns in the engine, never the mailbox (REQ-1.8)", async () => {
  const posts = [
    vi.spyOn(Mailbox.prototype, "post"),
    vi.spyOn(Mailbox.prototype, "kick"),
    vi.spyOn(HostMailbox.prototype, "post"),
  ];
  const f = await fixture();
  const staged = {
    ...f.draft.tasks[0],
    id: "T1",
    stage: 1,
    lane: "Lane A",
  } as WorkflowDraft["tasks"][number];
  const record = await f.start({ tasks: [staged] });
  await waitFor(() => expect(f.workerPrompts()).toBe(1));
  f.release();
  await waitFor(async () => {
    const read = (await f.service.request({ action: "read", id: record.id })) as WorkflowRead;
    expect(read.record.snapshot?.status).toBe("completed");
    // The verifier's verdict accepted the worker's task.
    expect(read.record.snapshot?.tasks[0]?.state).toBe("accepted");
  }, STAGED_RUN_WAIT_MS);
  // The coordinator's turns, the worker's and the verifier's all went to the engine's sessions.
  expect(f.coordinatorPoints).toEqual(["stage_start", "stage_barrier"]);
  expect(f.startedSpecs.length).toBeGreaterThanOrEqual(2);
  for (const spy of posts) expect(spy).not.toHaveBeenCalled();
  // And the code that runs workflows has no way into the mailbox or its routes.
  const sources = [
    new URL("./workflows.ts", import.meta.url),
    new URL("../core/workflow-engine.ts", import.meta.url),
    new URL("../core/workflow-machine.ts", import.meta.url),
  ].map((url) => readFileSync(url, "utf8"));
  for (const source of sources)
    expect(source).not.toMatch(/mailbox|postAutomatic|mail-routes|\/mail\//);
  for (const spy of posts) spy.mockRestore();
});

it("runs the verifier on its own provider and refuses a role's provider that is not ready", async () => {
  const f = await fixture();
  await expect(f.save({ agents: { verifier: "missing" } })).rejects.toThrow(
    "Provider 'missing' is not verified.",
  );
  expect(f.startAgent).not.toHaveBeenCalled();
  // A saved draft keeps only what applies: a plan without stages has no coordinator and no
  // limit, and a role on the workflow's own provider is the default.
  const saved = await f.save({
    agents: { verifier: "claude", coordinator: "codex" },
    coordinator: false,
    maxParallel: 2,
  });
  expect(saved.definition).not.toHaveProperty("agents");
  expect(saved.definition).not.toHaveProperty("coordinator");
  expect(saved.definition).not.toHaveProperty("maxParallel");

  const record = await f.start({ agents: { verifier: "codex" } });
  expect(record.definition.agents).toEqual({ verifier: "codex" });
  await waitFor(() => expect(f.workerPrompts()).toBe(1));
  f.release();
  await waitFor(async () => {
    const read = (await f.service.request({ action: "read", id: record.id })) as WorkflowRead;
    expect(read.record.snapshot?.status).toBe("completed");
  });
  expect(f.startedSpecs.map((spec) => spec.name)).toEqual(["claude", "codex"]);
});

it("runs a plan with stages without a coordinator when it is turned off", async () => {
  const f = await fixture();
  const staged = { ...f.draft.tasks[0], id: "T1", stage: 1, lane: "Lane A" };
  const record = await f.start({
    tasks: [staged as WorkflowDraft["tasks"][number]],
    coordinator: false,
    agents: { coordinator: "codex" },
    maxParallel: 1,
  });
  // A coordinator that is off has no provider; the limit is kept.
  expect(record.definition).toMatchObject({ coordinator: false, maxParallel: 1 });
  expect(record.definition).not.toHaveProperty("agents");
  await waitFor(() => expect(f.workerPrompts()).toBe(1));
  f.release();
  await waitFor(async () => {
    const read = (await f.service.request({ action: "read", id: record.id })) as WorkflowRead;
    expect(read.record.snapshot?.status).toBe("completed");
  }, STAGED_RUN_WAIT_MS);
  // The coordinator defaults applied: no briefing and no check of the stage.
  expect(f.coordinatorPoints).toEqual([]);
  expect(f.startedSpecs.some((spec) => spec.cwd === record.worktree)).toBe(false);
  expect(await readFile(join(record.worktree, "file.txt"), "utf8")).toBe("updated\n");
});

it("starts the coordinator of a plan with stages on its own provider", async () => {
  const f = await fixture();
  const staged = { ...f.draft.tasks[0], id: "T1", stage: 1, lane: "Lane A" };
  const record = await f.start({
    tasks: [staged as WorkflowDraft["tasks"][number]],
    agents: { coordinator: "codex" },
    maxParallel: 4,
  });
  // The limit itself is the default, so it is not saved.
  expect(record.definition.agents).toEqual({ coordinator: "codex" });
  expect(record.definition).not.toHaveProperty("maxParallel");
  await waitFor(() => expect(f.workerPrompts()).toBe(1));
  f.release();
  await waitFor(async () => {
    const read = (await f.service.request({ action: "read", id: record.id })) as WorkflowRead;
    expect(read.record.snapshot?.status).toBe("completed");
  }, STAGED_RUN_WAIT_MS);
  expect(f.coordinatorPoints).toEqual(["stage_start", "stage_barrier"]);
  for (const spec of f.startedSpecs)
    expect(spec.name).toBe(spec.cwd === record.worktree ? "codex" : "claude");
});

it("follows the tasks of one stage when they are accepted out of plan order", async () => {
  const f = await fixture();
  const base = f.draft.tasks[0] as WorkflowDraft["tasks"][number];
  const tasks = [
    { ...base, name: "First", id: "T1", stage: 1, lane: "Lane A" },
    { ...base, name: "Second", id: "T2", stage: 1, lane: "Lane B" },
  ];
  const record = await f.start({ tasks });
  await waitFor(() => expect(f.workerPrompts()).toBe(2), STAGED_RUN_WAIT_MS);
  const states = async () => {
    const read = (await f.service.request({ action: "read", id: record.id })) as WorkflowRead;
    return read.record.snapshot?.tasks.map((task) => task.state);
  };
  f.releaseTask("Second");
  await waitFor(
    async () => expect(await states()).toEqual(["implementing", "accepted"]),
    STAGED_RUN_WAIT_MS,
  );
  f.releaseTask("First");
  await waitFor(async () => {
    const read = (await f.service.request({ action: "read", id: record.id })) as WorkflowRead;
    expect(read.record.snapshot).toMatchObject({
      status: "completed",
      accepted: [{ name: "Second" }, { name: "First" }],
    });
  }, STAGED_RUN_WAIT_MS);
});

it("reports a run whose state it refuses, once, and says the record no longer follows it", async () => {
  const f = await fixture();
  const record = await f.start();
  await waitFor(() => expect(f.startAgent).toHaveBeenCalledTimes(1));
  expect(await f.service.readScheduledHealth(record.id)).toMatchObject({ outOfSync: false });
  const engine = (f.service as unknown as { engine: { status(id: string): WorkflowSnapshot } })
    .engine;
  const real = engine.status.bind(engine);
  // A state the record cannot hold: an active task that is none of the workflow's tasks.
  const status = vi
    .spyOn(engine, "status")
    .mockImplementation((id) => ({ ...real(id), activeTaskIndex: 99 }));
  const warned = vi.spyOn(process, "emitWarning").mockImplementation(() => undefined);
  try {
    expect(await f.service.readScheduledHealth(record.id)).toMatchObject({ outOfSync: true });
    expect(await f.service.readScheduledHealth(record.id)).toMatchObject({ outOfSync: true });
    const reports = warned.mock.calls.filter(([message]) =>
      String(message).includes("no longer follows its run"),
    );
    expect(reports).toHaveLength(1);
    expect(String(reports[0]?.[0])).toContain(record.id);
    // The next state it can take puts the record back in step.
    status.mockRestore();
    expect(await f.service.readScheduledHealth(record.id)).toMatchObject({ outOfSync: false });
    expect(await f.service.readScheduledHealth("missing")).toBeNull();
  } finally {
    status.mockRestore();
    warned.mockRestore();
  }
  await f.service.request({ action: "cancel", id: record.id });
});

it("lists available providers and cancels running workflows cleanly", async () => {
  const f = await fixture();
  const list = (await f.service.request({ action: "list" })) as WorkflowList;
  expect(list.defaultProvider).toBe("codex");
  expect(list.providers.map((p) => p.id)).toEqual(["codex", "claude"]);
  const record = await f.start();
  await waitFor(() => expect(f.startAgent).toHaveBeenCalledTimes(1));
  const cancelled = (await f.service.request({
    action: "cancel",
    id: record.id,
  })) as WorkflowRecord;
  expect(cancelled.snapshot?.status).toBe("cancelled");
  expect(await readFile(join(record.worktree, "file.txt"), "utf8")).toBe("original\n");
});

it("retains accepted records across close and refuses redirected worktree identities", async () => {
  const f = await fixture();
  const record = await f.start();
  await waitFor(() => expect(f.startAgent).toHaveBeenCalledTimes(1));
  await f.service.request({ action: "cancel", id: record.id });
  await f.service.close();
  services.splice(services.indexOf(f.service), 1);
  const reopened = f.open();
  expect(((await reopened.request({ action: "list" })) as WorkflowList).entries[0]?.id).toBe(
    record.id,
  );
  // Keep the old inode allocated while modeling directory replacement.
  await rename(record.worktree, `${record.worktree}.original`);
  await mkdir(record.worktree);
  const read = (await reopened.request({ action: "read", id: record.id })) as WorkflowRead;
  expect(read.error).toContain("identity");
  await expect(reopened.request({ action: "cancel", id: record.id })).rejects.toThrow("identity");
});

it("rejects unknown workflow reads and the removed wizard's requests", async () => {
  const f = await fixture();
  await expect(f.service.request({ action: "read", id: randomUUID() })).rejects.toThrow("Unknown");
  await expect(f.service.request({ action: "start", cwd: f.repo })).rejects.toThrow();
  await expect(
    f.service.request({ action: "pickRepository", formId: randomUUID() }),
  ).rejects.toThrow();
  expect(f.startAgent).not.toHaveBeenCalled();
});

it("refuses a second registry writer without displacing the current owner", async () => {
  const f = await fixture();
  const other = f.open();
  await expect(other.request({ action: "list" })).rejects.toThrow("already running");
  expect(((await f.service.request({ action: "list" })) as WorkflowList).entries).toEqual([]);
  expect(f.startAgent).not.toHaveBeenCalled();
});

it("preserves damaged registry evidence on reopen without launching agents", async () => {
  const f = await fixture();
  await f.service.close();
  services.splice(services.indexOf(f.service), 1);
  const path = join(f.service.root, "registry.json");
  await writeFile(path, "damaged evidence", { mode: 0o600 });
  const reopened = f.open();
  await expect(reopened.request({ action: "list" })).rejects.toThrow();
  expect(await readFile(path, "utf8")).toBe("damaged evidence");
  expect(f.startAgent).not.toHaveBeenCalled();
});

it("refuses an outside registry replacement before worktree preparation or dispatch", async () => {
  const f = await fixture();
  const draft = await f.save();
  const path = join(f.service.root, "registry.json");
  await writeFile(path, "outside replacement", { mode: 0o600 });
  await expect(
    f.service.startDraft(
      f.repo,
      draft.id,
      draft.revision,
      {
        ...fixtureChat,
        projectId: fixtureProject,
      },
      OWNER,
    ),
  ).rejects.toThrow("already exists");
  expect(f.startAgent).not.toHaveBeenCalled();
  expect(git(f.repo, "worktree", "list", "--porcelain")).not.toContain(
    "branch refs/heads/code60/workflow-",
  );
  expect(await readFile(path, "utf8")).toBe("outside replacement");
});

it("auto-resumes unfinished workflows on reconcileOnStartup without creating workflows/ on fresh installs (#367)", async () => {
  const freshRoot = await realpath(await mkdtemp(join(tmpdir(), "c60-workflow-fresh-")));
  roots.push(freshRoot);
  const freshEnv = { XDG_STATE_HOME: join(freshRoot, "state") };
  const freshService = new DesktopWorkflows(freshEnv, defaultDeps(), {
    list: () => ({ providers: [], defaultProvider: null }),
    resolve: () => ({ name: "x", command: ["x"], cwd: freshRoot }),
  });
  services.push(freshService);
  await freshService.reconcileOnStartup();
  await expect(readdir(join(freshRoot, "state/code60/workflows"))).rejects.toMatchObject({
    code: "ENOENT",
  });

  // Now persist an active workflow, restart DesktopWorkflows, and verify startup auto-resume.
  const f = await fixture();
  const started = await f.start();
  await waitFor(() => expect(f.workerPrompts()).toBe(1));
  await f.service.close();

  const restarted = f.open();
  await restarted.reconcileOnStartup();
  await waitFor(() => expect(f.workerPrompts()).toBe(2));
  f.release();
  await waitFor(async () => {
    const raw = JSON.parse(await readFile(join(restarted.root, "registry.json"), "utf8")) as {
      entries: WorkflowRecord[];
    };
    expect(raw.entries.find((entry) => entry.id === started.id)?.snapshot?.status).toBe(
      "completed",
    );
  });
}, 15_000);

it("sends a start the last process left unconfirmed again at startup, and finds the same run", async () => {
  const f = await fixture();
  const started = await f.start();
  await waitFor(() => expect(f.workerPrompts()).toBe(1));
  await f.service.close();
  // As the registry is when the process died between the dispatch and its answer.
  const path = join(f.service.root, "registry.json");
  const registry = JSON.parse(await readFile(path, "utf8")) as { entries: WorkflowRecord[] };
  for (const entry of registry.entries) {
    delete entry.snapshot;
    entry.state = "uncertain";
  }
  await writeFile(path, JSON.stringify(registry));

  const restarted = f.open();
  await restarted.reconcileOnStartup();
  const read = (await restarted.request({ action: "read", id: started.id })) as {
    record: WorkflowRecord;
  };
  expect(read.record.state).toBe("submitted");
  expect(read.record.snapshot?.runId).toBe(started.snapshot?.runId);
  f.release();
  await waitFor(async () =>
    expect(
      ((await restarted.request({ action: "read", id: started.id })) as { record: WorkflowRecord })
        .record.snapshot?.status,
    ).toBe("completed"),
  );
});

it("never starts a Factory build after losing its saved check policy", async () => {
  const f = await fixture();
  const start = vi
    .spyOn(WorkflowEngine.prototype, "start")
    .mockRejectedValueOnce(new Error("Interrupted before dispatch"));
  try {
    const input = {
      ...scheduledStart(f.repo, git(f.repo, "branch", "--show-current")),
      origin: {
        kind: "factory" as const,
        taskId: randomUUID(),
        specId: randomUUID(),
        specRevision: 1,
      },
    };
    await expect(
      f.service.startScheduled({ ...input, trustedChecks: ["npm run check"] }),
    ).rejects.toThrow("unconfirmed");
    await f.service.close();
    const path = join(f.service.root, "registry.json");
    const registry = JSON.parse(await readFile(path, "utf8"));
    expect(registry.entries[0].pendingChecks).toEqual(["npm run check"]);
    delete registry.entries[0].pendingChecks;
    await writeFile(path, JSON.stringify(registry));
    const restarted = f.open();
    await restarted.reconcileOnStartup();
    expect(start).toHaveBeenCalledOnce();
    expect(f.workerPrompts()).toBe(0);
  } finally {
    start.mockRestore();
  }
});

it("retains the trusted check across a restart before the first engine save", async () => {
  const f = await fixture();
  const start = vi
    .spyOn(WorkflowEngine.prototype, "start")
    .mockRejectedValueOnce(new Error("Interrupted before dispatch"));
  try {
    const input = scheduledStart(f.repo, git(f.repo, "branch", "--show-current"));
    const trustedChecks = ["npm run check"];
    await expect(
      f.service.startScheduled({ ...input, trustedChecks, trustedPrepare: "npm ci" }),
    ).rejects.toThrow("unconfirmed");
    await f.service.close();
    const saved = JSON.parse(await readFile(join(f.service.root, "registry.json"), "utf8"));
    expect(saved.entries[0].pendingPrepare).toBe("npm ci");
    const restarted = f.open();
    await restarted.reconcileOnStartup();
    expect(start).toHaveBeenCalledTimes(2);
    expect(start.mock.calls[1]?.[1]?.trustedChecks).toEqual(trustedChecks);
    // The saved setup command is kept with it, and is not part of the public record either.
    expect(start.mock.calls[1]?.[1]?.trustedPrepare).toBe("npm ci");
    expect(start.mock.calls[1]?.[0].idempotencyKey).toBe(start.mock.calls[0]?.[0].idempotencyKey);
    const result = (await restarted.request({
      action: "read",
      id: input.workflowId,
    })) as WorkflowRead;
    expect(result.record).not.toHaveProperty("trustedChecks");
    expect(result.record).not.toHaveProperty("pendingPrepare");
  } finally {
    start.mockRestore();
  }
});

it("refuses a start on a disk that is nearly full, before any record or worktree exists", async () => {
  const f = await fixture();
  await f.service.close();
  let free: bigint | undefined = WORKFLOW_FREE_BYTES - 1n;
  const service = f.open(async () => free);
  const ask = () => f.start(undefined, service);
  await expect(ask()).rejects.toThrow(
    "Less than 2 GB of disk space is free where this workflow would work.",
  );
  expect(f.startAgent).not.toHaveBeenCalled();
  expect(git(f.repo, "worktree", "list", "--porcelain")).not.toContain("code60/workflow-");
  // A disk that cannot say how full it is does not block the start.
  free = undefined;
  expect((await ask()).state).toBe("submitted");
});

async function secondRepository(root: string) {
  const repo = join(root, "second");
  await mkdir(repo);
  git(repo, "init", "-q");
  await writeFile(join(repo, "file.txt"), "original\n");
  git(repo, "add", ".");
  git(
    repo,
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=fixture@example.invalid",
    "commit",
    "-qm",
    "base",
  );
  return { repo, baseBranch: git(repo, "branch", "--show-current") };
}

/** The live records the service holds, for tests that put an invalid change in memory. */
const liveRecords = (service: DesktopWorkflows) =>
  (service as unknown as { entries: WorkflowRecord[] }).entries;
const savedRegistry = async (service: DesktopWorkflows) =>
  (
    JSON.parse(await readFile(join(service.root, "registry.json"), "utf8")) as {
      entries: WorkflowRecord[];
    }
  ).entries;
const scheduledStart = (repository: string, baseBranch: string) => ({
  workflowId: randomUUID(),
  name: "Second workflow",
  repository,
  baseBranch,
  provider: "claude",
  tasks: [task],
  repairs: 1,
  retries: 1,
  autoApprove: true,
  origin: {
    kind: "scheduled" as const,
    automationId: randomUUID(),
    automationName: "Nightly",
    executionId: randomUUID(),
    scheduledFor: null,
  },
});

it("saves every other workflow when one record is invalid, restores it and reports it once", async () => {
  const f = await fixture();
  const first = await f.start();
  await vi.waitFor(() => expect(f.workerPrompts()).toBe(1));
  // The run has told the record all it will until its worker is released (its tool call is the
  // last event), and a read has saved that, so no later save of this record clears the problem.
  const live = () => liveRecords(f.service).find((entry) => entry.id === first.id);
  await vi.waitFor(async () => {
    const { events } = (await f.service.request({ action: "events", id: first.id, after: 0 })) as {
      events: { kind: string }[];
    };
    expect(events.at(-1)?.kind).toBe("tool");
    await f.service.request({ action: "read", id: first.id });
    expect(live()?.snapshot?.eventCursor).toBe(events.length);
  });
  const reports: [string, WorkflowRecordProblem | null][] = [];
  f.service.subscribeRecordProblems((workflowId, problem) => reports.push([workflowId, problem]));
  const held = liveRecords(f.service).find((entry) => entry.id === first.id);
  if (!held) throw new Error("The started workflow is not in memory");
  const savedName = held.name;
  held.name = "x".repeat(200);

  // The invalid record does not stop another workflow from starting and saving.
  const other = await secondRepository(f.root);
  const second = await f.service.startScheduled(scheduledStart(other.repo, other.baseBranch));
  expect(second.state).toBe("submitted");
  const written = await savedRegistry(f.service);
  expect(written.map((entry) => entry.id).sort()).toEqual([first.id, second.id].sort());
  expect(written.find((entry) => entry.id === first.id)?.name).toBe(savedName);
  expect(written.find((entry) => entry.id === second.id)?.state).toBe("submitted");

  // The failed change is undone in memory, and said once with the workflow and the reason.
  expect(held.name).toBe(savedName);
  expect(reports).toHaveLength(1);
  expect(reports[0]?.[0]).toBe(first.id);
  expect(reports[0]?.[1]?.issue).toContain("name");
  expect(f.service.recordProblems()).toEqual([reports[0]?.[1]]);

  // Changing that record itself fails for its caller, with the note on the workflow.
  // Applied with the fresh snapshot, so no save in between can undo it first.
  const internals = f.service as unknown as {
    snapshot(record: WorkflowRecord, raw: unknown): void;
  };
  const apply = internals.snapshot.bind(f.service);
  const invalidOnSnapshot = vi.spyOn(internals, "snapshot").mockImplementation((record, raw) => {
    apply(record, raw);
    if (record.id === first.id) record.name = "y".repeat(200);
  });
  const refused = (await f.service.request({ action: "read", id: first.id })) as WorkflowRead;
  expect(refused.error).toContain("This workflow's record could not be saved: name");
  expect(refused.note).toContain("This workflow's record could not be saved: name");
  expect(refused.record.name).toBe(savedName);
  expect(reports).toHaveLength(1);
  invalidOnSnapshot.mockRestore();

  // The next good save of the record clears the report. The run has nothing more to tell it, so a
  // valid change of its own gives it a new version to save.
  held.name = `${savedName} again`;
  const read = (await f.service.request({ action: "read", id: first.id })) as WorkflowRead;
  expect(read.error).toBeUndefined();
  // The read that saves the record still says what happened; the next one no longer does.
  expect(read.note).toContain("This workflow's record could not be saved: name");
  const later = (await f.service.request({ action: "read", id: first.id })) as WorkflowRead;
  expect(later.note).toBeUndefined();
  expect(reports).toEqual([reports[0], [first.id, null]]);
  expect(f.service.recordProblems()).toEqual([]);
});

it("still throws when the registry cannot be written", async () => {
  const f = await fixture();
  const record = await f.start();
  await vi.waitFor(() => expect(f.workerPrompts()).toBe(1));
  const reports: unknown[] = [];
  f.service.subscribeRecordProblems((...report) => reports.push(report));
  // The registry no longer holds what this service believes it last wrote, so writes are refused.
  // Fixed in place, because a save already under way would otherwise put its own copy back.
  Object.defineProperty(f.service, "previous", {
    get: () => ({ format: 2, entries: [] }),
    set: () => {},
  });
  await expect(f.service.request({ action: "cancel", id: record.id })).rejects.toThrow(
    "Private state changed outside its owner",
  );
  expect(reports).toEqual([]);
});

it("loads a registry from before repair tasks had an id and lane, and flags the record it cannot read", async () => {
  const f = await fixture();
  const started = await f.start();
  await vi.waitFor(() => expect(f.startAgent).toHaveBeenCalledTimes(1));
  await f.service.request({ action: "cancel", id: started.id });
  await f.service.close();
  services.splice(services.indexOf(f.service), 1);
  const [saved] = await savedRegistry(f.service);
  if (!saved) throw new Error("The started workflow was not saved");
  // The shape saved on 2026-12-15: a staged plan whose last task has a stage and nothing else.
  const repair = { ...task, name: "Repair review findings", stage: 4 };
  const older = {
    ...saved,
    definition: {
      ...saved.definition,
      tasks: [
        { ...task, name: "One", id: "T1", stage: 1, lane: "Lane A" },
        { ...task, name: "Two", id: "T2", stage: 2, lane: "Lane A" },
        { ...task, name: "Three", id: "T3", stage: 3, lane: "Lane A" },
        repair,
      ],
    },
  };
  const broken = { ...saved, id: randomUUID(), key: randomUUID(), baseline: "not a commit" };
  const other = { ...saved, id: randomUUID(), key: randomUUID(), name: "Another workflow" };
  await writeFile(
    join(f.service.root, "registry.json"),
    JSON.stringify({ format: 2, entries: [older, broken, other] }),
    { mode: 0o600 },
  );

  const reopened = f.open();
  const reports: [string, WorkflowRecordProblem | null][] = [];
  reopened.subscribeRecordProblems((...report) => reports.push(report));
  const listed = ((await reopened.request({ action: "list" })) as WorkflowList).entries;
  expect(listed.map((entry) => entry.id)).toEqual([older.id, other.id]);
  expect(listed[0]?.definition.tasks).toEqual([
    ...older.definition.tasks.slice(0, 3),
    { ...repair, id: "R1", lane: "Lane A" },
  ]);

  // The record that still fails is reported once, like one that could not be saved.
  await reopened.request({ action: "list" });
  expect(reports).toHaveLength(1);
  expect(reports[0]?.[0]).toBe(broken.id);
  expect(reports[0]?.[1]?.issue).toMatch(/^the saved record cannot be read \(baseline: /);
  expect(reopened.recordProblems()).toEqual([reports[0]?.[1]]);
  expect(reopened.workflowName(broken.id)).toBe(saved.name);
  await expect(reopened.request({ action: "read", id: broken.id })).rejects.toThrow(
    "This workflow's record cannot be read: baseline",
  );
  expect(f.startAgent).toHaveBeenCalledTimes(1);

  // The next save writes the completed record and leaves the unreadable one as it was found.
  await (reopened as unknown as { save(): Promise<void> }).save();
  const written = await savedRegistry(reopened);
  expect(written.map((entry) => entry.id)).toEqual([older.id, broken.id, other.id]);
  expect(written[0]?.definition.tasks[3]).toEqual({ ...repair, id: "R1", lane: "Lane A" });
  expect(written[1]).toEqual(broken);
  expect(reopened.recordProblems()).toEqual([reports[0]?.[1]]);
});

it("saves a workflow's owner at its start, derives one for an older record and never changes it (REQ-1.3, REQ-1.5, REQ-1.6, REQ-2.1)", async () => {
  const f = await fixture();
  const started = await f.start();
  expect(started.owner).toBe(OWNER);
  await vi.waitFor(() => expect(f.startAgent).toHaveBeenCalledTimes(1));
  await f.service.request({ action: "cancel", id: started.id });
  await f.service.close();
  services.splice(services.indexOf(f.service), 1);
  const [saved] = await savedRegistry(f.service);
  if (!saved) throw new Error("The started workflow was not saved");
  expect(saved.owner).toBe(OWNER);
  // Records as they were saved before owners existed (REQ-2.3).
  const { owner: _owner, ...older } = saved;
  const copy = (origin: WorkflowRecord["origin"]) => ({
    ...older,
    id: randomUUID(),
    key: randomUUID(),
    origin,
  });
  const specId = randomUUID();
  const relayStarted = copy({ kind: "chat", chatId: "relay-run", projectId: fixtureProject });
  const factory = copy({ kind: "factory", taskId: randomUUID(), specId, specRevision: 1 });
  const scheduled = copy(scheduledStart(f.repo, "main").origin);
  const unknown = copy({ kind: "chat", chatId: "old-run", projectId: fixtureProject });
  await writeFile(
    join(f.service.root, "registry.json"),
    JSON.stringify({ format: 2, entries: [older, relayStarted, factory, scheduled, unknown] }),
    { mode: 0o600 },
  );

  const reopened = f.open();
  let ready = false;
  reopened.attachOwnerDirectory(() =>
    ready
      ? {
          conversations: new Map<string, OwnerAddress>([
            ["relay-run", "relay"],
            ["chat-1", OWNER],
          ]),
        }
      : undefined,
  );
  const owners = async () =>
    ((await reopened.request({ action: "list" })) as WorkflowList).entries.map(
      (entry) => entry.owner,
    );
  // A chat-started record waits until the host can say who its chat is.
  expect(await owners()).toEqual([undefined, undefined, `spec:${specId}`, undefined, undefined]);
  ready = true;
  await (reopened as unknown as { save(): Promise<void> }).save();
  // A chat no conversation is known by now is not guessed at, and is not written.
  const expected = [OWNER, "relay", `spec:${specId}`, undefined, undefined];
  expect((await savedRegistry(reopened)).map((entry) => entry.owner)).toEqual(expected);
  expect(await owners()).toEqual(expected);

  // A saved owner never changes.
  const live = liveRecords(reopened).find((entry) => entry.id === relayStarted.id);
  if (!live) throw new Error("The record was not loaded");
  live.owner = "chat:someone-else";
  await expect(
    (reopened as unknown as { save(id: string): Promise<void> }).save(relayStarted.id),
  ).rejects.toThrow("its owner cannot change");
  expect(live.owner).toBe("relay");
  expect((await savedRegistry(reopened))[1]?.owner).toBe("relay");
});

it("saves no owner for a scheduled workflow (REQ-1.5)", async () => {
  const f = await fixture();
  const record = await f.service.startScheduled({
    ...scheduledStart(f.repo, git(f.repo, "branch", "--show-current")),
    owner: "relay",
  });
  expect(record.owner).toBeUndefined();
  await f.service.request({ action: "cancel", id: record.id });
});

/** A staged workflow that has completed, with its run, for tests that give it a repair task. */
async function completedStagedWorkflow() {
  const f = await fixture();
  const staged = {
    ...f.draft.tasks[0],
    id: "T1",
    stage: 1,
    lane: "Lane A",
  } as WorkflowDraft["tasks"][number];
  const record = await f.start({ tasks: [staged] });
  await waitFor(() => expect(f.workerPrompts()).toBe(1));
  f.release();
  await waitFor(async () => {
    const read = (await f.service.request({ action: "read", id: record.id })) as WorkflowRead;
    expect(read.record.snapshot?.status).toBe("completed");
  }, STAGED_RUN_WAIT_MS);
  const runId = record.snapshot?.runId ?? "";
  const engine = await (
    f.service as unknown as {
      loadedEngine(): Promise<{
        status(id: string): NonNullable<WorkflowRecord["snapshot"]>;
        extend(id: string, tasks: readonly unknown[]): unknown;
      }>;
    }
  ).loadedEngine();
  const savedTasks = async () =>
    (await savedRegistry(f.service)).find((entry) => entry.id === record.id)?.definition.tasks;
  return { f, record, staged, runId, engine, savedTasks };
}
const repairTask = { ...task, name: "Repair the review findings" };

it("saves a repair task where the run holds it, before the run is given it", async () => {
  const { f, record, staged, runId, engine, savedTasks } = await completedStagedWorkflow();
  const extend = engine.extend.bind(engine);
  const savedFirst: unknown[] = [];
  vi.spyOn(engine, "extend").mockImplementation((id, tasks) => {
    // The record on disk already lists the repair when the run is asked to take it.
    const registry = JSON.parse(readFileSync(join(f.service.root, "registry.json"), "utf8")) as {
      entries: WorkflowRecord[];
    };
    savedFirst.push(registry.entries.find((entry) => entry.id === record.id)?.definition.tasks);
    return extend(id, tasks);
  });
  const extended = await f.service.extendScheduled(record.id, [repairTask]);
  const placed = { ...repairTask, id: "R1", stage: 2, lane: "Lane A" };
  expect(savedFirst).toEqual([[staged, placed]]);
  expect(extended.definition.tasks).toEqual([staged, placed]);
  expect(await savedTasks()).toEqual([staged, placed]);
  const held = engine.status(runId).tasks.at(-1);
  expect(held).toMatchObject({ name: placed.name, id: "R1", stage: 2, lane: "Lane A" });
  expect(extended.snapshot?.tasks.at(-1)).toMatchObject({ id: held?.id, lane: held?.lane });
  await f.service.cancelScheduled(record.id);
});

it("leaves the run as it was when the extended record cannot be saved", async () => {
  const { f, record, staged, runId, engine, savedTasks } = await completedStagedWorkflow();
  const extend = vi.spyOn(engine, "extend");
  const internals = f.service as unknown as { save(changed?: string): Promise<void> };
  vi.spyOn(internals, "save").mockRejectedValueOnce(new Error("The disk is full"));
  await expect(f.service.extendScheduled(record.id, [repairTask])).rejects.toThrow(
    "The disk is full",
  );
  expect(extend).not.toHaveBeenCalled();
  expect(engine.status(runId).status).toBe("completed");
  expect(engine.status(runId).tasks).toHaveLength(1);
  expect(liveRecords(f.service).find((entry) => entry.id === record.id)?.definition.tasks).toEqual([
    staged,
  ]);
  expect(await savedTasks()).toEqual([staged]);
  expect(f.workerPrompts()).toBe(1);
});

it("refuses an extended record that fails its check, with nothing changed", async () => {
  const { f, record, staged, runId, engine, savedTasks } = await completedStagedWorkflow();
  const extend = vi.spyOn(engine, "extend");
  await expect(
    f.service.extendScheduled(record.id, [{ ...repairTask, name: "x".repeat(500) }]),
  ).rejects.toThrow("This workflow's record could not be saved");
  expect(extend).not.toHaveBeenCalled();
  expect(engine.status(runId).tasks).toHaveLength(1);
  expect(await savedTasks()).toEqual([staged]);
  expect(f.service.recordProblems()).toEqual([]);
});

it("rolls the saved record back when the run refuses the repair task", async () => {
  const { f, record, staged, runId, engine, savedTasks } = await completedStagedWorkflow();
  const savedFirst: unknown[] = [];
  vi.spyOn(engine, "extend").mockImplementation(() => {
    const registry = JSON.parse(readFileSync(join(f.service.root, "registry.json"), "utf8")) as {
      entries: WorkflowRecord[];
    };
    savedFirst.push(registry.entries.find((entry) => entry.id === record.id)?.definition.tasks);
    throw new Error("Workflow engine is stopping.");
  });
  await expect(f.service.extendScheduled(record.id, [repairTask])).rejects.toThrow(
    "Workflow engine is stopping.",
  );
  expect(savedFirst).toEqual([[staged, { ...repairTask, id: "R1", stage: 2, lane: "Lane A" }]]);
  expect(await savedTasks()).toEqual([staged]);
  expect(liveRecords(f.service).find((entry) => entry.id === record.id)?.definition.tasks).toEqual([
    staged,
  ]);
  expect(engine.status(runId).status).toBe("completed");
  expect(engine.status(runId).tasks).toHaveLength(1);
  expect(f.workerPrompts()).toBe(1);
});

const chat = { kind: "chat" as const, chatId: "chat-1" };
const chatOrigin = (projectId = randomUUID()) => ({ ...chat, projectId });
const definition = {
  name: "Chat workflow",
  provider: "claude",
  tasks: [task],
  repairs: 1,
  retries: 0,
  autoApprove: true,
};

it("keeps chat drafts per project, refuses stale revisions and lists them for the project", async () => {
  const f = await fixture();
  const branch = git(f.repo, "branch", "--show-current");
  const created = await f.service.saveDraft(f.repo, { definition }, chat);
  expect(created).toMatchObject({ revision: 1, baseBranch: branch, createdBy: chat });
  expect(created.history).toEqual([
    expect.objectContaining({ action: "create", chatId: "chat-1" }),
  ]);

  const renamed = { ...definition, name: "Renamed" };
  const saved = await f.service.saveDraft(
    f.repo,
    { draftId: created.id, revision: 1, definition: renamed },
    chat,
  );
  expect(saved.revision).toBe(2);
  await expect(
    f.service.saveDraft(f.repo, { draftId: created.id, revision: 1, definition }, chat),
  ).rejects.toThrow("Draft changed; current revision is 2.");
  await expect(
    f.service.saveDraft(f.repo, { definition, baseBranch: "no-such-branch" }, chat),
  ).rejects.toThrow("does not exist");
  await expect(
    f.service.saveDraft(f.repo, { definition: { ...definition, provider: "missing" } }, chat),
  ).rejects.toThrow("not verified");

  const { identity } = await f.service.projectIdentity(f.repo);
  expect(
    (await f.service.projectWorkflows(identity)).drafts.map((draft) => draft.definition.name),
  ).toEqual(["Renamed"]);
  expect((await f.service.projectDraft(identity, created.id)).revision).toBe(2);
  await expect(f.service.projectDraft("elsewhere", created.id)).rejects.toThrow(
    "This Workflow belongs to another project.",
  );
  await expect(f.service.projectWorkflow(identity, created.id)).rejects.toThrow(
    "That id is a draft. Read it with draftId.",
  );

  await expect(f.service.deleteDraft(f.repo, created.id, 1)).rejects.toThrow(
    "Draft changed; current revision is 2.",
  );
  await f.service.deleteDraft(f.repo, created.id, 2);
  expect((await f.service.projectWorkflows(identity)).drafts).toEqual([]);
  expect(f.startAgent).not.toHaveBeenCalled();
});

it("starts a chat draft on its own branch, drops the draft and refuses edits to it", async () => {
  const f = await fixture();
  const origin = chatOrigin();
  const draft = await f.service.saveDraft(f.repo, { definition }, chat);
  await expect(f.service.startDraft(f.repo, draft.id, 2, origin, OWNER)).rejects.toThrow(
    "Draft changed; current revision is 1.",
  );
  const record = await f.service.startDraft(f.repo, draft.id, 1, origin, OWNER);
  expect(record).toMatchObject({ origin, baseBranch: draft.baseBranch });
  expect(record.definition).toMatchObject({ repairs: 1, retries: 0, autoApprove: true });
  await waitFor(() => expect(f.startAgent).toHaveBeenCalledTimes(1));
  // Agents work from committed files only.
  expect(await readFile(join(record.worktree, "file.txt"), "utf8")).toBe("original\n");
  expect(await readFile(join(f.repo, "file.txt"), "utf8")).toBe("saved\n");

  const { identity } = await f.service.projectIdentity(f.repo);
  const listed = await f.service.projectWorkflows(identity);
  expect(listed.drafts).toEqual([]);
  expect(listed.entries.map((entry) => entry.id)).toEqual([record.id]);
  await expect(f.service.deleteDraft(f.repo, record.id, 1)).rejects.toThrow(
    "Started Workflows can't be deleted.",
  );
  await expect(
    f.service.saveDraft(f.repo, { draftId: record.id, revision: 1, definition }, chat),
  ).rejects.toThrow("Started Workflows can't be edited; steer it instead.");
  const started = await f.service.projectEvents(identity, record.id, 0);
  expect(started.events.find((event) => event.kind === "started")?.detail).toMatchObject({
    origin,
  });

  // A second Workflow in the same checkout is refused and its draft is kept.
  const second = await f.service.saveDraft(f.repo, { definition }, chat);
  await expect(f.service.startDraft(f.repo, second.id, 1, origin, OWNER)).rejects.toThrow(
    "already active",
  );
  expect((await f.service.projectWorkflows(identity)).drafts.map((d) => d.id)).toEqual([second.id]);
  await f.service.control(identity, record.id, { action: "stop" }, chat);
});

it("routes each question a Workflow waits on to its recorded owner once, saved on its record (REQ-3.1)", async () => {
  const f = await fixture();
  const deliver = vi.fn<EscalationDelivery>(async () => "reachable");
  const router = new EscalationRouter(
    {
      records: () => f.service.escalationRecords(),
      save: (workflowId, saved) => f.service.saveEscalations(workflowId, saved),
    },
    deliver,
    { every: () => () => {} },
  );
  f.service.subscribeChanges(() => router.sweep());
  router.start();
  const record = await f.start({ tasks: [{ ...task, instructions: "ask-first" }] });
  await waitFor(() => expect(deliver).toHaveBeenCalledTimes(1));
  const [holder, routed] = deliver.mock.calls[0] ?? [];
  const item = routed?.kind === "question" ? routed : undefined;
  expect(holder).toBe(OWNER);
  expect(item).toMatchObject({
    itemId: `${record.id}:${item?.question.questionId}`,
    repository: f.repo,
    question: { workflowId: record.id, workflow: "Repair workflow", task: "Repair" },
  });
  expect(item?.question.question).toBe("Which export format?");
  const { identity } = await f.service.projectIdentity(f.repo);
  await waitFor(async () =>
    expect((await f.service.projectWorkflow(identity, record.id)).escalations).toMatchObject([
      { itemId: item?.itemId, holder: OWNER, delivered: true },
    ]),
  );
  // Later snapshots of the same question deliver nothing again.
  await f.service.request({ action: "message", id: record.id, message: "Keep it small." });
  router.sweep();
  await f.service.control(
    identity,
    record.id,
    { action: "answer", questionId: item?.question.questionId ?? "", answer: "CSV" },
    { kind: "chat", chatId: fixtureChat.chatId },
  );
  // Answered: settled, so the record no longer carries it and no later step gets it.
  await waitFor(async () =>
    expect((await f.service.projectWorkflow(identity, record.id)).escalations).toBeUndefined(),
  );
  expect(router.holderOf(item?.itemId ?? "")).toBeUndefined();
  await waitFor(() => expect(f.workerPrompts()).toBe(1));
  f.release();
  await waitFor(async () =>
    expect((await f.service.projectWorkflow(identity, record.id)).snapshot?.status).toBe(
      "completed",
    ),
  );
  expect(deliver).toHaveBeenCalledTimes(1);
  router.stop();
});

it("routes a stop question with choices to the workflow's recorded owner", async () => {
  const f = await fixture();
  const deliver = vi.fn<EscalationDelivery>(async () => "reachable");
  const router = new EscalationRouter(
    {
      records: () => f.service.escalationRecords(),
      save: (workflowId, saved) => f.service.saveEscalations(workflowId, saved),
    },
    deliver,
    { every: () => () => {} },
  );
  f.service.subscribeChanges(() => router.sweep());
  router.start();
  const record = await f.start({ askAtLimits: true });
  await waitFor(() => expect(f.workerPrompts()).toBe(1));
  f.release();
  await waitFor(async () => {
    const read = (await f.service.request({ action: "read", id: record.id })) as WorkflowRead;
    expect(read.record.snapshot?.status).toBe("completed");
  });
  const offer = {
    choices: [{ id: "repair", label: "Repair the findings" }],
    why: "Checks failed.",
  };
  expect(await f.service.stoppedScheduled(record.id, "review", "Checks failed.", offer)).toBe(
    "asked",
  );
  router.sweep();
  await waitFor(() => expect(deliver).toHaveBeenCalledTimes(1));
  const [holder, routed] = deliver.mock.calls[0] ?? [];
  expect(holder).toBe(OWNER);
  expect(routed).toMatchObject({
    kind: "question",
    question: { workflowId: record.id, question: "Your decision: Checks failed." },
  });
  router.stop();
});

it("sends a question whose owner cannot be reached to the person at once (REQ-4.4)", async () => {
  const f = await fixture();
  // The chat's project is not open here, so the chat is unreachable.
  const deliver = vi.fn<EscalationDelivery>(async () => "unreachable");
  const router = new EscalationRouter(
    {
      records: () => f.service.escalationRecords(),
      save: (workflowId, saved) => f.service.saveEscalations(workflowId, saved),
    },
    deliver,
    { every: () => () => {} },
  );
  f.service.subscribeChanges(() => router.sweep());
  router.start();
  const record = await f.start({ tasks: [{ ...task, instructions: "ask-first" }] });
  const { identity } = await f.service.projectIdentity(f.repo);
  await waitFor(async () =>
    expect((await f.service.projectWorkflow(identity, record.id)).escalations).toMatchObject([
      { holder: null, movesAt: null },
    ]),
  );
  router.sweep();
  expect(deliver).toHaveBeenCalledTimes(1);
  router.stop();
  await f.service.control(identity, record.id, { action: "stop" }, chat);
});

it("controls a project Workflow from a chat only as its state allows", async () => {
  const f = await fixture();
  const record = await f.start({ autoApprove: false });
  const { identity } = await f.service.projectIdentity(f.repo);
  await waitFor(() => expect(f.workerPrompts()).toBe(1));
  await expect(
    f.service.control("elsewhere", record.id, { action: "pause" }, chat),
  ).rejects.toThrow("This Workflow belongs to another project.");
  await expect(f.service.control(identity, record.id, { action: "resume" }, chat)).rejects.toThrow(
    "Can't resume: the Workflow is running.",
  );

  const steered = await f.service.control(
    identity,
    record.id,
    { action: "steer", message: "Keep it small." },
    chat,
  );
  expect(steered.snapshot?.status).toBe("running");
  const paused = await f.service.control(identity, record.id, { action: "pause" }, chat);
  expect(paused.snapshot?.status).toBe("paused");
  await expect(
    f.service.control(identity, record.id, { action: "steer", message: "More." }, chat),
  ).resolves.toBeDefined();
  const resumed = await f.service.control(identity, record.id, { action: "resume" }, chat);
  expect(resumed.snapshot?.status).toBe("running");

  await waitFor(() => expect(f.workerPrompts()).toBe(2));
  const stopped = await f.service.control(identity, record.id, { action: "stop" }, chat);
  expect(stopped.snapshot?.status).toBe("cancelled");
  await expect(f.service.control(identity, record.id, { action: "pause" }, chat)).rejects.toThrow(
    "Can't pause: the Workflow is cancelled.",
  );
  const events = await f.service.projectEvents(identity, record.id, 0);
  const actors = events.events
    .filter((event) => ["message", "pause_requested", "resumed", "cancelled"].includes(event.kind))
    .map((event) => event.detail.actor);
  expect(actors).toEqual([chat, chat, chat, chat, chat]);
});
