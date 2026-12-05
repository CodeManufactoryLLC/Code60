import { z } from "zod";
import {
  PROJECT_TASK_LIMIT,
  type ProjectTask,
  parseValue,
  projectTaskFieldsSchema,
  projectTaskSchema,
  projectTaskStatusSchema,
} from "../../contracts/index.js";
import { pluginMethod } from "./method.js";
import { pluginProjectFields, validPluginProject } from "./project.js";

const id = z.string().uuid();
const revision = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);

const identitySchema = z
  .strictObject(pluginProjectFields)
  .refine(validPluginProject, "Invalid project identity");
const saveSchema = z
  .strictObject({
    ...pluginProjectFields,
    ...projectTaskFieldsSchema.shape,
    id: id.optional(),
    revision: revision.optional(),
  })
  .refine(validPluginProject, "Invalid project identity")
  .refine(
    (value) => (value.id === undefined) === (value.revision === undefined),
    "Edits need the task revision",
  );
/** Puts a task at `index` of the `status` column: a reorder, a column change, or both. */
const placeSchema = z
  .strictObject({
    ...pluginProjectFields,
    id,
    status: projectTaskStatusSchema,
    revision,
    // A column never holds more than the project's task limit; a larger index lands at the end.
    index: z.number().int().min(0).max(PROJECT_TASK_LIMIT),
  })
  .refine(validPluginProject, "Invalid project identity");
const deleteSchema = z
  .strictObject({ ...pluginProjectFields, id })
  .refine(validPluginProject, "Invalid project identity");

export type ProjectTaskIdentity = z.infer<typeof identitySchema>;
export type SaveProjectTask = z.input<typeof saveSchema>;
export type ParsedSaveProjectTask = z.output<typeof saveSchema>;
export type PlaceProjectTask = z.infer<typeof placeSchema>;
export type DeleteProjectTask = z.infer<typeof deleteSchema>;

export const parseProjectTaskIdentity = (value: unknown): ProjectTaskIdentity =>
  parseValue(identitySchema, value);
export const parseSaveProjectTask = (value: unknown): ParsedSaveProjectTask =>
  parseValue(saveSchema, value);
export const parsePlaceProjectTask = (value: unknown): PlaceProjectTask =>
  parseValue(placeSchema, value);
export const parseDeleteProjectTask = (value: unknown): DeleteProjectTask =>
  parseValue(deleteSchema, value);

const taskList = z.array(projectTaskSchema);

/** Methods the Project Tasks plugin answers through `plugin-call`. */
export const TASKS_METHODS = {
  /** Tasks of one open or recent project, in board order. */
  list: pluginMethod(parseProjectTaskIdentity, taskList),
  /** Creates a task (no id) or edits one (id and current revision); returns the project's tasks. */
  save: pluginMethod<ParsedSaveProjectTask, ProjectTask[], SaveProjectTask>(
    parseSaveProjectTask,
    taskList,
  ),
  /** Puts a task at an exact position in a column; returns the project's tasks. */
  place: pluginMethod(parsePlaceProjectTask, taskList),
  /** Asks for confirmation; null when declined. */
  delete: pluginMethod(parseDeleteProjectTask, taskList.nullable()),
} as const;
