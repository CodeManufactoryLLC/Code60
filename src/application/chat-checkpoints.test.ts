import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { defaultDeps, TaskLoop } from "../core/index.js";
import { ChatCheckpoints } from "./chat-checkpoints.js";
import { writeRelayState } from "./relay-storage.js";

// Match TaskLoop's real-Git allowance, including native private writes on Windows.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

const git = defaultDeps().git;
const tasks = git.tasks;
if (!tasks) throw new Error("Task Git unavailable");
const taskGit = tasks;
let root: string;
let checkpoints: ChatCheckpoints;
let nextWorker = 0;
const command = (cwd: string, ...args: string[]) =>
  execFileSync(
    "git",
    ["-c", `core.hooksPath=${join(root, "no-hooks")}`, "-c", "commit.gpgsign=false", ...args],
    {
      cwd,
      encoding: "utf8",
    },
  ).trim();
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "code60-checkpoints-")));
  checkpoints = await ChatCheckpoints.open(join(root, "checkpoints"), taskGit);
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});
async function project(name: string) {
  const directory = join(root, name);
  await mkdir(directory);
  command(directory, "init", "-q");
  command(directory, "config", "core.autocrlf", "false");
  command(directory, "config", "user.name", "Test");
  command(directory, "config", "user.email", "test@example.invalid");
  await writeFile(join(directory, "file.txt"), "before\n");
  command(directory, "add", ".");
  command(directory, "commit", "-qm", "baseline");
  return directory;
}
const begin = () =>
  checkpoints.begin({
    runId: "chat",
    turn: 1,
    text: "Change the files",
    before: 4,
    taskCount: 0,
  });
async function associate(id: string, store = checkpoints) {
  await store.integrate(
    new TaskLoop(root, join(root, "associations"), taskGit),
    async () => ({
      format: 1,
      id: randomUUID(),
      taskId: randomUUID(),
      revisionId: id,
      identity: "",
      status: "prepared",
      changes: [],
      conflicts: [],
      sources: [],
      previousSources: [],
    }),
    () => {},
  );
}
it("retains bounded request associations across checkpoints and reopening", async () => {
  await begin();
  const firstSource = randomUUID();
  await associate(firstSource);
  await checkpoints.begin({ runId: "chat", turn: 2, text: "Next", before: 8, taskCount: 1 });
  const nextSource = randomUUID();
  await associate(nextSource);
  await associate(firstSource);
  checkpoints = await ChatCheckpoints.open(checkpoints.root, taskGit);
  expect(checkpoints.requestForSource(firstSource)).toEqual({ chatId: "chat", turn: 1 });
  expect(checkpoints.requestForSource(nextSource)).toEqual({ chatId: "chat", turn: 2 });
  expect(checkpoints.requestForSource(randomUUID())).toBeUndefined();
});
it("retains the original saved-code references through reopening and conversation-only Undo", async () => {
  const references = [
    {
      reviewId: randomUUID(),
      revisionId: randomUUID(),
      fileKey: "worker:file.ts",
      side: "original" as const,
      start: 2,
      end: 4,
    },
  ];
  const id = await checkpoints.begin({
    runId: "chat",
    turn: 1,
    text: "Original correction",
    references,
    before: 0,
    taskCount: 0,
  });
  checkpoints = await ChatCheckpoints.open(checkpoints.root, taskGit);
  expect((await checkpoints.restore(id, 2)).references).toEqual(references);
});
it("reads past the plans an earlier Code60 saved and still undoes to their requests", async () => {
  await begin();
  const id = await checkpoints.begin({
    runId: "chat",
    turn: 2,
    text: "Second request",
    before: 8,
    taskCount: 1,
  });
  const path = join(checkpoints.root, "state.json");
  const state = JSON.parse(await readFile(path, "utf8"));
  const plans = [{ id: randomUUID(), title: "Old plan", state: "accepted", tasks: [{ n: 1 }] }];
  state.latest.plans = plans;
  state.previous[0].plans = plans;
  await writeFile(path, `${JSON.stringify(state)}\n`);
  checkpoints = await ChatCheckpoints.open(checkpoints.root, taskGit);
  expect(checkpoints.latest).toMatchObject({ id, text: "Second request", before: 8 });
  expect(await checkpoints.restore(id, 9)).toMatchObject({ id, phase: "restored", before: 8 });
  await checkpoints.complete(id);
  // The next request saves none of its own, and the state still opens.
  const next = await checkpoints.begin({
    runId: "chat",
    turn: 3,
    text: "Third request",
    before: 9,
    taskCount: 1,
  });
  checkpoints = await ChatCheckpoints.open(checkpoints.root, taskGit);
  expect(checkpoints.latest).toMatchObject({ id: next, plans: [] });
});
it("keeps who set the title through reopening and Undo", async () => {
  const id = await checkpoints.begin({
    runId: "chat",
    turn: 1,
    text: "Rename me",
    before: 0,
    taskCount: 0,
    title: "My own title",
    titleSource: "person",
  });
  checkpoints = await ChatCheckpoints.open(checkpoints.root, taskGit);
  expect(checkpoints.latest).toMatchObject({ title: "My own title", titleSource: "person" });
  expect(await checkpoints.restore(id, 2)).toMatchObject({
    phase: "restored",
    title: "My own title",
    titleSource: "person",
  });
});
it("restores a checkpoint saved before titles recorded who set them", async () => {
  const id = await checkpoints.begin({
    runId: "chat",
    turn: 1,
    text: "Older request",
    before: 0,
    taskCount: 0,
    title: "Older title",
  });
  expect(await readFile(join(checkpoints.root, "state.json"), "utf8")).not.toContain("titleSource");
  checkpoints = await ChatCheckpoints.open(checkpoints.root, taskGit);
  const restored = await checkpoints.restore(id, 2);
  expect(restored).toMatchObject({ phase: "restored", title: "Older title" });
  expect(restored.titleSource).toBeUndefined();
});
it("persists worker rewind boundaries before execution ownership can be forgotten", async () => {
  const id = await checkpoints.begin({
    runId: "chat",
    turn: 3,
    text: "Undo this worker request",
    before: 10,
    taskCount: 1,
    workers: [{ runId: "surviving-worker", turn: 2 }],
  });
  await checkpoints.retainWorkers(id, ["surviving-worker", "new-worker"]);
  checkpoints = await ChatCheckpoints.open(checkpoints.root, taskGit);
  await checkpoints.restore(id, 20);
  checkpoints = await ChatCheckpoints.open(checkpoints.root, taskGit);
  expect(checkpoints.pendingRewind).toBe(true);
  expect(checkpoints.undoTarget?.workers).toEqual([
    { runId: "surviving-worker", turn: 2 },
    { runId: "new-worker", turn: 0 },
  ]);
});
it("counts unchanged direct contents toward the combined current-folder Undo bound", async () => {
  const second = join(root, "large-b");
  const targets = [join(root, "large-a"), second];
  for (const target of targets) {
    await mkdir(target);
    await writeFile(join(target, "large.bin"), Buffer.alloc(16_777_216, 1));
  }
  const id = await checkpoints.begin({
    runId: "chat",
    turn: 1,
    text: "Bounded targets",
    before: 0,
    taskCount: 0,
    directProjects: targets,
  });
  await writeFile(join(second, "extra.txt"), "x");
  await expect(checkpoints.restore(id, 1)).rejects.toThrow("32 MiB");
  expect(checkpoints.latest?.phase).toBe("active");
  expect(await readFile(join(second, "extra.txt"), "utf8")).toBe("x");
}, 10_000);
it("deduplicates direct preimages, survives restart without Git and restores repeated request boundaries", async () => {
  const directory = join(root, "plain");
  await mkdir(directory);
  await writeFile(join(directory, "file.txt"), "original");
  await writeFile(join(directory, "stable.bin"), Buffer.alloc(1_048_576, 7));
  checkpoints = await ChatCheckpoints.open(join(root, "plain-checkpoints"));
  const first = await begin();
  await checkpoints.coverDirect(directory, () => {});
  expect(checkpoints.latest?.direct[0]?.bytes).toBeGreaterThan(1_048_576);
  await writeFile(join(directory, "file.txt"), "after first request");
  const second = await checkpoints.begin({
    runId: "chat",
    turn: 2,
    text: "Second",
    before: 8,
    taskCount: 1,
    directProjects: [directory],
  });
  expect(checkpoints.latest?.direct[0]?.bytes).toBeLessThan(1024);
  await writeFile(join(directory, "file.txt"), "after second request");
  checkpoints = await ChatCheckpoints.open(checkpoints.root);
  expect(await readFile(join(directory, "file.txt"), "utf8")).toBe("after second request");
  await checkpoints.restore(second, 12);
  await checkpoints.complete(second);
  expect(await readFile(join(directory, "file.txt"), "utf8")).toBe("after first request");
  expect(checkpoints.undoTarget?.id).toBe(first);
  await checkpoints.restore(first, 12);
  expect(await readFile(join(directory, "file.txt"), "utf8")).toBe("original");
});
it.each([false, true])(
  "consolidates nested isolated inverses with direct coverage enrolled after earlier writes: %s",
  async (earlier) => {
    const parent = join(root, "parent");
    await mkdir(parent);
    const child = await project("parent/child");
    const head = command(child, "rev-parse", "HEAD");
    const index = await readFile(join(child, ".git", "index"));
    const id = await begin();
    if (earlier) {
      const { loop, operation } = await proposal(child, "earlier isolated\n");
      await checkpoints.integrate(
        loop,
        async () => operation,
        () => {},
      );
    }
    await checkpoints.coverDirect(parent, () => {});
    const { loop, operation } = await proposal(child, "later isolated\n");
    await checkpoints.integrate(
      loop,
      async () => operation,
      () => {},
    );
    await writeFile(join(parent, "manual.txt"), "manual edits are covered too");
    checkpoints = await ChatCheckpoints.open(checkpoints.root, taskGit);
    await checkpoints.restore(id, 12);
    expect(checkpoints.latest?.restores).toHaveLength(1);
    expect(await readFile(join(child, "file.txt"), "utf8")).toBe("before\n");
    await expect(readFile(join(parent, "manual.txt"))).rejects.toMatchObject({ code: "ENOENT" });
    expect(command(child, "rev-parse", "HEAD")).toBe(head);
    expect(await readFile(join(child, ".git", "index"))).toEqual(index);
  },
);

it.each(["prepared", "applied"] as const)(
  "recovers an inverse lock retained around its %s status write",
  async (status) => {
    const directory = await project("locked");
    const id = await begin();
    const { loop, operation } = await proposal(directory, "after\n");
    await checkpoints.integrate(
      loop,
      async () => operation,
      () => {},
    );
    const interrupt = vi
      .spyOn(TaskLoop.prototype, "execute")
      .mockRejectedValueOnce(new Error("Stopped before inverse execution"));
    await expect(checkpoints.restore(id, 12)).rejects.toThrow("Stopped");
    interrupt.mockRestore();
    const entry = checkpoints.latest?.restores[0];
    if (!entry) throw new Error("Missing inverse");
    const inverseLoop = new TaskLoop(entry.project, entry.root, taskGit);
    const inverse = await inverseLoop.proposal(entry.taskId, entry.operationId);
    inverse.status = status;
    if (status === "applied") await writeFile(join(directory, "file.txt"), "before\n");
    await writeFile(join(entry.root, `${inverse.id}.op`), JSON.stringify(inverse));
    await writeFile(
      await taskGit.lockPath(directory),
      JSON.stringify({
        pid: process.pid,
        taskId: id,
        operation: inverse.id,
        root: createHash("sha256").update(entry.root).digest("hex"),
      }),
    );
    checkpoints = await ChatCheckpoints.open(checkpoints.root, taskGit);
    await checkpoints.restore(id, 12);
    expect(await readFile(join(directory, "file.txt"), "utf8")).toBe("before\n");
    expect(await inverseLoop.pendingOperation(id)).toBeNull();
    await checkpoints.complete(id);
    await begin();
  },
);

it("preflights mixed direct and isolated targets before restoring either", async () => {
  const a = await project("direct"),
    b = await project("isolated");
  const id = await begin();
  await checkpoints.coverDirect(a, () => {});
  await writeFile(join(a, "file.txt"), "direct result");
  const { loop, operation } = await proposal(b, "isolated result");
  await checkpoints.integrate(
    loop,
    async () => operation,
    () => {},
  );
  await writeFile(join(b, "file.txt"), "conflicting manual change");
  await expect(checkpoints.restore(id, 12)).rejects.toThrow("blocked");
  expect(await readFile(join(a, "file.txt"), "utf8")).toBe("direct result");
  expect(await readFile(join(b, "file.txt"), "utf8")).toBe("conflicting manual change");
  await writeFile(join(b, "file.txt"), "isolated result");
  await checkpoints.restore(id, 12);
  for (const directory of [a, b])
    expect(await readFile(join(directory, "file.txt"), "utf8")).toBe("before\n");
});
it("deduplicates covered nested targets and refuses a late parent before editable launch", async () => {
  const parent = join(root, "nested-parent"),
    child = join(parent, "child");
  await mkdir(child, { recursive: true });
  await writeFile(join(child, "file.txt"), "before");
  const id = await checkpoints.begin({
    runId: "chat",
    turn: 1,
    text: "Nested targets",
    before: 0,
    taskCount: 0,
    directProjects: [child, parent],
  });
  expect(checkpoints.latest?.direct.map((entry) => entry.project)).toEqual([parent]);
  await checkpoints.coverDirect(child, () => {});
  expect(checkpoints.latest?.direct).toHaveLength(1);
  await writeFile(join(child, "file.txt"), "after");
  await checkpoints.restore(id, 1);
  await checkpoints.complete(id);
  await begin();
  await checkpoints.coverDirect(child, () => {});
  await expect(checkpoints.coverDirect(parent, () => {})).rejects.toThrow("Cannot enlarge");
  expect(checkpoints.latest?.direct.map((entry) => entry.project)).toEqual([child]);
  expect(await readFile(join(child, "file.txt"), "utf8")).toBe("before");
});
it("requires explicit restart recovery after a mixed folder and Git restore is interrupted", async () => {
  const a = join(root, "plain");
  await mkdir(a);
  await writeFile(join(a, "file.txt"), "before\n");
  const b = await project("isolated");
  const id = await begin();
  await checkpoints.coverDirect(a, () => {});
  await writeFile(join(a, "file.txt"), "direct result");
  const { loop, operation } = await proposal(b, "isolated result");
  await checkpoints.integrate(
    loop,
    async () => operation,
    () => {},
  );
  const execute = TaskLoop.prototype.execute;
  const interrupt = vi.spyOn(TaskLoop.prototype, "execute").mockImplementation(function (
    this: TaskLoop,
    ...args
  ) {
    if (this.project === a && this.root.startsWith(checkpoints.root))
      return Promise.reject(new Error("Interrupted folder restore"));
    return execute.apply(this, args);
  });
  await expect(checkpoints.restore(id, 12)).rejects.toThrow("Interrupted folder restore");
  interrupt.mockRestore();
  expect(await readFile(join(a, "file.txt"), "utf8")).toBe("direct result");
  expect(await readFile(join(b, "file.txt"), "utf8")).toBe("before\n");
  checkpoints = await ChatCheckpoints.open(checkpoints.root, taskGit);
  expect(checkpoints.latest?.phase).toBe("undoing");
  expect(await readFile(join(a, "file.txt"), "utf8")).toBe("direct result");
  await expect(begin()).rejects.toThrow("interrupted Undo");
  await checkpoints.restore(id, 12);
  await checkpoints.complete(id);
  expect(await readFile(join(a, "file.txt"), "utf8")).toBe("before\n");
});
async function proposal(directory: string, text: string) {
  const id = randomUUID();
  const loop = new TaskLoop(directory, join(root, randomUUID()), taskGit);
  const base = await loop.baseline(id);
  const worker = join(root, `worker-${++nextWorker}`);
  await git.addWorktree({
    repoDir: directory,
    path: worker,
    branch: `code60/worker-${nextWorker}`,
    base,
  });
  await writeFile(join(worker, "file.txt"), text);
  const operation = await loop.prepare(id, randomUUID(), [
    {
      runId: `worker-${nextWorker}`,
      base,
      commit: await taskGit.snapshot(worker),
    },
  ]);
  return { loop, operation };
}
it("persists a zero-edit checkpoint and rewinds its transcript/source boundary idempotently", async () => {
  const id = await begin();
  const source = randomUUID();
  await associate(source);
  checkpoints = await ChatCheckpoints.open(checkpoints.root, taskGit);
  const restored = await checkpoints.restore(id, 12);
  expect(restored).toMatchObject({ phase: "restored", text: "Change the files" });
  expect(checkpoints.hidden.has(source)).toBe(true);
  expect(checkpoints.visible("chat", 3)).toBe(true);
  expect(checkpoints.visible("chat", 4)).toBe(false);
  expect(checkpoints.visible("chat", 12)).toBe(true);
  expect(checkpoints.visible("another-chat", 4)).toBe(true);
  await expect(checkpoints.restore(id, 20)).resolves.toEqual(restored);
  await expect(associate(randomUUID())).rejects.toThrow("no longer writable");
  expect(checkpoints.latest?.sources).toEqual([source]);
});
it("automatically integrates and restores two targets without changing their indexes or HEADs", async () => {
  const a = await project("a"),
    b = await project("b");
  const identity = [await taskGit.identity(a), await taskGit.identity(b)];
  const id = await begin();
  for (const directory of [a, b]) {
    const { loop, operation } = await proposal(directory, "after\n");
    await checkpoints.integrate(
      loop,
      async () => operation,
      () => {},
    );
    expect(await readFile(join(directory, "file.txt"), "utf8")).toBe("after\n");
  }
  checkpoints = await ChatCheckpoints.open(checkpoints.root, taskGit);
  await checkpoints.restore(id, 12);
  for (const [index, directory] of [a, b].entries()) {
    expect(await readFile(join(directory, "file.txt"), "utf8")).toBe("before\n");
    expect(await taskGit.identity(directory)).toBe(identity[index]);
  }
});
it("keeps inverse journals within the Windows helper path limit beneath deep chat storage", async () => {
  const directory = await project("deep");
  // Project chats keep checkpoints several generated directories below the database.
  const parent = join(root, "c".repeat(Math.max(1, 185 - root.length - "/checkpoints".length - 1)));
  await mkdir(parent);
  checkpoints = await ChatCheckpoints.open(join(parent, "checkpoints"), taskGit);
  const id = await begin();
  const { loop, operation } = await proposal(directory, "after\n");
  await checkpoints.integrate(
    loop,
    async () => operation,
    () => {},
  );
  await checkpoints.restore(id, 12);
  expect(await readFile(join(directory, "file.txt"), "utf8")).toBe("before\n");
  const entry = checkpoints.latest?.restores[0];
  if (!entry) throw new Error("Missing inverse");
  expect(join(entry.root, `${randomUUID()}.tmp`).length).toBeLessThan(248);
});
it("preflights all targets and preserves both if one has conflicting newer edits", async () => {
  const a = await project("a"),
    b = await project("b");
  const id = await begin();
  for (const directory of [a, b]) {
    const { loop, operation } = await proposal(directory, "after\n");
    await checkpoints.integrate(
      loop,
      async () => operation,
      () => {},
    );
  }
  await writeFile(join(b, "file.txt"), "manual edit\n");
  await expect(checkpoints.restore(id, 12)).rejects.toThrow("newer edits");
  expect(await readFile(join(a, "file.txt"), "utf8")).toBe("after\n");
  expect(await readFile(join(b, "file.txt"), "utf8")).toBe("manual edit\n");
  expect(checkpoints.latest?.phase).toBe("active");
});
it("keeps durable intent when integration fails and never treats an unexecuted proposal as edits", async () => {
  const directory = await project("a");
  const id = await begin();
  const { loop, operation } = await proposal(directory, "after\n");
  vi.spyOn(loop, "execute").mockRejectedValueOnce(new Error("Synthetic interrupted integration"));
  await expect(
    checkpoints.integrate(
      loop,
      async () => operation,
      () => {},
    ),
  ).rejects.toThrow("interrupted");
  checkpoints = await ChatCheckpoints.open(checkpoints.root, taskGit);
  expect(checkpoints.latest?.operations).toHaveLength(1);
  await checkpoints.restore(id, 12);
  expect(await readFile(join(directory, "file.txt"), "utf8")).toBe("before\n");
});
it("charges prepared journals durably even when authority expires before integration", async () => {
  const directory = await project("quota");
  await begin();
  const { loop, operation } = await proposal(directory, "after\n");
  const valid = vi
    .fn()
    .mockImplementationOnce(() => {})
    .mockImplementation(() => {
      throw new Error("Expired authority");
    });
  await expect(
    checkpoints.integrate(
      loop,
      (available, reserve) =>
        loop.prepare(
          operation.taskId,
          operation.revisionId,
          operation.sources,
          undefined,
          available,
          reserve,
        ),
      valid,
    ),
  ).rejects.toThrow("Expired authority");
  const saved = JSON.parse(await readFile(join(checkpoints.root, "state.json"), "utf8"));
  expect(saved.recordedBytes).toBeGreaterThan(Buffer.byteLength(JSON.stringify(operation)));
  checkpoints = await ChatCheckpoints.open(checkpoints.root, taskGit);
  expect(checkpoints.latest?.operations).toEqual([]);
  expect(await readFile(join(directory, "file.txt"), "utf8")).toBe("before\n");
});
it("rejects changed metadata rather than overwriting a successor's checkpoint", async () => {
  const stale = await ChatCheckpoints.open(checkpoints.root, taskGit);
  const id = await begin();
  await expect(
    stale.begin({ runId: "chat", turn: 2, text: "stale", before: 10, taskCount: 0 }),
  ).rejects.toThrow("already exists");
  const current = await ChatCheckpoints.open(checkpoints.root, taskGit);
  expect(current.latest?.id).toBe(id);
  await associate(randomUUID());
  await expect(associate(randomUUID(), current)).rejects.toThrow("metadata changed");
});
it("rejects stale restoration requests and late integration after restoration", async () => {
  const directory = await project("a");
  const id = await begin();
  const { loop, operation } = await proposal(directory, "after\n");
  await expect(checkpoints.restore(randomUUID(), 12)).rejects.toThrow("no longer the latest");
  await checkpoints.restore(id, 12);
  await expect(
    checkpoints.integrate(
      loop,
      async () => operation,
      () => {},
    ),
  ).rejects.toThrow("no longer writable");
  expect(await readFile(join(directory, "file.txt"), "utf8")).toBe("before\n");
});
it("binds a capture crossing a new Send to the latest checkpoint at actual integration", async () => {
  const directory = await project("a");
  await begin();
  const { loop, operation } = await proposal(directory, "after\n");
  const latest = await checkpoints.begin({
    runId: "chat",
    turn: 2,
    text: "Next request",
    before: 10,
    taskCount: 1,
  });
  await checkpoints.integrate(
    loop,
    async () => operation,
    () => {},
  );
  expect(checkpoints.latest?.id).toBe(latest);
  expect(checkpoints.requestForSource(operation.revisionId)).toEqual({ chatId: "chat", turn: 2 });
  expect(await readFile(join(directory, "file.txt"), "utf8")).toBe("after\n");
});
it("rejects an exhausted journal budget before another preparation or checkout write", async () => {
  const directory = await project("a");
  await begin();
  const { loop, operation } = await proposal(directory, "after\n");
  const path = join(checkpoints.root, "state.json");
  const saved = JSON.parse(await readFile(path, "utf8"));
  await writeFile(path, JSON.stringify({ ...saved, recordedBytes: 268_435_456 }));
  checkpoints = await ChatCheckpoints.open(checkpoints.root, taskGit);
  const prepare = vi.fn().mockResolvedValue(operation);
  await expect(checkpoints.integrate(loop, prepare, () => {})).rejects.toThrow("256 MiB");
  expect(prepare).not.toHaveBeenCalled();
  expect(await readFile(join(directory, "file.txt"), "utf8")).toBe("before\n");
});
it("requires explicit completion after file restoration and permits repeated message Undo", async () => {
  const first = await begin();
  const second = await checkpoints.begin({
    runId: "chat",
    turn: 2,
    text: "Second request",
    before: 10,
    taskCount: 1,
  });
  await checkpoints.restore(second, 20);
  checkpoints = await ChatCheckpoints.open(checkpoints.root, taskGit);
  expect(checkpoints.pendingRewind).toBe(true);
  expect(checkpoints.undoTarget?.id).toBe(second);
  await expect(begin()).rejects.toThrow("interrupted Undo");
  await checkpoints.complete(second);
  expect(checkpoints.undoTarget?.id).toBe(first);
  await checkpoints.restore(first, 20);
  expect(checkpoints.visible("chat", 4)).toBe(false);
  await checkpoints.complete(first);
  expect(checkpoints.undoTarget).toBeNull();
});
it("pins native checkout identities and refuses replacement even when the file bytes match", async () => {
  const directory = await project("a");
  const id = await begin();
  const { loop, operation } = await proposal(directory, "after\n");
  await checkpoints.integrate(
    loop,
    async () => operation,
    () => {},
  );
  await rename(directory, `${directory}-saved`);
  await mkdir(directory);
  await writeFile(join(directory, "file.txt"), "after\n");
  await expect(checkpoints.restore(id, 12)).rejects.toThrow("replaced");
  expect(await readFile(join(directory, "file.txt"), "utf8")).toBe("after\n");
  expect(await readFile(join(`${directory}-saved`, "file.txt"), "utf8")).toBe("after\n");
});
it("persists a half-finished multi-target restore and resumes explicitly without replaying finished writes", async () => {
  const a = await project("a"),
    b = await project("b");
  const id = await begin();
  for (const directory of [a, b]) {
    const { loop, operation } = await proposal(directory, "after\n");
    await checkpoints.integrate(
      loop,
      async () => operation,
      () => {},
    );
  }
  const execute = TaskLoop.prototype.execute;
  const interrupt = vi.spyOn(TaskLoop.prototype, "execute").mockImplementation(function (
    this: TaskLoop,
    ...args
  ) {
    if (this.project === b && this.root.startsWith(checkpoints.root))
      return Promise.reject(new Error("Synthetic interruption"));
    return execute.apply(this, args);
  });
  await expect(checkpoints.restore(id, 12)).rejects.toThrow("interruption");
  interrupt.mockRestore();
  expect(checkpoints.latest?.phase).toBe("undoing");
  expect(await readFile(join(a, "file.txt"), "utf8")).toBe("before\n");
  expect(await readFile(join(b, "file.txt"), "utf8")).toBe("after\n");
  checkpoints = await ChatCheckpoints.open(checkpoints.root, taskGit);
  await expect(begin()).rejects.toThrow("interrupted Undo");
  const completed = vi.spyOn(TaskLoop.prototype, "execute");
  await checkpoints.restore(id, 12);
  expect(
    completed.mock.contexts.filter((loop) => loop instanceof TaskLoop && loop.project === a),
  ).toHaveLength(0);
  completed.mockRestore();
  expect(await readFile(join(b, "file.txt"), "utf8")).toBe("before\n");
});
it("withdraws an undelivered request's checkpoint but never one that recorded work", async () => {
  const a = await project("a");
  const first = await begin();
  const second = await checkpoints.begin({
    runId: "chat",
    turn: 2,
    text: "Never delivered",
    before: 8,
    taskCount: 1,
  });
  await checkpoints.abandon(second);
  expect(checkpoints.undoTarget?.id).toBe(first);
  // The withdrawal is durable.
  checkpoints = await ChatCheckpoints.open(checkpoints.root, taskGit);
  expect(checkpoints.undoTarget?.id).toBe(first);
  // A request whose work was recorded keeps its checkpoint.
  const third = await checkpoints.begin({
    runId: "chat",
    turn: 2,
    text: "Delivered",
    before: 8,
    taskCount: 1,
  });
  const { loop, operation } = await proposal(a, "after\n");
  await checkpoints.integrate(
    loop,
    async () => operation,
    () => {},
  );
  await checkpoints.abandon(third);
  expect(checkpoints.undoTarget?.id).toBe(third);
  // Withdrawing an older id is ignored.
  await checkpoints.abandon(first);
  expect(checkpoints.undoTarget?.id).toBe(third);
});
it("finishes a failed Undo whose files were already restored by hand instead of blocking forever", async () => {
  const a = await project("a");
  const id = await begin();
  const { loop: worker, operation } = await proposal(a, "after\n");
  await checkpoints.integrate(
    worker,
    async () => operation,
    () => {},
  );
  const interrupt = vi
    .spyOn(TaskLoop.prototype, "execute")
    .mockRejectedValueOnce(new Error("Stopped"));
  await expect(checkpoints.restore(id, 12)).rejects.toThrow("Stopped");
  interrupt.mockRestore();
  const entry = checkpoints.latest?.restores[0];
  if (!entry) throw new Error("Missing inverse intent");
  const loop = new TaskLoop(entry.project, entry.root, taskGit);
  // Reproduce a crash part-way through the inverse write: the journal says "applying" and the
  // file already holds the pre-turn content. Real recovery then rolls back and marks it failed.
  const inverse = await loop.proposal(entry.taskId, entry.operationId);
  inverse.status = "applying";
  inverse.direction = "apply";
  await writeFile(join(entry.root, `${inverse.id}.op`), JSON.stringify(inverse));
  const change = inverse.changes[0];
  if (!change?.after) throw new Error("Missing inverse content");
  await writeFile(join(a, change.path), Buffer.from(change.after.data, "base64"));
  await writeFile(
    await taskGit.lockPath(a),
    JSON.stringify({
      pid: process.pid,
      taskId: id,
      operation: inverse.id,
      root: createHash("sha256").update(entry.root).digest("hex"),
    }),
  );
  await loop.execute(entry.taskId, entry.operationId, "recover");
  expect((await loop.proposal(entry.taskId, entry.operationId)).status).toBe("failed");
  expect(await readFile(join(a, "file.txt"), "utf8")).toBe("after\n");
  // The person restores the file themselves (for example with git checkout) before retrying.
  command(a, "checkout", "--", "file.txt");
  expect(await readFile(join(a, "file.txt"), "utf8")).toBe("before\n");
  checkpoints = await ChatCheckpoints.open(checkpoints.root, taskGit);
  const restored = await checkpoints.restore(id, 12);
  expect(restored.phase).toBe("restored");
  expect(await readFile(join(a, "file.txt"), "utf8")).toBe("before\n");
  await checkpoints.complete(id);
  // New messages are accepted again.
  await expect(begin()).resolves.toEqual(expect.any(String));
});
it("recovers a partially written inverse journal without overwriting newer files in another target", async () => {
  const a = await project("a"),
    b = await project("b");
  const id = await begin();
  for (const directory of [a, b]) {
    const { loop, operation } = await proposal(directory, "after\n");
    await checkpoints.integrate(
      loop,
      async () => operation,
      () => {},
    );
  }
  const interrupt = vi
    .spyOn(TaskLoop.prototype, "execute")
    .mockRejectedValueOnce(new Error("Stopped"));
  await expect(checkpoints.restore(id, 12)).rejects.toThrow("Stopped");
  interrupt.mockRestore();
  const entry = checkpoints.latest?.restores[0];
  if (!entry) throw new Error("Missing inverse intent");
  const loop = new TaskLoop(entry.project, entry.root, taskGit);
  const inverse = await loop.proposal(entry.taskId, entry.operationId);
  inverse.status = "applying";
  inverse.direction = "apply";
  await writeFile(join(entry.root, `${inverse.id}.op`), JSON.stringify(inverse));
  const change = inverse.changes[0];
  if (!change?.after) throw new Error("Missing inverse content");
  await writeFile(join(a, change.path), Buffer.from(change.after.data, "base64"));
  await writeFile(
    await taskGit.lockPath(a),
    JSON.stringify({
      pid: process.pid,
      taskId: id,
      operation: inverse.id,
      root: createHash("sha256").update(entry.root).digest("hex"),
    }),
  );
  await writeFile(join(b, "file.txt"), "newer manual edit\n");
  checkpoints = await ChatCheckpoints.open(checkpoints.root, taskGit);
  await expect(checkpoints.restore(id, 12)).rejects.toThrow("Newer edits");
  expect(await readFile(join(a, "file.txt"), "utf8")).toBe("before\n");
  expect(await readFile(join(b, "file.txt"), "utf8")).toBe("newer manual edit\n");
  await writeFile(join(b, "file.txt"), "after\n");
  await checkpoints.restore(id, 12);
  expect(await readFile(join(a, "file.txt"), "utf8")).toBe("before\n");
  expect(await readFile(join(b, "file.txt"), "utf8")).toBe("before\n");
}); // File default: sibling two-target restores took 15-19 s on Windows CI.

// The 100 earlier-checkpoint limit trims the oldest instead of refusing a request.
const savedState = async (store = checkpoints) =>
  JSON.parse(await readFile(join(store.root, "state.json"), "utf8")) as {
    previous: { id: string; direct: { baseline: string }[] }[];
    latest: { id: string } | null;
    recordedBytes: number;
    hidden: string[];
    ranges: unknown[];
  };
const request = (turn: number, directProjects?: string[]) =>
  checkpoints.begin({
    runId: "chat",
    turn,
    text: `Request ${turn}`,
    before: turn,
    taskCount: 0,
    ...(directProjects ? { directProjects } : {}),
  });
const exists = (path: string) =>
  readFile(path).then(
    () => true,
    (error) => {
      if (error.code === "ENOENT") return false;
      throw error;
    },
  );
const sha = (text: string) => createHash("sha256").update(text).digest("hex");
/** The bytes capture charged for a stored folder file: its JSON without the trailing newline. */
const charge = async (path: string) =>
  Buffer.byteLength(JSON.stringify(JSON.parse(await readFile(path, "utf8"))));

/**
 * Request 1 captures a folder with a unique and a shared file, request 2 captures it again after
 * the unique file changed, then 99 more requests fill the 100 earlier checkpoints.
 */
async function filledWithBaselines() {
  const directory = join(root, "plain");
  await mkdir(directory);
  await writeFile(join(directory, "shared.txt"), "shared contents");
  await writeFile(join(directory, "unique.txt"), "first unique contents");
  checkpoints = await ChatCheckpoints.open(join(root, "plain-checkpoints"));
  const first = await request(1, [directory]);
  await writeFile(join(directory, "unique.txt"), "second unique contents");
  const second = await request(2, [directory]);
  for (let turn = 3; turn <= 101; turn++) await request(turn);
  const state = await savedState();
  expect(state.previous).toHaveLength(100);
  const folders = join(checkpoints.root, "folders");
  const baseline = (id: string) => {
    const entry = [...state.previous].find((checkpoint) => checkpoint.id === id);
    const value = entry?.direct[0]?.baseline;
    if (!value) throw new Error("Missing baseline");
    return join(folders, `${value}.json`);
  };
  return {
    directory,
    first,
    second,
    firstManifest: baseline(first),
    secondManifest: baseline(second),
    uniqueBlob: join(folders, `${sha("first unique contents")}.json`),
    sharedBlob: join(folders, `${sha("shared contents")}.json`),
  };
}

it("accepts request 101 and later, dropping the oldest earlier checkpoints", async () => {
  const ids: string[] = [];
  for (let turn = 1; turn <= 101; turn++) ids.push(await request(turn));
  expect((await savedState()).previous).toHaveLength(100);
  ids.push(await request(102));
  ids.push(await request(103));
  const state = await savedState();
  expect(state.previous.map((entry) => entry.id)).toEqual(ids.slice(2, 102));
  expect(state.latest?.id).toBe(ids[102]);
  checkpoints = await ChatCheckpoints.open(checkpoints.root, taskGit);
  await expect(request(104)).resolves.toEqual(expect.any(String));
  expect((await savedState()).previous).toHaveLength(100);
});

it("finds no request for a source that only a dropped checkpoint owned", async () => {
  await request(1);
  const droppedSource = randomUUID();
  await associate(droppedSource);
  await request(2);
  const keptSource = randomUUID();
  await associate(keptSource);
  for (let turn = 3; turn <= 101; turn++) await request(turn);
  expect(checkpoints.requestForSource(droppedSource)).toEqual({ chatId: "chat", turn: 1 });
  await request(102);
  expect((await savedState()).previous).toHaveLength(100);
  expect(checkpoints.requestForSource(droppedSource)).toBeUndefined();
  expect(checkpoints.requestForSource(keptSource)).toEqual({ chatId: "chat", turn: 2 });
  checkpoints = await ChatCheckpoints.open(checkpoints.root, taskGit);
  expect(checkpoints.requestForSource(droppedSource)).toBeUndefined();
  expect(checkpoints.requestForSource(keptSource)).toEqual({ chatId: "chat", turn: 2 });
});

it("integrates a source again without error after its only checkpoint was dropped", async () => {
  await request(1);
  const droppedSource = randomUUID();
  await associate(droppedSource);
  for (let turn = 2; turn <= 102; turn++) await request(turn);
  expect(checkpoints.requestForSource(droppedSource)).toBeUndefined();
  // integrate() calls requestForSource() and must treat the dropped source as new.
  await expect(associate(droppedSource)).resolves.toBeUndefined();
  expect(checkpoints.requestForSource(droppedSource)).toEqual({ chatId: "chat", turn: 102 });
  checkpoints = await ChatCheckpoints.open(checkpoints.root, taskGit);
  expect(checkpoints.requestForSource(droppedSource)).toEqual({ chatId: "chat", turn: 102 });
});

it("undoes recent requests exactly as before once older checkpoints were dropped", async () => {
  const ids: string[] = [];
  for (let turn = 1; turn <= 103; turn++) ids.push(await request(turn));
  const [newest, earlier] = [ids[102], ids[101]];
  if (!newest || !earlier) throw new Error("Missing requests");
  expect(checkpoints.undoTarget?.id).toBe(newest);
  await expect(checkpoints.restore(newest, 200)).resolves.toMatchObject({
    phase: "restored",
    text: "Request 103",
  });
  await checkpoints.complete(newest);
  expect(checkpoints.undoTarget?.id).toBe(earlier);
  await expect(checkpoints.restore(earlier, 200)).resolves.toMatchObject({
    phase: "restored",
    text: "Request 102",
  });
  expect(checkpoints.visible("chat", 102)).toBe(false);
});

it("deletes a dropped checkpoint's baseline and unshared blobs and lowers recorded bytes", async () => {
  const saved = await filledWithBaselines();
  const freed = (await charge(saved.firstManifest)) + (await charge(saved.uniqueBlob));
  // Request 102 drops request 1 but keeps its files while request 102 can still be withdrawn.
  await request(102);
  expect((await savedState()).previous[0]?.id).toBe(saved.second);
  expect(await exists(saved.firstManifest)).toBe(true);
  expect(await exists(saved.uniqueBlob)).toBe(true);
  const before = (await savedState()).recordedBytes;
  await request(103);
  expect(await exists(saved.firstManifest)).toBe(false);
  expect(await exists(saved.uniqueBlob)).toBe(false);
  expect((await savedState()).recordedBytes).toBe(before - freed);
});

it("keeps a blob that a kept checkpoint's baseline still references", async () => {
  const saved = await filledWithBaselines();
  await request(102);
  await request(103);
  expect(await exists(saved.firstManifest)).toBe(false);
  expect(await exists(saved.secondManifest)).toBe(true);
  expect(await exists(saved.sharedBlob)).toBe(true);
  // Every blob request 2's baseline lists is still stored, so it can still be restored.
  const listed = JSON.parse(await readFile(saved.secondManifest, "utf8")) as { hash: string }[];
  for (const { hash } of listed)
    expect(await exists(join(checkpoints.root, "folders", `${hash}.json`))).toBe(true);
});

it("abandons a request that dropped checkpoints back to a state whose data is all present", async () => {
  const saved = await filledWithBaselines();
  const beforeDrop = await savedState();
  const dropping = await request(102);
  expect((await savedState()).previous[0]?.id).toBe(saved.second);
  await checkpoints.abandon(dropping);
  const restored = await savedState();
  expect(restored.previous.map((entry) => entry.id)).toEqual(
    beforeDrop.previous.map((entry) => entry.id),
  );
  expect(restored.previous[0]?.id).toBe(saved.first);
  expect(await exists(saved.firstManifest)).toBe(true);
  expect(await exists(saved.uniqueBlob)).toBe(true);
  // Reopening and the next request's cleanup keep the restored checkpoint's data too.
  checkpoints = await ChatCheckpoints.open(checkpoints.root);
  expect(await exists(saved.firstManifest)).toBe(true);
  await request(102);
  expect(await exists(saved.firstManifest)).toBe(true);
  expect(await exists(saved.uniqueBlob)).toBe(true);
});

it("drops nothing and keeps refusing requests while an Undo is unfinished", async () => {
  const saved = await filledWithBaselines();
  const latest = checkpoints.latest?.id;
  if (!latest) throw new Error("Missing latest request");
  await checkpoints.restore(latest, 200);
  const before = await savedState();
  await expect(request(102)).rejects.toThrow("Finish the interrupted Undo first");
  checkpoints = await ChatCheckpoints.open(checkpoints.root);
  await expect(request(102)).rejects.toThrow("Finish the interrupted Undo first");
  expect(await savedState()).toEqual(before);
  expect(before.previous[0]?.id).toBe(saved.first);
  expect(await exists(saved.firstManifest)).toBe(true);
  expect(await exists(saved.uniqueBlob)).toBe(true);
});

it("cleans folder data an interrupted cleanup left behind when the chat is next opened", async () => {
  const directory = join(root, "plain");
  await mkdir(directory);
  await writeFile(join(directory, "file.txt"), "kept contents");
  checkpoints = await ChatCheckpoints.open(join(root, "plain-checkpoints"));
  await request(1, [directory]);
  const folders = join(checkpoints.root, "folders");
  const state = await savedState();
  // Simulate a crash after a capture or drop: an unreferenced baseline and blob that are counted.
  const orphanBlob = { data: Buffer.from("orphan contents").toString("base64") };
  const orphanHash = sha("orphan contents");
  const orphanManifest = [
    { path: "orphan.txt", hash: orphanHash, mode: "100644", permissions: 420 },
  ];
  const orphanId = randomUUID();
  await writeRelayState(join(folders, `${orphanHash}.json`), orphanBlob, undefined, 1_048_576);
  await writeRelayState(join(folders, `${orphanId}.json`), orphanManifest, undefined, 1_048_576);
  // Files that are not checkpoint data, or that cannot be parsed, are left alone.
  const unparsable = join(folders, `${sha("not a blob")}.json`);
  await writeRelayState(unparsable, { other: true }, undefined, 1_048_576);
  const unrelated = join(folders, "notes.json");
  await writeRelayState(unrelated, { data: "" }, undefined, 1_048_576);
  const counted =
    Buffer.byteLength(JSON.stringify(orphanBlob)) +
    Buffer.byteLength(JSON.stringify(orphanManifest));
  await writeFile(
    join(checkpoints.root, "state.json"),
    `${JSON.stringify({ ...state, recordedBytes: state.recordedBytes + counted })}\n`,
  );
  checkpoints = await ChatCheckpoints.open(checkpoints.root);
  expect(await exists(join(folders, `${orphanHash}.json`))).toBe(false);
  expect(await exists(join(folders, `${orphanId}.json`))).toBe(false);
  expect(await exists(unparsable)).toBe(true);
  expect(await exists(unrelated)).toBe(true);
  expect(await exists(join(folders, `${sha("kept contents")}.json`))).toBe(true);
  const baseline = (await savedState()).latest as { direct?: { baseline: string }[] } | null;
  expect(await exists(join(folders, `${baseline?.direct?.[0]?.baseline}.json`))).toBe(true);
  expect((await savedState()).recordedBytes).toBe(state.recordedBytes);
});

it("loads a saved state file that already holds 100 earlier checkpoints and accepts a request", async () => {
  const entry = (turn: number) => ({
    id: randomUUID(),
    runId: "chat",
    turn,
    text: `Saved request ${turn}`,
    before: turn,
    taskCount: 0,
    phase: "active",
    operations: [],
    restores: [],
    sources: [],
  });
  const previous = Array.from({ length: 100 }, (_, index) => entry(index + 1));
  const latest = entry(101);
  const hidden = [randomUUID()];
  const ranges = [{ runId: "chat", from: 1, to: 2 }];
  await writeRelayState(
    join(checkpoints.root, "state.json"),
    { format: 1, latest, previous, recordedBytes: 1234, hidden, ranges },
    undefined,
    4_194_304,
  );
  checkpoints = await ChatCheckpoints.open(checkpoints.root, taskGit);
  expect(checkpoints.undoTarget?.id).toBe(latest.id);
  const id = await request(102);
  const state = await savedState();
  expect(state.latest?.id).toBe(id);
  expect(state.previous.map((saved) => saved.id)).toEqual([
    ...previous.slice(1).map((saved) => saved.id),
    latest.id,
  ]);
  expect(state).toMatchObject({ format: 1, recordedBytes: 1234, hidden, ranges });
});
