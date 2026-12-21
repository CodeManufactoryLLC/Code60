import { extname } from "node:path";
import {
  SPEC_LIMITS,
  type Spec,
  type SpecContextItem,
  specContextItemSchema,
  specContextPathSchema,
  specContextProblems,
} from "../../../bridge/index.js";
import {
  capabilityFolderLabel,
  checkedCapabilityFile,
  hostPlatform,
  listCapabilityFiles,
  readCapabilityText,
  safeFilePart,
  textDigest,
  writeCapabilityText,
} from "../../../platform/index.js";
import type { PluginStore } from "../store.js";
import { inlineContext } from "./context.js";
import { folderFor, readable } from "./documents.js";

const body = (item: SpecContextItem) => (item.kind === "link" ? item.url : item.text);
const canonical = /^(intent|requirements|design|plan)\.md$/i;
const pathKey = (path: string) => hostPlatform().pathKey(path.normalize("NFC"));

/** Keep source paths as provenance only. Never use them directly as destinations. */
function filename(item: SpecContextItem, used: Set<string>) {
  const name =
    item.kind === "file"
      ? item.path.split(/[\\/]/).at(-1)
      : item.kind === "note"
        ? /\.md$/i.test(item.title)
          ? item.title
          : `${item.title}.md`
        : `${item.label ?? new URL(item.url).hostname}.txt`;
  const clean = (name || "Attachment")
    .normalize("NFC")
    .replace(/[\\/:*?"<>|]/g, "-")
    .replace(/^\.+|[. ]+$/g, "");
  const suffix = extname(clean);
  const extension = Array.from(suffix).slice(0, 16).join("");
  let stem = clean.slice(0, clean.length - suffix.length) || "Attachment";
  // Leave space for a duplicate suffix on filesystems with a 255-byte name limit.
  if (Buffer.byteLength(stem + extension) > 200) stem = Array.from(stem).slice(0, 32).join("");
  try {
    safeFilePart(stem + extension);
  } catch {
    stem = "Attachment";
  }
  for (let n = 1; ; n++) {
    const path = stem + (n === 1 ? "" : ` (${n})`) + extension;
    if (!canonical.test(path) && !used.has(path.toLowerCase())) return safeFilePart(path);
  }
}

function bind(item: SpecContextItem, path: string, digest: string) {
  return { ...item, attachment: { path, digest, label: capabilityFolderLabel() } };
}

function metadata(item: SpecContextItem) {
  return JSON.stringify(item, (key, value) =>
    ["attachment", "text", "url"].includes(key) ? undefined : value,
  );
}

/** Originals stay private until an exclusive file write and its binding both commit.
 * Older conversions used "rejected" even for transient write failures. Recheck
 * those originals under the current content rules before attempting recovery. */
export function recoverAttachments(store: PluginStore, project: string, id: string): boolean {
  const rows = store.all(
    `SELECT item_id,path,metadata FROM code60_spec_attachments WHERE project_path=? AND spec_id=?
       AND (json_type(metadata,'$.pending') IS NOT NULL OR json_type(metadata,'$.rejected') IS NOT NULL)`,
    project,
    id,
  );
  if (!rows.length) return true;
  const root = folderFor(store, project, id);
  let complete = true;
  for (const row of rows) {
    const meta = JSON.parse(String(row.metadata));
    const original = specContextItemSchema.safeParse(meta.pending ?? meta.rejected);
    if (!original.success || original.data.id !== row.item_id) {
      complete = false;
      continue;
    }
    const item = original.data;
    const text = body(item);
    try {
      readable(text);
      if (text.includes("\0")) throw new Error("Only text files can be attached");
    } catch {
      if (meta.pending)
        store.run(
          "UPDATE code60_spec_attachments SET metadata=? WHERE project_path=? AND spec_id=? AND item_id=? AND metadata=?",
          JSON.stringify({ id: item.id, addedAt: item.addedAt, rejected: item }),
          project,
          id,
          item.id,
          String(row.metadata),
        );
      continue;
    }
    try {
      store.transaction(() => {
        let path = String(row.path);
        // The owner may have created a different file while write access was unavailable.
        const used = new Set(
          listCapabilityFiles(root, "").map((entry) => entry.path.normalize("NFC").toLowerCase()),
        );
        if (used.has(path.normalize("NFC").toLowerCase()) || canonical.test(path)) {
          for (const binding of store.all(
            "SELECT path FROM code60_spec_attachments WHERE project_path=? AND spec_id=?",
            project,
            id,
          ))
            used.add(String(binding.path).normalize("NFC").toLowerCase());
          path = filename(item, used);
        }
        writeCapabilityText(root, path, text, null, store.onRollback);
        if (
          !store.run(
            "UPDATE code60_spec_attachments SET path=?,metadata=? WHERE project_path=? AND spec_id=? AND item_id=? AND metadata=?",
            path,
            metadata(item),
            project,
            id,
            item.id,
            String(row.metadata),
          )
        )
          throw new Error("This attachment changed. Reopen it.");
      });
    } catch {
      complete = false;
    }
  }
  return complete;
}

/** Bind disk contents to identity and provenance. Keep rejected legacy items private. */
export function saveAttachments(
  store: PluginStore,
  project: string,
  spec: Spec,
  before: Spec["context"],
  migrating = false,
) {
  if (!store.capabilityRoot) return;
  const root = folderFor(store, project, spec.id);
  const previous = new Map(before.map((item) => [item.id, item]));
  const used = new Set(
    listCapabilityFiles(root, "").map((entry) => entry.path.normalize("NFC").toLowerCase()),
  );
  const bindings = store.all(
    "SELECT path FROM code60_spec_attachments WHERE project_path=? AND spec_id=?",
    project,
    spec.id,
  );
  // An externally deleted attachment still owns its path if the editor restores it.
  for (const row of bindings) used.add(String(row.path).normalize("NFC").toLowerCase());
  if (bindings.length + spec.context.length - before.length > SPEC_LIMITS.contextItems)
    throw new Error("Too many attachments. Check the files in the capability folder.");

  spec.context = spec.context.map((item) => {
    const old = previous.get(item.id);
    if (old === item) return item;
    const path = old?.attachment?.path ?? filename(item, used);
    used.add(path.toLowerCase());
    const text = body(item);
    const changed = !old || text !== body(old);
    if (changed && !migrating) {
      readable(text);
      writeCapabilityText(root, path, text, old?.attachment?.digest ?? null, store.onRollback);
    }
    // Reserve every legacy path before attempting I/O, so an interruption can be
    // retried independently for each item without re-copying successful siblings.
    const record = migrating
      ? JSON.stringify({ id: item.id, addedAt: item.addedAt, pending: item })
      : metadata(item);
    store.run(
      "INSERT INTO code60_spec_attachments(project_path,spec_id,item_id,path,metadata) VALUES(?,?,?,?,?) ON CONFLICT(project_path,spec_id,item_id) DO UPDATE SET metadata=excluded.metadata",
      project,
      spec.id,
      item.id,
      path,
      record,
    );
    return bind(item, path, (!changed && old?.attachment?.digest) || textDigest(text));
  });
  spec.context = inlineContext(spec.context);
  // Detaching removes the association only. A file may have edits outside Code60.
  for (const old of before)
    if (!spec.context.some((item) => item.id === old.id))
      store.run(
        "DELETE FROM code60_spec_attachments WHERE project_path=? AND spec_id=? AND item_id=?",
        project,
        spec.id,
        old.id,
      );
}

export function readAttachments(store: PluginStore, project: string, id: string) {
  recoverAttachments(store, project, id);
  const items: SpecContextItem[] = [];
  const rows = store.all(
    "SELECT path,metadata FROM code60_spec_attachments WHERE project_path=? AND spec_id=? ORDER BY rowid",
    project,
    id,
  );
  if (!rows.length) return items;
  const root = folderFor(store, project, id);
  for (const row of rows) {
    const path = String(row.path);
    const meta = JSON.parse(String(row.metadata));
    let digest: string | undefined;
    let unavailable: "notSaved" | "pending" | "missing" | "unreadable" | undefined;
    if (meta.pending) unavailable = "pending";
    else if (meta.rejected) unavailable = "notSaved";
    else
      try {
        const file = readCapabilityText(root, path);
        if (!file) unavailable = "missing";
        else {
          readable(file.text);
          const value = meta.kind === "link" ? { url: file.text.trim() } : { text: file.text };
          const parsed = specContextItemSchema.safeParse({ ...meta, ...value });
          if (
            parsed.success &&
            (parsed.data.kind === "file" ||
              !specContextProblems(inlineContext([...items, parsed.data])))
          ) {
            items.push(bind(parsed.data, path, file.digest));
            continue;
          }
          digest = file.digest;
        }
      } catch {
        try {
          checkedCapabilityFile(root, path);
          unavailable = "unreadable";
        } catch {
          unavailable = "missing";
        }
      }
    // Membership survives deletion, link substitution and preview failures. Never
    // substitute a stale body. Only a safe existing file can be revealed.
    items.push(
      specContextItemSchema.parse({
        kind: "file",
        id: meta.id,
        addedAt: meta.addedAt,
        copiedAt: meta.addedAt,
        path: specContextPathSchema.safeParse(path).success ? path : "Attachment",
        text: "",
        attachment: { path, digest, label: capabilityFolderLabel(), fileOnly: true, unavailable },
      }),
    );
  }
  return inlineContext(items);
}

export function attachedMove(
  store: PluginStore,
  project: string,
  id: string,
  path: string,
  destination: string,
  to: string,
) {
  const bindings = store.all(
    "SELECT item_id,path FROM code60_spec_attachments WHERE project_path=? AND spec_id=?",
    project,
    id,
  );
  const row = bindings.find((entry) => pathKey(String(entry.path)) === pathKey(path));
  if (
    destination === id &&
    bindings.some((entry) => entry !== row && pathKey(String(entry.path)) === pathKey(to))
  )
    throw new Error("Another attachment already uses this path.");
  if (!row) return;
  if (destination !== id || canonical.test(to))
    throw new Error("Keep attached files in this capability, separate from spec documents.");
  return () =>
    store.run(
      "UPDATE code60_spec_attachments SET path=? WHERE project_path=? AND spec_id=? AND item_id=?",
      to,
      project,
      id,
      String(row.item_id),
    );
}
