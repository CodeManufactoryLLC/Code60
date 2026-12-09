import type { FactoryItem } from "../../../bridge/index.js";
import type { PluginMigrations, PluginStore } from "../store.js";

/** One row per project's Factory, and one per task that has a spec. A spec serves one task. */
export const FACTORY_MIGRATIONS: PluginMigrations = {
  plugin: "factory",
  scripts: [
    "CREATE TABLE IF NOT EXISTS code60_factory (" +
      "project_path TEXT PRIMARY KEY, enabled INTEGER NOT NULL, revision INTEGER NOT NULL, " +
      "updated_at TEXT NOT NULL);" +
      "CREATE TABLE IF NOT EXISTS code60_factory_items (" +
      "project_path TEXT NOT NULL, task_id TEXT NOT NULL, spec_id TEXT NOT NULL, " +
      "approved_revision INTEGER, updated_at TEXT NOT NULL, PRIMARY KEY (project_path, task_id));" +
      "CREATE UNIQUE INDEX IF NOT EXISTS code60_factory_items_spec " +
      "ON code60_factory_items (project_path, spec_id)",
  ],
};

interface FactoryState {
  enabled: boolean;
  /** 0 until the project's Factory is first saved. */
  revision: number;
}

/** Factory state in the connected database, keyed by project path. */
export interface FactoryStore {
  state(project: string): FactoryState;
  /** Saves the switch when the stored revision is `revision`; throws when it is stale. */
  setEnabled(project: string, enabled: boolean, revision: number, at: string): FactoryState;
  items(project: string): FactoryItem[];
  itemOfTask(project: string, taskId: string): FactoryItem | undefined;
  itemOfSpec(project: string, specId: string): FactoryItem | undefined;
  saveItem(project: string, item: FactoryItem, at: string): void;
  deleteItem(project: string, taskId: string): void;
}

const itemColumns = "task_id AS taskId, spec_id AS specId, approved_revision AS approvedRevision";

const readItem = (row: Record<string, unknown>): FactoryItem => ({
  taskId: String(row.taskId),
  specId: String(row.specId),
  ...(row.approvedRevision === null || row.approvedRevision === undefined
    ? {}
    : { approvedRevision: Number(row.approvedRevision) }),
});

export function factoryStore(store: PluginStore): FactoryStore {
  const state = (project: string): FactoryState => {
    const row = store.get(
      "SELECT enabled, revision FROM code60_factory WHERE project_path = ?",
      project,
    );
    return row
      ? { enabled: Number(row.enabled) === 1, revision: Number(row.revision) }
      : { enabled: false, revision: 0 };
  };
  const item = (where: string, project: string, id: string): FactoryItem | undefined => {
    const row = store.get(
      `SELECT ${itemColumns} FROM code60_factory_items WHERE project_path = ? AND ${where} = ?`,
      project,
      id,
    );
    return row && readItem(row);
  };
  return {
    state,
    setEnabled: (project, enabled, revision, at) =>
      store.transaction(() => {
        if (state(project).revision !== revision)
          throw new Error("The Factory changed. Reload and try again.");
        store.run(
          "INSERT INTO code60_factory (project_path, enabled, revision, updated_at) " +
            "VALUES (?, ?, ?, ?) ON CONFLICT (project_path) DO UPDATE SET " +
            "enabled = excluded.enabled, revision = excluded.revision, updated_at = excluded.updated_at",
          project,
          enabled ? 1 : 0,
          revision + 1,
          at,
        );
        return { enabled, revision: revision + 1 };
      }),
    items: (project) =>
      store
        .all(
          `SELECT ${itemColumns} FROM code60_factory_items WHERE project_path = ? ORDER BY updated_at, task_id`,
          project,
        )
        .map(readItem),
    itemOfTask: (project, taskId) => item("task_id", project, taskId),
    itemOfSpec: (project, specId) => item("spec_id", project, specId),
    saveItem: (project, entry, at) => {
      store.run(
        "INSERT INTO code60_factory_items (project_path, task_id, spec_id, approved_revision, updated_at) " +
          "VALUES (?, ?, ?, ?, ?) ON CONFLICT (project_path, task_id) DO UPDATE SET " +
          "spec_id = excluded.spec_id, approved_revision = excluded.approved_revision, " +
          "updated_at = excluded.updated_at",
        project,
        entry.taskId,
        entry.specId,
        entry.approvedRevision ?? null,
        at,
      );
    },
    deleteItem: (project, taskId) => {
      store.run(
        "DELETE FROM code60_factory_items WHERE project_path = ? AND task_id = ?",
        project,
        taskId,
      );
    },
  };
}
