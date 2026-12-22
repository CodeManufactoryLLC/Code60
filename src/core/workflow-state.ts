import { z } from "zod";
import {
  factoryVerificationSchema,
  isStagedWorkflow,
  modelSettingsSchema,
  ownerReviewSchema,
  WORKFLOW_PARALLEL_LIMIT,
  type WorkflowSnapshot,
  workflowStageProblems,
  workflowTaskPlacementShape,
} from "../contracts/index.js";
import type { PauseAt } from "./kernel/index.js";
import type { RunRecord } from "./types.js";

/**
 * What a workflow is: its plan, the saved state of the run and of each task, and the questions
 * that state answers. Nothing here starts an agent, touches Git or writes a file. The fields
 * marked read-only change only in `transition` (`workflow-machine.ts`).
 */

z.config({ jitless: true });

const text = z.string().trim().min(1).max(65_536);
const providerSchema = z.string().trim().min(1).max(128);
export const taskSchema = z.strictObject({
  name: z.string().trim().min(1).max(160),
  instructions: text,
  verify: text,
  checks: z.array(text).max(30).optional(),
  ...workflowTaskPlacementShape,
});
/** A workflow plan as started and as saved in workflow state. */
export const planSchema = z
  .strictObject({
    repository: text,
    provider: providerSchema,
    modelSettings: modelSettingsSchema.optional(),
    verification: factoryVerificationSchema.optional(),
    tasks: z.array(taskSchema).min(1).max(100),
    confirmed: z.literal(true),
    idempotencyKey: z.string().min(1).max(256),
    repairs: z.number().int().min(0).max(30).default(2),
    retries: z.number().int().min(0).max(30).default(2),
    /** Automatic continues per task attempt after turns that stop at a limit; 0 is off. */
    autoContinues: z.number().int().min(0).max(30).default(3),
    autoApprove: z.boolean().default(true),
    /** Nobody answers: a permission the plan does not allow is denied, never asked. */
    unattended: z.boolean().default(false),
    /**
     * Who decides when a limit is reached. By default the run does, by its own judgement: its
     * coordinator, or the engine's fixed rule when no coordinator answers. When true, the person
     * is asked every time. Only the person sets this.
     */
    askAtLimits: z.boolean().default(false),
    /** Minutes one worker or verifier turn may run; 0 means no limit. */
    turnTimeoutMinutes: z.number().int().min(0).max(1_440).default(0),
    /** Minutes of active running time for the whole workflow; 0 means no limit. */
    workflowTimeoutMinutes: z.number().int().min(0).max(10_080).default(0),
    /**
     * Where the agents work (K7): `direct` in the repository itself, or `worktree` in a worktree
     * the engine creates for this workflow. Workflows saved before this choice existed are direct.
     */
    workspace: z.enum(["direct", "worktree"]).default("direct"),
    /**
     * For a plan with stages in the `direct` workspace: the `code60/*` branch checked out in
     * `repository`, which the caller created for this workflow. It is the integration branch.
     */
    integrationBranch: z
      .string()
      .regex(/^code60\/[A-Za-z0-9][A-Za-z0-9._-]*$/)
      .optional(),
    /** A coordinating agent takes part in a plan with stages. */
    coordinator: z.boolean().optional(),
    /**
     * The provider of the verifier and of the coordinator, when it is not `provider`. The worker
     * always uses `provider`.
     */
    agents: z
      .strictObject({ verifier: providerSchema.optional(), coordinator: providerSchema.optional() })
      .optional(),
    /** How many tasks are worked on at the same time; the engine's limit when absent. */
    maxParallel: z.number().int().min(1).max(WORKFLOW_PARALLEL_LIMIT).optional(),
  })
  .superRefine((plan, context) => {
    // Stages, lanes and needs.
    for (const message of workflowStageProblems(plan.tasks))
      context.addIssue({ code: "custom", message });
    if (
      isStagedWorkflow(plan.tasks) &&
      plan.workspace !== "worktree" &&
      plan.integrationBranch === undefined
    )
      context.addIssue({
        code: "custom",
        message: "A plan with stages runs in its own worktree. Choose the worktree workspace.",
      });
    if (plan.coordinator && !isStagedWorkflow(plan.tasks))
      context.addIssue({ code: "custom", message: "A coordinator needs a plan with stages." });
    if (plan.agents?.coordinator !== undefined && !plan.coordinator)
      context.addIssue({
        code: "custom",
        message: "A provider for the coordinator needs a plan with a coordinator.",
      });
  });
/** Check commands a person saved, as the backend hands them to a start. */
export const trustedChecksSchema = z.array(text).max(30);
export type WorkflowEnginePlan = z.output<typeof planSchema>;
export type WorkflowEnginePlanInput = z.input<typeof planSchema>;
export type PlanTask = WorkflowEnginePlan["tasks"][number];

export type Status = WorkflowSnapshot["status"];
export type TaskState = WorkflowSnapshot["tasks"][number]["state"];
export type Accepted = WorkflowSnapshot["accepted"][number];
export type Question = NonNullable<WorkflowSnapshot["decision"]> & {
  /** The choice taken when the Work Owner gives no usable decision. */
  fallback?: string | undefined;
};
export type Role = "worker" | "verifier";

/** Steps of delivery one run records. */
export const DELIVERY_STEPS = 50;

const questionSchema = z.object({
  id: z.string(),
  text: z.string(),
  options: z.array(z.object({ id: z.string(), name: z.string() })).optional(),
  /** What the caller can do next, offered to whoever answers; never a permission (REQ-1.7). */
  choices: z
    .array(z.object({ id: z.string(), label: z.string(), detail: z.string().optional() }))
    .optional(),
  /** What the stopped step found, shown under the question. */
  findings: z.string().optional(),
  /** The choice taken when the Work Owner gives no usable decision. */
  fallback: z.string().optional(),
  ownerReview: ownerReviewSchema.optional(),
});
/** An answer the engine recorded: its text, and for a question with choices the choice and note. */
const answerSchema = z.object({
  id: z.string(),
  answer: z.string(),
  choice: z.string().optional(),
  /** The chosen choice's label as the question offered it; absent in older saves. */
  label: z.string().optional(),
  note: z.string().optional(),
});
type RecordedAnswer = z.output<typeof answerSchema>;
/** The fields one task's worker and verifier loop works with. */
const cursorShape = {
  phase: z.enum(["worker", "verifier"]),
  generation: z.number().int().min(0),
  repairsUsed: z.number().int().min(0),
  worker: z.string().optional(),
  verifier: z.string().optional(),
  childRuns: z
    .object({ worker: z.string().optional(), verifier: z.string().optional() })
    .optional(),
  /** Private Git tree before this task or its latest repair. */
  roundBase: z.string().optional(),
  candidate: z.object({ summary: z.string(), revision: z.string() }).optional(),
  feedback: z.string(),
  messages: z.array(z.string()),
  question: questionSchema.optional(),
  questionKind: z.enum(["scope", "permission", "rounds"]).optional(),
  guidance: z.array(z.string()),
  /** Replies in a row that could not be read; a reply that can be read sets it back to 0. */
  formatErrors: z.number().int().min(0),
  resumed: z
    .object({
      pausedAt: z.string(),
      turnCutShort: z.boolean(),
      changed: z.array(z.string()).optional(),
      changedCount: z.number().int().optional(),
    })
    .optional(),
};
const sharedShape = {
  amendment: z
    .object({ id: z.string(), state: z.enum(["pending", "approved", "declined"]) })
    .optional(),
  agentTime: z
    .partialRecord(
      z.enum(["worker", "verifier", "coordinator", "owner", "delegate", "reviewer"]),
      z.number().int().nonnegative(),
    )
    .optional(),
  workerChange: z.string().optional(),
  budgetKey: z.string().optional(),
  plan: planSchema,
  initialPlan: planSchema.optional(),
  planRevision: z.number().int().optional(),
  baseline: z.string(),
  status: z.enum([
    "running",
    "needs_input",
    "pausing",
    "paused",
    "completed",
    "failed",
    "cancelled",
  ]),
  accepted: z.array(z.unknown()),
  lastAnswer: answerSchema.optional(),
  /** The answer to the last delivery question, kept until a delivery step asks again. */
  deliveryAnswer: answerSchema.optional(),
  failure: z.string().optional(),
  attempts: z.array(z.string()),
  pauseAt: z.enum(["turnEnd", "now"]).optional(),
  /** The lane worktrees of a staged plan that exist now, by lane name. */
  lanes: z
    .record(
      z.string(),
      z.object({ path: z.string(), branch: z.string(), prepared: z.literal(true).optional() }),
    )
    .optional(),
  /** The stages whose merged work passed the coordinator's check, or the person let pass. */
  checked: z.array(z.number().int()).optional(),
  /** The stage check in progress: repairs it has asked for, and its question to the person. */
  barrier: z
    .object({
      stage: z.number().int(),
      repairs: z.number().int().min(0),
      question: questionSchema.optional(),
    })
    .optional(),
  /** Minutes of active running time the person allowed beyond the plan's workflow time limit. */
  extraMinutes: z.number().int().min(0).optional(),
  /** Check commands a person saved, which the engine runs itself; never taken from the plan. */
  trustedChecks: z.array(text).max(30).optional(),
  /** The setup command a person saved, which the engine runs once in each folder agents work in. */
  trustedPrepare: text.optional(),
  /** The setup command ran in the workflow's checkout, where the tasks of a plan without lanes work. */
  preparedCheckout: z.literal(true).optional(),
  /**
   * Why the engine paused the workflow for the person, and its question: the workflow reached
   * its time limit, or a provider could not be used.
   */
  hold: z
    .object({ kind: z.enum(["time", "provider", "delivery"]), question: questionSchema })
    .optional(),
  /** What was done with the run's finished work (push, pull request, review, merge), oldest first. */
  delivery: z
    .array(z.object({ stage: z.string(), note: z.string(), at: z.string() }))
    .max(DELIVERY_STEPS)
    .optional(),
  /** How often each delivery step was taken again by the run's own decision. */
  deliveryTries: z.record(z.string(), z.number().int().min(0)).optional(),
  /** Sequence number of the workflow's last event when the record was written. */
  cursor: z.number().int().min(0).default(0),
};
/**
 * One task's state. `pending`: not started. `active`: the engine has
 * begun it. `accepted`: the task passed its configured checks. `failed`: it used up its retries.
 */
const slotSchema = z.object({
  state: z.enum(["pending", "active", "accepted", "failed"]),
  ...cursorShape,
  /** Why the task failed, while the other tasks of its stage finish (section 2.7). */
  failure: z.string().optional(),
  /** The task's workspace as it was when the workflow was paused. */
  pauseBaseline: z.string().optional(),
  /** What the coordinator told this task's worker when its stage started. */
  briefing: z.string().optional(),
  /** Automatic continues after a limited turn used in this attempt; absent in older records. */
  autoContinues: z.number().int().min(0).default(0),
  /** Fresh-session retries the person allowed this task beyond the plan's. */
  extraRetries: z.number().int().min(0).optional(),
  /** The id of this task's question that asks the person for more retries. */
  retryQuestion: z.string().optional(),
  /** Questions this task's agents decided themselves in a run nobody attends. */
  unattendedQuestions: z.number().int().min(0).optional(),
});
type SlotData = z.infer<typeof slotSchema>;
/**
 * One task's saved state. Its lists take new entries anywhere; every other field changes only
 * in `transition`, so the engine cannot move a task from one state to another by assignment.
 */
export type TaskSlot = Readonly<Omit<SlotData, "messages" | "guidance">> &
  Pick<SlotData, "messages" | "guidance">;

/**
 * The workflow fields of a parent run record. The kernel stores them
 * and never reads them. Sessions, time and the pause live in the record's own fields.
 */
const storedSchema = z
  .object({ ...sharedShape, slots: z.array(slotSchema) })
  .refine((stored) => stored.slots.length === stored.plan.tasks.length);
/** Workflows saved before task slots: one cursor for the whole workflow. */
const singleCursorSchema = z.object({
  ...sharedShape,
  ...cursorShape,
  index: z.number().int().min(0),
});

/** A standalone plan cannot turn off independent verification. */
export function skipsVerification(run: StoredRun): boolean {
  return !!run.agentTime && run.plan.verification?.skipIndependentVerification === true;
}

/** Only a Factory build can opt into reusing a verifier within a task. */
export function reuseVerifier(run: StoredRun): boolean {
  return !!run.agentTime && run.plan.verification?.newVerifierPerRound === false;
}

export const newSlot = (): TaskSlot => ({
  state: "pending",
  phase: "worker",
  generation: 0,
  repairsUsed: 0,
  feedback: "",
  messages: [],
  guidance: [],
  formatErrors: 0,
  autoContinues: 0,
});

/** Reads saved workflow fields; a single-cursor workflow becomes one slot per task. */
export function parseStored(value: unknown): z.infer<typeof storedSchema> | undefined {
  const current = storedSchema.safeParse(value, { jitless: true });
  if (current.success) return current.data;
  const old = singleCursorSchema.safeParse(value, { jitless: true });
  if (!old.success) return undefined;
  const {
    index,
    phase,
    generation,
    repairsUsed,
    worker,
    verifier,
    childRuns,
    candidate,
    feedback,
    messages,
    question,
    questionKind,
    guidance,
    formatErrors,
    resumed,
    ...shared
  } = old.data;
  const cursor: TaskSlot = {
    state: "active",
    phase,
    generation,
    repairsUsed,
    feedback,
    messages,
    guidance,
    formatErrors,
    autoContinues: 0,
    ...(worker === undefined ? {} : { worker }),
    ...(verifier === undefined ? {} : { verifier }),
    ...(childRuns === undefined ? {} : { childRuns }),
    ...(candidate === undefined ? {} : { candidate }),
    ...(question === undefined ? {} : { question }),
    ...(questionKind === undefined ? {} : { questionKind }),
    ...(resumed === undefined ? {} : { resumed }),
  };
  return {
    ...shared,
    slots: shared.plan.tasks.map((_, at) =>
      at < index ? { ...newSlot(), state: "accepted" } : at === index ? cursor : newSlot(),
    ),
  };
}

/**
 * One workflow as the engine holds it. The read-only fields are the workflow's state: they
 * change only in `transition`. The others are the engine's own bookkeeping.
 */
export interface StoredRun {
  readonly amendment?: { id: string; state: "pending" | "approved" | "declined" };
  id: string;
  readonly plan: WorkflowEnginePlan;
  readonly initialPlan?: WorkflowEnginePlan;
  readonly planRevision?: number;
  baseline: string;
  /** One per task of the plan, in plan order. */
  readonly slots: readonly TaskSlot[];
  readonly status: Status;
  readonly accepted: readonly Accepted[];
  readonly lastAnswer?: RecordedAnswer;
  readonly deliveryAnswer?: RecordedAnswer;
  readonly failure?: string;
  readonly attempts: readonly string[];
  /** A pause was requested and has not completed. */
  readonly pauseAt?: PauseAt;
  /** `prepared` once the saved setup command ran in the lane's worktree. */
  lanes?: Record<string, { path: string; branch: string; prepared?: true }>;
  readonly checked?: readonly number[];
  readonly barrier?: { stage: number; repairs: number; question?: Question };
  readonly extraMinutes?: number;
  /**
   * Check commands a person saved (the Factory's check command), given by the backend when the
   * run started. The engine runs these itself before accepting the task; nothing in the plan, which
   * agents may write or extend, ever adds to them or is run.
   */
  readonly trustedChecks?: readonly string[];
  /**
   * The setup command a person saved (the Factory's), given by the backend when the run started.
   * The engine runs it once in each folder agents work in (a lane's worktree, or the checkout of
   * a plan without lanes), before an agent works there.
   */
  readonly trustedPrepare?: string;
  preparedCheckout?: true;
  readonly hold?: { kind: "time" | "provider" | "delivery"; question: Question };
  delivery?: { stage: string; note: string; at: string }[];
  deliveryTries?: Record<string, number>;
  cursor: number;
  // The fields below are saved as the run record's own fields.
  /** The directory the agents work in: the repository, or this workflow's worktree. */
  checkout: string;
  base?: string;
  branch?: string;
  startedAt: string;
  readonly endedAt?: string;
  turns: number;
  children: string[];
  readonly pause?: NonNullable<RunRecord["pause"]>;
  /** Milliseconds spent running, excluding pauses and waits for operator input. */
  activeMs?: number;
  agentTime?: import("./agent-budget.js").Spending;
  readonly workerChange?: string;
  readonly budgetKey?: string;
}

export const isTerminal = (status: Status): boolean =>
  status === "completed" || status === "failed" || status === "cancelled";

/** True while the workflow's tasks may be worked on. */
export const isWorking = (status: Status): boolean =>
  status === "running" || status === "needs_input";

export const stageOf = (task: { stage?: number | undefined } | undefined): number =>
  task?.stage ?? 0;

/** The first task that is not accepted, or -1 when every task is. */
export const currentIndex = (run: StoredRun): number =>
  run.slots.findIndex((slot) => slot.state !== "accepted");

export const activeSlots = (run: StoredRun): TaskSlot[] =>
  run.slots.filter((slot) => slot.state === "active");

/** The tasks a pause concerns: those being worked on, else the task that runs next. */
export function pausedSlots(run: StoredRun): TaskSlot[] {
  const active = activeSlots(run);
  const next = run.slots[currentIndex(run)];
  return active.length > 0 ? active : next ? [next] : [];
}

export function taskState(run: StoredRun, status: Status, index: number): TaskState {
  const slot = run.slots[index];
  if (!slot || slot.state === "accepted" || status === "completed") return "accepted";
  if (slot.state === "failed") return "failed";
  const current = slot.state === "active" || index === currentIndex(run);
  if (status !== "running" && status !== "needs_input") return current ? status : "pending";
  if (slot.question) return "needs_input";
  if (!current) return "pending";
  if (status === "needs_input") return "needs_input";
  if (slot.phase === "verifier" && !skipsVerification(run)) return "verifying";
  return slot.repairsUsed > 0 ? "repairing" : "implementing";
}

/** The earliest finished stage that still waits for the coordinator's check. */
export function barrierStage(run: StoredRun): number | undefined {
  if (!run.plan.coordinator) return undefined;
  const stages = [...new Set(run.plan.tasks.map(stageOf))].sort((a, b) => a - b);
  for (const stage of stages) {
    const done = run.slots.every(
      (slot, at) => stageOf(run.plan.tasks[at]) !== stage || slot.state === "accepted",
    );
    if (!done) return undefined;
    if (!run.checked?.includes(stage)) return stage;
  }
  return undefined;
}

/**
 * The tasks that may be worked on now: the unfinished tasks of the earliest unfinished stage,
 * or the next task of a plan without stages. A task that failed or waits for an answer is
 * left out, and no later stage starts before the stage is accepted (the stage barrier).
 */
export function readySlots(run: StoredRun): TaskSlot[] {
  // No task starts while a finished stage waits for the coordinator's check.
  if (barrierStage(run) !== undefined) return [];
  const stage = (slot: TaskSlot) => run.plan.tasks[run.slots.indexOf(slot)]?.stage ?? 0;
  const open = run.slots.filter((slot) => slot.state !== "accepted");
  const first = open[0];
  if (!first) return [];
  const now = isStagedWorkflow(run.plan.tasks)
    ? open.filter((slot) => stage(slot) === Math.min(...open.map(stage)))
    : [first];
  return now.filter((slot) => slot.state !== "failed" && !slot.question);
}

/** The fresh-session retries a task may use: the plan's, and those the person allowed since. */
export const retriesAllowed = (run: StoredRun, slot: TaskSlot): number =>
  run.plan.retries + (slot.extraRetries ?? 0);

/** Fresh-session retries one answer of the person adds to a task that used its own up. */
export const retryStep = (plan: WorkflowEnginePlan): number => Math.max(1, plan.retries);

/** The workflow's time limit now: the plan's, and the minutes allowed since. */
export function timeLimitMinutes(run: StoredRun): number {
  const planned = run.plan.workflowTimeoutMinutes;
  return planned > 0 ? planned + (run.extraMinutes ?? 0) : 0;
}

/** Replies in a row one role of a task may send that cannot be read, before the task gives up. */
export const formatRetries = (plan: WorkflowEnginePlan): number => plan.repairs;
