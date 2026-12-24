import { lstatSync, renameSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  listCapabilityFiles,
  moveCapabilityEntry,
  readCapabilityText,
  writeCapabilityText,
} from "../../../platform/index.js";
import type { PluginStore } from "../store.js";

/** Tables named after workstreams, and whether each names its workstream in a column. */
const TABLES = [
  ["code60_workstreams", false],
  ["code60_workstream_questions", true],
  ["code60_workstream_actions", true],
  ["code60_workstream_pulls", true],
  ["code60_workstream_files", true],
  ["code60_workstream_updates", true],
  ["code60_workstream_defaults", false],
] as const;
const renamed = (text: string) =>
  text
    .replaceAll("WORKSTREAM", "CAMPAIGN")
    .replaceAll("Workstream", "Campaign")
    .replaceAll("workstream", "campaign");

/**
 * Turns workstreams, as campaigns were called before their first release, into campaigns: the
 * tables, the addresses of messages, and the workspace folders. It is the first schema step, so it
 * runs once. When it fails, the transaction restores the tables and the files.
 *
 * Only what Code60 or an agent looks up by name changes. Tasks, notes and approved texts keep the
 * words people and agents wrote, and a task keeps its id.
 */
export function convertWorkstreams(store: PluginStore): void {
  const has = (table: string) =>
    store.get("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?", table) !== undefined;
  if (!has("code60_workstreams")) return;
  for (const [table, owned] of TABLES) {
    if (!has(table)) continue;
    store.exec(`DROP INDEX IF EXISTS ${table}_owner`);
    store.exec(`ALTER TABLE ${table} RENAME TO ${renamed(table)}`);
    if (owned)
      store.exec(`ALTER TABLE ${renamed(table)} RENAME COLUMN workstream_id TO campaign_id`);
  }
  for (const table of ["code60_campaign_questions", "code60_campaign_files"])
    if (has(table))
      store.run(`UPDATE ${table} SET path = 'campaign.md' WHERE path = 'workstream.md'`);
  if (has("code60_agent_messages"))
    for (const column of ["from_address", "to_address"])
      store.run(
        `UPDATE code60_agent_messages SET ${column} = 'campaign:' || substr(${column}, 12) ` +
          `WHERE ${column} LIKE 'workstream:%'`,
      );
  store.run("DELETE FROM code60_meta WHERE key = 'plugin:workstreams:schema'");
  if (store.capabilityRoot) convertFolders(store, dirname(store.capabilityRoot));
}

function convertFolders(store: PluginStore, workspace: string): void {
  const from = join(workspace, "Workstreams");
  const to = join(workspace, "Campaigns");
  if (!lstatSync(from, { throwIfNoEntry: false })) return;
  if (lstatSync(to, { throwIfNoEntry: false }))
    throw new Error(`Both ${from} and ${to} exist. Move one of them away, then open it again.`);
  renameSync(from, to);
  store.onRollback(() => renameSync(to, from));
  const folders = (path: string) =>
    listCapabilityFiles(to, path).flatMap((entry) => (entry.directory ? [entry.path] : []));
  // A project's templates folder is beside its campaigns and holds the same files.
  for (const folder of folders("").flatMap(folders)) {
    const entries = listCapabilityFiles(to, folder);
    const old = `${folder}/workstream.md`;
    const file = `${folder}/campaign.md`;
    if (entries.some(({ path }) => path === old) && !entries.some(({ path }) => path === file)) {
      moveCapabilityEntry(to, old, file);
      store.onRollback(() => moveCapabilityEntry(to, file, old));
      // The person's and the Work Owner's own words: only the names agents use change.
      rewrite(store, to, file, (text) =>
        text
          .replaceAll("workstream.md", "campaign.md")
          .replaceAll("workstreamTask", "campaignTask"),
      );
    }
    if (!entries.some(({ path, directory }) => directory && path === `${folder}/prompts`)) continue;
    for (const { path, directory } of listCapabilityFiles(to, `${folder}/prompts`))
      if (!directory && path.endsWith(".md")) rewrite(store, to, path, renamed);
  }
}

function rewrite(
  store: PluginStore,
  root: string,
  path: string,
  change: (text: string) => string,
): void {
  let file: ReturnType<typeof readCapabilityText>;
  try {
    file = readCapabilityText(root, path);
  } catch {
    // Not plain text, so Code60 never used it as a prompt either.
    return;
  }
  if (!file) return;
  const text = change(file.text);
  if (text !== file.text) writeCapabilityText(root, path, text, file.digest, store.onRollback);
}
