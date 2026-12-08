import { z } from "zod";
import type { PluginManifest } from "./plugin.js";

z.config({ jitless: true });

/**
 * Specs: a chat writes a spec one step at a time (intent, requirements, design, plan), and the
 * person approves each step on the Specs page before the chat writes the next (KB-ARCH-016).
 */
export const SPEC_STEPS = ["intent", "requirements", "design", "plan"] as const;
export type SpecStep = (typeof SPEC_STEPS)[number];
export const SPEC_STEP_LABELS = {
  intent: "Intent",
  requirements: "Requirements",
  design: "Design",
  plan: "Plan",
} as const satisfies Record<SpecStep, string>;

/** Empty: nothing written yet. Draft: written and waiting for approval. Approved: by a person. */
export const SPEC_STEP_STATUSES = ["empty", "draft", "approved"] as const;
export type SpecStepStatus = (typeof SPEC_STEP_STATUSES)[number];

export const SPEC_LIMITS = {
  specs: 200,
  title: 120,
  intent: 2_000,
  id: 32,
  requirements: 100,
  requirementTitle: 160,
  section: 60,
  requirementText: 1_000,
  designSummary: 20_000,
  designSections: 40,
  designSectionBody: 20_000,
  stages: 12,
  stageName: 80,
  tasksPerStage: 12,
  tasks: 100,
  lanes: 12,
  lane: 40,
  taskTitle: 160,
  taskDetails: 4_000,
  needs: 20,
} as const;

const singleLine = (text: string): boolean =>
  text.trim().length > 0 &&
  [...text].every((character) => {
    const code = character.charCodeAt(0);
    return code >= 32 && code !== 127 && code !== 0x2028 && code !== 0x2029;
  });
const line = (max: number) =>
  z
    .string()
    .max(max, `Use at most ${max} characters`)
    .refine(singleLine, "Enter a single line of text")
    .refine((text) => text === text.trim(), "Remove spaces at the start and end");
const text = (max: number) => z.string().max(max, `Use at most ${max} characters`);

/** A requirement or task id such as REQ-1.2 or T3. */
export const specItemIdSchema = z
  .string()
  .max(SPEC_LIMITS.id)
  .regex(/^[A-Za-z][A-Za-z0-9]*(?:[-.][A-Za-z0-9]+)*$/, "Use an id such as REQ-1.2 or T3");

export const specTitleSchema = line(SPEC_LIMITS.title);
export const specIntentSchema = text(SPEC_LIMITS.intent).refine(
  (value) => value.trim().length > 0,
  "Write the intent",
);

export const specRequirementSchema = z.strictObject({
  id: specItemIdSchema,
  title: line(SPEC_LIMITS.requirementTitle),
  section: line(SPEC_LIMITS.section),
  /** The requirement in EARS form, for example "When [event], the app shall [response]." */
  text: text(SPEC_LIMITS.requirementText).refine((value) => value.trim().length > 0, "Required"),
});
export type SpecRequirement = z.infer<typeof specRequirementSchema>;

const unique = (ids: readonly string[]) => new Set(ids).size === ids.length;

export const specRequirementsSchema = z
  .array(specRequirementSchema)
  .min(1, "Write at least one requirement")
  .max(SPEC_LIMITS.requirements)
  .refine((items) => unique(items.map((item) => item.id)), "Each requirement id must be unique");

const requirementIds = z.array(specItemIdSchema).max(SPEC_LIMITS.requirements);

export const specDesignSectionSchema = z.strictObject({
  title: line(SPEC_LIMITS.requirementTitle),
  requirementIds,
  body: text(SPEC_LIMITS.designSectionBody),
});
export const specDesignSchema = z.strictObject({
  summary: text(SPEC_LIMITS.designSummary).refine(
    (value) => value.trim().length > 0,
    "Write a summary",
  ),
  sections: z.array(specDesignSectionSchema).max(SPEC_LIMITS.designSections),
});
export type SpecDesign = z.infer<typeof specDesignSchema>;

/**
 * Plan lanes are letters, Lane A to Lane L, so a line of work keeps one lane across stages. Plans
 * saved before this rule may name lanes by topic; they still open, and only new writes are held to it.
 */
export const SPEC_LANES: readonly string[] = Array.from(
  { length: SPEC_LIMITS.lanes },
  (_, index) => `Lane ${String.fromCharCode(65 + index)}`,
);

/** Lanes a plan names that are not letter lanes, for the chat's write to correct. */
export function specLaneProblems(stages: readonly SpecPlanStage[]): string[] {
  const named = new Set(stages.flatMap((stage) => stage.tasks.map((task) => task.lane)));
  const wrong = [...named].filter((lane) => !SPEC_LANES.includes(lane));
  if (!wrong.length) return [];
  return [
    `Name lanes ${SPEC_LANES[0]}, ${SPEC_LANES[1]} and so on, not by topic (${wrong.map((lane) => `"${lane}"`).join(", ")}). Keep tasks that follow on from each other in the same lane across stages.`,
  ];
}

export const specPlanTaskSchema = z.strictObject({
  id: specItemIdSchema,
  title: line(SPEC_LIMITS.taskTitle),
  /** The task's lane: Lane A, Lane B and so on. A lane keeps one line of work across stages. */
  lane: line(SPEC_LIMITS.lane),
  requirementIds,
  /** Ids of tasks in earlier stages that must finish first. */
  needs: z.array(specItemIdSchema).max(SPEC_LIMITS.needs),
  details: text(SPEC_LIMITS.taskDetails),
});
export type SpecPlanTask = z.infer<typeof specPlanTaskSchema>;

export const specPlanStageSchema = z.strictObject({
  name: line(SPEC_LIMITS.stageName),
  tasks: z.array(specPlanTaskSchema).min(1).max(SPEC_LIMITS.tasksPerStage),
});
export type SpecPlanStage = z.infer<typeof specPlanStageSchema>;

/** Problems with a plan's own structure; references to requirements are checked separately. */
export function specPlanProblems(stages: readonly SpecPlanStage[]): string[] {
  const problems: string[] = [];
  const tasks = stages.flatMap((stage) => stage.tasks);
  if (tasks.length > SPEC_LIMITS.tasks)
    problems.push(`A plan can have at most ${SPEC_LIMITS.tasks} tasks`);
  if (!unique(tasks.map((task) => task.id))) problems.push("Each task id must be unique");
  if (new Set(tasks.map((task) => task.lane)).size > SPEC_LIMITS.lanes)
    problems.push(`A plan can have at most ${SPEC_LIMITS.lanes} lanes`);
  const earlier = new Set<string>();
  for (const stage of stages) {
    for (const task of stage.tasks)
      for (const need of task.needs)
        if (!earlier.has(need))
          problems.push(
            `${task.id} needs ${need}, which must be a task in an earlier stage. Tasks in one stage run at the same time.`,
          );
    for (const task of stage.tasks) earlier.add(task.id);
  }
  return problems;
}

export const specPlanSchema = z
  .strictObject({
    stages: z.array(specPlanStageSchema).min(1).max(SPEC_LIMITS.stages),
  })
  .superRefine((plan, context) => {
    for (const message of specPlanProblems(plan.stages))
      context.addIssue({ code: "custom", message });
  });
export type SpecPlan = z.infer<typeof specPlanSchema>;

/** Requirement ids a design or plan names that the requirements do not contain. */
export function unknownRequirementIds(
  requirements: readonly SpecRequirement[],
  named: readonly string[],
): string[] {
  const known = new Set(requirements.map((requirement) => requirement.id));
  return [...new Set(named.filter((id) => !known.has(id)))];
}

const timestamp = z.string().max(64);
export const specStepStateSchema = z.strictObject({
  status: z.enum(SPEC_STEP_STATUSES),
  approvedAt: timestamp.optional(),
  /**
   * An earlier step was saved after this one, so it may no longer match. Set on later steps that
   * have content; cleared when this step is saved again or approved.
   */
  outdated: z.literal(true).optional(),
});
export type SpecStepState = z.infer<typeof specStepStateSchema>;
export const specStepsSchema = z.strictObject({
  intent: specStepStateSchema,
  requirements: specStepStateSchema,
  design: specStepStateSchema,
  plan: specStepStateSchema,
});
export type SpecSteps = z.infer<typeof specStepsSchema>;

const counter = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);

/**
 * The workflow that runs the spec's plan (KB-ARCH-017 section 2.8). `revision` is the spec's
 * revision once the run was saved, so a later revision means the spec changed after the run began.
 */
export const specRunSchema = z.strictObject({
  workflowId: z.string().uuid(),
  revision: counter,
  startedAt: timestamp,
});
export type SpecRun = z.infer<typeof specRunSchema>;

/** A spec as saved. Steps after the first unapproved step may hold drafts from earlier rounds. */
export const specSchema = z.strictObject({
  id: z.string().uuid(),
  title: specTitleSchema,
  intent: text(SPEC_LIMITS.intent),
  requirements: z.array(specRequirementSchema).max(SPEC_LIMITS.requirements),
  design: specDesignSchema.nullable(),
  plan: specPlanSchema.nullable(),
  steps: specStepsSchema,
  run: specRunSchema.optional(),
  revision: counter,
  createdAt: timestamp,
  updatedAt: timestamp,
});
export type Spec = z.infer<typeof specSchema>;

export const specSummarySchema = specSchema.pick({
  id: true,
  title: true,
  steps: true,
  revision: true,
  updatedAt: true,
});
export type SpecSummary = z.infer<typeof specSummarySchema>;

export const specListSchema = z.strictObject({
  specs: z.array(specSummarySchema).max(SPEC_LIMITS.specs),
});
export type SpecList = z.infer<typeof specListSchema>;

/** The step to work on next: the first one a person has not approved, or null when all are. */
export function currentSpecStep(steps: SpecSteps): SpecStep | null {
  return SPEC_STEPS.find((step) => steps[step].status !== "approved") ?? null;
}

const earlierSteps = (step: SpecStep) => SPEC_STEPS.slice(0, SPEC_STEPS.indexOf(step));

/** The steps marked out of date, in order. A resync writes each of them again. */
export function outdatedSpecSteps(steps: SpecSteps): SpecStep[] {
  return SPEC_STEPS.filter((step) => steps[step].outdated === true);
}

/**
 * A step can be written once every step before it is approved. A step marked out of date can
 * also be written again while the steps before it are drafts that are up to date, so one resync
 * writes every out-of-date step in order. The person still approves each step in order.
 */
export function canWriteSpecStep(steps: SpecSteps, step: SpecStep): boolean {
  const ready = steps[step].outdated
    ? (earlier: SpecStep) =>
        steps[earlier].status === "approved" ||
        (steps[earlier].status === "draft" && !steps[earlier].outdated)
    : (earlier: SpecStep) => steps[earlier].status === "approved";
  return earlierSteps(step).every(ready);
}

/** A person can approve a draft step once every step before it is approved. */
export function canApproveSpecStep(steps: SpecSteps, step: SpecStep): boolean {
  return (
    steps[step].status === "draft" &&
    earlierSteps(step).every((earlier) => steps[earlier].status === "approved")
  );
}

export const SPECS_PLUGIN = {
  id: "specs",
  label: "Specs",
  defaultEnabled: true,
  page: {
    id: "specs",
    initialOrder: 39,
    label: "Specs",
    group: "apps",
    parent: "apps",
    order: 7,
    database: true,
    icon: "app-specs",
  },
  capability: {
    id: "specs",
    label: "Specs",
    purpose:
      "Write a spec with a spec assistant chat in four steps: intent (the goal), requirements in EARS form, the technical design, and a plan of tasks in stages and lanes. The chat sits beside the spec on the Specs page and writes each step; you approve it on the Specs page before the chat writes the next one.",
    access:
      "Sidebar → Apps → Specs; New, then describe the idea in the form or in the spec assistant chat on the left; Spec picker to open a spec and its chat; Start spec chat for a spec without one; choose Intent, Requirements, Design or Plan in the step tracker; Write <step> or Ask for changes sends a request to the chat; Approve on a draft step; Resync asks the chat to write every step marked out of date again; Delete, beside New, removes the open spec. Any project chat can also write a spec when asked.",
    prerequisite: "database",
    agentAccess: "existing-tools",
    limitations:
      "Stored in the connected database and keyed by project path. Up to 200 specs per project, 120-character titles and a 2,000-character intent. Up to 100 requirements, 40 design sections, and 100 plan tasks in up to 12 stages and 12 lanes, named Lane A to Lane L so a line of work keeps its lane across stages; a task can only need tasks from earlier stages, because tasks in one stage run at the same time. Design sections and plan tasks can only name requirements the spec has. Project chats can create, list, read and update specs in their own project; Relay, Custom Assistants and workers cannot. A chat can write a step only after every earlier step is approved, except that a resync writes the out-of-date steps again in order while earlier steps are drafts; no agent can approve a step, and the person approves steps in order. Each spec has one spec assistant chat in the project open in Code60; it cannot create a second spec or change another spec. The step controls wait while the chat is working. Changing a step returns it to draft, and returns every later step that has content to draft with a warning on its tab until it is written again or approved. When all four steps are approved, Run plan on the Plan tab opens the Workflows wizard with one task per plan task, in the plan's stages and lanes; the person chooses the repository, reviews the workflow and starts it there, and no agent can start it. A task's instructions come from its details, its requirements and the design sections that name them, and its acceptance criteria come from its requirements. The spec keeps the workflow it started; while the page is shown the Plan tab reads it every few seconds, shows each task's state on its card, and links to the workflow. When that workflow has ended or no longer exists, the plan can be run again. Asking the wizard's assistant to rewrite the tasks removes their stages, so they then run one at a time.",
    confirmation: "Deleting a spec requires browser confirmation.",
    status: "experimental",
  },
} as const satisfies PluginManifest;
