import {
  DEFAULT_PROJECT_TASK_COLUMNS,
  PROJECT_TASK_COLUMN_LIMIT,
  PROJECT_TASK_LIMIT,
  type ProjectTask,
  type ProjectTaskColumn,
  type ProjectTaskStatus,
  parseValue,
  projectTaskColumnSchema,
  projectTaskSchema,
  projectTaskTagKey,
} from "../../../bridge/index.js";
import type { PluginMigrations, PluginStore } from "../store.js";

/**
 * Version 1 is the table Project Tasks created as core schema 7, so upgrades keep every task.
 * Version 2 rebuilds it without the fixed-status check and with tags (a JSON array), and adds
 * per-project columns. A project without saved columns uses the default columns.
 */
export const TASKS_MIGRATIONS: PluginMigrations = {
  plugin: "tasks",
  scripts: [
    "CREATE TABLE IF NOT EXISTS code60_project_tasks (" +
      "id TEXT PRIMARY KEY, project_path TEXT NOT NULL, name TEXT NOT NULL, description TEXT NOT NULL, " +
      "status TEXT NOT NULL CHECK (status IN ('backlog', 'ready', 'in-progress', 'done')), " +
      "position INTEGER NOT NULL, revision INTEGER NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);" +
      "CREATE INDEX IF NOT EXISTS code60_project_tasks_order ON code60_project_tasks (project_path, status, position)",
    "DROP TABLE IF EXISTS code60_project_tasks_next;" +
      "CREATE TABLE code60_project_tasks_next (" +
      "id TEXT PRIMARY KEY, project_path TEXT NOT NULL, name TEXT NOT NULL, description TEXT NOT NULL, " +
      "status TEXT NOT NULL, tags TEXT NOT NULL DEFAULT '[]', " +
      "position INTEGER NOT NULL, revision INTEGER NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);" +
      "INSERT INTO code60_project_tasks_next (id, project_path, name, description, status, position, revision, created_at, updated_at) " +
      "SELECT id, project_path, name, description, status, position, revision, created_at, updated_at FROM code60_project_tasks;" +
      "DROP TABLE code60_project_tasks;" +
      "ALTER TABLE code60_project_tasks_next RENAME TO code60_project_tasks;" +
      "CREATE INDEX IF NOT EXISTS code60_project_tasks_order ON code60_project_tasks (project_path, status, position);" +
      "CREATE TABLE IF NOT EXISTS code60_project_task_columns (" +
      "project_path TEXT NOT NULL, id TEXT NOT NULL, name TEXT NOT NULL, position INTEGER NOT NULL, " +
      "PRIMARY KEY (project_path, id))",
  ],
};

interface NewProjectTask {
  id: string;
  name: string;
  description: string;
  status: ProjectTaskStatus;
  tags?: readonly string[];
}
/** Omitted fields keep their saved values; a status change puts the task at the top of that column. */
interface ProjectTaskEdit {
  id: string;
  revision: number;
  status: ProjectTaskStatus;
  name?: string;
  description?: string;
  tags?: readonly string[];
}
interface ProjectTaskPlacement {
  id: string;
  revision: number;
  status: ProjectTaskStatus;
  index: number;
}

/** Project tasks in the connected database. Tasks have no link to recent-project history. */
export interface ProjectTaskStore {
  /** Tasks of one project path, in board order. */
  projectTasks(project: string): ProjectTask[];
  /** Paths of projects with tasks, the one with the most recently changed task first. */
  projectsWithTasks(): string[];
  createProjectTask(project: string, task: NewProjectTask, at: string): void;
  /** Throws when the task is missing or its revision is stale. */
  updateProjectTask(project: string, task: ProjectTaskEdit, at: string): void;
  /**
   * Moves a task to `index` of the `status` column (clamped to its end) and renumbers the
   * affected columns. Only the moved task gets a new revision. Throws like `updateProjectTask`.
   */
  placeProjectTask(project: string, task: ProjectTaskPlacement, at: string): void;
  deleteProjectTask(project: string, id: string): boolean;
  /** The project's columns in board order: the saved ones, or the defaults before any change. */
  projectColumns(project: string): ProjectTaskColumn[];
  /** Adds a column at the end of the board. Throws at the column limit or on a taken name. */
  createProjectColumn(project: string, column: ProjectTaskColumn): void;
  /** Throws when the column is missing or the name is taken by another column. */
  renameProjectColumn(project: string, id: string, name: string): void;
  /** Moves a column to `index` of the board, clamped to its end. */
  placeProjectColumn(project: string, id: string, index: number): void;
  /** Where a column's tasks go when it is deleted: the column before it, else the one after. */
  fallbackColumn(project: string, id: string): ProjectTaskColumn | undefined;
  /**
   * Deletes a column and appends its tasks, in order, to the bottom of its fallback column.
   * Moved tasks get a new revision. Throws when it is missing or the last column.
   */
  deleteProjectColumn(project: string, id: string, at: string): void;
}

const taskColumns =
  "id, name, description, status, tags, position, revision, created_at AS createdAt, updated_at AS updatedAt";

/** Saved tags are a JSON array; unreadable text reads as no tags rather than hiding the task. */
const readTags = (text: unknown): string[] => {
  try {
    const value: unknown = JSON.parse(String(text));
    return Array.isArray(value) ? value.filter((tag) => typeof tag === "string") : [];
  } catch {
    return [];
  }
};
const readTask = (row: Record<string, unknown>): ProjectTask =>
  parseValue(projectTaskSchema, { ...row, tags: readTags(row.tags) });
const nameKey = projectTaskTagKey;

export function projectTaskStore(store: PluginStore): ProjectTaskStore {
  const projectsWithTasks = (): string[] =>
    store
      .all(
        "SELECT project_path AS path FROM code60_project_tasks GROUP BY project_path " +
          "ORDER BY max(updated_at) DESC, project_path",
      )
      .map((row) => String(row.path));
  const savedColumns = (project: string): ProjectTaskColumn[] =>
    store
      .all(
        "SELECT id, name FROM code60_project_task_columns WHERE project_path = ? ORDER BY position, id",
        project,
      )
      .map((row) => parseValue(projectTaskColumnSchema, { id: row.id, name: row.name }));
  const columnsOf = (project: string): ProjectTaskColumn[] => {
    const saved = savedColumns(project);
    return saved.length ? saved : DEFAULT_PROJECT_TASK_COLUMNS.map((column) => ({ ...column }));
  };
  /** Rewrites the project's columns in the given order, saving the defaults on first change. */
  const writeColumns = (project: string, columns: readonly ProjectTaskColumn[]): void => {
    store.run("DELETE FROM code60_project_task_columns WHERE project_path = ?", project);
    for (const [position, column] of columns.entries())
      store.run(
        "INSERT INTO code60_project_task_columns (project_path, id, name, position) VALUES (?, ?, ?, ?)",
        project,
        column.id,
        column.name,
        position,
      );
  };
  const existingColumn = (project: string, id: string): ProjectTaskColumn => {
    const column = columnsOf(project).find((entry) => entry.id === id);
    if (!column) throw new Error("This column no longer exists");
    return column;
  };
  const assertFreeName = (
    columns: readonly ProjectTaskColumn[],
    name: string,
    except?: string,
  ): void => {
    if (columns.some((column) => column.id !== except && nameKey(column.name) === nameKey(name)))
      throw new Error(`A column named "${name}" already exists`);
  };
  /** Task ids of one column in board order, without `except`. */
  const column = (project: string, status: ProjectTaskStatus, except?: string): string[] =>
    store
      .all(
        "SELECT id FROM code60_project_tasks WHERE project_path = ? AND status = ? ORDER BY position, created_at, id",
        project,
        status,
      )
      .map((row) => String(row.id))
      .filter((id) => id !== except);
  /** Positions become 0..n-1 in the given order; revisions are untouched. */
  const renumber = (project: string, ids: readonly string[]): void => {
    for (const [position, id] of ids.entries())
      store.run(
        "UPDATE code60_project_tasks SET position = ? WHERE id = ? AND project_path = ? AND position != ?",
        position,
        id,
        project,
        position,
      );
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
    const row = store.get(
      `SELECT ${taskColumns} FROM code60_project_tasks WHERE id = ? AND project_path = ?`,
      id,
      project,
    );
    if (!row) throw new Error("This task no longer exists");
    const saved = readTask(row);
    if (saved.revision !== revision) throw new Error("This task changed. Reload and try again.");
    return saved;
  };
  return {
    projectsWithTasks,
    projectTasks: (project) =>
      store
        .all(
          `SELECT ${taskColumns} FROM code60_project_tasks WHERE project_path = ? ORDER BY position, created_at, id`,
          project,
        )
        .map(readTask),
    createProjectTask: (project, task, at) => {
      const entry = parseValue(projectTaskSchema, {
        ...task,
        tags: task.tags ?? [],
        position: 0,
        revision: 1,
        createdAt: at,
        updatedAt: at,
      });
      store.transaction(() => {
        existingColumn(project, entry.status);
        const count = Number(
          store.get(
            "SELECT COUNT(*) AS count FROM code60_project_tasks WHERE project_path = ?",
            project,
          )?.count,
        );
        if (count >= PROJECT_TASK_LIMIT)
          throw new Error(`You can save at most ${PROJECT_TASK_LIMIT} tasks in a project`);
        // New tasks go to the top: one shift keeps the column's order without a full renumber.
        store.run(
          "UPDATE code60_project_tasks SET position = position + 1 WHERE project_path = ? AND status = ?",
          project,
          entry.status,
        );
        store.run(
          "INSERT INTO code60_project_tasks (id, project_path, name, description, status, tags, position, revision, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)",
          entry.id,
          project,
          entry.name,
          entry.description,
          entry.status,
          JSON.stringify(entry.tags),
          0,
          at,
          at,
        );
      });
    },
    updateProjectTask: (project, edit, at) => {
      store.transaction(() => {
        const saved = current(project, edit.id, edit.revision);
        if (edit.status !== saved.status) existingColumn(project, edit.status);
        const next = parseValue(projectTaskSchema, {
          ...saved,
          name: edit.name ?? saved.name,
          description: edit.description ?? saved.description,
          tags: edit.tags ?? saved.tags,
          status: edit.status,
          position:
            edit.status === saved.status
              ? saved.position
              : arrange(project, saved.id, saved.status, edit.status, 0),
          revision: saved.revision + 1,
          updatedAt: at,
        });
        store.run(
          "UPDATE code60_project_tasks SET name = ?, description = ?, status = ?, tags = ?, position = ?, revision = ?, updated_at = ? WHERE id = ? AND project_path = ? AND revision = ?",
          next.name,
          next.description,
          next.status,
          JSON.stringify(next.tags),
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
      store.transaction(() => {
        const saved = current(project, placement.id, placement.revision);
        if (placement.status !== saved.status) existingColumn(project, placement.status);
        arrange(project, saved.id, saved.status, placement.status, placement.index);
        store.run(
          "UPDATE code60_project_tasks SET status = ?, revision = ?, updated_at = ? WHERE id = ? AND project_path = ?",
          placement.status,
          saved.revision + 1,
          at,
          saved.id,
          project,
        );
      });
    },
    deleteProjectTask: (project, id) =>
      store.run("DELETE FROM code60_project_tasks WHERE id = ? AND project_path = ?", id, project) >
      0,
    projectColumns: columnsOf,
    createProjectColumn: (project, column) => {
      const entry = parseValue(projectTaskColumnSchema, column);
      store.transaction(() => {
        const columns = columnsOf(project);
        if (columns.length >= PROJECT_TASK_COLUMN_LIMIT)
          throw new Error(`A project can have at most ${PROJECT_TASK_COLUMN_LIMIT} columns`);
        if (columns.some((saved) => saved.id === entry.id))
          throw new Error("This column already exists");
        assertFreeName(columns, entry.name);
        writeColumns(project, [...columns, entry]);
      });
    },
    renameProjectColumn: (project, id, name) => {
      const renamed = parseValue(projectTaskColumnSchema, { id, name });
      store.transaction(() => {
        const columns = columnsOf(project);
        existingColumn(project, id);
        assertFreeName(columns, renamed.name, id);
        writeColumns(
          project,
          columns.map((column) => (column.id === id ? renamed : column)),
        );
      });
    },
    placeProjectColumn: (project, id, index) => {
      store.transaction(() => {
        const column = existingColumn(project, id);
        const others = columnsOf(project).filter((entry) => entry.id !== id);
        const position = Math.min(Math.max(0, index), others.length);
        writeColumns(project, others.toSpliced(position, 0, column));
      });
    },
    fallbackColumn: (project, id) => {
      const columns = columnsOf(project);
      const index = columns.findIndex((column) => column.id === id);
      return index < 0 ? undefined : (columns[index - 1] ?? columns[index + 1]);
    },
    deleteProjectColumn: (project, id, at) => {
      store.transaction(() => {
        const columns = columnsOf(project);
        const index = columns.findIndex((column) => column.id === id);
        if (index < 0) throw new Error("This column no longer exists");
        const target = columns[index - 1] ?? columns[index + 1];
        if (!target) throw new Error("A project needs at least one column");
        const moving = column(project, id);
        const kept = column(project, target.id);
        store.run(
          "UPDATE code60_project_tasks SET status = ?, revision = revision + 1, updated_at = ? WHERE project_path = ? AND status = ?",
          target.id,
          at,
          project,
          id,
        );
        renumber(project, [...kept, ...moving]);
        writeColumns(
          project,
          columns.filter((entry) => entry.id !== id),
        );
      });
    },
  };
}
