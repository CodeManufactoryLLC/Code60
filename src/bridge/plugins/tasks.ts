import { z } from "zod";
import {
  allProjectTasksSchema,
  PROJECT_TASK_LIMIT,
  PROJECT_TASK_MOVES,
  type ProjectTaskBoard,
  parseValue,
  projectTaskBoardSchema,
  projectTaskFieldsSchema,
  projectTaskIssueSchema,
} from "../../contracts/index.js";
import { pluginMethod } from "./method.js";
import { pluginProjectFields } from "./project.js";

const id = z.string().uuid();
const revision = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);

const identitySchema = z.strictObject(pluginProjectFields);
/** A read of every known project's tasks names only the database it expects. */
const allSchema = z.strictObject({ databaseEpoch: pluginProjectFields.databaseEpoch });
const saveSchema = z
  .strictObject({
    ...pluginProjectFields,
    ...projectTaskFieldsSchema.shape,
    id: id.optional(),
    revision: revision.optional(),
    /** Make spec: the issue a new task is made from. An edit keeps the saved link. */
    issue: projectTaskIssueSchema.optional(),
  })
  .refine(
    (value) => (value.id === undefined) === (value.revision === undefined),
    "Edits need the task revision",
  )
  .refine(
    (value) => value.id === undefined || value.issue === undefined,
    "Only a new spec can be linked to an issue",
  );
/** A move a person makes: Back to Ready or Mark done (`PROJECT_TASK_MOVES`). */
const moveSchema = z.strictObject({
  ...pluginProjectFields,
  id,
  revision,
  to: z.enum(Object.keys(PROJECT_TASK_MOVES) as [keyof typeof PROJECT_TASK_MOVES]),
});
/** Puts a queued task at `index` of the Factory's queue. */
const reorderSchema = z.strictObject({
  ...pluginProjectFields,
  id,
  revision,
  // The queue never holds more than the project's task limit; a larger index lands at the end.
  index: z.number().int().min(0).max(PROJECT_TASK_LIMIT),
});
const deleteSchema = z.strictObject({ ...pluginProjectFields, id });

export type ProjectTaskIdentity = z.infer<typeof identitySchema>;
export type AllProjectTasksRequest = z.infer<typeof allSchema>;
export type SaveProjectTask = z.input<typeof saveSchema>;
export type ParsedSaveProjectTask = z.output<typeof saveSchema>;
export type MoveProjectTask = z.infer<typeof moveSchema>;
export type ReorderProjectTask = z.infer<typeof reorderSchema>;
export type DeleteProjectTask = z.infer<typeof deleteSchema>;

export const parseProjectTaskIdentity = (value: unknown): ProjectTaskIdentity =>
  parseValue(identitySchema, value);
const parseAllProjectTasksRequest = (value: unknown): AllProjectTasksRequest =>
  parseValue(allSchema, value);
export const parseSaveProjectTask = (value: unknown): ParsedSaveProjectTask =>
  parseValue(saveSchema, value);
export const parseMoveProjectTask = (value: unknown): MoveProjectTask =>
  parseValue(moveSchema, value);
export const parseReorderProjectTask = (value: unknown): ReorderProjectTask =>
  parseValue(reorderSchema, value);
export const parseDeleteProjectTask = (value: unknown): DeleteProjectTask =>
  parseValue(deleteSchema, value);

const board = projectTaskBoardSchema;

/** Methods the Projects plugin answers through `plugin-call`; each returns the board. */
export const TASKS_METHODS = {
  /** Tasks of one open or recent project, in board order. */
  list: pluginMethod(parseProjectTaskIdentity, board),
  /** Boards of every known project with tasks, each naming its project by stored ID. */
  listAll: pluginMethod(parseAllProjectTasksRequest, allProjectTasksSchema),
  /**
   * Creates a task and its spec, at the top of Spec (no id), or edits a task's name and tags (id
   * and current revision). A new task's description becomes its spec's intent.
   */
  save: pluginMethod<ParsedSaveProjectTask, ProjectTaskBoard, SaveProjectTask>(
    parseSaveProjectTask,
    board,
  ),
  /** Back to Ready or Mark done. */
  move: pluginMethod(parseMoveProjectTask, board),
  /** Puts a queued task at an exact position in the Factory's queue. */
  reorder: pluginMethod(parseReorderProjectTask, board),
  /** Deletes the task and its spec after confirmation; null when declined. */
  delete: pluginMethod(parseDeleteProjectTask, board.nullable()),
} as const;
