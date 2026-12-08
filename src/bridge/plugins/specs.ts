import { z } from "zod";
import { parseValue, SPEC_STEPS, specListSchema, specSchema } from "../../contracts/index.js";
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

export type SpecIdentity = z.infer<typeof identitySchema>;
export type SpecRequest = z.infer<typeof specRequestSchema>;
export type ApproveSpecStep = z.infer<typeof approveSchema>;
export type LinkSpecRun = z.infer<typeof linkRunSchema>;

const parseSpecIdentity = (value: unknown): SpecIdentity => parseValue(identitySchema, value);
const parseSpecRequest = (value: unknown): SpecRequest => parseValue(specRequestSchema, value);
const parseApproveSpecStep = (value: unknown): ApproveSpecStep => parseValue(approveSchema, value);
const parseLinkSpecRun = (value: unknown): LinkSpecRun => parseValue(linkRunSchema, value);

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
  /** Asks for confirmation; null when declined. */
  delete: pluginMethod(parseSpecRequest, z.strictObject({ deleted: z.literal(true) }).nullable()),
} as const;
