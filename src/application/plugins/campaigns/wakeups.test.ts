import { randomUUID } from "node:crypto";
import {
  appendFile,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CampaignTask } from "../../../bridge/index.js";
import { HostPlugins, migratePlugins, PLUGIN_MIGRATIONS, sqliteStore } from "../index.js";

const sqlite = () => process.getBuiltinModule("node:sqlite") as typeof import("node:sqlite");
const identity = { projectId: randomUUID(), databaseEpoch: 1 };
const LOOK_MS = 10_000;

let home: string;
let project: string;
beforeEach(async () => {
  home = await realpath(await mkdtemp(join(tmpdir(), "code60-wakeups-")));
  project = join(home, "shop");
  await mkdir(project);
  await mkdir(join(home, "data", ".code60_workspace"), { recursive: true, mode: 0o700 });
});
afterEach(() => rm(home, { recursive: true, force: true }));

async function started() {
  const db = new (sqlite().DatabaseSync)(":memory:");
  db.exec("CREATE TABLE code60_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
  const store = sqliteStore(db, join(home, "data", ".code60_workspace", "Capabilities"));
  migratePlugins(store, PLUGIN_MIGRATIONS);
  const clock = { at: Date.UTC(2026, 11, 21) };
  const woken: string[] = [];
  const open = () => {
    const plugins = new HostPlugins({
      project: () => project,
      knownProjects: () => [{ id: identity.projectId, path: project }],
      assertDatabase: () => undefined,
      write: (_epoch, operation) => operation(),
      storage: () => store,
      confirm: async () => true,
      now: () => new Date(clock.at).toISOString(),
      changed: vi.fn(),
    });
    plugins.campaigns.attachChats({
      archived: async () => undefined,
      turns: () => ({ conversationIds: [], running: [] }),
      limitsChanged: vi.fn(),
      notify: vi.fn(),
      wake: async (_projectId, _project, _id, _key, text) => {
        woken.push(text);
        return true;
      },
      brief: () => true,
      briefing: () => null,
    });
    return plugins;
  };
  let plugins = open();
  const id = randomUUID();
  await plugins.invoke("campaigns", "create", { ...identity, id, title: "Refunds" });
  const parent = join(home, "data", ".code60_workspace", "Campaigns");
  const [projectFolder] = await readdir(parent);
  const [folder] = await readdir(join(parent, projectFolder as string));
  const root = join(parent, projectFolder as string, folder as string);
  const scope = { project, epoch: 1, campaignId: id };
  return {
    ...{ id, root, store, woken },
    inbox: join(root, "inbox"),
    tool: (name: string, args: unknown) =>
      plugins.campaigns.tool(name as never, args, scope) as Promise<never>,
    host: () => plugins.campaigns,
    invoke: (method: string, input: object) =>
      plugins.invoke("campaigns", method as "saveTask", {
        ...identity,
        id,
        ...input,
      }) as Promise<never>,
    look: async (times = 1) => {
      for (let n = 0; n < times; n++) {
        clock.at += LOOK_MS;
        await plugins.campaigns.check(1);
      }
    },
    restart: () => {
      plugins = open();
    },
  };
}

describe("a campaign's inbox", () => {
  it("wakes the Work Owner once for files that arrive together, once they stopped changing", async () => {
    const work = await started();
    await writeFile(join(work.inbox, "note.md"), "Refund order 7");
    await writeFile(join(work.inbox, ".DS_Store"), "x");
    await work.look();
    expect(work.woken).toEqual([]);
    await writeFile(join(work.inbox, "photo.png"), Buffer.from([0, 255, 0, 1]));
    await work.look();
    expect(work.woken).toEqual([]);
    await work.look(3);
    expect(work.woken).toHaveLength(1);
    expect(work.woken[0]).toContain('{"path":"inbox/note.md","text":"Refund order 7"}');
    expect(work.woken[0]).toContain('{"path":"inbox/photo.png","note"');
    expect(work.woken[0]).not.toContain("DS_Store");
    // A new version is told of again.
    await appendFile(join(work.inbox, "note.md"), " and 8");
    await work.look(2);
    expect(work.woken).toHaveLength(2);
    expect(work.woken[1]).toContain("order 7 and 8");
    expect(work.woken[1]).not.toContain("photo.png");
  });

  it("lists files that arrive together oldest first, by modified time", async () => {
    const work = await started();
    await writeFile(join(work.inbox, "a-new.md"), "newer");
    await writeFile(join(work.inbox, "z-old.md"), "older");
    await utimes(join(work.inbox, "z-old.md"), 1_000, 1_000);
    await utimes(join(work.inbox, "a-new.md"), 2_000, 2_000);
    await work.look(2);
    expect(work.woken).toHaveLength(1);
    const text = work.woken[0] ?? "";
    expect(text.indexOf("inbox/z-old.md")).toBeGreaterThan(-1);
    expect(text.indexOf("inbox/z-old.md")).toBeLessThan(text.indexOf("inbox/a-new.md"));
  });

  it("does not let a file that never stops changing hold the others for long", async () => {
    const work = await started();
    await writeFile(join(work.inbox, "note.md"), "Hello");
    for (let n = 0; n < 9; n++) {
      await appendFile(join(work.inbox, "log.txt"), "line\n");
      await work.look();
    }
    expect(work.woken).toHaveLength(1);
    expect(work.woken[0]).toContain("note.md");
    expect(work.woken[0]).not.toContain("log.txt");
  });

  it("finds files added while Code60 was closed, and tells of none twice", async () => {
    const work = await started();
    await writeFile(join(work.inbox, "a.md"), "A");
    await work.look(2);
    await writeFile(join(work.inbox, "b.md"), "B");
    work.restart();
    await work.look(3);
    expect(work.woken).toHaveLength(2);
    expect(work.woken[1]).toContain("b.md");
    expect(work.woken[1]).not.toContain("a.md");
  });

  it("names a long file and one with a credential without their text", async () => {
    const work = await started();
    await writeFile(join(work.inbox, "long.txt"), "x".repeat(9_000));
    await writeFile(join(work.inbox, "env.txt"), "password=hunter2secret");
    await work.look(2);
    expect(work.woken[0]).toContain("long.txt");
    expect(work.woken[0]).toContain("env.txt");
    expect(work.woken[0]).not.toContain("xxxx");
    expect(work.woken[0]).not.toContain("hunter2");
  });

  it("keeps many files, long names and line breaks within one message", async () => {
    const work = await started();
    for (let n = 0; n < 60; n++)
      await writeFile(join(work.inbox, `${n} ${"n".repeat(200)}.md`), "\n".repeat(7_000));
    await work.look(2);
    expect(work.woken).toHaveLength(1);
    expect(work.woken[0]?.length).toBeLessThan(30_000);
    expect(work.woken[0]).toMatch(/"more":\d+/);
  });

  it("moves handled files of any kind, keeps earlier ones, and hears of the same name again", async () => {
    const work = await started();
    const bytes = Buffer.from([0, 255, 0, 1]);
    for (const expected of ["inbox/handled/photo.png", "inbox/handled/photo 2.png"]) {
      await writeFile(join(work.inbox, "photo.png"), bytes);
      await work.look(2);
      await appendFile(join(work.inbox, "photo.png"), "more");
      await expect(
        work.tool("code60_workspace", { action: "handled", paths: ["inbox/photo.png"] }),
      ).rejects.toThrow("changed after you were told");
      await writeFile(join(work.inbox, "photo.png"), bytes);
      await work.look(2);
      expect(
        await work.tool("code60_workspace", { action: "handled", paths: ["inbox/photo.png"] }),
      ).toEqual({ handled: [expected] });
      expect(await readFile(join(work.root, expected))).toEqual(bytes);
      await work.look(2);
    }
    // One it found before it was told of it needs no update any more.
    await writeFile(join(work.inbox, "found.md"), "Found");
    await work.tool("code60_workspace", { action: "handled", paths: ["inbox/found.md"] });
    await work.look(2);
    expect(work.woken.join()).not.toContain("found.md");
    for (const path of ["campaign.md", "inbox/handled/photo.png", "inbox/gone.md"])
      await expect(
        work.tool("code60_workspace", { action: "handled", paths: [path] }),
      ).rejects.toThrow(/not a file in inbox|moved or deleted/);
  });

  it("does not wake the Work Owner for a file it wrote there, or without its folder", async () => {
    const work = await started();
    await work.tool("code60_workspace", {
      ...{ action: "write", path: "inbox/mine.md", text: "Later", expected: null },
    });
    await work.look(3);
    await rm(work.inbox, { recursive: true });
    await work.look(3);
    await rename(work.root, `${work.root} moved`);
    const warned = vi.spyOn(process, "emitWarning").mockImplementation(() => {});
    await work.look(3);
    expect(warned).toHaveBeenCalledOnce();
    warned.mockRestore();
    expect(work.woken).toEqual([]);
  });
});

describe("what others changed in a workspace", () => {
  const none = { files: [], tasks: [], removed: [] };

  it("is told at the next turn only, wakes nobody, and leaves out the Work Owner's own changes", async () => {
    const work = await started();
    const changes = (turn: number) => work.host().changes(work.id, turn);
    const task = (await work.tool("code60_tasks", {
      ...{ action: "create", task: { title: "Export" } },
    })) as CampaignTask;
    await work.tool("code60_workspace", {
      ...{ action: "write", path: "notes/plan.md", text: "Plan", expected: null },
    });
    await work.host().linkAgent({ project, epoch: 1, campaignId: work.id }, task.task.id, {
      id: "claude-1",
    });
    expect(changes(1)).toEqual(none);

    const added = (await work.invoke("saveTask", {
      changes: { title: "By hand" },
    })) as CampaignTask;
    await writeFile(join(work.root, "notes", "plan.md"), "A longer plan");
    await rm(join(work.root, "campaign.md"));
    await writeFile(join(work.inbox, "note.md"), "Hi");
    await work.look(3);
    expect(work.woken).toHaveLength(1);
    expect(work.woken[0]).not.toContain("plan.md");
    const told = {
      files: ["notes/plan.md"],
      tasks: [{ id: added.task.id, title: "By hand" }],
      removed: ["campaign.md"],
    };
    // A turn may build its context more than once.
    expect(changes(2)).toEqual(told);
    expect(changes(2)).toEqual(told);
    expect(changes(3)).toEqual(none);
  });

  it("still tells of a person's edit that Code60 added a link to", async () => {
    const work = await started();
    const { task, digest } = (await work.tool("code60_tasks", {
      ...{ action: "create", task: { title: "Export" } },
    })) as CampaignTask;
    await work.invoke("saveTask", {
      ...{ taskId: task.id, expected: digest, changes: { title: "Export as CSV" } },
    });
    await work.host().linkAgent({ project, epoch: 1, campaignId: work.id }, task.id, { id: "a" });
    expect(work.host().changes(work.id, 1).tasks).toEqual([
      { id: task.id, title: "Export as CSV" },
    ]);
  });

  it("takes the files of a campaign from an earlier Code60 as known", async () => {
    const work = await started();
    await writeFile(join(work.root, "old.md"), "Old");
    work.store.exec("DELETE FROM code60_campaign_files");
    expect(work.host().changes(work.id, 1)).toEqual(none);
    await writeFile(join(work.root, "new.md"), "New");
    expect(work.host().changes(work.id, 2).files).toEqual(["new.md"]);
    expect(work.host().changes(undefined, 1)).toEqual(none);
    expect(work.host().changes(randomUUID(), 1)).toEqual(none);
  });
});
