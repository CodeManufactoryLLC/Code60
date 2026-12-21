import { z } from "zod";
import {
  allSpecsSchema,
  capabilityFileActionSchema,
  capabilityFilesResultSchema,
  parseValue,
  specContextChangesSchema,
  specContextItemInputSchema,
  specListSchema,
  specSchema,
  specTaskSchema,
} from "../../contracts/index.js";
import { pluginMethod } from "./method.js";
import { pluginProjectFields } from "./project.js";

export {
  ALL_SPECS_LIMIT,
  type AllSpecs,
  CAPABILITY_FILE_TOOL,
  type CapabilityFileAction,
  type CapabilityFilesResult,
  canApproveSpec,
  canWriteSpecStep,
  fullSpecSteps,
  isSpecTool,
  nextSpecStepToWrite,
  OUTCOME_STEPS,
  outcomeRequirements,
  outcomeRevision,
  outcomeTasks,
  outdatedSpecSteps,
  type ProjectSpecSummary,
  parseSpecToolArgs,
  projectRequirements,
  renderRequirements,
  renderSpecGateRequest,
  renderSpecReviseStep,
  renderSpecWriteRest,
  renderSpecWriteStep,
  SPEC_LANES,
  SPEC_LIMITS,
  SPEC_REQUIREMENT_STATE_LABELS,
  SPEC_STEP_LABELS,
  SPEC_STEPS,
  type Spec,
  type SpecContextChanges,
  type SpecContextItem,
  type SpecContextItemInput,
  type SpecContextKind,
  type SpecList,
  type SpecPlan,
  type SpecPlanTask,
  type SpecRequirement,
  type SpecRequirementState,
  type SpecStep,
  type SpecSteps,
  type SpecSummary,
  type SpecTask,
  type SpecTool,
  type SpecToolArgs,
  type SpecToolResult,
  specContextItemInputSchema,
  specContextItemSchema,
  specContextItemSize,
  specContextPathSchema,
  specContextProblems,
  specFileMarkdown,
  specFilePath,
  specOpenQuestions,
  specPlanRunProblems,
  specPlanWorkflow,
  specRequirementState,
  specSchema,
  specStepCoverage,
  specStepRequirementIds,
  specStepsApproved,
  unknownRequirementIds,
  updatedSpecStep,
} from "../../contracts/index.js";

const id = z.string().uuid();
const revision = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);

const identitySchema = z.strictObject(pluginProjectFields);
/** A read of every known project's specs names only the database it expects. */
const allSchema = z.strictObject({ databaseEpoch: pluginProjectFields.databaseEpoch });
const specRequestSchema = z.strictObject({ ...pluginProjectFields, id });
/** Approves the whole spec at `revision`; a newer revision means the chat changed it. */
const filesRequest = z.strictObject({
  ...pluginProjectFields,
  operation: capabilityFileActionSchema,
});
const revealRequest = z.strictObject({ ...pluginProjectFields, id, path: z.string().max(1024) });
export type FilesRequest = z.infer<typeof filesRequest>;
export type RevealRequest = z.infer<typeof revealRequest>;
const approveSchema = z.strictObject({ ...pluginProjectFields, id, revision });

/** Saves the workflow a person started from the plan of the spec at `revision`. */
const linkRunSchema = z.strictObject({ ...pluginProjectFields, id, revision, workflowId: id });
/** Asks which spec a workflow builds; names only the database it expects. */
const workflowSpecRequestSchema = z.strictObject({
  databaseEpoch: pluginProjectFields.databaseEpoch,
  workflowId: id,
});
/** The spec a workflow builds, in its project named by stored ID; null when it builds none. */
const workflowSpecSchema = z.strictObject({ projectId: id, specId: id }).nullable();

/**
 * Context requests, sent only by a person on the Specs page; chats can read context but never
 * change it. Each names the spec's `revision`, so a change made in between is not overwritten.
 */
const addContextSchema = z.strictObject({
  ...pluginProjectFields,
  id,
  revision,
  item: specContextItemInputSchema,
});
const updateContextSchema = z.strictObject({
  ...pluginProjectFields,
  id,
  revision,
  itemId: id,
  expected: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .optional(),
  changes: specContextChangesSchema,
});
/** Refresh copies a file item's text again; Remove deletes any item. */
const contextItemRequestSchema = z.strictObject({
  ...pluginProjectFields,
  id,
  revision,
  itemId: id,
});

export type SpecIdentity = z.infer<typeof identitySchema>;
export type AllSpecsRequest = z.infer<typeof allSchema>;
export type SpecRequest = z.infer<typeof specRequestSchema>;
export type ApproveSpec = z.infer<typeof approveSchema>;
export type LinkSpecRun = z.infer<typeof linkRunSchema>;
export type WorkflowSpecRequest = z.infer<typeof workflowSpecRequestSchema>;
export type WorkflowSpec = z.infer<typeof workflowSpecSchema>;
export type AddSpecContext = z.infer<typeof addContextSchema>;
export type UpdateSpecContext = z.infer<typeof updateContextSchema>;
const refreshContextSchema = contextItemRequestSchema.extend({
  expected: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .optional(),
});
export type RefreshSpecContext = z.infer<typeof refreshContextSchema>;
export type RemoveSpecContext = z.infer<typeof contextItemRequestSchema>;

const parseSpecIdentity = (value: unknown): SpecIdentity => parseValue(identitySchema, value);
const parseAllSpecsRequest = (value: unknown): AllSpecsRequest => parseValue(allSchema, value);
const parseSpecRequest = (value: unknown): SpecRequest => parseValue(specRequestSchema, value);
const parseApproveSpec = (value: unknown): ApproveSpec => parseValue(approveSchema, value);
const parseLinkSpecRun = (value: unknown): LinkSpecRun => parseValue(linkRunSchema, value);
const parseWorkflowSpecRequest = (value: unknown): WorkflowSpecRequest =>
  parseValue(workflowSpecRequestSchema, value);
export const parseAddSpecContext = (value: unknown): AddSpecContext =>
  parseValue(addContextSchema, value);
export const parseUpdateSpecContext = (value: unknown): UpdateSpecContext =>
  parseValue(updateContextSchema, value);
export const parseRefreshSpecContext = (value: unknown): RefreshSpecContext =>
  parseValue(refreshContextSchema, value);
export const parseRemoveSpecContext = (value: unknown): RemoveSpecContext =>
  parseValue(contextItemRequestSchema, value);

/** Methods the Specs plugin answers through `plugin-call`. Chats write specs through MCP tools. */
export const SPECS_METHODS = {
  /** Specs of one open or recent project, newest first. */
  list: pluginMethod(parseSpecIdentity, specListSchema),
  /** Specs of every project the database knows, newest first, each naming its project. */
  listAll: pluginMethod(parseAllSpecsRequest, allSpecsSchema),
  /** One spec with every step. */
  get: pluginMethod(parseSpecRequest, specSchema),
  files: pluginMethod(
    (input: unknown) => parseValue(filesRequest, input),
    capabilityFilesResultSchema,
  ),
  reveal: pluginMethod((input: unknown) => parseValue(revealRequest, input), z.boolean()),
  /** The spec's task and whether its project's Factory is on. */
  task: pluginMethod(parseSpecRequest, specTaskSchema),
  /**
   * A person approves the spec, every step at once. This bridge method is the person's path; the
   * built-in Relay approves through its own tool and the line through its gate, and each is
   * recorded as the approver.
   */
  approve: pluginMethod(parseApproveSpec, specSchema),
  /** The person decides a particular held proposal from Work Owner chat. */
  decideAmendment: pluginMethod(
    (input: unknown) =>
      parseValue(
        z.strictObject({
          ...pluginProjectFields,
          id,
          proposal: id,
          revision,
          choice: z.enum(["approved", "declined"]),
        }),
        input,
      ),
    z.boolean(),
  ),
  /** Saves the workflow that runs the approved plan, so the spec page can follow it. */
  linkRun: pluginMethod(parseLinkSpecRun, specSchema),
  /**
   * The spec a workflow builds: the Factory's current build of it, or the run a person started
   * from its plan. A known project only; null otherwise.
   */
  ofWorkflow: pluginMethod(parseWorkflowSpecRequest, workflowSpecSchema),
  /**
   * Context: a person adds, edits, refreshes or removes a note, project file or link. Chats can
   * read context through code60_read_spec but have no tool that changes it.
   */
  addContext: pluginMethod(parseAddSpecContext, specSchema),
  updateContext: pluginMethod(parseUpdateSpecContext, specSchema),
  refreshContext: pluginMethod(parseRefreshSpecContext, specSchema),
  removeContext: pluginMethod(parseRemoveSpecContext, specSchema),
  /** Asks for confirmation; null when declined. */
  delete: pluginMethod(parseSpecRequest, z.strictObject({ deleted: z.literal(true) }).nullable()),
} as const;
