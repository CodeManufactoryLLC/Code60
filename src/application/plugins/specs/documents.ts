import { basename, extname, isAbsolute, relative, resolve, sep } from "node:path";
import {
  projectRequirements,
  renderRequirements,
  SPEC_LIMITS,
  SPEC_STEPS,
  type Spec,
  type SpecContextItem,
  type SpecRequirement,
  type SpecStep,
  specContextItemSchema,
  specSchema,
  specStepsApproved,
} from "../../../bridge/index.js";
import {
  capabilityDirectory,
  ensureCapabilityRoot,
  readCapabilityText,
  safeFilePart,
  scanCapabilityText,
  stageCapabilityFile,
  textDigest,
  writeCapabilityText,
} from "../../../platform/index.js";
import type { PluginStore } from "../store.js";

const assignment = /(?:^|\s)(?:password|api[_-]?key|access[_-]?token)\s*[:=]\s*\S+/i;
const privateKey = /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/i;
function checkCredentials(settings: string, keys: string) {
  if (assignment.test(settings) || privateKey.test(keys))
    throw new Error("Remove credentials before sharing this file.");
}
export const readable = (text: string) => checkCredentials(text, text);

/** Validate the whole file before exposing even one page or search excerpt. */
export function supportingText(
  root: string,
  name: string,
  page = 0,
  query?: { pattern: RegExp; length: number },
) {
  let text = "";
  let matched = false;
  let excerpt: string | undefined;
  let tail = "";
  let settingsTail = "";
  let keyTail = "";
  const info = scanCapabilityText(root, name, (chunk, index) => {
    const settings = settingsTail + chunk;
    const keys = keyTail + chunk;
    checkCredentials(settings, keys);

    // An assignment can span arbitrary whitespace. After compression its
    // incomplete prefix fits in 64 characters. A cut inside an identifier
    // must never count as the beginning of the file.
    const compact = settings.replace(/\s{2,}/g, " ");
    settingsTail = compact.length > 64 ? "#" + compact.slice(-64) : compact;

    // Key labels allow spaces but not newlines. Preserve their raw suffix,
    // shortening only the interior of an unbounded, unfinished label.
    const marker = /-----BEGIN [A-Z0-9 ]*-{0,4}$/i.exec(keys);
    keyTail =
      marker && marker[0].length > 64 ? "-----BEGIN X" + marker[0].slice(-40) : keys.slice(-64);
    if (page === index) text = chunk;
    if (query && !matched) {
      const window = tail + chunk;
      const match = query.pattern.exec(window);
      if (match) {
        matched = true;
        const start = Math.max(0, match.index - 60);
        const end = match.index + match[0].length + 60;
        // Avoid splitting a surrogate pair at either edge of the preview.
        excerpt = window.slice(start, end).replace(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/g, "");
      }
      tail = window.slice(-query.length - 60);
    }
  });
  if (!info) return null;
  if (page >= info.pages) throw new Error("This page no longer exists. Reopen the file.");
  const { digest, modified, pages } = info;
  return {
    file: { text, digest, modified, ...(page + 1 < pages ? { nextPage: page + 1 } : {}) },
    matched,
    excerpt,
  };
}
const CAPABILITY_FOLDER_FORMAT = 2;
/** The folder is stable across retitles. Only the host creates directory names. */
function label(name: string) {
  return (
    name
      .normalize("NFC")
      .replace(/[^\p{L}\p{N} _.-]/gu, " ")
      .trim()
      .slice(0, 60) || "Untitled"
  );
}
function projectDirectory(store: PluginStore, project: string, create = false) {
  const root = store.capabilityRoot;
  if (!root) throw new Error("Connect a local database to use capability files.");
  const inside = relative(resolve(project), root);
  if (!isAbsolute(inside) && inside !== ".." && !inside.startsWith(".." + sep))
    throw new Error("Choose a database outside the project for capability files.");
  if (create) ensureCapabilityRoot(root);
  return capabilityDirectory(
    root,
    label(basename(project)) + " " + textDigest(project).slice(0, 16),
    create,
  );
}
// A savepoint also works inside an existing plugin transaction. Files created
// before an interrupted migration are reused only if their bytes still match.
function migrateFolder(store: PluginStore, project: string, id: string, root?: string) {
  store.exec("SAVEPOINT attach_context");
  try {
    const saved = store.get(
      "SELECT id,title,revision,content,created_at AS createdAt,updated_at AS updatedAt FROM code60_specs WHERE project_path=? AND id=?",
      project,
      id,
    );
    if (!saved) throw new Error("This capability is unavailable in this project.");
    const { content, ...fields } = saved;
    const data = JSON.parse(String(content));
    if (root) {
      for (const item of data.context ?? []) {
        specContextItemSchema.parse(item);
        attach(root, item, true);
      }
      store.run(
        "UPDATE code60_capabilities SET layout=? WHERE project_path=? AND id=?",
        CAPABILITY_FOLDER_FORMAT,
        project,
        id,
      );
    } else {
      // Full legacy records contain the documents. A missing folder for a
      // metadata-only record must never be replaced with empty documents.
      const spec = specSchema.parse({ ...data, ...fields });
      createDocuments(store, project, spec, true);
      data.context = spec.context;
    }
    store.run(
      "UPDATE code60_specs SET content=? WHERE project_path=? AND id=?",
      JSON.stringify(data),
      project,
      id,
    );
  } catch (error) {
    store.exec("ROLLBACK TO attach_context");
    throw error;
  } finally {
    store.exec("RELEASE attach_context");
  }
}

export function folderFor(store: PluginStore, project: string, id: string) {
  const lookup = () =>
    store.get(
      "SELECT folder,layout FROM code60_capabilities WHERE project_path=? AND id=? AND EXISTS(SELECT 1 FROM code60_specs WHERE id=code60_capabilities.id AND project_path=code60_capabilities.project_path)",
      project,
      id,
    );
  let row = lookup();
  if (!row && store.capabilityRoot) {
    migrateFolder(store, project, id);
    row = lookup();
  }
  if (!row) throw new Error("This capability is unavailable in this project.");
  if (row.layout !== 1 && row.layout !== CAPABILITY_FOLDER_FORMAT)
    throw new Error("Unsupported capability folder format.");
  const folder = safeFilePart(String(row.folder));
  if (!folder.endsWith(" " + id)) throw new Error("Invalid capability folder.");
  const root = capabilityDirectory(projectDirectory(store, project), folder);
  if (row.layout === 1) migrateFolder(store, project, id, root);
  return root;
}

const bodyOf = (item: SpecContextItem) => (item.kind === "link" ? item.url : item.text);

/** Keep the source basename, including punctuation and extension. The UUID
 * separates duplicates and prevents a source called intent.md replacing Intent.
 * Respect both the platform component limit and the capability path contract. */
function attachmentName(item: SpecContextItem) {
  const source =
    item.kind === "file"
      ? item.path.split(/[\\/]/).pop()
      : item.kind === "note"
        ? item.title + ".md"
        : (item.label ?? "Link") + ".txt";
  const name =
    Array.from(source || "File", (c) => (c.charCodeAt(0) < 32 || /[\\/:*?"<>|]/.test(c) ? "_" : c))
      .join("")
      .replace(/[. ]+$/, "") || "File";
  const prefix = item.id + " ";
  const extension = extname(name);
  const fits = (part: string) => part.length <= 220 && Buffer.byteLength(part) <= 255;
  if (fits(prefix + name)) return safeFilePart(prefix + name);
  const suffix = fits(prefix + "File" + extension) ? extension : "";
  let stem = "";
  for (const c of name.slice(0, name.length - suffix.length)) {
    if (!fits(prefix + stem + c + suffix)) break;
    stem += c;
  }
  return safeFilePart(prefix + (stem.replace(/[. ]+$/, "") || "File") + suffix);
}

// Pending copies belong only to this save. Never serialize a scratch path
// into a spec, a worker snapshot or the browser response.
const pendingCopies = new WeakMap<SpecContextItem, ReturnType<typeof stageCapabilityFile>>();
export function captureProjectFile(
  root: string,
  item: Extract<SpecContextItem, { kind: "file" }>,
  source: number,
  size: number,
  cleanup: DisposableStack,
) {
  const copy = stageCapabilityFile(root, source, size, cleanup);
  const file = supportingText(root, copy.name)?.file;
  if (!file) throw new Error("The project copy disappeared. Try again.");
  item.fileName ??= attachmentName(item);
  item.fileDigest = file.digest;
  pendingCopies.set(item, copy);
  if (!file.nextPage && file.text.length <= SPEC_LIMITS.contextItem) return file.text;
  item.fileOnly = true;
  return "";
}

function installPending(root: string, item: SpecContextItem, expected: string | null) {
  const copy = pendingCopies.get(item);
  if (!copy) return false;
  if (!item.fileName || !item.fileDigest) throw new Error("Missing project copy.");
  copy.install(root, item.fileName, expected, item.fileDigest);
  pendingCopies.delete(item);
  return true;
}

function attach(root: string, item: SpecContextItem, migrating = false) {
  if (installPending(root, item, null)) return;
  const name = attachmentName(item);
  const body = bodyOf(item);
  readable(body);
  // A migration interrupted before the database commit can safely resume.
  if (!migrating || readCapabilityText(root, name)?.text !== body)
    writeCapabilityText(root, name, body, null);
  item.fileName = name;
  item.fileDigest = textDigest(body);
}

/** Project full file bodies into a bounded inline view only after reading or
 * saving them. Keep each reference, including when an earlier body grew. */
export function inlineContext(items: SpecContextItem[]): SpecContextItem[] {
  let remaining: number = SPEC_LIMITS.contextTotal;
  return items.map((item) => {
    if (item.kind === "link" || item.fileOnly) return item;
    if (item.text.length > Math.min(remaining, SPEC_LIMITS.contextItem)) {
      if (!item.fileName || !item.fileDigest)
        throw new Error("Save the attachment before omitting its text.");
      return { ...item, text: "", fileOnly: true };
    }
    remaining -= item.text.length;
    return item;
  });
}

export function currentContext(store: PluginStore, project: string, id: string) {
  const root = folderFor(store, project, id);
  const row = store.get(
    "SELECT content FROM code60_specs WHERE project_path=? AND id=?",
    project,
    id,
  );
  const items: SpecContextItem[] = [];
  for (const raw of JSON.parse(String(row?.content)).context ?? []) {
    const item = specContextItemSchema.parse(raw);
    if (!item.fileName) continue;
    try {
      const file = supportingText(root, item.fileName)?.file;
      if (!file) continue;
      item.fileDigest = file.digest;
      // Recompute the projection on each read. A previous overflow must not
      // hide this file or prevent it returning inline after it shrinks.
      delete item.fileOnly;
      if (file.nextPage) {
        item.fileOnly = true;
        if (item.kind === "link") item.url = "";
        else item.text = "";
      } else if (item.kind === "link") {
        item.url = file.text.trim();
        if (!specContextItemSchema.safeParse(item).success) {
          item.url = "";
          item.fileOnly = true;
        }
      } else item.text = file.text;
      items.push(item);
    } catch {
      // Never substitute the cached body for missing, linked or unsafe files.
    }
  }
  return inlineContext(items);
}

export function saveAttachment(root: string, before: SpecContextItem[], after: SpecContextItem[]) {
  for (const item of after) {
    const old = before.find((previous) => previous.id === item.id);
    if (!old) attach(root, item);
    else if (old.fileDigest && installPending(root, item, old.fileDigest)) continue;
    else if (old.fileName && (bodyOf(old) !== bodyOf(item) || (old.fileOnly && !item.fileOnly))) {
      readable(bodyOf(item));
      if (!old.fileDigest) throw new Error("Reopen this attachment before saving.");
      writeCapabilityText(root, old.fileName, bodyOf(item), old.fileDigest);
      item.fileDigest = textDigest(bodyOf(item));
    }
  }
}

const documentName = (step: SpecStep) => step + ".md";
function render(spec: Spec, step: SpecStep): string | null {
  if (spec.steps[step].status === "empty") return null;
  switch (step) {
    case "intent":
      return spec.intent;
    case "requirements":
      return renderRequirements(spec.requirements);
    case "design":
      return spec.design
        ? [
            spec.design.summary,
            ...spec.design.sections.map((s) => "## " + s.title + "\n\n" + s.body),
          ].join("\n\n")
        : null;
    case "plan":
      return (
        spec.plan?.stages
          .flatMap((s) => s.tasks.map((t) => "## " + t.title + "\n\n" + t.details))
          .join("\n\n") ?? null
      );
  }
}
// Keep structured boundaries with the digest they describe. The body itself
// lives only in requirements.md until an approval captures the outcome.
type Hashes = Record<SpecStep, string | null> & {
  structure?: (Omit<SpecRequirement, "text"> & { start: number; end: number })[];
};

function rememberStructure(hashes: Hashes, spec: Spec) {
  const markdown = renderRequirements(spec.requirements);
  if (hashes.requirements === textDigest(markdown)) {
    let offset = 0;
    hashes.structure = spec.requirements.map((item) => {
      const { text, ...fields } = item;
      const end = offset + renderRequirements([item]).length;
      offset = end + "\n\n".length;
      return { ...fields, start: end - text.length, end };
    });
  } else delete hashes.structure;
}

function loadRequirements(text: string, structure: Hashes["structure"]) {
  if (!structure) return projectRequirements(text);
  const items = structure.map(({ start, end, ...fields }) => ({
    ...fields,
    text: text.slice(start, end),
  }));
  if (renderRequirements(items) !== text)
    throw new Error("The saved requirement boundaries do not match requirements.md.");
  return items;
}

function hashes(root: string): Hashes {
  return Object.fromEntries(
    SPEC_STEPS.map((step) => [step, readCapabilityText(root, documentName(step))?.digest ?? null]),
  ) as Record<SpecStep, string | null>;
}

export function createDocuments(
  store: PluginStore,
  project: string,
  spec: Spec,
  migrating = false,
) {
  if (!store.capabilityRoot) return;
  const folder = label(spec.title) + " " + spec.id;
  const root = capabilityDirectory(projectDirectory(store, project, true), folder, true);
  for (const item of spec.context) attach(root, item, migrating);
  spec.context = inlineContext(spec.context);
  for (const step of SPEC_STEPS) {
    const markdown =
      step === "requirements"
        ? spec.requirementsMarkdown
        : step === "design"
          ? spec.designMarkdown
          : step === "plan"
            ? spec.planMarkdown
            : undefined;
    const text = markdown ?? render(spec, step);
    if (migrating) {
      const existing = readCapabilityText(root, documentName(step));
      if (existing) {
        if (existing.text !== text)
          throw new Error(
            "An existing capability document differs from the saved spec. Review the folder before retrying.",
          );
        continue;
      }
    }
    if (text !== null) {
      readable(text);
      writeCapabilityText(root, documentName(step), text, null);
    }
  }
  const digests = hashes(root);
  rememberStructure(digests, spec);
  store.run(
    "INSERT INTO code60_capabilities(project_path,id,folder,layout,hashes) VALUES(?,?,?,?,?)",
    project,
    spec.id,
    folder,
    CAPABILITY_FOLDER_FORMAT,
    JSON.stringify(digests),
  );
}

/** Read actual files on every detail read. Only changed digests can reopen a draft. */
export function readDocuments(store: PluginStore, project: string, spec: Spec) {
  const row = store.get(
    "SELECT hashes FROM code60_capabilities WHERE project_path=? AND id=?",
    project,
    spec.id,
  );
  if (!row) return;
  const previous = JSON.parse(String(row.hashes)) as Hashes;
  const root = folderFor(store, project, spec.id);
  let changed = false;
  for (const step of SPEC_STEPS) {
    const file = readCapabilityText(root, documentName(step));
    const digest = file?.digest ?? null;
    const edited = digest !== previous[step];
    const text = file?.text ?? "";
    readable(text);
    if (edited) {
      changed = true;
      previous[step] = digest;
      spec.steps[step] = { status: text.trim() ? "draft" : "empty" };
    }
    switch (step) {
      case "intent":
        spec.intent = text;
        break;
      case "requirements":
        spec.requirementsMarkdown = file?.text;
        if (edited) delete previous.structure;
        spec.requirements = loadRequirements(text, previous.structure);
        break;
      case "design":
        spec.designMarkdown = file?.text;
        spec.design = text.trim()
          ? { summary: text.trim().slice(0, SPEC_LIMITS.designSummary), sections: [] }
          : null;
        break;
      case "plan":
        spec.plan = null;
        spec.planMarkdown = file?.text;
        break;
    }
  }
  return changed ? previous : undefined;
}

export function saveDocuments(store: PluginStore, project: string, before: Spec, spec: Spec) {
  const row = store.get(
    "SELECT hashes FROM code60_capabilities WHERE project_path=? AND id=?",
    project,
    spec.id,
  );
  if (!row) return;
  const previous = JSON.parse(String(row.hashes)) as Hashes;
  const root = folderFor(store, project, spec.id);
  if (readDocuments(store, project, before))
    throw new Error("The files changed. Review the current spec before saving.");
  const current = { ...previous };
  for (const step of SPEC_STEPS) {
    if (JSON.stringify(before[step]) === JSON.stringify(spec[step])) continue;
    const text = render(spec, step);
    if (text === null) continue;
    readable(text);
    if (step === "requirements") spec.requirementsMarkdown = text;
    if (step === "design") spec.designMarkdown = text;
    writeCapabilityText(root, documentName(step), text, previous[step]);
    current[step] = textDigest(text);
    if (step === "requirements") rememberStructure(current, spec);
  }
  return current;
}
export function recordDocuments(
  store: PluginStore,
  project: string,
  spec: Spec,
  digests: Hashes | undefined,
) {
  if (digests)
    store.run(
      "UPDATE code60_capabilities SET hashes=? WHERE project_path=? AND id=?",
      JSON.stringify(digests),
      project,
      spec.id,
    );
  if (specStepsApproved(spec.steps) && spec.steps.requirements.approvedRevision === spec.revision) {
    store.run(
      "INSERT INTO code60_approved_outcomes(project_path,id,revision,body) VALUES(?,?,?,?)",
      project,
      spec.id,
      spec.revision,
      JSON.stringify(spec),
    );
  }
}
