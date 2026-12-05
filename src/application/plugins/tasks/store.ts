import {
  PROJECT_TASK_LIMIT,
  type ProjectTask,
  type ProjectTaskStatus,
  parseValue,
  projectTaskSchema,
} from "../../../bridge/index.js";
import type { PluginMigrations, PluginStore } from "../store.js";

/** Version 1 is the table Project Tasks created as core schema 7, so upgrades keep every task. */
export const TASKS_MIGRATIONS: PluginMigrations = {
  plugin: "tasks",
  scripts: [
    "CREATE TABLE IF NOT EXISTS code60_project_tasks (" +
      "id TEXT PRIMARY KEY, project_path TEXT NOT NULL, name TEXT NOT NULL, description TEXT NOT NULL, " +
      "status TEXT NOT NULL CHECK (status IN ('backlog', 'ready', 'in-progress', 'done')), " +
      "position INTEGER NOT NULL, revision INTEGER NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);" +
      "CREATE INDEX IF NOT EXISTS code60_project_tasks_order ON code60_project_tasks (project_path, status, position)",
  ],
};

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

/** Project tasks in the connected database. Tasks have no link to recent-project history. */
export interface ProjectTaskStore {
  /** Tasks of one project path, in board order. */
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
}

const taskColumns =
  "id, name, description, status, position, revision, created_at AS createdAt, updated_at AS updatedAt";

export function projectTaskStore(store: PluginStore): ProjectTaskStore {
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
    const saved = parseValue(projectTaskSchema, row);
    if (saved.revision !== revision) throw new Error("This task changed. Reload and try again.");
    return saved;
  };
  return {
    projectTasks: (project) =>
      store
        .all(
          `SELECT ${taskColumns} FROM code60_project_tasks WHERE project_path = ? ORDER BY position, created_at, id`,
          project,
        )
        .map((row) => parseValue(projectTaskSchema, row)),
    createProjectTask: (project, task, at) => {
      const entry = parseValue(projectTaskSchema, {
        ...task,
        position: 0,
        revision: 1,
        createdAt: at,
        updatedAt: at,
      });
      store.transaction(() => {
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
          "INSERT INTO code60_project_tasks (id, project_path, name, description, status, position, revision, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)",
          entry.id,
          project,
          entry.name,
          entry.description,
          entry.status,
          0,
          at,
          at,
        );
      });
    },
    updateProjectTask: (project, edit, at) => {
      store.transaction(() => {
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
        store.run(
          "UPDATE code60_project_tasks SET name = ?, description = ?, status = ?, position = ?, revision = ?, updated_at = ? WHERE id = ? AND project_path = ? AND revision = ?",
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
      store.transaction(() => {
        const saved = current(project, placement.id, placement.revision);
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
  };
}
