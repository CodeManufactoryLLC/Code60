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
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import type {
  WorkflowDraft,
  WorkflowDraftReply,
  WorkflowList,
  WorkflowRead,
  WorkflowRecord,
  WorkflowRepository,
  WorkflowReview,
  WorkflowSnapshot,
  WorkflowTemplate,
  WorkflowTemplateFields,
} from "../bridge/index.js";
import { type CoreDeps, defaultDeps } from "../core/index.js";
import { workflowContext } from "./workflow-context.js";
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
  const generate = vi.fn(
    async (_input: string, _signal: AbortSignal): Promise<WorkflowDraftReply> => ({
      message: "Prepared",
      draft: { name: "Generated", tasks: [task] },
    }),
  );
  const env = { XDG_STATE_HOME: join(root, "state") };
  const pick = vi.fn(async () => repo);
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
  const open = (
    confirm?: (name: string) => Promise<boolean>,
    projectFolder?: ConstructorParameters<typeof DesktopWorkflows>[7],
    confirmDraftDelete?: (name: string) => Promise<boolean>,
    freeBytes?: ConstructorParameters<typeof DesktopWorkflows>[9],
  ) => {
    const service = new DesktopWorkflows(
      env,
      deps,
      pick,
      generate,
      providers,
      undefined,
      confirm,
      projectFolder,
      confirmDraftDelete,
      freeBytes,
    );
    services.push(service);
    return service;
  };
  const service = open();
  const formId = randomUUID();
  const choice = (await service.request({
    action: "pickRepository",
    formId,
  })) as WorkflowRepository;
  const draft: WorkflowDraft = {
    name: "Repair workflow",
    repositoryToken: choice.token,
    provider: "claude",
    tasks: [task],
    repairs: 2,
    retries: 2,
    autoApprove: true,
  };
  const approve = async (revision = 0, override?: Partial<WorkflowDraft>) =>
    service.request({
      action: "review",
      formId,
      revision,
      draft: { ...draft, ...override },
    }) as Promise<WorkflowReview>;
  const start = async (override?: Partial<WorkflowDraft>) => {
    const review = await approve(0, override);
    return service.request({
      action: "start",
      formId,
      revision: 0,
      approvalId: review.approvalId,
    }) as Promise<WorkflowRecord>;
  };
  return {
    service,
    repo,
    root,
    startAgent,
    startedSpecs,
    coordinatorPoints,
    draft,
    formId,
    choice,
    approve,
    start,
    generate,
    pick,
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

it("reviews without execution and starts an isolated saved-files checkout idempotently with chosen provider", async () => {
  const f = await fixture();
  const head = git(f.repo, "rev-parse", "HEAD");
  const index = await readFile(join(f.repo, ".git/index"));
  const review = await f.approve();
  expect(f.startAgent).not.toHaveBeenCalled();
  expect(git(f.repo, "worktree", "list", "--porcelain")).not.toContain("code60/workflow-");
  const request = { action: "start", formId: f.formId, revision: 0, approvalId: review.approvalId };
  const record = (await f.service.request(request)) as WorkflowRecord;
  expect(((await f.service.request(request)) as WorkflowRecord).id).toBe(record.id);
  expect(record.snapshot?.provider).toBe("claude");
  await waitFor(() => expect(f.startAgent).toHaveBeenCalledTimes(1));
  expect(f.startedSpecs[0]?.name).toBe("claude");
  expect(await readFile(join(record.worktree, "file.txt"), "utf8")).toBe("saved\n");
  expect(await readFile(join(record.worktree, "new.txt"), "utf8")).toBe("untracked\n");
  expect(await readFile(join(f.repo, "file.txt"), "utf8")).toBe("saved\n");
  expect(git(f.repo, "rev-parse", "HEAD")).toBe(head);
  expect(await readFile(join(f.repo, ".git/index"))).toEqual(index);
  const next = await f.approve(1);
  await expect(
    f.service.request({
      action: "start",
      formId: f.formId,
      revision: 1,
      approvalId: next.approvalId,
    }),
  ).rejects.toThrow("already active");
  await f.service.request({ action: "cancel", id: record.id });
});

it("rejects stale approvals and malformed requests without authority", async () => {
  const f = await fixture();
  const approval = await f.approve();
  await f.service.request({ action: "invalidate", formId: f.formId, revision: 1 });
  await expect(
    f.service.request({
      action: "start",
      formId: f.formId,
      revision: 0,
      approvalId: approval.approvalId,
    }),
  ).rejects.toThrow("changed");
  await expect(f.service.request({ action: "start", cwd: f.repo })).rejects.toThrow();
  expect(f.startAgent).not.toHaveBeenCalled();
  await expect(
    f.service.request({ action: "review", formId: randomUUID(), revision: 0, draft: f.draft }),
  ).rejects.toThrow("Choose");
});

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
  expect(await readFile(join(lane, "new.txt"), "utf8")).toBe("untracked\n");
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

it("runs the verifier on its own provider and refuses a role's provider that is not ready", async () => {
  const f = await fixture();
  await expect(f.approve(0, { agents: { verifier: "missing" } })).rejects.toThrow(
    "Provider 'missing' is not verified.",
  );
  expect(f.startAgent).not.toHaveBeenCalled();
  // Review keeps only what applies: a plan without stages has no coordinator and no limit,
  // and a role on the workflow's own provider is the default.
  const review = await f.approve(0, {
    agents: { verifier: "claude", coordinator: "codex" },
    coordinator: false,
    maxParallel: 2,
  });
  expect(review.draft).not.toHaveProperty("agents");
  expect(review.draft).not.toHaveProperty("coordinator");
  expect(review.draft).not.toHaveProperty("maxParallel");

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
  expect(await readFile(join(record.worktree, "file.txt"), "utf8")).toBe("saved\n");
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

it("drafts only name/tasks with bounded root context and rejects unsafe context files", async () => {
  const f = await fixture();
  await writeFile(join(f.repo, "README.md"), "Project overview");
  await writeFile(
    join(f.repo, "package.json"),
    JSON.stringify({ scripts: { test: "vitest" }, secret: "not included" }),
  );
  const result = await f.service.request({
    action: "draft",
    formId: f.formId,
    revision: 0,
    requestId: randomUUID(),
    repositoryToken: f.choice.token,
    fields: { name: "", tasks: [] },
    messages: [{ role: "user", text: "Fix duration parsing" }],
  });
  expect(result).toMatchObject({ draft: { name: "Generated" } });
  expect(f.startAgent).not.toHaveBeenCalled();
  expect(f.generate.mock.calls[0]?.[0]).toContain("vitest");
  expect(f.generate.mock.calls[0]?.[0]).not.toContain("not included");
  await rm(join(f.repo, "README.md"));
  await symlink(join(f.repo, "file.txt"), join(f.repo, "README.md"));
  await expect(workflowContext(f.repo)).rejects.toThrow("Unsafe");
});

it("shows the drafting assistant where each task sits, and returns the stages it keeps", async () => {
  const f = await fixture();
  const placed = (id: string, stage: number, lane: string, needs: string[] = []) => ({
    name: id,
    instructions: `Do ${id}`,
    verify: `${id} is done`,
    checks: [],
    id,
    stage,
    lane,
    needs,
  });
  const tasks = [
    placed("T1", 1, "Lane A"),
    placed("T2", 1, "Lane B"),
    placed("T3", 2, "Lane A", ["T1"]),
  ];
  f.generate.mockImplementationOnce(async () => ({
    message: "Kept the stages.",
    draft: { name: "Staged", tasks },
  }));
  const result = await f.service.request({
    action: "draft",
    formId: f.formId,
    revision: 0,
    requestId: randomUUID(),
    repositoryToken: f.choice.token,
    fields: { name: "Staged", tasks },
    messages: [{ role: "user", text: "Rename the workflow" }],
  });
  const sent = JSON.parse(String(f.generate.mock.calls[0]?.[0])) as {
    fields: { tasks: unknown[] };
  };
  expect(sent.fields.tasks).toEqual(tasks);
  expect(result).toMatchObject({ draft: { tasks } });
  // A reply whose stages break a rule is refused whole, so the form keeps what it had.
  f.generate.mockImplementationOnce(async () => ({
    message: "Moved.",
    draft: { name: "Staged", tasks: [placed("T1", 1, "Lane A"), placed("T2", 1, "Lane A")] },
  }));
  await expect(
    f.service.request({
      action: "draft",
      formId: f.formId,
      revision: 0,
      requestId: randomUUID(),
      repositoryToken: f.choice.token,
      fields: { name: "Staged", tasks },
      messages: [{ role: "user", text: "Put both in one lane" }],
    }),
  ).rejects.toThrow();
});

it.each(["invalidate", "cancelDraft", "reset", "provider"])(
  "cancels draft generation on %s and never applies stale fields",
  async (mode) => {
    const f = await fixture();
    let resolve: (value: { message: string }) => void = () => {};
    f.generate.mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    const requestId = randomUUID();
    const pending = f.service.request({
      action: "draft",
      formId: f.formId,
      revision: 0,
      requestId,
      fields: { name: "", tasks: [] },
      messages: [{ role: "user", text: "Fix it" }],
    });
    const rejection = expect(pending).rejects.toThrow();
    await waitFor(() => expect(f.generate).toHaveBeenCalled());
    let done: Promise<unknown> = Promise.resolve();
    if (mode === "reset") done = f.service.reset();
    else if (mode === "provider") f.service.observeProvider("new-provider");
    else
      done = f.service.request(
        mode === "invalidate"
          ? { action: mode, formId: f.formId, revision: 1 }
          : { action: mode, formId: f.formId, requestId },
      );
    resolve({ message: "Late result" });
    await done;
    await rejection;
    expect(f.startAgent).not.toHaveBeenCalled();
  },
);

it("rejects unknown workflow reads", async () => {
  const f = await fixture();
  await expect(f.service.request({ action: "read", id: randomUUID() })).rejects.toThrow("Unknown");
});

it("revokes a disposed form's picker and approval capabilities", async () => {
  const f = await fixture();
  const review = await f.approve();
  await f.service.request({ action: "disposeForm", formId: f.formId });
  await expect(
    f.service.request({
      action: "start",
      formId: f.formId,
      revision: 0,
      approvalId: review.approvalId,
    }),
  ).rejects.toThrow("changed");
  await expect(f.approve()).rejects.toThrow("Choose");
  expect(f.startAgent).not.toHaveBeenCalled();
});

it("evicts the least recently used idle form past 32 open forms, never a pinned or drafting one", async () => {
  const f = await fixture();
  await f.service.close();
  services.splice(services.indexOf(f.service), 1);
  const service = f.open(undefined, () => f.repo);
  const touch = (formId: string, revision = 0) =>
    service.request({ action: "invalidate", formId, revision });

  // The three oldest forms: one pinned to a project, one with a draft running, one idle.
  const pinned = randomUUID();
  const pinnedChoice = (await service.request({
    action: "projectRepository",
    formId: pinned,
    projectId: randomUUID(),
    databaseEpoch: 1,
  })) as WorkflowRepository;
  await touch(pinned);
  let finishDraft: (value: WorkflowDraftReply) => void = () => {};
  f.generate.mockImplementationOnce(
    () =>
      new Promise((done) => {
        finishDraft = done;
      }),
  );
  const drafting = randomUUID();
  const runningDraft = service.request({
    action: "draft",
    formId: drafting,
    revision: 0,
    requestId: randomUUID(),
    fields: { name: "", tasks: [] },
    messages: [{ role: "user", text: "Fix it" }],
  });
  await waitFor(() => expect(f.generate).toHaveBeenCalled());
  const idle = randomUUID();
  const idleChoice = (await service.request({
    action: "pickRepository",
    formId: idle,
  })) as WorkflowRepository;
  const idleDraft = { ...f.draft, repositoryToken: idleChoice.token };
  const idleReview = (await service.request({
    action: "review",
    formId: idle,
    revision: 0,
    draft: idleDraft,
  })) as WorkflowReview;

  // Thirty more forms that are never disposed make 33: past the old cap, each is accepted.
  const later = Array.from({ length: 30 }, () => randomUUID());
  for (const formId of later) await expect(touch(formId)).resolves.toBeNull();

  // The idle form made room, and every request naming it is refused without applying anything.
  for (const request of [
    { action: "start", formId: idle, revision: 0, approvalId: idleReview.approvalId },
    { action: "review", formId: idle, revision: 0, draft: idleDraft },
    { action: "invalidate", formId: idle, revision: 1 },
    { action: "pickRepository", formId: idle },
    {
      action: "draft",
      formId: idle,
      revision: 1,
      requestId: randomUUID(),
      fields: { name: "", tasks: [] },
      messages: [{ role: "user", text: "Fix it" }],
    },
  ])
    await expect(service.request(request)).rejects.toThrow("Workflow form changed");
  expect(f.startAgent).not.toHaveBeenCalled();
  expect(f.generate).toHaveBeenCalledTimes(1);

  // The pinned form kept its pin and its repository choice.
  await expect(service.request({ action: "pickRepository", formId: pinned })).rejects.toThrow(
    "spec's project",
  );
  await expect(
    service.request({
      action: "review",
      formId: pinned,
      revision: 0,
      draft: { ...f.draft, repositoryToken: pinnedChoice.token },
    }),
  ).resolves.toMatchObject({ repository: f.repo });
  // The running draft was not aborted and still lands on its form.
  finishDraft({ message: "Late result" });
  await expect(runningDraft).resolves.toMatchObject({ message: "Late result" });
  // Disposing the evicted form lets its page open it again.
  await service.request({ action: "disposeForm", formId: idle });
  await expect(touch(idle)).resolves.toBeNull();
});

it("keeps a recently used form and evicts the one left longest", async () => {
  const f = await fixture();
  const touch = (formId: string) =>
    f.service.request({ action: "invalidate", formId, revision: 0 });
  // The fixture's own form is the first of 32.
  const forms = [f.formId, ...Array.from({ length: 31 }, () => randomUUID())];
  await f.approve();
  for (const formId of forms.slice(1)) await touch(formId);
  await touch(f.formId);
  await touch(randomUUID());
  await expect(touch(forms[1] ?? "")).rejects.toThrow("Workflow form changed");
  await expect(f.approve()).resolves.toMatchObject({ repository: f.repo });
  for (const formId of forms.slice(3)) await expect(touch(formId)).resolves.toBeNull();
});

it("refuses a new form only when every open form is pinned or drafting", async () => {
  const f = await fixture();
  await f.service.close();
  services.splice(services.indexOf(f.service), 1);
  const service = f.open(undefined, () => f.repo);
  const pending: Promise<unknown>[] = [];
  const finish: ((value: WorkflowDraftReply) => void)[] = [];
  f.generate.mockImplementation(
    () =>
      new Promise((done) => {
        finish.push(done);
      }),
  );
  for (let index = 0; index < 32; index++) {
    const formId = randomUUID();
    if (index % 2 === 0) {
      await service.request({
        action: "projectRepository",
        formId,
        projectId: randomUUID(),
        databaseEpoch: 1,
      });
      await service.request({ action: "invalidate", formId, revision: 0 });
      continue;
    }
    pending.push(
      service.request({
        action: "draft",
        formId,
        revision: 0,
        requestId: randomUUID(),
        fields: { name: "", tasks: [] },
        messages: [{ role: "user", text: "Fix it" }],
      }),
    );
  }
  await waitFor(() => expect(finish).toHaveLength(16));
  const extra = randomUUID();
  await expect(
    service.request({ action: "invalidate", formId: extra, revision: 0 }),
  ).rejects.toThrow("Too many open workflow forms");
  // Once a draft ends, its form is idle and makes room.
  finish[0]?.({ message: "Done" });
  await pending[0];
  await expect(
    service.request({ action: "invalidate", formId: extra, revision: 0 }),
  ).resolves.toBeNull();
  for (const done of finish.slice(1)) done({ message: "Done" });
  await Promise.all(pending);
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
  const approval = await f.approve();
  const path = join(f.service.root, "registry.json");
  await writeFile(path, "outside replacement", { mode: 0o600 });
  await expect(
    f.service.request({
      action: "start",
      formId: f.formId,
      revision: 0,
      approvalId: approval.approvalId,
    }),
  ).rejects.toThrow("already exists");
  expect(f.startAgent).not.toHaveBeenCalled();
  expect(git(f.repo, "worktree", "list", "--porcelain")).not.toContain(
    "branch refs/heads/code60/workflow-",
  );
  expect(await readFile(path, "utf8")).toBe("outside replacement");
});

it("auto-resumes unfinished manual workflows on reconcileOnStartup without creating workflows/ on fresh installs (#367)", async () => {
  const freshRoot = await realpath(await mkdtemp(join(tmpdir(), "c60-workflow-fresh-")));
  roots.push(freshRoot);
  const freshEnv = { XDG_STATE_HOME: join(freshRoot, "state") };
  const freshService = new DesktopWorkflows(
    freshEnv,
    defaultDeps(),
    async () => null,
    async () => ({ message: "ok" }),
    {
      list: () => ({ providers: [], defaultProvider: null }),
      resolve: () => ({ name: "x", command: ["x"], cwd: freshRoot }),
    },
  );
  services.push(freshService);
  await freshService.reconcileOnStartup();
  await expect(readdir(join(freshRoot, "state/code60/workflows"))).rejects.toMatchObject({
    code: "ENOENT",
  });

  // Now persist an active manual workflow, restart DesktopWorkflows, and verify startup auto-resume.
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

it("refuses a start on a disk that is nearly full, before any record or worktree exists", async () => {
  const f = await fixture();
  await f.service.close();
  let free: bigint | undefined = WORKFLOW_FREE_BYTES - 1n;
  const service = f.open(undefined, undefined, undefined, async () => free);
  const formId = randomUUID();
  const ask = async () => {
    const choice = (await service.request({
      action: "pickRepository",
      formId,
    })) as WorkflowRepository;
    const review = (await service.request({
      action: "review",
      formId,
      revision: 0,
      draft: { ...f.draft, repositoryToken: choice.token },
    })) as WorkflowReview;
    return service.request({
      action: "start",
      formId,
      revision: 0,
      approvalId: review.approvalId,
    }) as Promise<WorkflowRecord>;
  };
  await expect(ask()).rejects.toThrow(
    "Less than 2 GB of disk space is free where this workflow would work.",
  );
  expect(f.startAgent).not.toHaveBeenCalled();
  expect(git(f.repo, "worktree", "list", "--porcelain")).not.toContain("code60/workflow-");
  // A disk that cannot say how full it is does not block the start.
  free = undefined;
  expect((await ask()).state).toBe("submitted");
});

const templateFields: WorkflowTemplateFields = {
  name: "Fix {{ticket}}",
  description: "",
  parameters: [{ key: "ticket", label: "Ticket", type: "text", required: true }],
  tasks: [
    { name: "Repair {{ticket}}", instructions: "Fix the code", verify: "Exercise", checks: [] },
  ],
};
const filledTask = {
  name: "Repair A-1",
  instructions: "Fix the code",
  verify: "Exercise",
  checks: [],
};

it("saves templates, verifies their provenance at review and remembers the repository", async () => {
  const f = await fixture();
  const saved = (await f.service.request({
    action: "saveTemplate",
    revision: 0,
    template: templateFields,
  })) as WorkflowTemplate;
  expect(saved.revision).toBe(1);
  expect(await f.service.request({ action: "templates" })).toEqual({ templates: [saved] });
  expect(
    await f.service.request({
      action: "templateRepository",
      formId: f.formId,
      templateId: saved.id,
    }),
  ).toBeNull();

  const use = {
    templateId: saved.id,
    templateName: "anything",
    templateRevision: 1,
    values: { ticket: "A-1" },
    modified: false,
  };
  const edited = await f.approve(0, { tasks: [task], template: use });
  expect(edited.draft.template).toEqual({ ...use, templateName: "Fix {{ticket}}", modified: true });
  const record = await f.start({ tasks: [filledTask], template: use });
  expect(record.definition.template).toEqual({ ...use, templateName: "Fix {{ticket}}" });

  const { templates } = (await f.service.request({ action: "templates" })) as {
    templates: WorkflowTemplate[];
  };
  expect(templates[0]?.lastRepositoryLabel).toBe(f.repo);
  const nextForm = randomUUID();
  const offered = (await f.service.request({
    action: "templateRepository",
    formId: nextForm,
    templateId: saved.id,
  })) as WorkflowRepository;
  expect(offered).toMatchObject({ label: f.repo, busy: true });
  // The remembered choice is a real, form-bound repository choice.
  const review = (await f.service.request({
    action: "review",
    formId: nextForm,
    revision: 0,
    draft: { ...f.draft, repositoryToken: offered.token },
  })) as WorkflowReview;
  expect(review.repository).toBe(f.repo);
  await f.service.request({ action: "cancel", id: record.id });
});

it("stops offering a remembered repository once it is replaced", async () => {
  const f = await fixture();
  const saved = (await f.service.request({
    action: "saveTemplate",
    revision: 0,
    template: templateFields,
  })) as WorkflowTemplate;
  const record = await f.start({
    tasks: [filledTask],
    template: {
      templateId: saved.id,
      templateName: saved.name,
      templateRevision: 1,
      values: { ticket: "A-1" },
      modified: false,
    },
  });
  await f.service.request({ action: "cancel", id: record.id });
  await rename(f.repo, `${f.repo}-moved`);
  await mkdir(f.repo);
  git(f.repo, "init", "-q");
  expect(
    await f.service.request({
      action: "templateRepository",
      formId: randomUUID(),
      templateId: saved.id,
    }),
  ).toBeNull();
});

it("fixes a spec's project as the workflow repository and refuses the chooser for that form (#613)", async () => {
  const f = await fixture();
  await f.service.close();
  services.splice(services.indexOf(f.service), 1);
  const named: unknown[] = [];
  const service = f.open(undefined, (project) => {
    named.push(project);
    return f.repo;
  });
  const projectId = randomUUID();
  const formId = randomUUID();
  const offered = (await service.request({
    action: "projectRepository",
    formId,
    projectId,
    databaseEpoch: 3,
  })) as WorkflowRepository;
  expect(named).toEqual([{ projectId, databaseEpoch: 3 }]);
  expect(offered.label).toBe(f.repo);

  const picks = f.pick.mock.calls.length;
  await expect(service.request({ action: "pickRepository", formId })).rejects.toThrow(
    "spec's project",
  );
  expect(f.pick.mock.calls.length).toBe(picks);
  const review = (await service.request({
    action: "review",
    formId,
    revision: 0,
    draft: { ...f.draft, repositoryToken: offered.token },
  })) as WorkflowReview;
  expect(review.repository).toBe(f.repo);

  // Other forms still choose their repository.
  expect(await service.request({ action: "pickRepository", formId: randomUUID() })).toMatchObject({
    label: f.repo,
  });
});

it("refuses a project repository that is unnamed, named twice or not a repository root", async () => {
  const f = await fixture();
  await expect(
    f.service.request({
      action: "projectRepository",
      formId: randomUUID(),
      projectId: randomUUID(),
      databaseEpoch: 1,
    }),
  ).rejects.toThrow("Projects are unavailable");
  await f.service.close();
  services.splice(services.indexOf(f.service), 1);
  const nested = join(f.repo, "nested");
  await mkdir(nested);
  const service = f.open(undefined, () => nested);
  const formId = randomUUID();
  await expect(
    service.request({
      action: "projectRepository",
      formId,
      projectId: randomUUID(),
      databaseEpoch: 1,
    }),
  ).rejects.toThrow("not the root of a Git repository");
  // A failed offer still keeps the chooser closed for that form.
  await expect(service.request({ action: "pickRepository", formId })).rejects.toThrow(
    "spec's project",
  );
});

it("deletes a template only after confirmation of its current revision", async () => {
  const f = await fixture();
  const saved = (await f.service.request({
    action: "saveTemplate",
    revision: 0,
    template: templateFields,
  })) as WorkflowTemplate;
  const remove = { action: "deleteTemplate", id: saved.id, revision: 1 };
  await expect(f.service.request(remove)).rejects.toThrow("Confirmation is unavailable");
  await f.service.close();
  const answers = [false, true];
  const confirm = vi.fn(async (_name: string) => answers.shift() ?? false);
  const service = f.open(confirm);
  await expect(service.request({ ...remove, revision: 5 })).rejects.toThrow("template changed");
  expect(confirm).not.toHaveBeenCalled();
  expect(await service.request(remove)).toBe(false);
  expect(confirm).toHaveBeenLastCalledWith("Fix {{ticket}}");
  expect(await service.request(remove)).toBe(true);
  expect(await service.request({ action: "templates" })).toEqual({ templates: [] });
});

it("rejects template requests with unknown fields or oversized parameters", async () => {
  const f = await fixture();
  await expect(
    f.service.request({
      action: "saveTemplate",
      revision: 0,
      template: templateFields,
      path: "/x",
    }),
  ).rejects.toThrow();
  await expect(
    f.service.request({
      action: "saveTemplate",
      revision: 0,
      template: {
        ...templateFields,
        parameters: Array.from({ length: 21 }, (_, index) => ({
          key: `p${index}`,
          label: "P",
          type: "text",
          required: false,
        })),
      },
    }),
  ).rejects.toThrow();
});

/** A second repository with one commit, so a second workflow can start beside the fixture's. */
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

  // The next good save of the record clears the report.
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

it("keeps chat drafts per project, refuses stale revisions and lists them on the page", async () => {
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

  const list = (await f.service.request({ action: "list" })) as WorkflowList;
  expect(list.drafts?.map((draft) => draft.definition.name)).toEqual(["Renamed"]);
  const { identity } = await f.service.projectIdentity(f.repo);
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
  await expect(f.service.startDraft(f.repo, draft.id, 2, origin)).rejects.toThrow(
    "Draft changed; current revision is 1.",
  );
  const record = await f.service.startDraft(f.repo, draft.id, 1, origin);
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
  await expect(f.service.startDraft(f.repo, second.id, 1, origin)).rejects.toThrow(
    "already active",
  );
  expect((await f.service.projectWorkflows(identity)).drafts.map((d) => d.id)).toEqual([second.id]);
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

  // The held permission ask is the person's to answer.
  await waitFor(() => expect(f.workerPrompts()).toBe(2));
  f.release();
  let questionId = "";
  await waitFor(async () => {
    const read = await f.service.projectWorkflow(identity, record.id);
    expect(read.snapshot?.decisions?.[0]?.kind).toBe("permission");
    questionId = read.snapshot?.decisions?.[0]?.id ?? "";
  });
  await expect(
    f.service.control(
      identity,
      record.id,
      { action: "answer", questionId, answer: "opt-allow" },
      chat,
    ),
  ).rejects.toThrow("Permission requests are answered by the person on the Workflows page.");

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

it("opens and deletes a chat draft from the Workflows page", async () => {
  const f = await fixture();
  const confirm = vi.fn(async () => true);
  await f.service.close();
  const service = f.open(undefined, undefined, confirm);
  const draft = await service.saveDraft(f.repo, { definition }, chat);
  const formId = randomUUID();
  const offered = (await service.request({
    action: "draftRepository",
    formId,
    draftId: draft.id,
  })) as WorkflowRepository;
  expect(offered.label).toContain("repo");
  const review = (await service.request({
    action: "review",
    formId,
    revision: 0,
    draft: { ...draft.definition, repositoryToken: offered.token },
  })) as WorkflowReview;
  const record = (await service.request({
    action: "start",
    formId,
    revision: 0,
    approvalId: review.approvalId,
    draftId: draft.id,
  })) as WorkflowRecord;
  expect(record.name).toBe("Chat workflow");
  const { identity } = await service.projectIdentity(f.repo);
  expect((await service.projectWorkflows(identity)).drafts).toEqual([]);
  await service.request({ action: "cancel", id: record.id });

  const other = await service.saveDraft(f.repo, { definition }, chat);
  await expect(
    service.request({ action: "deleteDraft", draftId: other.id, revision: 2 }),
  ).rejects.toThrow("Draft changed; current revision is 1.");
  expect(await service.request({ action: "deleteDraft", draftId: other.id, revision: 1 })).toBe(
    true,
  );
  expect(confirm).toHaveBeenCalledWith("Chat workflow");
  await expect(
    service.request({ action: "draftRepository", formId, draftId: other.id }),
  ).rejects.toThrow("This draft was started or deleted");
});
