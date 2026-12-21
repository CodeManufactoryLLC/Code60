import { setImmediate as yieldToHost } from "node:timers/promises";
import type { CapabilityFileAction, CapabilityFilesResult } from "../../../bridge/index.js";
import {
  capabilityDirectory,
  capabilityFolderLabel,
  listCapabilityFiles,
  moveCapabilityFile,
  readCapabilityText,
  safeFilePart,
  writeCapabilityText,
} from "../../../platform/index.js";
import type { PluginStore } from "../store.js";
import { attachedMove, recoverAttachments } from "./attachments.js";
import { folderFor, readable } from "./documents.js";
import { materializeInlineAttachments } from "./store.js";

// Unicode simple case folding matches both Greek sigma forms without
// changing the length of the string whose offsets we use for excerpts.
function literal(value: string) {
  return new RegExp(value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "iu");
}

/** Depth-first, with a stable order inside each folder. A cursor is only a
 * comparison key. Only entries listed under the current project are opened. */
function* walk(
  root: string,
  folder: string,
  start: string,
  result: CapabilityFilesResult,
): Generator<ReturnType<typeof listCapabilityFiles>[number]> {
  let entries: ReturnType<typeof listCapabilityFiles>;
  try {
    entries = listCapabilityFiles(root, folder);
  } catch {
    // A removed or inaccessible directory must not abort its parent's scan.
    result.incomplete = true;
    return;
  }
  entries.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  for (const entry of entries) {
    // Order children before the next sibling, including names like a.md beside a/b.
    const ancestor = entry.directory && start.startsWith(entry.path + "/");
    if (ancestor || entry.path.replaceAll("/", "\0") >= start.replaceAll("/", "\0")) {
      if (!ancestor) yield entry;
      if (entry.directory) yield* walk(root, entry.path, start, result);
    }
  }
}

export async function capabilityFiles(
  store: PluginStore,
  project: string,
  op: CapabilityFileAction,
  author: string,
  at: string,
  check: () => void,
): Promise<CapabilityFilesResult> {
  const result: CapabilityFilesResult = { entries: [], label: capabilityFolderLabel() };
  if (op.action === "list" || op.action === "search") {
    const sources = store.all(
      `SELECT s.id,s.title,CASE WHEN json_valid(s.content) THEN json_array_length(s.content, '$.context') END AS inline
       , EXISTS (SELECT 1 FROM code60_capabilities c WHERE c.id=s.id AND c.project_path=s.project_path) AS hasFolder
       FROM code60_specs s WHERE s.project_path=? AND (inline>0 OR hasFolder OR s.id=?) ORDER BY s.title,s.id`,
      project,
      op.action === "list" ? op.specId : null,
    );
    const query = op.action === "search" ? literal(op.query.normalize("NFC")) : undefined;
    const raw = op.action === "search" ? literal(op.query) : undefined;
    const cursor = op.action === "search" ? op.cursor : undefined;
    const first = cursor ? sources.findIndex((row) => row.id === cursor.specId) : 0;
    if (first < 0) throw new Error("This search changed. Search again.");
    let visited = 0;
    const names = new Set<string>();
    const repeated = new Set<string>();
    for (const row of sources) {
      const title = String(row.title);
      if (names.has(title)) repeated.add(title);
      names.add(title);
    }
    for (const row of sources.slice(first)) {
      const specId = String(row.id);
      if (op.action === "list" && op.specId !== specId) continue;
      const capability = String(row.title);
      try {
        if (row.inline || !row.hasFolder) {
          try {
            materializeInlineAttachments(store, project, specId);
          } catch {
            // A damaged legacy record must not hide independently readable files.
            result.incomplete = true;
          }
        }
        if (!recoverAttachments(store, project, specId)) result.incomplete = true;
        const root = folderFor(store, project, specId);
        const entries =
          op.action === "list"
            ? listCapabilityFiles(root, op.path)
            : walk(root, "", cursor?.specId === specId ? cursor.path : "", result);
        for (const entry of entries) {
          let excerpt: string | undefined;
          if (query) {
            if (visited >= 5000 || result.entries.length >= 100) {
              result.nextCursor = { specId, path: entry.path };
              return result;
            }
            if (++visited % 16 === 0) {
              await yieldToHost();
              check();
            }
            if (entry.directory) continue;
            try {
              const text = readCapabilityText(root, entry.path)?.text ?? "";
              readable(text);
              const normalized = text.normalize("NFC");
              const match = query.exec(normalized) ?? raw?.exec(text);
              if (match) {
                const start = Math.max(0, match.index - 60);
                const end = match.index + match[0].length + 60;
                excerpt = match.input
                  .slice(start, end)
                  .replace(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/g, "");
              }
            } catch {
              /* Binary and large files remain discoverable by name. */
            }
            if (!excerpt && !query.test(entry.path.normalize("NFC")) && !raw?.test(entry.path))
              continue;
          }
          result.entries.push({
            ...entry,
            specId,
            capability,
            excerpt,
            ...(query && repeated.has(capability) ? { duplicateTitle: true } : {}),
          });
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
  if (op.action === "move")
    return store.transaction(() => {
      // Only a newly chosen name must be portable. A rollback may need to
      // restore the original native name verbatim.
      safeFilePart(op.to.split("/").at(-1) ?? "");
      const moved = attachedMove(store, project, op.specId, op.path, op.destination, op.to);
      const destination = folderFor(store, project, op.destination);
      moveCapabilityFile(root, op.path, destination, op.to, op.expected);
      store.onRollback(() => moveCapabilityFile(destination, op.to, root, op.path, op.expected));
      moved?.();
      store.run(
        "UPDATE code60_file_history SET id=?,path=? WHERE project_path=? AND id=? AND path=?",
        op.destination,
        op.to,
        project,
        op.specId,
        op.path,
      );
      return result;
    });
  if (op.action === "write")
    store.transaction(() => {
      readable(op.text);
      if (before) readable(before.text);
      writeCapabilityText(root, op.path, op.text, op.expected, store.onRollback);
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
      if (before && last?.body !== before.text)
        record("Earlier file", before.modified, before.text);
      record(author, at, op.text);
    });
  const file = op.action === "write" ? readCapabilityText(root, op.path) : before;
  if (!file) throw new Error("The file was moved or deleted.");
  readable(file.text);
  result.file = file;
  return result;
}
