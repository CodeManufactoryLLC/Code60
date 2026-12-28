import { z } from "zod";
import {
  CAMPAIGN_ANSWERS,
  CAMPAIGN_LIMITS,
  CAMPAIGN_RULE_LIMITS,
  type CampaignRuleTool,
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
  htmlPreviewPathSchema,
  htmlPreviewSchema,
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
const ruleId = z.string().min(1).max(64);
const ruleText = z.string().min(1).max(CAMPAIGN_RULE_LIMITS.rule);
/**
 * The person's own change on the Rules card (A-001). An edit or delete names the text it was
 * made from, so a change saved meanwhile is never overwritten unseen.
 */
const saveRuleSchema = z.discriminatedUnion("action", [
  z.strictObject({ ...one, action: z.literal("create"), text: ruleText }),
  z.strictObject({
    ...one,
    action: z.literal("update"),
    ruleId,
    text: ruleText,
    expected: z.string(),
  }),
  z.strictObject({ ...one, action: z.literal("delete"), ruleId, expected: z.string() }),
]);
/** The person's answer to a rule proposal's card, with the text as they last edited it. */
const answerRuleSchema = z.strictObject({
  ...one,
  proposalId: id,
  outcome: z.enum(["approve", "edit", "decline"]),
  text: ruleText.optional(),
  note: z.string().max(CAMPAIGN_RULE_LIMITS.note).optional(),
});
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
const htmlPreviewRequestSchema = z.strictObject({ ...one, path: htmlPreviewPathSchema });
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
export type SaveCampaignRule = z.infer<typeof saveRuleSchema>;
export type AnswerCampaignRule = z.infer<typeof answerRuleSchema>;
export type ArchiveCampaign = z.infer<typeof archiveSchema>;
export type CampaignFilesRequest = z.infer<typeof filesSchema>;
export type ReadCampaignFile = z.infer<typeof readFileSchema>;
export type WriteCampaignFile = z.infer<typeof writeFileSchema>;
export type SaveCampaignTask = z.infer<typeof saveTaskSchema>;
export type AnswerCampaign = z.infer<typeof answerSchema>;
export type CampaignOpenWithAppsRequest = z.infer<typeof openWithAppsRequestSchema>;
export type CampaignOpenWithRequest = z.infer<typeof openWithRequestSchema>;
export type CampaignHtmlPreviewRequest = z.infer<typeof htmlPreviewRequestSchema>;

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
  /** Serves a workspace HTML file, and the files beside it, as a page. */
  htmlPreview: method(htmlPreviewRequestSchema, htmlPreviewSchema),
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
  /** The person adds, edits or deletes a rule on the Rules card; no card is shown (A-001). */
  saveRule: method(saveRuleSchema, campaignSummarySchema),
  /**
   * The person approves, edits then approves, or declines a rule proposal. Code60 tells the
   * proposing agent the outcome itself.
   */
  answerRule: method(answerRuleSchema, campaignSummarySchema),
} as const;

/** One change to a campaign's rules, as the person saved it or approved it. */
export type RuleEdit =
  | { action: "create"; text: string }
  | { action: "update"; ruleId: string; text: string }
  | { action: "delete"; ruleId: string };

const proposedRuleId = z.string().trim().min(1).max(64);
const proposeArgs = z
  .strictObject({
    action: z.enum(["create", "update", "delete", "withdraw"]),
    rule: proposedRuleId.optional(),
    text: z.string().optional(),
    proposal: z.string().trim().min(1).max(64).optional(),
  })
  .transform((args, context) => {
    const fail = (message: string) => {
      context.addIssue({ code: "custom", message });
      return z.NEVER;
    };
    if (args.action === "withdraw")
      return args.proposal && args.rule === undefined && args.text === undefined
        ? { action: "withdraw" as const, proposal: args.proposal }
        : fail("To withdraw, give only proposal: the id of your proposal that waits.");
    if (args.proposal !== undefined) return fail("proposal is only for withdraw.");
    if (args.action === "create")
      return args.text !== undefined && args.rule === undefined
        ? { action: "create" as const, text: args.text }
        : fail("To create a rule, give its text and no rule id.");
    if (!args.rule) return fail(`To ${args.action} a rule, name it by its id in rule.`);
    if (args.action === "delete")
      return args.text === undefined
        ? { action: "delete" as const, ruleId: args.rule }
        : fail("To delete a rule, give no text.");
    return args.text !== undefined
      ? { action: "update" as const, ruleId: args.rule, text: args.text }
      : fail("To update a rule, give its whole new text.");
  });

/** A rule tool's call, checked: a listing, a withdrawal, or one proposed edit. */
export function parseCampaignRuleToolArgs(
  name: CampaignRuleTool,
  args: unknown,
): { action: "list" } | { action: "withdraw"; proposal: string } | RuleEdit {
  if (name === "code60_campaign_rules") {
    parseValue(z.strictObject({}), args ?? {});
    return { action: "list" };
  }
  return parseValue(proposeArgs, args);
}
