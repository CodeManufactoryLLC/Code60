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

  it("adds a missing additive column without raising the plugin's format (VER-4.1.3)", () => {
    const store = memoryStore();
    const before = { plugin: "demo", scripts: ["CREATE TABLE demo_a (id TEXT)"] };
    migratePlugins(store, [before]);
    store.run("INSERT INTO demo_a (id) VALUES ('kept')");
    const after = {
      ...before,
      columns: [{ table: "demo_a", name: "extra", type: "INTEGER" as const }],
    };
    expect(pluginsBehind(store, [after])).toBe(true);
    migratePlugins(store, [after]);
    expect(version(store, "demo")).toBe("1");
    expect(pluginsBehind(store, [after])).toBe(false);
    expect(store.all("SELECT id, extra FROM demo_a")).toEqual([{ id: "kept", extra: null }]);
    // Running again adds nothing, and a reader that predates the column still opens the database.
    migratePlugins(store, [after]);
    expect(pluginsBehind(store, [before])).toBe(false);
    migratePlugins(store, [before]);
    expect(version(store, "demo")).toBe("1");
  });

  it("refuses a column name that is not a plain identifier", () => {
    const store = memoryStore();
    const plugin = {
      plugin: "demo",
      scripts: ["CREATE TABLE demo_a (id TEXT)"],
      columns: [{ table: "demo_a", name: "x; DROP TABLE demo_a", type: "TEXT" as const }],
    };
    expect(() => migratePlugins(store, [plugin])).toThrow("Invalid plugin column");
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
      readProjectText: () => Promise.reject(new Error("Not used here")),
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
    } = await plugins.invoke("tasks", "save", { ...identity, name: "Write docs" });
    expect(task).toMatchObject({
      name: "Write docs",
      specId: expect.any(String),
      status: "spec",
      tags: [],
      revision: 1,
    });
    expect(task).not.toHaveProperty("description");
    // A new task makes its spec too, so both plugins publish.
    expect(plugins.revisions()).toEqual({ tasks: 1, specs: 1 });
    // Once when the saved switches are read, then for each notice of the write.
    expect(changed).toHaveBeenCalledTimes(3);
    expect(await plugins.invoke("tasks", "list", identity)).toEqual({ tasks: [task] });
    expect(plugins.revisions()).toEqual({ tasks: 1, specs: 1 });
  });

  it("refuses unknown methods, invalid input and results that break the method's schema", async () => {
    const { plugins, store } = host();
    await expect(
      plugins.call({ plugin: "tasks", method: "rename", input: identity }),
    ).rejects.toThrow("Unknown method");
    await expect(
      plugins.invoke("tasks", "save", { ...identity, status: "spec" }),
    ).rejects.toThrow();
    // A row the result schema rejects never leaves the backend.
    store.run(
      "INSERT INTO code60_project_tasks (id, project_path, spec_id, name, description, status, tags, position, revision, created_at, updated_at) " +
        "VALUES (?, '/repo', ?, '', '', 'backlog', '[]', 0, 1, 'a', 'a')",
      randomUUID(),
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
        "INSERT INTO code60_project_tasks (id, project_path, spec_id, name, description, status, tags, position, revision, created_at, updated_at) " +
          "VALUES (?, ?, ?, ?, '', 'spec', '[]', 0, 1, ?, ?)",
        randomUUID(),
        path,
        randomUUID(),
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

  it("starts every new task in Spec and changes its status only by a move", async () => {
    const { plugins, store } = host();
    const created = await plugins.invoke("tasks", "save", {
      ...identity,
      name: "Check",
      description: "Check the docs build.",
    });
    const task = created.tasks[0];
    if (!task) throw new Error("Task was not created");
    expect(task).toMatchObject({ status: "spec", position: 0 });
    // The description became the intent of the task's spec.
    expect(await plugins.invoke("specs", "get", { ...identity, id: task.specId })).toMatchObject({
      title: "Check",
      intent: "Check the docs build.",
    });
    // A task whose spec waits for approval cannot be marked done.
    await expect(
      plugins.invoke("tasks", "move", { ...identity, id: task.id, revision: 1, to: "done" }),
    ).rejects.toThrow("Mark done does not apply to a spec in Draft.");
    store.run(
      "UPDATE code60_project_tasks SET status = 'ready', revision = 2 WHERE id = ?",
      task.id,
    );
    const moved = await plugins.invoke("tasks", "move", {
      ...identity,
      id: task.id,
      revision: 2,
      to: "done",
    });
    const done = moved.tasks[0];
    if (!done) throw new Error("Task was not moved");
    expect(done.status).toBe("done");
    const edited = await plugins.invoke("tasks", "save", {
      ...identity,
      id: done.id,
      revision: done.revision,
      name: "Checked",
      tags: ["ui"],
    });
    expect(edited.tasks).toMatchObject([{ name: "Checked", status: "done", tags: ["ui"] }]);
    // Renaming the task renames its spec.
    expect((await plugins.invoke("specs", "get", { ...identity, id: task.specId })).title).toBe(
      "Checked",
    );
    // Statuses are fixed: no method sets one, and a save cannot pick one.
    for (const method of ["saveColumn", "placeColumn", "deleteColumn", "place"])
      await expect(
        plugins.call({ plugin: "tasks", method, input: { ...identity, name: "Review" } }),
      ).rejects.toThrow();
    await expect(
      plugins.invoke("tasks", "save", { ...identity, name: "Elsewhere", status: "done" } as never),
    ).rejects.toThrow();
    await expect(
      plugins.invoke("tasks", "move", {
        ...identity,
        id: task.id,
        revision: 4,
        to: "factory-building",
      } as never),
    ).rejects.toThrow();
  });

  it("follows manual runs on each Factory tick", async () => {
    const { plugins, store } = host({}, memorySwitches({ factory: false }));
    const {
      tasks: [task],
    } = await plugins.invoke("tasks", "save", { ...identity, name: "Run me" });
    if (!task) throw new Error("Task was not created");
    const workflowId = randomUUID();
    const spec = await plugins.invoke("specs", "get", { ...identity, id: task.specId });
    store.run(
      "UPDATE code60_specs SET content = ? WHERE id = ?",
      JSON.stringify({
        intent: spec.intent,
        requirements: spec.requirements,
        design: spec.design,
        plan: spec.plan,
        steps: spec.steps,
        run: { workflowId, revision: 1, startedAt: "2026-12-05T00:00:00.000Z" },
      }),
      spec.id,
    );
    store.run("UPDATE code60_project_tasks SET status = 'running' WHERE id = ?", task.id);
    const state = vi.fn(async () => "completed" as const);
    // Without the gateway's workflows there is nothing to follow.
    await plugins.factoryTick(["/repo"], 1);
    expect((await plugins.invoke("tasks", "list", identity)).tasks[0]?.status).toBe("running");
    plugins.attachFactoryBuilds({ state } as never);
    await plugins.factoryTick(["/repo"], 1);
    expect(state).toHaveBeenCalledWith(workflowId);
    expect((await plugins.invoke("tasks", "list", identity)).tasks[0]?.status).toBe("done");
  });

  it("returns null without publishing when a deletion is declined", async () => {
    const { plugins, changed } = host({ confirm: async () => false });
    const {
      tasks: [task],
    } = await plugins.invoke("tasks", "save", { ...identity, name: "Keep" });
    if (!task) throw new Error("Task was not created");
    changed.mockClear();
    expect(await plugins.invoke("tasks", "delete", { ...identity, id: task.id })).toBeNull();
    expect(changed).not.toHaveBeenCalled();
  });

  it("refuses calls to a switched-off plugin and keeps the switch for when it is switched on", async () => {
    const { plugins, switches } = host({}, memorySwitches({ openspec: false }));
    await expect(plugins.invoke("openspec", "cli", {})).rejects.toThrow(
      "OpenSpec is turned off. Turn it on in Settings → Plugins.",
    );
    expect(plugins.states()).toEqual({
      tasks: true,
      openspec: false,
      specs: true,
      factory: true,
    });
    await plugins.setEnabled({ plugin: "openspec", enabled: true });
    expect(switches.current).toEqual({ openspec: true });
    expect(plugins.states().openspec).toBe(true);
  });

  it("keeps Projects, Specs and Factory on whatever was saved, and refuses to turn them off", async () => {
    const saved = { tasks: false, specs: false, factory: false };
    const { plugins, switches } = host({}, memorySwitches(saved));
    expect(plugins.states()).toEqual({ tasks: true, openspec: true, specs: true, factory: true });
    expect((await plugins.invoke("tasks", "list", identity)).tasks).toEqual([]);
    await expect(plugins.setEnabled({ plugin: "factory", enabled: false })).rejects.toThrow(
      "Could not turn off Factory. It is part of Code60.",
    );
    await plugins.setEnabled({ plugin: "specs", enabled: true });
    // The old choices stay saved, untouched, so nothing is lost if this is ever undone.
    expect(switches.current).toEqual(saved);
    expect(switches.write).not.toHaveBeenCalled();
  });

  it("serializes switch writes and keeps the last choice when a write fails", async () => {
    const switches = memorySwitches();
    const { plugins } = host({}, switches);
    switches.write.mockRejectedValueOnce(new Error("disk is full"));
    const failed = plugins.setEnabled({ plugin: "openspec", enabled: false });
    const saved = plugins.setEnabled({ plugin: "openspec", enabled: false });
    await expect(failed).rejects.toThrow("disk is full");
    await saved;
    expect(plugins.states()).toEqual({
      tasks: true,
      openspec: false,
      specs: true,
      factory: true,
    });
    expect(switches.write).toHaveBeenCalledTimes(2);
  });

  it("falls back to defaults when saved switches cannot be read", async () => {
    const switches = memorySwitches();
    switches.read.mockRejectedValueOnce(new Error("unreadable"));
    const { plugins } = host({}, switches);
    expect((await plugins.invoke("tasks", "list", identity)).tasks).toEqual([]);
    expect(plugins.states()).toEqual({ factory: true, tasks: true, openspec: true, specs: true });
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
