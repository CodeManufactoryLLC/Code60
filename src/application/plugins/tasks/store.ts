import {
  NEW_PROJECT_TASK_STATUS,
  PROJECT_TASK_LIMIT,
  type ProjectTask,
  type ProjectTaskIssue,
  type ProjectTaskStatus,
  parseValue,
  projectTaskSchema,
} from "../../../bridge/index.js";
import type { PluginMigrations, PluginStore } from "../store.js";

/**
 * Version 1 is the table Project Tasks created as core schema 7, so upgrades keep every task.
 * Version 2 rebuilds it without the fixed-status check and with tags (a JSON array), and adds
 * per-project columns. Version 3 fixes every board to the Factory's columns: tasks of
 * any other column go to Backlog, after its own tasks and in their old board order, and the saved
 * columns go away. A moved task gets a new revision, so an edit made before the move is refused.
 * Version 4 gives every task a spec: it adds the link, merges Backlog and the
 * Factory's Spec column into Spec, and cuts names to a spec title's length. `PAIRING_MIGRATIONS`
 * then fills in the links, once every plugin's tables exist.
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
    "WITH moving AS (" +
      "SELECT t.id, ROW_NUMBER() OVER (PARTITION BY t.project_path ORDER BY " +
      "CASE WHEN t.status = 'backlog' THEN 0 ELSE 1 END, " +
      "COALESCE(c.position, CASE t.status WHEN 'ready' THEN 1 WHEN 'in-progress' THEN 2 ELSE 99 END), " +
      "t.position, t.created_at, t.id) - 1 AS next " +
      "FROM code60_project_tasks t LEFT JOIN code60_project_task_columns c " +
      "ON c.project_path = t.project_path AND c.id = t.status " +
      "WHERE t.status = 'backlog' OR t.status NOT IN ('backlog', 'factory-spec', 'factory-queued', " +
      "'factory-building', 'factory-review', 'factory-deploying', 'factory-attention', 'done')) " +
      "UPDATE code60_project_tasks SET " +
      "revision = revision + (CASE WHEN status = 'backlog' THEN 0 ELSE 1 END), status = 'backlog', " +
      "position = (SELECT next FROM moving WHERE moving.id = code60_project_tasks.id) " +
      "WHERE id IN (SELECT id FROM moving);" +
      "DROP TABLE code60_project_task_columns",
    "ALTER TABLE code60_project_tasks ADD COLUMN spec_id TEXT;" +
      "CREATE UNIQUE INDEX IF NOT EXISTS code60_project_tasks_spec " +
      "ON code60_project_tasks (project_path, spec_id);" +
      // The Factory's Spec column follows Backlog rather than interleaving with it.
      "UPDATE code60_project_tasks SET position = position + 1 + COALESCE((SELECT MAX(b.position) " +
      "FROM code60_project_tasks b WHERE b.project_path = code60_project_tasks.project_path " +
      "AND b.status = 'backlog'), -1) WHERE status = 'factory-spec';" +
      "UPDATE code60_project_tasks SET status = 'spec', revision = revision + 1 " +
      "WHERE status IN ('backlog', 'factory-spec');" +
      "UPDATE code60_project_tasks SET name = rtrim(substr(name, 1, 120)), revision = revision + 1 " +
      "WHERE length(name) > 120",
  ],
  // The source issue, optional creation retry key and stage history. Older
  // readers ignore them, so they do not raise the format (VER-4.1.3).
  columns: [
    { table: "code60_project_tasks", name: "issue_number", type: "INTEGER" },
    { table: "code60_project_tasks", name: "creation_id", type: "TEXT" },
    { table: "code60_project_tasks", name: "stages", type: "TEXT" },
  ],
};

/** Moves between stages kept for one task; the oldest go first. */
export const PROJECT_TASK_STAGE_MOVES = 100;

/** When a task entered a stage. */
interface ProjectTaskStageMove {
  status: ProjectTaskStatus;
  at: string;
}

/** Saved moves are a JSON array of [status, at]; unreadable text reads as no moves. */
const readStages = (text: unknown): ProjectTaskStageMove[] => {
  if (typeof text !== "string") return [];
  try {
    const value: unknown = JSON.parse(text);
    if (!Array.isArray(value)) return [];
    return value.flatMap((entry) =>
      Array.isArray(entry) && typeof entry[0] === "string" && typeof entry[1] === "string"
        ? [{ status: entry[0] as ProjectTaskStatus, at: entry[1] }]
        : [],
    );
  } catch {
    return [];
  }
};
const writeStages = (moves: readonly ProjectTaskStageMove[]): string =>
  JSON.stringify(moves.slice(-PROJECT_TASK_STAGE_MOVES).map(({ status, at }) => [status, at]));

interface NewProjectTask {
  id: string;
  specId: string;
  name: string;
  tags?: readonly string[];
  issue?: ProjectTaskIssue | undefined;
}
/** Omitted fields keep their saved values. A task changes status only through a placement. */
interface ProjectTaskEdit {
  id: string;
  revision: number;
  name?: string;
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
  /** Tasks of one project path, in status order. */
  projectTasks(project: string): ProjectTask[];
  taskOfCreation(project: string, creationId: string): ProjectTask | undefined;
  /** The task of a spec. */
  projectTaskOfSpec(project: string, specId: string): ProjectTask | undefined;
  /** Every task in `status`, in every project. */
  tasksWithStatus(status: ProjectTaskStatus): { project: string; task: ProjectTask }[];
  /** Paths of projects with tasks, the one with the most recently changed task first. */
  projectsWithTasks(): string[];
  /** Puts a new task at the top of Spec, where every new task starts. */
  createProjectTask(
    project: string,
    task: NewProjectTask,
    at: string,
    pair?: { creationId: string | undefined; insertSpec(): void },
  ): ProjectTask;
  /** Throws when the task is missing or its revision is stale. */
  updateProjectTask(project: string, task: ProjectTaskEdit, at: string): void;
  /**
   * Moves a task to `index` of the `status` group (clamped to its end) and renumbers the
   * affected groups. Only the moved task gets a new revision. Throws like `updateProjectTask`.
   */
  placeProjectTask(project: string, task: ProjectTaskPlacement, at: string): void;
  deleteProjectTask(project: string, id: string): boolean;
  /**
   * When the task entered each stage, oldest first: from its creation, or from when Code60 began
   * keeping them. At most `PROJECT_TASK_STAGE_MOVES`; empty for a task that is gone.
   */
  stageMoves(project: string, id: string): ProjectTaskStageMove[];
}

const taskColumns =
  "id, spec_id AS specId, name, status, tags, issue_number AS issueNumber, position, revision, created_at AS createdAt, updated_at AS updatedAt";

/** Saved tags are a JSON array; unreadable text reads as no tags rather than hiding the task. */
const readTags = (text: unknown): string[] => {
  try {
    const value: unknown = JSON.parse(String(text));
    return Array.isArray(value) ? value.filter((tag) => typeof tag === "string") : [];
  } catch {
    return [];
  }
};
const readTask = ({ issueNumber, ...row }: Record<string, unknown>): ProjectTask =>
  parseValue(projectTaskSchema, {
    ...row,
    tags: readTags(row.tags),
    ...(issueNumber == null ? {} : { issue: { number: Number(issueNumber) } }),
  });

export function projectTaskStore(store: PluginStore): ProjectTaskStore {
  const projectsWithTasks = (): string[] =>
    store
      .all(
        "SELECT project_path AS path FROM code60_project_tasks GROUP BY project_path " +
          "ORDER BY max(updated_at) DESC, project_path",
      )
      .map((row) => String(row.path));
  /** Task ids of one status in order, without `except`. */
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
  /** Takes `id` out of its status and inserts it at `index` of `status`, clamped to the end. */
  const arrange = (
    project: string,
    id: string,
    from: ProjectTaskStatus,
    status: ProjectTaskStatus,
    index: number,
  ): void => {
    const source = column(project, from, id);
    const target = from === status ? source : column(project, status, id);
    if (from !== status) renumber(project, source);
    const position = Math.min(Math.max(0, index), target.length);
    renumber(project, target.toSpliced(position, 0, id));
  };
  const moves = (project: string, id: string): ProjectTaskStageMove[] =>
    readStages(
      store.get(
        "SELECT stages FROM code60_project_tasks WHERE id = ? AND project_path = ?",
        id,
        project,
      )?.stages,
    );
  /** The saved task, after checking that it exists and that the caller saw its latest revision. */
  const current = (project: string, id: string, revision: number): ProjectTask => {
    const row = store.get(
      `SELECT ${taskColumns} FROM code60_project_tasks WHERE id = ? AND project_path = ?`,
      id,
      project,
    );
    if (!row) throw new Error("This spec no longer exists");
    const saved = readTask(row);
    if (saved.revision !== revision) throw new Error("This spec changed. Reload and try again.");
    return saved;
  };
  const taskOfCreation = (project: string, creationId: string) => {
    const row = store.get(
      `SELECT ${taskColumns} FROM code60_project_tasks WHERE project_path = ? AND creation_id = ?`,
      project,
      creationId,
    );
    return row && readTask(row);
  };
  return {
    taskOfCreation,
    projectsWithTasks,
    projectTasks: (project) =>
      store
        .all(
          `SELECT ${taskColumns} FROM code60_project_tasks WHERE project_path = ? ORDER BY position, created_at, id`,
          project,
        )
        .map(readTask),
    projectTaskOfSpec: (project, specId) => {
      const row = store.get(
        `SELECT ${taskColumns} FROM code60_project_tasks WHERE project_path = ? AND spec_id = ?`,
        project,
        specId,
      );
      return row && readTask(row);
    },
    tasksWithStatus: (status) =>
      store
        .all(
          `SELECT project_path AS project, ${taskColumns} FROM code60_project_tasks WHERE status = ? ORDER BY project_path, position, created_at, id`,
          status,
        )
        .map(({ project, ...row }) => ({ project: String(project), task: readTask(row) })),
    createProjectTask: (project, task, at, pair) => {
      const entry = parseValue(projectTaskSchema, {
        ...task,
        status: NEW_PROJECT_TASK_STATUS,
        tags: task.tags ?? [],
        ...(task.issue ? { issue: task.issue } : {}),
        position: 0,
        revision: 1,
        createdAt: at,
        updatedAt: at,
      });
      return store.transaction(() => {
        // Another submission may have committed while the caller was reading files.
        if (pair?.creationId) {
          const saved = taskOfCreation(project, pair.creationId);
          if (saved) return saved;
        }
        const count = Number(
          store.get(
            "SELECT COUNT(*) AS count FROM code60_project_tasks WHERE project_path = ?",
            project,
          )?.count,
        );
        if (count >= PROJECT_TASK_LIMIT)
          throw new Error(`You can save at most ${PROJECT_TASK_LIMIT} specs in a project`);
        if (
          entry.issue &&
          store.get(
            "SELECT 1 FROM code60_project_tasks WHERE project_path = ? AND issue_number = ?",
            project,
            entry.issue.number,
          )
        )
          throw new Error(`Issue #${entry.issue.number} already has a spec`);
        // New tasks go to the top: one shift keeps the status's order without a full renumber.
        store.run(
          "UPDATE code60_project_tasks SET position = position + 1 WHERE project_path = ? AND status = ?",
          project,
          entry.status,
        );
        store.run(
          "INSERT INTO code60_project_tasks (id, project_path, spec_id, name, description, status, tags, issue_number, creation_id, stages, position, revision, created_at, updated_at) VALUES (?, ?, ?, ?, '', ?, ?, ?, ?, ?, ?, 1, ?, ?)",
          entry.id,
          project,
          entry.specId,
          entry.name,
          entry.status,
          JSON.stringify(entry.tags),
          entry.issue?.number ?? null,
          pair?.creationId ?? null,
          writeStages([{ status: entry.status, at }]),
          0,
          at,
          at,
        );
        pair?.insertSpec();
        return entry;
      });
    },
    updateProjectTask: (project, edit, at) => {
      store.transaction(() => {
        const saved = current(project, edit.id, edit.revision);
        const next = parseValue(projectTaskSchema, {
          ...saved,
          name: edit.name ?? saved.name,
          tags: edit.tags ?? saved.tags,
          revision: saved.revision + 1,
          updatedAt: at,
        });
        store.run(
          "UPDATE code60_project_tasks SET name = ?, tags = ?, revision = ?, updated_at = ? WHERE id = ? AND project_path = ? AND revision = ?",
          next.name,
          JSON.stringify(next.tags),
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
        // A reorder within a stage is not a move between stages.
        if (saved.status !== placement.status)
          store.run(
            "UPDATE code60_project_tasks SET stages = ? WHERE id = ? AND project_path = ?",
            writeStages([...moves(project, saved.id), { status: placement.status, at }]),
            saved.id,
            project,
          );
      });
    },
    stageMoves: (project, id) => moves(project, id),
    deleteProjectTask: (project, id) =>
      store.run("DELETE FROM code60_project_tasks WHERE id = ? AND project_path = ?", id, project) >
      0,
  };
}
