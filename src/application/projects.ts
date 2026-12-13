import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import {
  COMMAND_LIMIT,
  type Command,
  commandSchema,
  PROMPT_IDS,
  type ProjectEntry,
  type PromptId,
  type PromptTemplate,
  type PromptTemplates,
  parseRunSettings,
  parseValue,
  type RunConfiguration,
  validatePromptTemplate,
} from "../bridge/index.js";
import {
  createPrivateFileSync,
  diagnosticMessage,
  hasSpecialBits,
  hostPlatform,
  PRIVATE_FILE_MODE,
  privateDirectorySync,
  setPathModeSync,
} from "../platform/index.js";
import {
  migratePlugins,
  PLUGIN_MIGRATIONS,
  type PluginStore,
  pluginsBehind,
  sqliteStore,
} from "./plugins/index.js";

/** Saved template edits; rows that cannot be used are described in `skipped`, never applied. */
interface SavedPromptTemplates {
  templates: Partial<PromptTemplates>;
  skipped: string[];
}

/** Repository history kept in a user-selected SQLite file. */
export interface ProjectDatabase {
  readonly path: string;
  list(): ProjectEntry[];
  /** Complete registry for database-wide reads; independent of the recent-history UI limit. */
  all(): ProjectEntry[];
  record(path: string, openedAt: string): void;
  remove(path: string): void;
  clear(): void;
  configurations(): RunConfiguration[];
  saveConfiguration(configuration: RunConfiguration): void;
  deleteConfiguration(id: string): void;
  useConfiguration(id: string, at: string): void;
  promptTemplates(): SavedPromptTemplates;
  savePromptTemplate(id: PromptId, template: PromptTemplate, at: string): void;
  deletePromptTemplate(id: PromptId): void;
  commands(): Command[];
  command(name: string): Command | undefined;
  saveCommand(command: Command): void;
  deleteCommand(id: string): void;
  /** The database as first-party plugins see it, for their own tables (KB-ARCH-016). */
  pluginStore(): PluginStore;
  close(): void;
}

export type OpenProjectDatabase = (path: string, create: boolean) => ProjectDatabase;

const APP = "code60";
export const SCHEMA = 8;
/**
 * Each known project has a stored opaque ID (schema 8). Forgetting a project deletes its row, so
 * adding it again mints a new ID and never revives old work.
 */
function addProjectIds(db: DatabaseSync): void {
  const columns = db.prepare("PRAGMA table_info(code60_projects)").all();
  if (!columns.some((column) => column.name === "id"))
    db.exec("ALTER TABLE code60_projects ADD COLUMN id TEXT");
  const assign = db.prepare("UPDATE code60_projects SET id = ? WHERE path = ?");
  for (const row of db.prepare("SELECT path FROM code60_projects WHERE id IS NULL").all())
    assign.run(randomUUID(), String(row.path));
  db.exec("CREATE UNIQUE INDEX IF NOT EXISTS code60_projects_id ON code60_projects (id)");
}
const COMMAND_TABLE =
  "CREATE TABLE code60_commands (" +
  "id TEXT PRIMARY KEY, name TEXT NOT NULL COLLATE NOCASE UNIQUE, title TEXT NOT NULL, " +
  "description TEXT NOT NULL, prompt TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)";
const CONFIG_TABLE =
  "CREATE TABLE code60_run_configurations (" +
  "id TEXT PRIMARY KEY, name TEXT NOT NULL, name_key TEXT NOT NULL UNIQUE, " +
  "settings TEXT NOT NULL, uses INTEGER NOT NULL, last_used TEXT)";
const PROMPT_TABLE =
  "CREATE TABLE code60_prompt_templates (" +
  "id TEXT PRIMARY KEY, template TEXT NOT NULL, updated_at TEXT NOT NULL)";
const HISTORY_LIMIT = 200;
const message = diagnosticMessage;

export function sqliteAvailable(): boolean {
  try {
    return process.getBuiltinModule("node:sqlite") !== undefined;
  } catch {
    return false;
  }
}

function sqlite(): typeof import("node:sqlite") {
  // Loaded lazily: Node.js 22.12 exposes node:sqlite only behind a flag, while Electron's Node.js has it.
  if (!sqliteAvailable())
    throw new Error(
      "Could not open the database: this version of Node.js has no built-in database support. Install Node.js 24 or later.",
    );
  return process.getBuiltinModule("node:sqlite") as typeof import("node:sqlite");
}

function prepare(db: DatabaseSync, path: string): void {
  const tables = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
    .all()
    .map((row) => row.name);
  if (tables.length === 0) {
    db.exec("BEGIN");
    try {
      db.exec(
        "CREATE TABLE code60_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);" +
          "CREATE TABLE code60_projects (path TEXT PRIMARY KEY, opened_at TEXT NOT NULL);",
      );
      addProjectIds(db);
      db.exec(CONFIG_TABLE);
      db.exec(PROMPT_TABLE);
      db.exec(COMMAND_TABLE);
      const insert = db.prepare("INSERT INTO code60_meta (key, value) VALUES (?, ?)");
      insert.run("app", APP);
      insert.run("schema", String(SCHEMA));
      migratePlugins(sqliteStore(db), PLUGIN_MIGRATIONS);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    return;
  }
  if (!tables.includes("code60_meta")) throw new Error(`${path} is not a Code60 database`);
  const meta = new Map(
    db
      .prepare("SELECT key, value FROM code60_meta")
      .all()
      .map((row) => [String(row.key), String(row.value)]),
  );
  if (meta.get("app") !== APP || !tables.includes("code60_projects"))
    throw new Error(`${path} is not a Code60 database`);
  const schema = Number(meta.get("schema"));
  if (schema > SCHEMA) throw new Error(`${path} was created by a newer version of Code60`);
  if (Number.isInteger(schema) && schema >= 1 && schema < SCHEMA) {
    db.exec("BEGIN");
    try {
      if (schema === 1) db.exec(CONFIG_TABLE);
      if (schema < 3) db.exec(PROMPT_TABLE);
      if (schema < 5) db.exec(COMMAND_TABLE);
      // Canonical dotted prompt IDs replace the four legacy camelCase rows once on upgrade.
      if (schema < 6)
        db.prepare(
          "DELETE FROM code60_prompt_templates WHERE id IN ('operatingContract', 'handoffSummary', 'handoffTurn', 'workerUpdates')",
        ).run();
      if (schema < 8) addProjectIds(db);
      db.prepare("UPDATE code60_meta SET value = ? WHERE key = 'schema'").run(String(SCHEMA));
      migratePlugins(sqliteStore(db), PLUGIN_MIGRATIONS);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  } else if (schema !== SCHEMA)
    throw new Error(`${path} has an unsupported Code60 database format`);
  // A current core schema can still have plugin tables that are behind (KB-ARCH-016).
  const store = sqliteStore(db);
  if (pluginsBehind(store, PLUGIN_MIGRATIONS))
    store.transaction(() => migratePlugins(store, PLUGIN_MIGRATIONS));
}

/**
 * Opens a project database. An empty or new file is initialized; any other existing database must
 * already be a Code60 database and is never modified otherwise.
 */
export const openProjectDatabase: OpenProjectDatabase = (path, create) => {
  const existed = existsSync(path);
  if (!existed && !create) throw new Error(`Database not found: ${path}`);
  if (existed) {
    const info = lstatSync(path);
    if (!info.isFile()) throw new Error(`Not a database file: ${path}`);
    if (info.nlink !== 1)
      throw new Error(`Unsafe database file: ${path} (hard-linked files are not allowed)`);
    if (!hostPlatform().ownedByCurrentUser(path, info))
      throw new Error(`Unsafe database file: ${path} (must be owned by the current user)`);
    if (hasSpecialBits(info.mode) || hostPlatform().othersCanWrite(path, info))
      throw new Error(
        `Unsafe database file: ${path} (others must not be able to write it${hostPlatform().permissionModes ? "; run chmod 600" : ""})`,
      );
    if (!create && info.size === 0)
      throw new Error(`Existing empty file is not a Code60 database: ${path}`);
  }
  const { DatabaseSync } = sqlite();
  let db: DatabaseSync | undefined;
  try {
    if (!existed) createPrivateFileSync(path);
    db = new DatabaseSync(path);
    // DatabaseSync runs on the main thread. A contending writer must fail promptly,
    // not freeze cancellation and the window for the previous two-second timeout.
    db.exec("PRAGMA busy_timeout = 2000");
    prepare(db, path);
    if (!existed) setPathModeSync(path, PRIVATE_FILE_MODE);
    privateDirectorySync(join(dirname(path), ".code60_workspace"));
  } catch (error) {
    db?.close();
    if (!existed) rmSync(path, { force: true });
    const text = message(error);
    throw new Error(text.startsWith(path) ? text : `Could not open ${path}: ${text}`);
  }
  const database = db;
  const store = sqliteStore(database);
  const list = database.prepare(
    "SELECT path, opened_at, id FROM code60_projects ORDER BY opened_at DESC, path LIMIT ?",
  );
  // A project keeps its ID while it is known; only a new row gets a new one.
  const record = database.prepare(
    "INSERT INTO code60_projects (path, opened_at, id) VALUES (?, ?, ?) " +
      "ON CONFLICT (path) DO UPDATE SET opened_at = excluded.opened_at",
  );
  const entry = (row: Record<string, unknown>): ProjectEntry => ({
    path: String(row.path),
    openedAt: String(row.opened_at),
    id: String(row.id),
  });
  const remove = database.prepare("DELETE FROM code60_projects WHERE path = ?");
  const clear = database.prepare("DELETE FROM code60_projects");
  const commandColumns =
    "id, name, title, description, prompt, created_at AS createdAt, updated_at AS updatedAt";
  return {
    path,
    commands: () =>
      database
        .prepare(`SELECT ${commandColumns} FROM code60_commands ORDER BY name, id`)
        .all()
        .map((row) => parseValue(commandSchema, row)),
    command: (name) => {
      const row = database
        .prepare(`SELECT ${commandColumns} FROM code60_commands WHERE name = ?`)
        .get(name);
      return row ? parseValue(commandSchema, row) : undefined;
    },
    saveCommand: (value) => {
      const entry = parseValue(commandSchema, value);
      database.exec("BEGIN IMMEDIATE");
      try {
        if (
          database
            .prepare("SELECT id FROM code60_commands WHERE name = ? AND id != ?")
            .get(entry.name, entry.id)
        )
          throw new Error("A command with that name already exists");
        const exists = database
          .prepare("SELECT id FROM code60_commands WHERE id = ?")
          .get(entry.id);
        if (
          !exists &&
          Number(database.prepare("SELECT COUNT(*) AS count FROM code60_commands").get()?.count) >=
            COMMAND_LIMIT
        )
          throw new Error(`You can save at most ${COMMAND_LIMIT} commands`);
        database
          .prepare(
            "INSERT INTO code60_commands (id, name, title, description, prompt, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?) " +
              "ON CONFLICT(id) DO UPDATE SET name = excluded.name, title = excluded.title, description = excluded.description, prompt = excluded.prompt, updated_at = excluded.updated_at",
          )
          .run(
            entry.id,
            entry.name,
            entry.title,
            entry.description,
            entry.prompt,
            entry.createdAt,
            entry.updatedAt,
          );
        database.exec("COMMIT");
      } catch (error) {
        database.exec("ROLLBACK");
        throw error;
      }
    },
    deleteCommand: (id) => {
      database.prepare("DELETE FROM code60_commands WHERE id = ?").run(id);
    },
    pluginStore: () => store,
    all: () =>
      database
        .prepare("SELECT path, opened_at, id FROM code60_projects ORDER BY path")
        .all()
        .map(entry),
    list: () => list.all(HISTORY_LIMIT).map(entry),
    record: (project, openedAt) => {
      record.run(project, openedAt, randomUUID());
    },
    remove: (project) => {
      remove.run(project);
    },
    clear: () => {
      clear.run();
    },
    configurations: () =>
      database
        .prepare(
          "SELECT id, name, settings, uses, last_used FROM code60_run_configurations ORDER BY name_key, id",
        )
        .all()
        .map((row) => ({
          id: String(row.id),
          name: String(row.name),
          settings: parseRunSettings(JSON.parse(String(row.settings))),
          uses: Number(row.uses),
          lastUsed: row.last_used === null ? null : String(row.last_used),
        })),
    saveConfiguration: (entry) => {
      const duplicate = database
        .prepare("SELECT id FROM code60_run_configurations WHERE name_key = ? AND id != ?")
        .get(entry.name.toLowerCase(), entry.id);
      if (duplicate) throw new Error("A run configuration with that name already exists");
      database
        .prepare(
          "INSERT INTO code60_run_configurations (id, name, name_key, settings, uses, last_used) VALUES (?, ?, ?, ?, ?, ?) " +
            "ON CONFLICT(id) DO UPDATE SET name = excluded.name, name_key = excluded.name_key, settings = excluded.settings",
        )
        .run(
          entry.id,
          entry.name,
          entry.name.toLowerCase(),
          JSON.stringify(parseRunSettings(entry.settings)),
          entry.uses,
          entry.lastUsed,
        );
    },
    deleteConfiguration: (id) => {
      database.prepare("DELETE FROM code60_run_configurations WHERE id = ?").run(id);
    },
    useConfiguration: (id, at) => {
      database
        .prepare("UPDATE code60_run_configurations SET uses = uses + 1, last_used = ? WHERE id = ?")
        .run(at, id);
    },
    promptTemplates: () => {
      const saved: SavedPromptTemplates = { templates: {}, skipped: [] };
      const rows = database
        .prepare("SELECT id, template FROM code60_prompt_templates ORDER BY id")
        .all();
      for (const row of rows) {
        const id = String(row.id);
        if (!PROMPT_IDS.some((known) => known === id)) {
          saved.skipped.push(`Ignored a saved prompt template with an unknown ID: ${id}`);
          continue;
        }
        let template: unknown = String(row.template);
        if (id === "contract.operating") {
          try {
            template = JSON.parse(String(row.template));
          } catch {
            saved.skipped.push("Ignored invalid saved Operating Contract clauses");
            continue;
          }
        }
        const problem = validatePromptTemplate(id as PromptId, template);
        if (problem) {
          saved.skipped.push(`Ignored the saved ${id} prompt template: it ${problem}`);
          continue;
        }
        if (id === "contract.operating")
          saved.templates["contract.operating"] = template as PromptTemplates["contract.operating"];
        else saved.templates[id as Exclude<PromptId, "contract.operating">] = template as string;
      }
      return saved;
    },
    savePromptTemplate: (id, template, at) => {
      const problem = validatePromptTemplate(id, template);
      if (problem) throw new Error(`The ${id} prompt template ${problem}`);
      database
        .prepare(
          "INSERT INTO code60_prompt_templates (id, template, updated_at) VALUES (?, ?, ?) " +
            "ON CONFLICT(id) DO UPDATE SET template = excluded.template, updated_at = excluded.updated_at",
        )
        .run(id, typeof template === "string" ? template : JSON.stringify(template), at);
    },
    deletePromptTemplate: (id) => {
      database.prepare("DELETE FROM code60_prompt_templates WHERE id = ?").run(id);
    },
    close: () => {
      if (database.isOpen) database.close();
    },
  };
};
