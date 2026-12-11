import { z } from "zod";
import {
  allProjectTasksSchema,
  PROJECT_TASK_COLUMN_LIMIT,
  PROJECT_TASK_LIMIT,
  type ProjectTaskBoard,
  parseValue,
  projectTaskBoardSchema,
  projectTaskColumnNameSchema,
  projectTaskFieldsSchema,
  projectTaskStatusSchema,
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
  })
  .refine(
    (value) => (value.id === undefined) === (value.revision === undefined),
    "Edits need the task revision",
  );
/** Puts a task at `index` of the `status` column: a reorder, a column change, or both. */
const placeSchema = z.strictObject({
  ...pluginProjectFields,
  id,
  status: projectTaskStatusSchema,
  revision,
  // A column never holds more than the project's task limit; a larger index lands at the end.
  index: z.number().int().min(0).max(PROJECT_TASK_LIMIT),
});
const deleteSchema = z.strictObject({ ...pluginProjectFields, id });
/** Adds a column at the end of the board (no id) or renames one. */
const saveColumnSchema = z.strictObject({
  ...pluginProjectFields,
  id: projectTaskStatusSchema.optional(),
  name: projectTaskColumnNameSchema,
});
/** Puts a column at `index` of the board, clamped to its end. */
const placeColumnSchema = z.strictObject({
  ...pluginProjectFields,
  id: projectTaskStatusSchema,
  index: z.number().int().min(0).max(PROJECT_TASK_COLUMN_LIMIT),
});
const deleteColumnSchema = z.strictObject({ ...pluginProjectFields, id: projectTaskStatusSchema });

export type ProjectTaskIdentity = z.infer<typeof identitySchema>;
export type AllProjectTasksRequest = z.infer<typeof allSchema>;
export type SaveProjectTask = z.input<typeof saveSchema>;
export type ParsedSaveProjectTask = z.output<typeof saveSchema>;
export type PlaceProjectTask = z.infer<typeof placeSchema>;
export type DeleteProjectTask = z.infer<typeof deleteSchema>;
export type SaveProjectTaskColumn = z.infer<typeof saveColumnSchema>;
export type PlaceProjectTaskColumn = z.infer<typeof placeColumnSchema>;
export type DeleteProjectTaskColumn = z.infer<typeof deleteColumnSchema>;

export const parseProjectTaskIdentity = (value: unknown): ProjectTaskIdentity =>
  parseValue(identitySchema, value);
export const parseAllProjectTasksRequest = (value: unknown): AllProjectTasksRequest =>
  parseValue(allSchema, value);
export const parseSaveProjectTask = (value: unknown): ParsedSaveProjectTask =>
  parseValue(saveSchema, value);
export const parsePlaceProjectTask = (value: unknown): PlaceProjectTask =>
  parseValue(placeSchema, value);
export const parseDeleteProjectTask = (value: unknown): DeleteProjectTask =>
  parseValue(deleteSchema, value);
export const parseSaveProjectTaskColumn = (value: unknown): SaveProjectTaskColumn =>
  parseValue(saveColumnSchema, value);
export const parsePlaceProjectTaskColumn = (value: unknown): PlaceProjectTaskColumn =>
  parseValue(placeColumnSchema, value);
export const parseDeleteProjectTaskColumn = (value: unknown): DeleteProjectTaskColumn =>
  parseValue(deleteColumnSchema, value);

const board = projectTaskBoardSchema;

/** Methods the Project Tasks plugin answers through `plugin-call`; each returns the board. */
export const TASKS_METHODS = {
  /** Columns and tasks of one open or recent project, in board order. */
  list: pluginMethod(parseProjectTaskIdentity, board),
  /** Boards of every known project with tasks, each naming its project by stored ID. */
  listAll: pluginMethod(parseAllProjectTasksRequest, allProjectTasksSchema),
  /** Creates a task (no id) or edits one (id and current revision). */
  save: pluginMethod<ParsedSaveProjectTask, ProjectTaskBoard, SaveProjectTask>(
    parseSaveProjectTask,
    board,
  ),
  /** Puts a task at an exact position in a column. */
  place: pluginMethod(parsePlaceProjectTask, board),
  /** Asks for confirmation; null when declined. */
  delete: pluginMethod(parseDeleteProjectTask, board.nullable()),
  /** Adds a column at the end (no id) or renames one. */
  saveColumn: pluginMethod(parseSaveProjectTaskColumn, board),
  /** Moves a column to an exact position on the board. */
  placeColumn: pluginMethod(parsePlaceProjectTaskColumn, board),
  /** Asks for confirmation, then moves the column's tasks to a neighbour; null when declined. */
  deleteColumn: pluginMethod(parseDeleteProjectTaskColumn, board.nullable()),
} as const;
