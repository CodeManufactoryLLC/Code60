import { existsSync, lstatSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import {
  COMMAND_LIMIT,
  type Command,
  commandSchema,
  PROJECT_TASK_LIMIT,
  PROMPT_IDS,
  type ProjectEntry,
  type ProjectTask,
  type ProjectTaskStatus,
  type PromptId,
  type PromptTemplate,
  type PromptTemplates,
  parseRunSettings,
  parseValue,
  projectTaskSchema,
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
  /** Tasks of one project path, in board order. Tasks have no link to recent-project history. */
  projectTasks(project: string): ProjectTask[];
  createProjectTask(project: string, task: NewProjectTask, at: string): void;
  /** Throws when the task is missing or its revision is stale. */
  updateProjectTask(project: string, task: ProjectTaskEdit, at: string): void;
  /**
   * Moves a task to `index` of the `status` column (clamped to its end) and renumbers the
   * affected columns. Only the moved task gets a new revision. Throws like `updateProjectTask`.
   */
  placeProjectTask(project: string, task: ProjectTaskPlacement, at: string): void;
  deleteProjectTask(project: string, id: string): boolean;
  close(): void;
}

interface NewProjectTask {
  id: string;
  name: string;
  description: string;
  status: ProjectTaskStatus;
}
/** Omitted fields keep their saved values; a status change puts the task at the top of that column. */
interface ProjectTaskEdit {
  id: string;
  revision: number;
  status: ProjectTaskStatus;
  name?: string;
  description?: string;
}
interface ProjectTaskPlacement {
  id: string;
  revision: number;
  status: ProjectTaskStatus;
  index: number;
}

export type OpenProjectDatabase = (path: string, create: boolean) => ProjectDatabase;

const APP = "code60";
export const SCHEMA = 7;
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
const PROJECT_TASK_TABLE =
  "CREATE TABLE IF NOT EXISTS code60_project_tasks (" +
  "id TEXT PRIMARY KEY, project_path TEXT NOT NULL, name TEXT NOT NULL, description TEXT NOT NULL, " +
  "status TEXT NOT NULL CHECK (status IN ('backlog', 'ready', 'in-progress', 'done')), " +
  "position INTEGER NOT NULL, revision INTEGER NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);" +
  "CREATE INDEX IF NOT EXISTS code60_project_tasks_order ON code60_project_tasks (project_path, status, position)";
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
      db.exec(CONFIG_TABLE);
      db.exec(PROMPT_TABLE);
      db.exec(COMMAND_TABLE);
      db.exec(PROJECT_TASK_TABLE);
      const insert = db.prepare("INSERT INTO code60_meta (key, value) VALUES (?, ?)");
      insert.run("app", APP);
      insert.run("schema", String(SCHEMA));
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
      if (schema < 7) db.exec(PROJECT_TASK_TABLE);
      db.prepare("UPDATE code60_meta SET value = ? WHERE key = 'schema'").run(String(SCHEMA));
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  } else if (schema !== SCHEMA)
    throw new Error(`${path} has an unsupported Code60 database format`);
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
  const list = database.prepare(
    "SELECT path, opened_at FROM code60_projects ORDER BY opened_at DESC, path LIMIT ?",
  );
  const record = database.prepare(
    "INSERT INTO code60_projects (path, opened_at) VALUES (?, ?) " +
      "ON CONFLICT (path) DO UPDATE SET opened_at = excluded.opened_at",
  );
  const remove = database.prepare("DELETE FROM code60_projects WHERE path = ?");
  const clear = database.prepare("DELETE FROM code60_projects");
  const taskColumns =
    "id, name, description, status, position, revision, created_at AS createdAt, updated_at AS updatedAt";
  /** Task ids of one column in board order, without `except`. */
  const column = (project: string, status: ProjectTaskStatus, except?: string): string[] =>
    database
      .prepare(
        "SELECT id FROM code60_project_tasks WHERE project_path = ? AND status = ? ORDER BY position, created_at, id",
      )
      .all(project, status)
      .map((row) => String(row.id))
      .filter((id) => id !== except);
  /** Positions become 0..n-1 in the given order; revisions are untouched. */
  const renumber = (project: string, ids: readonly string[]): void => {
    const update = database.prepare(
      "UPDATE code60_project_tasks SET position = ? WHERE id = ? AND project_path = ? AND position != ?",
    );
    for (const [position, id] of ids.entries()) update.run(position, id, project, position);
  };
  /** Takes `id` out of its column and inserts it at `index` of `status`, clamped to the end. */
  const arrange = (
    project: string,
    id: string,
    from: ProjectTaskStatus,
    status: ProjectTaskStatus,
    index: number,
  ): number => {
    const source = column(project, from, id);
    const target = from === status ? source : column(project, status, id);
    if (from !== status) renumber(project, source);
    const position = Math.min(Math.max(0, index), target.length);
    renumber(project, target.toSpliced(position, 0, id));
    return position;
  };
  /** The saved task, after checking that it exists and that the caller saw its latest revision. */
  const current = (project: string, id: string, revision: number): ProjectTask => {
    const row = database
      .prepare(`SELECT ${taskColumns} FROM code60_project_tasks WHERE id = ? AND project_path = ?`)
      .get(id, project);
    if (!row) throw new Error("This task no longer exists");
    const saved = parseValue(projectTaskSchema, row);
    if (saved.revision !== revision) throw new Error("This task changed. Reload and try again.");
    return saved;
  };
  const transaction = (write: () => void): void => {
    database.exec("BEGIN IMMEDIATE");
    try {
      write();
      database.exec("COMMIT");
    } catch (error) {
      database.exec("ROLLBACK");
      throw error;
    }
  };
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
    projectTasks: (project) =>
      database
        .prepare(
          `SELECT ${taskColumns} FROM code60_project_tasks WHERE project_path = ? ORDER BY position, created_at, id`,
        )
        .all(project)
        .map((row) => parseValue(projectTaskSchema, row)),
    createProjectTask: (project, task, at) => {
      const entry = parseValue(projectTaskSchema, {
        ...task,
        position: 0,
        revision: 1,
        createdAt: at,
        updatedAt: at,
      });
      transaction(() => {
        const count = Number(
          database
            .prepare("SELECT COUNT(*) AS count FROM code60_project_tasks WHERE project_path = ?")
            .get(project)?.count,
        );
        if (count >= PROJECT_TASK_LIMIT)
          throw new Error(`You can save at most ${PROJECT_TASK_LIMIT} tasks in a project`);
        // New tasks go to the top: one shift keeps the column's order without a full renumber.
        database
          .prepare(
            "UPDATE code60_project_tasks SET position = position + 1 WHERE project_path = ? AND status = ?",
          )
          .run(project, entry.status);
        database
          .prepare(
            "INSERT INTO code60_project_tasks (id, project_path, name, description, status, position, revision, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)",
          )
          .run(entry.id, project, entry.name, entry.description, entry.status, 0, at, at);
      });
    },
    updateProjectTask: (project, edit, at) => {
      transaction(() => {
        const saved = current(project, edit.id, edit.revision);
        const next = parseValue(projectTaskSchema, {
          ...saved,
          name: edit.name ?? saved.name,
          description: edit.description ?? saved.description,
          status: edit.status,
          position:
            edit.status === saved.status
              ? saved.position
              : arrange(project, saved.id, saved.status, edit.status, 0),
          revision: saved.revision + 1,
          updatedAt: at,
        });
        database
          .prepare(
            "UPDATE code60_project_tasks SET name = ?, description = ?, status = ?, position = ?, revision = ?, updated_at = ? WHERE id = ? AND project_path = ? AND revision = ?",
          )
          .run(
            next.name,
            next.description,
            next.status,
            next.position,
            next.revision,
            at,
            edit.id,
            project,
            edit.revision,
          );
      });
    },
    placeProjectTask: (project, placement, at) => {
      transaction(() => {
        const saved = current(project, placement.id, placement.revision);
        arrange(project, saved.id, saved.status, placement.status, placement.index);
        database
          .prepare(
            "UPDATE code60_project_tasks SET status = ?, revision = ?, updated_at = ? WHERE id = ? AND project_path = ?",
          )
          .run(placement.status, saved.revision + 1, at, saved.id, project);
      });
    },
    deleteProjectTask: (project, id) =>
      Number(
        database
          .prepare("DELETE FROM code60_project_tasks WHERE id = ? AND project_path = ?")
          .run(id, project).changes,
      ) > 0,
    all: () =>
      database
        .prepare("SELECT path, opened_at FROM code60_projects ORDER BY path")
        .all()
        .map((row) => ({ path: String(row.path), openedAt: String(row.opened_at) })),
    list: () =>
      list
        .all(HISTORY_LIMIT)
        .map((row) => ({ path: String(row.path), openedAt: String(row.opened_at) })),
    record: (project, openedAt) => {
      record.run(project, openedAt);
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
