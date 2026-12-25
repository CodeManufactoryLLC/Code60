import type { PluginStore } from "../store.js";

/** The version of the workspace file at `path` that the Work Owner knows of. */
export const WAKE_TABLES =
  "CREATE TABLE IF NOT EXISTS code60_campaign_files (" +
  "campaign_id TEXT NOT NULL, path TEXT NOT NULL, version TEXT NOT NULL, " +
  "PRIMARY KEY (campaign_id, path));" +
  // Updates not handed to the Work Owner's mailbox yet. Each is saved with what it tells of, so
  // that a stop in between neither loses one nor sends it twice.
  "CREATE TABLE IF NOT EXISTS code60_campaign_updates (" +
  "id TEXT PRIMARY KEY, campaign_id TEXT NOT NULL, text TEXT NOT NULL, " +
  "created_at TEXT NOT NULL)";

export function wakeStore(store: PluginStore, campaign: string) {
  return {
    known: (): Map<string, string> =>
      new Map(
        store
          .all("SELECT path, version FROM code60_campaign_files WHERE campaign_id = ?", campaign)
          .map((row) => [String(row.path), String(row.version)]),
      ),
    know: (path: string, version: string | undefined) =>
      version === undefined
        ? store.run(
            "DELETE FROM code60_campaign_files WHERE campaign_id = ? AND path = ?",
            campaign,
            path,
          )
        : store.run(
            "INSERT INTO code60_campaign_files (campaign_id, path, version) VALUES (?, ?, ?) " +
              "ON CONFLICT (campaign_id, path) DO UPDATE SET version = excluded.version",
            campaign,
            path,
            version,
          ),
    /** `assistant` is the one it is for; absent for the Work Owner. */
    add: (id: string, text: string, at: string, assistant?: string) =>
      store.run(
        "INSERT INTO code60_campaign_updates (id, campaign_id, text, created_at, assistant_id) " +
          "VALUES (?, ?, ?, ?, ?)",
        id,
        campaign,
        text,
        at,
        assistant ?? null,
      ),
    updates: () =>
      store
        .all(
          "SELECT id, text, assistant_id FROM code60_campaign_updates WHERE campaign_id = ? " +
            "ORDER BY created_at, rowid",
          campaign,
        )
        .map((row) => ({
          id: String(row.id),
          text: String(row.text),
          ...(typeof row.assistant_id === "string" ? { assistant: row.assistant_id } : {}),
        })),
    sent: (id: string) => store.run("DELETE FROM code60_campaign_updates WHERE id = ?", id),
  };
}
