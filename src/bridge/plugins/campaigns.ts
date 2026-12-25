import { z } from "zod";
import {
  CAMPAIGN_ANSWERS,
  CAMPAIGN_LIMITS,
  campaignFileEntrySchema,
  campaignFileSchema,
  campaignLimitsSchema,
  campaignSummarySchema,
  campaignTaskChangesSchema,
  campaignTaskId,
  campaignTaskSchema,
  parseValue,
} from "../../contracts/index.js";
import {
  openWithAppsSchema,
  openWithChoiceSchema,
  openWithConfirmedSchema,
  openWithOutcomeSchema,
  openWithPathsSchema,
} from "../open-with.js";
import { type PluginMethod, pluginMethod } from "./method.js";
import { pluginProjectFields } from "./project.js";

const id = z.uuid();
const path = z.string().min(1).max(1_024);
const digest = z.string().regex(/^[0-9a-f]{64}$/);
const title = z
  .string()
  .trim()
  .min(1)
  .max(CAMPAIGN_LIMITS.title)
  .refine((value) => !/[\r\n\0]/.test(value), "Use a single line");
const one = { ...pluginProjectFields, id };

const allSchema = z.strictObject({ databaseEpoch: pluginProjectFields.databaseEpoch });
const createSchema = z.strictObject({
  ...pluginProjectFields,
  /** Chosen by the browser, so a repeated request makes one campaign. */
  id,
  title,
  /** What the person asked for, kept in campaign.md so a failed first turn cannot lose it. */
  request: z.string().max(20_000).optional(),
  /** Absent, the person's defaults. */
  limits: campaignLimitsSchema.optional(),
});
const limitsSchema = z.strictObject({
  ...one,
  limits: campaignLimitsSchema,
  /** Also use them for new campaigns. */
  asDefault: z.boolean(),
});
const refreshSchema = z.strictObject(one);
const confirmSchema = z.strictObject({ ...one, actionId: id, confirmed: z.boolean() });
const renameSchema = z.strictObject({ ...one, title });
const archiveSchema = z.strictObject({ ...one, archived: z.boolean() });
const filesSchema = z.strictObject({ ...one, path: z.string().max(1_024) });
const readFileSchema = z.strictObject({ ...one, path });
const writeFileSchema = z.strictObject({
  ...one,
  path,
  text: z.string().max(512 * 1_024),
  expected: digest.nullable(),
});
const saveTaskSchema = z
  .strictObject({
    ...one,
    /** Absent for a new task. */
    taskId: campaignTaskId.optional(),
    expected: digest.optional(),
    changes: campaignTaskChangesSchema,
  })
  .refine(
    (value) => (value.taskId === undefined) === (value.expected === undefined),
    "An edit needs the version it was made from",
  )
  .refine(
    (value) => value.taskId !== undefined || value.changes.title !== undefined,
    "Give the task a title",
  );
const openWithAppsRequestSchema = z.strictObject({ ...one, paths: openWithPathsSchema });
const openWithRequestSchema = z.strictObject({
  ...one,
  paths: openWithPathsSchema,
  choice: openWithChoiceSchema,
  confirmed: openWithConfirmedSchema,
});
const answerSchema = z.strictObject({
  ...one,
  questionId: id,
  answer: z.enum(CAMPAIGN_ANSWERS),
  note: z.string().max(4_000).optional(),
});

export type VisitCampaign = z.infer<typeof refreshSchema>;
export type BriefCampaign = z.infer<typeof refreshSchema>;
export type AllCampaignsRequest = z.infer<typeof allSchema>;
export type CreateCampaign = z.infer<typeof createSchema>;
export type LimitCampaign = z.infer<typeof limitsSchema>;
export type RefreshCampaign = z.infer<typeof refreshSchema>;
export type ConfirmCampaignAction = z.infer<typeof confirmSchema>;
export type RenameCampaign = z.infer<typeof renameSchema>;
export type ArchiveCampaign = z.infer<typeof archiveSchema>;
export type CampaignFilesRequest = z.infer<typeof filesSchema>;
export type ReadCampaignFile = z.infer<typeof readFileSchema>;
export type WriteCampaignFile = z.infer<typeof writeFileSchema>;
export type SaveCampaignTask = z.infer<typeof saveTaskSchema>;
export type AnswerCampaign = z.infer<typeof answerSchema>;
export type CampaignOpenWithAppsRequest = z.infer<typeof openWithAppsRequestSchema>;
export type CampaignOpenWithRequest = z.infer<typeof openWithRequestSchema>;

const method = <S extends z.ZodType, R extends z.ZodType>(
  request: S,
  result: R,
): PluginMethod<z.output<S>, z.output<S>, z.output<R>> =>
  pluginMethod((value: unknown) => parseValue(request, value), result as z.ZodType<z.output<R>>);

/** Methods the campaigns plugin answers through `plugin-call`. */
export const CAMPAIGNS_METHODS = {
  /** Every known project's campaigns with their tasks, most recently changed first. */
  listAll: method(allSchema, z.array(campaignSummarySchema)),
  create: method(createSchema, campaignSummarySchema),
  rename: method(renameSchema, campaignSummarySchema),
  archive: method(archiveSchema, campaignSummarySchema),
  files: method(filesSchema, z.array(campaignFileEntrySchema)),
  readFile: method(readFileSchema, campaignFileSchema),
  /** The apps that can open every named workspace item. */
  openWithApps: method(openWithAppsRequestSchema, openWithAppsSchema),
  /** Opens workspace items in an app, or each in its default app. */
  openWith: method(openWithRequestSchema, openWithOutcomeSchema),
  writeFile: method(writeFileSchema, campaignFileSchema),
  saveTask: method(saveTaskSchema, campaignTaskSchema),
  /** Records the answer, and gives the message the browser sends to the Work Owner. */
  answer: method(answerSchema, z.strictObject({ message: z.string() })),
  /** The limits a new campaign starts with. */
  defaults: method(allSchema, campaignLimitsSchema),
  setLimits: method(limitsSchema, campaignSummarySchema),
  /** Reads the campaign's pull requests from GitHub again. */
  refresh: method(refreshSchema, z.null()),
  /** The person is in the campaign now; asks for a brief when they were away and it changed. */
  visit: method(refreshSchema, z.null()),
  /** Asks the Work Owner for a new brief. */
  brief: method(refreshSchema, z.null()),
  /**
   * The person's answer to one action past the limit. Confirming does exactly that action. Gives
   * the message the browser sends to the Work Owner.
   */
  confirm: method(confirmSchema, z.strictObject({ message: z.string() })),
} as const;
