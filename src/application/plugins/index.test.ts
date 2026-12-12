import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  ALL_PROJECT_TASKS_LIMIT,
  type PluginSwitches,
  PROJECT_TASK_LIMIT,
} from "../../bridge/index.js";
import {
  HostPlugins,
  migratePlugins,
  PLUGIN_MIGRATIONS,
  type PluginHostPorts,
  pluginsBehind,
  preferenceSwitches,
  sqliteStore,
} from "./index.js";

const sqlite = () => process.getBuiltinModule("node:sqlite") as typeof import("node:sqlite");

function memoryStore() {
  const db = new (sqlite().DatabaseSync)(":memory:");
  db.exec("CREATE TABLE code60_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
  return sqliteStore(db);
}

const version = (store: ReturnType<typeof memoryStore>, plugin: string) =>
  store.get("SELECT value FROM code60_meta WHERE key = ?", `plugin:${plugin}:schema`)?.value;

describe("plugin migrations", () => {
  it("runs only the scripts a plugin is missing and records its version", () => {
    const store = memoryStore();
    const first = { plugin: "demo", scripts: ["CREATE TABLE demo_a (id TEXT)"] };
    expect(pluginsBehind(store, [first])).toBe(true);
    migratePlugins(store, [first]);
    expect(version(store, "demo")).toBe("1");
    expect(pluginsBehind(store, [first])).toBe(false);
    const second = { ...first, scripts: [...first.scripts, "CREATE TABLE demo_b (id TEXT)"] };
    // Version 1 must not run again, or CREATE TABLE demo_a would fail.
    migratePlugins(store, [second]);
    expect(version(store, "demo")).toBe("2");
    expect(
      store.all("SELECT name FROM sqlite_master WHERE name LIKE 'demo_%' ORDER BY name"),
    ).toEqual([{ name: "demo_a" }, { name: "demo_b" }]);
  });

  it("refuses data from a newer build or an unreadable version", () => {
    const store = memoryStore();
    store.run("INSERT INTO code60_meta (key, value) VALUES ('plugin:demo:schema', '3')");
    expect(() => migratePlugins(store, [{ plugin: "demo", scripts: ["SELECT 1"] }])).toThrow(
      "The demo plugin data was saved by a newer version of Code60",
    );
    store.run("UPDATE code60_meta SET value = 'x' WHERE key = 'plugin:demo:schema'");
    expect(() => migratePlugins(store, [{ plugin: "demo", scripts: ["SELECT 1"] }])).toThrow(
      "The demo plugin has an unreadable database format",
    );
  });

  it("rolls a failed transaction back and returns a committed one's value", () => {
    const store = memoryStore();
    store.exec("CREATE TABLE demo (id TEXT)");
    expect(() =>
      store.transaction(() => {
        store.run("INSERT INTO demo (id) VALUES ('kept?')");
        throw new Error("boom");
      }),
    ).toThrow("boom");
    expect(store.all("SELECT id FROM demo")).toEqual([]);
    expect(store.transaction(() => store.run("INSERT INTO demo (id) VALUES ('a')"))).toBe(1);
  });
});

function memorySwitches(saved: PluginSwitches = {}) {
  let current = saved;
  return {
    read: vi.fn(async () => current),
    write: vi.fn(async (next: PluginSwitches) => {
      current = next;
    }),
    get current() {
      return current;
    },
  };
}

describe("HostPlugins", () => {
  function host(overrides: Partial<PluginHostPorts> = {}, switches = memorySwitches()) {
    const store = memoryStore();
    migratePlugins(store, PLUGIN_MIGRATIONS);
    const changed = vi.fn();
    const plugins = new HostPlugins({
      project: () => "/repo",
      knownProjects: () => [],
      assertDatabase: () => undefined,
      write: (_epoch, operation) => operation(),
      storage: () => store,
      confirm: async () => true,
      now: () => "2026-12-05T00:00:00.000Z",
      changed,
      switches,
      ...overrides,
    });
    return { plugins, changed, store, switches };
  }
  const identity = { projectId: randomUUID(), databaseEpoch: 1 };

  it("resolves a project folder through the host's project port, as plugin requests do", () => {
    const project = vi.fn(() => "/work/spec-project");
    const { plugins } = host({ project });
    expect(plugins.projectFolder(identity)).toBe("/work/spec-project");
    expect(project).toHaveBeenCalledWith(identity);
  });

  it("parses input, counts revisions per plugin and publishes each write", async () => {
    const { plugins, changed } = host();
    expect(plugins.revisions()).toEqual({});
    const {
      tasks: [task],
      columns,
    } = await plugins.invoke("tasks", "save", {
      ...identity,
      name: "Write docs",
      status: "backlog",
    });
    expect(task).toMatchObject({ name: "Write docs", description: "", tags: [], revision: 1 });
    expect(plugins.revisions()).toEqual({ tasks: 1 });
    // Once when the saved switches are read, once for the write.
    expect(changed).toHaveBeenCalledTimes(2);
    expect(await plugins.invoke("tasks", "list", identity)).toEqual({ columns, tasks: [task] });
    expect(plugins.revisions()).toEqual({ tasks: 1 });
  });

  it("refuses unknown methods, invalid input and results that break the method's schema", async () => {
    const { plugins, store } = host();
    await expect(
      plugins.call({ plugin: "tasks", method: "rename", input: identity }),
    ).rejects.toThrow("Unknown method");
    await expect(
      plugins.invoke("tasks", "save", { ...identity, status: "backlog" }),
    ).rejects.toThrow();
    // A row the result schema rejects never leaves the backend.
    store.run(
      "INSERT INTO code60_project_tasks VALUES (?, '/repo', '', '', 'backlog', '[]', 0, 1, 'a', 'a')",
      randomUUID(),
    );
    await expect(plugins.invoke("tasks", "list", identity)).rejects.toThrow();
  });

  it("lists every known project's board, newest first, and leaves out boards past the limit", async () => {
    const ids = { "/a": randomUUID(), "/b": randomUUID() } as Record<string, string>;
    const assertDatabase = vi.fn();
    const { plugins, store } = host({
      assertDatabase,
      knownProjects: () => Object.entries(ids).map(([path, id]) => ({ id, path })),
    });
    const add = (path: string, name: string, updatedAt: string) =>
      store.run(
        "INSERT INTO code60_project_tasks VALUES (?, ?, ?, '', 'backlog', '[]', 0, 1, ?, ?)",
        randomUUID(),
        path,
        name,
        updatedAt,
        updatedAt,
      );
    add("/a", "Older", "2026-12-01T00:00:00.000Z");
    add("/b", "Newer", "2026-12-02T00:00:00.000Z");
    // A project the database no longer knows is left out.
    add("/gone", "Gone", "2026-12-03T00:00:00.000Z");
    const all = await plugins.invoke("tasks", "listAll", { databaseEpoch: 1 });
    expect(all.omitted).toBe(0);
    expect(
      all.boards.map((board) => [board.projectId, board.tasks.map((task) => task.name)]),
    ).toEqual([
      [ids["/b"], ["Newer"]],
      [ids["/a"], ["Older"]],
    ]);
    expect(all.boards[0]?.columns.map((column) => column.id)).toEqual([
      "backlog",
      "ready",
      "in-progress",
      "done",
    ]);
    expect(assertDatabase).toHaveBeenCalledWith(1);
    await expect(plugins.invoke("tasks", "listAll", identity)).rejects.toThrow();

    // Full boards of ten more projects reach the limit; the oldest board no longer fits.
    for (let n = 0; n < 10; n++) {
      const path = `/full-${n}`;
      ids[path] = randomUUID();
      for (let task = 0; task < PROJECT_TASK_LIMIT; task++)
        add(path, `Task ${task}`, `2026-12-1${n % 10}T00:00:00.000Z`);
    }
    const capped = await plugins.invoke("tasks", "listAll", { databaseEpoch: 1 });
    expect(capped.boards.reduce((sum, board) => sum + board.tasks.length, 0)).toBe(
      ALL_PROJECT_TASKS_LIMIT,
    );
    expect(capped.boards.some((board) => board.projectId === ids["/a"])).toBe(false);
    expect(capped.omitted).toBe(2);
  });

  it("adds, renames, moves and deletes columns, confirming deletes with where tasks go", async () => {
    const messages: string[] = [];
    let answer = true;
    const { plugins } = host({
      confirm: async (_id, message) => {
        messages.push(message);
        return answer;
      },
    });
    const added = await plugins.invoke("tasks", "saveColumn", { ...identity, name: "Review" });
    const review = added.columns.at(-1);
    if (!review) throw new Error("Column was not added");
    expect(added.columns.map((column) => column.name)).toEqual([
      "Backlog",
      "Ready",
      "In-Progress",
      "Done",
      "Review",
    ]);
    await plugins.invoke("tasks", "saveColumn", { ...identity, id: review.id, name: "QA" });
    const moved = await plugins.invoke("tasks", "placeColumn", {
      ...identity,
      id: review.id,
      index: 0,
    });
    expect(moved.columns.map((column) => column.name)).toEqual([
      "QA",
      "Backlog",
      "Ready",
      "In-Progress",
      "Done",
    ]);
    await plugins.invoke("tasks", "save", {
      ...identity,
      name: "Check",
      status: review.id,
      tags: ["ui"],
    });
    answer = false;
    expect(
      await plugins.invoke("tasks", "deleteColumn", { ...identity, id: review.id }),
    ).toBeNull();
    answer = true;
    const deleted = await plugins.invoke("tasks", "deleteColumn", { ...identity, id: review.id });
    expect(messages).toEqual([
      'Delete "QA"? Its 1 task will move to "Backlog".',
      'Delete "QA"? Its 1 task will move to "Backlog".',
    ]);
    expect(deleted?.columns.map((column) => column.id)).toEqual([
      "backlog",
      "ready",
      "in-progress",
      "done",
    ]);
    expect(deleted?.tasks).toMatchObject([{ name: "Check", status: "backlog", tags: ["ui"] }]);
    await plugins.invoke("tasks", "deleteColumn", { ...identity, id: "done" });
    expect(messages.at(-1)).toBe('Delete "Done"?');
  });

  it("returns null without publishing when a deletion is declined", async () => {
    const { plugins, changed } = host({ confirm: async () => false });
    const {
      tasks: [task],
    } = await plugins.invoke("tasks", "save", {
      ...identity,
      name: "Keep",
      status: "ready",
    });
    if (!task) throw new Error("Task was not created");
    changed.mockClear();
    expect(await plugins.invoke("tasks", "delete", { ...identity, id: task.id })).toBeNull();
    expect(changed).not.toHaveBeenCalled();
  });

  it("refuses calls to a switched-off plugin and keeps its data for when it is switched on", async () => {
    const { plugins, switches } = host({}, memorySwitches({ tasks: false }));
    await expect(plugins.invoke("tasks", "list", identity)).rejects.toThrow(
      "Project Tasks is turned off. Turn it on in Settings → Plugins.",
    );
    expect(plugins.states()).toEqual({
      tasks: false,
      openspec: true,
      specs: true,
      factory: false,
    });
    await plugins.setEnabled({ plugin: "tasks", enabled: true });
    expect(switches.current).toEqual({ tasks: true });
    expect((await plugins.invoke("tasks", "list", identity)).tasks).toEqual([]);
  });

  it("serializes switch writes and keeps the last choice when a write fails", async () => {
    const switches = memorySwitches();
    const { plugins } = host({}, switches);
    switches.write.mockRejectedValueOnce(new Error("disk is full"));
    const failed = plugins.setEnabled({ plugin: "tasks", enabled: false });
    const saved = plugins.setEnabled({ plugin: "tasks", enabled: false });
    await expect(failed).rejects.toThrow("disk is full");
    await saved;
    expect(plugins.states()).toEqual({
      tasks: false,
      openspec: true,
      specs: true,
      factory: false,
    });
    expect(switches.write).toHaveBeenCalledTimes(2);
  });

  it("falls back to defaults when saved switches cannot be read", async () => {
    const switches = memorySwitches();
    switches.read.mockRejectedValueOnce(new Error("unreadable"));
    const { plugins } = host({}, switches);
    expect((await plugins.invoke("tasks", "list", identity)).tasks).toEqual([]);
    expect(plugins.states()).toEqual({ factory: false, tasks: true, openspec: true, specs: true });
  });
});

describe("preferenceSwitches", () => {
  it("reads missing preferences as no choices and refuses to save without a writer", async () => {
    expect(await preferenceSwitches({}).read()).toEqual({});
    await expect(preferenceSwitches({}).write({ tasks: false })).rejects.toThrow(
      "Plugin settings cannot be saved",
    );
    const setPlugins = vi.fn(async () => undefined);
    await preferenceSwitches({ plugins: async () => ({ tasks: false }), setPlugins }).write({
      tasks: true,
    });
    expect(setPlugins).toHaveBeenCalledWith({ tasks: true });
  });
});
