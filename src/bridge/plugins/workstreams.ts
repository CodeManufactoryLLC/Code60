import { z } from "zod";
import {
  parseValue,
  WORKSTREAM_ANSWERS,
  WORKSTREAM_LIMITS,
  workstreamFileEntrySchema,
  workstreamFileSchema,
  workstreamLimitsSchema,
  workstreamSummarySchema,
  workstreamTaskChangesSchema,
  workstreamTaskId,
  workstreamTaskSchema,
} from "../../contracts/index.js";
import { type PluginMethod, pluginMethod } from "./method.js";
import { pluginProjectFields } from "./project.js";

const id = z.uuid();
const path = z.string().min(1).max(1_024);
const digest = z.string().regex(/^[0-9a-f]{64}$/);
const title = z
  .string()
  .trim()
  .min(1)
  .max(WORKSTREAM_LIMITS.title)
  .refine((value) => !/[\r\n\0]/.test(value), "Use a single line");
const one = { ...pluginProjectFields, id };

const allSchema = z.strictObject({ databaseEpoch: pluginProjectFields.databaseEpoch });
const createSchema = z.strictObject({
  ...pluginProjectFields,
  /** Chosen by the browser, so a repeated request makes one workstream. */
  id,
  title,
  /** What the person asked for, kept in workstream.md so a failed first turn cannot lose it. */
  request: z.string().max(20_000).optional(),
  /** Absent, the person's defaults. */
  limits: workstreamLimitsSchema.optional(),
});
const limitsSchema = z.strictObject({
  ...one,
  limits: workstreamLimitsSchema,
  /** Also use them for new workstreams. */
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
    taskId: workstreamTaskId.optional(),
    expected: digest.optional(),
    changes: workstreamTaskChangesSchema,
  })
  .refine(
    (value) => (value.taskId === undefined) === (value.expected === undefined),
    "An edit needs the version it was made from",
  )
  .refine(
    (value) => value.taskId !== undefined || value.changes.title !== undefined,
    "Give the task a title",
  );
const answerSchema = z.strictObject({
  ...one,
  questionId: id,
  answer: z.enum(WORKSTREAM_ANSWERS),
  note: z.string().max(4_000).optional(),
});

export type VisitWorkstream = z.infer<typeof refreshSchema>;
export type BriefWorkstream = z.infer<typeof refreshSchema>;
export type AllWorkstreamsRequest = z.infer<typeof allSchema>;
export type CreateWorkstream = z.infer<typeof createSchema>;
export type LimitWorkstream = z.infer<typeof limitsSchema>;
export type RefreshWorkstream = z.infer<typeof refreshSchema>;
export type ConfirmWorkstreamAction = z.infer<typeof confirmSchema>;
export type RenameWorkstream = z.infer<typeof renameSchema>;
export type ArchiveWorkstream = z.infer<typeof archiveSchema>;
export type WorkstreamFilesRequest = z.infer<typeof filesSchema>;
export type ReadWorkstreamFile = z.infer<typeof readFileSchema>;
export type WriteWorkstreamFile = z.infer<typeof writeFileSchema>;
export type SaveWorkstreamTask = z.infer<typeof saveTaskSchema>;
export type AnswerWorkstream = z.infer<typeof answerSchema>;

const method = <S extends z.ZodType, R extends z.ZodType>(
  request: S,
  result: R,
): PluginMethod<z.output<S>, z.output<S>, z.output<R>> =>
  pluginMethod((value: unknown) => parseValue(request, value), result as z.ZodType<z.output<R>>);

/** Methods the workstreams plugin answers through `plugin-call`. */
export const WORKSTREAMS_METHODS = {
  /** Every known project's workstreams with their tasks, most recently changed first. */
  listAll: method(allSchema, z.array(workstreamSummarySchema)),
  create: method(createSchema, workstreamSummarySchema),
  rename: method(renameSchema, workstreamSummarySchema),
  archive: method(archiveSchema, workstreamSummarySchema),
  files: method(filesSchema, z.array(workstreamFileEntrySchema)),
  readFile: method(readFileSchema, workstreamFileSchema),
  writeFile: method(writeFileSchema, workstreamFileSchema),
  saveTask: method(saveTaskSchema, workstreamTaskSchema),
  /** Records the answer, and gives the message the browser sends to the Work Owner. */
  answer: method(answerSchema, z.strictObject({ message: z.string() })),
  /** The limits a new workstream starts with. */
  defaults: method(allSchema, workstreamLimitsSchema),
  setLimits: method(limitsSchema, workstreamSummarySchema),
  /** Reads the workstream's pull requests from GitHub again. */
  refresh: method(refreshSchema, z.null()),
  /** The person is in the workstream now; asks for a brief when they were away and it changed. */
  visit: method(refreshSchema, z.null()),
  /** Asks the Work Owner for a new brief. */
  brief: method(refreshSchema, z.null()),
  /**
   * The person's answer to one action past the limit. Confirming does exactly that action. Gives
   * the message the browser sends to the Work Owner.
   */
  confirm: method(confirmSchema, z.strictObject({ message: z.string() })),
} as const;
