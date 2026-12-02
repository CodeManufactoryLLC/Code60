import type { WorkflowDraft } from "../bridge/index.js";

export type WorkflowTaskDraft = WorkflowDraft["tasks"][number];

export const emptyWorkflowTask = (): WorkflowTaskDraft => ({
  name: "",
  instructions: "",
  verify: "",
  checks: [],
});

const filled = (value: string) => value.trim().length > 0;

/** What a task still needs before it can run, as one sentence; null when it is complete. */
export function workflowTaskNeeds(task: WorkflowTaskDraft): string | null {
  const missing = [
    filled(task.name) ? "" : "a name",
    filled(task.instructions) ? "" : "instructions",
    filled(task.verify) ? "" : "verification criteria",
  ].filter(Boolean);
  if (!missing.length) return null;
  const last = missing.pop();
  return `Needs ${missing.length ? `${missing.join(", ")} and ${last}` : last}`;
}

/** "1 check command", "2 check commands", or "" when a task has none. */
export function workflowTaskChecksLabel(task: WorkflowTaskDraft) {
  const count = task.checks?.length ?? 0;
  return count ? `${count} check ${count === 1 ? "command" : "commands"}` : "";
}

/** Check commands as stored: one per non-blank line. */
export const workflowTaskChecks = (text: string) =>
  text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

/** The rows that start expanded: every task that still needs something. */
export function workflowTasksInitiallyOpen(
  tasks: readonly WorkflowTaskDraft[],
  keys: readonly string[],
) {
  const open = new Set<string>();
  tasks.forEach((task, index) => {
    const key = keys[index];
    if (key && workflowTaskNeeds(task)) open.add(key);
  });
  return open;
}

/** The separately edited parts of a task, with their dialog wording. */
export const workflowTaskFields = {
  name: { label: "Name", help: "A short name shown in the task list and the workflow player." },
  instructions: { label: "Implementation instructions", help: "What the agent should do." },
  verify: {
    label: "Verification criteria",
    help: "What a separate verifier must confirm before the task counts as done.",
  },
  checks: {
    label: "Check commands",
    help: "Optional shell commands that must succeed, one per line.",
  },
} as const;

export type WorkflowTaskField = keyof typeof workflowTaskFields;

/** The one field open in an editor dialog; `index` is null while naming a new task. */
export type WorkflowTaskEdit = {
  index: number | null;
  field: WorkflowTaskField;
  /** The text as typed; check commands keep their blank lines until saved. */
  text: string;
};

/** "New task", or "Task 2: Verification criteria". */
export const workflowTaskEditTitle = (editing: WorkflowTaskEdit) =>
  editing.index === null
    ? "New task"
    : `Task ${editing.index + 1}: ${workflowTaskFields[editing.field].label}`;

type Ref<T> = { current: T };
type ValueEvent = { target: { value: string } };
type KeyEvent = { key: string; metaKey: boolean; ctrlKey: boolean; preventDefault(): void };

/** What the task list's actions read and write; the editor supplies its state and setters. */
export interface WorkflowTaskListHost {
  tasks: readonly WorkflowTaskDraft[];
  /** One stable key per task, in task order. */
  keys: Ref<string[]>;
  open: ReadonlySet<string>;
  editing: WorkflowTaskEdit | null;
  setOpen(next: Set<string>): void;
  setEditing(next: WorkflowTaskEdit | null): void;
  onChange(next: WorkflowTaskDraft[]): void;
  newKey(): string;
}

export type WorkflowTaskListActions = ReturnType<typeof workflowTaskListActions>;
export type WorkflowTaskRowActions = ReturnType<WorkflowTaskListActions["row"]>;
export type WorkflowTaskEditorActions = WorkflowTaskListActions["editor"];

/** Every operator action in the task list, as plain functions over the host's current state. */
export function workflowTaskListActions(host: WorkflowTaskListHost) {
  const { tasks, keys, editing } = host;
  const swap = (index: number, other: number) => {
    const next = [...tasks];
    const a = next[index];
    const b = next[other];
    const keyA = keys.current[index];
    const keyB = keys.current[other];
    if (!a || !b || !keyA || !keyB) return;
    [next[index], next[other]] = [b, a];
    [keys.current[index], keys.current[other]] = [keyB, keyA];
    host.onChange(next);
  };
  const edit = (index: number, field: WorkflowTaskField) => () => {
    const task = tasks[index];
    if (!task) return;
    const text = field === "checks" ? (task.checks?.join("\n") ?? "") : task[field];
    host.setEditing({ index, field, text });
  };
  /** Apply the dialog's text to its one field, or append the newly named task and expand it. */
  const save = () => {
    if (!editing) return;
    const change =
      editing.field === "checks"
        ? { checks: workflowTaskChecks(editing.text) }
        : { [editing.field]: editing.text };
    if (editing.index === null) {
      const key = host.newKey();
      keys.current.push(key);
      host.setOpen(new Set([...host.open, key]));
      host.onChange([...tasks, { ...emptyWorkflowTask(), ...change }]);
    } else
      host.onChange(tasks.map((task, i) => (i === editing.index ? { ...task, ...change } : task)));
    host.setEditing(null);
  };
  return {
    /** Name a new task; it is added, expanded for its details, only when saved. */
    add: () => host.setEditing({ index: null, field: "name", text: "" }),
    expandAll: () => host.setOpen(new Set(keys.current)),
    collapseAll: () => host.setOpen(new Set()),
    row: (index: number) => ({
      toggle: () => {
        const key = keys.current[index];
        if (!key) return;
        const next = new Set(host.open);
        if (!next.delete(key)) next.add(key);
        host.setOpen(next);
      },
      editName: edit(index, "name"),
      editInstructions: edit(index, "instructions"),
      editVerify: edit(index, "verify"),
      editChecks: edit(index, "checks"),
      moveUp: () => swap(index, index - 1),
      moveDown: () => swap(index, index + 1),
      remove: () => {
        const [key] = keys.current.splice(index, 1);
        if (key && host.open.has(key))
          host.setOpen(new Set([...host.open].filter((entry) => entry !== key)));
        host.onChange(tasks.filter((_, i) => i !== index));
      },
    }),
    editor: {
      setText: (event: ValueEvent) => {
        if (editing) host.setEditing({ ...editing, text: event.target.value });
      },
      cancel: () => host.setEditing(null),
      save,
      /** Enter saves a name; Command or Control with Enter saves any field. */
      keyDown: (event: KeyEvent) => {
        if (event.key !== "Enter") return;
        if (!(event.metaKey || event.ctrlKey) && editing?.field !== "name") return;
        event.preventDefault();
        save();
      },
    },
  };
}
