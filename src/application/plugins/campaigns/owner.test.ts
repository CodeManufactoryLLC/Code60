import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { CampaignTask } from "../../../bridge/index.js";
import { HostPlugins, migratePlugins, PLUGIN_MIGRATIONS, sqliteStore } from "../index.js";

const sqlite = () => process.getBuiltinModule("node:sqlite") as typeof import("node:sqlite");
const identity = { projectId: randomUUID(), databaseEpoch: 1 };
const bugs = { id: "7a1c3e5b-2d4f-4a6b-8c9d-0e1f2a3b4c5d", name: "Bug Tracker" };
const docs = { id: "0b2d4f6a-8c1e-4a3b-9d5f-7e9a1c3b5d7f", name: "Docs Writer" };

let home: string;
let project: string;
beforeEach(async () => {
  home = await realpath(await mkdtemp(join(tmpdir(), "code60-task-owner-")));
  project = join(home, "shop");
  await mkdir(project);
  await mkdir(join(home, "data", ".code60_workspace"), { recursive: true, mode: 0o700 });
});
afterEach(() => rm(home, { recursive: true, force: true }));

type Result = CampaignTask & {
  claimed?: boolean;
  released?: boolean;
  owner?: unknown;
  note?: string;
  warning?: string;
};

async function campaign() {
  const db = new (sqlite().DatabaseSync)(":memory:");
  db.exec("CREATE TABLE code60_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
  const store = sqliteStore(db, join(home, "data", ".code60_workspace", "Capabilities"));
  migratePlugins(store, PLUGIN_MIGRATIONS);
  let clock = 0;
  const changed = vi.fn();
  const ports: ConstructorParameters<typeof HostPlugins>[0] = {
    project: () => project,
    knownProjects: () => [{ id: identity.projectId, path: project }],
    assertDatabase: () => undefined,
    write: (_epoch, operation) => operation(),
    storage: () => store,
    confirm: async () => true,
    now: () => new Date(Date.UTC(2026, 11, 24) + clock++ * 1_000).toISOString(),
    changed,
  };
  const plugins = new HostPlugins(ports);
  const id = randomUUID();
  // The subagent runs that are still going.
  const live = new Set(["claude-1"]);
  await plugins.invoke("campaigns", "create", { ...identity, id, title: "Refunds" });
  plugins.campaigns.attachAssistants({
    list: () => [bugs, docs],
    turns: () => ({ conversationIds: [], running: [] }),
    limitsChanged: () => undefined,
    archived: async () => undefined,
    runLive: (campaign, runId) => campaign === id && live.has(runId),
  });
  const scope = { project, epoch: 1, campaignId: id };
  const as =
    (assistantId?: string) =>
    (args: unknown): Promise<Result> =>
      plugins.campaigns.tool("code60_tasks", args, { ...scope, assistantId }) as Promise<Result>;
  const work = as();
  const bug = as(bugs.id);
  const doc = as(docs.id);
  const made = await work({
    action: "create",
    task: { title: "Fix refunds", steps: [{ text: "A" }] },
  });
  const read = () => work({ action: "read", id: made.task.id });
  const parent = join(home, "data", ".code60_workspace", "Campaigns");
  const [projectFolder] = await readdir(parent);
  const [folder] = await readdir(join(parent, projectFolder as string));
  const file = join(parent, projectFolder as string, folder as string, "tasks", made.task.id);
  return {
    plugins,
    ports,
    id,
    scope,
    work,
    bug,
    doc,
    task: made.task.id,
    read,
    file,
    changed,
    live,
  };
}

describe("a campaign task's owner", () => {
  it("makes the caller the owner of an unowned task, without changing its status", async () => {
    const { bug, task, read } = await campaign();
    const claimed = await bug({ action: "claim", id: task });
    expect(claimed.claimed).toBe(true);
    expect(claimed.task.owner).toMatchObject({ kind: "assistant", id: bugs.id, label: bugs.name });
    expect(claimed.task.owner?.since).toBeTypeOf("string");
    expect(claimed.task.status).toBe("open");
    // Claiming again is the same claim.
    expect((await bug({ action: "claim", id: task })).digest).toBe(claimed.digest);
    expect((await read()).task.owner?.id).toBe(bugs.id);
  });

  it("refuses a claim on another agent's task and returns who owns it", async () => {
    const { work, doc, bug, task, read } = await campaign();
    await bug({ action: "claim", id: task });
    const before = await read();
    for (const call of [doc, work]) {
      const refused = await call({ action: "claim", id: task });
      expect(refused).toMatchObject({
        claimed: false,
        owner: { kind: "assistant", id: bugs.id, label: bugs.name },
      });
      expect(refused.note).toContain("Bug Tracker owns this task");
    }
    expect((await read()).digest).toBe(before.digest);
  });

  it("lets the owner release it, and nobody else but the Work Owner", async () => {
    const { work, doc, bug, task, read } = await campaign();
    await bug({ action: "claim", id: task });
    expect(await doc({ action: "release", id: task })).toMatchObject({
      released: false,
      owner: { id: bugs.id },
    });
    expect((await read()).task.owner?.id).toBe(bugs.id);
    const released = await bug({ action: "release", id: task });
    expect(released.released).toBe(true);
    expect(released.task.owner).toBeUndefined();
    expect(released.task.notes).toBeUndefined();
    await doc({ action: "claim", id: task });
    const freed = await work({ action: "release", id: task });
    expect(freed.task.owner).toBeUndefined();
    expect(freed.task.notes).toBe("The Work Owner released Docs Writer from this task.");
    expect((await work({ action: "release", id: task })).released).toBe(true);
  });

  it("clears the owner when the task is done or cancelled, by an agent or the person", async () => {
    const { plugins, id, bug, task, read } = await campaign();
    await bug({ action: "claim", id: task });
    const done = await bug({
      action: "update",
      id: task,
      expected: (await read()).digest,
      changes: { status: "done" },
    });
    expect(done.task.owner).toBeUndefined();
    await expect(bug({ action: "claim", id: task })).rejects.toThrow("done or cancelled");
    const reopened = await bug({
      action: "update",
      id: task,
      expected: done.digest,
      changes: { status: "in_progress" },
    });
    const claimed = await bug({ action: "claim", id: task });
    expect(claimed.task.status).toBe("in_progress");
    const cancelled = await plugins.invoke("campaigns", "saveTask", {
      ...identity,
      id,
      taskId: task,
      expected: claimed.digest,
      changes: { status: "cancelled" },
    });
    expect(cancelled.task.owner).toBeUndefined();
    expect(reopened.task.owner).toBeUndefined();
  });

  it("lets only the Work Owner reassign or clear the owner, noted on the task", async () => {
    const { plugins, scope, work, bug, task, read } = await campaign();
    await bug({ action: "claim", id: task });
    await expect(
      bug({ action: "assign", id: task, owner: `assistant:${docs.id}` }),
    ).rejects.toThrow("Only the Work Owner can assign");
    const moved = await work({ action: "assign", id: task, owner: `assistant:${docs.id}` });
    expect(moved.task.owner).toMatchObject({ kind: "assistant", id: docs.id, label: docs.name });
    expect(moved.task.notes).toBe(
      "The Work Owner changed this task's owner from Bug Tracker to Docs Writer.",
    );
    await expect(
      work({ action: "assign", id: task, owner: "assistant:nobody-here" }),
    ).rejects.toThrow("no assistant nobody-here");
    await expect(work({ action: "assign", id: task, owner: "worker:claude-1" })).rejects.toThrow(
      "No task of this campaign has subagent claude-1",
    );
    await plugins.campaigns.linkAgent(scope, task, { id: "claude-1", label: "Refund fix" });
    const worker = await work({ action: "assign", id: task, owner: "worker:claude-1" });
    expect(worker.task.owner).toMatchObject({
      kind: "worker",
      id: "claude-1",
      label: "Refund fix",
    });
    const mine = await work({ action: "assign", id: task, owner: "work_owner" });
    expect(mine.task.owner).toMatchObject({ kind: "work_owner" });
    expect((await work({ action: "assign", id: task, owner: "work_owner" })).digest).toBe(
      mine.digest,
    );
    const cleared = await work({ action: "assign", id: task, owner: "none" });
    expect(cleared.task.owner).toBeUndefined();
    expect(cleared.task.notes?.split("\n\n").at(-1)).toBe(
      "The Work Owner changed this task's owner from Work Owner to nobody.",
    );
    expect((await read()).task.notes?.split("\n\n")).toHaveLength(4);
  });

  it("refuses to give a task to a subagent whose run has ended", async () => {
    const { plugins, scope, work, task, read, live } = await campaign();
    await plugins.campaigns.linkAgent(scope, task, { id: "claude-2", label: "Old run" });
    const before = await read();
    await expect(work({ action: "assign", id: task, owner: "worker:claude-2" })).rejects.toThrow(
      "Subagent claude-2 is not running, so it cannot own a task.",
    );
    expect((await read()).digest).toBe(before.digest);
    live.add("claude-2");
    expect(
      (await work({ action: "assign", id: task, owner: "worker:claude-2" })).task.owner,
    ).toMatchObject({ kind: "worker", id: "claude-2" });
  });

  it("makes room for an agent's note on a full task the same way", async () => {
    const { work, bug, task, read } = await campaign();
    const full = `${"o".repeat(10_000)}\n\n${"p".repeat(9_998)}`;
    const { digest } = await read();
    await work({ action: "update", id: task, expected: digest, changes: { notes: full } });
    const noted = await bug({ action: "note", id: task, note: "Refunds over 30 days fail." });
    expect(noted.task.notes?.length).toBeLessThanOrEqual(20_000);
    expect(noted.task.notes?.startsWith("p")).toBe(true);
    expect(noted.task.notes?.endsWith("\n\nRefunds over 30 days fail.")).toBe(true);
  });

  it("makes room for an owner's note by trimming the oldest notes", async () => {
    const { work, bug, task, read } = await campaign();
    const old = `${"o".repeat(9_000)}\n\n${"p".repeat(9_000)}`;
    const full = `${old}\n\n${"q".repeat(20_000 - old.length - 2)}`;
    const { digest } = await read();
    await work({ action: "update", id: task, expected: digest, changes: { notes: full } });
    await bug({ action: "claim", id: task });
    const notes = (await work({ action: "assign", id: task, owner: "none" })).task.notes ?? "";
    expect(notes.length).toBeLessThanOrEqual(20_000);
    expect(notes.startsWith("p")).toBe(true);
    expect(
      notes.endsWith("The Work Owner changed this task's owner from Bug Tracker to nobody."),
    ).toBe(true);
    // One note too long to keep whole is cut from its start.
    const { digest: next } = await read();
    await work({
      action: "update",
      id: task,
      expected: next,
      changes: { notes: "r".repeat(20_000) },
    });
    await bug({ action: "claim", id: task });
    const cut = (await work({ action: "release", id: task })).task.notes ?? "";
    expect(cut).toHaveLength(20_000);
    expect(cut.endsWith("The Work Owner released Bug Tracker from this task.")).toBe(true);
  });

  it("clears every claim of an agent that ended, at once and with a note", async () => {
    const { plugins, id, scope, work, bug, task, read, changed } = await campaign();
    const other = (await work({ action: "create", task: { title: "Docs" } })).task.id;
    await bug({ action: "claim", id: task });
    await bug({ action: "claim", id: other });
    changed.mockClear();
    expect(
      await plugins.campaigns.ownerEnded(id, { kind: "assistant", id: docs.id }, "gone", 1),
    ).toBe(0);
    expect(changed).not.toHaveBeenCalled();
    expect(
      await plugins.campaigns.ownerEnded(
        id,
        { kind: "assistant", id: bugs.id },
        "the assistant was archived",
        1,
      ),
    ).toBe(2);
    expect(changed).toHaveBeenCalled();
    const after = await read();
    expect(after.task.owner).toBeUndefined();
    expect(after.task.notes).toBe(
      "Bug Tracker no longer owns this task: the assistant was archived.",
    );
    await plugins.campaigns.linkAgent(scope, task, { id: "claude-1" });
    await work({ action: "assign", id: task, owner: "worker:claude-1" });
    await plugins.campaigns.ownerEnded(id, { kind: "worker", id: "claude-1" }, "its run ended", 1);
    expect((await read()).task.notes?.split("\n\n").at(-1)).toBe(
      "Subagent claude-1 no longer owns this task: its run ended.",
    );
    await work({ action: "claim", id: task });
    await plugins.campaigns.ownerEnded(id, { kind: "work_owner" }, "its chat was archived", 1);
    expect((await read()).task.owner).toBeUndefined();
    expect(await plugins.campaigns.ownerEnded(randomUUID(), { kind: "work_owner" }, "x", 1)).toBe(
      0,
    );
  });

  it("clears, at the first look after a restart, the claims of subagents whose run is gone", async () => {
    const { ports, id, scope, plugins, work, bug, task, read, live } = await campaign();
    const other = (await work({ action: "create", task: { title: "Docs" } })).task.id;
    const third = (await work({ action: "create", task: { title: "Tests" } })).task.id;
    live.add("claude-2");
    await plugins.campaigns.linkAgent(scope, task, { id: "claude-1" });
    await plugins.campaigns.linkAgent(scope, other, { id: "claude-2" });
    await work({ action: "assign", id: task, owner: "worker:claude-1" });
    await work({ action: "assign", id: other, owner: "worker:claude-2" });
    await bug({ action: "claim", id: third });
    // Code60 stopped without writing claude-1's end; claude-2 runs again in the new process.
    const restarted = new HostPlugins(ports);
    live.delete("claude-1");
    restarted.campaigns.attachAssistants({
      list: () => [bugs, docs],
      turns: () => ({ conversationIds: [], running: [] }),
      limitsChanged: () => undefined,
      archived: async () => undefined,
      runLive: (campaign, runId) => campaign === id && live.has(runId),
    });
    await restarted.campaigns.check(1);
    const owner = async (taskId: string) =>
      ((await work({ action: "read", id: taskId })) as Result).task.owner;
    expect((await read()).task.owner).toBeUndefined();
    expect((await read()).task.notes?.split("\n\n").at(-1)).toBe(
      "Subagent claude-1 no longer owns this task: its run ended before Code60 started.",
    );
    expect(await owner(other)).toMatchObject({ kind: "worker", id: "claude-2" });
    expect(await owner(third)).toMatchObject({ kind: "assistant", id: bugs.id });
    // It looks once for each database it is attached to.
    live.delete("claude-2");
    await restarted.campaigns.check(1);
    expect(await owner(other)).toMatchObject({ kind: "worker", id: "claude-2" });
    await restarted.campaigns.check(2);
    expect(await owner(other)).toBeUndefined();
    expect(restarted.campaigns.endedWorkers("its run ended")).toBe(0);
  });

  it("tries the first sweep again at the next look when its write is refused", async () => {
    const { ports, scope, plugins, work, task, read, live } = await campaign();
    await plugins.campaigns.linkAgent(scope, task, { id: "claude-1" });
    await work({ action: "assign", id: task, owner: "worker:claude-1" });
    live.delete("claude-1");
    let refused = false;
    const write: typeof ports.write = (epoch, operation) => {
      if (refused) return ports.write(epoch, operation);
      refused = true;
      return Promise.reject(new Error("The database instance changed."));
    };
    const restarted = new HostPlugins({ ...ports, write });
    const warned = vi.spyOn(process, "emitWarning").mockImplementation(() => undefined);
    onTestFinished(() => warned.mockRestore());
    await restarted.campaigns.check(1);
    expect(warned).toHaveBeenCalledWith(expect.stringContaining("Could not clear tasks' owners"));
    expect((await read()).task.owner).toMatchObject({ kind: "worker", id: "claude-1" });
    await restarted.campaigns.check(1);
    expect((await read()).task.owner).toBeUndefined();
  });

  it("clears every claim when its campaign is archived", async () => {
    const { plugins, id, bug, task, read } = await campaign();
    await bug({ action: "claim", id: task });
    await plugins.invoke("campaigns", "archive", { ...identity, id, archived: true });
    const after = await read();
    expect(after.task.owner).toBeUndefined();
    expect(after.task.notes).toBe(
      "Bug Tracker no longer owns this task: the campaign was archived.",
    );
  });

  it("lists the tasks of one owner, of the caller, or with none", async () => {
    const { work, bug, doc, task } = await campaign();
    const other = (await work({ action: "create", task: { title: "Docs" } })).task.id;
    const free = (await work({ action: "create", task: { title: "Free" } })).task.id;
    await bug({ action: "claim", id: task });
    await doc({ action: "claim", id: other });
    const ids = async (call: typeof work, owner?: string) =>
      (
        (await call({ action: "list", ...(owner ? { owner } : {}) })) as unknown as {
          tasks: CampaignTask[];
        }
      ).tasks.map(({ task }) => task.id);
    expect((await ids(work)).sort()).toEqual([task, other, free].sort());
    expect(await ids(work, "none")).toEqual([free]);
    expect(await ids(bug, "me")).toEqual([task]);
    expect(await ids(work, "me")).toEqual([]);
    expect(await ids(work, `assistant:${docs.id}`)).toEqual([other]);
    expect(await ids(work, "work_owner")).toEqual([]);
    await expect(ids(work, "someone")).rejects.toThrow("work_owner, assistant:<id>");
  });

  it("saves a non-owner's update and mark, with a warning that names the owner", async () => {
    const { work, doc, bug, task, read } = await campaign();
    await bug({ action: "claim", id: task });
    const marked = await doc({ action: "mark", id: task, steps: [1] });
    expect(marked.task.steps?.[0]?.done).toBe(true);
    expect(marked.warning).toContain("Bug Tracker owns this task");
    const updated = await work({
      action: "update",
      id: task,
      expected: (await read()).digest,
      changes: { title: "Fix all refunds" },
    });
    expect(updated.task.title).toBe("Fix all refunds");
    expect(updated.warning).toContain("Bug Tracker owns this task");
    // The owner itself, a note, and an unowned task get none.
    expect(
      (await bug({ action: "mark", id: task, steps: [1], done: false })).warning,
    ).toBeUndefined();
    expect((await doc({ action: "note", id: task, note: "Seen" })).warning).toBeUndefined();
    await bug({ action: "release", id: task });
    expect((await doc({ action: "mark", id: task, steps: [1] })).warning).toBeUndefined();
  });

  it("takes the owner only from Code60's record of the caller, never from arguments", async () => {
    const { bug, work, task, read, file } = await campaign();
    await expect(
      bug({ action: "claim", id: task, owner: `assistant:${docs.id}` }),
    ).rejects.toThrow();
    await expect(bug({ action: "release", id: task, owner: "work_owner" })).rejects.toThrow();
    // An owner is not a field of create or update either.
    await expect(
      work({ action: "create", task: { title: "B", owner: { kind: "work_owner" } } }),
    ).rejects.toThrow();
    await expect(
      bug({
        action: "update",
        id: task,
        expected: (await read()).digest,
        changes: { owner: { kind: "assistant", id: docs.id } },
      }),
    ).rejects.toThrow();
    await bug({ action: "claim", id: task });
    const saved = JSON.parse(await readFile(join(file, "task.json"), "utf8"));
    expect(saved.owner).toMatchObject({ kind: "assistant", id: bugs.id });
  });

  it("changes the digest, so an edit from before a claim is refused", async () => {
    const { work, bug, task, read } = await campaign();
    const before = await read();
    await bug({ action: "claim", id: task });
    await expect(
      work({ action: "update", id: task, expected: before.digest, changes: { title: "B" } }),
    ).rejects.toThrow("This task changed");
  });
});
