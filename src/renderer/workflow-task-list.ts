import type { WorkflowDraft, WorkflowSnapshot } from "../bridge/index.js";
import {
  placeWorkflowTask,
  rememberedWorkflowStages,
  restagedWorkflowTasks,
  unstagedWorkflowTasks,
  type WorkflowStagesMemory,
  type WorkflowTaskPlacing,
  withAddedWorkflowTask,
  withoutWorkflowTask,
  withPlacingNeed,
  withPlacingStage,
  workflowTaskPlacing,
} from "./workflow-task-stages.js";

export type WorkflowTaskDraft = WorkflowDraft["tasks"][number];

/** "Stage 2, Lane A" for a task of a plan with stages; empty for other plans. */
export const workflowTaskPlace = (
  task: { stage?: number | undefined; lane?: string | undefined } | undefined,
): string =>
  task?.stage === undefined ? "" : `Stage ${task.stage}${task.lane ? `, ${task.lane}` : ""}`;

/** True while a task is being worked on or waits for an answer. */
export const workflowTaskIsCurrent = (state: string | undefined): boolean =>
  ["implementing", "verifying", "repairing", "needs_input", "pausing", "paused"].includes(
    state ?? "",
  );

type Decision = NonNullable<WorkflowSnapshot["decision"]>;
export type WorkflowOpenDecision = Decision & {
  task: string;
  /** Whether the task asks for permission, which only the person answers; absent when unknown. */
  kind?: "permission" | "question" | undefined;
};

/**
 * The permission requests' choices, as buttons only the person may press beside the chat: the
 * assistant cannot answer a permission request (`code60_answer_workflow` refuses one).
 */
export function workflowPermissionActions(
  decisions: readonly WorkflowOpenDecision[],
  enabled: boolean,
  answer: (questionId: string, optionId: string) => void,
) {
  return decisions.flatMap((decision) =>
    decision.kind === "permission"
      ? (decision.options ?? []).map((option) => ({
          id: `${decision.id}:${option.id}`,
          label: decision.task ? `${option.name} (${decision.task})` : option.name,
          disabled: !enabled,
          reason: decision.text,
          run: () => answer(decision.id, option.id),
        }))
      : [],
  );
}

/**
 * A question's text as the lines it shows: one per line of the text, the first led by the name of
 * the task that asked it unless the text already starts with that name.
 */
export function workflowQuestionLines(decision: { task: string; text: string }): string[] {
  const { task, text } = decision;
  return (task && !text.startsWith(task) ? `${task}: ${text}` : text).split("\n");
}

/**
 * Every question that waits for an answer, each with the name of the task that asked it when
 * more than one task could have. A workflow saved before questions were listed has one.
 */
export function workflowOpenDecisions(
  snapshot: Pick<WorkflowSnapshot, "decision" | "decisions"> | undefined,
  tasks: readonly { name: string }[],
): WorkflowOpenDecision[] {
  const listed = snapshot?.decisions;
  if (listed?.length)
    return listed.map(({ taskIndex, ...decision }) => ({
      ...decision,
      task: tasks.length > 1 ? (tasks[taskIndex]?.name ?? "") : "",
    }));
  return snapshot?.decision ? [{ ...snapshot.decision, task: "" }] : [];
}

/**
 * The run's limits as rows for the player's details: what is used of what is allowed, and how
 * much of that a person allowed after the plan's own limit was reached.
 */
export function workflowLimitRows(
  snapshot: Pick<WorkflowSnapshot, "limits"> | undefined,
  tasks: readonly { name: string }[],
): { label: string; value: string }[] {
  return (snapshot?.limits ?? []).map((limit) => {
    const units = (value: number) =>
      limit.kind === "time"
        ? `${value} minute${value === 1 ? "" : "s"}`
        : `${value} ${value === 1 ? "retry" : "retries"}`;
    const task = limit.taskIndex === undefined ? "" : (tasks[limit.taskIndex]?.name ?? "");
    return {
      label: limit.kind === "time" ? "Running time" : task ? `Retries: ${task}` : "Retries",
      value: `${limit.used} of ${units(limit.allowed)}${limit.added > 0 ? ` (${units(limit.added)} added)` : ""}`,
    };
  });
}

/**
 * What was done with the run's finished work, as rows for the player's details: one per step
 * after the build (push and pull request, review, repair, merge), with its latest note.
 */
export function workflowDeliveryRows(
  snapshot: Pick<WorkflowSnapshot, "delivery"> | undefined,
): { label: string; value: string }[] {
  return (snapshot?.delivery ?? []).map((step, index) => ({
    label: `After the build ${index + 1}: ${step.stage}`,
    value: step.note,
  }));
}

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
  /** The stage and lane open in their dialog, or null. */
  placing: WorkflowTaskPlacing | null;
  /** Where the tasks sat when stages were last turned off, so turning them on restores it. */
  memory: Ref<WorkflowStagesMemory | null>;
  setOpen(next: Set<string>): void;
  setEditing(next: WorkflowTaskEdit | null): void;
  setPlacing(next: WorkflowTaskPlacing | null): void;
  onChange(next: WorkflowTaskDraft[]): void;
  newKey(): string;
}

type WorkflowTaskListActions = ReturnType<typeof workflowTaskListActions>;
export type WorkflowTaskRowActions = ReturnType<WorkflowTaskListActions["row"]>;
export type WorkflowTaskEditorActions = WorkflowTaskListActions["editor"];
export type WorkflowTaskPlacementActions = WorkflowTaskListActions["placement"];

/** Every operator action in the task list, as plain functions over the host's current state. */
export function workflowTaskListActions(host: WorkflowTaskListHost) {
  const { tasks, keys, editing, placing } = host;
  /** Apply a change that may reorder the list: each task keeps its key. */
  const reordered = (next: { tasks: WorkflowTaskDraft[]; keys: string[] }) => {
    keys.current = next.keys;
    host.onChange(next.tasks);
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
      host.onChange(withAddedWorkflowTask(tasks, { ...emptyWorkflowTask(), ...change }));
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
      editPlace: () => host.setPlacing(workflowTaskPlacing(tasks, index)),
      remove: () => {
        const key = keys.current[index];
        if (key && host.open.has(key))
          host.setOpen(new Set([...host.open].filter((entry) => entry !== key)));
        reordered(withoutWorkflowTask(tasks, keys.current, index));
      },
    }),
    /** Turn stages on or off. Off remembers where each task sat; on puts it back when it can. */
    setStaged: (staged: boolean) => {
      if (staged) return reordered(restagedWorkflowTasks(tasks, keys.current, host.memory.current));
      host.memory.current = rememberedWorkflowStages(tasks, keys.current);
      host.onChange(unstagedWorkflowTasks(tasks));
    },
    placement: {
      setStage: (event: ValueEvent) => {
        if (placing) host.setPlacing(withPlacingStage(tasks, placing, Number(event.target.value)));
      },
      setLane: (event: ValueEvent) => {
        if (placing) host.setPlacing({ ...placing, lane: event.target.value });
      },
      setNeed: (id: string, needed: boolean) => {
        if (placing) host.setPlacing(withPlacingNeed(placing, id, needed));
      },
      cancel: () => host.setPlacing(null),
      /** Move the task; the list stays in stage order and the task keeps its open state. */
      save: () => {
        if (!placing) return;
        reordered(placeWorkflowTask(tasks, keys.current, placing));
        host.setPlacing(null);
      },
    },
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
