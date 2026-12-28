import { z } from "zod";

// Keep code generation disabled when this module is imported directly.
z.config({ jitless: true });

export const CAMPAIGN_LIMITS = {
  title: 120,
  request: 20_000,
  taskTitle: 200,
  notes: 20_000,
  step: 300,
  steps: 100,
  links: 200,
  question: 2_000,
  /** Task folders read for one campaign. */
  tasks: 1_000,
  /** Progress boxes shown before the row shows a count instead. */
  boxes: 10,
  /** The longest daily limit is a whole day of one agent, times this many agents. */
  dailyMinutes: 24 * 60 * 10,
  /** A pull request's text, and what an agent asks a reviewer to look at. */
  pullText: 60_000,
  reviewBrief: 20_000,
  /** What is kept of a re-orientation brief. */
  brief: 8_000,
} as const;

export const CAMPAIGN_TASK_FORMAT = 1;
export const CAMPAIGN_TASK_STATUSES = [
  "open",
  "in_progress",
  "blocked",
  "done",
  "cancelled",
] as const;
export type CampaignTaskStatus = (typeof CAMPAIGN_TASK_STATUSES)[number];
export const isFinishedTask = (status: CampaignTaskStatus) =>
  status === "done" || status === "cancelled";

const line = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine((value) => !/[\r\n\0]/.test(value), "must be a single line");
/** A task's folder name, which is also its id. */
export const campaignTaskId = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]{0,79}$/, "use lowercase letters, digits and hyphens");
const runId = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/);

/** Who may own a task: the campaign's Work Owner, one of its assistants, or a subagent's run. */
export const CAMPAIGN_TASK_OWNER_KINDS = ["work_owner", "assistant", "worker"] as const;
export type CampaignTaskOwnerKind = (typeof CAMPAIGN_TASK_OWNER_KINDS)[number];
/**
 * The one agent responsible for a task. Code60 writes it from its own record of who calls,
 * never from a tool's arguments. `id` is the assistant's or the run's; the Work Owner has none.
 */
export const campaignTaskOwnerSchema = z
  .looseObject({
    kind: z.enum(CAMPAIGN_TASK_OWNER_KINDS),
    id: runId.optional(),
    /** Its name when it took the task, for the person. */
    label: z.string().max(200).optional(),
    since: z.string().max(64).optional(),
  })
  .refine(
    (owner) => (owner.kind === "work_owner") === (owner.id === undefined),
    "only an assistant or a run owner has an id",
  );
export type CampaignTaskOwner = z.infer<typeof campaignTaskOwnerSchema>;
export type CampaignTaskOwnerRef = Pick<CampaignTaskOwner, "kind" | "id">;

/**
 * How an agent names an owner in code60_tasks: `work_owner`, `assistant:<id>`, `side:<id>` or
 * `worker:<run>`. A side chat is named by its message address and kept as the owner an assistant
 * is, so saved tasks need no new kind.
 */
export const taskOwnerAddressSchema = z
  .string()
  .regex(
    /^(?:work_owner|(?:assistant|side|worker):[a-z0-9][a-z0-9-]{0,63})$/,
    "name work_owner, assistant:<id>, side:<id> or worker:<run id>",
  );
export function parseTaskOwnerAddress(address: string): CampaignTaskOwnerRef {
  const [named, id] = address.split(":") as [CampaignTaskOwnerKind | "side", string | undefined];
  const kind = named === "side" ? "assistant" : named;
  return id === undefined ? { kind } : { kind, id };
}
export const sameTaskOwner = (
  a: CampaignTaskOwnerRef | undefined,
  b: CampaignTaskOwnerRef | undefined,
): boolean => !!a && !!b && a.kind === b.kind && a.id === b.id;
/** The owner's name for the person and for agents. */
export function taskOwnerLabel(owner: CampaignTaskOwner): string {
  if (owner.kind === "work_owner") return "Work Owner";
  if (owner.label) return owner.label;
  return owner.kind === "assistant" ? "An assistant" : `Subagent ${owner.id}`;
}

// Loose objects: a field Code60 does not know is kept when the file is written again.
const step = z.looseObject({
  text: line(CAMPAIGN_LIMITS.step),
  done: z.boolean().optional(),
  agent: runId.optional(),
});
const agentLink = z.looseObject({ id: runId, label: z.string().max(200).optional() });
const fileLink = z.looseObject({ path: z.string().min(1).max(4_096) });
const pullRequestLink = z.looseObject({
  repository: z.string().min(1).max(256),
  number: z.number().int().positive(),
});

/** `tasks/<id>/task.json`, the only authoritative copy of a task. */
export const campaignTaskFileSchema = z.looseObject({
  format: z.literal(CAMPAIGN_TASK_FORMAT),
  id: campaignTaskId,
  title: line(CAMPAIGN_LIMITS.taskTitle),
  status: z.enum(CAMPAIGN_TASK_STATUSES),
  notes: z.string().max(CAMPAIGN_LIMITS.notes).optional(),
  steps: z.array(step).max(CAMPAIGN_LIMITS.steps).optional(),
  agents: z.array(agentLink).max(CAMPAIGN_LIMITS.links).optional(),
  files: z.array(fileLink).max(CAMPAIGN_LIMITS.links).optional(),
  pullRequests: z.array(pullRequestLink).max(CAMPAIGN_LIMITS.links).optional(),
  project: z.string().max(4_096).optional(),
  /** Absent when no agent has taken the task. Cleared when it is done or cancelled. */
  owner: campaignTaskOwnerSchema.optional(),
});
export type CampaignTaskFile = z.infer<typeof campaignTaskFileSchema>;

/** A task with the digest of the file it was read from, which every change must name. */
export const campaignTaskSchema = z.strictObject({
  task: campaignTaskFileSchema,
  digest: z.string(),
  modified: z.string(),
});
export type CampaignTask = z.infer<typeof campaignTaskSchema>;

const stepInput = z.strictObject({
  text: line(CAMPAIGN_LIMITS.step),
  done: z.boolean().optional(),
  agent: runId.optional(),
});
/** What a person or an agent may set on a task. `steps` replaces the whole list. */
export const campaignTaskChangesSchema = z.strictObject({
  title: line(CAMPAIGN_LIMITS.taskTitle).optional(),
  status: z.enum(CAMPAIGN_TASK_STATUSES).optional(),
  notes: z.string().max(CAMPAIGN_LIMITS.notes).optional(),
  steps: z.array(stepInput).max(CAMPAIGN_LIMITS.steps).optional(),
  files: z
    .array(z.strictObject({ path: z.string().min(1).max(4_096) }))
    .max(200)
    .optional(),
});
export type CampaignTaskChanges = z.infer<typeof campaignTaskChangesSchema>;

/** How far a campaign's agents may go without asking, in order (REQ-9.1). */
export const CAMPAIGN_AUTONOMY = ["report", "pull_request", "merge"] as const;
export type CampaignAutonomy = (typeof CAMPAIGN_AUTONOMY)[number];

/** The two things Code60 enforces for a campaign. Only a person changes them. */
export const campaignLimitsSchema = z.strictObject({
  autonomy: z.enum(CAMPAIGN_AUTONOMY),
  /** Minutes of agent time a day, over all its agents; null for no limit. */
  dailyMinutes: z.number().int().min(1).max(CAMPAIGN_LIMITS.dailyMinutes).nullable(),
});
export type CampaignLimits = z.infer<typeof campaignLimitsSchema>;
export const DEFAULT_CAMPAIGN_LIMITS: CampaignLimits = {
  autonomy: "merge",
  dailyMinutes: null,
};

/** What a campaign's agents can send to GitHub. A review is recorded with them, never limited. */
export const CAMPAIGN_ACTION_KINDS = [
  "push",
  "open",
  "edit",
  "comment",
  "rerun",
  "state",
  "merge",
  "review",
] as const;
export type CampaignActionKind = (typeof CAMPAIGN_ACTION_KINDS)[number];
/** `unknown`: no answer came back, or Code60 stopped first, so it may or may not have happened. */
export const CAMPAIGN_ACTION_STATUSES = [
  "waiting",
  "started",
  "done",
  "failed",
  "unknown",
  "declined",
  "replaced",
] as const;
export type CampaignActionStatus = (typeof CAMPAIGN_ACTION_STATUSES)[number];

/** One action past the limit, waiting for the person to confirm exactly it (REQ-9.2). */
export const campaignConfirmationSchema = z.strictObject({
  id: z.uuid(),
  kind: z.enum(CAMPAIGN_ACTION_KINDS),
  /** What the button does, such as "Merge pull request 412". */
  title: z.string(),
  /** What it is about: a pull request's title, a comment's text. */
  about: z.string().optional(),
  branch: z.string().optional(),
  commit: z.string().optional(),
  url: z.string().optional(),
  askedAt: z.string(),
});
export type CampaignConfirmation = z.infer<typeof campaignConfirmationSchema>;

const pullChecks = z.strictObject({
  state: z.enum(["success", "failure", "pending", "none"]),
  total: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative(),
  pending: z.number().int().nonnegative(),
});
/** One of the campaign's pull requests, as last read, with what was done with it (REQ-3.5). */
export const campaignPullSchema = z.strictObject({
  repository: z.string(),
  number: z.number().int().positive(),
  title: z.string(),
  branch: z.string(),
  base: z.string(),
  head: z.string(),
  state: z.enum(["open", "queued", "merged", "closed"]),
  checks: pullChecks.optional(),
  /** Opened or merged by something else than Code60's own tools. */
  openedOutside: z.boolean(),
  mergedOutside: z.boolean(),
  /**
   * The last independent review Code60 ran: of the head commit, of an earlier one, or none. A
   * merged pull request with `none` was merged without one.
   */
  review: z.enum(["approved", "changes", "earlier", "none"]),
  taskId: campaignTaskId.optional(),
  /** When GitHub says it was merged. Absent for one not merged, or merged before this was kept. */
  mergedAt: z.string().optional(),
  /** When Code60 last saved a change to this record, which is never before its merge. */
  updatedAt: z.string(),
});
export type CampaignPull = z.infer<typeof campaignPullSchema>;

/** `reply` answers a question that has no file, in the person's own words. */
export const CAMPAIGN_ANSWERS = ["approve", "disagree", "change", "reply"] as const;
export type CampaignAnswer = (typeof CAMPAIGN_ANSWERS)[number];

export const campaignQuestionSchema = z.strictObject({
  id: z.uuid(),
  question: z.string(),
  /** The workspace file shown with the question; approving keeps this exact version. */
  path: z.string().optional(),
  digest: z.string().optional(),
  askedAt: z.string(),
});
export type CampaignQuestion = z.infer<typeof campaignQuestionSchema>;

/** One campaign rule: its stable id and its text, as the person saved or approved it. */
export const campaignRuleSchema = z.strictObject({
  id: z.string(),
  text: z.string(),
  updatedAt: z.string(),
  /** Why its agents are not sent it: a check it fails, added after it was saved. */
  problem: z.string().optional(),
});
export type CampaignRule = z.infer<typeof campaignRuleSchema>;

/** One applied change to a campaign's rules (A-012). */
export const campaignRuleChangeSchema = z.strictObject({
  id: z.string(),
  at: z.string(),
  action: z.enum(["create", "update", "delete"]),
  ruleId: z.string(),
  /** The person's own edit, or a proposal they approved as it was or after editing it. */
  source: z.enum(["person", "approved", "edited"]),
  /** The agent whose proposal it was. */
  agent: z.string().optional(),
  before: z.string().optional(),
  after: z.string().optional(),
});
export type CampaignRuleChange = z.infer<typeof campaignRuleChangeSchema>;

/** A proposal whose card waits for the person, and where that card is (A-007). */
export const campaignRuleProposalSchema = z.strictObject({
  id: z.uuid(),
  action: z.enum(["create", "update", "delete"]),
  ruleId: z.string().optional(),
  /** The proposed text for a create or update; never sent to an agent before approval. */
  text: z.string().optional(),
  /** The rule's text when the proposal was made, for an update or a delete. */
  current: z.string().optional(),
  /** Pending until the person answers; stale once its rule changed first, then only declined. */
  state: z.enum(["pending", "stale"]),
  staleReason: z.enum(["changed", "deleted"]).optional(),
  agent: z.string(),
  /** The chat that holds its card: the Work Owner's, or an assistant's by id. */
  chat: z.union([
    z.strictObject({ kind: z.literal("owner") }),
    z.strictObject({ kind: z.literal("assistant"), id: z.string() }),
  ]),
  createdAt: z.string(),
});
export type CampaignRuleProposal = z.infer<typeof campaignRuleProposalSchema>;

export const campaignSummarySchema = z.strictObject({
  id: z.uuid(),
  projectId: z.uuid(),
  title: z.string(),
  archived: z.boolean(),
  createdAt: z.string(),
  updatedAt: z.string(),
  tasks: z.array(campaignTaskSchema),
  /** Task folders whose file could not be read, with why. */
  unreadable: z.array(z.strictObject({ id: z.string(), problem: z.string() })),
  questions: z.array(campaignQuestionSchema),
  limits: campaignLimitsSchema,
  /** Agent time today, counted only while there is a limit. */
  minutesToday: z.number().int().nonnegative().optional(),
  confirmations: z.array(campaignConfirmationSchema),
  pullRequests: z.array(campaignPullSchema),
  /** The Work Owner's last re-orientation brief (REQ-6.1). */
  brief: z.strictObject({ text: z.string(), at: z.string() }).optional(),
  /** A new brief is asked for and not written yet. */
  briefing: z.enum(["waiting", "writing"]).nullable(),
  /** An independent review runs now. */
  reviewing: z.boolean(),
  /** The campaign's rules, in order. */
  rules: z.array(campaignRuleSchema),
  /** Applied changes to them, newest first. */
  ruleHistory: z.array(campaignRuleChangeSchema),
  /** Proposals whose cards wait for the person, oldest first. */
  ruleProposals: z.array(campaignRuleProposalSchema),
  /** The workspace folder is missing or could not be read. */
  problem: z.string().optional(),
});
export type CampaignSummary = z.infer<typeof campaignSummarySchema>;

export const campaignFileEntrySchema = z.strictObject({
  path: z.string(),
  directory: z.boolean(),
  modified: z.string(),
});
export type CampaignFileEntry = z.infer<typeof campaignFileEntrySchema>;
export const campaignFileSchema = z.strictObject({
  path: z.string(),
  text: z.string(),
  digest: z.string(),
  modified: z.string(),
});
export type CampaignFile = z.infer<typeof campaignFileSchema>;

/** Whether the campaign has used up today's agent time, so no further turns start. */
export const timeReached = (
  summary: Pick<CampaignSummary, "minutesToday"> & { limits: CampaignLimits },
): boolean =>
  summary.limits.dailyMinutes !== null &&
  (summary.minutesToday ?? 0) >= summary.limits.dailyMinutes;

/** Steps done and in all, for a task's progress. */
export function taskProgress(task: Pick<CampaignTaskFile, "steps">) {
  const steps = task.steps ?? [];
  return { done: steps.filter((entry) => entry.done === true).length, total: steps.length };
}
