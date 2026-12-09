import {
  SPEC_STEP_LABELS,
  SPEC_STEPS,
  type Spec,
  type SpecPlanTask,
  specRequirementState,
} from "./plugins/specs.js";
import { workflowStageProblems } from "./workflow-stages.js";
import type { WorkflowDraft } from "./workflows.js";

/**
 * Running a spec's plan (KB-ARCH-017 section 2.8): an approved plan becomes the tasks of a
 * workflow with stages and lanes. Pure: the Specs page builds the draft and the workflow wizard
 * reviews and starts it like any other.
 */
type WorkflowTask = WorkflowDraft["tasks"][number];

/** Longest one design section or the design summary may be inside a task's instructions. */
const DESIGN_PART_LIMIT = 6_000;
/** Longest instructions of one task; the workflow limit is 65,536 characters. */
const INSTRUCTIONS_LIMIT = 60_000;
const SHORTENED = "\n[Shortened. The full text is in the spec.]";

const shorten = (text: string, limit: number): string =>
  text.length <= limit ? text : `${text.slice(0, limit - SHORTENED.length)}${SHORTENED}`;

function placedTasks(spec: Spec): WorkflowTask[] {
  const requirements = new Map(spec.requirements.map((item) => [item.id, item]));
  const sections = spec.design?.sections ?? [];
  const summary = spec.design?.summary.trim() ?? "";
  const convert = (task: SpecPlanTask, stage: number): WorkflowTask => {
    // A retired requirement a task still names is not something the work must meet.
    const covered = task.requirementIds
      .flatMap((id) => requirements.get(id) ?? [])
      .filter((item) => specRequirementState(item) !== "retired");
    const design = sections.filter((section) =>
      section.requirementIds.some((id) => task.requirementIds.includes(id)),
    );
    const instructions = [
      task.details.trim() || task.title,
      covered.length
        ? `Requirements this task covers:\n${covered.map((item) => `- ${item.id} (${item.title}): ${item.text.trim()}`).join("\n")}`
        : "",
      summary ? `Design summary:\n${shorten(summary, DESIGN_PART_LIMIT)}` : "",
      ...design.map(
        (section) => `Design: ${section.title}\n${shorten(section.body.trim(), DESIGN_PART_LIMIT)}`,
      ),
    ]
      .filter(Boolean)
      .join("\n\n");
    return {
      id: task.id,
      stage,
      lane: task.lane,
      needs: [...task.needs],
      // The id keeps task names apart, and the workflow's history names tasks by name.
      name: `${task.id}: ${task.title}`.slice(0, 160),
      instructions: shorten(instructions, INSTRUCTIONS_LIMIT),
      // The plan step has no acceptance criteria of its own: they come from the requirements.
      verify: covered.length
        ? `Each of these requirements holds for the work of this task:\n${covered.map((item) => `- ${item.id}: ${item.text.trim()}`).join("\n")}`
        : `The work described for "${task.title}" is done as its instructions say, and it changes nothing beyond them.`,
      checks: [],
    };
  };
  return (spec.plan?.stages ?? []).flatMap((stage, index) =>
    stage.tasks.map((task) => convert(task, index + 1)),
  );
}

/** Why the spec's plan cannot run as a workflow yet; empty when it can. */
export function specPlanRunProblems(spec: Spec): string[] {
  const waiting = SPEC_STEPS.filter((step) => spec.steps[step].status !== "approved");
  if (waiting.length)
    return [
      `Approve every step first. Not approved: ${waiting.map((step) => SPEC_STEP_LABELS[step]).join(", ")}.`,
    ];
  if (!spec.plan) return ["This spec has no plan."];
  const problems: string[] = [];
  for (const stage of spec.plan.stages) {
    const lanes = new Map<string, string>();
    for (const task of stage.tasks) {
      const other = lanes.get(task.lane);
      if (other)
        problems.push(
          `${other} and ${task.id} are both in ${task.lane} in the stage "${stage.name}". Tasks in one stage run at the same time, each in its own lane. Ask the chat to move one of them to another lane or stage.`,
        );
      else lanes.set(task.lane, task.id);
    }
  }
  if (problems.length) return problems;
  return workflowStageProblems(placedTasks(spec));
}

/** The workflow a runnable spec's plan becomes: one task per plan task, in stage order. */
export function specPlanWorkflow(spec: Spec): Pick<WorkflowDraft, "name" | "tasks"> {
  const problems = specPlanRunProblems(spec);
  if (problems.length) throw new Error(problems[0]);
  return { name: spec.title, tasks: placedTasks(spec) };
}
