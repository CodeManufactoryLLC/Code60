import { setImmediate as yieldToHost } from "node:timers/promises";
import type { CapabilityFileAction, CapabilityFilesResult } from "../../../bridge/index.js";
import {
  capabilityDirectory,
  capabilityFolderLabel,
  listCapabilityFiles,
  moveCapabilityFile,
  readCapabilityText,
  writeCapabilityText,
} from "../../../platform/index.js";
import type { PluginStore } from "../store.js";
import { folderFor, readable } from "./documents.js";

export async function capabilityFiles(
  store: PluginStore,
  project: string,
  op: CapabilityFileAction,
  author: string,
  at: string,
  check: () => void,
): Promise<CapabilityFilesResult> {
  const result: CapabilityFilesResult = { entries: [], label: capabilityFolderLabel() };
  const sources = store.all(
    "SELECT s.id,s.title FROM code60_specs s JOIN code60_capabilities c ON s.id=c.id AND c.project_path=s.project_path WHERE s.project_path=? ORDER BY s.title,s.id",
    project,
  );
  if (op.action === "list" || op.action === "search") {
    const query = op.action === "search" ? op.query.toLowerCase() : "";
    let visited = 0;
    for (const row of sources) {
      const specId = String(row.id);
      if (op.action === "list" && op.specId !== specId) continue;
      const capability = String(row.title);
      const folders = [op.action === "list" ? op.path : ""];
      try {
        const root = folderFor(store, project, specId);
        while (folders.length) {
          const folder = folders.pop();
          if (folder === undefined) break;
          for (const entry of listCapabilityFiles(root, folder)) {
            let excerpt: string | undefined;
            if (query) {
              if (++visited % 16 === 0) {
                await yieldToHost();
                check();
              }
              if (visited > 5000 || result.entries.length >= 100) {
                result.incomplete = true;
                return result;
              }
              if (entry.directory) folders.push(entry.path);
              if (!entry.directory) {
                try {
                  const text = readCapabilityText(root, entry.path)?.text ?? "";
                  readable(text);
                  const index = text.toLowerCase().indexOf(query);
                  if (index >= 0) excerpt = text.slice(Math.max(0, index - 60), index + 120);
                } catch {
                  /* Binary and large files remain discoverable by name. */
                }
              }
              if (
                !excerpt &&
                !entry.path.toLowerCase().includes(query) &&
                !capability.toLowerCase().includes(query)
              )
                continue;
            }
            result.entries.push({ ...entry, specId, capability, excerpt });
          }
        }
      } catch (error) {
        check();
        if (!query) throw error;
        result.incomplete = true;
      }
      if (op.action === "list") return result;
    }
    if (op.action === "list") throw new Error("Unknown capability.");
    return result;
  }
  const root = folderFor(store, project, op.specId);
  if (op.action === "folder") {
    capabilityDirectory(root, op.path, true);
    return result;
  }
  if (op.action === "history") {
    const rows = store.all(
      "SELECT author,at,body FROM code60_file_history WHERE project_path=? AND id=? AND path=? ORDER BY rowid DESC LIMIT 10",
      project,
      op.specId,
      op.path,
    );
    result.history = rows.map((row) => {
      const text = String(row.body);
      readable(text);
      return { text, at: String(row.at), author: String(row.author) };
    });
    return result;
  }
  const before = readCapabilityText(root, op.path);
  if (op.action === "move") {
    moveCapabilityFile(
      root,
      op.path,
      folderFor(store, project, op.destination),
      op.to,
      op.expected,
    );
    store.run(
      "UPDATE code60_file_history SET id=?,path=? WHERE project_path=? AND id=? AND path=?",
      op.destination,
      op.to,
      project,
      op.specId,
      op.path,
    );
    return result;
  }
  if (op.action === "write") {
    readable(op.text);
    if (before) readable(before.text);
    writeCapabilityText(root, op.path, op.text, op.expected);
    const record = (who: string, time: string, text: string) =>
      store.run(
        "INSERT INTO code60_file_history(project_path,id,path,author,at,body) VALUES(?,?,?,?,?,?)",
        project,
        op.specId,
        op.path,
        who,
        time,
        text,
      );
    const last = store.get(
      "SELECT body FROM code60_file_history WHERE project_path=? AND id=? AND path=? ORDER BY rowid DESC LIMIT 1",
      project,
      op.specId,
      op.path,
    );
    if (before && last?.body !== before.text) record("Earlier file", before.modified, before.text);
    record(author, at, op.text);
  }
  const file = op.action === "write" ? readCapabilityText(root, op.path) : before;
  if (!file) throw new Error("The file was moved or deleted.");
  readable(file.text);
  result.file = file;
  return result;
}
