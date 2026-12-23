import { randomBytes } from "node:crypto";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import {
  parseValue,
  WORKSTREAM_LIMITS,
  WORKSTREAM_TASK_FORMAT,
  type WorkstreamSummary,
  type WorkstreamTask,
  type WorkstreamTaskChanges,
  type WorkstreamTaskFile,
  workstreamTaskFileSchema,
} from "../../../bridge/index.js";
import {
  capabilityDirectory,
  diagnosticMessage,
  ensureCapabilityRoot,
  listCapabilityFiles,
  readCapabilityText,
  textDigest,
  writeCapabilityText,
} from "../../../platform/index.js";
import type { PluginStore } from "../store.js";
import type { WorkstreamRecord } from "./store.js";

const label = (name: string) =>
  name
    .normalize("NFC")
    .replace(/[^\p{L}\p{N} _-]/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 60)
    .trim() || "Untitled";

export const workstreamFolderName = (title: string, id: string) =>
  `${label(title)} ${id.slice(0, 8)}`;

/** The workstream's folder: beside the database and never inside the project. */
export function workstreamFolder(
  store: PluginStore,
  record: Pick<WorkstreamRecord, "project" | "folder">,
  create = false,
): string {
  if (!store.capabilityRoot) throw new Error("Connect a local database to use workstreams.");
  const root = join(dirname(store.capabilityRoot), "Workstreams");
  const inside = relative(resolve(record.project), root);
  if (!isAbsolute(inside) && inside !== ".." && !inside.startsWith(`..${sep}`))
    throw new Error("Choose a database outside the project to use workstreams.");
  if (create) ensureCapabilityRoot(root);
  const project = `${label(basename(record.project))} ${textDigest(record.project).slice(0, 16)}`;
  return present("This workstream's folder is missing.", () =>
    capabilityDirectory(root, `${project}/${record.folder}`, create, store.onRollback),
  );
}

/** The text of a file Code60 uses as a prompt; undefined when it is missing or cannot be read. */
export function promptFile(root: string | (() => string), path: string): string | undefined {
  try {
    return readCapabilityText(typeof root === "string" ? root : root(), path)?.text;
  } catch {
    // Without its folder, or with a file that is not plain text, the built-in prompt is used.
    return undefined;
  }
}

/** Runs a file operation; a missing folder is said in words, never as a private path. */
export function present<T>(missing: string, operation: () => T): T {
  try {
    return operation();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new Error(missing);
    throw error;
  }
}

export const TASK_FILE = /^tasks\/[^/]+\/task\.json$/i;
export const taskPath = (id: string) => `tasks/${id}/task.json`;

function parseTask(id: string, file: { text: string; digest: string; modified: string }) {
  let value: unknown;
  try {
    value = JSON.parse(file.text);
  } catch {
    throw new Error("This task file is not valid JSON.");
  }
  const format = (value as { format?: unknown } | null)?.format;
  if (typeof format === "number" && format > WORKSTREAM_TASK_FORMAT)
    throw new Error("This task was saved by a newer version of Code60.");
  const task = parseValue(workstreamTaskFileSchema, value);
  if (task.id !== id) throw new Error(`The id in this task file must be ${id}, its folder's name.`);
  return { task, digest: file.digest, modified: file.modified };
}

export function readTask(root: string, id: string): WorkstreamTask {
  const missing = "This task no longer exists.";
  const file = present(missing, () => readCapabilityText(root, taskPath(id)));
  if (!file) throw new Error(missing);
  return parseTask(id, file);
}

/** Every task in the folder. One unreadable file is reported and never hides the others. */
export function listTasks(root: string): Pick<WorkstreamSummary, "tasks" | "unreadable"> {
  const tasks: WorkstreamTask[] = [];
  const unreadable: WorkstreamSummary["unreadable"] = [];
  let folders: ReturnType<typeof listCapabilityFiles>;
  try {
    folders = listCapabilityFiles(root, "tasks");
  } catch {
    // A person may remove the folder; the next task makes it again.
    return { tasks, unreadable };
  }
  for (const entry of folders
    .filter((folder) => folder.directory)
    .sort((a, b) => (a.path < b.path ? -1 : 1))
    .slice(0, WORKSTREAM_LIMITS.tasks)) {
    const id = basename(entry.path);
    try {
      const file = readCapabilityText(root, taskPath(id));
      if (file) tasks.push(parseTask(id, file));
    } catch (error) {
      unreadable.push({ id, problem: diagnosticMessage(error) });
    }
  }
  return { tasks, unreadable };
}

const serialize = (task: WorkstreamTaskFile) => `${JSON.stringify(task, null, 2)}\n`;

/** Applies changes and keeps every field Code60 does not know, in the task and in its steps. */
function changed(task: WorkstreamTaskFile, changes: WorkstreamTaskChanges): WorkstreamTaskFile {
  const next: WorkstreamTaskFile = { ...task };
  if (changes.title !== undefined) next.title = changes.title;
  if (changes.status !== undefined) next.status = changes.status;
  if (changes.notes !== undefined) next.notes = changes.notes;
  if (changes.files !== undefined)
    next.files = changes.files.map(
      (file) => task.files?.find((entry) => entry.path === file.path) ?? file,
    );
  if (changes.steps !== undefined)
    next.steps = changes.steps.map((step) => ({
      ...task.steps?.find((entry) => entry.text === step.text),
      ...step,
    }));
  return parseValue(workstreamTaskFileSchema, next);
}

export function createTask(
  root: string,
  changes: WorkstreamTaskChanges & { title: string },
  project: string,
  onRollback?: PluginStore["onRollback"],
): WorkstreamTask {
  const slug =
    changes.title
      .normalize("NFKD")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40)
      .replace(/-+$/, "") || "task";
  const id = `${slug}-${randomBytes(3).toString("hex")}`;
  const task = changed(
    { format: WORKSTREAM_TASK_FORMAT, id, title: changes.title, status: "open", project },
    changes,
  );
  capabilityDirectory(root, `tasks/${id}`, true, onRollback);
  writeCapabilityText(root, taskPath(id), serialize(task), null, onRollback);
  return readTask(root, id);
}

/** Refused when the file is not the version `expected` names, so no edit is ever lost. */
export function updateTask(
  root: string,
  id: string,
  expected: string,
  change: (task: WorkstreamTaskFile) => WorkstreamTaskFile,
): WorkstreamTask {
  const before = readTask(root, id);
  if (before.digest !== expected)
    throw new Error("This task changed. Read it again and apply your change to that version.");
  writeCapabilityText(root, taskPath(id), serialize(change(before.task)), expected);
  return readTask(root, id);
}

export const applyChanges = (changes: WorkstreamTaskChanges) => (task: WorkstreamTaskFile) =>
  changed(task, changes);

/** Fills or clears the boxes of the steps with these numbers, counted from 1. */
export const markSteps =
  (numbers: readonly number[], done: boolean) =>
  (task: WorkstreamTaskFile): WorkstreamTaskFile => {
    const steps = task.steps ?? [];
    const missing = numbers.find((number) => number > steps.length);
    if (missing !== undefined)
      throw new Error(
        steps.length
          ? `This task has ${steps.length} steps, so it has no step ${missing}.`
          : "This task has no steps. Add them with update first.",
      );
    return {
      ...task,
      steps: steps.map((step, index) => (numbers.includes(index + 1) ? { ...step, done } : step)),
    };
  };
