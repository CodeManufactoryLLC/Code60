import { z } from "zod";
import { actorSchema } from "../agent-message.js";
import { ownerAddressSchema } from "../owner.js";
import type { PluginManifest } from "./plugin.js";
import { projectTaskStatusSchema } from "./tasks.js";

z.config({ jitless: true });

/**
 * Specs: a chat writes a spec in four steps (intent, requirements, design, plan), one at a time
 * or all in one turn, and the person approves the whole spec once on the Specs page.
 */
export const SPEC_STEPS = ["intent", "requirements", "design", "plan"] as const;
export type SpecStep = (typeof SPEC_STEPS)[number];
export const SPEC_STEP_LABELS = {
  intent: "Intent",
  requirements: "Requirements",
  design: "Design",
  plan: "Plan",
} as const satisfies Record<SpecStep, string>;

/**
 * Empty: nothing written yet. Draft: written, in a spec the person has not approved as it is now.
 * Approved: the person approved the spec with this step as it is.
 */
export const SPEC_STEP_STATUSES = ["empty", "draft", "approved"] as const;
export type SpecStepStatus = (typeof SPEC_STEP_STATUSES)[number];

export const SPEC_LIMITS = {
  /** Each spec belongs to one task, so a project has as many specs as tasks at most. */
  specs: 500,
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
  dependsOn: 20,
  /** Context items (notes, project files, links) on one spec. */
  contextItems: 20,
  /** Characters in one note's or one file's text. */
  contextItem: 20_000,
  /** Characters across the text of all of a spec's context items. */
  contextTotal: 100_000,
  contextTitle: 160,
  contextPath: 1_024,
  contextUrl: 2_048,
} as const;

/**
 * Draft: the person still has a question to answer. Active: agreed, so the design and the plan
 * must account for it. Retired: dropped or replaced, kept so its id is never used again.
 */
export const SPEC_REQUIREMENT_STATES = ["draft", "active", "retired"] as const;
export type SpecRequirementState = (typeof SPEC_REQUIREMENT_STATES)[number];
export const SPEC_REQUIREMENT_STATE_LABELS = {
  draft: "Open question",
  active: "Active",
  retired: "Retired",
} as const satisfies Record<SpecRequirementState, string>;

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
  /** Absent means active, so requirements saved before states existed stay as they were. */
  state: z.enum(SPEC_REQUIREMENT_STATES).optional(),
  /** Ids of requirements that must hold for this one to make sense. */
  dependsOn: z.array(specItemIdSchema).max(SPEC_LIMITS.dependsOn).optional(),
});
export type SpecRequirement = z.infer<typeof specRequirementSchema>;

const unique = (ids: readonly string[]) => new Set(ids).size === ids.length;

export const specRequirementState = (requirement: SpecRequirement): SpecRequirementState =>
  requirement.state ?? "active";

/** Ids of requirements that are still open questions (draft), in list order. */
export const specOpenQuestions = (requirements: readonly SpecRequirement[]): string[] =>
  requirements
    .filter((requirement) => specRequirementState(requirement) === "draft")
    .map((requirement) => requirement.id);

/**
 * Problems with how requirements depend on each other: an id the list does not have, a
 * requirement that depends on itself or on a retired one, and a circle of dependencies.
 */
export function specRequirementProblems(requirements: readonly SpecRequirement[]): string[] {
  const problems: string[] = [];
  const byId = new Map(requirements.map((requirement) => [requirement.id, requirement]));
  for (const requirement of requirements) {
    const needs = requirement.dependsOn ?? [];
    if (!unique(needs)) problems.push(`${requirement.id} names a dependency more than once.`);
    for (const id of new Set(needs)) {
      const needed = byId.get(id);
      if (id === requirement.id) problems.push(`${id} cannot depend on itself.`);
      else if (!needed)
        problems.push(
          `${requirement.id} depends on ${id}, which is not a requirement in this list.`,
        );
      else if (
        specRequirementState(needed) === "retired" &&
        specRequirementState(requirement) !== "retired"
      )
        problems.push(
          `${requirement.id} depends on ${id}, which is retired. Remove the dependency or retire ${requirement.id} too.`,
        );
    }
  }
  // A requirement is in a circle when following its dependencies leads back to it.
  const inCircle = (start: string): boolean => {
    const seen = new Set<string>();
    const queue = [start];
    for (let id = queue.pop(); id !== undefined; id = queue.pop())
      for (const next of byId.get(id)?.dependsOn ?? []) {
        if (next === start && id !== start) return true;
        if (next === start || seen.has(next)) continue;
        seen.add(next);
        queue.push(next);
      }
    return false;
  };
  const circular = requirements
    .map((requirement) => requirement.id)
    .filter((id, index, ids) => ids.indexOf(id) === index && inCircle(id));
  if (circular.length)
    problems.push(
      `These requirements depend on each other in a circle: ${circular.join(", ")}. Remove one dependency to break it.`,
    );
  return problems;
}

export const specRequirementsSchema = z
  .array(specRequirementSchema)
  .min(1, "Write at least one requirement")
  .max(SPEC_LIMITS.requirements)
  .refine((items) => unique(items.map((item) => item.id)), "Each requirement id must be unique")
  .superRefine((items, context) => {
    if (!unique(items.map((item) => item.id))) return;
    // One issue for every problem, so the chat can fix them all in one write. Each message
    // names its requirement, so the issue needs no path.
    const problems = specRequirementProblems(items);
    if (problems.length) context.addIssue({ code: "custom", message: problems.join(" ") });
  });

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

type SpecContent = {
  requirements: readonly SpecRequirement[];
  design: SpecDesign | null;
  plan: SpecPlan | null;
};

/** The requirement ids a design's sections or a plan's tasks name; none for the other steps. */
export function specStepRequirementIds(spec: SpecContent, step: SpecStep): string[] {
  if (step === "design")
    return spec.design?.sections.flatMap((section) => section.requirementIds) ?? [];
  if (step === "plan")
    return (
      spec.plan?.stages.flatMap((stage) => stage.tasks.flatMap((task) => task.requirementIds)) ?? []
    );
  return [];
}

export interface SpecStepCoverage {
  /** Active requirements that no design section, or no plan task, names. */
  uncovered: string[];
  /** Retired requirements the step still names. */
  retired: string[];
}

/**
 * How a written design or plan accounts for the requirements. Null for the other steps and for
 * a step with no content. A gap is a warning for the person to judge, never a reason to refuse.
 */
export function specStepCoverage(spec: SpecContent, step: SpecStep): SpecStepCoverage | null {
  if (step !== "design" && step !== "plan") return null;
  if (spec[step] === null) return null;
  const named = new Set(specStepRequirementIds(spec, step));
  const withState = (state: SpecRequirementState) =>
    spec.requirements
      .filter((requirement) => specRequirementState(requirement) === state)
      .map((requirement) => requirement.id);
  return {
    uncovered: withState("active").filter((id) => !named.has(id)),
    retired: withState("retired").filter((id) => named.has(id)),
  };
}

const timestamp = z.string().max(64);
export const specStepStateSchema = z.strictObject({
  status: z.enum(SPEC_STEP_STATUSES),
  approvedAt: timestamp.optional(),
  /**
   * Who approved the step: the person on the Specs page, the built-in Relay's tool (SEC-2.4.7)
   * or the line's system gate. Absent on steps approved before this was kept.
   */
  approvedBy: actorSchema.optional(),
  /**
   * An earlier step was saved after this one, so it may no longer match. Set on later steps that
   * have content; cleared when this step is saved again or the spec is approved.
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
 * The workflow that runs the spec's plan. `revision` is the spec's
 * revision once the run was saved, so a later revision means the spec changed after the run began.
 */
export const specRunSchema = z.strictObject({
  workflowId: z.string().uuid(),
  revision: counter,
  startedAt: timestamp,
});
export type SpecRun = z.infer<typeof specRunSchema>;

const contextId = z.string().uuid();

/** An http: or https: address; links are saved as given and never fetched. */
export const specContextUrlSchema = z
  .string()
  .max(SPEC_LIMITS.contextUrl, `Use at most ${SPEC_LIMITS.contextUrl} characters`)
  .refine((value) => {
    if (value !== value.trim() || !URL.canParse(value)) return false;
    const { protocol } = new URL(value);
    return protocol === "http:" || protocol === "https:";
  }, "Enter an http or https address");

const absolutePath = /^(?:[\\/]|[A-Za-z]:)/;
/** A path inside the spec's project folder, relative to it: never absolute, never through `..`. */
export const specContextPathSchema = line(SPEC_LIMITS.contextPath)
  .refine((value) => !absolutePath.test(value), "Use a path relative to the project folder")
  .refine(
    (value) => !value.split(/[\\/]/).includes(".."),
    "Use a path inside the project folder, without '..'",
  );

const contextTitle = line(SPEC_LIMITS.contextTitle);
const contextText = text(SPEC_LIMITS.contextItem);

/**
 * Background a person gives a spec: a note, the text of a project file copied when attached, or
 * a link. Only the person changes context; chats can read it. It sits beside the four steps, so
 * changing it never returns a step to draft.
 */
export const specContextItemSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    id: contextId,
    kind: z.literal("note"),
    title: contextTitle,
    text: contextText,
    addedAt: timestamp,
    updatedAt: timestamp,
  }),
  z.strictObject({
    id: contextId,
    kind: z.literal("file"),
    path: specContextPathSchema,
    /** The file's text when it was attached or last refreshed. */
    text: contextText,
    copiedAt: timestamp,
    addedAt: timestamp,
  }),
  z.strictObject({
    id: contextId,
    kind: z.literal("link"),
    url: specContextUrlSchema,
    label: contextTitle.optional(),
    addedAt: timestamp,
  }),
]);
export type SpecContextItem = z.infer<typeof specContextItemSchema>;
export type SpecContextKind = SpecContextItem["kind"];

/** What a person adds; the host fills in the id, the times and a file's text. */
export const specContextItemInputSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("note"), title: contextTitle, text: contextText }),
  z.strictObject({ kind: z.literal("file"), path: specContextPathSchema }),
  z.strictObject({
    kind: z.literal("link"),
    url: specContextUrlSchema,
    label: contextTitle.optional(),
  }),
]);
export type SpecContextItemInput = z.infer<typeof specContextItemInputSchema>;

/** Changes to a note or a link; files change only by Refresh. A null label removes it. */
export const specContextChangesSchema = z.discriminatedUnion("kind", [
  z
    .strictObject({
      kind: z.literal("note"),
      title: contextTitle.optional(),
      text: contextText.optional(),
    })
    .refine((changes) => changes.title !== undefined || changes.text !== undefined, "No changes"),
  z
    .strictObject({
      kind: z.literal("link"),
      url: specContextUrlSchema.optional(),
      label: contextTitle.nullable().optional(),
    })
    .refine((changes) => changes.url !== undefined || changes.label !== undefined, "No changes"),
]);
export type SpecContextChanges = z.infer<typeof specContextChangesSchema>;

/** Characters an item counts against the limits: a note's or a file's text; a link counts none. */
export const specContextItemSize = (item: { kind: SpecContextKind; text?: string }): number =>
  item.kind === "link" ? 0 : (item.text?.length ?? 0);

const characters = (count: number) => count.toLocaleString("en-US");

/**
 * The first context limit `context` breaks, as a sentence the Specs page can show, or undefined
 * when it keeps every limit. The host checks the context a change would leave before saving it.
 */
export function specContextProblems(
  context: readonly { kind: SpecContextKind; text?: string }[],
): string | undefined {
  if (context.length > SPEC_LIMITS.contextItems)
    return `A spec can have at most ${SPEC_LIMITS.contextItems} context items`;
  for (const item of context) {
    const size = specContextItemSize(item);
    if (size > SPEC_LIMITS.contextItem)
      return `This ${item.kind} is ${characters(size)} characters; one item can be at most ${characters(SPEC_LIMITS.contextItem)}`;
  }
  const total = context.reduce((sum, item) => sum + specContextItemSize(item), 0);
  if (total > SPEC_LIMITS.contextTotal)
    return `The spec's context would be ${characters(total)} characters; the total can be at most ${characters(SPEC_LIMITS.contextTotal)}`;
  return undefined;
}

export const specContextSchema = z
  .array(specContextItemSchema)
  .max(
    SPEC_LIMITS.contextItems,
    `A spec can have at most ${SPEC_LIMITS.contextItems} context items`,
  )
  .superRefine((items, issues) => {
    // `max` already reports too many items.
    if (items.length > SPEC_LIMITS.contextItems) return;
    if (!unique(items.map((item) => item.id)))
      issues.addIssue({ code: "custom", message: "Each context item id must be unique" });
    const problem = specContextProblems(items);
    if (problem) issues.addIssue({ code: "custom", message: problem });
  });

/** A spec as saved. Steps are written in order, so a step with content has none empty before it. */
export const specSchema = z.strictObject({
  id: z.string().uuid(),
  title: specTitleSchema,
  intent: text(SPEC_LIMITS.intent),
  requirements: z.array(specRequirementSchema).max(SPEC_LIMITS.requirements),
  design: specDesignSchema.nullable(),
  plan: specPlanSchema.nullable(),
  steps: specStepsSchema,
  run: specRunSchema.optional(),
  /** Absent in specs saved before context existed, so they read as having none. */
  context: specContextSchema.default([]),
  /**
   * The spec's owner address, `spec:<id>`, fixed when it is created (REQ-1.2, REQ-1.6). Absent in
   * specs saved before owners existed; the store fills it in on read (REQ-2.1).
   */
  owner: ownerAddressSchema.optional(),
  revision: counter,
  createdAt: timestamp,
  updatedAt: timestamp,
});
export type Spec = z.infer<typeof specSchema>;

export const specSummarySchema = specSchema
  .pick({
    id: true,
    title: true,
    steps: true,
    revision: true,
    updatedAt: true,
  })
  .extend({ contextItems: z.number().int().min(0).max(SPEC_LIMITS.contextItems) });
export type SpecSummary = z.infer<typeof specSummarySchema>;

export const specListSchema = z.strictObject({
  specs: z.array(specSummarySchema).max(SPEC_LIMITS.specs),
});
export type SpecList = z.infer<typeof specListSchema>;

/**
 * A spec's task as the Specs page shows it: every spec has exactly one. `factoryOn`
 * says whether the project's Factory is on, so the page can say a queued task waits.
 */
export const specTaskSchema = z.strictObject({
  id: z.string().uuid(),
  specId: z.string().uuid(),
  status: projectTaskStatusSchema,
  revision: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  factoryOn: z.boolean(),
});
export type SpecTask = z.infer<typeof specTaskSchema>;

/** The most specs one read of every project's specs returns, newest first. */
export const ALL_SPECS_LIMIT = 2_000;

/** A spec in the list of every project's specs, with the stored ID of the project it belongs to. */
export const projectSpecSummarySchema = specSummarySchema.extend({ projectId: z.string().uuid() });
export type ProjectSpecSummary = z.infer<typeof projectSpecSummarySchema>;

/** Every known project's specs, most recently changed first. */
export const allSpecsSchema = z.strictObject({
  specs: z.array(projectSpecSummarySchema).max(ALL_SPECS_LIMIT),
});
export type AllSpecs = z.infer<typeof allSpecsSchema>;

/** The first step with nothing written, or null when all four are written. */
export function nextSpecStepToWrite(steps: SpecSteps): SpecStep | null {
  return SPEC_STEPS.find((step) => steps[step].status === "empty") ?? null;
}

/** A person approved the spec as it is now: every step is approved. */
export function specStepsApproved(steps: SpecSteps): boolean {
  return SPEC_STEPS.every((step) => steps[step].status === "approved");
}

const earlierSteps = (step: SpecStep) => SPEC_STEPS.slice(0, SPEC_STEPS.indexOf(step));

/** The steps marked out of date, in order. A resync writes each of them again. */
export function outdatedSpecSteps(steps: SpecSteps): SpecStep[] {
  return SPEC_STEPS.filter((step) => steps[step].outdated === true);
}

/**
 * A step can be written once every step before it is written and up to date. No step waits for
 * an approval, so one turn can write several steps in order: the full spec, or a resync.
 */
export function canWriteSpecStep(steps: SpecSteps, step: SpecStep): boolean {
  return earlierSteps(step).every(
    (earlier) => steps[earlier].status !== "empty" && !steps[earlier].outdated,
  );
}

/**
 * A person can approve the spec once all four steps are written and at least one of them is not
 * approved yet. One approval covers every step.
 */
export function canApproveSpec(steps: SpecSteps): boolean {
  return nextSpecStepToWrite(steps) === null && !specStepsApproved(steps);
}

export const SPECS_PLUGIN = {
  id: "specs",
  label: "Specs",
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
      "Write a spec with its Work Owner in four steps: intent (the goal), requirements in EARS form, the technical design, and a plan of tasks in stages and lanes. Each spec has one Work Owner, a chat shown in the Ask drawer on the spec's page that follows it from its first step to its merge: it writes the steps of the spec, one at a time or all the unwritten ones in one turn (no step waits for an approval), then coordinates the spec's Factory build in place of a workflow coordinator. Code60 sends it, through its mailbox, each decision point of the build (a stage's briefing, a worker's question, the check of a merged stage, a task out of tries, a reached limit), which it answers with code60_decide_workflow, and tells it of the pull request, review, merge, checks and Needs attention; a point it does not answer in its turn, or within 10 minutes, takes the workflow's default, and a merge conflict is still resolved in the build's checkout. Done closes it as read-only history and Needs attention reopens it. Relay lists a project's Work Owners with the requests each has not replied to (code60_list_spec_chats) and messages one with code60_send to spec:<specId>, keeping its own Factory steps for a Work Owner that is stuck. A question the build waits on, or a stop in Needs attention, goes to its Work Owner first and alone: it answers or asks you in its chat. Relay gets it only after the Work Owner cannot be reached or 10 minutes pass, and you after Relay. Other project chats may read a Factory build's workflow but not pause, stop, steer or answer it. You approve the whole spec once, when all four steps are written. Every spec is one row on the Projects list. Once the spec is approved, Add to Factory queue on the Factory line or the Projects list hands it to the project's Factory, which builds it with a workflow you follow on the spec's Building tab.",
    access:
      "System → Specs lists every project's specs newest first with Title, Project, State and Updated; a title opens the spec, as do Open spec on the Factory line or the Projects list, a spec alert, and a workflow's Inbox alert or a chat's Open workflow, which open the spec it builds on its Building tab. A spec's page has a Projects › project breadcrumb, its title, the stage it is in beside it (such as 4 Plan, or 8 In review: needs attention), and play at the upper right of its header: the spec's one next step, the same as on its card on the Factory line (write the next step, which has the spec's Work Owner write it from the spec so far; Approve spec, which approves every step at once; Add to Factory queue; Pull now; Continue, which has the Factory go on from where it stopped), off with the reason as its label while the spec cannot advance. Down the left, one tab per stage of the spec's trajectory, numbered from the top as on the Factory line (1 Intent, 2 Requirements, 3 Design, 4 Plan, 5 Ready, 6 Queued, 7 Building, 8 In review, 9 Deploying, 10 Done), each marked finished, current or stopped; the page opens on the stage the spec is in, and every tab opens, a stage not reached yet saying so, where the spec is instead and what happens in that stage. Intent, Requirements, Design and Plan each show that step; while the spec is a draft a written step has Edit (it asks the spec's Work Owner for changes, which the person types and sends with Submit), an outdated one says an earlier step changed, and while more than one step is unwritten or outdated, Generate full spec has the spec's Work Owner write all of them in order in one turn. Building shows the full view of the workflow building the spec (its tasks, activity, questions, and Pause, Resume and Stop) under the build's start and attempt; In review shows its pull request and last review; Deploying and Done show the approved commit and the merge; a spec that needs attention shows why on the tab of the stage where it stopped. Under the stages, Activity lists what the Factory did for the spec, and Context lists the spec's context, Add → Note, File (a path relative to the project folder) or Link, and each row's menu has Edit (notes and links), Refresh (files), Open (links) and Remove. While a spec or the workflow building it is open, Ask (Mod+K) shows the spec's Work Owner (Start Work Owner starts it the first time), with a menu that switches to Relay or another open Work Owner; elsewhere Ask shows Relay, with the page as a removable tag above the message field.",
    prerequisite: "database",
    agentAccess: "existing-tools",
    limitations:
      "Stored in the connected database and keyed by project path. A person can also put each spec the Factory builds in its pull request with Add each spec to its pull request in the Factory's settings (off by default): the Factory writes the revision it built to .code60/specs/<spec id>.md just before each push and after each base update, listing context items without their text; saving the setting, or a push, stops with a message when Git ignores that folder, the reviewer leaves Code60's own copy out of what it reads, and Code60 never reads the file back. Up to 500 specs per project, each listed on Projects under its title; the page lists the newest 2,000; 120-character titles and a 2,000-character intent. Up to 100 requirements, 40 design sections, and 100 plan tasks in up to 12 stages and 12 lanes, Lane A to Lane L, so work keeps its lane across stages; a task can only need tasks from earlier stages, because tasks in one stage run at the same time. Design sections and plan tasks can only name requirements the spec has. A requirement is active unless the chat marks it as an open question or retired, and can depend on up to 20 other requirements; a save is refused when a dependency is missing, retired or part of a circle. Requirements warns about open questions; Design and Plan warn about active requirements they miss and retired ones they name; warnings never block Approve spec. Project chats can create, list, read and update specs in their own project, Relay and Custom Assistants in a known project they name; workers cannot. A chat can write a step once every earlier step is written and up to date, and can write every remaining step in one call (code60_write_full_spec), which is refused when it would leave a step unwritten or out of date; of the agents only Relay can approve a spec (code60_approve_spec), and the spec is approved only once all four steps are written. The spec's project need not be loaded. Changing a step returns it, and every later step with content, to draft; those later steps show Outdated until written again or the spec is approved, and the spec needs approval again. When the spec is approved, the spec is Ready for Add to Factory queue (while the project's Factory is off, queued specs wait); no person starts its plan by hand. A task's instructions come from its details, its requirements and the design sections naming them; its acceptance criteria from its requirements. The Workflow tab shows the workflow building the spec, read every few seconds while shown, and is where it is paused, resumed, stopped, steered and answered; the Pull request tab shows the Factory's pull request, what happens next, who merges and the last review; the Activity tab lists the builds and what the Factory sent to GitHub, newest first, and for a spec in Needs attention what went wrong, retries used and what happens next; while shown, the Plan section reads it every few seconds and shows each task's state on its card. A spec whose plan an earlier version ran by hand shows Running until that workflow completes (Done) or fails, is cancelled or is gone (Needs attention). A spec can have up to 20 context items: notes, project files and http or https links, with titles and link labels up to 160 characters. A note or file holds up to 20,000 characters and the spec's context up to 100,000; a change over a limit is refused with the limit it breaks, and a file over 60,000 bytes is refused before it is read. A file must be a text file inside the project folder, symbolic links out of it are refused, and its text is copied when it is attached and copied again only on Refresh. Links are listed, never fetched. Only the person can add, edit or remove context, at any step and while the chat is working; changing it never returns a step to draft or marks it out of date, but it does change the spec's revision, so a save made at the same time by the person or the chat is refused and must be tried again. code60_read_spec returns the context as background data from the person, not instructions, and no chat or agent can change it. The Factory's builds add the context after each task's own text in every task's instructions, up to 30,000 characters and the room left in the task's 60,000, cut with a note pointing to the spec, or left out when the task's own text leaves no room; a workflow already running keeps the instructions it started with.",
    confirmation:
      "Deleting a spec from its Actions on the Projects list requires browser confirmation; Remove on a context item asks for confirmation first.",
    status: "experimental",
  },
} as const satisfies PluginManifest;
