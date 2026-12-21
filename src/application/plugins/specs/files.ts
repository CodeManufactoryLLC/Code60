import { setImmediate as yieldToHost } from "node:timers/promises";
import {
  type CapabilityFileAction,
  type CapabilityFilesResult,
  capabilityOwnerRefs,
} from "../../../bridge/index.js";
import {
  capabilityDirectory,
  capabilityFolderLabel,
  listCapabilityFiles,
  moveCapabilityFile,
  readCapabilityText,
  writeCapabilityText,
} from "../../../platform/index.js";
import type { PluginStore } from "../store.js";
import { folderFor, readable, supportingText } from "./documents.js";

// Unicode simple case folding matches both Greek sigma forms without
// changing the length of the string whose offsets we use for excerpts.
function literal(value: string) {
  return new RegExp(value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "iu");
}

// An alias can match only a live, already validated directory entry. Never
// resolve an original source path against the capability folder.
function attachmentAliases(store: PluginStore, project: string, id: string) {
  const rows = store.all(
    `SELECT json_extract(item.value,'$.fileName') AS fileName,
    coalesce(json_extract(item.value,'$.path'),json_extract(item.value,'$.title'),json_extract(item.value,'$.label')) AS original
    FROM code60_specs s,json_each(s.content,'$.context') item WHERE s.project_path=? AND s.id=?`,
    project,
    id,
  );
  const aliases = new Map<string, string>();
  for (const { fileName, original } of rows) {
    if (typeof fileName !== "string" || typeof original !== "string") continue;
    aliases.set(fileName.normalize("NFC"), original);
  }
  return aliases;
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
  const sources = store.all(
    "SELECT id,title FROM code60_specs WHERE project_path=? ORDER BY title,id",
    project,
  );
  if (op.action === "list" || op.action === "search") {
    // Resolve ambiguity across the entire project before filtering or paging.
    const owners = sources.map((row) => ({
      specId: String(row.id),
      capability: String(row.title),
    }));
    const refs = capabilityOwnerRefs(owners);
    const query = op.action === "search" ? op.query : "";
    const bodyQuery = { pattern: literal(query), length: query.length };
    const normalizedQuery = literal(query.normalize("NFC"));
    // Composition can absorb the final character of a literal prefix.
    // Match the original spelling as well as canonical filename equivalents.
    const matchesName = (value: string) =>
      bodyQuery.pattern.test(value) || normalizedQuery.test(value.normalize("NFC"));
    const page = op.action === "search" ? (op.page ?? 0) : 0;
    const pageSize = 100;
    let skip = page * pageSize;
    const relatedHits: CapabilityFilesResult["entries"] = [];
    const include = (hit: CapabilityFilesResult["entries"][number]) => {
      if (skip > 0) skip--;
      else if (result.entries.length < pageSize) result.entries.push(hit);
      else {
        result.nextPage = page + 1;
        result.incomplete = true;
        return false;
      }
      return true;
    };
    let visited = 0;
    for (const { specId, capability } of owners) {
      if (op.action === "list" && op.specId !== specId) continue;
      const owner = { specId, capability, ownerRef: refs.get(specId) };
      const folders = [op.action === "list" ? op.path : ""];
      try {
        const root = folderFor(store, project, specId);
        const aliases = query ? attachmentAliases(store, project, specId) : undefined;
        while (folders.length) {
          const folder = folders.pop();
          if (folder === undefined) break;
          let listing: ReturnType<typeof listCapabilityFiles>;
          try {
            listing = listCapabilityFiles(root, folder);
          } catch (error) {
            if (!query) throw error;
            // One unavailable subtree must not hide other folders in the capability.
            result.incomplete = true;
            continue;
          }
          if (listing.incomplete) result.incomplete = true;
          const { entries } = listing;
          // Filesystem enumeration order is not a stable page order.
          if (query) entries.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
          for (const entry of entries) {
            let excerpt: string | undefined;
            let bodyMatch = false;
            if (query) {
              if (++visited % 16 === 0) {
                await yieldToHost();
                check();
              }
              if (entry.directory) folders.push(entry.path);
              if (!entry.directory) {
                try {
                  const body = supportingText(root, entry.path, 0, bodyQuery);
                  bodyMatch = body?.matched ?? false;
                  excerpt = body?.excerpt;
                } catch {
                  // A filename can still match when its body cannot be inspected.
                  result.incomplete = true;
                }
              }
              const path = entry.path;
              const alias = aliases?.get(path.normalize("NFC")) ?? "";
              const name = path.slice(path.lastIndexOf("/") + 1);
              const source = alias.split(/[\\/]/).at(-1) ?? "";
              if (!bodyMatch && (entry.directory || (!matchesName(name) && !matchesName(source)))) {
                // Ancestor and capability names can match entire trees. Keep
                // these behind file hits, with one lookahead for continuation.
                if (
                  relatedHits.length <= skip + pageSize &&
                  (matchesName(capability) || matchesName(path) || matchesName(alias))
                )
                  relatedHits.push({ ...entry, ...owner });
                continue;
              }
              if (!include({ ...entry, ...owner, excerpt })) return result;
            } else result.entries.push({ ...entry, ...owner });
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
    for (const hit of relatedHits) if (!include(hit)) break;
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
  if (op.action === "move") {
    const attachments = store.all(
      "SELECT json_extract(item.value,'$.fileName') AS fileName FROM code60_specs s,json_each(s.content,'$.context') AS item WHERE s.project_path=? AND s.id=?",
      project,
      op.specId,
    );
    moveCapabilityFile(
      root,
      op.path,
      folderFor(store, project, op.destination),
      op.to,
      op.expected,
      attachments.flatMap(({ fileName }) => (typeof fileName === "string" ? [fileName] : [])),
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
  if (op.action === "read") {
    const data = supportingText(root, op.path, op.page);
    if (!data) throw new Error("The file was moved or deleted.");
    result.file = data.file;
    return result;
  }
  const before = readCapabilityText(root, op.path);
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
  const file = readCapabilityText(root, op.path);
  if (!file) throw new Error("The file was moved or deleted.");
  readable(file.text);
  result.file = file;
  return result;
}
