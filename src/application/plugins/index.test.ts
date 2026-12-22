import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  HostPlugins,
  migratePlugins,
  PLUGIN_MIGRATIONS,
  type PluginHostPorts,
  pluginsBehind,
  sqliteStore,
} from "./index.js";

const sqlite = () => process.getBuiltinModule("node:sqlite") as typeof import("node:sqlite");

function memoryStore(capabilityRoot?: string) {
  const db = new (sqlite().DatabaseSync)(":memory:");
  db.exec("CREATE TABLE code60_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
  return sqliteStore(db, capabilityRoot);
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

describe("HostPlugins", () => {
  let home: string;
  let project: string;
  beforeEach(async () => {
    home = await realpath(await mkdtemp(join(tmpdir(), "code60-plugins-")));
    project = join(home, "shop");
    await mkdir(project);
    await mkdir(join(home, "data", ".code60_workspace"), { recursive: true, mode: 0o700 });
  });
  afterEach(() => rm(home, { recursive: true, force: true }));

  const identity = { projectId: randomUUID(), databaseEpoch: 1 };
  function host(overrides: Partial<PluginHostPorts> = {}) {
    const store = memoryStore(join(home, "data", ".code60_workspace", "Capabilities"));
    migratePlugins(store, PLUGIN_MIGRATIONS);
    const changed = vi.fn();
    const plugins = new HostPlugins({
      project: () => project,
      knownProjects: () => [{ id: identity.projectId, path: project }],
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

  it("parses input, counts revisions per plugin and publishes each write", async () => {
    const { plugins, changed } = host();
    expect(plugins.revisions()).toEqual({});
    const id = randomUUID();
    const created = await plugins.invoke("workstreams", "create", {
      ...identity,
      id,
      title: "  Refunds  ",
    });
    // The host sees the parsed input: the title is trimmed.
    expect(created).toMatchObject({
      id,
      projectId: identity.projectId,
      title: "Refunds",
      archived: false,
      createdAt: "2026-12-05T00:00:00.000Z",
    });
    expect(plugins.revisions()).toEqual({ workstreams: 1 });
    expect(changed).toHaveBeenCalledTimes(1);
    expect(await plugins.invoke("workstreams", "listAll", { databaseEpoch: 1 })).toEqual([created]);
    expect(plugins.revisions()).toEqual({ workstreams: 1 });
    await plugins.invoke("workstreams", "rename", { ...identity, id, title: "Returns" });
    expect(plugins.revisions()).toEqual({ workstreams: 2 });
    expect(changed).toHaveBeenCalledTimes(2);
  });

  it("refuses unknown methods, invalid input and results that break the method's schema", async () => {
    const { plugins, changed, store } = host();
    await expect(
      plugins.call({ plugin: "workstreams", method: "delete", input: identity }),
    ).rejects.toThrow("Unknown method");
    await expect(
      plugins.invoke("workstreams", "create", { ...identity, id: randomUUID(), title: " " }),
    ).rejects.toThrow();
    await expect(plugins.invoke("workstreams", "listAll", identity)).rejects.toThrow();
    expect(changed).not.toHaveBeenCalled();
    const id = randomUUID();
    await plugins.invoke("workstreams", "create", { ...identity, id, title: "Refunds" });
    // A row the result schema rejects never leaves the backend.
    store.run("UPDATE code60_workstreams SET autonomy = 'boundless' WHERE id = ?", id);
    await expect(plugins.invoke("workstreams", "listAll", { databaseEpoch: 1 })).rejects.toThrow();
  });

  it("lists every known project's workstreams, newest first, and leaves out unknown projects", async () => {
    const other = join(home, "blog");
    await mkdir(other);
    const paths: Record<string, string> = {
      [identity.projectId]: project,
      [randomUUID()]: other,
      [randomUUID()]: join(home, "gone"),
    };
    const [shop = "", blog = "", gone = ""] = Object.keys(paths);
    const assertDatabase = vi.fn();
    let day = 0;
    const { plugins } = host({
      assertDatabase,
      project: (request) => paths[request.projectId ?? ""] ?? "",
      knownProjects: () => [shop, blog].map((id) => ({ id, path: paths[id] ?? "" })),
      now: () => `2026-12-0${++day}T00:00:00.000Z`,
    });
    for (const [projectId, title] of [
      [shop, "Older"],
      [blog, "Newer"],
      [gone, "Gone"],
    ] as const)
      await plugins.invoke("workstreams", "create", {
        projectId,
        databaseEpoch: 1,
        id: randomUUID(),
        title,
      });
    assertDatabase.mockClear();
    const all = await plugins.invoke("workstreams", "listAll", { databaseEpoch: 1 });
    expect(all.map((entry) => [entry.projectId, entry.title])).toEqual([
      [blog, "Newer"],
      [shop, "Older"],
    ]);
    expect(assertDatabase).toHaveBeenCalledWith(1);
  });
});
