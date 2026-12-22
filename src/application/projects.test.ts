import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  COMMAND_LIMIT,
  DEFAULT_OPERATING_CONTRACT_CLAUSES,
  PROJECT_TASK_LIMIT,
  PROJECT_TASK_STATUSES,
} from "../bridge/index.js";
import { hostPlatform, privateDirectory } from "../platform/index.js";
import { PLUGIN_MIGRATIONS, projectTaskStore, specStore } from "./plugins/index.js";
import { filePreferences } from "./preferences.js";
import { openProjectDatabase, type ProjectDatabase, SCHEMA, sqliteAvailable } from "./projects.js";

const taskStore = (database: ProjectDatabase) => projectTaskStore(database.pluginStore());
const specsOf = (database: ProjectDatabase) => specStore(database.pluginStore());

/**
 * Asserts a private POSIX mode. On Windows a mode proves nothing, so there the host port judges
 * what the mode means: access for the owner alone.
 */
async function expectPrivate(path: string, mode: number): Promise<void> {
  const entry = await stat(path);
  if (process.platform === "win32") expect(hostPlatform().ownerOnly(path, entry)).toBe(true);
  else expect(entry.mode & 0o777).toBe(mode);
}

let root: string;
let directory: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "code60-projects-"));
  directory = join(root, "private");
  await privateDirectory(directory);
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

// Node.js 22.12 needs a flag for node:sqlite; the desktop app runs on Electron's newer Node.js.
describe.skipIf(!sqliteAvailable())("project database", () => {
  it("enumerates the complete search registry without changing the recent-history limit", () => {
    const db = openProjectDatabase(join(directory, "all.sqlite"), true);
    for (let i = 0; i < 205; i++) db.record(`/repo-${i}`, String(i));
    expect(db.list()).toHaveLength(200);
    expect(db.all()).toHaveLength(205);
    db.close();
  });

  const sqlite = () => process.getBuiltinModule("node:sqlite") as typeof import("node:sqlite");

  it("upgrades schema 4 without resetting canonical clause edits, then persists sorted commands", () => {
    const path = join(directory, "v4.sqlite");
    const db = openProjectDatabase(path, true);
    const clauses = { ...DEFAULT_OPERATING_CONTRACT_CLAUSES, role: "Keep this role." };
    db.savePromptTemplate("contract.operating", clauses, "a");
    db.record("/repo", "a");
    db.close();
    const old = new (sqlite().DatabaseSync)(path);
    old.exec("DROP TABLE code60_commands; UPDATE code60_meta SET value = '4' WHERE key = 'schema'");
    old.close();
    const upgraded = openProjectDatabase(path, false);
    expect(upgraded.commands()).toEqual([]);
    expect(upgraded.promptTemplates().templates["contract.operating"]).toEqual(clauses);
    expect(upgraded.list()).toHaveLength(1);
    const entry = {
      id: randomUUID(),
      name: "review",
      title: "Review",
      description: "",
      prompt: "Inspect.",
      createdAt: "a",
      updatedAt: "a",
    };
    upgraded.saveCommand(entry);
    upgraded.saveCommand({ ...entry, id: randomUUID(), name: "audit" });
    expect(upgraded.commands().map((entry) => entry.name)).toEqual(["audit", "review"]);
    expect(upgraded.command("REVIEW")).toEqual(entry);
    expect(() => upgraded.saveCommand({ ...entry, id: randomUUID() })).toThrow(/already exists/);
    expect(() => upgraded.saveCommand({ ...entry, prompt: " " })).toThrow();
    upgraded.saveCommand({ ...entry, title: "Updated", createdAt: "wrong", updatedAt: "b" });
    upgraded.close();
    const reopened = openProjectDatabase(path, false);
    expect(reopened.command("review")).toEqual({ ...entry, title: "Updated", updatedAt: "b" });
    reopened.deleteCommand(entry.id);
    expect(reopened.command("review")).toBeUndefined();
    reopened.close();
  });

  it("enforces the command count while still permitting updates and replacement after deletion", () => {
    const db = openProjectDatabase(join(directory, "limit.sqlite"), true);
    const entries = Array.from({ length: COMMAND_LIMIT }, (_, index) => ({
      id: randomUUID(),
      name: `command-${index}`,
      title: "Title",
      description: "",
      prompt: "Prompt",
      createdAt: "a",
      updatedAt: "a",
    }));
    for (const entry of entries) db.saveCommand(entry);
    const first = entries[0] as (typeof entries)[number];
    const next = { ...first, id: randomUUID(), name: "extra" };
    expect(() => db.saveCommand(next)).toThrow(/at most 200/);
    db.saveCommand({ ...first, title: "Updated" });
    expect(db.commands()).toHaveLength(COMMAND_LIMIT);
    db.deleteCommand(first.id);
    db.saveCommand(next);
    expect(db.commands()).toHaveLength(COMMAND_LIMIT);
    db.close();
  });

  it("upgrades schema 5 to 6 by clearing legacy camelCase prompt rows while preserving canonical data", () => {
    const path = join(directory, "contract-reset.sqlite");
    const db = openProjectDatabase(path, true);
    db.record("/repo", "2026-01-01");
    db.savePromptTemplate("handoff.summary", "Summary {{agent}}", "2026-01-01");
    db.close();
    const raw = new (sqlite().DatabaseSync)(path);
    raw.exec(
      "UPDATE code60_meta SET value = '5' WHERE key = 'schema';" +
        "INSERT INTO code60_prompt_templates VALUES ('operatingContract', 'Legacy contract', 'x');" +
        "INSERT INTO code60_prompt_templates VALUES ('handoffSummary', 'Legacy summary', 'x');" +
        "INSERT INTO code60_prompt_templates VALUES ('handoffTurn', 'Legacy {{message}}', 'x');" +
        "INSERT INTO code60_prompt_templates VALUES ('workerUpdates', 'Legacy {{updates}}', 'x');",
    );
    raw.close();
    const upgraded = openProjectDatabase(path, false);
    expect(upgraded.list()).toMatchObject([{ path: "/repo", openedAt: "2026-01-01" }]);
    expect(upgraded.promptTemplates()).toEqual({
      templates: { "handoff.summary": "Summary {{agent}}" },
      skipped: [],
    });
    const clauses = {
      ...DEFAULT_OPERATING_CONTRACT_CLAUSES,
      role: "A new role.",
      planning: "Plan first.",
    };
    upgraded.savePromptTemplate("contract.operating", clauses, "2026-02-01");
    upgraded.close();
    const reopened = openProjectDatabase(path, false);
    expect(reopened.promptTemplates().templates).toEqual({
      "contract.operating": clauses,
      "handoff.summary": "Summary {{agent}}",
    });
    reopened.close();
  });

  it("saves all clauses together, rejects invalid replacements, and resets only the contract", () => {
    const path = join(directory, "clauses.sqlite");
    const db = openProjectDatabase(path, true);
    const clauses = {
      ...DEFAULT_OPERATING_CONTRACT_CLAUSES,
      planning: "Plan.\nThen wait.",
      role: "A role.",
    };
    db.savePromptTemplate("contract.operating", clauses, "2026-01-01");
    db.savePromptTemplate("worker.updates.project", "{{updates}}", "2026-01-01");
    expect(() =>
      db.savePromptTemplate(
        "contract.operating",
        { ...clauses, role: "Changed.", planning: "" },
        "2026-02-01",
      ),
    ).toThrow();
    expect(db.promptTemplates().templates["contract.operating"]).toEqual(clauses);
    const competing = new (sqlite().DatabaseSync)(path);
    try {
      competing.exec("BEGIN EXCLUSIVE");
      expect(() =>
        db.savePromptTemplate("contract.operating", { ...clauses, role: "Changed." }, "2026-02-01"),
      ).toThrow(/locked/);
      competing.exec("ROLLBACK");
    } finally {
      competing.close();
    }
    expect(db.promptTemplates().templates["contract.operating"]).toEqual(clauses);
    db.deletePromptTemplate("contract.operating");
    expect(db.promptTemplates().templates).toEqual({ "worker.updates.project": "{{updates}}" });
    db.close();
  });

  it("skips malformed persisted clause data instead of sending it as instructions", () => {
    const path = join(directory, "bad-clauses.sqlite");
    openProjectDatabase(path, true).close();
    for (const value of ["not JSON", JSON.stringify({ role: "Missing other clauses." })]) {
      const raw = new (sqlite().DatabaseSync)(path);
      raw
        .prepare("INSERT OR REPLACE INTO code60_prompt_templates VALUES (?, ?, ?)")
        .run("contract.operating", value, "x");
      raw.close();
      const db = openProjectDatabase(path, false);
      expect(db.promptTemplates().templates).toEqual({});
      expect(db.promptTemplates().skipped).toHaveLength(1);
      db.close();
    }
  });

  it("migrates schema 1 without losing project history and keeps the retired configurations table", () => {
    const path = join(directory, "old.sqlite");
    const old = new (sqlite().DatabaseSync)(path);
    old.exec(
      "CREATE TABLE code60_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);" +
        "INSERT INTO code60_meta VALUES ('app', 'code60'), ('schema', '1');" +
        "CREATE TABLE code60_projects (path TEXT PRIMARY KEY, opened_at TEXT NOT NULL);" +
        "INSERT INTO code60_projects VALUES ('/repo', '2026-01-01');",
    );
    old.close();
    const db = openProjectDatabase(path, false);
    expect(db.list()).toMatchObject([{ path: "/repo", openedAt: "2026-01-01" }]);
    expect(db.promptTemplates()).toEqual({ templates: {}, skipped: [] });
    db.close();
    // Saved run configurations were removed, but their table stays so an older Code60 that
    // checks for it still opens this database.
    const check = new (sqlite().DatabaseSync)(path);
    expect(check.prepare("SELECT * FROM code60_run_configurations").all()).toEqual([]);
    check.close();
  });

  it("leaves rows of the retired run configurations table untouched", () => {
    const path = join(directory, "saved.sqlite");
    openProjectDatabase(path, true).close();
    const raw = new (sqlite().DatabaseSync)(path);
    raw.exec(
      "INSERT INTO code60_run_configurations VALUES ('team', 'Team', 'team', '{\"agents\":[\"claude\"]}', 1, NULL);",
    );
    raw.close();
    const db = openProjectDatabase(path, false);
    db.record("/repo", "2026-02-01");
    db.close();
    const check = new (sqlite().DatabaseSync)(path);
    expect(check.prepare("SELECT id, name FROM code60_run_configurations").all()).toEqual([
      { id: "team", name: "Team" },
    ]);
    check.close();
  });

  it("upgrades schema 2 in place and keeps saved prompt template edits", () => {
    const path = join(directory, "v2.sqlite");
    const old = new (sqlite().DatabaseSync)(path);
    old.exec(
      "CREATE TABLE code60_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);" +
        "INSERT INTO code60_meta VALUES ('app', 'code60'), ('schema', '2');" +
        "CREATE TABLE code60_projects (path TEXT PRIMARY KEY, opened_at TEXT NOT NULL);" +
        "INSERT INTO code60_projects VALUES ('/repo', '2026-01-01');" +
        "CREATE TABLE code60_run_configurations (id TEXT PRIMARY KEY, name TEXT NOT NULL, " +
        "name_key TEXT NOT NULL UNIQUE, settings TEXT NOT NULL, uses INTEGER NOT NULL, last_used TEXT);",
    );
    old.close();
    const db = openProjectDatabase(path, false);
    expect(db.list()).toMatchObject([{ path: "/repo", openedAt: "2026-01-01" }]);
    expect(db.promptTemplates()).toEqual({ templates: {}, skipped: [] });
    db.savePromptTemplate("handoff.first-turn", "Hi {{message}}", "2026-02-01");
    db.savePromptTemplate("handoff.first-turn", "Again {{message}}", "2026-02-02");
    expect(() => db.savePromptTemplate("handoff.first-turn", "{{summary}}", "2026-02-03")).toThrow(
      /must include/,
    );
    db.close();
    const again = openProjectDatabase(path, false);
    expect(again.promptTemplates().templates).toEqual({
      "handoff.first-turn": "Again {{message}}",
    });
    again.deletePromptTemplate("handoff.first-turn");
    again.deletePromptTemplate("handoff.summary");
    expect(again.promptTemplates().templates).toEqual({});
    again.close();
    const check = new (sqlite().DatabaseSync)(path);
    expect(check.prepare("SELECT value FROM code60_meta WHERE key = 'schema'").get()).toEqual({
      value: String(SCHEMA),
    });
    check.close();
  });

  it("skips saved prompt templates that are unknown or invalid", () => {
    const path = join(directory, "prompts.sqlite");
    openProjectDatabase(path, true).close();
    const raw = new (sqlite().DatabaseSync)(path);
    raw.exec(
      "INSERT INTO code60_prompt_templates VALUES ('handoff.first-turn', '{{summary}}', 'x');" +
        "INSERT INTO code60_prompt_templates VALUES ('other', 'x', 'x');" +
        "INSERT INTO code60_prompt_templates VALUES ('handoff.summary', 'S {{status}}', 'x');",
    );
    raw.close();
    const db = openProjectDatabase(path, false);
    const saved = db.promptTemplates();
    db.close();
    expect(saved.templates).toEqual({ "handoff.summary": "S {{status}}" });
    expect(saved.skipped).toEqual([
      "Ignored the saved handoff.first-turn prompt template: it must include {{message}}",
      "Ignored a saved prompt template with an unknown ID: other",
    ]);
  });

  it("keeps a saved edit to the removed Memory Tester prompt without reading or reporting it", () => {
    const path = join(directory, "retired-prompt.sqlite");
    openProjectDatabase(path, true).close();
    const raw = new (sqlite().DatabaseSync)(path);
    raw.exec(
      "INSERT INTO code60_prompt_templates VALUES ('memory.episodic-instructions', 'Extract.', 'x');",
    );
    raw.close();
    const db = openProjectDatabase(path, false);
    expect(db.promptTemplates()).toEqual({ templates: {}, skipped: [] });
    db.close();
    const check = new (sqlite().DatabaseSync)(path);
    expect(check.prepare("SELECT id FROM code60_prompt_templates").all()).toEqual([
      { id: "memory.episodic-instructions" },
    ]);
    check.close();
  });

  it("creates a private database and keeps history across connections, newest first", async () => {
    const path = join(directory, "code60.sqlite");
    const first = openProjectDatabase(path, true);
    first.record("/repos/a", "2026-01-01T00:00:00.000Z");
    first.record("/repos/b", "2026-01-02T00:00:00.000Z");
    first.record("/repos/a", "2026-01-03T00:00:00.000Z");
    first.close();
    await expectPrivate(path, 0o600);
    const second = openProjectDatabase(path, false);
    expect(second.list()).toMatchObject([
      { path: "/repos/a", openedAt: "2026-01-03T00:00:00.000Z" },
      { path: "/repos/b", openedAt: "2026-01-02T00:00:00.000Z" },
    ]);
    second.remove("/repos/a");
    second.remove("/repos/unknown");
    expect(second.list()).toMatchObject([
      { path: "/repos/b", openedAt: "2026-01-02T00:00:00.000Z" },
    ]);
    second.clear();
    expect(second.list()).toEqual([]);
    second.close();
    const third = openProjectDatabase(path, false);
    expect(third.list()).toEqual([]);
    third.close();
  });

  it("creates a private sibling workspace and preserves existing contents on reconnect", async () => {
    const path = join(directory, "code60.sqlite");
    const workspace = join(directory, ".code60_workspace");
    openProjectDatabase(path, true).close();
    expect((await stat(workspace)).isDirectory()).toBe(true);
    await expectPrivate(workspace, 0o700);
    const marker = join(workspace, "keep.txt");
    await writeFile(marker, "existing workspace data");
    openProjectDatabase(path, false).close();
    expect(await readFile(marker, "utf8")).toBe("existing workspace data");
  });

  it("recreates a missing sibling workspace when opening an existing database", async () => {
    const path = join(directory, "code60.sqlite");
    const workspace = join(directory, ".code60_workspace");
    const first = openProjectDatabase(path, true);
    first.record("/repos/keep", "2026-01-01");
    first.close();
    await rm(workspace, { recursive: true });
    const again = openProjectDatabase(path, false);
    try {
      expect((await stat(workspace)).isDirectory()).toBe(true);
      expect(again.list()).toMatchObject([{ path: "/repos/keep", openedAt: "2026-01-01" }]);
    } finally {
      again.close();
    }
  });

  it("reports a conflicting workspace file without replacing it or damaging the database", async () => {
    const path = join(directory, "code60.sqlite");
    const workspace = join(directory, ".code60_workspace");
    openProjectDatabase(path, true).close();
    await rm(workspace, { recursive: true });
    await writeFile(workspace, "keep this file");
    expect(() => openProjectDatabase(path, false)).toThrow(/Could not open.*code60.sqlite/);
    expect(await readFile(workspace, "utf8")).toBe("keep this file");
    await rm(workspace);
    const again = openProjectDatabase(path, false);
    try {
      expect(again.list()).toEqual([]);
    } finally {
      again.close();
    }
  });

  it("never creates a missing database when opening an existing one", async () => {
    const path = join(directory, "missing.sqlite");
    expect(() => openProjectDatabase(path, false)).toThrow(/not found/);
    await expect(stat(path)).rejects.toThrow();
    await expect(stat(join(directory, ".code60_workspace"))).rejects.toThrow();
  });

  it("rejects other SQLite databases and leaves their data untouched", () => {
    const path = join(directory, "other.sqlite");
    const other = new (sqlite().DatabaseSync)(path);
    other.exec("CREATE TABLE notes (text TEXT); INSERT INTO notes VALUES ('keep');");
    other.close();
    expect(() => openProjectDatabase(path, true)).toThrow(/not a Code60 database/);
    const check = new (sqlite().DatabaseSync)(path);
    expect(check.prepare("SELECT name FROM sqlite_master").all()).toEqual([{ name: "notes" }]);
    expect(check.prepare("SELECT text FROM notes").all()).toEqual([{ text: "keep" }]);
    check.close();
  });

  it("rejects databases from a newer version", () => {
    const path = join(directory, "newer.sqlite");
    openProjectDatabase(path, true).close();
    const db = new (sqlite().DatabaseSync)(path);
    db.prepare("UPDATE code60_meta SET value = ? WHERE key = 'schema'").run(String(SCHEMA + 1));
    db.close();
    expect(() => openProjectDatabase(path, false)).toThrow(/newer version/);
  });

  it("rejects files that are not databases without changing them", async () => {
    const path = join(directory, "notes.db");
    await writeFile(path, "plain text that is not SQLite\n".repeat(20));
    expect(() => openProjectDatabase(path, false)).toThrow(/Could not open/);
    expect(await readFile(path, "utf8")).toBe("plain text that is not SQLite\n".repeat(20));
  });
});

describe.skipIf(!sqliteAvailable())("project tasks", () => {
  const sqlite = () => process.getBuiltinModule("node:sqlite") as typeof import("node:sqlite");
  const task = (name: string) => ({ id: randomUUID(), specId: randomUUID(), name });

  it("creates fresh databases at the current schema with the task table", () => {
    const path = join(directory, "fresh.sqlite");
    openProjectDatabase(path, true).close();
    const raw = new (sqlite().DatabaseSync)(path);
    expect(raw.prepare("SELECT value FROM code60_meta WHERE key = 'schema'").get()).toEqual({
      value: "8",
    });
    expect(raw.prepare("SELECT COUNT(*) AS count FROM code60_project_tasks").get()).toEqual({
      count: 0,
    });
    raw.close();
    expect(SCHEMA).toBe(8);
  });

  it("keeps a project's stored ID while it is known and mints a new one after forgetting", () => {
    const db = openProjectDatabase(join(directory, "ids.sqlite"), true);
    db.record("/a", "2026-01-01");
    db.record("/b", "2026-01-02");
    const a = db.all().find((entry) => entry.path === "/a");
    const b = db.all().find((entry) => entry.path === "/b");
    expect(a?.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(a?.id).not.toBe(b?.id);
    db.record("/a", "2026-01-03");
    expect(db.list()[0]).toEqual({ path: "/a", openedAt: "2026-01-03", id: a?.id });
    db.remove("/a");
    db.record("/a", "2026-01-04");
    expect(db.list()[0]).toMatchObject({ path: "/a" });
    expect(db.list()[0]?.id).not.toBe(a?.id);
    db.close();
  });

  it("upgrades schema 7 by giving every known project a stored ID", () => {
    const path = join(directory, "v7.sqlite");
    const raw = new (sqlite().DatabaseSync)(path);
    raw.exec(
      "CREATE TABLE code60_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);" +
        "CREATE TABLE code60_projects (path TEXT PRIMARY KEY, opened_at TEXT NOT NULL);" +
        "INSERT INTO code60_meta VALUES ('app', 'code60'), ('schema', '7');" +
        "INSERT INTO code60_projects VALUES ('/a', '2026-01-01'), ('/b', '2026-01-02');",
    );
    raw.close();
    const upgraded = openProjectDatabase(path, false);
    const ids = upgraded.all().map((entry) => entry.id);
    expect(ids).toHaveLength(2);
    expect(ids.every((id) => /^[0-9a-f-]{36}$/.test(id))).toBe(true);
    expect(new Set(ids).size).toBe(2);
    upgraded.close();
    // Reopening keeps the IDs the upgrade stored.
    const again = openProjectDatabase(path, false);
    expect(again.all().map((entry) => entry.id)).toEqual(ids);
    again.close();
    const check = new (sqlite().DatabaseSync)(path);
    expect(() =>
      check.prepare("UPDATE code60_projects SET id = ? WHERE path = '/b'").run(ids[0] ?? ""),
    ).toThrow(/UNIQUE/);
    check.close();
  });

  it("upgrades schema 6 by adding an empty task table and keeping existing data", () => {
    const path = join(directory, "v6.sqlite");
    const db = openProjectDatabase(path, true);
    db.record("/repo", "2026-01-01");
    db.close();
    const raw = new (sqlite().DatabaseSync)(path);
    raw.exec(
      "DROP TABLE code60_project_tasks; UPDATE code60_meta SET value = '6' WHERE key = 'schema';" +
        "DELETE FROM code60_meta WHERE key = 'plugin:tasks:schema'",
    );
    raw.close();
    const upgraded = openProjectDatabase(path, false);
    expect(upgraded.list()).toMatchObject([{ path: "/repo", openedAt: "2026-01-01" }]);
    expect(taskStore(upgraded).projectTasks("/repo")).toEqual([]);
    taskStore(upgraded).createProjectTask("/repo", task("First"), "2026-01-02");
    expect(
      taskStore(upgraded)
        .projectTasks("/repo")
        .map((entry) => entry.name),
    ).toEqual(["First"]);
    upgraded.close();
    const check = new (sqlite().DatabaseSync)(path);
    expect(check.prepare("SELECT value FROM code60_meta WHERE key = 'schema'").get()).toEqual({
      value: String(SCHEMA),
    });
    check.close();
  });

  it("keeps the tasks of a schema 7 database saved before Project Tasks became a plugin", () => {
    const path = join(directory, "pre-plugin.sqlite");
    const db = openProjectDatabase(path, true);
    const saved = task("Saved before plugins");
    taskStore(db).createProjectTask("/repo", saved, "2026-01-01");
    db.close();
    // Databases written before plugins had their own versions have the task table but no plugin version, and no
    // task of theirs has a spec yet.
    const raw = new (sqlite().DatabaseSync)(path);
    raw.exec(
      "DELETE FROM code60_meta WHERE key IN ('plugin:tasks:schema', 'plugin:task-specs:schema')",
    );
    raw.close();
    const reopened = openProjectDatabase(path, false);
    const [kept] = taskStore(reopened).projectTasks("/repo");
    expect(kept).toMatchObject({ id: saved.id, name: "Saved before plugins", status: "spec" });
    // The upgrade gives the task a spec of its own, named after it.
    expect(specsOf(reopened).get("/repo", kept?.specId ?? "")).toMatchObject({
      title: "Saved before plugins",
      intent: "Saved before plugins",
    });
    reopened.close();
    const check = new (sqlite().DatabaseSync)(path);
    expect(
      check
        .prepare("SELECT key, value FROM code60_meta WHERE key LIKE 'plugin:%' ORDER BY key")
        .all(),
    ).toEqual([
      { key: "plugin:agent-messages:schema", value: "1" },
      { key: "plugin:factory:schema", value: "7" },
      { key: "plugin:specs:schema", value: "3" },
      { key: "plugin:task-specs:schema", value: "1" },
      { key: "plugin:tasks:schema", value: "4" },
      { key: "plugin:workstreams:schema", value: "1" },
    ]);
    expect(check.prepare("SELECT value FROM code60_meta WHERE key = 'schema'").get()).toEqual({
      value: String(SCHEMA),
    });
    check.close();
  });

  it("refuses plugin tables saved by a newer Code60 and leaves the file unchanged", () => {
    const path = join(directory, "newer-plugin.sqlite");
    openProjectDatabase(path, true).close();
    const raw = new (sqlite().DatabaseSync)(path);
    raw.exec("UPDATE code60_meta SET value = '5' WHERE key = 'plugin:tasks:schema'");
    raw.close();
    expect(() => openProjectDatabase(path, false)).toThrow(
      "The tasks plugin data was saved by a newer version of Code60",
    );
    const check = new (sqlite().DatabaseSync)(path);
    expect(
      check.prepare("SELECT value FROM code60_meta WHERE key = 'plugin:tasks:schema'").get(),
    ).toEqual({ value: "5" });
    check.close();
  });

  it("creates tasks at the top of Spec, keeps edits in place and refuses stale revisions", () => {
    const db = openProjectDatabase(join(directory, "tasks.sqlite"), true);
    const a = task("A");
    const b = task("B");
    const c = task("C");
    for (const entry of [a, b, c]) taskStore(db).createProjectTask("/repo", entry, "2026-01-01");
    let tasks = taskStore(db).projectTasks("/repo");
    // Every new task starts at the top of Spec, linked to its spec.
    expect(
      tasks.map((entry) => [entry.name, entry.status, entry.position, entry.revision]),
    ).toEqual([
      ["C", "spec", 0, 1],
      ["B", "spec", 1, 1],
      ["A", "spec", 2, 1],
    ]);
    expect(taskStore(db).projectTaskOfSpec("/repo", b.specId)?.id).toBe(b.id);
    expect(taskStore(db).projectTaskOfSpec("/other", b.specId)).toBeUndefined();
    // A spec has one task.
    expect(() =>
      taskStore(db).createProjectTask("/repo", { ...task("Twin"), specId: a.specId }, "x"),
    ).toThrow(/UNIQUE/);
    taskStore(db).placeProjectTask(
      "/repo",
      { id: a.id, revision: 1, status: "done", index: 0 },
      "2026-01-02",
    );
    // An edit changes the name and tags but never the status, place or spec.
    taskStore(db).updateProjectTask(
      "/repo",
      { id: a.id, revision: 2, name: "Renamed" },
      "2026-01-03",
    );
    tasks = taskStore(db).projectTasks("/repo");
    expect(tasks.find((entry) => entry.id === a.id)).toMatchObject({
      name: "Renamed",
      specId: a.specId,
      status: "done",
      position: 0,
      revision: 3,
      updatedAt: "2026-01-03",
    });
    expect(tasks.find((entry) => entry.id === c.id)).toMatchObject({ position: 0, revision: 1 });
    expect(() =>
      taskStore(db).updateProjectTask("/repo", { id: a.id, revision: 2, name: "Late" }, "x"),
    ).toThrow("This spec changed. Reload and try again.");
    expect(() =>
      taskStore(db).updateProjectTask("/repo", { id: randomUUID(), revision: 1, name: "X" }, "x"),
    ).toThrow("This spec no longer exists");
    expect(() =>
      taskStore(db).createProjectTask("/repo", { ...task("Bad"), name: "two\nlines" }, "x"),
    ).toThrow();
    db.close();
  });

  it("places tasks at exact positions, renumbers statuses and bumps only the moved task", () => {
    const db = openProjectDatabase(join(directory, "place.sqlite"), true);
    const a = task("A");
    const b = task("B");
    const c = task("C");
    const d = task("D");
    const r = task("R");
    taskStore(db).createProjectTask("/repo", r, "2026-01-01");
    taskStore(db).placeProjectTask(
      "/repo",
      { id: r.id, revision: 1, status: "ready", index: 0 },
      "2026-01-01",
    );
    // Created at the top, so Spec reads A, B, C, D after creating them in reverse.
    for (const entry of [d, c, b, a]) taskStore(db).createProjectTask("/repo", entry, "2026-01-01");
    const column = (status: string) =>
      taskStore(db)
        .projectTasks("/repo")
        .filter((entry) => entry.status === status)
        .sort((left, right) => left.position - right.position);
    const names = (status: string) => column(status).map((entry) => entry.name);
    const revision = (id: string) =>
      taskStore(db)
        .projectTasks("/repo")
        .find((entry) => entry.id === id)?.revision ?? 0;
    const place = (id: string, status: "spec" | "ready" | "done", index: number) =>
      taskStore(db).placeProjectTask(
        "/repo",
        { id, revision: revision(id), status, index },
        "2026-01-02",
      );
    expect(names("spec")).toEqual(["A", "B", "C", "D"]);

    place(a.id, "spec", 1);
    expect(names("spec")).toEqual(["B", "A", "C", "D"]);
    place(a.id, "spec", 0);
    expect(names("spec")).toEqual(["A", "B", "C", "D"]);
    place(b.id, "spec", 3);
    expect(names("spec")).toEqual(["A", "C", "D", "B"]);
    place(b.id, "spec", 0);
    expect(names("spec")).toEqual(["B", "A", "C", "D"]);
    expect(column("spec").map((entry) => entry.position)).toEqual([0, 1, 2, 3]);
    expect([revision(a.id), revision(b.id), revision(c.id), revision(d.id)]).toEqual([3, 3, 1, 1]);

    place(c.id, "ready", 1);
    expect(names("spec")).toEqual(["B", "A", "D"]);
    expect(names("ready")).toEqual(["R", "C"]);
    expect(column("spec").map((entry) => entry.position)).toEqual([0, 1, 2]);
    expect(column("ready").map((entry) => entry.position)).toEqual([0, 1]);
    expect(revision(r.id)).toBe(2);
    expect(
      taskStore(db)
        .projectTasks("/repo")
        .find((entry) => entry.id === c.id),
    ).toMatchObject({
      status: "ready",
      position: 1,
      revision: 2,
      updatedAt: "2026-01-02",
    });

    // An index past the end of a status lands at its end; an empty status takes it at 0.
    place(d.id, "ready", PROJECT_TASK_LIMIT);
    expect(names("ready")).toEqual(["R", "C", "D"]);
    place(d.id, "done", 7);
    expect(column("done").map((entry) => [entry.name, entry.position])).toEqual([["D", 0]]);

    expect(() =>
      taskStore(db).placeProjectTask(
        "/repo",
        { id: a.id, revision: 1, status: "done", index: 0 },
        "x",
      ),
    ).toThrow("This spec changed. Reload and try again.");
    expect(() =>
      taskStore(db).placeProjectTask(
        "/repo",
        { id: randomUUID(), revision: 1, status: "done", index: 0 },
        "x",
      ),
    ).toThrow("This spec no longer exists");
    expect(() =>
      taskStore(db).placeProjectTask(
        "/other",
        { id: a.id, revision: 3, status: "done", index: 0 },
        "x",
      ),
    ).toThrow("This spec no longer exists");
    expect(names("spec")).toEqual(["B", "A"]);
    db.close();
  });

  it("keeps the displayed order of existing tasks with gaps or ties in their positions", () => {
    const path = join(directory, "legacy.sqlite");
    const db = openProjectDatabase(path, true);
    const a = task("A");
    const b = task("B");
    const c = task("C");
    for (const entry of [a, b, c]) taskStore(db).createProjectTask("/repo", entry, "2026-01-01");
    db.close();
    // Before this release, moves appended MAX(position) + 1, leaving gaps and ties.
    const raw = new (sqlite().DatabaseSync)(path);
    const set = raw.prepare("UPDATE code60_project_tasks SET position = ? WHERE id = ?");
    set.run(4, a.id);
    set.run(9, b.id);
    set.run(9, c.id);
    raw.prepare("UPDATE code60_project_tasks SET created_at = '2026-01-02' WHERE id = ?").run(c.id);
    raw.close();
    const reopened = openProjectDatabase(path, false);
    const order = () =>
      taskStore(reopened)
        .projectTasks("/repo")
        .map((entry) => entry.name);
    expect(order()).toEqual(["A", "B", "C"]);
    const saved = taskStore(reopened)
      .projectTasks("/repo")
      .find((entry) => entry.id === c.id);
    taskStore(reopened).placeProjectTask(
      "/repo",
      { id: c.id, revision: saved?.revision ?? 0, status: "spec", index: 1 },
      "x",
    );
    expect(order()).toEqual(["A", "C", "B"]);
    expect(
      taskStore(reopened)
        .projectTasks("/repo")
        .map((entry) => entry.position),
    ).toEqual([0, 1, 2]);
    reopened.close();
  });

  it("scopes tasks to their project and keeps them when recent history is removed", () => {
    const path = join(directory, "scoped.sqlite");
    const db = openProjectDatabase(path, true);
    const mine = task("Mine");
    db.record("/one", "a");
    taskStore(db).createProjectTask("/one", mine, "a");
    taskStore(db).createProjectTask("/two", task("Theirs"), "a");
    expect(
      taskStore(db)
        .projectTasks("/two")
        .map((entry) => entry.name),
    ).toEqual(["Theirs"]);
    expect(() =>
      taskStore(db).updateProjectTask("/two", { id: mine.id, revision: 1, name: "Taken" }, "b"),
    ).toThrow("This spec no longer exists");
    expect(taskStore(db).deleteProjectTask("/two", mine.id)).toBe(false);
    db.remove("/one");
    db.clear();
    db.close();
    const reopened = openProjectDatabase(path, false);
    expect(
      taskStore(reopened)
        .projectTasks("/one")
        .map((entry) => entry.name),
    ).toEqual(["Mine"]);
    expect(taskStore(reopened).deleteProjectTask("/one", mine.id)).toBe(true);
    expect(taskStore(reopened).projectTasks("/one")).toEqual([]);
    reopened.close();
  });

  it("upgrades version 1 task tables to the fixed statuses, keeping every task", () => {
    const path = join(directory, "tasks-v1.sqlite");
    openProjectDatabase(path, true).close();
    const raw = new (sqlite().DatabaseSync)(path);
    const id = randomUUID();
    raw.exec(
      "DROP TABLE code60_project_tasks;" +
        `${PLUGIN_MIGRATIONS.find((entry) => entry.plugin === "tasks")?.scripts[0]};` +
        "UPDATE code60_meta SET value = '1' WHERE key = 'plugin:tasks:schema';" +
        "DELETE FROM code60_meta WHERE key = 'plugin:task-specs:schema'",
    );
    raw
      .prepare(
        "INSERT INTO code60_project_tasks VALUES (?, '/repo', 'Old', 'Kept', 'ready', 0, 3, 'a', 'b')",
      )
      .run(id);
    raw.close();
    const db = openProjectDatabase(path, false);
    // The old Ready moved to Backlog, which became Spec; each move is a new revision.
    const [old] = taskStore(db).projectTasks("/repo");
    expect(old).toEqual(
      expect.objectContaining({ id, name: "Old", status: "spec", tags: [], revision: 5 }),
    );
    // The description became the intent of the task's new spec.
    expect(specsOf(db).get("/repo", old?.specId ?? "")).toMatchObject({
      title: "Old",
      intent: "Kept",
      revision: 1,
    });
    db.close();
  });

  it("upgrades version 2 boards to Spec in board order, Backlog before the Factory's Spec column, giving every task a spec", () => {
    const path = join(directory, "tasks-v2.sqlite");
    openProjectDatabase(path, true).close();
    const scripts = PLUGIN_MIGRATIONS.find((entry) => entry.plugin === "tasks")?.scripts ?? [];
    const raw = new (sqlite().DatabaseSync)(path);
    raw.exec(
      `DROP TABLE code60_project_tasks; ${scripts[0]}; ${scripts[1]};` +
        "UPDATE code60_meta SET value = '2' WHERE key = 'plugin:tasks:schema';" +
        "DELETE FROM code60_meta WHERE key = 'plugin:task-specs:schema'",
    );
    const review = randomUUID();
    const insert = raw.prepare(
      "INSERT INTO code60_project_tasks (id, project_path, name, description, status, tags, position, revision, created_at, updated_at) " +
        "VALUES (?, ?, ?, '', ?, '[]', ?, 1, 'a', 'a')",
    );
    // IDs in the order tasks are added, so ties in position sort the same way every run.
    const ids = new Map<string, string>();
    const add = (project: string, name: string, status: string, position: number) => {
      ids.set(name, `01900000-0000-4000-8000-${String(ids.size + 1).padStart(12, "0")}`);
      insert.run(ids.get(name) ?? "", project, name, status, position);
    };
    // /repo saved its own columns: Ready first, a custom Review, and the Factory's Spec.
    const column = raw.prepare(
      "INSERT INTO code60_project_task_columns (project_path, id, name, position) VALUES ('/repo', ?, ?, ?)",
    );
    for (const [position, [id, name]] of [
      ["ready", "Ready"],
      ["backlog", "Backlog"],
      [review, "Review"],
      ["factory-spec", "Mine"],
      ["done", "Done"],
    ].entries())
      column.run(id ?? "", name ?? "", position);
    add("/repo", "Second backlog", "backlog", 1);
    add("/repo", "First backlog", "backlog", 0);
    add("/repo", "Ready", "ready", 0);
    add("/repo", "Review 2", review, 1);
    add("/repo", "Review 1", review, 0);
    add("/repo", "Specced", "factory-spec", 0);
    add("/repo", "Shipped", "done", 0);
    // /old never changed its columns, so it used the defaults.
    add("/old", "Doing", "in-progress", 0);
    add("/old", "Next", "ready", 0);
    raw.close();

    const db = openProjectDatabase(path, false);
    // Grouped by column in board order; positions only order tasks within a column.
    const board = (project: string) =>
      taskStore(db)
        .projectTasks(project)
        .sort(
          (left, right) =>
            PROJECT_TASK_STATUSES.indexOf(left.status) -
              PROJECT_TASK_STATUSES.indexOf(right.status) || left.position - right.position,
        )
        .map((entry) => [entry.name, entry.status, entry.position, entry.revision]);
    // Backlog keeps its own tasks first, then the moved ones in their old column order; the
    // Factory's Spec column follows the whole of Backlog.
    expect(board("/repo")).toEqual([
      ["First backlog", "spec", 0, 2],
      ["Second backlog", "spec", 1, 2],
      ["Ready", "spec", 2, 3],
      ["Review 1", "spec", 3, 3],
      ["Review 2", "spec", 4, 3],
      ["Specced", "spec", 5, 2],
      ["Shipped", "done", 0, 1],
    ]);
    expect(board("/old")).toEqual([
      ["Next", "spec", 0, 3],
      ["Doing", "spec", 1, 3],
    ]);
    // Every task has a spec of its own, named after it.
    for (const project of ["/repo", "/old"])
      for (const entry of taskStore(db).projectTasks(project))
        expect(specsOf(db).get(project, entry.specId).title).toBe(entry.name);
    expect(specsOf(db).list("/repo")).toHaveLength(7);
    db.close();
    const check = new (sqlite().DatabaseSync)(path);
    expect(
      check
        .prepare("SELECT name FROM sqlite_master WHERE name = 'code60_project_task_columns'")
        .all(),
    ).toEqual([]);
    expect(
      check.prepare("SELECT value FROM code60_meta WHERE key = 'plugin:tasks:schema'").get(),
    ).toEqual({ value: "4" });
    check.close();
  });

  it("saves tags and keeps them when an edit leaves them out", () => {
    const db = openProjectDatabase(join(directory, "tags.sqlite"), true);
    const entry = { ...task("Tagged"), tags: ["UI", "bug"] };
    taskStore(db).createProjectTask("/repo", entry, "a");
    expect(taskStore(db).projectTasks("/repo")[0]?.tags).toEqual(["UI", "bug"]);
    taskStore(db).updateProjectTask("/repo", { id: entry.id, revision: 1, name: "Renamed" }, "b");
    expect(taskStore(db).projectTasks("/repo")[0]).toMatchObject({
      name: "Renamed",
      tags: ["UI", "bug"],
    });
    taskStore(db).updateProjectTask("/repo", { id: entry.id, revision: 2, tags: [] }, "c");
    expect(taskStore(db).projectTasks("/repo")[0]?.tags).toEqual([]);
    expect(() =>
      taskStore(db).createProjectTask("/repo", { ...task("Twice"), tags: ["a", "A"] }, "d"),
    ).toThrow();
    db.close();
  });

  it("limits the number of tasks per project", () => {
    const db = openProjectDatabase(join(directory, "limit.sqlite"), true);
    for (let index = 0; index < PROJECT_TASK_LIMIT; index++)
      taskStore(db).createProjectTask("/full", task(`Task ${index}`), "a");
    expect(() => taskStore(db).createProjectTask("/full", task("Extra"), "a")).toThrow(
      `You can save at most ${PROJECT_TASK_LIMIT} specs in a project`,
    );
    taskStore(db).createProjectTask("/other", task("Elsewhere"), "a");
    expect(taskStore(db).projectTasks("/full")).toHaveLength(PROJECT_TASK_LIMIT);
    db.close();
  });
});

describe("desktop preferences", () => {
  it("round trips bounded model defaults alongside concurrent preference writes", async () => {
    const file = join(directory, "desktop.json");
    const prefs = filePreferences(file);
    const record = {
      version: 1 as const,
      providers: { claude: { worker: [{ configId: "model", value: "m1", name: "Model One" }] } },
    };
    expect(await prefs.modelDefaults?.()).toEqual({ version: 1, providers: {} });
    await Promise.all([
      prefs.setModelDefaults?.(record),
      prefs.write("/data/projects.sqlite"),
      prefs.setTransparent(true),
    ]);
    expect(await filePreferences(file).modelDefaults?.()).toEqual(record);
    expect(await prefs.read()).toBe("/data/projects.sqlite");
    expect(await prefs.transparent()).toBe(true);
    await expectPrivate(file, 0o600);
    await writeFile(file, JSON.stringify({ modelDefaults: { version: 2 } }));
    await expect(prefs.modelDefaults?.()).rejects.toThrow();
  });
  it("defaults release checks on and preserves the switch across concurrent writes and restarts", async () => {
    const file = join(directory, "desktop.json");
    const preferences = filePreferences(file);
    expect(await preferences.updateCheck()).toBe(true);
    await Promise.all([
      preferences.setUpdateCheck(false),
      preferences.write("/data/projects.sqlite"),
      preferences.setTransparent(true),
    ]);
    const again = filePreferences(file);
    expect(await again.updateCheck()).toBe(false);
    expect(await again.read()).toBe("/data/projects.sqlite");
    expect(await again.transparent()).toBe(true);
    await again.setUpdateCheck(true);
    expect(await filePreferences(file).updateCheck()).toBe(true);
    for (const value of [null, [], { updateCheck: "false" }, { updateCheck: 0 }]) {
      await writeFile(file, JSON.stringify(value));
      expect(await preferences.updateCheck()).toBe(true);
    }
  });
  it("preserves database and appearance settings across concurrent writes and restarts", async () => {
    const file = join(directory, "desktop.json");
    const preferences = filePreferences(file);
    expect(await preferences.transparent()).toBe(false);
    await Promise.all([preferences.write("/data/code60.sqlite"), preferences.setTransparent(true)]);
    const again = filePreferences(file);
    expect(await again.read()).toBe("/data/code60.sqlite");
    expect(await again.transparent()).toBe(true);
    await again.write("/data/other.sqlite");
    expect(await again.transparent()).toBe(true);
    await again.setTransparent(false);
    expect(await again.read()).toBe("/data/other.sqlite");
    expect(await again.transparent()).toBe(false);
    await expectPrivate(file, 0o600);
  });

  it("stores validated polling overrides beside other preferences", async () => {
    const file = join(directory, "desktop.json");
    const preferences = filePreferences(file);
    expect(await preferences.polling()).toEqual({});
    const history = { intervalMs: 10000, idleIntervalMs: 60000 };
    await Promise.all([
      preferences.write("/data/code60.sqlite"),
      preferences.setPolling({ history }),
    ]);
    expect(await preferences.polling()).toEqual({ history });
    expect(await preferences.read()).toBe("/data/code60.sqlite");
    await expect(
      preferences.setPolling({ history: { intervalMs: 1, idleIntervalMs: 1 } }),
    ).rejects.toThrow();
    await writeFile(file, JSON.stringify({ polling: { history: { intervalMs: 1 } } }));
    await expect(preferences.polling()).rejects.toThrow();
  });

  it("enables transparency only for an explicit boolean true", async () => {
    const file = join(directory, "desktop.json");
    for (const value of [null, [], { transparent: "true" }, { transparent: 1 }]) {
      await writeFile(file, JSON.stringify(value));
      expect(await filePreferences(file).transparent()).toBe(false);
    }
  });

  it("remembers the database path and ignores missing or invalid files", async () => {
    const file = join(directory, "state", "desktop.json");
    const preferences = filePreferences(file);
    expect(await preferences.read()).toBeUndefined();
    await preferences.write("/data/code60.sqlite");
    expect(await preferences.read()).toBe("/data/code60.sqlite");
    await expectPrivate(file, 0o600);
    await writeFile(file, "{not json");
    expect(await preferences.read()).toBeUndefined();
    await writeFile(file, JSON.stringify({ database: "relative.sqlite" }));
    expect(await preferences.read()).toBeUndefined();
  });

  it("keeps every setting when concurrent writes share the file", async () => {
    const file = join(directory, "desktop.json");
    const preferences = filePreferences(file);
    await Promise.all([
      preferences.write("/data/projects.sqlite"),
      preferences.setTransparent(true),
      preferences.setUpdateCheck(false),
      preferences.setPolling({}),
    ]);
    const again = filePreferences(file);
    expect(await again.read()).toBe("/data/projects.sqlite");
    expect(await again.transparent()).toBe(true);
    expect(await again.updateCheck()).toBe(false);
  });

  it("drops the legacy orchestrationProvider copy when agent setup is saved", async () => {
    const file = join(directory, "desktop.json");
    await writeFile(
      file,
      JSON.stringify({ database: "/data/projects.sqlite", orchestrationProvider: "claude" }),
      { mode: 0o600 },
    );
    const preferences = filePreferences(file);
    await preferences.setAgentSetup?.(null);
    const saved = JSON.parse(await readFile(file, "utf8"));
    expect(saved).toEqual({ database: "/data/projects.sqlite", agentSetup: null });
  });

  it.each(["{not json", "[]", "null", '"text"'])(
    "never overwrites unreadable preferences (%s) and reads them as defaults",
    async (text) => {
      const file = join(directory, "desktop.json");
      await writeFile(file, text, { mode: 0o600 });
      const preferences = filePreferences(file);
      expect(await preferences.read()).toBeUndefined();
      expect(await preferences.transparent()).toBe(false);
      for (const write of [
        () => preferences.write("/data/projects.sqlite"),
        () => preferences.setTransparent(true),
        () => preferences.setUpdateCheck(false),
        () => preferences.setPolling({}),
        () => preferences.setOrchestrationAutoApproval?.(false),
        () => preferences.setAgentSetup?.(null),
        () => preferences.setModelDefaults?.({ version: 1, providers: {} }),
      ])
        await expect(write()).rejects.toThrow("the file was preserved");
      expect(await readFile(file, "utf8")).toBe(text);
      // Once the file is removed, saving works again.
      await rm(file);
      await preferences.write("/data/projects.sqlite");
      expect(await preferences.read()).toBe("/data/projects.sqlite");
    },
  );
});
