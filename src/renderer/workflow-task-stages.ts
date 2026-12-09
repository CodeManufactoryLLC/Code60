import {
  isStagedWorkflow,
  WORKFLOW_LANES,
  WORKFLOW_STAGE_LIMITS,
  type WorkflowDraft,
} from "../bridge/index.js";

/**
 * Stages written by hand (KB-ARCH-017 section 2.1). Tasks in one stage run at the same time,
 * each in its own lane. Everything here is pure: the task editor supplies its state and applies
 * the results, so a list is always in stage order, with stages numbered from 1 without gaps.
 */
type Task = WorkflowDraft["tasks"][number];

/** Where a task sits; what the "Stage and lane" dialog edits. */
interface WorkflowTaskPlace {
  stage: number;
  lane: string;
  needs: string[];
}
/** The placement being edited in the dialog, and the task it belongs to. */
export type WorkflowTaskPlacing = WorkflowTaskPlace & { index: number };

const unplaced = ({ id: _id, stage: _stage, lane: _lane, needs: _needs, ...rest }: Task): Task =>
  rest;

/** The tasks without stages: they run one after another, in list order. */
export const unstagedWorkflowTasks = (tasks: readonly Task[]): Task[] => tasks.map(unplaced);

/**
 * The tasks placed for the first time: one stage each, in order, so they run exactly as before
 * until a person moves one. More tasks than stages share stages evenly, neighbours together.
 */
export function stagedWorkflowTasks(tasks: readonly Task[]): Task[] {
  const size = Math.max(1, Math.ceil(tasks.length / WORKFLOW_STAGE_LIMITS.stages));
  return tasks.map((task, index) => ({
    ...unplaced(task),
    id: `T${index + 1}`,
    stage: Math.floor(index / size) + 1,
    lane: WORKFLOW_LANES[index % size] as string,
    needs: [],
  }));
}

/** An id no task has yet: T1, T2 and so on. */
function freeTaskId(tasks: readonly Task[]): string {
  const used = new Set(tasks.map((task) => task.id));
  let number = tasks.length + 1;
  while (used.has(`T${number}`)) number++;
  return `T${number}`;
}

/** The lanes of a stage that other tasks hold, each with the number of the task that holds it. */
function takenLanes(tasks: readonly Task[], stage: number, except: number): Map<string, number> {
  const taken = new Map<string, number>();
  tasks.forEach((task, index) => {
    if (index !== except && task.stage === stage && task.lane && !taken.has(task.lane))
      taken.set(task.lane, index + 1);
  });
  return taken;
}

/** The first lane of a stage no other task holds; undefined when the stage is full. */
const freeLane = (tasks: readonly Task[], stage: number, except: number): string | undefined => {
  const taken = takenLanes(tasks, stage, except);
  return WORKFLOW_LANES.find((lane) => !taken.has(lane));
};

const lastStage = (tasks: readonly Task[]): number =>
  tasks.reduce((highest, task) => Math.max(highest, task.stage ?? 0), 0);

/** Stage order, with stages numbered from 1 without gaps; `keys` move with their tasks. */
function inStageOrder(
  tasks: readonly Task[],
  keys: readonly string[],
): { tasks: Task[]; keys: string[] } {
  const order = tasks
    .map((_, index) => index)
    .sort((a, b) => (tasks[a]?.stage ?? 0) - (tasks[b]?.stage ?? 0) || a - b);
  const numbers = new Map<number | undefined, number>();
  for (const index of order) {
    const stage = tasks[index]?.stage;
    if (!numbers.has(stage)) numbers.set(stage, numbers.size + 1);
  }
  return {
    tasks: order.map((index) => {
      const task = tasks[index] as Task;
      return { ...task, stage: numbers.get(task.stage) as number };
    }),
    keys: order.map((index) => keys[index] as string),
  };
}

/** A new task at the end of the list: in a stage of its own while one is left, else the last. */
export function withAddedWorkflowTask(tasks: readonly Task[], task: Task): Task[] {
  if (!isStagedWorkflow(tasks)) return [...tasks, task];
  const last = lastStage(tasks);
  const stage = last < WORKFLOW_STAGE_LIMITS.stages ? last + 1 : last;
  return [
    ...tasks,
    {
      ...task,
      id: freeTaskId(tasks),
      stage,
      lane: freeLane(tasks, stage, -1) ?? `Lane ${tasks.length + 1}`,
      needs: [],
    },
  ];
}

/** The list without one task. No other task needs it any longer, and no stage is left empty. */
export function withoutWorkflowTask(
  tasks: readonly Task[],
  keys: readonly string[],
  index: number,
): { tasks: Task[]; keys: string[] } {
  const removed = tasks[index]?.id;
  const rest = tasks.filter((_, at) => at !== index);
  const restKeys = keys.filter((_, at) => at !== index);
  if (!isStagedWorkflow(rest)) return { tasks: rest, keys: restKeys };
  return inStageOrder(
    rest.map((task) =>
      removed && task.needs?.includes(removed)
        ? { ...task, needs: task.needs.filter((need) => need !== removed) }
        : task,
    ),
    restKeys,
  );
}

/** The list after a task moves to a stage and a lane; it stays in stage order. */
export function placeWorkflowTask(
  tasks: readonly Task[],
  keys: readonly string[],
  { index, stage, lane, needs }: WorkflowTaskPlacing,
): { tasks: Task[]; keys: string[] } {
  return inStageOrder(
    tasks.map((task, at) => (at === index ? { ...task, stage, lane, needs } : task)),
    keys,
  );
}

/** What the dialog starts from for one task. */
export function workflowTaskPlacing(tasks: readonly Task[], index: number): WorkflowTaskPlacing {
  const task = tasks[index];
  return {
    index,
    stage: task?.stage ?? 1,
    lane: task?.lane ?? (WORKFLOW_LANES[0] as string),
    needs: [...(task?.needs ?? [])],
  };
}

/** The dialog after another stage is chosen: the lane is kept when it is free there. */
export function withPlacingStage(
  tasks: readonly Task[],
  placing: WorkflowTaskPlacing,
  stage: number,
): WorkflowTaskPlacing {
  const taken = takenLanes(tasks, stage, placing.index);
  const lane = taken.has(placing.lane)
    ? (freeLane(tasks, stage, placing.index) ?? placing.lane)
    : placing.lane;
  return { ...placing, stage, lane };
}

/** The dialog after an earlier task is ticked or cleared. */
export const withPlacingNeed = (
  placing: WorkflowTaskPlacing,
  id: string,
  needed: boolean,
): WorkflowTaskPlacing => ({
  ...placing,
  needs: needed
    ? [...placing.needs.filter((need) => need !== id), id]
    : placing.needs.filter((need) => need !== id),
});

const taskLabel = (task: Task | undefined, index: number): string =>
  `${index + 1}. ${task?.name.trim() || "Untitled task"}`;

/** What the "Stage and lane" dialog offers for the placement being edited. */
export function workflowPlacingChoices(tasks: readonly Task[], placing: WorkflowTaskPlacing) {
  const last = lastStage(tasks);
  const alone = !tasks.some((task, index) => index !== placing.index && task.stage === last);
  // A task alone in the last stage is already in a stage of its own: one more would stay empty.
  const offerNew =
    last < WORKFLOW_STAGE_LIMITS.stages && !(alone && tasks[placing.index]?.stage === last);
  const stages = Array.from({ length: last + (offerNew ? 1 : 0) }, (_, at) => {
    const stage = at + 1;
    const full = stage !== placing.stage && freeLane(tasks, stage, placing.index) === undefined;
    return {
      value: stage,
      label: stage > last ? `Stage ${stage} (new)` : `Stage ${stage}${full ? " (full)" : ""}`,
      disabled: full,
    };
  });
  const taken = takenLanes(tasks, placing.stage, placing.index);
  const names = WORKFLOW_LANES.includes(placing.lane)
    ? WORKFLOW_LANES
    : [...WORKFLOW_LANES, placing.lane];
  const lanes = names.map((lane) => {
    const holder = taken.get(lane);
    return {
      value: lane,
      label: holder ? `${lane} (task ${holder})` : lane,
      disabled: holder !== undefined && lane !== placing.lane,
    };
  });
  const needs = tasks.flatMap((task, index) => {
    if (index === placing.index || !task.id) return [];
    const earlier = (task.stage ?? 0) < placing.stage;
    const checked = placing.needs.includes(task.id);
    if (!earlier && !checked) return [];
    return [
      {
        id: task.id,
        label: taskLabel(task, index),
        checked,
        problem: earlier
          ? null
          : `In ${task.stage === placing.stage ? "the same stage" : "a later stage"}. Clear it, or move this task to a later stage.`,
      },
    ];
  });
  return { stages, lanes, needs };
}

/** "1. Validate signup input, 2. Validate login input" for the tasks a task needs; "None" for none. */
export function workflowTaskNeededNames(tasks: readonly Task[], task: Task): string {
  const names = (task.needs ?? []).map((need) => {
    const index = tasks.findIndex((other) => other.id === need);
    return index < 0 ? need : taskLabel(tasks[index], index);
  });
  return names.length ? names.join(", ") : "None";
}

/**
 * What is wrong with where each task sits, in plain words, one entry per task (null for none).
 * These are the problems `workflowStageProblems` refuses a plan for, said next to their cause.
 */
export function workflowTaskStageProblems(tasks: readonly Task[]): (string | null)[] {
  if (!isStagedWorkflow(tasks)) return tasks.map(() => null);
  return tasks.map((task, index) => {
    if (task.stage === undefined || !task.id || !task.lane)
      return "Has no stage and lane yet. Choose them under Stage and lane.";
    const problems: string[] = [];
    const twin = tasks.findIndex((other, at) => at < index && other.id === task.id);
    if (twin >= 0)
      problems.push(
        `Has the same id as task ${twin + 1}. Turn Run tasks in stages off and on again.`,
      );
    const holder = tasks.findIndex(
      (other, at) => at < index && other.stage === task.stage && other.lane === task.lane,
    );
    if (holder >= 0)
      problems.push(
        `Task ${holder + 1} already uses ${task.lane} in this stage. Choose another lane.`,
      );
    for (const need of task.needs ?? []) {
      const at = tasks.findIndex((other) => other.id === need);
      const stage = tasks[at]?.stage;
      if (at < 0) problems.push("Needs a task that is no longer in the list. Remove the need.");
      else if (stage === undefined || stage >= task.stage)
        problems.push(
          `Needs task ${at + 1}, which is in ${stage === task.stage ? "the same stage" : "a later stage"}. Move one of them, or remove the need.`,
        );
    }
    return problems.length ? problems.join(" ") : null;
  });
}

/** The tasks of each stage, in order, for the list's headings; one group for a plan without stages. */
export function workflowStageGroups(
  tasks: readonly Task[],
): { stage: number | null; note: string; indices: number[] }[] {
  if (!isStagedWorkflow(tasks))
    return [{ stage: null, note: "", indices: tasks.map((_, index) => index) }];
  const groups: { stage: number | null; note: string; indices: number[] }[] = [];
  tasks.forEach((task, index) => {
    const stage = task.stage ?? null;
    const group = groups.at(-1);
    if (group && group.stage === stage) group.indices.push(index);
    else groups.push({ stage, note: "", indices: [index] });
  });
  for (const group of groups) {
    const count =
      group.indices.length === 1 ? "1 task" : `${group.indices.length} tasks at the same time`;
    group.note =
      group.stage !== null && group.stage > 1 ? `${count}, after stage ${group.stage - 1}` : count;
  }
  return groups;
}

/** "2 stages, 4 tasks" for the Start page; null for a plan without stages. */
export function workflowStagesLabel(tasks: readonly Task[]): string | null {
  if (!isStagedWorkflow(tasks)) return null;
  const stages = new Set(tasks.map((task) => task.stage)).size;
  const count = (number: number, unit: string) => `${number} ${unit}${number === 1 ? "" : "s"}`;
  return `${count(stages, "stage")}, ${count(tasks.length, "task")}`;
}

/** Where each task sat when stages were turned off, by the task's key. */
export type WorkflowStagesMemory = ReadonlyMap<
  string,
  Pick<Task, "id" | "stage" | "lane" | "needs">
>;

export const rememberedWorkflowStages = (
  tasks: readonly Task[],
  keys: readonly string[],
): WorkflowStagesMemory =>
  new Map(
    tasks.map(({ id, stage, lane, needs }, index) => [
      keys[index] as string,
      { id, stage, lane, needs },
    ]),
  );

/**
 * The tasks with the stages they had before stages were turned off, when every task still has
 * one and nothing is wrong with the result; otherwise each task in a stage of its own.
 */
export function restagedWorkflowTasks(
  tasks: readonly Task[],
  keys: readonly string[],
  memory: WorkflowStagesMemory | null,
): { tasks: Task[]; keys: string[] } {
  const fresh = { tasks: stagedWorkflowTasks(tasks), keys: [...keys] };
  if (!memory || !tasks.length || keys.some((key) => memory.get(key)?.stage === undefined))
    return fresh;
  const placed = tasks.map((task, index) => ({
    ...unplaced(task),
    ...memory.get(keys[index] as string),
  }));
  const ids = new Set(placed.map((task) => task.id));
  const restored = inStageOrder(
    placed.map((task) => ({ ...task, needs: (task.needs ?? []).filter((need) => ids.has(need)) })),
    keys,
  );
  return workflowTaskStageProblems(restored.tasks).some(Boolean) ? fresh : restored;
}
