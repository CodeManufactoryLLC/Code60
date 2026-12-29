import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { COMMAND_LIMIT, DEFAULT_OPERATING_CONTRACT_CLAUSES } from "../bridge/index.js";
import { hostPlatform, privateDirectory } from "../platform/index.js";
import { filePreferences } from "./preferences.js";
import { openProjectDatabase, SCHEMA, sqliteAvailable } from "./projects.js";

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
    // Seed all but the boundary save in one transaction to avoid a disk commit per row.
    const store = db.pluginStore();
    store.transaction(() => {
      for (const entry of entries.slice(1)) {
        store.run(
          "INSERT INTO code60_commands (id, name, title, description, prompt, created_at, updated_at) " +
            "VALUES (?, ?, ?, ?, ?, ?, ?)",
          entry.id,
          entry.name,
          entry.title,
          entry.description,
          entry.prompt,
          entry.createdAt,
          entry.updatedAt,
        );
      }
    });
    const first = entries[0] as (typeof entries)[number];
    db.saveCommand(first);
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

describe.skipIf(!sqliteAvailable())("project IDs and plugin tables", () => {
  const sqlite = () => process.getBuiltinModule("node:sqlite") as typeof import("node:sqlite");
  const tables = (db: InstanceType<ReturnType<typeof sqlite>["DatabaseSync"]>) =>
    db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
      .all()
      .map(({ name }) => String(name));
  const pluginVersions = [
    { key: "plugin:agent-messages:schema", value: "1" },
    { key: "plugin:campaigns:schema", value: "5" },
  ];

  it("creates fresh databases at the current schema, without the removed plugins' tables", () => {
    const path = join(directory, "fresh.sqlite");
    openProjectDatabase(path, true).close();
    const raw = new (sqlite().DatabaseSync)(path);
    expect(raw.prepare("SELECT value FROM code60_meta WHERE key = 'schema'").get()).toEqual({
      value: "8",
    });
    expect(raw.prepare("SELECT COUNT(*) AS count FROM code60_campaigns").get()).toEqual({
      count: 0,
    });
    expect(tables(raw).filter((name) => /spec|project_tasks|factory/.test(name))).toEqual([]);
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

  it("upgrades schema 6 by adding the plugin tables and keeping existing data", () => {
    const path = join(directory, "v6.sqlite");
    const db = openProjectDatabase(path, true);
    db.record("/repo", "2026-01-01");
    db.close();
    const raw = new (sqlite().DatabaseSync)(path);
    for (const name of tables(raw).filter((name) => name.startsWith("code60_campaign")))
      raw.exec(`DROP TABLE ${name}`);
    raw.exec(
      "UPDATE code60_meta SET value = '6' WHERE key = 'schema';" +
        "DELETE FROM code60_meta WHERE key = 'plugin:campaigns:schema'",
    );
    raw.close();
    const upgraded = openProjectDatabase(path, false);
    expect(upgraded.list()).toMatchObject([{ path: "/repo", openedAt: "2026-01-01" }]);
    expect(upgraded.pluginStore().all("SELECT * FROM code60_campaigns")).toEqual([]);
    upgraded.close();
    const check = new (sqlite().DatabaseSync)(path);
    expect(check.prepare("SELECT value FROM code60_meta WHERE key = 'schema'").get()).toEqual({
      value: String(SCHEMA),
    });
    check.close();
  });

  it("opens a database with specs, tasks and Factory data, and leaves that data as it was", () => {
    const path = join(directory, "removed-plugins.sqlite");
    const db = openProjectDatabase(path, true);
    db.record("/repo", "2026-01-01");
    db.close();
    const raw = new (sqlite().DatabaseSync)(path);
    // Older than any campaign, and with versions this Code60 no longer knows.
    raw.exec(
      "CREATE TABLE code60_project_tasks (id TEXT PRIMARY KEY, name TEXT NOT NULL);" +
        "INSERT INTO code60_project_tasks VALUES ('t1', 'Write docs');" +
        "CREATE TABLE code60_specs (id TEXT PRIMARY KEY, content TEXT NOT NULL);" +
        "INSERT INTO code60_specs VALUES ('s1', 'not even JSON');" +
        "DELETE FROM code60_meta WHERE key LIKE 'plugin:%';" +
        "INSERT INTO code60_meta VALUES ('plugin:factory:schema', '7')," +
        "('plugin:specs:schema', '3'), ('plugin:tasks:schema', '99')",
    );
    raw.close();
    for (let open = 0; open < 2; open++) {
      const opened = openProjectDatabase(path, false);
      expect(opened.list()).toMatchObject([{ path: "/repo" }]);
      opened.close();
    }
    const check = new (sqlite().DatabaseSync)(path);
    expect(check.prepare("SELECT * FROM code60_project_tasks").all()).toEqual([
      { id: "t1", name: "Write docs" },
    ]);
    expect(check.prepare("SELECT * FROM code60_specs").all()).toEqual([
      { id: "s1", content: "not even JSON" },
    ]);
    const versions = check
      .prepare("SELECT key, value FROM code60_meta WHERE key LIKE 'plugin:%' ORDER BY key")
      .all();
    expect(versions).toHaveLength(5);
    expect(versions).toEqual(
      expect.arrayContaining([
        ...pluginVersions,
        { key: "plugin:factory:schema", value: "7" },
        { key: "plugin:specs:schema", value: "3" },
        { key: "plugin:tasks:schema", value: "99" },
      ]),
    );
    check.close();
  });

  it("refuses plugin tables saved by a newer Code60 and leaves the file unchanged", () => {
    const path = join(directory, "newer-plugin.sqlite");
    openProjectDatabase(path, true).close();
    const raw = new (sqlite().DatabaseSync)(path);
    raw.exec("UPDATE code60_meta SET value = '9' WHERE key = 'plugin:campaigns:schema'");
    raw.close();
    expect(() => openProjectDatabase(path, false)).toThrow(
      "The campaigns plugin data was saved by a newer version of Code60",
    );
    const check = new (sqlite().DatabaseSync)(path);
    expect(
      check.prepare("SELECT value FROM code60_meta WHERE key = 'plugin:campaigns:schema'").get(),
    ).toEqual({ value: "9" });
    check.close();
  });

  it("keeps a project's campaigns when it leaves the recent history", () => {
    const path = join(directory, "history.sqlite");
    const db = openProjectDatabase(path, true);
    db.record("/one", "a");
    db.pluginStore().run(
      "INSERT INTO code60_campaigns (id, project_path, title, folder, created_at, updated_at) " +
        "VALUES ('w1', '/one', 'Refunds', 'refunds', 'a', 'a')",
    );
    db.remove("/one");
    expect(db.list()).toEqual([]);
    db.close();
    const reopened = openProjectDatabase(path, false);
    expect(reopened.pluginStore().all("SELECT id, title FROM code60_campaigns")).toEqual([
      { id: "w1", title: "Refunds" },
    ]);
    reopened.close();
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
