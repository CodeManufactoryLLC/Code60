import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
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
  WorkflowTemplate,
  WorkflowTemplateFields,
} from "../bridge/index.js";
import { type CoreDeps, defaultDeps } from "../core/index.js";
import { workflowContext } from "./workflow-context.js";
import {
  DesktopWorkflows,
  type WorkflowProviderPorts,
  type WorkflowRecordProblem,
} from "./workflows.js";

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
  const open = (confirm?: (name: string) => Promise<boolean>) => {
    const service = new DesktopWorkflows(env, deps, pick, generate, providers, undefined, confirm);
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
  await vi.waitFor(() => expect(f.startAgent).toHaveBeenCalledTimes(1));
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
  await vi.waitFor(() => expect(f.startAgent).toHaveBeenCalledTimes(1));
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

  await vi.waitFor(() => expect(f.workerPrompts()).toBe(2));
  f.release();
  await vi.waitFor(async () => {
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
  await vi.waitFor(() => expect(f.workerPrompts()).toBe(1));
  // The coordinator works in the workflow's own checkout; the worker is in the lane's worktree.
  expect(f.startedSpecs[0]?.cwd).toBe(record.worktree);
  const lane = f.startedSpecs[1]?.cwd ?? "";
  expect(lane).not.toBe(record.worktree);
  expect(await readFile(join(lane, "new.txt"), "utf8")).toBe("untracked\n");
  f.release();
  await vi.waitFor(async () => {
    const read = (await f.service.request({ action: "read", id: record.id })) as WorkflowRead;
    expect(read.record.snapshot?.status).toBe("completed");
  }, STAGED_RUN_WAIT_MS);
  expect(f.coordinatorPoints).toEqual(["stage_start", "stage_barrier"]);
  expect(await readFile(join(record.worktree, "file.txt"), "utf8")).toBe("updated\n");
  expect(await readFile(join(f.repo, "file.txt"), "utf8")).toBe("saved\n");
  await vi.waitFor(() =>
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
  await vi.waitFor(() => expect(f.workerPrompts()).toBe(1));
  f.release();
  await vi.waitFor(async () => {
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
  await vi.waitFor(() => expect(f.workerPrompts()).toBe(1));
  f.release();
  await vi.waitFor(async () => {
    const read = (await f.service.request({ action: "read", id: record.id })) as WorkflowRead;
    expect(read.record.snapshot?.status).toBe("completed");
  }, STAGED_RUN_WAIT_MS);
  // The defaults of KB-ARCH-017 section 2.6 applied: no briefing and no check of the stage.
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
  await vi.waitFor(() => expect(f.workerPrompts()).toBe(1));
  f.release();
  await vi.waitFor(async () => {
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
  await vi.waitFor(() => expect(f.workerPrompts()).toBe(2), STAGED_RUN_WAIT_MS);
  const states = async () => {
    const read = (await f.service.request({ action: "read", id: record.id })) as WorkflowRead;
    return read.record.snapshot?.tasks.map((task) => task.state);
  };
  f.releaseTask("Second");
  await vi.waitFor(
    async () => expect(await states()).toEqual(["implementing", "accepted"]),
    STAGED_RUN_WAIT_MS,
  );
  f.releaseTask("First");
  await vi.waitFor(async () => {
    const read = (await f.service.request({ action: "read", id: record.id })) as WorkflowRead;
    expect(read.record.snapshot).toMatchObject({
      status: "completed",
      accepted: [{ name: "Second" }, { name: "First" }],
    });
  }, STAGED_RUN_WAIT_MS);
});

it("lists available providers and cancels running workflows cleanly", async () => {
  const f = await fixture();
  const list = (await f.service.request({ action: "list" })) as WorkflowList;
  expect(list.defaultProvider).toBe("codex");
  expect(list.providers.map((p) => p.id)).toEqual(["codex", "claude"]);
  const record = await f.start();
  await vi.waitFor(() => expect(f.startAgent).toHaveBeenCalledTimes(1));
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
  await vi.waitFor(() => expect(f.startAgent).toHaveBeenCalledTimes(1));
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
    await vi.waitFor(() => expect(f.generate).toHaveBeenCalled());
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
  await vi.waitFor(() => expect(f.workerPrompts()).toBe(1));
  await f.service.close();

  const restarted = f.open();
  await restarted.reconcileOnStartup();
  await vi.waitFor(() => expect(f.workerPrompts()).toBe(2));
  f.release();
  await vi.waitFor(async () => {
    const raw = JSON.parse(await readFile(join(restarted.root, "registry.json"), "utf8")) as {
      entries: WorkflowRecord[];
    };
    expect(raw.entries.find((entry) => entry.id === started.id)?.snapshot?.status).toBe(
      "completed",
    );
  });
}, 15_000);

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
