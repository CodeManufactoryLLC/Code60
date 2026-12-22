import type { PluginStore } from "../store.js";

/** The version of the workspace file at `path` that the Work Owner knows of. */
export const WAKE_TABLES =
  "CREATE TABLE IF NOT EXISTS code60_workstream_files (" +
  "workstream_id TEXT NOT NULL, path TEXT NOT NULL, version TEXT NOT NULL, " +
  "PRIMARY KEY (workstream_id, path));" +
  // Updates not handed to the Work Owner's mailbox yet. Each is saved with what it tells of, so
  // that a stop in between neither loses one nor sends it twice.
  "CREATE TABLE IF NOT EXISTS code60_workstream_updates (" +
  "id TEXT PRIMARY KEY, workstream_id TEXT NOT NULL, text TEXT NOT NULL, " +
  "created_at TEXT NOT NULL)";

export function wakeStore(store: PluginStore, workstream: string) {
  return {
    known: (): Map<string, string> =>
      new Map(
        store
          .all(
            "SELECT path, version FROM code60_workstream_files WHERE workstream_id = ?",
            workstream,
          )
          .map((row) => [String(row.path), String(row.version)]),
      ),
    know: (path: string, version: string | undefined) =>
      version === undefined
        ? store.run(
            "DELETE FROM code60_workstream_files WHERE workstream_id = ? AND path = ?",
            workstream,
            path,
          )
        : store.run(
            "INSERT INTO code60_workstream_files (workstream_id, path, version) VALUES (?, ?, ?) " +
              "ON CONFLICT (workstream_id, path) DO UPDATE SET version = excluded.version",
            workstream,
            path,
            version,
          ),
    add: (id: string, text: string, at: string) =>
      store.run(
        "INSERT INTO code60_workstream_updates (id, workstream_id, text, created_at) " +
          "VALUES (?, ?, ?, ?)",
        id,
        workstream,
        text,
        at,
      ),
    updates: () =>
      store
        .all(
          "SELECT id, text FROM code60_workstream_updates WHERE workstream_id = ? " +
            "ORDER BY created_at, rowid",
          workstream,
        )
        .map((row) => ({ id: String(row.id), text: String(row.text) })),
    sent: (id: string) => store.run("DELETE FROM code60_workstream_updates WHERE id = ?", id),
  };
}
