import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  HostPlugins,
  migratePlugins,
  type PluginHostPorts,
  pluginsBehind,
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

describe("HostPlugins", () => {
  function host(overrides: Partial<PluginHostPorts> = {}) {
    const store = memoryStore();
    migratePlugins(store, [
      {
        plugin: "tasks",
        scripts: [
          "CREATE TABLE code60_project_tasks (id TEXT PRIMARY KEY, project_path TEXT NOT NULL, name TEXT NOT NULL, description TEXT NOT NULL, status TEXT NOT NULL, position INTEGER NOT NULL, revision INTEGER NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)",
        ],
      },
    ]);
    const changed = vi.fn();
    const plugins = new HostPlugins({
      project: () => "/repo",
      assertDatabase: () => undefined,
      write: (_epoch, operation) => operation(),
      storage: () => store,
      confirm: async () => true,
      now: () => "2026-12-05T00:00:00.000Z",
      changed,
      ...overrides,
    });
    return { plugins, changed, store };
  }
  const identity = { projectId: randomUUID(), databaseEpoch: 1 };

  it("parses input, counts revisions per plugin and publishes each write", async () => {
    const { plugins, changed } = host();
    expect(plugins.revisions()).toEqual({});
    const [task] = await plugins.invoke("tasks", "save", {
      ...identity,
      name: "Write docs",
      status: "backlog",
    });
    expect(task).toMatchObject({ name: "Write docs", description: "", revision: 1 });
    expect(plugins.revisions()).toEqual({ tasks: 1 });
    expect(changed).toHaveBeenCalledTimes(1);
    expect(await plugins.invoke("tasks", "list", identity)).toEqual([task]);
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
      "INSERT INTO code60_project_tasks VALUES (?, '/repo', '', '', 'backlog', 0, 1, 'a', 'a')",
      randomUUID(),
    );
    await expect(plugins.invoke("tasks", "list", identity)).rejects.toThrow();
  });

  it("returns null without publishing when a deletion is declined", async () => {
    const { plugins, changed } = host({ confirm: async () => false });
    const [task] = await plugins.invoke("tasks", "save", {
      ...identity,
      name: "Keep",
      status: "ready",
    });
    if (!task) throw new Error("Task was not created");
    changed.mockClear();
    expect(await plugins.invoke("tasks", "delete", { ...identity, id: task.id })).toBeNull();
    expect(changed).not.toHaveBeenCalled();
  });
});
