import { z } from "zod";

z.config({ jitless: true });

/** Limits of a staged plan (KB-ARCH-017 section 2.1). */
export const WORKFLOW_STAGE_LIMITS = { stages: 12, lane: 40, id: 32, needs: 20 } as const;
/** The lanes a person can choose: Lane A to Lane L, as in a spec's plan. */
export const WORKFLOW_LANES: readonly string[] = Array.from(
  { length: 12 },
  (_, index) => `Lane ${String.fromCharCode(65 + index)}`,
);
const taskId = z
  .string()
  .max(WORKFLOW_STAGE_LIMITS.id)
  .regex(/^[A-Za-z][A-Za-z0-9]*(?:[-.][A-Za-z0-9]+)*$/, "Use an id such as T3");
/**
 * Where a task sits in a staged plan. Tasks in one stage run at the same time, each in its own
 * lane; a task may need only tasks from earlier stages. A plan without stages runs its tasks
 * one after another.
 */
export const workflowTaskPlacementShape = {
  id: taskId.optional(),
  stage: z.number().int().min(1).max(WORKFLOW_STAGE_LIMITS.stages).optional(),
  lane: z.string().trim().min(1).max(WORKFLOW_STAGE_LIMITS.lane).optional(),
  needs: z.array(taskId).max(WORKFLOW_STAGE_LIMITS.needs).optional(),
};
export interface WorkflowTaskPlacement {
  id?: string | undefined;
  stage?: number | undefined;
  lane?: string | undefined;
  needs?: readonly string[] | undefined;
}
/** True when the plan places its tasks in stages. */
export const isStagedWorkflow = (tasks: readonly WorkflowTaskPlacement[]): boolean =>
  tasks.some((task) => task.stage !== undefined);
/** Problems with the stages, lanes and needs of a plan; none for a plan without stages. */
export function workflowStageProblems(tasks: readonly WorkflowTaskPlacement[]): string[] {
  if (!isStagedWorkflow(tasks)) {
    return tasks.some((task) => task.lane !== undefined || task.needs?.length)
      ? ["Give every task a stage before you use lanes or needs."]
      : [];
  }
  const problems: string[] = [];
  if (tasks.some((task) => task.stage === undefined || !task.id || !task.lane))
    problems.push("In a plan with stages, give every task an id, a stage and a lane.");
  const ids = tasks.flatMap((task) => (task.id ? [task.id] : []));
  if (new Set(ids).size !== ids.length) problems.push("Each task id must be unique.");
  const earlier = new Set<string>();
  let stage = 0;
  let current: WorkflowTaskPlacement[] = [];
  const close = () => {
    const lanes = current.flatMap((task) => (task.lane ? [task.lane] : []));
    if (new Set(lanes).size !== lanes.length)
      problems.push(
        `Stage ${stage} has two tasks in one lane. Tasks in one stage run at the same time.`,
      );
    for (const task of current) if (task.id) earlier.add(task.id);
    current = [];
  };
  for (const task of tasks) {
    if (task.stage === undefined) continue;
    if (task.stage < stage) {
      problems.push("List the tasks in stage order.");
      break;
    }
    if (task.stage > stage) {
      close();
      stage = task.stage;
    }
    for (const need of task.needs ?? [])
      if (!earlier.has(need))
        problems.push(
          `${task.id ?? "A task"} needs ${need}, which must be a task in an earlier stage.`,
        );
    current.push(task);
  }
  close();
  return [...new Set(problems)];
}
/** Report every stage problem of a task list as a schema issue. */
export const workflowStageIssues = (
  tasks: readonly WorkflowTaskPlacement[],
  context: { addIssue(issue: { code: "custom"; message: string }): void },
): void => {
  for (const message of workflowStageProblems(tasks)) context.addIssue({ code: "custom", message });
};
/** The lane a task added to a staged plan gets: every stage accepts it for its first task. */
const DEFAULT_LANE = "Lane A";
/** Hands out `R1`, `R2`, ... skipping every id in `used`, and counting on from the `R<n>` ids there. */
const repairIds = (used: Set<string>): (() => string) => {
  let next = [...used].filter((id) => /^R\d+$/.test(id)).length + 1;
  return () => {
    while (used.has(`R${next}`)) next += 1;
    const id = `R${next}`;
    used.add(id);
    return id;
  };
};
const usedIds = (tasks: readonly WorkflowTaskPlacement[]): Set<string> =>
  new Set(tasks.flatMap((task) => (task.id ? [task.id] : [])));
/**
 * Places tasks added to the end of a plan. A plan without stages takes them unchanged. In a staged
 * plan each added task gets a stage of its own after the last one, a lane and a unique id; an id or
 * lane the caller supplied is kept. Throws the first stage problem of the extended plan.
 */
export function planExtension<T extends WorkflowTaskPlacement>(
  existing: readonly WorkflowTaskPlacement[],
  added: readonly T[],
): T[] {
  if (!isStagedWorkflow(existing)) return [...added];
  const lastStage = Math.max(...existing.map((task) => task.stage ?? 0));
  const nextId = repairIds(usedIds([...existing, ...added]));
  const result = added.map((task, index) => ({
    ...task,
    id: task.id || nextId(),
    stage: lastStage + 1 + index,
    lane: task.lane || DEFAULT_LANE,
  }));
  const [problem] = workflowStageProblems([...existing, ...result]);
  if (problem) throw new Error(problem);
  return result;
}
/**
 * Fills a missing id or lane on the staged tasks of an older record, with the rules of
 * `planExtension`. Tasks that are already complete, and plans without stages, come back unchanged.
 */
export function completeStagedTasks<T extends WorkflowTaskPlacement>(tasks: readonly T[]): T[] {
  if (!isStagedWorkflow(tasks)) return [...tasks];
  const nextId = repairIds(usedIds(tasks));
  const lanes = new Map<number, Set<string>>();
  for (const task of tasks) {
    if (task.stage === undefined || !task.lane) continue;
    lanes.set(task.stage, (lanes.get(task.stage) ?? new Set()).add(task.lane));
  }
  return tasks.map((task) => {
    if (task.stage === undefined || (task.id && task.lane)) return task;
    const taken = lanes.get(task.stage) ?? new Set<string>();
    const lane = task.lane || (WORKFLOW_LANES.find((name) => !taken.has(name)) ?? DEFAULT_LANE);
    lanes.set(task.stage, taken.add(lane));
    return { ...task, id: task.id || nextId(), lane };
  });
}
