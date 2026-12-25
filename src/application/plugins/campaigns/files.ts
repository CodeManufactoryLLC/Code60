import { randomBytes } from "node:crypto";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import {
  CAMPAIGN_LIMITS,
  CAMPAIGN_TASK_FORMAT,
  type CampaignSummary,
  type CampaignTask,
  type CampaignTaskChanges,
  type CampaignTaskFile,
  type CampaignTaskOwner,
  campaignTaskFileSchema,
  isFinishedTask,
  parseValue,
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
import type { CampaignRecord } from "./store.js";

const label = (name: string) =>
  name
    .normalize("NFC")
    .replace(/[^\p{L}\p{N} _-]/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 60)
    .trim() || "Untitled";

export const campaignFolderName = (title: string, id: string) =>
  `${label(title)} ${id.slice(0, 8)}`;

/** The campaign's folder: beside the database and never inside the project. */
export function campaignFolder(
  store: PluginStore,
  record: Pick<CampaignRecord, "project" | "folder">,
  create = false,
): string {
  if (!store.capabilityRoot) throw new Error("Connect a local database to use campaigns.");
  const root = join(dirname(store.capabilityRoot), "Campaigns");
  const inside = relative(resolve(record.project), root);
  if (!isAbsolute(inside) && inside !== ".." && !inside.startsWith(`..${sep}`))
    throw new Error("Choose a database outside the project to use campaigns.");
  if (create) ensureCapabilityRoot(root);
  const project = `${label(basename(record.project))} ${textDigest(record.project).slice(0, 16)}`;
  return present("This campaign's folder is missing.", () =>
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
  if (typeof format === "number" && format > CAMPAIGN_TASK_FORMAT)
    throw new Error("This task was saved by a newer version of Code60.");
  const task = parseValue(campaignTaskFileSchema, value);
  if (task.id !== id) throw new Error(`The id in this task file must be ${id}, its folder's name.`);
  return { task, digest: file.digest, modified: file.modified };
}

export function readTask(root: string, id: string): CampaignTask {
  const missing = "This task no longer exists.";
  const file = present(missing, () => readCapabilityText(root, taskPath(id)));
  if (!file) throw new Error(missing);
  return parseTask(id, file);
}

/** Every task in the folder. One unreadable file is reported and never hides the others. */
export function listTasks(root: string): Pick<CampaignSummary, "tasks" | "unreadable"> {
  const tasks: CampaignTask[] = [];
  const unreadable: CampaignSummary["unreadable"] = [];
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
    .slice(0, CAMPAIGN_LIMITS.tasks)) {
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

const serialize = (task: CampaignTaskFile) => `${JSON.stringify(task, null, 2)}\n`;

/** Applies changes and keeps every field Code60 does not know, in the task and in its steps. */
function changed(task: CampaignTaskFile, changes: CampaignTaskChanges): CampaignTaskFile {
  const next: CampaignTaskFile = { ...task };
  if (changes.title !== undefined) next.title = changes.title;
  if (changes.status !== undefined) next.status = changes.status;
  // A finished task needs nobody responsible for it any more.
  if (isFinishedTask(next.status)) delete next.owner;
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
  return parseValue(campaignTaskFileSchema, next);
}

export function createTask(
  root: string,
  changes: CampaignTaskChanges & { title: string },
  project: string,
  onRollback?: PluginStore["onRollback"],
): CampaignTask {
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
    { format: CAMPAIGN_TASK_FORMAT, id, title: changes.title, status: "open", project },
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
  change: (task: CampaignTaskFile) => CampaignTaskFile,
): CampaignTask {
  const before = readTask(root, id);
  if (before.digest !== expected)
    throw new Error("This task changed. Read it again and apply your change to that version.");
  writeCapabilityText(root, taskPath(id), serialize(change(before.task)), expected);
  return readTask(root, id);
}

export const applyChanges = (changes: CampaignTaskChanges) => (task: CampaignTaskFile) =>
  changed(task, changes);

/**
 * The notes with `line` added. When they would pass the limit the oldest notes go, whole ones
 * first, so the new line always leaves a trace.
 */
function withNote(notes: string | undefined, line: string): string {
  const added = line.slice(0, CAMPAIGN_LIMITS.notes);
  let kept = notes ?? "";
  const room = CAMPAIGN_LIMITS.notes - added.length - 2;
  if (kept.length > room) {
    const from = kept.length - Math.max(room, 0);
    const whole = kept.indexOf("\n\n", from);
    kept = room <= 0 ? "" : whole === -1 ? kept.slice(from) : kept.slice(whole + 2);
  }
  return kept ? `${kept}\n\n${added}` : added;
}

/** Appends `line` to the notes, trimming the oldest notes when they would pass the limit. */
export const addNote =
  (line: string) =>
  (task: CampaignTaskFile): CampaignTaskFile =>
    changed(task, { notes: withNote(task.notes, line) });

/** Sets or clears the owner, and notes why when `note` is given. */
export const setOwner =
  (owner: CampaignTaskOwner | undefined, note?: string) =>
  (task: CampaignTaskFile): CampaignTaskFile => {
    const { owner: _previous, ...rest } = task;
    const notes = note === undefined ? task.notes : withNote(task.notes, note);
    return parseValue(campaignTaskFileSchema, {
      ...rest,
      ...(notes === undefined ? {} : { notes }),
      ...(owner ? { owner } : {}),
    });
  };

/** Fills or clears the boxes of the steps with these numbers, counted from 1. */
export const markSteps =
  (numbers: readonly number[], done: boolean) =>
  (task: CampaignTaskFile): CampaignTaskFile => {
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
