import { z } from "zod";
import {
  allFactoriesSchema,
  factoryLineSchema,
  factoryLineSettingsSchema,
  factoryProviderSchema,
  factoryReviewStreamSchema,
  factorySchema,
  factorySettingsSchema,
  factorySpecTokensSchema,
  factoryTokensSchema,
  factoryVerifierSchema,
  modelControlsSchema,
  modelSettingsSchema,
  parseValue,
  projectTaskBoardSchema,
} from "../../contracts/index.js";
import { pluginMethod } from "./method.js";
import { pluginProjectFields } from "./project.js";

export {
  ALL_FACTORIES_LIMIT,
  type AllFactories,
  FACTORY_BRANCH_PREFIX,
  FACTORY_CHECK_MS,
  FACTORY_DEFAULT_SETTINGS,
  FACTORY_GATE_ASKS,
  FACTORY_LABEL_BACKOFF_MINUTES,
  FACTORY_LABELS_PER_STEP,
  FACTORY_LIMITS,
  FACTORY_LINE_DEFAULTS,
  FACTORY_LINE_LIMITS,
  FACTORY_LINE_STAGES,
  FACTORY_PULL_IDLE_MINUTES,
  FACTORY_PULL_READS_PER_STEP,
  FACTORY_STAGE_LABEL_SET,
  FACTORY_STATUS_IDS,
  FACTORY_TOKEN_SPECS_LIMIT,
  FACTORY_TOOL_LIMITS,
  FACTORY_UNTRUSTED_NOTICE,
  FACTORY_WAITING_FOR_SLOT,
  FACTORY_WORKFLOW_HISTORY,
  type Factory,
  type FactoryChangeResult,
  type FactoryCheckRun,
  type FactoryGateAsk,
  type FactoryHeldStage,
  type FactoryItem,
  type FactoryLine,
  type FactoryLineGate,
  type FactoryLinePlace,
  type FactoryLineSettings,
  type FactoryLineStage,
  type FactoryRepositorySettings,
  type FactoryReview,
  type FactoryReviewInput,
  type FactoryReviewStream,
  type FactorySettings,
  type FactorySpecAction,
  type FactorySpecTokens,
  type FactoryStageLabel,
  type FactoryStatusResult,
  type FactoryTokens,
  type FactoryTokenTurn,
  type FactoryTool,
  type FactoryToolSpec,
  type FactoryVerification,
  factoryGateAskSchema,
  factoryLinePlace,
  factoryLineSettingsSchema,
  factoryProtectedPath,
  factoryRepositorySettings,
  factoryStageLabel,
  factoryStageTokens,
  factoryVerificationSchema,
  isFactoryStatus,
  isFactoryTool,
  lineDownstream,
  lineDueAt,
  lineFull,
  lineStepToWrite,
  lineUpstream,
  type ModelControls,
  type ModelSettings,
  modelSettingsSchema,
  parseFactoryToolArgs,
  renderFactoryBaseUpdate,
  renderFactoryRepair,
  VERIFICATION_LEVELS,
} from "../../contracts/index.js";

const id = z.string().uuid();

const identitySchema = z.strictObject(pluginProjectFields);
const allSchema = z.strictObject({ databaseEpoch: pluginProjectFields.databaseEpoch });
/** Turns the project's Factory on or off at `revision`; a newer revision means it changed. */
const enabledSchema = z.strictObject({
  ...pluginProjectFields,
  enabled: z.boolean(),
  revision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
});
const settingsSchema = z.strictObject({
  ...pluginProjectFields,
  settings: factorySettingsSchema,
  revision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
});
/**
 * Adds a Ready task, at `revision`, to the end of the Factory's queue, to be built with `provider`
 * or, without one, with the Factory's provider.
 */
const queueSchema = z
  .strictObject({
    ...pluginProjectFields,
    taskId: id,
    revision: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
    approvedRevision: z.number().int().positive().optional(),
    provider: factoryProviderSchema.optional(),
    verifier: factoryVerifierSchema.optional(),
    modelSettings: modelSettingsSchema.optional(),
  })
  .refine(
    (input) => !input.modelSettings || !!input.provider,
    "Choose a provider for model settings.",
  );

const modelOptionsSchema = z.strictObject({
  ...pluginProjectFields,
  provider: factoryProviderSchema,
  modelSettings: modelSettingsSchema.optional(),
});
export type FactoryModelRequest = z.infer<typeof modelOptionsSchema>;
/** Lets the Factory go on with a task in Needs attention, at `revision`. */
const resumeSchema = z.strictObject({
  ...pluginProjectFields,
  taskId: id,
  revision: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
});

/** A person saves the line's gates at `revision`; a newer revision means they changed. */
const lineSaveSchema = z.strictObject({
  databaseEpoch: pluginProjectFields.databaseEpoch,
  settings: factoryLineSettingsSchema,
  revision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
});

/** One task of the project, by ID. */
const taskSchema = z.strictObject({ ...pluginProjectFields, taskId: id });

export type FactoryIdentity = z.infer<typeof identitySchema>;
export type FactoryTaskRequest = z.infer<typeof taskSchema>;
export type AllFactoriesRequest = z.infer<typeof allSchema>;
export type SetFactoryEnabled = z.infer<typeof enabledSchema>;
export type SaveFactorySettings = z.infer<typeof settingsSchema>;
export type QueueFactoryTask = z.infer<typeof queueSchema>;
export type ResumeFactoryTask = z.infer<typeof resumeSchema>;
export type SaveFactoryLine = z.infer<typeof lineSaveSchema>;
/** Lets a spec the line's gate holds go on, at `revision`. */
export type AdvanceFactoryTask = ResumeFactoryTask;

/**
 * Methods the Factory plugin answers through `plugin-call`. Only the browser reaches them. No
 * agent tool turns a Factory on or changes its settings (SEC-2.4.1); the built-in Relay's Factory
 * tools take `queue`, `resume` and `pullNow` in-process, with the same checks (SEC-2.4.7).
 */
export const FACTORY_METHODS = {
  /** The Factory of one open or recent project. */
  get: pluginMethod(
    (value: unknown): FactoryIdentity => parseValue(identitySchema, value),
    factorySchema,
  ),
  /** Every known project whose Factory was saved, each by its stored ID. */
  listAll: pluginMethod(
    (value: unknown): AllFactoriesRequest => parseValue(allSchema, value),
    allFactoriesSchema,
  ),
  /** A person turns the Factory on or off. */
  setEnabled: pluginMethod(
    (value: unknown): SetFactoryEnabled => parseValue(enabledSchema, value),
    factorySchema,
  ),
  /** A person saves what the Factory may do. */
  saveSettings: pluginMethod(
    (value: unknown): SaveFactorySettings => parseValue(settingsSchema, value),
    factorySchema,
  ),
  modelOptions: pluginMethod(
    (value: unknown): FactoryModelRequest => parseValue(modelOptionsSchema, value),
    modelControlsSchema,
  ),
  /** A person adds a Ready task to the end of Queued; returns the project's tasks. */
  queue: pluginMethod(
    (value: unknown): QueueFactoryTask => parseValue(queueSchema, value),
    projectTaskBoardSchema,
  ),
  /**
   * A person lets the Factory go on with a task in Needs attention from where it stopped: the
   * push, the pull request, the review, the repair, the merge or the checks after it. Nothing is
   * built again. Returns the project's tasks.
   */
  resume: pluginMethod(
    (value: unknown): ResumeFactoryTask => parseValue(resumeSchema, value),
    projectTaskBoardSchema,
  ),
  /**
   * A person lets the Factory pull from its queue at its next check, without waiting out the
   * minutes between builds. It moves no task itself: the Factory's own loop starts the first
   * queued task, with every check it makes on any pull (KB-SUB-001). Returns the project's Factory.
   */
  pullNow: pluginMethod(
    (value: unknown): FactoryIdentity => parseValue(identitySchema, value),
    factorySchema,
  ),
  /**
   * What the reviewer has written so far in the review of one task that is running now, for a
   * person to watch; null when none runs. Memory only: nothing is recorded or kept after it ends.
   */
  reviewStream: pluginMethod(
    (value: unknown): FactoryTaskRequest => parseValue(taskSchema, value),
    factoryReviewStreamSchema,
  ),
  /** The line's gates, how many specs each stage holds and when each system gate last pulled. */
  line: pluginMethod(
    (value: unknown): AllFactoriesRequest => parseValue(allSchema, value),
    factoryLineSchema,
  ),
  /** A person saves the line's gates (SEC-2.4.1). */
  saveLine: pluginMethod(
    (value: unknown): SaveFactoryLine => parseValue(lineSaveSchema, value),
    factoryLineSchema,
  ),
  /**
   * A person lets a spec that a gate holds go on: the push and pull request (In review), the merge
   * (Deploying) or Done. The Factory takes that step at its next check, with every check it makes
   * on its own. Returns the project's tasks.
   */
  advance: pluginMethod(
    (value: unknown): AdvanceFactoryTask => parseValue(resumeSchema, value),
    projectTaskBoardSchema,
  ),
  /** Only specs with agents currently working. Idle specs have a count of zero. */
  workingAgents: pluginMethod(
    (value: unknown): AllFactoriesRequest => parseValue(allSchema, value),
    z.array(z.strictObject({ specId: id, count: z.number().int().positive() })).max(10_000),
  ),
  /** Estimated tokens spent building each spec the Factory built, for the line's specs. */
  tokens: pluginMethod(
    (value: unknown): AllFactoriesRequest => parseValue(allSchema, value),
    factoryTokensSchema,
  ),
  /** One spec's estimated tokens by the stage of the line it was in when they were spent. */
  specTokens: pluginMethod(
    (value: unknown): FactoryTaskRequest => parseValue(taskSchema, value),
    factorySpecTokensSchema,
  ),
} as const;
