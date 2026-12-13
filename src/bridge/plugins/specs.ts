import { z } from "zod";
import {
  parseValue,
  SPEC_STEPS,
  specContextChangesSchema,
  specContextItemInputSchema,
  specListSchema,
  specSchema,
} from "../../contracts/index.js";
import { pluginMethod } from "./method.js";
import { pluginProjectFields, validPluginProject } from "./project.js";

export {
  canApproveSpecStep,
  canWriteSpecStep,
  currentSpecStep,
  isSpecTool,
  outdatedSpecSteps,
  parseSpecToolArgs,
  renderSpecAssistant,
  renderSpecNew,
  renderSpecResync,
  renderSpecReviseStep,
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
  type SpecTool,
  type SpecToolArgs,
  type SpecToolResult,
  specContextItemSchema,
  specContextItemSize,
  specContextProblems,
  specOpenQuestions,
  specPlanRunProblems,
  specPlanWorkflow,
  specRequirementState,
  specSchema,
  specStepCoverage,
  specStepRequirementIds,
  unknownRequirementIds,
  updatedSpecStep,
} from "../../contracts/index.js";

const id = z.string().uuid();
const revision = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);

const identitySchema = z
  .strictObject(pluginProjectFields)
  .refine(validPluginProject, "Invalid project identity");
const specRequestSchema = z
  .strictObject({ ...pluginProjectFields, id })
  .refine(validPluginProject, "Invalid project identity");
/** Approves one draft step of the spec at `revision`; a newer revision means the chat changed it. */
const approveSchema = z
  .strictObject({ ...pluginProjectFields, id, revision, step: z.enum(SPEC_STEPS) })
  .refine(validPluginProject, "Invalid project identity");

/** Saves the workflow a person started from the plan of the spec at `revision`. */
const linkRunSchema = z
  .strictObject({ ...pluginProjectFields, id, revision, workflowId: id })
  .refine(validPluginProject, "Invalid project identity");

/**
 * Context requests, sent only by a person on the Specs page; chats can read context but never
 * change it. Each names the spec's `revision`, so a change made in between is not overwritten.
 */
const addContextSchema = z
  .strictObject({ ...pluginProjectFields, id, revision, item: specContextItemInputSchema })
  .refine(validPluginProject, "Invalid project identity");
const updateContextSchema = z
  .strictObject({
    ...pluginProjectFields,
    id,
    revision,
    itemId: id,
    changes: specContextChangesSchema,
  })
  .refine(validPluginProject, "Invalid project identity");
/** Refresh copies a file item's text again; Remove deletes any item. */
const contextItemRequestSchema = z
  .strictObject({ ...pluginProjectFields, id, revision, itemId: id })
  .refine(validPluginProject, "Invalid project identity");

export type SpecIdentity = z.infer<typeof identitySchema>;
export type SpecRequest = z.infer<typeof specRequestSchema>;
export type ApproveSpecStep = z.infer<typeof approveSchema>;
export type LinkSpecRun = z.infer<typeof linkRunSchema>;
export type AddSpecContext = z.infer<typeof addContextSchema>;
export type UpdateSpecContext = z.infer<typeof updateContextSchema>;
export type RefreshSpecContext = z.infer<typeof contextItemRequestSchema>;
export type RemoveSpecContext = z.infer<typeof contextItemRequestSchema>;

const parseSpecIdentity = (value: unknown): SpecIdentity => parseValue(identitySchema, value);
const parseSpecRequest = (value: unknown): SpecRequest => parseValue(specRequestSchema, value);
const parseApproveSpecStep = (value: unknown): ApproveSpecStep => parseValue(approveSchema, value);
const parseLinkSpecRun = (value: unknown): LinkSpecRun => parseValue(linkRunSchema, value);
export const parseAddSpecContext = (value: unknown): AddSpecContext =>
  parseValue(addContextSchema, value);
export const parseUpdateSpecContext = (value: unknown): UpdateSpecContext =>
  parseValue(updateContextSchema, value);
export const parseRefreshSpecContext = (value: unknown): RefreshSpecContext =>
  parseValue(contextItemRequestSchema, value);
export const parseRemoveSpecContext = (value: unknown): RemoveSpecContext =>
  parseValue(contextItemRequestSchema, value);

/** Methods the Specs plugin answers through `plugin-call`. Chats write specs through MCP tools. */
export const SPECS_METHODS = {
  /** Specs of one open or recent project, newest first. */
  list: pluginMethod(parseSpecIdentity, specListSchema),
  /** One spec with every step. */
  get: pluginMethod(parseSpecRequest, specSchema),
  /** A person approves a draft step; agents have no way to call this. */
  approve: pluginMethod(parseApproveSpecStep, specSchema),
  /** Saves the workflow that runs the approved plan, so the Plan tab can follow it. */
  linkRun: pluginMethod(parseLinkSpecRun, specSchema),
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
